import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildExportPayload,
  generateExportFilename,
  validateAndNormalizeImport,
} from '../src/core/schema.js';

test('export and import round-trip preserves Windows, Edge/Chrome Tab Groups, colors, collapsed state, and pinned order', () => {
  const snapshot = {
    windows: [
      {
        id: 'win_orig_1',
        name: 'Main Edge Window',
        focused: true,
        state: 'maximized',
        groups: [
          { id: 'grp_orig_1', title: 'Frontend', color: 'purple', collapsed: true },
          { id: 'grp_orig_2', title: '', color: 'orange', collapsed: false },
        ],
        tabs: [
          { id: 't1', url: 'https://github.com', title: 'GitHub', favIconUrl: 'https://github.com/favicon.ico', pinned: true, active: false, groupId: null },
          { id: 't2', url: 'https://react.dev', title: 'React', favIconUrl: '', pinned: false, active: true, groupId: 'grp_orig_1' },
          { id: 't3', url: 'https://vite.dev', title: 'Vite', favIconUrl: '', pinned: false, active: false, groupId: 'grp_orig_1' },
          { id: 't4', url: 'https://developer.mozilla.org', title: 'MDN', favIconUrl: '', pinned: false, active: false, groupId: 'grp_orig_2' },
          { id: 't5', url: 'edge://settings', title: 'Edge Settings', favIconUrl: '', pinned: false, active: false, groupId: null },
        ],
      },
    ],
  };

  const exported = buildExportPayload(snapshot, {
    backupName: 'Edge Friday Backup',
    notes: 'All work tabs cleaned',
    sourceBrowser: 'Microsoft Edge',
    includeInternalPages: true,
    includeFavicons: true,
  });

  assert.equal(exported.schemaVersion, '1.0.0');
  assert.equal(exported.app, 'Tab Manager');
  assert.equal(exported.stats.windows, 1);
  assert.equal(exported.stats.groups, 2);
  assert.equal(exported.stats.tabs, 5);

  const json = JSON.stringify(exported, null, 2);
  const imported = validateAndNormalizeImport(json);

  assert.equal(imported.ok, true);
  assert.equal(imported.stats.windows, 1);
  assert.equal(imported.stats.groups, 2);
  assert.equal(imported.stats.tabs, 5);
  assert.equal(imported.meta.sourceBrowser, 'Microsoft Edge');
  assert.equal(imported.meta.backupName, 'Edge Friday Backup');

  const win = imported.snapshot.windows[0];
  assert.equal(win.groups[0].title, 'Frontend');
  assert.equal(win.groups[0].color, 'purple');
  assert.equal(win.groups[0].collapsed, true);
  assert.equal(win.groups[1].color, 'orange');

  // Fresh UUIDs should be generated while preserving exact group references
  assert.notEqual(win.groups[0].id, 'grp_orig_1');
  const reactTab = win.tabs.find((t) => t.url === 'https://react.dev');
  assert.equal(reactTab.groupId, win.groups[0].id);
  assert.equal(win.tabs[0].pinned, true);
  assert.equal(win.tabs[0].groupId, null);
});

test('validateAndNormalizeImport blocks XSS URLs, fixes bad colors, and detaches pinned grouped tabs', () => {
  const maliciousPayload = {
    schemaVersion: '1.0.0',
    windows: [
      {
        name: 'Untrusted Backup',
        groups: [{ id: 'g1', title: 'Docs', color: 'neon-ultraviolet', collapsed: false }],
        tabs: [
          { url: 'javascript:alert(document.cookie)', title: 'Evil 1', pinned: false, groupId: 'g1' },
          { url: 'data:text/html,<script>alert(1)</script>', title: 'Evil 2', pinned: false, groupId: null },
          { url: 'https://safe.example.com', title: 'Safe Pinned', pinned: true, groupId: 'g1', favIconUrl: 'javascript:void(0)' },
          { url: 'https://docs.example.com', title: 'Safe Grouped', pinned: false, groupId: 'g1' },
        ],
      },
    ],
  };

  const res = validateAndNormalizeImport(JSON.stringify(maliciousPayload));
  assert.equal(res.ok, true);
  assert.equal(res.stats.tabs, 2);
  assert.equal(res.stats.blockedUrls, 2);
  assert.equal(res.stats.sanitizedColors, 1);

  const win = res.snapshot.windows[0];
  assert.equal(win.groups[0].color, 'grey');
  const pinnedTab = win.tabs.find((t) => t.url === 'https://safe.example.com');
  assert.equal(pinnedTab.pinned, true);
  assert.equal(pinnedTab.groupId, null);
  assert.equal(pinnedTab.favIconUrl, '');
});

test('validateAndNormalizeImport rejects invalid JSON and future unsupported schema versions', () => {
  assert.equal(validateAndNormalizeImport('{not-json').ok, false);
  assert.equal(validateAndNormalizeImport(JSON.stringify({ schemaVersion: '2.0.0', windows: [] })).ok, false);
  assert.equal(validateAndNormalizeImport(JSON.stringify({ schemaVersion: '1.0.0', windows: [] })).ok, false);
});

test('generateExportFilename sanitizes custom backup names cleanly', () => {
  const dt = new Date(2026, 11, 8, 16, 51);
  assert.equal(
    generateExportFilename('Work & Research / Edge!', dt),
    'tab-manager-work-research-edge-2026-12-08_16-51.json'
  );
  assert.equal(
    generateExportFilename('', dt),
    'tab-manager-backup-2026-12-08_16-51.json'
  );
});

test('buildExportPayload honors selectedTabIds, drops unselected groups, and preserves exact native browser order', () => {
  const snapshot = {
    windows: [
      {
        id: 'w1',
        name: 'Edge Main',
        groups: [
          { id: 'g1', title: 'First Group', color: 'blue', collapsed: true },
          { id: 'g2', title: 'Second Group', color: 'green', collapsed: false },
        ],
        tabs: [
          { id: 't1', url: 'https://first.dev', title: 'First', pinned: false, groupId: 'g1' },
          { id: 't2', url: 'https://second.dev', title: 'Second', pinned: false, groupId: 'g1' },
          { id: 't3', url: 'https://third.dev', title: 'Third', pinned: false, groupId: 'g2' },
          { id: 't4', url: 'https://fourth.dev', title: 'Fourth', pinned: false, groupId: null },
        ],
      },
    ],
  };

  // Select only t1 (from g1) and t4 (ungrouped); omit t2 and entire g2 (t3)
  const payload = buildExportPayload(snapshot, {
    selectedTabIds: new Set(['t4', 't1']), // intentionally out-of-order set
    sourceBrowser: 'Microsoft Edge',
  });

  assert.equal(payload.stats.windows, 1);
  assert.equal(payload.stats.groups, 1);
  assert.equal(payload.stats.tabs, 2);
  assert.equal(payload.windows[0].groups[0].title, 'First Group');
  // Export MUST maintain exact browser index order: t1 before t4 (never reversed)
  assert.deepEqual(
    payload.windows[0].tabs.map((t) => t.url),
    ['https://first.dev', 'https://fourth.dev']
  );
});
