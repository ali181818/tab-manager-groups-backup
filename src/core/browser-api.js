/**
 * Chrome & Microsoft Edge Browser API Adapter
 *
 * STRICT NON-DESTRUCTIVE GUARANTEE:
 * - Capturing is 100% READ-ONLY. It never closes, moves, ungroups, discards,
 *   or modifies any live browser tab, group, or window.
 * - Restoring ONLY opens brand-new window(s) and organizes ONLY the newly
 *   created tabs inside those new window(s). Existing user windows & tabs
 *   are NEVER touched.
 * - No tab/window removal APIs exist anywhere in this module.
 */

import { TAB_GROUP_COLORS } from './constants.js';
import { normalizeWindowStructure } from './schema.js';
import { classifyUrl, generateId, isSafeFaviconUrl } from './url-utils.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Accurately detects Microsoft Edge vs Google Chrome vs generic Chromium.
 */
export function detectBrowser(userAgent = globalThis.navigator?.userAgent || '') {
  if (/Edg\//i.test(userAgent) || /EdgA\//i.test(userAgent) || /Edge\//i.test(userAgent)) {
    return { id: 'edge', name: 'Microsoft Edge', supportsTabGroups: true };
  }
  if (/Chrome\//i.test(userAgent)) {
    return { id: 'chrome', name: 'Google Chrome', supportsTabGroups: true };
  }
  return { id: 'chromium', name: 'Chromium', supportsTabGroups: true };
}

/**
 * Checks whether a tab belongs to this extension itself.
 */
function isExtensionOwnTab(tab, extensionOrigin) {
  if (!extensionOrigin) return false;
  const candidateUrl = tab.url || tab.pendingUrl || '';
  return candidateUrl.startsWith(extensionOrigin);
}

/**
 * READ-ONLY capture of all live browser windows, tab groups, and tabs.
 * Supports full Microsoft Edge & Google Chrome tab group metadata (title, color, collapsed),
 * pinned tabs, and sleeping/discarded tabs.
 */
export async function captureLiveBrowserSnapshot(options = {}, api = globalThis.chrome) {
  const {
    includeSelfTab = false,
    includeNonNormalWindows = false,
  } = options;

  if (!api?.windows?.getAll) {
    throw new Error('Browser windows API is unavailable in this context.');
  }

  const browserInfo = detectBrowser();
  const extensionOrigin = typeof api.runtime?.getURL === 'function' ? api.runtime.getURL('') : '';

  const queryOptions = { populate: true };
  if (!includeNonNormalWindows) {
    queryOptions.windowTypes = ['normal'];
  }

  const [browserWindows, rawGroups] = await Promise.all([
    api.windows.getAll(queryOptions),
    api.tabGroups && typeof api.tabGroups.query === 'function'
      ? api.tabGroups.query({}).catch(() => [])
      : Promise.resolve([]),
  ]);

  // Index browser tab groups by numeric browser groupId
  const browserGroupById = new Map();
  for (const g of rawGroups || []) {
    browserGroupById.set(g.id, g);
  }

  let excludedSelfTabs = 0;
  const capturedWindows = [];

  for (let wIdx = 0; wIdx < browserWindows.length; wIdx += 1) {
    const win = browserWindows[wIdx];
    const sortedTabs = [...(win.tabs || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    // Map numeric browser groupId -> fresh virtual group UUID within this window
    const localGroupIdMap = new Map();
    const virtualGroups = [];
    const virtualTabs = [];

    for (const tab of sortedTabs) {
      if (!includeSelfTab && isExtensionOwnTab(tab, extensionOrigin)) {
        excludedSelfTabs += 1;
        continue;
      }

      const tabUrl = tab.url || tab.pendingUrl || '';
      if (!tabUrl) continue;

      let virtualGroupId = null;
      const numericGroupId = typeof tab.groupId === 'number' ? tab.groupId : -1;

      // In Chrome & Edge, ungrouped tabs have groupId === -1 (chrome.tabGroups.TAB_GROUP_ID_NONE)
      if (!tab.pinned && numericGroupId >= 0) {
        if (!localGroupIdMap.has(numericGroupId)) {
          const browserGroup = browserGroupById.get(numericGroupId);
          const vGroupId = generateId('grp');
          localGroupIdMap.set(numericGroupId, vGroupId);

          const rawColor = browserGroup?.color || 'grey';
          virtualGroups.push({
            id: vGroupId,
            browserGroupId: numericGroupId,
            title: typeof browserGroup?.title === 'string' ? browserGroup.title : '',
            color: TAB_GROUP_COLORS[rawColor] ? rawColor : 'grey',
            collapsed: Boolean(browserGroup?.collapsed),
          });
        }
        virtualGroupId = localGroupIdMap.get(numericGroupId);
      }

      virtualTabs.push({
        id: generateId('tab'),
        url: tabUrl,
        title: (tab.title && tab.title.trim()) ? tab.title.trim() : tabUrl,
        favIconUrl: isSafeFaviconUrl(tab.favIconUrl) ? tab.favIconUrl : '',
        pinned: Boolean(tab.pinned),
        active: Boolean(tab.active),
        discarded: Boolean(tab.discarded),
        index: virtualTabs.length,
        groupId: virtualGroupId,
      });
    }

    if (virtualTabs.length === 0) continue;

    capturedWindows.push(
      normalizeWindowStructure({
        id: generateId('win'),
        name: `Window ${capturedWindows.length + 1}`,
        focused: Boolean(win.focused),
        state: win.state || 'normal',
        incognito: Boolean(win.incognito),
        groups: virtualGroups,
        tabs: virtualTabs,
      })
    );
  }

  return {
    snapshot: { windows: capturedWindows },
    sourceMeta: {
      kind: 'live',
      browserName: browserInfo.name,
      browserId: browserInfo.id,
      capturedAt: new Date().toISOString(),
      fileName: null,
      excludedSelfTabs,
    },
  };
}

/**
 * READ-ONLY helper for Live Saved-Group Collector Mode.
 * Reads a single currently open Chrome/Edge tab group and all of its tabs in exact browser order.
 */
export async function readSingleBrowserGroup(browserGroupId, api = globalThis.chrome) {
  if (typeof browserGroupId !== 'number' || browserGroupId < 0) return null;
  if (!api?.tabGroups?.get || !api?.tabs?.query) return null;

  const extensionOrigin = typeof api.runtime?.getURL === 'function' ? api.runtime.getURL('') : '';

  let browserGroup;
  try {
    browserGroup = await api.tabGroups.get(browserGroupId);
  } catch {
    return null;
  }
  if (!browserGroup) return null;

  let rawTabs = [];
  try {
    rawTabs = await api.tabs.query({ groupId: browserGroupId });
  } catch {
    return null;
  }

  const sortedTabs = [...rawTabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const cleanTabs = [];

  for (const tab of sortedTabs) {
    if (isExtensionOwnTab(tab, extensionOrigin)) continue;
    const tabUrl = tab.url || tab.pendingUrl || '';
    if (!tabUrl) continue;

    cleanTabs.push({
      url: tabUrl,
      title: (tab.title && tab.title.trim()) ? tab.title.trim() : tabUrl,
      favIconUrl: isSafeFaviconUrl(tab.favIconUrl) ? tab.favIconUrl : '',
      discarded: Boolean(tab.discarded),
    });
  }

  if (cleanTabs.length === 0) return null;

  const rawColor = browserGroup.color || 'grey';
  return {
    browserGroupId: browserGroup.id,
    windowId: browserGroup.windowId,
    title: typeof browserGroup.title === 'string' ? browserGroup.title : '',
    color: TAB_GROUP_COLORS[rawColor] ? rawColor : 'grey',
    collapsed: Boolean(browserGroup.collapsed),
    tabs: cleanTabs,
  };
}

/**
 * READ-ONLY list of all currently open Chrome/Edge tab groups with their tabs.
 */
export async function readAllOpenBrowserGroups(api = globalThis.chrome) {
  if (!api?.tabGroups?.query) return [];
  const rawGroups = await api.tabGroups.query({}).catch(() => []);
  const results = [];
  for (const g of rawGroups || []) {
    const full = await readSingleBrowserGroup(g.id, api);
    if (full) results.push(full);
  }
  return results;
}

/**
 * Safely updates a newly created Chrome/Edge tab group with title & color,
 * automatically falling back if an older browser version rejects a specific color (e.g., 'orange').
 */
async function applyGroupStylingSafely(api, newGroupId, group) {
  if (!api?.tabGroups?.update) return;

  const requestedColor = TAB_GROUP_COLORS[group.color] ? group.color : 'grey';
  const title = typeof group.title === 'string' ? group.title : '';

  try {
    await api.tabGroups.update(newGroupId, { title, color: requestedColor });
  } catch {
    // Fallback color chain (e.g., older Edge versions that didn't support 'orange')
    const fallbackColor = TAB_GROUP_COLORS[requestedColor]?.fallback || 'grey';
    try {
      await api.tabGroups.update(newGroupId, { title, color: fallbackColor });
    } catch {
      try {
        await api.tabGroups.update(newGroupId, { title, color: 'grey' });
      } catch {
        // Group still exists even if styling failed
      }
    }
  }
}

/**
 * Analyzes what will happen if a snapshot is restored on the current browser
 * (used to populate the Restore Safety Confirmation Dialog before any tab opens).
 */
export function planRestorePreview(snapshot, options = {}) {
  const {
    selectedWindowIds = null,
    selectedGroupKeys = null, // optional Set of `${winId}::${groupId || '__UNGROUPED__'}`
    includeInternalUrls = false,
    combineIntoSingleWindow = false,
    currentBrowserId = detectBrowser().id,
  } = options;

  const targetWindows = [];
  let totalTabsToOpen = 0;
  let totalGroupsToCreate = 0;
  let skippedBlocked = 0;
  let skippedInternal = 0;
  let crossBrowserInternalCount = 0;

  for (const win of snapshot?.windows || []) {
    if (selectedWindowIds && !selectedWindowIds.has(win.id)) continue;

    const normalized = normalizeWindowStructure(win);
    const eligibleTabs = [];

    for (const tab of normalized.tabs) {
      if (selectedGroupKeys) {
        const key = `${win.id}::${tab.groupId || (tab.pinned ? '__PINNED__' : '__UNGROUPED__')}`;
        if (!selectedGroupKeys.has(key)) continue;
      }

      const info = classifyUrl(tab.url);
      if (info.blocked) {
        skippedBlocked += 1;
        continue;
      }

      if (info.internal) {
        const isCrossBrowser =
          (currentBrowserId === 'chrome' && info.browserScheme === 'edge') ||
          (currentBrowserId === 'edge' && info.browserScheme === 'chrome');
        if (isCrossBrowser) {
          crossBrowserInternalCount += 1;
        }
        if (!includeInternalUrls || isCrossBrowser) {
          skippedInternal += 1;
          continue;
        }
      }

      eligibleTabs.push(tab);
    }

    if (eligibleTabs.length === 0) continue;

    const usedGroupIds = new Set(eligibleTabs.map((t) => t.groupId).filter(Boolean));
    const eligibleGroups = normalized.groups.filter((g) => usedGroupIds.has(g.id));

    targetWindows.push({
      id: normalized.id,
      name: normalized.name,
      groups: eligibleGroups,
      tabs: eligibleTabs,
    });

    totalTabsToOpen += eligibleTabs.length;
    totalGroupsToCreate += eligibleGroups.length;
  }

  let plannedWindows = targetWindows;
  if (combineIntoSingleWindow && targetWindows.length > 1) {
    const mergedGroups = [];
    const mergedTabs = [];
    const pinnedTabs = [];
    for (const w of targetWindows) {
      mergedGroups.push(...w.groups);
      for (const t of w.tabs) {
        if (t.pinned) pinnedTabs.push(t);
        else mergedTabs.push(t);
      }
    }
    plannedWindows = [
      {
        id: 'combined_restore_window',
        name: 'Combined Restored Window',
        groups: mergedGroups,
        tabs: [...pinnedTabs, ...mergedTabs],
      },
    ];
  }

  return {
    plannedWindows,
    windowCount: plannedWindows.length,
    groupCount: totalGroupsToCreate,
    tabCount: totalTabsToOpen,
    skippedBlocked,
    skippedInternal,
    crossBrowserInternalCount,
  };
}

/**
 * SAFELY restores a snapshot into brand-new browser window(s) with full
 * Chrome & Microsoft Edge Tab Group support (titles, colors, collapsed state,
 * pinned tabs, and tab order).
 *
 * Existing browser windows, tabs, and groups are NEVER closed, moved, or altered.
 */
export async function restoreSnapshotToBrowser(snapshot, options = {}, onProgress = null, api = globalThis.chrome) {
  if (!api?.windows?.create || !api?.tabs?.create) {
    throw new Error('Browser window/tab creation API is unavailable.');
  }

  const {
    forceCollapseGroups = false,
    throttleMs = null,
    signal = null,
  } = options;

  const preview = planRestorePreview(snapshot, options);
  const { plannedWindows, tabCount: totalTabs } = preview;

  const effectiveThrottleMs = throttleMs !== null ? throttleMs : (totalTabs > 25 ? 30 : 0);

  const report = {
    createdWindows: 0,
    createdGroups: 0,
    createdTabs: 0,
    skippedBlocked: preview.skippedBlocked,
    skippedInternal: preview.skippedInternal,
    failedTabs: [],
    cancelled: false,
  };

  if (plannedWindows.length === 0 || totalTabs === 0) {
    return report;
  }

  let processedTabs = 0;
  const supportsGrouping = Boolean(api.tabs?.group && api.tabGroups?.update);

  for (let wIdx = 0; wIdx < plannedWindows.length; wIdx += 1) {
    if (signal?.aborted) {
      report.cancelled = true;
      break;
    }

    const planWin = plannedWindows[wIdx];
    const groupsById = new Map(planWin.groups.map((g) => [g.id, g]));
    const firstTab = planWin.tabs[0];
    if (!firstTab) continue;

    // Step 1: Create a brand-new window seeded with the first valid tab URL
    // (No placeholder blank tab needed -> zero tab removal APIs ever required!)
    let createdWindow;
    try {
      createdWindow = await api.windows.create({
        url: firstTab.url,
        focused: wIdx === 0,
      });
    } catch (err) {
      report.failedTabs.push({
        url: firstTab.url,
        title: firstTab.title,
        error: err?.message || 'Failed to open new window',
      });
      continue;
    }

    if (!createdWindow?.id) continue;
    report.createdWindows += 1;

    const newWindowId = createdWindow.id;
    const createdTabIdsByGroup = new Map();
    const ungroupedOrOpenTabIds = [];
    let firstCreatedTabId = createdWindow.tabs?.[0]?.id ?? null;

    // Handle first tab's pinned / group bookkeeping
    if (firstCreatedTabId !== null) {
      report.createdTabs += 1;
      processedTabs += 1;

      if (firstTab.pinned && !firstTab.groupId && typeof api.tabs.update === 'function') {
        try {
          await api.tabs.update(firstCreatedTabId, { pinned: true });
        } catch {
          // Ignore pinned fallback error
        }
      }

      if (firstTab.groupId && groupsById.has(firstTab.groupId) && !firstTab.pinned) {
        if (!createdTabIdsByGroup.has(firstTab.groupId)) {
          createdTabIdsByGroup.set(firstTab.groupId, []);
        }
        createdTabIdsByGroup.get(firstTab.groupId).push(firstCreatedTabId);
      } else {
        ungroupedOrOpenTabIds.push(firstCreatedTabId);
      }

      onProgress?.({
        processedTabs,
        totalTabs,
        windowIndex: wIdx + 1,
        windowTotal: plannedWindows.length,
        statusText: `Opening ${planWin.name} (${processedTabs}/${totalTabs})`,
      });
    }

    // Step 2: Create remaining tabs in exact order inside this new window
    for (let tIdx = 1; tIdx < planWin.tabs.length; tIdx += 1) {
      if (signal?.aborted) {
        report.cancelled = true;
        break;
      }

      const tab = planWin.tabs[tIdx];
      const shouldPin = Boolean(tab.pinned && !tab.groupId);

      try {
        const createdTab = await api.tabs.create({
          windowId: newWindowId,
          url: tab.url,
          pinned: shouldPin,
          active: false,
        });

        if (createdTab?.id !== undefined) {
          report.createdTabs += 1;
          if (tab.groupId && groupsById.has(tab.groupId) && !shouldPin) {
            if (!createdTabIdsByGroup.has(tab.groupId)) {
              createdTabIdsByGroup.set(tab.groupId, []);
            }
            createdTabIdsByGroup.get(tab.groupId).push(createdTab.id);
          } else {
            ungroupedOrOpenTabIds.push(createdTab.id);
          }
        }
      } catch (err) {
        report.failedTabs.push({
          url: tab.url,
          title: tab.title,
          error: err?.message || 'Tab could not be created',
        });
      }

      processedTabs += 1;
      onProgress?.({
        processedTabs,
        totalTabs,
        windowIndex: wIdx + 1,
        windowTotal: plannedWindows.length,
        statusText: `Opening ${planWin.name} (${processedTabs}/${totalTabs})`,
      });

      if (effectiveThrottleMs > 0) {
        await delay(effectiveThrottleMs);
      }
    }

    // Step 3: Recreate Tab Groups with titles & colors (Chrome & Edge)
    const groupsToCollapse = [];
    if (supportsGrouping) {
      for (const group of planWin.groups) {
        const tabIds = createdTabIdsByGroup.get(group.id);
        if (!tabIds || tabIds.length === 0) continue;

        try {
          const newGroupId = await api.tabs.group({
            tabIds,
            createProperties: { windowId: newWindowId },
          });

          await applyGroupStylingSafely(api, newGroupId, group);
          report.createdGroups += 1;

          const shouldCollapse = Boolean(forceCollapseGroups || group.collapsed);
          if (shouldCollapse) {
            groupsToCollapse.push({ newGroupId, tabIds });
          } else {
            ungroupedOrOpenTabIds.push(tabIds[0]);
          }
        } catch {
          // Tabs remain open safely even if a browser restricts grouping
        }
      }

      // Step 4: Reliable Collapsed-State Pass for Microsoft Edge & Chrome.
      // Edge/Chrome cannot collapse a group that contains the currently active tab.
      // If we have an ungrouped or non-collapsed tab, activate it first, wait briefly, then collapse!
      if (groupsToCollapse.length > 0) {
        if (
          ungroupedOrOpenTabIds.length > 0 &&
          typeof api.tabs.update === 'function'
        ) {
          try {
            await api.tabs.update(ungroupedOrOpenTabIds[0], { active: true });
          } catch {
            // Best effort
          }
        }

        if (effectiveThrottleMs >= 0) {
          await delay(60);
        }

        for (const item of groupsToCollapse) {
          try {
            await api.tabGroups.update(item.newGroupId, { collapsed: true });
          } catch {
            // If every single tab in the window is in collapsed groups, Chromium keeps
            // the active tab's group expanded automatically; silently accept.
          }
        }
      }
    }
  }

  return report;
}
