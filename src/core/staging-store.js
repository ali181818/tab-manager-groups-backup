/**
 * Virtual Staging Store
 *
 * Manages an isolated in-memory + local-draft copy of tabs and tab groups.
 * Provides full Undo/Redo history, non-destructive editing, diff tracking,
 * group merging, and snapshot merging without ever affecting the live browser.
 */

import { MAX_UNDO_HISTORY, STORAGE_KEYS, TAB_GROUP_COLORS } from './constants.js';
import { computeSnapshotStats, normalizeWindowStructure } from './schema.js';
import { applyDeduplication } from './deduplicator.js';
import { generateId } from './url-utils.js';

function deepClone(value) {
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

export class StagingStore {
  constructor() {
    this.originalSnapshot = { windows: [] };
    this.currentSnapshot = { windows: [] };
    this.undoStack = [];
    this.redoStack = [];
    this.sourceMeta = {
      kind: 'live', // 'live' | 'import' | 'merged'
      browserName: 'Browser',
      capturedAt: null,
      fileName: null,
      backupName: '',
      notes: '',
      excludedSelfTabs: 0,
    };
    this.hasUnsavedEdits = false;
    this.lastExportedAt = null;
    this.listeners = new Set();
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _notify(eventType = 'change') {
    for (const listener of this.listeners) {
      listener(this, eventType);
    }
  }

  _commit(nextSnapshot, actionLabel = 'Edit') {
    const normalized = {
      windows: (nextSnapshot.windows || []).map((win) => normalizeWindowStructure(win)),
    };

    this.undoStack.push({
      label: actionLabel,
      snapshot: deepClone(this.currentSnapshot),
    });
    if (this.undoStack.length > MAX_UNDO_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.currentSnapshot = normalized;
    this.hasUnsavedEdits = true;
    this._notify('mutate');
  }

  /**
   * Loads a fresh baseline snapshot (either from live read-only browser capture or JSON import).
   */
  loadSnapshot(snapshot, sourceMeta = {}) {
    const normalized = {
      windows: (snapshot?.windows || []).map((win, idx) =>
        normalizeWindowStructure({
          ...win,
          name: win.name || `Window ${idx + 1}`,
        })
      ),
    };
    this.originalSnapshot = deepClone(normalized);
    this.currentSnapshot = deepClone(normalized);
    this.undoStack = [];
    this.redoStack = [];
    this.sourceMeta = {
      kind: sourceMeta.kind || 'live',
      browserName: sourceMeta.browserName || 'Browser',
      capturedAt: sourceMeta.capturedAt || new Date().toISOString(),
      fileName: sourceMeta.fileName || null,
      backupName: sourceMeta.backupName || '',
      notes: sourceMeta.notes || '',
      excludedSelfTabs: sourceMeta.excludedSelfTabs || 0,
    };
    this.hasUnsavedEdits = false;
    this.lastExportedAt = null;
    this._notify('load');
  }

  /**
   * Merges an imported snapshot's windows into the current virtual staging workspace.
   * Useful for combining a saved JSON backup with live tabs and deduplicating them together.
   */
  mergeSnapshot(importedSnapshot, importMeta = {}) {
    const next = deepClone(this.currentSnapshot);
    const labelPrefix = importMeta.fileName
      ? importMeta.fileName.replace(/\.json$/i, '')
      : 'Imported';

    for (let i = 0; i < (importedSnapshot?.windows || []).length; i += 1) {
      const win = deepClone(importedSnapshot.windows[i]);
      const baseName = win.name || `Window ${i + 1}`;
      win.name = `${baseName} (${labelPrefix})`;
      next.windows.push(normalizeWindowStructure(win));
    }

    this.sourceMeta = {
      ...this.sourceMeta,
      kind: 'merged',
      mergedFileName: importMeta.fileName || 'backup.json',
    };
    this._commit(next, `Merge ${importMeta.fileName || 'backup'}`);
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  getLastUndoLabel() {
    return this.undoStack.length > 0 ? this.undoStack[this.undoStack.length - 1].label : '';
  }

  getLastRedoLabel() {
    return this.redoStack.length > 0 ? this.redoStack[this.redoStack.length - 1].label : '';
  }

  undo() {
    if (!this.canUndo()) return false;
    const entry = this.undoStack.pop();
    this.redoStack.push({
      label: entry.label,
      snapshot: deepClone(this.currentSnapshot),
    });
    this.currentSnapshot = entry.snapshot;
    this.hasUnsavedEdits = this.computeDiffSummary().hasChanges;
    this._notify('undo');
    return entry.label;
  }

  redo() {
    if (!this.canRedo()) return false;
    const entry = this.redoStack.pop();
    this.undoStack.push({
      label: entry.label,
      snapshot: deepClone(this.currentSnapshot),
    });
    this.currentSnapshot = entry.snapshot;
    this.hasUnsavedEdits = this.computeDiffSummary().hasChanges;
    this._notify('redo');
    return entry.label;
  }

  resetToOriginal() {
    if (!this.computeDiffSummary().hasChanges) return false;
    this._commit(deepClone(this.originalSnapshot), 'Reset to original snapshot');
    this.hasUnsavedEdits = false;
    this._notify('reset');
    return true;
  }

  markExported() {
    this.hasUnsavedEdits = false;
    this.lastExportedAt = new Date().toISOString();
    this._notify('exported');
  }

  // --- Virtual Staging Mutations (Never touch the live browser) ---

  removeTab(windowId, tabId) {
    const next = deepClone(this.currentSnapshot);
    const win = next.windows.find((w) => w.id === windowId);
    if (!win) return false;

    const before = win.tabs.length;
    win.tabs = win.tabs.filter((t) => t.id !== tabId);
    if (win.tabs.length === before) return false;

    // Clean up group only if user explicitly empties it? Keep empty group or prune?
    // Prune empty group only if it has 0 tabs left so exported JSON stays clean
    const populatedGroupIds = new Set(win.tabs.map((t) => t.groupId).filter(Boolean));
    win.groups = win.groups.filter((g) => populatedGroupIds.has(g.id));

    this._commit(next, 'Remove tab from staging');
    return true;
  }

  removeTabs(tabIds) {
    const idSet = tabIds instanceof Set ? tabIds : new Set(tabIds);
    if (idSet.size === 0) return 0;

    const next = deepClone(this.currentSnapshot);
    let removedCount = 0;

    for (const win of next.windows) {
      const before = win.tabs.length;
      win.tabs = win.tabs.filter((t) => !idSet.has(t.id));
      removedCount += before - win.tabs.length;
      const populatedGroupIds = new Set(win.tabs.map((t) => t.groupId).filter(Boolean));
      win.groups = win.groups.filter((g) => populatedGroupIds.has(g.id));
    }

    if (removedCount === 0) return 0;
    this._commit(next, `Remove ${removedCount} tab(s) from staging`);
    return removedCount;
  }

  removeGroup(windowId, groupId, { deleteTabs = true } = {}) {
    const next = deepClone(this.currentSnapshot);
    const win = next.windows.find((w) => w.id === windowId);
    if (!win) return false;

    const group = win.groups.find((g) => g.id === groupId);
    if (!group) return false;

    win.groups = win.groups.filter((g) => g.id !== groupId);
    if (deleteTabs) {
      win.tabs = win.tabs.filter((t) => t.groupId !== groupId);
    } else {
      for (const tab of win.tabs) {
        if (tab.groupId === groupId) {
          tab.groupId = null;
        }
      }
    }

    const label = deleteTabs
      ? `Delete group "${group.title || 'Untitled'}"`
      : `Ungroup "${group.title || 'Untitled'}"`;
    this._commit(next, label);
    return true;
  }

  removeWindow(windowId) {
    const next = deepClone(this.currentSnapshot);
    const win = next.windows.find((w) => w.id === windowId);
    if (!win) return false;

    next.windows = next.windows.filter((w) => w.id !== windowId);
    this._commit(next, `Remove ${win.name || 'window'} from staging`);
    return true;
  }

  renameWindow(windowId, newName) {
    const trimmed = String(newName || '').trim();
    if (!trimmed) return false;

    const next = deepClone(this.currentSnapshot);
    const win = next.windows.find((w) => w.id === windowId);
    if (!win || win.name === trimmed) return false;

    win.name = trimmed.slice(0, 120);
    this._commit(next, `Rename window to "${win.name}"`);
    return true;
  }

  createGroup(windowId, { title = '', color = 'blue', collapsed = false, tabIds = [] } = {}) {
    const next = deepClone(this.currentSnapshot);
    const win = next.windows.find((w) => w.id === windowId);
    if (!win) return null;

    const safeColor = TAB_GROUP_COLORS[color] ? color : 'blue';
    const newGroup = {
      id: generateId('grp'),
      title: String(title || '').trim().slice(0, 200),
      color: safeColor,
      collapsed: Boolean(collapsed),
    };
    win.groups.push(newGroup);

    const idSet = new Set(tabIds);
    if (idSet.size > 0) {
      for (const tab of win.tabs) {
        if (idSet.has(tab.id)) {
          tab.pinned = false; // Chromium/Edge invariant: grouped tabs cannot be pinned
          tab.groupId = newGroup.id;
        }
      }
    }

    this._commit(next, `Create group "${newGroup.title || 'Untitled'}"`);
    return newGroup.id;
  }

  updateGroup(windowId, groupId, updates = {}) {
    const next = deepClone(this.currentSnapshot);
    const win = next.windows.find((w) => w.id === windowId);
    if (!win) return false;

    const group = win.groups.find((g) => g.id === groupId);
    if (!group) return false;

    if (typeof updates.title === 'string') {
      group.title = updates.title.trim().slice(0, 200);
    }
    if (typeof updates.color === 'string' && TAB_GROUP_COLORS[updates.color]) {
      group.color = updates.color;
    }
    if (typeof updates.collapsed === 'boolean') {
      group.collapsed = updates.collapsed;
    }

    this._commit(next, `Update group "${group.title || 'Untitled'}"`);
    return true;
  }

  moveTabsToGroup(tabIds, targetWindowId, targetGroupId = null) {
    const idSet = tabIds instanceof Set ? tabIds : new Set(tabIds);
    if (idSet.size === 0) return 0;

    const next = deepClone(this.currentSnapshot);
    const targetWin = next.windows.find((w) => w.id === targetWindowId);
    if (!targetWin) return 0;

    const targetGroupValid = targetGroupId === null || targetWin.groups.some((g) => g.id === targetGroupId);
    if (!targetGroupValid) return 0;

    const movedTabs = [];
    for (const win of next.windows) {
      const remaining = [];
      for (const tab of win.tabs) {
        if (idSet.has(tab.id)) {
          movedTabs.push(tab);
        } else {
          remaining.push(tab);
        }
      }
      win.tabs = remaining;
      const populated = new Set(win.tabs.map((t) => t.groupId).filter(Boolean));
      win.groups = win.groups.filter((g) => g.id === targetGroupId || populated.has(g.id));
    }

    if (movedTabs.length === 0) return 0;

    for (const tab of movedTabs) {
      if (targetGroupId) {
        tab.pinned = false;
      }
      tab.groupId = targetGroupId;
      targetWin.tabs.push(tab);
    }

    const groupObj = targetWin.groups.find((g) => g.id === targetGroupId);
    const destName = targetGroupId ? `"${groupObj?.title || 'Untitled'}"` : 'Ungrouped';
    this._commit(next, `Move ${movedTabs.length} tab(s) to ${destName}`);
    return movedTabs.length;
  }

  /**
   * Merges secondary groups into a primary target group in staging.
   */
  mergeGroupsIntoPrimary(primaryWindowId, primaryGroupId, sourceRefs = []) {
    const next = deepClone(this.currentSnapshot);
    const primaryWin = next.windows.find((w) => w.id === primaryWindowId);
    if (!primaryWin) return 0;
    const primaryGroup = primaryWin.groups.find((g) => g.id === primaryGroupId);
    if (!primaryGroup) return 0;

    let movedCount = 0;
    for (const ref of sourceRefs) {
      if (ref.groupId === primaryGroupId && ref.windowId === primaryWindowId) continue;
      const srcWin = next.windows.find((w) => w.id === ref.windowId);
      if (!srcWin) continue;

      const tabsToMove = srcWin.tabs.filter((t) => t.groupId === ref.groupId);
      srcWin.tabs = srcWin.tabs.filter((t) => t.groupId !== ref.groupId);
      srcWin.groups = srcWin.groups.filter((g) => g.id !== ref.groupId);

      for (const tab of tabsToMove) {
        tab.pinned = false;
        tab.groupId = primaryGroupId;
        primaryWin.tabs.push(tab);
        movedCount += 1;
      }
    }

    if (movedCount === 0) return 0;
    this._commit(next, `Merge ${sourceRefs.length} group(s) into "${primaryGroup.title || 'Untitled'}"`);
    return movedCount;
  }

  /**
   * Captures or updates a live-collected Saved Tab Group inside a dedicated
   * "Collected Saved Groups" virtual window in Staging (read-only, non-destructive).
   *
   * - If the group (`collectorKey`) is new, commits a single clean Undo entry.
   * - If the group is already present (e.g., Edge finishing loading tab titles/favicons),
   *   updates it seamlessly in-place without spamming Undo history.
   */
  upsertCollectedGroup({ collectorKey, title = '', color = 'grey', collapsed = false, tabs = [] }) {
    if (!collectorKey || !Array.isArray(tabs) || tabs.length === 0) {
      return { added: false, updated: false, tabCount: 0 };
    }

    const safeColor = TAB_GROUP_COLORS[color] ? color : 'grey';
    const cleanTitle = String(title || '').trim().slice(0, 200);
    const incomingUrlFingerprint = [...new Set(tabs.map((t) => t.url))].sort().join('\n');

    // Check if this collectorKey (or an identical collected group reopened later) already exists
    for (const win of this.currentSnapshot.windows) {
      const existingGroup = win.groups.find((g) => {
        if (g.collectorKey === collectorKey) return true;
        if (g.collectorKey && g.title === cleanTitle && g.color === safeColor) {
          const existingFp = [...new Set(win.tabs.filter((t) => t.groupId === g.id).map((t) => t.url))].sort().join('\n');
          return existingFp === incomingUrlFingerprint;
        }
        return false;
      });
      if (existingGroup) {
        existingGroup.collectorKey = collectorKey;
        existingGroup.title = cleanTitle;
        existingGroup.color = safeColor;
        existingGroup.collapsed = Boolean(collapsed);

        const existingTabsByUrl = new Map(
          win.tabs
            .filter((t) => t.groupId === existingGroup.id)
            .map((t) => [t.url, t])
        );

        const refreshedGroupTabs = tabs.map((t) => {
          const prev = existingTabsByUrl.get(t.url);
          return {
            id: prev?.id || generateId('tab'),
            url: t.url,
            title: (t.title && t.title.trim()) ? t.title.trim() : (prev?.title || t.url),
            favIconUrl: t.favIconUrl || prev?.favIconUrl || '',
            pinned: false,
            active: false,
            discarded: Boolean(t.discarded),
            groupId: existingGroup.id,
          };
        });

        // Replace only this group's tabs in-place cleanly
        const otherTabs = win.tabs.filter((t) => t.groupId !== existingGroup.id);
        win.tabs = [...otherTabs, ...refreshedGroupTabs];
        const normalizedWin = normalizeWindowStructure(win);
        win.groups = normalizedWin.groups;
        win.tabs = normalizedWin.tabs;
        this.hasUnsavedEdits = true;
        this._notify('mutate');
        return { added: false, updated: true, groupId: existingGroup.id, tabCount: refreshedGroupTabs.length };
      }
    }

    // New collected group: commit cleanly with Undo support
    const next = deepClone(this.currentSnapshot);
    let collectorWin = next.windows.find((w) => w.id === 'win_collected_saved_groups');
    if (!collectorWin) {
      collectorWin = {
        id: 'win_collected_saved_groups',
        name: 'Collected Saved Tab Groups',
        focused: false,
        state: 'normal',
        incognito: false,
        groups: [],
        tabs: [],
      };
      next.windows.push(collectorWin);
    }

    const newGroupId = generateId('grp');
    collectorWin.groups.push({
      id: newGroupId,
      collectorKey,
      title: cleanTitle,
      color: safeColor,
      collapsed: Boolean(collapsed),
    });

    for (const t of tabs) {
      collectorWin.tabs.push({
        id: generateId('tab'),
        url: t.url,
        title: (t.title && t.title.trim()) ? t.title.trim() : t.url,
        favIconUrl: t.favIconUrl || '',
        pinned: false,
        active: false,
        discarded: Boolean(t.discarded),
        groupId: newGroupId,
      });
    }

    this._commit(next, `Collect saved group "${cleanTitle || 'Untitled'}"`);
    return { added: true, updated: false, groupId: newGroupId, tabCount: tabs.length };
  }

  /**
   * Applies an analyzed deduplication plan inside the virtual staging workspace only.
   */
  applyDeduplication(analysis, { removeEmptyGroups = true } = {}) {
    if (!analysis || analysis.summary.totalDuplicateTabsToRemove === 0) {
      return 0;
    }
    const next = applyDeduplication(this.currentSnapshot, analysis, { removeEmptyGroups });
    const count = analysis.summary.totalDuplicateTabsToRemove;
    this._commit(next, `Remove ${count} duplicate tab(s)`);
    return count;
  }

  /**
   * Computes a concise diff against the original captured/imported snapshot.
   */
  computeDiffSummary() {
    const origStats = computeSnapshotStats(this.originalSnapshot);
    const currStats = computeSnapshotStats(this.currentSnapshot);
    const tabDelta = currStats.tabs - origStats.tabs;
    const groupDelta = currStats.groups - origStats.groups;
    const windowDelta = currStats.windows - origStats.windows;

    const changedStruct =
      tabDelta !== 0 ||
      groupDelta !== 0 ||
      windowDelta !== 0 ||
      JSON.stringify(this.originalSnapshot) !== JSON.stringify(this.currentSnapshot);

    return {
      hasChanges: changedStruct,
      origStats,
      currStats,
      tabDelta,
      groupDelta,
      windowDelta,
    };
  }

  /**
   * Serializes store state for local draft persistence (auto-save safety).
   */
  toDraftObject({ stripFavicons = false } = {}) {
    const strip = (snap) => {
      if (!stripFavicons) return snap;
      return {
        windows: snap.windows.map((w) => ({
          ...w,
          tabs: w.tabs.map((t) => ({ ...t, favIconUrl: '' })),
        })),
      };
    };
    return {
      savedAt: new Date().toISOString(),
      sourceMeta: this.sourceMeta,
      hasUnsavedEdits: this.hasUnsavedEdits,
      lastExportedAt: this.lastExportedAt,
      originalSnapshot: strip(this.originalSnapshot),
      currentSnapshot: strip(this.currentSnapshot),
    };
  }

  hydrateFromDraft(draft) {
    if (!draft || !draft.currentSnapshot || !Array.isArray(draft.currentSnapshot.windows)) {
      return false;
    }
    this.originalSnapshot = deepClone(draft.originalSnapshot || draft.currentSnapshot);
    this.currentSnapshot = deepClone(draft.currentSnapshot);
    this.sourceMeta = { ...this.sourceMeta, ...(draft.sourceMeta || {}) };
    this.hasUnsavedEdits = Boolean(draft.hasUnsavedEdits);
    this.lastExportedAt = draft.lastExportedAt || null;
    this.undoStack = [];
    this.redoStack = [];
    this._notify('hydrate');
    return true;
  }

  async saveDraftToStorage(storageArea = globalThis.chrome?.storage?.local) {
    if (!storageArea) return false;
    try {
      await storageArea.set({ [STORAGE_KEYS.STAGING_DRAFT]: this.toDraftObject() });
      return true;
    } catch {
      // Fallback if favicons pushed draft over quota
      try {
        await storageArea.set({ [STORAGE_KEYS.STAGING_DRAFT]: this.toDraftObject({ stripFavicons: true }) });
        return true;
      } catch {
        return false;
      }
    }
  }

  async loadDraftFromStorage(storageArea = globalThis.chrome?.storage?.local) {
    if (!storageArea) return null;
    try {
      const result = await storageArea.get(STORAGE_KEYS.STAGING_DRAFT);
      return result?.[STORAGE_KEYS.STAGING_DRAFT] || null;
    } catch {
      return null;
    }
  }

  async clearDraftInStorage(storageArea = globalThis.chrome?.storage?.local) {
    if (!storageArea) return;
    try {
      await storageArea.remove(STORAGE_KEYS.STAGING_DRAFT);
    } catch {
      // Ignore storage errors
    }
  }
}
