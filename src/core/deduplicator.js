/**
 * Smart Duplicate Analyzer & Resolver (Virtual Staging Only)
 *
 * Core Guarantee:
 * Finds duplicate tabs across all staged windows and groups while preserving
 * the BEST POSSIBLE GROUP — specifically prioritizing the primary tab group
 * with the most unique/total tabs, named groups over untitled ones, and
 * grouped tabs over ungrouped copies.
 *
 * Every decision includes a transparent human-readable reason and supports
 * manual per-cluster overrides or skipping.
 */

import { DEFAULT_DEDUP_OPTIONS } from './constants.js';
import { normalizeUrl, getDisplayDomain } from './url-utils.js';

/**
 * Computes rich metrics for every tab group across the snapshot.
 * Crucially computes `uniqueUrlCount` so a group full of repeated copies of
 * one URL does not outrank a genuine primary group with many distinct tabs.
 */
export function computeGroupMetrics(snapshot, normOptions) {
  const metricsByGroupId = new Map();
  const windowTabCounts = new Map();

  for (const win of snapshot?.windows || []) {
    windowTabCounts.set(win.id, (win.tabs || []).length);
  }

  for (let wIdx = 0; wIdx < (snapshot?.windows || []).length; wIdx += 1) {
    const win = snapshot.windows[wIdx];
    const groupsById = new Map((win.groups || []).map((g) => [g.id, g]));
    const urlSets = new Map();
    const totalCounts = new Map();
    const firstTabIndices = new Map();

    for (let tIdx = 0; tIdx < (win.tabs || []).length; tIdx += 1) {
      const tab = win.tabs[tIdx];
      if (!tab.groupId || !groupsById.has(tab.groupId)) continue;
      if (!urlSets.has(tab.groupId)) {
        urlSets.set(tab.groupId, new Set());
        totalCounts.set(tab.groupId, 0);
        firstTabIndices.set(tab.groupId, tIdx);
      }
      urlSets.get(tab.groupId).add(normalizeUrl(tab.url, normOptions));
      totalCounts.set(tab.groupId, totalCounts.get(tab.groupId) + 1);
    }

    for (const group of win.groups || []) {
      const trimmedTitle = (group.title || '').trim();
      metricsByGroupId.set(group.id, {
        groupId: group.id,
        windowId: win.id,
        windowName: win.name || `Window ${wIdx + 1}`,
        windowIndex: wIdx,
        title: trimmedTitle,
        hasTitle: trimmedTitle.length > 0,
        color: group.color || 'grey',
        collapsed: Boolean(group.collapsed),
        uniqueUrlCount: urlSets.get(group.id)?.size || 0,
        totalTabCount: totalCounts.get(group.id) || 0,
        windowTabCount: windowTabCounts.get(win.id) || 0,
        firstTabIndex: firstTabIndices.has(group.id) ? firstTabIndices.get(group.id) : Number.MAX_SAFE_INTEGER,
      });
    }
  }

  return { metricsByGroupId, windowTabCounts };
}

/**
 * Comparator ranking which occurrence should be KEPT first (negative means `a` beats `b`).
 */
export function compareCandidateKeepPriority(a, b, strategy = 'best-group') {
  if (strategy === 'first-seen') {
    if (a.windowIndex !== b.windowIndex) return a.windowIndex - b.windowIndex;
    return a.tabIndex - b.tabIndex;
  }

  if (strategy === 'pinned-first') {
    if (a.tab.pinned !== b.tab.pinned) return a.tab.pinned ? -1 : 1;
  }

  // Primary rule ("best-group"):
  // 1. Grouped tab beats ungrouped tab
  if (a.isGrouped !== b.isGrouped) {
    return a.isGrouped ? -1 : 1;
  }

  // 2. If both are in groups, prefer the primary group with MORE tabs
  if (a.isGrouped && b.isGrouped) {
    // Distinct URL count first so genuine primary groups outrank repetitive bloated ones
    if (a.groupUniqueTabCount !== b.groupUniqueTabCount) {
      return b.groupUniqueTabCount - a.groupUniqueTabCount;
    }
    // Total tab count as next size tiebreaker
    if (a.groupTotalTabCount !== b.groupTotalTabCount) {
      return b.groupTotalTabCount - a.groupTotalTabCount;
    }
    // Named group beats untitled group of the same size
    if (a.groupHasTitle !== b.groupHasTitle) {
      return a.groupHasTitle ? -1 : 1;
    }
  }

  // 3. Pinned beats unpinned (for ungrouped duplicates)
  if (a.tab.pinned !== b.tab.pinned) {
    return a.tab.pinned ? -1 : 1;
  }

  // 4. Primary window (window with more total tabs) beats smaller secondary windows
  if (a.windowTabCount !== b.windowTabCount) {
    return b.windowTabCount - a.windowTabCount;
  }

  // 5. Earlier window & earlier tab index for complete determinism
  if (a.windowIndex !== b.windowIndex) {
    return a.windowIndex - b.windowIndex;
  }
  return a.tabIndex - b.tabIndex;
}

/**
 * Generates clear, user-friendly explanation labels for why an item is kept or removed.
 */
function buildItemReason(item, winner, isWinner, isManualOverride, isSkipped, strategy) {
  if (isSkipped) {
    return 'Skipped by user (kept)';
  }

  if (isWinner) {
    if (isManualOverride) {
      return 'Manually selected to keep';
    }
    if (strategy === 'first-seen') {
      return `First occurrence (${item.windowName})`;
    }
    if (strategy === 'pinned-first' && item.tab.pinned) {
      return 'Pinned tab (preserved)';
    }
    if (item.isGrouped) {
      const sizeLabel = `${item.groupTotalTabCount} ${item.groupTotalTabCount === 1 ? 'tab' : 'tabs'}`;
      if (item.groupHasTitle) {
        return `Best group · ${sizeLabel}`;
      }
      return `Largest group · ${sizeLabel}`;
    }
    if (item.tab.pinned) {
      return 'Pinned tab';
    }
    return `Primary copy (${item.windowName})`;
  }

  // Reasons for redundant duplicates marked for removal
  if (isManualOverride) {
    return 'Replaced by your chosen copy';
  }
  if (!item.isGrouped && winner.isGrouped) {
    return 'Ungrouped duplicate';
  }
  if (item.isGrouped && winner.isGrouped) {
    if (item.groupId === winner.groupId) {
      return 'Duplicate inside same group';
    }
    if (item.groupUniqueTabCount < winner.groupUniqueTabCount || item.groupTotalTabCount < winner.groupTotalTabCount) {
      const sizeLabel = `${item.groupTotalTabCount} ${item.groupTotalTabCount === 1 ? 'tab' : 'tabs'}`;
      return `Smaller group (${sizeLabel})`;
    }
    if (!item.groupHasTitle && winner.groupHasTitle) {
      return 'Untitled group duplicate';
    }
    return 'Secondary group copy';
  }
  if (winner.tab.pinned && !item.tab.pinned) {
    return 'Unpinned duplicate';
  }
  return `Extra copy (${item.windowName})`;
}

/**
 * Analyzes all duplicate tabs across the virtual snapshot.
 */
export function analyzeDuplicates(snapshot, options = {}) {
  const mergedOptions = {
    ...DEFAULT_DEDUP_OPTIONS,
    ...options,
  };
  const overrides = options.overrides || {};
  const normOptions = {
    normalizeTrailingSlash: mergedOptions.normalizeTrailingSlash,
    ignoreHash: mergedOptions.ignoreHash,
    ignoreTrackingParams: mergedOptions.ignoreTrackingParams,
  };

  const { metricsByGroupId, windowTabCounts } = computeGroupMetrics(snapshot, normOptions);
  const buckets = new Map();
  let totalTabsBefore = 0;

  for (let wIdx = 0; wIdx < (snapshot?.windows || []).length; wIdx += 1) {
    const win = snapshot.windows[wIdx];
    const windowName = win.name || `Window ${wIdx + 1}`;
    const windowTabCount = windowTabCounts.get(win.id) || 0;

    for (let tIdx = 0; tIdx < (win.tabs || []).length; tIdx += 1) {
      const tab = win.tabs[tIdx];
      totalTabsBefore += 1;

      const normUrl = normalizeUrl(tab.url, normOptions);
      if (!normUrl) continue;

      const groupMetrics = tab.groupId ? metricsByGroupId.get(tab.groupId) : null;
      const candidate = {
        tabId: tab.id,
        windowId: win.id,
        windowName,
        windowIndex: wIdx,
        windowTabCount,
        tabIndex: tIdx,
        tab: {
          id: tab.id,
          title: tab.title || tab.url,
          url: tab.url,
          favIconUrl: tab.favIconUrl || '',
          pinned: Boolean(tab.pinned),
          active: Boolean(tab.active),
        },
        isGrouped: Boolean(groupMetrics),
        groupId: groupMetrics ? groupMetrics.groupId : null,
        groupTitle: groupMetrics ? (groupMetrics.title || 'Untitled group') : null,
        groupHasTitle: groupMetrics ? groupMetrics.hasTitle : false,
        groupColor: groupMetrics ? groupMetrics.color : null,
        groupUniqueTabCount: groupMetrics ? groupMetrics.uniqueUrlCount : 0,
        groupTotalTabCount: groupMetrics ? groupMetrics.totalTabCount : 0,
      };

      if (!buckets.has(normUrl)) {
        buckets.set(normUrl, []);
      }
      buckets.get(normUrl).push(candidate);
    }
  }

  const clusters = [];
  const duplicateTabIds = new Set();
  const keptTabIds = new Set();
  const tabStatusMap = new Map();
  let skippedClusters = 0;

  for (const [normalizedUrl, candidates] of buckets.entries()) {
    if (candidates.length < 2) continue;

    // Sort candidates by priority so index 0 is the automatic recommended winner
    const sorted = [...candidates].sort((a, b) =>
      compareCandidateKeepPriority(a, b, mergedOptions.strategy)
    );

    const recommendedWinner = sorted[0];
    const overrideValue = overrides[normalizedUrl];
    const isSkipped = overrideValue === '__SKIP__';

    let actualWinner = recommendedWinner;
    let isManualOverride = false;

    if (!isSkipped && overrideValue) {
      const foundOverride = sorted.find((c) => c.tabId === overrideValue);
      if (foundOverride) {
        actualWinner = foundOverride;
        isManualOverride = foundOverride.tabId !== recommendedWinner.tabId;
      }
    }

    if (isSkipped) {
      skippedClusters += 1;
    }

    // Put actual winner first for clean UI reading
    const orderedItems = isSkipped
      ? sorted
      : [actualWinner, ...sorted.filter((c) => c.tabId !== actualWinner.tabId)];

    const items = orderedItems.map((item) => {
      const isWinner = !isSkipped && item.tabId === actualWinner.tabId;
      const action = isSkipped ? 'skip' : isWinner ? 'keep' : 'remove';
      const reason = buildItemReason(
        item,
        actualWinner,
        isWinner,
        isManualOverride,
        isSkipped,
        mergedOptions.strategy
      );

      if (action === 'keep') {
        keptTabIds.add(item.tabId);
      } else if (action === 'remove') {
        duplicateTabIds.add(item.tabId);
      }

      tabStatusMap.set(item.tabId, {
        status: action === 'keep' ? 'kept' : action === 'remove' ? 'duplicate' : 'skipped',
        normalizedUrl,
        reason,
        copyCount: candidates.length,
        keptInGroupTitle: actualWinner.isGrouped ? actualWinner.groupTitle : null,
        keptInGroupColor: actualWinner.isGrouped ? actualWinner.groupColor : null,
        keptInWindowName: actualWinner.windowName,
      });

      return {
        ...item,
        action,
        isRecommended: item.tabId === recommendedWinner.tabId,
        reason,
      };
    });

    clusters.push({
      normalizedUrl,
      displayTitle: actualWinner.tab.title || actualWinner.tab.url,
      displayDomain: getDisplayDomain(actualWinner.tab.url),
      favIconUrl: items.find((i) => i.tab.favIconUrl)?.tab.favIconUrl || '',
      totalCopies: items.length,
      removableCopies: isSkipped ? 0 : items.length - 1,
      skipped: isSkipped,
      manualOverride: isManualOverride,
      recommendedTabId: recommendedWinner.tabId,
      keptTabId: isSkipped ? null : actualWinner.tabId,
      keptSummary: isSkipped
        ? 'Keeping all copies'
        : actualWinner.isGrouped
          ? `${actualWinner.groupTitle} (${actualWinner.groupTotalTabCount} tabs)`
          : `${actualWinner.windowName} · Ungrouped`,
      items,
    });
  }

  // Sort clusters: active removable clusters first, then by removable copies desc, then title
  clusters.sort((a, b) => {
    if (a.skipped !== b.skipped) return a.skipped ? 1 : -1;
    if (b.totalCopies !== a.totalCopies) return b.totalCopies - a.totalCopies;
    return a.displayTitle.localeCompare(b.displayTitle);
  });

  // Compute groups that will become completely empty after removing marked duplicates
  const emptiedGroups = [];
  for (let wIdx = 0; wIdx < (snapshot?.windows || []).length; wIdx += 1) {
    const win = snapshot.windows[wIdx];
    const windowName = win.name || `Window ${wIdx + 1}`;
    for (const group of win.groups || []) {
      const groupTabs = (win.tabs || []).filter((t) => t.groupId === group.id);
      if (groupTabs.length === 0) continue;
      const remaining = groupTabs.filter((t) => !duplicateTabIds.has(t.id));
      if (remaining.length === 0) {
        emptiedGroups.push({
          windowId: win.id,
          windowName,
          groupId: group.id,
          title: (group.title || '').trim() || 'Untitled group',
          color: group.color || 'grey',
          originalTabCount: groupTabs.length,
        });
      }
    }
  }

  return {
    options: mergedOptions,
    clusters,
    duplicateTabIds,
    keptTabIds,
    tabStatusMap,
    emptiedGroups,
    summary: {
      clusterCount: clusters.length,
      activeClusterCount: clusters.length - skippedClusters,
      skippedClusters,
      totalDuplicateTabsToRemove: duplicateTabIds.size,
      emptiedGroupCount: emptiedGroups.length,
      totalTabsBefore,
      totalTabsAfter: totalTabsBefore - duplicateTabIds.size,
    },
  };
}

/**
 * Pure function returning a new virtual snapshot with marked duplicates removed.
 * Never mutates the input snapshot or touches the live browser.
 */
export function applyDeduplication(snapshot, analysis, { removeEmptyGroups = true } = {}) {
  const duplicateIds = analysis?.duplicateTabIds || new Set();

  const nextWindows = (snapshot?.windows || []).map((win) => {
    const remainingTabs = (win.tabs || [])
      .filter((tab) => !duplicateIds.has(tab.id))
      .map((tab, idx) => ({ ...tab, index: idx }));

    const remainingGroupIds = new Set(
      remainingTabs.map((t) => t.groupId).filter(Boolean)
    );

    const nextGroups = (win.groups || [])
      .filter((group) => !removeEmptyGroups || remainingGroupIds.has(group.id))
      .map((group) => ({ ...group }));

    return {
      ...win,
      groups: nextGroups,
      tabs: remainingTabs,
    };
  });

  return {
    ...snapshot,
    windows: nextWindows,
  };
}

/**
 * Detects groups that share the exact same non-empty title (case-insensitive)
 * across windows or within the same window, recommending the largest group as
 * the primary merge target.
 */
export function findMergeableSameNameGroups(snapshot, normOptions = {}) {
  const { metricsByGroupId } = computeGroupMetrics(snapshot, normOptions);
  const byTitle = new Map();

  for (const metrics of metricsByGroupId.values()) {
    if (!metrics.hasTitle || metrics.totalTabCount === 0) continue;
    const key = metrics.title.toLowerCase();
    if (!byTitle.has(key)) {
      byTitle.set(key, []);
    }
    byTitle.get(key).push(metrics);
  }

  const mergeSuggestions = [];
  for (const groupList of byTitle.values()) {
    if (groupList.length < 2) continue;

    const sorted = [...groupList].sort((a, b) => {
      if (a.uniqueUrlCount !== b.uniqueUrlCount) return b.uniqueUrlCount - a.uniqueUrlCount;
      if (a.totalTabCount !== b.totalTabCount) return b.totalTabCount - a.totalTabCount;
      if (a.windowTabCount !== b.windowTabCount) return b.windowTabCount - a.windowTabCount;
      if (a.windowIndex !== b.windowIndex) return a.windowIndex - b.windowIndex;
      return a.firstTabIndex - b.firstTabIndex;
    });

    const primary = sorted[0];
    const secondary = sorted.slice(1);
    const tabsToMove = secondary.reduce((sum, g) => sum + g.totalTabCount, 0);

    mergeSuggestions.push({
      title: primary.title,
      primary,
      secondary,
      totalGroups: sorted.length,
      tabsToMove,
    });
  }

  return mergeSuggestions.sort((a, b) => b.tabsToMove - a.tabsToMove);
}
