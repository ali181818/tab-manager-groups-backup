/**
 * Tab Manager JSON Backup Schema Serializer & Strict Import Validator
 *
 * Guarantees clean, future-proof JSON backups with full Chrome & Microsoft Edge
 * tab group fidelity and strict security sanitization on import.
 */

import {
  APP_NAME,
  APP_VERSION,
  MAX_IMPORT_FILE_BYTES,
  SCHEMA_VERSION,
  SUPPORTED_SCHEMA_MAJOR,
  TAB_GROUP_COLORS,
} from './constants.js';
import { classifyUrl, generateId, isSafeFaviconUrl } from './url-utils.js';

/**
 * Ensures tabs inside a window respect Chrome & Edge structural invariants:
 * 1. Pinned tabs come first and always have `groupId: null`.
 * 2. Every group's tabs are contiguous in tab order.
 * 3. Every `tab.groupId` references an existing group in that window.
 */
export function normalizeWindowStructure(win) {
  const validGroups = new Map();
  const normalizedGroups = [];

  for (const g of win.groups || []) {
    if (!g || typeof g.id !== 'string' || validGroups.has(g.id)) continue;
    const color = TAB_GROUP_COLORS[g.color] ? g.color : 'grey';
    const cleanGroup = {
      id: g.id,
      title: typeof g.title === 'string' ? g.title : '',
      color,
      collapsed: Boolean(g.collapsed),
      ...(g.collectorKey ? { collectorKey: g.collectorKey } : {}),
    };
    validGroups.set(cleanGroup.id, cleanGroup);
    normalizedGroups.push(cleanGroup);
  }

  const pinnedTabs = [];
  const groupedBuckets = new Map();
  const ungroupedOrder = [];

  // Preserve original relative placement of groups & ungrouped tabs
  const emittedGroupIds = new Set();
  const orderedBlocks = [];

  for (const rawTab of win.tabs || []) {
    if (!rawTab) continue;
    const pinned = Boolean(rawTab.pinned);
    const groupId = !pinned && rawTab.groupId && validGroups.has(rawTab.groupId)
      ? rawTab.groupId
      : null;

    const cleanTab = {
      id: rawTab.id || generateId('tab'),
      url: rawTab.url,
      title: typeof rawTab.title === 'string' && rawTab.title.trim() ? rawTab.title : rawTab.url,
      favIconUrl: rawTab.favIconUrl || '',
      pinned,
      active: Boolean(rawTab.active),
      discarded: Boolean(rawTab.discarded),
      groupId,
    };

    if (pinned) {
      pinnedTabs.push(cleanTab);
    } else if (groupId) {
      if (!groupedBuckets.has(groupId)) {
        groupedBuckets.set(groupId, []);
      }
      groupedBuckets.get(groupId).push(cleanTab);
      if (!emittedGroupIds.has(groupId)) {
        emittedGroupIds.add(groupId);
        orderedBlocks.push({ type: 'group', groupId });
      }
    } else {
      orderedBlocks.push({ type: 'tab', tab: cleanTab });
      ungroupedOrder.push(cleanTab);
    }
  }

  const orderedTabs = [...pinnedTabs];
  for (const block of orderedBlocks) {
    if (block.type === 'group') {
      orderedTabs.push(...(groupedBuckets.get(block.groupId) || []));
    } else {
      orderedTabs.push(block.tab);
    }
  }

  // Re-index tabs cleanly
  const indexedTabs = orderedTabs.map((tab, index) => ({ ...tab, index }));

  // Keep group order matching visual appearance (plus any empty virtual groups at end)
  const usedGroupIds = new Set();
  const orderedGroups = [];
  for (const block of orderedBlocks) {
    if (block.type === 'group' && validGroups.has(block.groupId)) {
      orderedGroups.push(validGroups.get(block.groupId));
      usedGroupIds.add(block.groupId);
    }
  }
  for (const g of normalizedGroups) {
    if (!usedGroupIds.has(g.id)) {
      orderedGroups.push(g);
    }
  }

  return {
    id: win.id || generateId('win'),
    name: typeof win.name === 'string' && win.name.trim() ? win.name.trim() : 'Window',
    focused: Boolean(win.focused),
    state: typeof win.state === 'string' ? win.state : 'normal',
    incognito: Boolean(win.incognito),
    groups: orderedGroups,
    tabs: indexedTabs,
  };
}

/**
 * Computes summary counts for any snapshot.
 */
export function computeSnapshotStats(snapshot) {
  let windowCount = 0;
  let groupCount = 0;
  let tabCount = 0;
  let groupedTabCount = 0;
  let pinnedTabCount = 0;
  let internalTabCount = 0;

  for (const win of snapshot?.windows || []) {
    windowCount += 1;
    groupCount += (win.groups || []).length;
    for (const tab of win.tabs || []) {
      tabCount += 1;
      if (tab.groupId) groupedTabCount += 1;
      if (tab.pinned) pinnedTabCount += 1;
      if (classifyUrl(tab.url).internal) internalTabCount += 1;
    }
  }

  return {
    windows: windowCount,
    groups: groupCount,
    tabs: tabCount,
    groupedTabs: groupedTabCount,
    ungroupedTabs: tabCount - groupedTabCount,
    pinnedTabs: pinnedTabCount,
    internalTabs: internalTabCount,
  };
}

/**
 * Builds the versioned JSON export object from a staged snapshot.
 */
export function buildExportPayload(snapshot, options = {}) {
  const {
    backupName = '',
    notes = '',
    sourceBrowser = 'Chromium',
    includeInternalPages = true,
    includeFavicons = true,
    selectedTabIds = null, // optional Set<string> for selective export
    dedupSummary = null,
  } = options;

  const selectedSet = selectedTabIds instanceof Set
    ? selectedTabIds
    : Array.isArray(selectedTabIds)
      ? new Set(selectedTabIds)
      : null;

  const exportedWindows = [];

  for (let wIdx = 0; wIdx < (snapshot?.windows || []).length; wIdx += 1) {
    const rawWin = normalizeWindowStructure(snapshot.windows[wIdx]);
    const filteredTabs = rawWin.tabs.filter((tab) => {
      if (selectedSet && !selectedSet.has(tab.id)) return false;
      const info = classifyUrl(tab.url);
      if (info.blocked) return false;
      if (!includeInternalPages && info.internal) return false;
      return true;
    });

    if (filteredTabs.length === 0 && rawWin.groups.length === 0) {
      continue;
    }

    const usedGroupIds = new Set(filteredTabs.map((t) => t.groupId).filter(Boolean));
    const filteredGroups = rawWin.groups
      .filter((g) => usedGroupIds.has(g.id))
      .map((g) => ({
        id: g.id,
        title: g.title,
        color: g.color,
        collapsed: Boolean(g.collapsed),
      }));

    if (filteredTabs.length === 0) continue;

    exportedWindows.push({
      id: rawWin.id,
      name: rawWin.name || `Window ${exportedWindows.length + 1}`,
      focused: Boolean(rawWin.focused),
      state: rawWin.state || 'normal',
      groups: filteredGroups,
      tabs: filteredTabs.map((t, index) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        favIconUrl: includeFavicons && isSafeFaviconUrl(t.favIconUrl) ? t.favIconUrl : '',
        pinned: Boolean(t.pinned),
        active: Boolean(t.active),
        index,
        groupId: t.groupId || null,
      })),
    });
  }

  const payloadSnapshot = { windows: exportedWindows };
  const stats = computeSnapshotStats(payloadSnapshot);

  return {
    app: APP_NAME,
    appVersion: APP_VERSION,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    sourceBrowser,
    backupName: typeof backupName === 'string' ? backupName.trim() : '',
    notes: typeof notes === 'string' ? notes.trim() : '',
    stats,
    metadata: dedupSummary
      ? {
          deduplicatedInStaging: true,
          ...dedupSummary,
        }
      : undefined,
    windows: exportedWindows,
  };
}

/**
 * Generates a clean, filesystem-safe JSON backup filename.
 */
export function generateExportFilename(backupName = '', now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
  const slug = String(backupName || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  return slug ? `tab-manager-${slug}-${stamp}.json` : `tab-manager-backup-${stamp}.json`;
}

/**
 * Strictly validates, parses, and sanitizes an imported JSON backup.
 * Regenerates clean internal UUIDs while keeping exact group linkages.
 */
export function validateAndNormalizeImport(rawInput) {
  let parsed = rawInput;

  if (typeof rawInput === 'string') {
    if (rawInput.length > MAX_IMPORT_FILE_BYTES) {
      return {
        ok: false,
        error: 'The selected file exceeds the 25 MB safety limit.',
        warnings: [],
      };
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      return {
        ok: false,
        error: `Invalid JSON syntax: ${err.message}`,
        warnings: [],
      };
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      error: 'Backup file root must be a JSON object containing a "windows" array.',
      warnings: [],
    };
  }

  const warnings = [];

  // Schema version check
  if (parsed.schemaVersion !== undefined) {
    const versionStr = String(parsed.schemaVersion);
    const major = Number.parseInt(versionStr.split('.')[0], 10);
    if (Number.isNaN(major) || major > SUPPORTED_SCHEMA_MAJOR) {
      return {
        ok: false,
        error: `Unsupported backup schema version "${versionStr}". This version of Tab Manager supports schema v${SUPPORTED_SCHEMA_MAJOR}.x.`,
        warnings: [],
      };
    }
  } else {
    warnings.push('No schemaVersion field found; importing using compatibility mode.');
  }

  if (!Array.isArray(parsed.windows)) {
    return {
      ok: false,
      error: 'Missing required "windows" array in backup file.',
      warnings: [],
    };
  }

  let blockedUrls = 0;
  let internalUrls = 0;
  let sanitizedColors = 0;
  let ungroupedPinnedCount = 0;
  let orphanedGroupRefs = 0;

  const cleanWindows = [];

  for (let wIdx = 0; wIdx < parsed.windows.length; wIdx += 1) {
    const rawWin = parsed.windows[wIdx];
    if (!rawWin || typeof rawWin !== 'object') {
      warnings.push(`Skipped invalid window entry at index ${wIdx}.`);
      continue;
    }

    const rawTabs = Array.isArray(rawWin.tabs) ? rawWin.tabs : [];
    const rawGroups = Array.isArray(rawWin.groups) ? rawWin.groups : [];

    // Remap group IDs to fresh collision-free IDs (critical for Merge into Staging!)
    const groupIdMap = new Map();
    const nextGroups = [];

    for (const rawGroup of rawGroups) {
      if (!rawGroup || typeof rawGroup !== 'object') continue;
      const oldId = rawGroup.id !== undefined && rawGroup.id !== null ? String(rawGroup.id) : null;
      const newGroupId = generateId('grp');
      if (oldId) {
        groupIdMap.set(oldId, newGroupId);
      }

      let color = typeof rawGroup.color === 'string' ? rawGroup.color.toLowerCase() : 'grey';
      if (!TAB_GROUP_COLORS[color]) {
        color = 'grey';
        sanitizedColors += 1;
      }

      nextGroups.push({
        id: newGroupId,
        title: typeof rawGroup.title === 'string' ? rawGroup.title.slice(0, 200) : '',
        color,
        collapsed: Boolean(rawGroup.collapsed),
      });
    }

    const nextTabs = [];
    for (const rawTab of rawTabs) {
      if (!rawTab || typeof rawTab !== 'object') continue;
      const url = typeof rawTab.url === 'string' ? rawTab.url.trim() : '';
      const classification = classifyUrl(url);

      if (classification.blocked) {
        blockedUrls += 1;
        continue;
      }
      if (classification.internal) {
        internalUrls += 1;
      }

      const pinned = Boolean(rawTab.pinned);
      let mappedGroupId = null;

      if (rawTab.groupId !== null && rawTab.groupId !== undefined && rawTab.groupId !== -1 && rawTab.groupId !== '') {
        const key = String(rawTab.groupId);
        if (groupIdMap.has(key)) {
          if (pinned) {
            // Chrome & Edge do not allow pinned tabs inside tab groups
            ungroupedPinnedCount += 1;
            mappedGroupId = null;
          } else {
            mappedGroupId = groupIdMap.get(key);
          }
        } else {
          orphanedGroupRefs += 1;
        }
      }

      const title = typeof rawTab.title === 'string' && rawTab.title.trim()
        ? rawTab.title.trim().slice(0, 500)
        : url;

      nextTabs.push({
        id: generateId('tab'),
        url,
        title,
        favIconUrl: isSafeFaviconUrl(rawTab.favIconUrl) ? rawTab.favIconUrl : '',
        pinned,
        active: Boolean(rawTab.active),
        groupId: mappedGroupId,
      });
    }

    // Drop groups that have no valid tabs in the imported window
    const populatedGroupIds = new Set(nextTabs.map((t) => t.groupId).filter(Boolean));
    const populatedGroups = nextGroups.filter((g) => populatedGroupIds.has(g.id));

    if (nextTabs.length === 0) continue;

    cleanWindows.push(
      normalizeWindowStructure({
        id: generateId('win'),
        name: typeof rawWin.name === 'string' && rawWin.name.trim()
          ? rawWin.name.trim().slice(0, 120)
          : `Window ${cleanWindows.length + 1}`,
        focused: Boolean(rawWin.focused),
        state: typeof rawWin.state === 'string' ? rawWin.state : 'normal',
        incognito: false,
        groups: populatedGroups,
        tabs: nextTabs,
      })
    );
  }

  if (cleanWindows.length === 0) {
    return {
      ok: false,
      error: blockedUrls > 0
        ? `No valid restorable tabs found (${blockedUrls} unsafe or malformed URL(s) were blocked).`
        : 'This JSON backup contains no tabs to import.',
      warnings,
    };
  }

  if (blockedUrls > 0) {
    warnings.push(`Blocked ${blockedUrls} unsafe or malformed URL(s) for security.`);
  }
  if (internalUrls > 0) {
    warnings.push(`Contains ${internalUrls} browser-internal URL(s) (e.g., edge:// or chrome://). These can be inspected in staging and toggled on restore.`);
  }
  if (sanitizedColors > 0) {
    warnings.push(`Normalized ${sanitizedColors} unrecognized tab group color(s) to Grey.`);
  }
  if (ungroupedPinnedCount > 0) {
    warnings.push(`Detached ${ungroupedPinnedCount} pinned tab(s) from groups to satisfy Chrome/Edge tab group rules.`);
  }
  if (orphanedGroupRefs > 0) {
    warnings.push(`Moved ${orphanedGroupRefs} tab(s) with missing group references to Ungrouped.`);
  }

  const snapshot = { windows: cleanWindows };
  const stats = computeSnapshotStats(snapshot);

  return {
    ok: true,
    snapshot,
    warnings,
    meta: {
      app: typeof parsed.app === 'string' ? parsed.app : 'External Backup',
      schemaVersion: parsed.schemaVersion ? String(parsed.schemaVersion) : 'legacy',
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null,
      sourceBrowser: typeof parsed.sourceBrowser === 'string' ? parsed.sourceBrowser : 'Unknown',
      backupName: typeof parsed.backupName === 'string' ? parsed.backupName : '',
      notes: typeof parsed.notes === 'string' ? parsed.notes : '',
    },
    stats: {
      ...stats,
      blockedUrls,
      internalUrls,
      sanitizedColors,
    },
  };
}
