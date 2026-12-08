/**
 * Tab Manager MV3 Service Worker
 *
 * Lightweight, strictly non-destructive background coordinator.
 * Manages singleton Workspace tab opening/focusing so clicking Tab Manager
 * never creates cluttered duplicate workspace tabs.
 */

const WORKSPACE_PATH = 'src/workspace/workspace.html';

/**
 * Opens the Tab Manager Staging Workspace or focuses an already open instance.
 */
async function openOrFocusWorkspace(intent = '') {
  const baseUrl = chrome.runtime.getURL(WORKSPACE_PATH);
  const targetUrl = intent ? `${baseUrl}#intent=${encodeURIComponent(intent)}` : baseUrl;

  try {
    const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
    if (existingTabs && existingTabs.length > 0) {
      const targetTab = existingTabs[0];
      if (targetTab.id !== undefined) {
        await chrome.tabs.update(targetTab.id, { active: true });
      }
      if (targetTab.windowId !== undefined) {
        await chrome.windows.update(targetTab.windowId, { focused: true });
      }
      if (intent && targetTab.id !== undefined) {
        // Notify open workspace in-place without reloading (preserves Undo/Redo stack)
        chrome.tabs.sendMessage(targetTab.id, { type: 'WORKSPACE_INTENT', intent }).catch(() => {
          chrome.tabs.update(targetTab.id, { url: targetUrl }).catch(() => {});
        });
      }
      return { ok: true, reused: true, tabId: targetTab.id };
    }

    const created = await chrome.tabs.create({ url: targetUrl, active: true });
    return { ok: true, reused: false, tabId: created.id };
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to open Tab Manager Workspace' };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'OPEN_WORKSPACE') {
    openOrFocusWorkspace(message.intent || '')
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Unknown error' }));
    return true; // keep channel open for async response
  }

  return false;
});
