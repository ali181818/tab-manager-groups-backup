import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeDuplicates,
  applyDeduplication,
  findMergeableSameNameGroups,
} from '../src/core/deduplicator.js';

function makeSampleSnapshot() {
  return {
    windows: [
      {
        id: 'w1',
        name: 'Window 1',
        groups: [
          { id: 'g_main', title: 'Core Research', color: 'blue', collapsed: false },
          { id: 'g_small', title: 'Temp', color: 'grey', collapsed: false },
        ],
        tabs: [
          { id: 't_pin', url: 'https://mail.example.com', title: 'Mail', pinned: true, groupId: null },
          // Main group with 4 distinct tabs
          { id: 't_m1', url: 'https://docs.dev/guide/', title: 'Guide', pinned: false, groupId: 'g_main' },
          { id: 't_m2', url: 'https://docs.dev/api', title: 'API', pinned: false, groupId: 'g_main' },
          { id: 't_m3', url: 'https://docs.dev/faq', title: 'FAQ', pinned: false, groupId: 'g_main' },
          { id: 't_m4', url: 'https://docs.dev/changelog', title: 'Changelog', pinned: false, groupId: 'g_main' },
          // Duplicate inside the SAME main group
          { id: 't_m_dup', url: 'https://docs.dev/api', title: 'API Duplicate', pinned: false, groupId: 'g_main' },
          // Smaller group containing only a duplicate of the main group's tab
          { id: 't_s1', url: 'https://docs.dev/guide', title: 'Guide copy', pinned: false, groupId: 'g_small' },
          // Ungrouped duplicate of Mail & Guide
          { id: 't_u1', url: 'https://docs.dev/guide', title: 'Guide ungrouped', pinned: false, groupId: null },
          { id: 't_u2', url: 'https://mail.example.com/', title: 'Mail ungrouped', pinned: false, groupId: null },
        ],
      },
      {
        id: 'w2',
        name: 'Window 2',
        groups: [
          { id: 'g_untitled', title: '', color: 'purple', collapsed: true },
        ],
        tabs: [
          { id: 't_w2_1', url: 'https://docs.dev/faq', title: 'FAQ copy', pinned: false, groupId: 'g_untitled' },
          { id: 't_w2_2', url: 'https://other.dev/unique', title: 'Unique', pinned: false, groupId: 'g_untitled' },
        ],
      },
    ],
  };
}

test('analyzeDuplicates keeps the primary group with the most tabs and flags smaller/ungrouped copies', () => {
  const snapshot = makeSampleSnapshot();
  const analysis = analyzeDuplicates(snapshot);

  // docs.dev/guide appears in g_main (4 unique tabs), g_small (1 tab), and ungrouped -> MUST keep t_m1
  const guideCluster = analysis.clusters.find((c) => c.normalizedUrl === 'https://docs.dev/guide');
  assert.ok(guideCluster);
  assert.equal(guideCluster.keptTabId, 't_m1');
  assert.equal(guideCluster.totalCopies, 3);
  assert.equal(analysis.duplicateTabIds.has('t_s1'), true);
  assert.equal(analysis.duplicateTabIds.has('t_u1'), true);
  assert.equal(analysis.duplicateTabIds.has('t_m1'), false);

  // docs.dev/api appears twice in g_main -> MUST keep earliest t_m2, mark t_m_dup as duplicate
  const apiCluster = analysis.clusters.find((c) => c.normalizedUrl === 'https://docs.dev/api');
  assert.equal(apiCluster.keptTabId, 't_m2');
  assert.equal(analysis.duplicateTabIds.has('t_m_dup'), true);

  // docs.dev/faq appears in g_main (4 unique tabs) and g_untitled (2 unique tabs) -> MUST keep t_m3
  const faqCluster = analysis.clusters.find((c) => c.normalizedUrl === 'https://docs.dev/faq');
  assert.equal(faqCluster.keptTabId, 't_m3');
  assert.equal(analysis.duplicateTabIds.has('t_w2_1'), true);

  // mail.example.com appears pinned vs unpinned ungrouped -> MUST keep pinned t_pin
  const mailCluster = analysis.clusters.find((c) => c.normalizedUrl === 'https://mail.example.com');
  assert.equal(mailCluster.keptTabId, 't_pin');
  assert.equal(analysis.duplicateTabIds.has('t_u2'), true);

  // g_small loses its only tab (t_s1), so it must be reported in emptiedGroups
  assert.equal(analysis.emptiedGroups.length, 1);
  assert.equal(analysis.emptiedGroups[0].groupId, 'g_small');
});

test('bloated group with many identical copies of 1 URL does NOT beat a genuine primary group with distinct tabs', () => {
  const snapshot = {
    windows: [
      {
        id: 'w1',
        name: 'Window 1',
        groups: [
          { id: 'g_bloated', title: 'Bloated', color: 'red', collapsed: false },
          { id: 'g_real', title: 'Real Project', color: 'green', collapsed: false },
        ],
        tabs: [
          // 5 repeated copies of the exact same URL -> only 1 unique URL
          { id: 'b1', url: 'https://target.dev', title: 'T', pinned: false, groupId: 'g_bloated' },
          { id: 'b2', url: 'https://target.dev', title: 'T', pinned: false, groupId: 'g_bloated' },
          { id: 'b3', url: 'https://target.dev', title: 'T', pinned: false, groupId: 'g_bloated' },
          { id: 'b4', url: 'https://target.dev', title: 'T', pinned: false, groupId: 'g_bloated' },
          { id: 'b5', url: 'https://target.dev', title: 'T', pinned: false, groupId: 'g_bloated' },
          // Genuine main group with 3 distinct tabs
          { id: 'r1', url: 'https://target.dev', title: 'T', pinned: false, groupId: 'g_real' },
          { id: 'r2', url: 'https://target.dev/a', title: 'A', pinned: false, groupId: 'g_real' },
          { id: 'r3', url: 'https://target.dev/b', title: 'B', pinned: false, groupId: 'g_real' },
        ],
      },
    ],
  };

  const analysis = analyzeDuplicates(snapshot);
  const cluster = analysis.clusters[0];
  assert.equal(cluster.keptTabId, 'r1');
  assert.equal(analysis.emptiedGroups.length, 1);
  assert.equal(analysis.emptiedGroups[0].groupId, 'g_bloated');
});

test('named group beats untitled group when both have identical tab counts', () => {
  const snapshot = {
    windows: [
      {
        id: 'w1',
        name: 'Window 1',
        groups: [
          { id: 'g_unnamed', title: '', color: 'grey', collapsed: false },
          { id: 'g_named', title: 'Engineering', color: 'blue', collapsed: false },
        ],
        tabs: [
          { id: 'u1', url: 'https://shared.dev', title: 'Shared', pinned: false, groupId: 'g_unnamed' },
          { id: 'u2', url: 'https://one.dev', title: 'One', pinned: false, groupId: 'g_unnamed' },
          { id: 'n1', url: 'https://shared.dev', title: 'Shared', pinned: false, groupId: 'g_named' },
          { id: 'n2', url: 'https://two.dev', title: 'Two', pinned: false, groupId: 'g_named' },
        ],
      },
    ],
  };

  const analysis = analyzeDuplicates(snapshot);
  assert.equal(analysis.clusters[0].keptTabId, 'n1');
});

test('manual overrides and skip work cleanly, and applyDeduplication is pure', () => {
  const snapshot = makeSampleSnapshot();
  const originalTabCount = snapshot.windows.reduce((s, w) => s + w.tabs.length, 0);

  const analysis = analyzeDuplicates(snapshot, {
    overrides: {
      'https://docs.dev/guide': 't_s1', // override to keep t_s1 instead of t_m1
      'https://mail.example.com': '__SKIP__', // skip mail cluster
    },
  });

  const guideCluster = analysis.clusters.find((c) => c.normalizedUrl === 'https://docs.dev/guide');
  assert.equal(guideCluster.keptTabId, 't_s1');
  assert.equal(guideCluster.manualOverride, true);

  const mailCluster = analysis.clusters.find((c) => c.normalizedUrl === 'https://mail.example.com');
  assert.equal(mailCluster.skipped, true);
  assert.equal(analysis.duplicateTabIds.has('t_u2'), false);

  const cleaned = applyDeduplication(snapshot, analysis, { removeEmptyGroups: true });

  // Original snapshot MUST remain completely unmodified
  assert.equal(snapshot.windows.reduce((s, w) => s + w.tabs.length, 0), originalTabCount);

  const remainingIds = new Set(cleaned.windows.flatMap((w) => w.tabs.map((t) => t.id)));
  assert.equal(remainingIds.has('t_s1'), true);
  assert.equal(remainingIds.has('t_m1'), false);
  assert.equal(remainingIds.has('t_pin'), true);
  assert.equal(remainingIds.has('t_u2'), true);
});

test('findMergeableSameNameGroups detects same-named groups across windows and picks the largest primary', () => {
  const snapshot = {
    windows: [
      {
        id: 'w1',
        name: 'Window 1',
        groups: [{ id: 'g1', title: 'Work', color: 'blue', collapsed: false }],
        tabs: [
          { id: 't1', url: 'https://a.com', title: 'A', groupId: 'g1' },
          { id: 't2', url: 'https://b.com', title: 'B', groupId: 'g1' },
        ],
      },
      {
        id: 'w2',
        name: 'Window 2',
        groups: [{ id: 'g2', title: 'work', color: 'green', collapsed: false }],
        tabs: [
          { id: 't3', url: 'https://c.com', title: 'C', groupId: 'g2' },
          { id: 't4', url: 'https://d.com', title: 'D', groupId: 'g2' },
          { id: 't5', url: 'https://e.com', title: 'E', groupId: 'g2' },
          { id: 't6', url: 'https://f.com', title: 'F', groupId: 'g2' },
        ],
      },
    ],
  };

  const suggestions = findMergeableSameNameGroups(snapshot);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].primary.groupId, 'g2');
  assert.equal(suggestions[0].secondary[0].groupId, 'g1');
  assert.equal(suggestions[0].tabsToMove, 2);
});
