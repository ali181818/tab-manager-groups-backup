/**
 * Tab Manager Full-Page Staging Workspace Controller
 *
 * Strictly safe, non-destructive tab & tab group organizer with:
 * - Virtual isolated sandbox (zero impact on live browser tabs)
 * - Smart Duplicate Finder ("Keep Best Group — Primary group with most tabs")
 * - Full Chrome & Microsoft Edge Tab Group support
 * - Portable JSON Export & Validated Two-Stage Import
 * - Safe New-Window Restore Wizard
 * - Full Undo/Redo history & local auto-save draft protection
 */

import {
  captureLiveBrowserSnapshot,
  detectBrowser,
  readAllOpenBrowserGroups,
  readSingleBrowserGroup,
} from '../core/browser-api.js';
import {
  DEFAULT_DEDUP_OPTIONS,
  DEFAULT_PREFERENCES,
  MAX_IMPORT_FILE_BYTES,
  STORAGE_KEYS,
  TAB_GROUP_COLORS,
  TAB_GROUP_COLOR_LIST,
} from '../core/constants.js';
import {
  analyzeDuplicates,
  findMergeableSameNameGroups,
} from '../core/deduplicator.js';
import {
  computeSnapshotStats,
  validateAndNormalizeImport,
} from '../core/schema.js';
import { StagingStore } from '../core/staging-store.js';
import {
  classifyUrl,
  getDisplayDomain,
  getDomainMonogram,
  isSafeFaviconUrl,
} from '../core/url-utils.js';
import { createCallout, showDialog } from '../ui/dialog.js';
import { createIcon } from '../ui/icons.js';
import { showSnackbar } from '../ui/snackbar.js';
import {
  openDeduplicateConfirmDialog,
  openExportDialog,
  openGroupEditorDialog,
  openImportReviewDialog,
  openMoveTabsDialog,
  openRestoreWizardDialog,
  openSafetyGuaranteeDialog,
} from './modals.js';

const store = new StagingStore();

const uiState = {
  activeView: 'organizer', // 'organizer' | 'duplicates' | 'groups' | 'backup'
  selectedWindowId: 'all',
  searchQuery: '',
  quickFilters: new Set(), // 'grouped' | 'ungrouped' | 'pinned' | 'duplicates' | 'internal'
  colorFilter: null,
  density: DEFAULT_PREFERENCES.density,
  displayOrder: DEFAULT_PREFERENCES.displayOrder, // 'newest-first' | 'browser-order'
  collapsedUiBlocks: new Set(), // purely UI accordion collapsed state
  bulkMode: false,
  selectedTabIds: new Set(),
  dedupOptions: { ...DEFAULT_DEDUP_OPTIONS },
  dedupOverrides: {}, // { [normalizedUrl]: tabId | '__SKIP__' }
  lastDedupAnalysis: null,
  collector: {
    active: false,
    baselineGroupIds: new Set(),
    capturedFeed: [], // [{ collectorKey, title, color, tabCount }]
  },
};

let draftSaveTimer = null;
const collectorDebounceTimers = new Map();
let collectorListeners = null;

// --- Helpers ---

function createFaviconNode(tab) {
  if (isSafeFaviconUrl(tab.favIconUrl)) {
    const img = document.createElement('img');
    img.className = 'tab-favicon';
    img.src = tab.favIconUrl;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      const mono = createMonogramNode(tab);
      img.replaceWith(mono);
    });
    return img;
  }
  return createMonogramNode(tab);
}

function createMonogramNode(tab) {
  const span = document.createElement('span');
  span.className = 'tab-monogram';
  span.textContent = getDomainMonogram(tab.url, tab.title);
  span.setAttribute('aria-hidden', 'true');
  return span;
}

function createGroupPill(title, color, extraText = '') {
  const safeColor = TAB_GROUP_COLORS[color] ? color : 'grey';
  const pill = document.createElement('span');
  pill.className = `group-pill gcolor-${safeColor}`;
  const dot = document.createElement('span');
  dot.className = `group-dot gcolor-${safeColor}`;
  const lbl = document.createElement('span');
  lbl.textContent = extraText ? `${title || 'Untitled group'} · ${extraText}` : (title || 'Untitled group');
  pill.append(dot, lbl);
  return pill;
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function triggerJsonDownload(payload, filename) {
  const jsonText = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function savePreferences() {
  try {
    await chrome.storage.local.set({
      [STORAGE_KEYS.PREFERENCES]: {
        density: uiState.density,
        displayOrder: uiState.displayOrder,
        dedupOptions: uiState.dedupOptions,
      },
    });
  } catch {
    // Ignore storage failures
  }
}

async function loadPreferences() {
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.PREFERENCES);
    const prefs = res?.[STORAGE_KEYS.PREFERENCES];
    if (prefs) {
      if (prefs.density === 'compact' || prefs.density === 'comfortable') {
        uiState.density = prefs.density;
      }
      if (prefs.displayOrder === 'newest-first' || prefs.displayOrder === 'browser-order') {
        uiState.displayOrder = prefs.displayOrder;
      }
      if (prefs.dedupOptions && typeof prefs.dedupOptions === 'object') {
        uiState.dedupOptions = { ...DEFAULT_DEDUP_OPTIONS, ...prefs.dedupOptions };
      }
    }
  } catch {
    // Use defaults
  }
}

function scheduleDraftSave() {
  if (draftSaveTimer) clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(() => {
    store.saveDraftToStorage();
  }, 400);
}

// --- Core Actions with Safety Confirmations ---

async function captureFreshLiveSnapshot({ askIfDirty = true } = {}) {
  if (askIfDirty && store.hasUnsavedEdits) {
    const confirm = await showDialog({
      title: 'Replace Unsaved Staging Changes?',
      subtitle: 'Capturing a fresh live snapshot will discard your unexported staging edits',
      icon: 'warning',
      tone: 'warning',
      body: [
        createCallout(
          'warning',
          'warning',
          'Your open browser tabs are completely safe, but your current virtual staging edits have not been exported to JSON yet.'
        ),
      ],
      extraActions: [
        { id: 'export-first', label: 'Export JSON First', style: 'outlined' },
      ],
      cancelLabel: 'Keep Current Staging',
      confirmLabel: 'Discard Edits & Refresh',
      confirmStyle: 'danger',
    });

    if (confirm.action === 'export-first') {
      await handleExportFlow();
      return;
    }
    if (!confirm.confirmed) return;
  }

  try {
    const { snapshot, sourceMeta } = await captureLiveBrowserSnapshot({ includeSelfTab: false });
    uiState.dedupOverrides = {};
    uiState.selectedTabIds.clear();
    uiState.selectedWindowId = 'all';
    store.loadSnapshot(snapshot, sourceMeta);
    document.getElementById('resumed-draft-banner').hidden = true;
    await store.clearDraftInStorage();
    const stats = computeSnapshotStats(snapshot);
    showSnackbar(
      `Captured ${stats.tabs} tab(s) & ${stats.groups} tab group(s) from ${sourceMeta.browserName} (Read-Only).`
    );
  } catch (err) {
    showSnackbar(`Could not capture live browser tabs: ${err?.message || 'Unknown error'}`, {
      tone: 'error',
    });
  }
}

async function handleExportFlow() {
  const stats = computeSnapshotStats(store.currentSnapshot);
  if (stats.tabs === 0) {
    showSnackbar('There are no staged tabs to export.', { tone: 'error' });
    return;
  }

  const dedupAnalysis = uiState.lastDedupAnalysis || analyzeDuplicates(store.currentSnapshot, {
    ...uiState.dedupOptions,
    overrides: uiState.dedupOverrides,
  });

  const result = await openExportDialog(store.currentSnapshot, store.sourceMeta, dedupAnalysis, {
    displayOrder: uiState.displayOrder,
  });
  if (!result.confirmed || !result.value) return;

  const { payload, filename } = result.value;
  triggerJsonDownload(payload, filename);
  store.markExported();
  await store.saveDraftToStorage();
  showSnackbar(`Exported ${payload.stats.tabs} tabs & ${payload.stats.groups} groups to ${filename}`);
}

async function handleImportFile(file) {
  if (!file) return;

  if (file.size > MAX_IMPORT_FILE_BYTES) {
    showSnackbar('File exceeds the 25 MB safety limit.', { tone: 'error' });
    return;
  }

  let text;
  try {
    text = await file.text();
  } catch {
    showSnackbar('Unable to read the selected file.', { tone: 'error' });
    return;
  }

  const validation = validateAndNormalizeImport(text);
  if (!validation.ok) {
    await showDialog({
      title: 'Could Not Import JSON Backup',
      subtitle: file.name,
      icon: 'warning',
      tone: 'danger',
      body: [
        createCallout('error', 'warning', validation.error || 'Unsupported or corrupted JSON file.'),
      ],
      cancelLabel: '',
      confirmLabel: 'Close',
      confirmStyle: 'filled',
    });
    return;
  }

  const existingStats = computeSnapshotStats(store.currentSnapshot);
  const decision = await openImportReviewDialog(
    validation,
    file.name,
    existingStats.tabs > 0,
    store.hasUnsavedEdits
  );

  if (!decision.confirmed || !decision.value) return;

  const { mode } = decision.value;

  if (mode === 'replace' && store.hasUnsavedEdits) {
    const doubleCheck = await showDialog({
      title: 'Confirm Replacing Unsaved Staging Session',
      subtitle: 'Second confirmation to protect your edits',
      icon: 'warning',
      tone: 'warning',
      body: 'Loading this JSON file in Replace mode will overwrite your current unsaved staging edits. Your live browser tabs remain untouched.',
      cancelLabel: 'Cancel',
      confirmLabel: 'Replace Staging Draft',
      confirmStyle: 'danger',
    });
    if (!doubleCheck.confirmed) return;
  }

  uiState.dedupOverrides = {};
  uiState.selectedTabIds.clear();
  uiState.selectedWindowId = 'all';

  if (mode === 'merge') {
    store.mergeSnapshot(validation.snapshot, { fileName: file.name });
    showSnackbar(
      `Merged ${validation.stats.tabs} tab(s) from ${file.name} into staging.`,
      { actionLabel: 'Undo', onAction: handleUndo }
    );
  } else {
    store.loadSnapshot(validation.snapshot, {
      kind: 'import',
      browserName: validation.meta.sourceBrowser || 'Imported Backup',
      capturedAt: validation.meta.exportedAt || new Date().toISOString(),
      fileName: file.name,
      backupName: validation.meta.backupName || '',
      notes: validation.meta.notes || '',
    });
    document.getElementById('resumed-draft-banner').hidden = true;
    showSnackbar(
      `Loaded ${validation.stats.tabs} tab(s) & ${validation.stats.groups} group(s) from ${file.name} into staging.`
    );
  }

  uiState.activeView = 'organizer';
  renderAll();
}

async function handleRestoreFlow(initialWindowId = null) {
  const stats = computeSnapshotStats(store.currentSnapshot);
  if (stats.tabs === 0) {
    showSnackbar('There are no staged tabs to restore.', { tone: 'error' });
    return;
  }
  await openRestoreWizardDialog(store.currentSnapshot, initialWindowId);
}

async function handleApplyDeduplication() {
  const analysis = uiState.lastDedupAnalysis;
  if (!analysis || analysis.summary.totalDuplicateTabsToRemove === 0) {
    showSnackbar('No removable duplicates found.');
    return;
  }

  const decision = await openDeduplicateConfirmDialog(
    analysis,
    uiState.dedupOptions.removeEmptyGroups
  );
  if (!decision.confirmed) return;

  const removed = store.applyDeduplication(analysis, {
    removeEmptyGroups: uiState.dedupOptions.removeEmptyGroups,
  });
  uiState.dedupOverrides = {};
  uiState.selectedTabIds.clear();

  showSnackbar(
    `Removed ${removed} duplicate tab(s) in staging while preserving primary groups.`,
    { actionLabel: 'Undo', onAction: handleUndo }
  );
}

function handleUndo() {
  const label = store.undo();
  if (label) {
    uiState.selectedTabIds.clear();
    showSnackbar(`Undid: ${label}`);
  }
}

function handleRedo() {
  const label = store.redo();
  if (label) {
    uiState.selectedTabIds.clear();
    showSnackbar(`Redid: ${label}`);
  }
}

async function handleResetToOriginal() {
  const diff = store.computeDiffSummary();
  if (!diff.hasChanges) return;

  const res = await showDialog({
    title: 'Reset Staging to Original Snapshot?',
    subtitle: 'Reverts all virtual edits back to the captured/imported baseline',
    icon: 'restore',
    tone: 'warning',
    body: [
      createCallout(
        'info',
        'shieldCheck',
        `This restores your staging workspace to its original ${diff.origStats.tabs} tab(s) and ${diff.origStats.groups} tab group(s). Live browser tabs are never affected.`
      ),
    ],
    cancelLabel: 'Cancel',
    confirmLabel: 'Reset Staging',
    confirmStyle: 'danger',
  });

  if (!res.confirmed) return;
  uiState.dedupOverrides = {};
  uiState.selectedTabIds.clear();
  store.resetToOriginal();
  showSnackbar('Staging reset to original snapshot.', { actionLabel: 'Undo', onAction: handleUndo });
}

// --- Live Saved Tab Groups Collector (100% Read-Only) ---

function computeGroupUrlFingerprint(tabs) {
  return [...new Set((tabs || []).map((t) => t.url))].sort().join('\n');
}

function isAlreadyStagedNonCollectorGroup(groupData) {
  const incomingTitle = (groupData.title || '').trim().toLowerCase();
  const incomingColor = groupData.color || 'grey';
  const incomingFp = computeGroupUrlFingerprint(groupData.tabs);

  for (const win of store.currentSnapshot.windows) {
    for (const grp of win.groups) {
      if (grp.collectorKey) continue; // handled by upsertCollectedGroup
      const gTitle = (grp.title || '').trim().toLowerCase();
      if (gTitle === incomingTitle && (grp.color || 'grey') === incomingColor) {
        const gTabs = win.tabs.filter((t) => t.groupId === grp.id);
        if (computeGroupUrlFingerprint(gTabs) === incomingFp) {
          return true;
        }
      }
    }
  }
  return false;
}

async function captureBrowserGroupIntoStaging(browserGroupId, { skipBaselineCheck = false } = {}) {
  if (!uiState.collector.active && !skipBaselineCheck) return false;
  if (!skipBaselineCheck && uiState.collector.baselineGroupIds.has(browserGroupId)) {
    return false;
  }

  const groupData = await readSingleBrowserGroup(browserGroupId);
  if (!groupData || groupData.tabs.length === 0) return false;

  if (isAlreadyStagedNonCollectorGroup(groupData)) {
    return false;
  }

  const collectorKey = `live_grp_${browserGroupId}`;
  const result = store.upsertCollectedGroup({
    collectorKey,
    title: groupData.title,
    color: groupData.color,
    collapsed: groupData.collapsed,
    tabs: groupData.tabs,
  });

  if (result.added || result.updated) {
    const existingIdx = uiState.collector.capturedFeed.findIndex((f) => f.collectorKey === collectorKey);
    const entry = {
      collectorKey,
      title: groupData.title || 'Untitled group',
      color: groupData.color || 'grey',
      tabCount: result.tabCount,
    };
    if (existingIdx >= 0) {
      uiState.collector.capturedFeed[existingIdx] = entry;
    } else {
      uiState.collector.capturedFeed.unshift(entry);
    }
    renderCollectorBanner();
  }

  if (result.added) {
    showSnackbar(
      `Captured Saved Group "${groupData.title || 'Untitled group'}" (${result.tabCount} tabs) into Staging.`
    );
  }

  return result.added;
}

function scheduleCollectorGroupCapture(browserGroupId) {
  if (!uiState.collector.active || typeof browserGroupId !== 'number' || browserGroupId < 0) return;
  if (uiState.collector.baselineGroupIds.has(browserGroupId)) return;

  if (collectorDebounceTimers.has(browserGroupId)) {
    clearTimeout(collectorDebounceTimers.get(browserGroupId));
  }

  const timer = setTimeout(async () => {
    collectorDebounceTimers.delete(browserGroupId);
    const added = await captureBrowserGroupIntoStaging(browserGroupId);
    if (added) {
      // Follow-up read after Edge finishes resolving sleeping/loading tab titles & favicons
      setTimeout(() => {
        if (uiState.collector.active) {
          captureBrowserGroupIntoStaging(browserGroupId).catch(() => {});
        }
      }, 1400);
    }
  }, 350);

  collectorDebounceTimers.set(browserGroupId, timer);
}

async function scanNewlyOpenedGroupsNow() {
  try {
    const openGroups = await readAllOpenBrowserGroups();
    let newlyAdded = 0;
    for (const grp of openGroups) {
      const added = await captureBrowserGroupIntoStaging(grp.browserGroupId, { skipBaselineCheck: true });
      if (added) newlyAdded += 1;
    }
    if (newlyAdded > 0) {
      showSnackbar(`Captured ${newlyAdded} newly opened tab group${newlyAdded === 1 ? '' : 's'} into Staging.`);
    } else {
      showSnackbar('All currently open browser tab groups are already in Staging.');
    }
  } catch {
    showSnackbar('Could not scan open tab groups.', { tone: 'error' });
  }
}

async function startSavedGroupCollector() {
  if (uiState.collector.active) return;

  const openGroups = await readAllOpenBrowserGroups().catch(() => []);
  uiState.collector.baselineGroupIds = new Set(openGroups.map((g) => g.browserGroupId));
  uiState.collector.capturedFeed = [];
  uiState.collector.active = true;

  const onGroupEvent = (group) => {
    if (group && typeof group.id === 'number' && group.id >= 0) {
      scheduleCollectorGroupCapture(group.id);
    }
  };
  const onTabCreated = (tab) => {
    if (tab && typeof tab.groupId === 'number' && tab.groupId >= 0) {
      scheduleCollectorGroupCapture(tab.groupId);
    }
  };
  const onTabUpdated = (_tabId, changeInfo, tab) => {
    if (!tab || typeof tab.groupId !== 'number' || tab.groupId < 0) return;
    if (
      changeInfo.groupId !== undefined ||
      changeInfo.url !== undefined ||
      changeInfo.title !== undefined ||
      changeInfo.status === 'complete'
    ) {
      scheduleCollectorGroupCapture(tab.groupId);
    }
  };
  const onTabAttached = async (tabId) => {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab && typeof tab.groupId === 'number' && tab.groupId >= 0) {
        scheduleCollectorGroupCapture(tab.groupId);
      }
    } catch {
      // Ignore transient tab lookups
    }
  };

  collectorListeners = { onGroupEvent, onTabCreated, onTabUpdated, onTabAttached };

  if (chrome.tabGroups?.onCreated) chrome.tabGroups.onCreated.addListener(onGroupEvent);
  if (chrome.tabGroups?.onUpdated) chrome.tabGroups.onUpdated.addListener(onGroupEvent);
  if (chrome.tabs?.onCreated) chrome.tabs.onCreated.addListener(onTabCreated);
  if (chrome.tabs?.onUpdated) chrome.tabs.onUpdated.addListener(onTabUpdated);
  if (chrome.tabs?.onAttached) chrome.tabs.onAttached.addListener(onTabAttached);

  renderCollectorBanner();
  renderAll();
  showSnackbar('Live Saved Group Collector started. Open any saved group from your browser menu to capture it.');
}

function stopSavedGroupCollector() {
  if (!uiState.collector.active) return;
  uiState.collector.active = false;

  for (const timer of collectorDebounceTimers.values()) {
    clearTimeout(timer);
  }
  collectorDebounceTimers.clear();

  if (collectorListeners) {
    const { onGroupEvent, onTabCreated, onTabUpdated, onTabAttached } = collectorListeners;
    chrome.tabGroups?.onCreated?.removeListener(onGroupEvent);
    chrome.tabGroups?.onUpdated?.removeListener(onGroupEvent);
    chrome.tabs?.onCreated?.removeListener(onTabCreated);
    chrome.tabs?.onUpdated?.removeListener(onTabUpdated);
    chrome.tabs?.onAttached?.removeListener(onTabAttached);
    collectorListeners = null;
  }

  const totalCaptured = uiState.collector.capturedFeed.length;
  renderCollectorBanner();
  renderAll();
  showSnackbar(
    totalCaptured > 0
      ? `Collector stopped. ${totalCaptured} saved tab group${totalCaptured === 1 ? '' : 's'} preserved in Staging.`
      : 'Saved Group Collector stopped.'
  );
}

function renderCollectorBanner() {
  const banner = document.getElementById('collector-banner');
  const topBtn = document.getElementById('btn-collect-saved');
  const countBadge = document.getElementById('collector-count-badge');
  const pillsWrap = document.getElementById('collector-captured-pills');

  if (!banner || !topBtn) return;

  banner.hidden = !uiState.collector.active;
  topBtn.classList.toggle('collector-btn--active', uiState.collector.active);
  const labelSpan = topBtn.querySelector('span:last-child');
  if (labelSpan) {
    labelSpan.textContent = uiState.collector.active ? 'Collecting Saved…' : 'Collect Saved Groups';
  }

  const count = uiState.collector.capturedFeed.length;
  const totalTabs = uiState.collector.capturedFeed.reduce((s, f) => s + f.tabCount, 0);
  countBadge.textContent = count > 0 ? `${count} group${count === 1 ? '' : 's'} (${totalTabs} tabs)` : 'Listening…';

  pillsWrap.replaceChildren();
  for (const item of uiState.collector.capturedFeed) {
    pillsWrap.appendChild(createGroupPill(item.title, item.color, `${item.tabCount} tabs`));
  }
}

// --- Filtering Logic ---

function getTabFilterPredicate(dedupAnalysis) {
  const query = uiState.searchQuery.trim().toLowerCase();
  const filters = uiState.quickFilters;
  const colorFilter = uiState.colorFilter;

  return (tab, group) => {
    if (colorFilter) {
      if (!group || group.color !== colorFilter) return false;
    }

    if (filters.has('grouped') && !tab.groupId) return false;
    if (filters.has('ungrouped') && tab.groupId) return false;
    if (filters.has('pinned') && !tab.pinned) return false;
    if (filters.has('internal') && !classifyUrl(tab.url).internal) return false;
    if (filters.has('duplicates')) {
      const status = dedupAnalysis.tabStatusMap.get(tab.id);
      if (!status) return false;
    }

    if (query) {
      const hay = `${tab.title || ''} ${tab.url || ''} ${group?.title || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }

    return true;
  };
}

function getVisibleWindows() {
  const all = store.currentSnapshot.windows || [];
  if (uiState.selectedWindowId === 'all') return all;
  const found = all.filter((w) => w.id === uiState.selectedWindowId);
  return found.length > 0 ? found : all;
}

// --- Rendering ---

function renderTopBarAndSidebar(stats, dedupAnalysis) {
  // History buttons
  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');
  undoBtn.disabled = !store.canUndo();
  redoBtn.disabled = !store.canRedo();
  undoBtn.title = store.canUndo() ? `Undo: ${store.getLastUndoLabel()} (Ctrl+Z)` : 'Nothing to undo';
  redoBtn.title = store.canRedo() ? `Redo: ${store.getLastRedoLabel()} (Ctrl+Y)` : 'Nothing to redo';

  // Nav active state & badges
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('nav-item--active', btn.dataset.view === uiState.activeView);
  });

  document.getElementById('nav-badge-tabs').textContent = String(stats.tabs);
  document.getElementById('nav-badge-groups').textContent = String(stats.groups);

  const dupBadge = document.getElementById('nav-badge-dups');
  const dupCount = dedupAnalysis.summary.totalDuplicateTabsToRemove;
  dupBadge.textContent = String(dupCount);
  dupBadge.hidden = dupCount === 0;

  // Sidebar Windows list
  const winList = document.getElementById('sidebar-windows-list');
  winList.replaceChildren();

  const makeWinBtn = (id, name, meta) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `window-nav-btn${uiState.selectedWindowId === id ? ' window-nav-btn--active' : ''}`;
    const n = document.createElement('span');
    n.className = 'window-nav-btn__name';
    n.textContent = name;
    const m = document.createElement('span');
    m.className = 'window-nav-btn__meta';
    m.textContent = meta;
    btn.append(n, m);
    btn.addEventListener('click', () => {
      uiState.selectedWindowId = id;
      if (uiState.activeView === 'backup') uiState.activeView = 'organizer';
      renderAll();
    });
    return btn;
  };

  winList.appendChild(makeWinBtn('all', 'All Windows', `${stats.windows}w · ${stats.tabs}t`));
  for (const win of store.currentSnapshot.windows) {
    winList.appendChild(
      makeWinBtn(win.id, win.name, `${win.groups.length}g · ${win.tabs.length}t`)
    );
  }

  // Quick filter chip state
  document.querySelectorAll('#sidebar-filter-chips .md-chip').forEach((chip) => {
    chip.classList.toggle('md-chip--selected', uiState.quickFilters.has(chip.dataset.filter));
  });

  // Color filter dots (show colors present in current staging snapshot)
  const presentColors = new Set();
  for (const w of store.currentSnapshot.windows) {
    for (const g of w.groups) {
      if (TAB_GROUP_COLORS[g.color]) presentColors.add(g.color);
    }
  }
  const colorRow = document.getElementById('sidebar-color-filters');
  colorRow.replaceChildren();
  for (const colorKey of TAB_GROUP_COLOR_LIST) {
    if (!presentColors.has(colorKey) && uiState.colorFilter !== colorKey) continue;
    const dotBtn = document.createElement('button');
    dotBtn.type = 'button';
    dotBtn.className = `color-filter-dot gcolor-${colorKey}${uiState.colorFilter === colorKey ? ' color-filter-dot--active' : ''}`;
    dotBtn.title = `Filter by ${TAB_GROUP_COLORS[colorKey].label} groups`;
    dotBtn.setAttribute('aria-label', `Filter by ${TAB_GROUP_COLORS[colorKey].label} groups`);
    dotBtn.addEventListener('click', () => {
      uiState.colorFilter = uiState.colorFilter === colorKey ? null : colorKey;
      if (uiState.activeView === 'backup') uiState.activeView = 'organizer';
      renderAll();
    });
    colorRow.appendChild(dotBtn);
  }

  const hasFilters = uiState.quickFilters.size > 0 || Boolean(uiState.colorFilter) || Boolean(uiState.searchQuery.trim());
  document.getElementById('btn-clear-filters').hidden = !hasFilters;

  // Origin Card
  const meta = store.sourceMeta;
  const originBadge = document.getElementById('origin-kind-badge');
  const originTitle = document.getElementById('origin-title');
  const originSub = document.getElementById('origin-subtitle');
  const dirtyDot = document.getElementById('origin-dirty-dot');
  const resetBtn = document.getElementById('btn-reset-original');

  const diff = store.computeDiffSummary();
  dirtyDot.hidden = !store.hasUnsavedEdits;
  resetBtn.disabled = !diff.hasChanges;

  if (meta.kind === 'import') {
    originBadge.textContent = 'JSON Import';
    originBadge.className = 'md-badge md-badge--success';
    originTitle.textContent = meta.fileName || 'Imported Backup';
  } else if (meta.kind === 'merged') {
    originBadge.textContent = 'Merged Staging';
    originBadge.className = 'md-badge md-badge--warning';
    originTitle.textContent = `${meta.browserName} + ${meta.mergedFileName || 'Import'}`;
  } else {
    originBadge.textContent = 'Live Capture';
    originBadge.className = 'md-badge md-badge--primary';
    originTitle.textContent = `${meta.browserName} Snapshot`;
  }

  const subParts = [];
  if (meta.capturedAt) subParts.push(formatRelativeTime(meta.capturedAt));
  if (meta.excludedSelfTabs > 0) subParts.push(`${meta.excludedSelfTabs} Tab Manager tab excluded`);
  if (diff.tabDelta !== 0) {
    subParts.push(`${diff.tabDelta > 0 ? '+' : ''}${diff.tabDelta} tabs vs original`);
  }
  originSub.textContent = subParts.join(' · ') || 'Read-only isolated snapshot';

  // Bulk bar sync
  const bulkBar = document.getElementById('bulk-bar');
  bulkBar.hidden = !uiState.bulkMode || uiState.activeView !== 'organizer';
  document.getElementById('bulk-count').textContent = `${uiState.selectedTabIds.size} selected`;
  document.getElementById('btn-bulk-move').disabled = uiState.selectedTabIds.size === 0;
  document.getElementById('btn-bulk-delete').disabled = uiState.selectedTabIds.size === 0;
}

// --- View 1: Staging Organizer ---

function renderOrganizerView(root, stats, dedupAnalysis) {
  root.classList.toggle('density-compact', uiState.density === 'compact');

  // KPI Cards
  const kpiGrid = document.createElement('section');
  kpiGrid.className = 'kpi-grid';

  const makeKpi = (iconName, value, label, extraClass = '', onClick = null) => {
    const el = document.createElement(onClick ? 'button' : 'div');
    if (onClick) el.type = 'button';
    el.className = `kpi-card ${extraClass}`.trim();
    const iconBox = document.createElement('div');
    iconBox.className = 'kpi-card__icon';
    iconBox.appendChild(createIcon(iconName, 'md-icon--lg'));
    const textWrap = document.createElement('div');
    const val = document.createElement('div');
    val.className = 'kpi-card__value';
    val.textContent = String(value);
    const lbl = document.createElement('div');
    lbl.className = 'kpi-card__label';
    lbl.textContent = label;
    textWrap.append(val, lbl);
    el.append(iconBox, textWrap);
    if (onClick) el.addEventListener('click', onClick);
    return el;
  };

  const dupCount = dedupAnalysis.summary.totalDuplicateTabsToRemove;
  kpiGrid.append(
    makeKpi('window', stats.windows, 'Staged Windows'),
    makeKpi('folderGroup', stats.groups, 'Tab Groups', '', () => {
      uiState.activeView = 'groups';
      renderAll();
    }),
    makeKpi('tabs', stats.tabs, `Total Tabs (${stats.groupedTabs} grouped)`),
    makeKpi(
      dupCount > 0 ? 'duplicates' : 'checkCircle',
      dupCount,
      dupCount > 0 ? 'Duplicates Found · Click to Clean' : 'No Duplicates Detected',
      dupCount > 0 ? 'kpi-card--warn' : 'kpi-card--success',
      () => {
        uiState.activeView = 'duplicates';
        renderAll();
      }
    )
  );
  root.appendChild(kpiGrid);

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.className = 'view-toolbar';

  const left = document.createElement('div');
  left.className = 'view-toolbar__left';
  const headingWrap = document.createElement('div');
  const h = document.createElement('h1');
  h.className = 'view-heading';
  h.textContent = 'Staged Tabs & Tab Groups';
  const sub = document.createElement('p');
  sub.className = 'view-subheading';
  sub.textContent = 'Inspect, reorganize, or trim tabs safely here before exporting JSON or restoring.';
  headingWrap.append(h, sub);
  left.appendChild(headingWrap);

  const right = document.createElement('div');
  right.className = 'view-toolbar__right';

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'md-btn md-btn--text md-btn--sm';
  expandBtn.append(createIcon('expandAll', 'md-icon--sm'), document.createTextNode('Expand All'));
  expandBtn.addEventListener('click', () => {
    uiState.collapsedUiBlocks.clear();
    renderAll();
  });

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'md-btn md-btn--text md-btn--sm';
  collapseBtn.append(createIcon('collapseAll', 'md-icon--sm'), document.createTextNode('Collapse All'));
  collapseBtn.addEventListener('click', () => {
    for (const w of store.currentSnapshot.windows) {
      uiState.collapsedUiBlocks.add(`${w.id}::__PINNED__`);
      uiState.collapsedUiBlocks.add(`${w.id}::__UNGROUPED__`);
      for (const g of w.groups) {
        uiState.collapsedUiBlocks.add(`${w.id}::${g.id}`);
      }
    }
    renderAll();
  });

  const orderBtn = document.createElement('button');
  orderBtn.type = 'button';
  orderBtn.className = 'md-btn md-btn--outlined md-btn--sm';
  orderBtn.title = 'Controls display order in this view only — exported JSON and browser restore always preserve your exact native browser order.';
  orderBtn.append(
    createIcon('sort', 'md-icon--sm'),
    document.createTextNode(uiState.displayOrder === 'newest-first' ? 'Order: Latest First' : 'Order: Browser Order')
  );
  orderBtn.addEventListener('click', () => {
    uiState.displayOrder = uiState.displayOrder === 'newest-first' ? 'browser-order' : 'newest-first';
    savePreferences();
    renderAll();
  });

  const densityBtn = document.createElement('button');
  densityBtn.type = 'button';
  densityBtn.className = 'md-btn md-btn--outlined md-btn--sm';
  densityBtn.append(
    createIcon('density', 'md-icon--sm'),
    document.createTextNode(uiState.density === 'compact' ? 'Comfortable' : 'Compact')
  );
  densityBtn.addEventListener('click', () => {
    uiState.density = uiState.density === 'compact' ? 'comfortable' : 'compact';
    savePreferences();
    renderAll();
  });

  const bulkToggle = document.createElement('button');
  bulkToggle.type = 'button';
  bulkToggle.className = uiState.bulkMode ? 'md-btn md-btn--primary-tonal md-btn--sm' : 'md-btn md-btn--outlined md-btn--sm';
  bulkToggle.append(createIcon('checklist', 'md-icon--sm'), document.createTextNode('Select Multiple'));
  bulkToggle.addEventListener('click', () => {
    uiState.bulkMode = !uiState.bulkMode;
    if (!uiState.bulkMode) uiState.selectedTabIds.clear();
    renderAll();
  });

  const newGrpBtn = document.createElement('button');
  newGrpBtn.type = 'button';
  newGrpBtn.className = 'md-btn md-btn--tonal md-btn--sm';
  newGrpBtn.disabled = store.currentSnapshot.windows.length === 0;
  newGrpBtn.append(createIcon('add', 'md-icon--sm'), document.createTextNode('New Group'));
  newGrpBtn.addEventListener('click', async () => {
    const defaultWinId = uiState.selectedWindowId !== 'all'
      ? uiState.selectedWindowId
      : store.currentSnapshot.windows[0]?.id;
    const res = await openGroupEditorDialog({
      mode: 'create',
      windows: store.currentSnapshot.windows,
      windowId: defaultWinId,
    });
    if (!res.confirmed || !res.value) return;
    store.createGroup(res.value.windowId, res.value);
    showSnackbar(`Created virtual group "${res.value.title || 'Untitled group'}".`, {
      actionLabel: 'Undo',
      onAction: handleUndo,
    });
  });

  right.append(expandBtn, collapseBtn, orderBtn, densityBtn, bulkToggle, newGrpBtn);
  toolbar.append(left, right);
  root.appendChild(toolbar);

  // Render Windows
  const visibleWindows = getVisibleWindows();
  const predicate = getTabFilterPredicate(dedupAnalysis);
  let totalMatchedTabs = 0;

  for (const win of visibleWindows) {
    const groupsById = new Map(win.groups.map((g) => [g.id, g]));
    const pinnedTabs = win.tabs.filter((t) => t.pinned && predicate(t, null));
    const ungroupedTabs = win.tabs.filter((t) => !t.pinned && !t.groupId && predicate(t, null));

    const groupBlocks = [];
    for (const group of win.groups) {
      const grpTabs = win.tabs.filter((t) => t.groupId === group.id && predicate(t, group));
      // Show empty group only if no active search/filter is hiding its tabs
      const hasAnyFilter = Boolean(uiState.searchQuery.trim()) || uiState.quickFilters.size > 0 || Boolean(uiState.colorFilter);
      if (grpTabs.length > 0 || (!hasAnyFilter && win.tabs.filter((t) => t.groupId === group.id).length === 0)) {
        groupBlocks.push({ group, tabs: grpTabs });
      }
    }

    const winMatched =
      pinnedTabs.length +
      ungroupedTabs.length +
      groupBlocks.reduce((acc, b) => acc + b.tabs.length, 0);
    totalMatchedTabs += winMatched;

    const hasActiveFilter = Boolean(uiState.searchQuery.trim()) || uiState.quickFilters.size > 0 || Boolean(uiState.colorFilter);
    if (hasActiveFilter && winMatched === 0) continue;

    root.appendChild(renderWindowCard(win, pinnedTabs, groupBlocks, ungroupedTabs, dedupAnalysis));
  }

  if (store.currentSnapshot.windows.length === 0) {
    root.appendChild(
      renderEmptyState(
        'tabs',
        'Staging Workspace is Empty',
        'Capture your current browser tabs (read-only) or import a JSON backup file to get started.',
        'Capture Live Browser Tabs',
        () => captureFreshLiveSnapshot({ askIfDirty: false })
      )
    );
  } else if (totalMatchedTabs === 0) {
    root.appendChild(
      renderEmptyState(
        'search',
        'No Matching Tabs Found',
        'Try clearing your search term or active quick filters to view all staged tabs and groups.',
        'Clear Filters',
        clearAllFilters
      )
    );
  }
}

function renderWindowCard(win, pinnedTabs, groupBlocks, ungroupedTabs, dedupAnalysis) {
  const card = document.createElement('section');
  card.className = 'window-card';

  const header = document.createElement('div');
  header.className = 'window-card__header';

  const titleArea = document.createElement('div');
  titleArea.className = 'window-card__title-area';
  titleArea.appendChild(createIcon('window'));

  const title = document.createElement('h2');
  title.className = 'window-card__title';
  title.textContent = win.name;
  titleArea.appendChild(title);

  const metaWrap = document.createElement('div');
  metaWrap.className = 'window-card__meta';
  const gBadge = document.createElement('span');
  gBadge.className = 'md-badge md-badge--neutral';
  gBadge.textContent = `${win.groups.length} group${win.groups.length === 1 ? '' : 's'}`;
  const tBadge = document.createElement('span');
  tBadge.className = 'md-badge md-badge--neutral';
  tBadge.textContent = `${win.tabs.length} tab${win.tabs.length === 1 ? '' : 's'}`;
  metaWrap.append(gBadge, tBadge);
  titleArea.appendChild(metaWrap);

  const actions = document.createElement('div');
  actions.className = 'window-card__actions';

  const renameBtn = document.createElement('button');
  renameBtn.type = 'button';
  renameBtn.className = 'md-icon-btn md-icon-btn--sm';
  renameBtn.title = 'Rename window label in staging';
  renameBtn.appendChild(createIcon('edit', 'md-icon--sm'));
  renameBtn.addEventListener('click', async () => {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'md-input';
    input.value = win.name;
    input.placeholder = 'Window name';
    const res = await showDialog({
      title: 'Rename Window Label',
      subtitle: 'Updates the window label inside your staging copy & exported JSON',
      icon: 'edit',
      tone: 'primary',
      body: input,
      cancelLabel: 'Cancel',
      confirmLabel: 'Save Name',
      onConfirm: () => input.value.trim() || false,
    });
    if (res.confirmed && res.value) {
      store.renameWindow(win.id, res.value);
    }
  });

  const restoreWinBtn = document.createElement('button');
  restoreWinBtn.type = 'button';
  restoreWinBtn.className = 'md-icon-btn md-icon-btn--sm';
  restoreWinBtn.title = 'Restore only this window safely in a new browser window';
  restoreWinBtn.appendChild(createIcon('restore', 'md-icon--sm'));
  restoreWinBtn.addEventListener('click', () => handleRestoreFlow(win.id));

  const deleteWinBtn = document.createElement('button');
  deleteWinBtn.type = 'button';
  deleteWinBtn.className = 'md-icon-btn md-icon-btn--sm md-icon-btn--danger';
  deleteWinBtn.title = 'Remove window from staging snapshot';
  deleteWinBtn.appendChild(createIcon('trash', 'md-icon--sm'));
  deleteWinBtn.addEventListener('click', async () => {
    const res = await showDialog({
      title: `Remove "${win.name}" from Staging?`,
      subtitle: 'Staging only — your live browser window stays untouched',
      icon: 'trash',
      tone: 'danger',
      body: [
        createCallout(
          'warning',
          'warning',
          `This removes ${win.tabs.length} tab(s) and ${win.groups.length} tab group(s) from your virtual backup draft. You can Undo anytime.`
        ),
      ],
      cancelLabel: 'Cancel',
      confirmLabel: 'Remove from Staging',
      confirmStyle: 'danger',
    });
    if (res.confirmed) {
      store.removeWindow(win.id);
      if (uiState.selectedWindowId === win.id) uiState.selectedWindowId = 'all';
      showSnackbar(`Removed "${win.name}" from staging.`, { actionLabel: 'Undo', onAction: handleUndo });
    }
  });

  actions.append(renameBtn, restoreWinBtn, deleteWinBtn);
  header.append(titleArea, actions);
  card.appendChild(header);

  const body = document.createElement('div');
  body.className = 'window-card__body';

  // Presentation-only ordering:
  // 'newest-first' displays latest tabs and latest tab groups first (reversed from native index),
  // while underlying snapshot data, JSON export, and browser restore keep exact native browser order.
  const isNewestFirst = uiState.displayOrder === 'newest-first';
  const orderedPinned = isNewestFirst ? [...pinnedTabs].reverse() : pinnedTabs;
  const orderedUngrouped = isNewestFirst ? [...ungroupedTabs].reverse() : ungroupedTabs;
  const orderedGroupBlocks = isNewestFirst
    ? [...groupBlocks].reverse().map(({ group, tabs }) => ({ group, tabs: [...tabs].reverse() }))
    : groupBlocks;

  const appendPinned = () => {
    if (orderedPinned.length > 0) {
      body.appendChild(
        renderTabSectionBlock({
          blockKey: `${win.id}::__PINNED__`,
          kind: 'pinned',
          title: 'Pinned Tabs',
          tabs: orderedPinned,
          win,
          group: null,
          dedupAnalysis,
        })
      );
    }
  };

  const appendGroups = () => {
    for (const { group, tabs } of orderedGroupBlocks) {
      body.appendChild(
        renderTabSectionBlock({
          blockKey: `${win.id}::${group.id}`,
          kind: 'group',
          title: group.title,
          tabs,
          win,
          group,
          dedupAnalysis,
        })
      );
    }
  };

  const appendUngrouped = () => {
    if (orderedUngrouped.length > 0) {
      body.appendChild(
        renderTabSectionBlock({
          blockKey: `${win.id}::__UNGROUPED__`,
          kind: 'ungrouped',
          title: 'Ungrouped Tabs',
          tabs: orderedUngrouped,
          win,
          group: null,
          dedupAnalysis,
        })
      );
    }
  };

  if (isNewestFirst) {
    appendUngrouped();
    appendGroups();
    appendPinned();
  } else {
    appendPinned();
    appendGroups();
    appendUngrouped();
  }

  card.appendChild(body);
  return card;
}

function renderTabSectionBlock({ blockKey, kind, title, tabs, win, group, dedupAnalysis }) {
  const isCollapsedUi = uiState.collapsedUiBlocks.has(blockKey);
  const safeColor = group && TAB_GROUP_COLORS[group.color] ? group.color : 'grey';

  const block = document.createElement('div');
  if (kind === 'group') {
    block.className = `group-block gcolor-${safeColor}`;
  } else if (kind === 'pinned') {
    block.className = 'group-block group-block--pinned';
  } else {
    block.className = 'group-block group-block--ungrouped';
  }

  const head = document.createElement('div');
  head.className = 'group-block__header';
  head.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    if (uiState.collapsedUiBlocks.has(blockKey)) {
      uiState.collapsedUiBlocks.delete(blockKey);
    } else {
      uiState.collapsedUiBlocks.add(blockKey);
    }
    renderAll();
  });

  const left = document.createElement('div');
  left.className = 'group-block__left';

  const chev = document.createElement('span');
  chev.className = 'group-block__chevron';
  chev.appendChild(createIcon(isCollapsedUi ? 'chevronRight' : 'chevronDown', 'md-icon--sm'));
  left.appendChild(chev);

  if (kind === 'group') {
    const dot = document.createElement('span');
    dot.className = `group-dot gcolor-${safeColor}`;
    left.appendChild(dot);
  } else if (kind === 'pinned') {
    left.appendChild(createIcon('pin', 'md-icon--sm'));
  }

  const titleEl = document.createElement('span');
  titleEl.className = 'group-block__title';
  if (kind === 'group' && !title?.trim()) {
    titleEl.textContent = 'Untitled group';
    titleEl.classList.add('group-block__title--untitled');
  } else {
    titleEl.textContent = title;
  }
  left.appendChild(titleEl);

  const badges = document.createElement('div');
  badges.className = 'group-block__badges';

  const countBadge = document.createElement('span');
  countBadge.className = 'md-badge md-badge--neutral';
  countBadge.textContent = `${tabs.length} tab${tabs.length === 1 ? '' : 's'}`;
  badges.appendChild(countBadge);

  if (kind === 'group' && group) {
    if (group.collapsed) {
      const colBadge = document.createElement('span');
      colBadge.className = 'md-badge md-badge--primary';
      colBadge.title = 'This group is saved as collapsed in Chrome/Edge';
      colBadge.textContent = 'Collapsed in Browser';
      badges.appendChild(colBadge);
    }

    const dupInGroup = tabs.filter((t) => dedupAnalysis.duplicateTabIds.has(t.id)).length;
    if (dupInGroup > 0) {
      const dBadge = document.createElement('span');
      dBadge.className = 'md-badge md-badge--warning';
      dBadge.textContent = `${dupInGroup} duplicate${dupInGroup === 1 ? '' : 's'}`;
      badges.appendChild(dBadge);
    }
  }
  left.appendChild(badges);

  const actions = document.createElement('div');
  actions.className = 'group-block__actions';

  if (kind === 'group' && group) {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'md-icon-btn md-icon-btn--sm';
    editBtn.title = 'Edit group title, color, or collapsed state';
    editBtn.appendChild(createIcon('edit', 'md-icon--sm'));
    editBtn.addEventListener('click', async () => {
      const res = await openGroupEditorDialog({
        mode: 'edit',
        windows: store.currentSnapshot.windows,
        windowId: win.id,
        group,
      });
      if (res.confirmed && res.value) {
        store.updateGroup(win.id, group.id, res.value);
        showSnackbar(`Updated group "${res.value.title || 'Untitled group'}".`);
      }
    });

    const ungroupBtn = document.createElement('button');
    ungroupBtn.type = 'button';
    ungroupBtn.className = 'md-icon-btn md-icon-btn--sm';
    ungroupBtn.title = 'Ungroup tabs in staging (keeps tabs)';
    ungroupBtn.appendChild(createIcon('ungroup', 'md-icon--sm'));
    ungroupBtn.addEventListener('click', async () => {
      const res = await showDialog({
        title: `Ungroup "${group.title || 'Untitled group'}" in Staging?`,
        subtitle: 'Tabs will be moved to Ungrouped in your staging copy',
        icon: 'ungroup',
        tone: 'primary',
        body: `All ${tabs.length} tab(s) inside this group will be kept as ungrouped tabs in ${win.name}. Your live browser tabs remain untouched.`,
        cancelLabel: 'Cancel',
        confirmLabel: 'Ungroup in Staging',
        confirmStyle: 'filled',
      });
      if (res.confirmed) {
        store.removeGroup(win.id, group.id, { deleteTabs: false });
        showSnackbar('Group ungrouped in staging.', { actionLabel: 'Undo', onAction: handleUndo });
      }
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'md-icon-btn md-icon-btn--sm md-icon-btn--danger';
    delBtn.title = 'Remove group and its tabs from staging';
    delBtn.appendChild(createIcon('trash', 'md-icon--sm'));
    delBtn.addEventListener('click', async () => {
      const res = await showDialog({
        title: `Delete Group "${group.title || 'Untitled group'}" from Staging?`,
        subtitle: 'Staging only — live browser tabs are never closed',
        icon: 'trash',
        tone: 'danger',
        body: [
          createCallout(
            'warning',
            'warning',
            `This removes the group and all ${tabs.length} tab(s) inside it from your virtual staging backup. You can Undo anytime.`
          ),
        ],
        extraActions: [
          { id: 'ungroup-instead', label: 'Ungroup & Keep Tabs', style: 'outlined' },
        ],
        cancelLabel: 'Cancel',
        confirmLabel: 'Delete Group & Tabs',
        confirmStyle: 'danger',
      });
      if (res.action === 'ungroup-instead') {
        store.removeGroup(win.id, group.id, { deleteTabs: false });
        showSnackbar('Ungrouped tabs in staging.', { actionLabel: 'Undo', onAction: handleUndo });
      } else if (res.confirmed) {
        store.removeGroup(win.id, group.id, { deleteTabs: true });
        showSnackbar(`Removed group "${group.title || 'Untitled group'}" from staging.`, {
          actionLabel: 'Undo',
          onAction: handleUndo,
        });
      }
    });

    actions.append(editBtn, ungroupBtn, delBtn);
  } else if (kind === 'ungrouped' && tabs.length > 0) {
    const groupAllBtn = document.createElement('button');
    groupAllBtn.type = 'button';
    groupAllBtn.className = 'md-btn md-btn--text md-btn--sm';
    groupAllBtn.textContent = 'Group All…';
    groupAllBtn.addEventListener('click', async () => {
      const res = await openGroupEditorDialog({
        mode: 'create',
        windows: store.currentSnapshot.windows,
        windowId: win.id,
      });
      if (res.confirmed && res.value) {
        store.createGroup(win.id, {
          ...res.value,
          tabIds: tabs.map((t) => t.id),
        });
        showSnackbar(`Grouped ${tabs.length} ungrouped tab(s) in staging.`, {
          actionLabel: 'Undo',
          onAction: handleUndo,
        });
      }
    });
    actions.appendChild(groupAllBtn);
  }

  head.append(left, actions);
  block.appendChild(head);

  if (!isCollapsedUi) {
    const list = document.createElement('div');
    list.className = 'group-block__list';
    for (const tab of tabs) {
      list.appendChild(renderTabRow(tab, win, group, dedupAnalysis));
    }
    if (tabs.length === 0) {
      const emptyRow = document.createElement('div');
      emptyRow.style.padding = '12px 16px';
      emptyRow.style.fontSize = '12.5px';
      emptyRow.style.color = 'var(--md-sys-color-on-surface-muted)';
      emptyRow.textContent = 'Empty virtual group — move tabs here or delete it.';
      list.appendChild(emptyRow);
    }
    block.appendChild(list);
  }

  return block;
}

function renderTabRow(tab, win, group, dedupAnalysis) {
  const dupStatus = dedupAnalysis.tabStatusMap.get(tab.id);
  const isSelected = uiState.selectedTabIds.has(tab.id);
  const urlInfo = classifyUrl(tab.url);

  const row = document.createElement('div');
  row.className = 'tab-row';
  row.dataset.tabId = tab.id;
  if (dupStatus?.status === 'duplicate') row.classList.add('tab-row--duplicate');
  if (isSelected) row.classList.add('tab-row--selected');

  if (uiState.bulkMode) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'tab-row__check';
    cb.checked = isSelected;
    cb.setAttribute('aria-label', `Select ${tab.title}`);
    cb.addEventListener('change', () => {
      if (cb.checked) uiState.selectedTabIds.add(tab.id);
      else uiState.selectedTabIds.delete(tab.id);
      renderAll();
    });
    row.appendChild(cb);
  }

  row.appendChild(createFaviconNode(tab));

  const info = document.createElement('div');
  info.className = 'tab-row__info';

  const titleEl = document.createElement('div');
  titleEl.className = 'tab-row__title';
  titleEl.textContent = tab.title || tab.url;
  titleEl.title = tab.title || tab.url;

  const urlEl = document.createElement('div');
  urlEl.className = 'tab-row__url';
  urlEl.textContent = tab.url;
  urlEl.title = tab.url;

  info.append(titleEl, urlEl);
  row.appendChild(info);

  // Status badges
  const badges = document.createElement('div');
  badges.className = 'tab-row__badges';

  if (dupStatus?.status === 'duplicate') {
    const b = document.createElement('span');
    b.className = 'md-badge md-badge--warning';
    b.title = dupStatus.keptInGroupTitle
      ? `Redundant copy — primary copy kept in group "${dupStatus.keptInGroupTitle}"`
      : `Redundant copy — primary copy kept in ${dupStatus.keptInWindowName}`;
    b.textContent = 'Duplicate';
    badges.appendChild(b);
  } else if (dupStatus?.status === 'kept') {
    const b = document.createElement('span');
    b.className = 'md-badge md-badge--success';
    b.title = `${dupStatus.reason} (${dupStatus.copyCount} copies total)`;
    b.textContent = 'Kept Primary';
    badges.appendChild(b);
  }

  if (tab.pinned) {
    const b = document.createElement('span');
    b.className = 'md-badge md-badge--primary';
    b.textContent = 'Pinned';
    badges.appendChild(b);
  }

  if (tab.discarded) {
    const b = document.createElement('span');
    b.className = 'md-badge md-badge--neutral';
    b.title = 'Edge / Chrome Sleeping Tab';
    b.textContent = 'Sleeping';
    badges.appendChild(b);
  }

  if (urlInfo.internal) {
    const b = document.createElement('span');
    b.className = 'md-badge md-badge--neutral';
    b.textContent = 'Internal';
    badges.appendChild(b);
  }

  if (badges.childElementCount > 0) {
    row.appendChild(badges);
  }

  // Row Actions (Staging Only)
  const actions = document.createElement('div');
  actions.className = 'tab-row__actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'md-icon-btn md-icon-btn--sm';
  copyBtn.title = 'Copy URL';
  copyBtn.appendChild(createIcon('copy', 'md-icon--sm'));
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(tab.url);
      showSnackbar('Copied URL to clipboard.');
    } catch {
      showSnackbar('Unable to copy URL.', { tone: 'error' });
    }
  });

  const moveBtn = document.createElement('button');
  moveBtn.type = 'button';
  moveBtn.className = 'md-icon-btn md-icon-btn--sm';
  moveBtn.title = 'Move tab to another group or window (staging)';
  moveBtn.appendChild(createIcon('swap', 'md-icon--sm'));
  moveBtn.addEventListener('click', async () => {
    const res = await openMoveTabsDialog({
      tabCount: 1,
      windows: store.currentSnapshot.windows,
      currentWindowId: win.id,
      currentGroupId: group?.id || '',
    });
    if (res.confirmed && res.value) {
      store.moveTabsToGroup([tab.id], res.value.windowId, res.value.groupId);
      showSnackbar('Moved tab in staging.', { actionLabel: 'Undo', onAction: handleUndo });
    }
  });

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'md-icon-btn md-icon-btn--sm md-icon-btn--danger';
  delBtn.title = 'Remove tab from staging snapshot (live browser untouched)';
  delBtn.appendChild(createIcon('trash', 'md-icon--sm'));
  delBtn.addEventListener('click', () => {
    store.removeTab(win.id, tab.id);
    uiState.selectedTabIds.delete(tab.id);
    showSnackbar('Removed tab from staging (live browser untouched).', {
      actionLabel: 'Undo',
      onAction: handleUndo,
    });
  });

  actions.append(copyBtn, moveBtn, delBtn);
  row.appendChild(actions);

  return row;
}

// --- View 2: Smart Duplicate Finder ---

function renderDuplicatesView(root, dedupAnalysis) {
  const { summary, clusters, options } = dedupAnalysis;

  const hero = document.createElement('section');
  hero.className = 'dedup-hero';

  const top = document.createElement('div');
  top.className = 'dedup-hero__top';

  const textCol = document.createElement('div');
  const title = document.createElement('h1');
  title.className = 'view-heading';
  title.textContent = 'Smart Duplicate Analyzer';
  const desc = document.createElement('p');
  desc.className = 'view-subheading';
  desc.textContent =
    'Automatically keeps the copy inside your primary tab group (most tabs) and flags redundant copies for safe removal in staging only.';
  textCol.append(title, desc);

  const ctaWrap = document.createElement('div');
  ctaWrap.style.display = 'flex';
  ctaWrap.style.alignItems = 'center';
  ctaWrap.style.gap = '10px';

  const cleanBtn = document.createElement('button');
  cleanBtn.type = 'button';
  cleanBtn.className = 'md-btn md-btn--filled';
  cleanBtn.disabled = summary.totalDuplicateTabsToRemove === 0;
  cleanBtn.append(
    createIcon('sparkle', 'md-icon--sm'),
    document.createTextNode(
      summary.totalDuplicateTabsToRemove > 0
        ? `Remove ${summary.totalDuplicateTabsToRemove} Duplicate${summary.totalDuplicateTabsToRemove === 1 ? '' : 's'} (Staging)`
        : 'All Clean'
    )
  );
  cleanBtn.addEventListener('click', handleApplyDeduplication);
  ctaWrap.appendChild(cleanBtn);

  top.append(textCol, ctaWrap);
  hero.appendChild(top);

  // Strategy & Matching Controls
  const controls = document.createElement('div');
  controls.className = 'dedup-hero__controls';

  const stratRow = document.createElement('div');
  stratRow.className = 'dedup-control-row';
  const stratLbl = document.createElement('span');
  stratLbl.className = 'dedup-control-label';
  stratLbl.textContent = 'Keep Rule';
  stratRow.appendChild(stratLbl);

  const strategies = [
    ['best-group', 'Best Group (Most Tabs · Recommended)'],
    ['pinned-first', 'Pinned First, Then Best Group'],
    ['first-seen', 'First Occurrence'],
  ];

  for (const [id, label] of strategies) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `md-chip${options.strategy === id ? ' md-chip--selected' : ''}`;
    if (options.strategy === id) chip.appendChild(createIcon('check', 'md-icon--sm'));
    chip.appendChild(document.createTextNode(label));
    chip.addEventListener('click', () => {
      uiState.dedupOptions.strategy = id;
      uiState.dedupOverrides = {};
      savePreferences();
      renderAll();
    });
    stratRow.appendChild(chip);
  }
  controls.appendChild(stratRow);

  const matchRow = document.createElement('div');
  matchRow.className = 'dedup-control-row';
  const matchLbl = document.createElement('span');
  matchLbl.className = 'dedup-control-label';
  matchLbl.textContent = 'Matching';
  matchRow.appendChild(matchLbl);

  const toggles = [
    ['normalizeTrailingSlash', 'Normalize trailing slash'],
    ['ignoreHash', 'Ignore #hash fragments'],
    ['ignoreTrackingParams', 'Ignore tracking params (utm_*)'],
    ['removeEmptyGroups', 'Auto-remove emptied groups'],
  ];

  for (const [key, label] of toggles) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `md-chip${uiState.dedupOptions[key] ? ' md-chip--selected' : ''}`;
    if (uiState.dedupOptions[key]) chip.appendChild(createIcon('check', 'md-icon--sm'));
    chip.appendChild(document.createTextNode(label));
    chip.addEventListener('click', () => {
      uiState.dedupOptions[key] = !uiState.dedupOptions[key];
      savePreferences();
      renderAll();
    });
    matchRow.appendChild(chip);
  }
  controls.appendChild(matchRow);
  hero.appendChild(controls);
  root.appendChild(hero);

  // Filter clusters by search query if active
  const query = uiState.searchQuery.trim().toLowerCase();
  const visibleClusters = query
    ? clusters.filter(
        (c) =>
          c.displayTitle.toLowerCase().includes(query) ||
          c.normalizedUrl.toLowerCase().includes(query) ||
          c.items.some((i) => (i.groupTitle || '').toLowerCase().includes(query))
      )
    : clusters;

  if (clusters.length === 0) {
    root.appendChild(
      renderEmptyState(
        'checkCircle',
        'No Duplicate Tabs Detected!',
        'Every staged URL is unique under your current matching rules. You are ready to export a spotless JSON backup.',
        'Export Clean JSON Backup',
        handleExportFlow,
        true
      )
    );
    return;
  }

  if (visibleClusters.length === 0) {
    root.appendChild(
      renderEmptyState(
        'search',
        'No Matching Duplicate Clusters',
        'Clear your search query to view all detected duplicates.',
        'Clear Search',
        clearAllFilters
      )
    );
    return;
  }

  // Summary Callout
  const summaryCallout = createCallout(
    'info',
    'info',
    `Found ${summary.clusterCount} duplicated URL${summary.clusterCount === 1 ? '' : 's'} (${summary.totalDuplicateTabsToRemove} redundant copy${summary.totalDuplicateTabsToRemove === 1 ? '' : 's'} marked for staging removal${
      dedupAnalysis.emptiedGroups.length > 0 && uiState.dedupOptions.removeEmptyGroups
        ? `, cleaning ${dedupAnalysis.emptiedGroups.length} emptied group${dedupAnalysis.emptiedGroups.length === 1 ? '' : 's'}`
        : ''
    }). Click "Keep This Instead" on any row to override the automatic selection.`
  );
  root.appendChild(summaryCallout);

  const list = document.createElement('div');
  list.className = 'cluster-list';

  for (const cluster of visibleClusters) {
    const card = document.createElement('article');
    card.className = `cluster-card${cluster.skipped ? ' cluster-card--skipped' : ''}`;

    const head = document.createElement('div');
    head.className = 'cluster-card__head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cluster-card__title-wrap';
    titleWrap.appendChild(createFaviconNode({ favIconUrl: cluster.favIconUrl, url: cluster.normalizedUrl, title: cluster.displayTitle }));

    const titles = document.createElement('div');
    titles.className = 'cluster-card__titles';
    const ct = document.createElement('div');
    ct.className = 'cluster-card__title';
    ct.textContent = cluster.displayTitle;
    const cu = document.createElement('div');
    cu.className = 'cluster-card__url';
    cu.textContent = cluster.normalizedUrl;
    cu.title = cluster.normalizedUrl;
    titles.append(ct, cu);
    titleWrap.appendChild(titles);

    const headRight = document.createElement('div');
    headRight.style.display = 'flex';
    headRight.style.alignItems = 'center';
    headRight.style.gap = '8px';

    const copiesBadge = document.createElement('span');
    copiesBadge.className = 'md-badge md-badge--warning';
    copiesBadge.textContent = `${cluster.totalCopies} copies`;
    headRight.appendChild(copiesBadge);

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = cluster.skipped ? 'md-btn md-btn--primary-tonal md-btn--sm' : 'md-btn md-btn--outlined md-btn--sm';
    skipBtn.textContent = cluster.skipped ? 'Skipped (Keep All)' : 'Keep All';
    skipBtn.addEventListener('click', () => {
      if (cluster.skipped) {
        delete uiState.dedupOverrides[cluster.normalizedUrl];
      } else {
        uiState.dedupOverrides[cluster.normalizedUrl] = '__SKIP__';
      }
      renderAll();
    });
    headRight.appendChild(skipBtn);

    head.append(titleWrap, headRight);
    card.appendChild(head);

    const itemsWrap = document.createElement('div');
    itemsWrap.className = 'cluster-card__items';

    for (const item of cluster.items) {
      const row = document.createElement('div');
      row.className = `cluster-item cluster-item--${item.action}`;

      const itemLeft = document.createElement('div');
      itemLeft.className = 'cluster-item__left';

      const actionBadge = document.createElement('span');
      if (item.action === 'keep') {
        actionBadge.className = 'md-badge md-badge--success';
        actionBadge.textContent = 'KEEP';
      } else if (item.action === 'remove') {
        actionBadge.className = 'md-badge md-badge--error';
        actionBadge.textContent = 'REMOVE';
      } else {
        actionBadge.className = 'md-badge md-badge--neutral';
        actionBadge.textContent = 'SKIPPED';
      }
      itemLeft.appendChild(actionBadge);

      if (item.isGrouped) {
        itemLeft.appendChild(
          createGroupPill(item.groupTitle, item.groupColor, `${item.groupTotalTabCount} tabs`)
        );
      } else {
        const ungrp = document.createElement('span');
        ungrp.className = 'md-badge md-badge--neutral';
        ungrp.textContent = item.tab.pinned ? 'Pinned · Ungrouped' : 'Ungrouped';
        itemLeft.appendChild(ungrp);
      }

      const winPill = document.createElement('span');
      winPill.className = 'md-badge md-badge--neutral';
      winPill.textContent = `${item.windowName} · Tab #${item.tabIndex + 1}`;
      itemLeft.appendChild(winPill);

      const reason = document.createElement('span');
      reason.style.fontSize = '12.5px';
      reason.style.color = 'var(--md-sys-color-on-surface-variant)';
      reason.textContent = item.reason;
      itemLeft.appendChild(reason);

      const itemRight = document.createElement('div');
      itemRight.className = 'cluster-item__right';

      if (item.action !== 'keep') {
        const keepInsteadBtn = document.createElement('button');
        keepInsteadBtn.type = 'button';
        keepInsteadBtn.className = 'md-btn md-btn--text md-btn--sm';
        keepInsteadBtn.textContent = 'Keep This Instead';
        keepInsteadBtn.addEventListener('click', () => {
          uiState.dedupOverrides[cluster.normalizedUrl] = item.tabId;
          renderAll();
        });
        itemRight.appendChild(keepInsteadBtn);
      } else if (cluster.manualOverride) {
        const resetPickBtn = document.createElement('button');
        resetPickBtn.type = 'button';
        resetPickBtn.className = 'md-btn md-btn--text md-btn--sm';
        resetPickBtn.textContent = 'Use Recommended';
        resetPickBtn.addEventListener('click', () => {
          delete uiState.dedupOverrides[cluster.normalizedUrl];
          renderAll();
        });
        itemRight.appendChild(resetPickBtn);
      }

      row.append(itemLeft, itemRight);
      itemsWrap.appendChild(row);
    }

    card.appendChild(itemsWrap);
    list.appendChild(card);
  }

  root.appendChild(list);
}

// --- View 3: Tab Groups Overview ---

function renderGroupsView(root) {
  const toolbar = document.createElement('div');
  toolbar.className = 'view-toolbar';
  const titleWrap = document.createElement('div');
  const h = document.createElement('h1');
  h.className = 'view-heading';
  h.textContent = 'Tab Groups Overview';
  const sub = document.createElement('p');
  sub.className = 'view-subheading';
  sub.textContent = 'Manage Chrome & Microsoft Edge tab groups, colors, collapsed states, and merge duplicate group names safely in staging.';
  titleWrap.append(h, sub);

  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.className = 'md-btn md-btn--filled md-btn--sm';
  createBtn.disabled = store.currentSnapshot.windows.length === 0;
  createBtn.append(createIcon('add', 'md-icon--sm'), document.createTextNode('New Virtual Group'));
  createBtn.addEventListener('click', async () => {
    const res = await openGroupEditorDialog({
      mode: 'create',
      windows: store.currentSnapshot.windows,
      windowId: store.currentSnapshot.windows[0]?.id,
    });
    if (res.confirmed && res.value) {
      store.createGroup(res.value.windowId, res.value);
      showSnackbar(`Created group "${res.value.title || 'Untitled group'}".`);
    }
  });

  toolbar.append(titleWrap, createBtn);
  root.appendChild(toolbar);

  // Saved Tab Groups Collector Helper Hint (when Collector is not yet running)
  if (!uiState.collector.active) {
    const hint = document.createElement('section');
    hint.className = 'saved-groups-hint';
    const textWrap = document.createElement('div');
    textWrap.className = 'saved-groups-hint__text';
    textWrap.appendChild(createIcon('radar'));
    const msg = document.createElement('div');
    const strong = document.createElement('strong');
    strong.style.color = 'var(--md-sys-color-on-surface)';
    strong.textContent = 'Have closed Saved Tab Groups in your browser menu? ';
    const detail = document.createElement('span');
    detail.textContent =
      'Chrome & Microsoft Edge restrict extensions from reading closed Saved Tab Groups directly. Start Live Collector and click them open from the Tab Groups menu—Tab Manager captures each one automatically into Staging.';
    msg.append(strong, detail);
    textWrap.appendChild(msg);

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'md-btn md-btn--primary-tonal md-btn--sm';
    startBtn.append(createIcon('radar', 'md-icon--sm'), document.createTextNode('Start Saved Group Collector'));
    startBtn.addEventListener('click', startSavedGroupCollector);

    hint.append(textWrap, startBtn);
    root.appendChild(hint);
  }

  // Smart Same-Name Group Merge Suggestions
  const mergeSuggestions = findMergeableSameNameGroups(store.currentSnapshot, uiState.dedupOptions);
  if (mergeSuggestions.length > 0) {
    const banner = document.createElement('section');
    banner.className = 'merge-banner';

    const bTitle = document.createElement('div');
    bTitle.style.display = 'flex';
    bTitle.style.alignItems = 'center';
    bTitle.style.gap = '8px';
    bTitle.style.fontWeight = '600';
    bTitle.append(
      createIcon('merge'),
      document.createTextNode(`Same-Named Tab Groups Detected (${mergeSuggestions.length})`)
    );
    banner.appendChild(bTitle);

    for (const sug of mergeSuggestions) {
      const row = document.createElement('div');
      row.className = 'merge-row';

      const info = document.createElement('div');
      info.style.display = 'flex';
      info.style.alignItems = 'center';
      info.style.gap = '10px';
      info.style.flexWrap = 'wrap';
      info.appendChild(createGroupPill(sug.primary.title, sug.primary.color, `Primary · ${sug.primary.totalTabCount} tabs`));
      const detail = document.createElement('span');
      detail.style.fontSize = '13px';
      detail.style.color = 'var(--md-sys-color-on-surface-variant)';
      detail.textContent = `${sug.totalGroups} groups named "${sug.title}" — merge ${sug.tabsToMove} tab(s) into ${sug.primary.windowName}'s largest group?`;
      info.appendChild(detail);

      const mergeBtn = document.createElement('button');
      mergeBtn.type = 'button';
      mergeBtn.className = 'md-btn md-btn--tonal md-btn--sm';
      mergeBtn.textContent = 'Merge into Primary (Staging)';
      mergeBtn.addEventListener('click', async () => {
        const confirm = await showDialog({
          title: `Merge "${sug.title}" Groups in Staging?`,
          subtitle: 'Consolidates tabs into the largest primary group without touching live browser tabs',
          icon: 'merge',
          tone: 'primary',
          body: `Move ${sug.tabsToMove} tab(s) from ${sug.secondary.length} smaller "${sug.title}" group(s) into "${sug.primary.title}" in ${sug.primary.windowName} (${sug.primary.totalTabCount} tabs). You can then run Duplicate Finder to clean any overlapping URLs.`,
          cancelLabel: 'Cancel',
          confirmLabel: 'Merge Groups',
          confirmStyle: 'filled',
        });
        if (confirm.confirmed) {
          store.mergeGroupsIntoPrimary(
            sug.primary.windowId,
            sug.primary.groupId,
            sug.secondary.map((s) => ({ windowId: s.windowId, groupId: s.groupId }))
          );
          showSnackbar(`Merged "${sug.title}" groups into primary group in staging.`, {
            actionLabel: 'Undo',
            onAction: handleUndo,
          });
        }
      });

      row.append(info, mergeBtn);
      banner.appendChild(row);
    }
    root.appendChild(banner);
  }

  // Collect groups across visible windows (respecting presentation displayOrder)
  const query = uiState.searchQuery.trim().toLowerCase();
  const isNewestFirst = uiState.displayOrder === 'newest-first';
  const groupCardsData = [];
  for (const win of getVisibleWindows()) {
    const orderedGroups = isNewestFirst ? [...win.groups].reverse() : win.groups;
    for (const grp of orderedGroups) {
      if (uiState.colorFilter && grp.color !== uiState.colorFilter) continue;
      const rawTabs = win.tabs.filter((t) => t.groupId === grp.id);
      const tabs = isNewestFirst ? [...rawTabs].reverse() : rawTabs;
      if (query) {
        const hay = `${grp.title || ''} ${tabs.map((t) => `${t.title} ${t.url}`).join(' ')}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      groupCardsData.push({ win, grp, tabs });
    }
  }

  if (groupCardsData.length === 0) {
    root.appendChild(
      renderEmptyState(
        'folderGroup',
        'No Tab Groups Found',
        'Create a virtual tab group or capture a browser window that contains Chrome/Edge tab groups.',
        'Back to Tabs & Groups',
        () => {
          uiState.activeView = 'organizer';
          renderAll();
        }
      )
    );
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'groups-grid';

  for (const { win, grp, tabs } of groupCardsData) {
    const safeColor = TAB_GROUP_COLORS[grp.color] ? grp.color : 'grey';
    const card = document.createElement('article');
    card.className = `group-overview-card gcolor-${safeColor}`;

    const head = document.createElement('div');
    head.className = 'group-overview-card__head';

    const left = document.createElement('div');
    const titleEl = document.createElement('div');
    titleEl.className = 'group-overview-card__title';
    const dot = document.createElement('span');
    dot.className = `group-dot gcolor-${safeColor}`;
    const nameSpan = document.createElement('span');
    nameSpan.textContent = grp.title?.trim() || 'Untitled group';
    if (!grp.title?.trim()) nameSpan.style.fontStyle = 'italic';
    titleEl.append(dot, nameSpan);

    const subMeta = document.createElement('div');
    subMeta.style.display = 'flex';
    subMeta.style.gap = '6px';
    subMeta.style.marginTop = '6px';
    subMeta.style.flexWrap = 'wrap';

    const winBadge = document.createElement('span');
    winBadge.className = 'md-badge md-badge--neutral';
    winBadge.textContent = win.name;

    const cntBadge = document.createElement('span');
    cntBadge.className = 'md-badge md-badge--neutral';
    cntBadge.textContent = `${tabs.length} tab${tabs.length === 1 ? '' : 's'}`;

    subMeta.append(winBadge, cntBadge);
    if (grp.collapsed) {
      const colBadge = document.createElement('span');
      colBadge.className = 'md-badge md-badge--primary';
      colBadge.textContent = 'Collapsed';
      subMeta.appendChild(colBadge);
    }

    left.append(titleEl, subMeta);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'md-icon-btn md-icon-btn--sm';
    editBtn.title = 'Edit group';
    editBtn.appendChild(createIcon('edit', 'md-icon--sm'));
    editBtn.addEventListener('click', async () => {
      const res = await openGroupEditorDialog({
        mode: 'edit',
        windows: store.currentSnapshot.windows,
        windowId: win.id,
        group: grp,
      });
      if (res.confirmed && res.value) {
        store.updateGroup(win.id, grp.id, res.value);
      }
    });

    head.append(left, editBtn);
    card.appendChild(head);

    const preview = document.createElement('div');
    preview.className = 'group-overview-card__preview';
    for (const tab of tabs.slice(0, 5)) {
      const item = document.createElement('div');
      item.className = 'group-preview-item';
      item.appendChild(createFaviconNode(tab));
      const span = document.createElement('span');
      span.style.overflow = 'hidden';
      span.style.textOverflow = 'ellipsis';
      span.textContent = tab.title || getDisplayDomain(tab.url);
      item.appendChild(span);
      preview.appendChild(item);
    }
    if (tabs.length > 5) {
      const more = document.createElement('div');
      more.style.fontSize = '12px';
      more.style.color = 'var(--md-sys-color-on-surface-muted)';
      more.textContent = `+${tabs.length - 5} more tabs`;
      preview.appendChild(more);
    }
    card.appendChild(preview);

    const foot = document.createElement('div');
    foot.className = 'group-overview-card__foot';

    const inspectBtn = document.createElement('button');
    inspectBtn.type = 'button';
    inspectBtn.className = 'md-btn md-btn--text md-btn--sm';
    inspectBtn.textContent = 'Inspect Tabs';
    inspectBtn.addEventListener('click', () => {
      uiState.selectedWindowId = win.id;
      uiState.collapsedUiBlocks.delete(`${win.id}::${grp.id}`);
      uiState.activeView = 'organizer';
      renderAll();
    });

    const toggleCollapseBtn = document.createElement('button');
    toggleCollapseBtn.type = 'button';
    toggleCollapseBtn.className = 'md-btn md-btn--outlined md-btn--sm';
    toggleCollapseBtn.textContent = grp.collapsed ? 'Set Expanded' : 'Set Collapsed';
    toggleCollapseBtn.title = 'Controls whether this group opens collapsed when restored in Chrome/Edge';
    toggleCollapseBtn.addEventListener('click', () => {
      store.updateGroup(win.id, grp.id, { collapsed: !grp.collapsed });
      showSnackbar(`Group will restore ${!grp.collapsed ? 'collapsed' : 'expanded'}.`);
    });

    foot.append(inspectBtn, toggleCollapseBtn);
    card.appendChild(foot);
    grid.appendChild(card);
  }

  root.appendChild(grid);
}

// --- View 4: Backup & Restore Hub ---

function renderBackupHubView(root, stats, dedupAnalysis) {
  const headingWrap = document.createElement('div');
  const h = document.createElement('h1');
  h.className = 'view-heading';
  h.textContent = 'Backup, Import & Safe Restore';
  const sub = document.createElement('p');
  sub.className = 'view-subheading';
  sub.textContent = 'Portable JSON backups with full Chrome & Microsoft Edge tab group compatibility.';
  headingWrap.append(h, sub);
  root.appendChild(headingWrap);

  const hubGrid = document.createElement('div');
  hubGrid.className = 'hub-grid';

  // Card 1: Export JSON
  const expCard = document.createElement('section');
  expCard.className = 'hub-card';
  const expIcon = document.createElement('div');
  expIcon.className = 'hub-card__icon';
  expIcon.appendChild(createIcon('download', 'md-icon--xl'));
  const expTitle = document.createElement('h2');
  expTitle.className = 'hub-card__title';
  expTitle.textContent = 'Export Managed Snapshot (JSON)';
  const expDesc = document.createElement('p');
  expDesc.className = 'hub-card__desc';
  expDesc.textContent = `Save your curated ${stats.tabs} tab(s) across ${stats.groups} tab group(s) and ${stats.windows} window(s) into a structured, human-readable .json file.`;

  const expMeta = document.createElement('div');
  expMeta.style.display = 'flex';
  expMeta.style.gap = '6px';
  expMeta.style.flexWrap = 'wrap';
  const verBadge = document.createElement('span');
  verBadge.className = 'md-badge md-badge--neutral';
  verBadge.textContent = 'Tab Manager JSON v1.0';
  expMeta.appendChild(verBadge);
  if (dedupAnalysis.summary.totalDuplicateTabsToRemove === 0) {
    const cleanBadge = document.createElement('span');
    cleanBadge.className = 'md-badge md-badge--success';
    cleanBadge.textContent = 'Duplicate-free';
    expMeta.appendChild(cleanBadge);
  } else {
    const dupWarn = document.createElement('span');
    dupWarn.className = 'md-badge md-badge--warning';
    dupWarn.textContent = `${dedupAnalysis.summary.totalDuplicateTabsToRemove} duplicates remaining`;
    expMeta.appendChild(dupWarn);
  }

  const expBtn = document.createElement('button');
  expBtn.type = 'button';
  expBtn.className = 'md-btn md-btn--filled';
  expBtn.style.marginTop = 'auto';
  expBtn.append(createIcon('download', 'md-icon--sm'), document.createTextNode('Export JSON Backup'));
  expBtn.addEventListener('click', handleExportFlow);

  expCard.append(expIcon, expTitle, expDesc, expMeta, expBtn);

  // Card 2: Import JSON
  const impCard = document.createElement('section');
  impCard.className = 'hub-card';
  const impIcon = document.createElement('div');
  impIcon.className = 'hub-card__icon hub-card__icon--tertiary';
  impIcon.appendChild(createIcon('upload', 'md-icon--xl'));
  const impTitle = document.createElement('h2');
  impTitle.className = 'hub-card__title';
  impTitle.textContent = 'Import JSON Backup';
  const impDesc = document.createElement('p');
  impDesc.className = 'hub-card__desc';
  impDesc.textContent = 'Load any Tab Manager .json backup safely into the virtual workspace to inspect, merge with current tabs, deduplicate, or restore later.';

  const dropzone = document.createElement('div');
  dropzone.className = 'dropzone';
  dropzone.setAttribute('role', 'button');
  dropzone.tabIndex = 0;
  dropzone.append(createIcon('fileJson', 'md-icon--xl'));
  const dzTitle = document.createElement('strong');
  dzTitle.textContent = 'Click to choose a .json file';
  const dzSub = document.createElement('span');
  dzSub.style.fontSize = '12px';
  dzSub.style.color = 'var(--md-sys-color-on-surface-muted)';
  dzSub.textContent = 'Or drag & drop anywhere on this window';
  dropzone.append(dzTitle, dzSub);
  dropzone.addEventListener('click', () => document.getElementById('json-file-input').click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      document.getElementById('json-file-input').click();
    }
  });

  impCard.append(impIcon, impTitle, impDesc, dropzone);

  // Card 3: Safe Restore
  const resCard = document.createElement('section');
  resCard.className = 'hub-card';
  const resIcon = document.createElement('div');
  resIcon.className = 'hub-card__icon hub-card__icon--success';
  resIcon.appendChild(createIcon('restore', 'md-icon--xl'));
  const resTitle = document.createElement('h2');
  resTitle.className = 'hub-card__title';
  resTitle.textContent = 'Safe Restore to Browser';
  const resDesc = document.createElement('p');
  resDesc.className = 'hub-card__desc';
  resDesc.textContent = `Reopen staged windows, tab groups (titles, colors, collapsed state), and pinned tabs into brand-new ${detectBrowser().name} window(s). Existing open tabs are never touched.`;

  const resCallout = createCallout(
    'success',
    'shieldCheck',
    'Selective restore lets you choose exact windows & tab groups before opening.'
  );

  const resBtn = document.createElement('button');
  resBtn.type = 'button';
  resBtn.className = 'md-btn md-btn--success-tonal';
  resBtn.style.marginTop = 'auto';
  resBtn.append(createIcon('openWindow', 'md-icon--sm'), document.createTextNode('Open Safe Restore Wizard'));
  resBtn.addEventListener('click', () => handleRestoreFlow(null));

  resCard.append(resIcon, resTitle, resDesc, resCallout, resBtn);

  hubGrid.append(expCard, impCard, resCard);
  root.appendChild(hubGrid);
}

function renderEmptyState(iconName, title, desc, ctaLabel, onCta, isSuccess = false) {
  const box = document.createElement('div');
  box.className = 'empty-state';
  const iconWrap = document.createElement('div');
  iconWrap.className = `empty-state__icon${isSuccess ? ' empty-state__icon--success' : ''}`;
  iconWrap.appendChild(createIcon(iconName, 'md-icon--xl'));
  const h = document.createElement('h2');
  h.className = 'empty-state__title';
  h.textContent = title;
  const p = document.createElement('p');
  p.className = 'empty-state__desc';
  p.textContent = desc;
  box.append(iconWrap, h, p);

  if (ctaLabel && onCta) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'md-btn md-btn--tonal';
    btn.style.marginTop = '8px';
    btn.textContent = ctaLabel;
    btn.addEventListener('click', onCta);
    box.appendChild(btn);
  }
  return box;
}

function clearAllFilters() {
  uiState.searchQuery = '';
  uiState.quickFilters.clear();
  uiState.colorFilter = null;
  const searchInput = document.getElementById('global-search');
  searchInput.value = '';
  document.getElementById('btn-clear-search').hidden = true;
  renderAll();
}

function renderAll() {
  const stats = computeSnapshotStats(store.currentSnapshot);
  const dedupAnalysis = analyzeDuplicates(store.currentSnapshot, {
    ...uiState.dedupOptions,
    overrides: uiState.dedupOverrides,
  });
  uiState.lastDedupAnalysis = dedupAnalysis;

  renderTopBarAndSidebar(stats, dedupAnalysis);

  const root = document.getElementById('view-root');
  root.replaceChildren();
  root.classList.remove('density-compact');

  if (uiState.activeView === 'organizer') {
    renderOrganizerView(root, stats, dedupAnalysis);
  } else if (uiState.activeView === 'duplicates') {
    renderDuplicatesView(root, dedupAnalysis);
  } else if (uiState.activeView === 'groups') {
    renderGroupsView(root);
  } else if (uiState.activeView === 'backup') {
    renderBackupHubView(root, stats, dedupAnalysis);
  }
}

// --- Static Shell Wiring & Events ---

function mountShellIcons() {
  document.getElementById('icon-safety-shield').appendChild(createIcon('shieldCheck', 'md-icon--sm'));
  document.getElementById('icon-search').appendChild(createIcon('search', 'md-icon--sm'));
  document.getElementById('icon-clear-search').appendChild(createIcon('close', 'md-icon--sm'));
  document.getElementById('icon-undo').appendChild(createIcon('undo'));
  document.getElementById('icon-redo').appendChild(createIcon('redo'));
  document.getElementById('icon-collect-saved').appendChild(createIcon('radar', 'md-icon--sm'));
  document.getElementById('icon-refresh').appendChild(createIcon('refresh', 'md-icon--sm'));
  document.getElementById('icon-import-top').appendChild(createIcon('upload', 'md-icon--sm'));
  document.getElementById('icon-restore-top').appendChild(createIcon('restore', 'md-icon--sm'));
  document.getElementById('icon-export-top').appendChild(createIcon('download', 'md-icon--sm'));
  document.getElementById('icon-banner-info').appendChild(createIcon('info'));
  document.getElementById('drop-overlay-icon').appendChild(createIcon('upload', 'md-icon--xl'));

  document.querySelectorAll('.nav-item__icon[data-icon]').forEach((el) => {
    el.appendChild(createIcon(el.dataset.icon));
  });
}

function wireEvents() {
  document.getElementById('btn-safety-pill').addEventListener('click', openSafetyGuaranteeDialog);
  document.getElementById('btn-undo').addEventListener('click', handleUndo);
  document.getElementById('btn-redo').addEventListener('click', handleRedo);
  document.getElementById('btn-collect-saved').addEventListener('click', () => {
    if (uiState.collector.active) stopSavedGroupCollector();
    else startSavedGroupCollector();
  });
  document.getElementById('btn-collector-scan').addEventListener('click', scanNewlyOpenedGroupsNow);
  document.getElementById('btn-collector-stop').addEventListener('click', stopSavedGroupCollector);
  document.getElementById('btn-refresh-live').addEventListener('click', () => captureFreshLiveSnapshot({ askIfDirty: true }));
  document.getElementById('btn-export-top').addEventListener('click', handleExportFlow);
  document.getElementById('btn-restore-top').addEventListener('click', () => handleRestoreFlow(null));
  document.getElementById('btn-import-top').addEventListener('click', () => document.getElementById('json-file-input').click());
  document.getElementById('btn-reset-original').addEventListener('click', handleResetToOriginal);
  document.getElementById('btn-clear-filters').addEventListener('click', clearAllFilters);

  document.getElementById('btn-banner-fresh').addEventListener('click', () => captureFreshLiveSnapshot({ askIfDirty: true }));
  document.getElementById('btn-banner-dismiss').addEventListener('click', () => {
    document.getElementById('resumed-draft-banner').hidden = true;
  });

  // Search box
  const searchInput = document.getElementById('global-search');
  const clearSearchBtn = document.getElementById('btn-clear-search');
  searchInput.addEventListener('input', () => {
    uiState.searchQuery = searchInput.value;
    clearSearchBtn.hidden = !uiState.searchQuery;
    renderAll();
  });
  clearSearchBtn.addEventListener('click', () => {
    uiState.searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.hidden = true;
    searchInput.focus();
    renderAll();
  });

  // Sidebar Navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.activeView = btn.dataset.view;
      renderAll();
    });
  });

  // Quick Filter Chips
  document.querySelectorAll('#sidebar-filter-chips .md-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const f = chip.dataset.filter;
      if (uiState.quickFilters.has(f)) uiState.quickFilters.delete(f);
      else uiState.quickFilters.add(f);
      if (uiState.activeView === 'backup') uiState.activeView = 'organizer';
      renderAll();
    });
  });

  // Bulk Actions Bar
  document.getElementById('btn-bulk-select-visible').addEventListener('click', () => {
    document.querySelectorAll('.tab-row[data-tab-id]').forEach((el) => {
      uiState.selectedTabIds.add(el.dataset.tabId);
    });
    renderAll();
  });
  document.getElementById('btn-bulk-clear').addEventListener('click', () => {
    uiState.selectedTabIds.clear();
    renderAll();
  });
  document.getElementById('btn-bulk-exit').addEventListener('click', () => {
    uiState.bulkMode = false;
    uiState.selectedTabIds.clear();
    renderAll();
  });
  document.getElementById('btn-bulk-move').addEventListener('click', async () => {
    const count = uiState.selectedTabIds.size;
    if (count === 0) return;
    const res = await openMoveTabsDialog({
      tabCount: count,
      windows: store.currentSnapshot.windows,
      currentWindowId: uiState.selectedWindowId !== 'all' ? uiState.selectedWindowId : store.currentSnapshot.windows[0]?.id,
      currentGroupId: '',
    });
    if (res.confirmed && res.value) {
      store.moveTabsToGroup(uiState.selectedTabIds, res.value.windowId, res.value.groupId);
      uiState.selectedTabIds.clear();
      showSnackbar(`Moved ${count} tab(s) in staging.`, { actionLabel: 'Undo', onAction: handleUndo });
    }
  });
  document.getElementById('btn-bulk-delete').addEventListener('click', async () => {
    const count = uiState.selectedTabIds.size;
    if (count === 0) return;
    const res = await showDialog({
      title: `Remove ${count} Selected Tab${count === 1 ? '' : 's'} from Staging?`,
      subtitle: 'Staging only — your live browser tabs will NOT be closed',
      icon: 'trash',
      tone: 'danger',
      body: `This removes ${count} tab(s) from your virtual staging snapshot. You can Undo anytime (Ctrl+Z).`,
      cancelLabel: 'Cancel',
      confirmLabel: `Remove ${count} Tab${count === 1 ? '' : 's'}`,
      confirmStyle: 'danger',
    });
    if (res.confirmed) {
      store.removeTabs(uiState.selectedTabIds);
      uiState.selectedTabIds.clear();
      showSnackbar(`Removed ${count} tab(s) from staging.`, { actionLabel: 'Undo', onAction: handleUndo });
    }
  });

  // File input for JSON Import
  const fileInput = document.getElementById('json-file-input');
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await handleImportFile(file);
  });

  // Global Drag & Drop JSON Import
  let dragDepth = 0;
  const dropOverlay = document.getElementById('drop-overlay');
  const hideDropOverlay = () => {
    dragDepth = 0;
    dropOverlay.hidden = true;
  };
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      dragDepth += 1;
      dropOverlay.hidden = false;
    }
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
    }
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  });
  window.addEventListener('dragend', hideDropOverlay);
  window.addEventListener('blur', hideDropOverlay);
  dropOverlay.addEventListener('click', hideDropOverlay);
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    hideDropOverlay();
    const file = e.dataTransfer?.files?.[0];
    if (file) await handleImportFile(file);
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === '/' && !isTyping && !document.querySelector('.md-dialog-backdrop')) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !isTyping) {
      if (store.canUndo()) {
        e.preventDefault();
        handleUndo();
      }
    } else if (
      ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !isTyping) ||
      ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z' && !isTyping)
    ) {
      if (store.canRedo()) {
        e.preventDefault();
        handleRedo();
      }
    }
  });

  // Unsaved staging edits gentle leave warning
  window.addEventListener('beforeunload', (e) => {
    if (store.hasUnsavedEdits) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Subscribe to StagingStore updates
  store.subscribe((_s, eventType) => {
    renderAll();
    if (eventType === 'mutate' || eventType === 'undo' || eventType === 'redo' || eventType === 'reset') {
      scheduleDraftSave();
    }
  });

  // Receive intent messages from Quick Popup without reloading page
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'WORKSPACE_INTENT' && msg.intent) {
        applyIntent(msg.intent);
      }
    });
  }
}

async function applyIntent(intent) {
  if (!intent) return;
  if (intent === 'duplicates') {
    uiState.activeView = 'duplicates';
    renderAll();
  } else if (intent === 'export') {
    await handleExportFlow();
  } else if (intent === 'import') {
    uiState.activeView = 'backup';
    renderAll();
    showSnackbar('Drop a Tab Manager .json file anywhere or click "Choose a .json file" to import safely.');
  } else if (intent === 'restore') {
    await handleRestoreFlow(null);
  }
}

function readInitialIntent() {
  const hash = window.location.hash || '';
  const match = hash.match(/intent=([^&]+)/);
  if (match) {
    const val = decodeURIComponent(match[1]);
    history.replaceState(null, '', window.location.pathname);
    return val;
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('intent') || '';
}

async function initWorkspace() {
  mountShellIcons();
  wireEvents();
  await loadPreferences();

  const initialIntent = readInitialIntent();

  // Resume unsaved staging draft if present; otherwise perform fresh read-only live capture
  const savedDraft = await store.loadDraftFromStorage();
  if (savedDraft?.hasUnsavedEdits && savedDraft.currentSnapshot?.windows?.length > 0) {
    store.hydrateFromDraft(savedDraft);
    const banner = document.getElementById('resumed-draft-banner');
    const bannerText = document.getElementById('resumed-draft-text');
    bannerText.textContent = `Last edited ${formatRelativeTime(savedDraft.savedAt)}. Your live browser tabs remain completely untouched.`;
    banner.hidden = false;
  } else {
    await captureFreshLiveSnapshot({ askIfDirty: false });
  }

  if (initialIntent) {
    await applyIntent(initialIntent);
  }
}

initWorkspace();
