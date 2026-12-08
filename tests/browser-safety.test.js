import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  captureLiveBrowserSnapshot,
  detectBrowser,
  readAllOpenBrowserGroups,
  readSingleBrowserGroup,
  restoreSnapshotToBrowser,
} from '../src/core/browser-api.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');

function collectFiles(dir, exts) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

test('STATIC SAFETY AUDIT: zero live tab/window closing or mutating APIs exist anywhere in src/', () => {
  const jsFiles = collectFiles(SRC_DIR, ['.js']);
  const forbiddenPatterns = [
    /\.tabs\.remove\b/,
    /\.windows\.remove\b/,
    /\.tabs\.discard\b/,
    /\.tabs\.ungroup\b/,
    /\.tabs\.move\b/,
  ];

  for (const file of jsFiles) {
    const code = fs.readFileSync(file, 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(code),
        false,
        `Forbidden destructive browser API (${pattern}) found in ${path.relative(ROOT_DIR, file)}`
      );
    }
  }
});

test('STATIC SECURITY AUDIT: zero unsafe DOM injection sinks (innerHTML/eval) and zero external CDNs', () => {
  const allFiles = collectFiles(SRC_DIR, ['.js', '.html', '.css']);
  const unsafeDomPatterns = [
    /\.innerHTML\s*=/,
    /\.outerHTML\s*=/,
    /document\.write\s*\(/,
    /\beval\s*\(/,
    /\bnew\s+Function\s*\(/,
  ];

  for (const file of allFiles) {
    const text = fs.readFileSync(file, 'utf8');
    if (file.endsWith('.js')) {
      for (const pattern of unsafeDomPatterns) {
        assert.equal(
          pattern.test(text),
          false,
          `Unsafe sink (${pattern}) found in ${path.relative(ROOT_DIR, file)}`
        );
      }
    }
    if (file.endsWith('.html') || file.endsWith('.css')) {
      assert.equal(
        /https?:\/\//i.test(text),
        false,
        `Unexpected external URL found in ${path.relative(ROOT_DIR, file)}`
      );
    }
  }
});

test('MANIFEST AUDIT: valid MV3 manifest with minimal safe permissions and existing icon/page assets', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['tabs', 'tabGroups', 'storage']);
  assert.equal(manifest.host_permissions, undefined);

  for (const iconPath of Object.values(manifest.icons)) {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, iconPath)), true, `Missing icon: ${iconPath}`);
  }
  assert.equal(fs.existsSync(path.join(ROOT_DIR, manifest.action.default_popup)), true);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, manifest.background.service_worker)), true);

  const themeCss = fs.readFileSync(path.join(SRC_DIR, 'ui', 'theme.css'), 'utf8');
  assert.match(themeCss, /\[hidden\]\s*\{[^}]*display:\s*none\s*!important/i);
});

test('detectBrowser distinguishes Microsoft Edge from Google Chrome accurately', () => {
  assert.equal(
    detectBrowser('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0').id,
    'edge'
  );
  assert.equal(
    detectBrowser('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36').id,
    'chrome'
  );
});

test('captureLiveBrowserSnapshot reads Edge windows, groups, collapsed states, sleeping tabs, and excludes Tab Manager own tab', async () => {
  const mockApi = {
    runtime: {
      getURL: () => 'chrome-extension://tabmanager-test-id/',
    },
    windows: {
      getAll: async () => [
        {
          id: 100,
          focused: true,
          state: 'maximized',
          incognito: false,
          tabs: [
            { id: 1, index: 0, url: 'https://pinned.dev', title: 'Pinned', pinned: true, active: false, groupId: -1 },
            { id: 2, index: 1, url: 'https://edge-group-a.dev', title: 'Group A1', pinned: false, active: true, discarded: true, groupId: 501 },
            { id: 3, index: 2, url: 'https://edge-group-b.dev', title: 'Group A2', pinned: false, active: false, groupId: 501 },
            { id: 4, index: 3, url: 'chrome-extension://tabmanager-test-id/src/workspace/workspace.html', title: 'Tab Manager', pinned: false, active: false, groupId: -1 },
            { id: 5, index: 4, url: 'edge://settings', title: 'Settings', pinned: false, active: false, groupId: -1 },
          ],
        },
      ],
    },
    tabGroups: {
      query: async () => [
        { id: 501, windowId: 100, title: 'Edge Vertical Group', color: 'cyan', collapsed: true },
      ],
    },
  };

  const { snapshot, sourceMeta } = await captureLiveBrowserSnapshot({ includeSelfTab: false }, mockApi);

  assert.equal(sourceMeta.excludedSelfTabs, 1);
  assert.equal(snapshot.windows.length, 1);
  assert.equal(snapshot.windows[0].groups.length, 1);
  assert.equal(snapshot.windows[0].groups[0].title, 'Edge Vertical Group');
  assert.equal(snapshot.windows[0].groups[0].color, 'cyan');
  assert.equal(snapshot.windows[0].groups[0].collapsed, true);
  assert.equal(snapshot.windows[0].tabs.length, 4);
  assert.equal(snapshot.windows[0].tabs[1].discarded, true);
});

test('restoreSnapshotToBrowser opens ONLY new windows, preserves Edge/Chrome groups, falls back unsupported color, and collapses reliably', async () => {
  let nextWinId = 900;
  let nextTabId = 5000;
  let nextGroupId = 700;
  const events = [];

  const mockApi = {
    windows: {
      create: async ({ url, focused }) => {
        const winId = nextWinId++;
        const firstTabId = nextTabId++;
        events.push({ type: 'window.create', winId, url, focused });
        return { id: winId, tabs: [{ id: firstTabId, url }] };
      },
    },
    tabs: {
      create: async ({ windowId, url, pinned, active }) => {
        const id = nextTabId++;
        events.push({ type: 'tab.create', windowId, id, url, pinned, active });
        return { id, windowId, url, pinned, active };
      },
      update: async (tabId, props) => {
        events.push({ type: 'tab.update', tabId, props });
        return { id: tabId, ...props };
      },
      group: async ({ tabIds, createProperties }) => {
        const gid = nextGroupId++;
        events.push({ type: 'tabs.group', gid, tabIds, windowId: createProperties.windowId });
        return gid;
      },
    },
    tabGroups: {
      update: async (gid, props) => {
        // Simulate an older Edge build rejecting 'orange' color
        if (props.color === 'orange') {
          throw new Error('Invalid color: orange');
        }
        events.push({ type: 'tabGroups.update', gid, props });
        return { id: gid, ...props };
      },
    },
  };

  const snapshot = {
    windows: [
      {
        id: 'w1',
        name: 'Restored Window',
        groups: [
          { id: 'g1', title: 'Orange Edge Group', color: 'orange', collapsed: true },
        ],
        tabs: [
          { id: 't1', url: 'https://pinned.site', title: 'Pinned', pinned: true, groupId: null },
          { id: 't2', url: 'https://one.site', title: 'One', pinned: false, groupId: 'g1' },
          { id: 't3', url: 'https://two.site', title: 'Two', pinned: false, groupId: 'g1' },
          { id: 't4', url: 'edge://settings', title: 'Edge Internal', pinned: false, groupId: null },
          { id: 't5', url: 'https://ungrouped.site', title: 'Ungrouped', pinned: false, groupId: null },
        ],
      },
    ],
  };

  const report = await restoreSnapshotToBrowser(
    snapshot,
    {
      includeInternalUrls: false,
      currentBrowserId: 'chrome',
      throttleMs: 0,
    },
    null,
    mockApi
  );

  assert.equal(report.createdWindows, 1);
  assert.equal(report.createdGroups, 1);
  assert.equal(report.createdTabs, 4); // edge://settings skipped safely
  assert.equal(report.skippedInternal, 1);

  // First tab was pinned safely via tabs.update on newly created tab
  assert.ok(events.some((e) => e.type === 'tab.update' && e.props.pinned === true));

  // Only unpinned grouped tabs (t2 & t3) were grouped
  const groupEvent = events.find((e) => e.type === 'tabs.group');
  assert.equal(groupEvent.tabIds.length, 2);

  // 'orange' safely fell back to 'yellow'
  assert.ok(
    events.some((e) => e.type === 'tabGroups.update' && e.props.title === 'Orange Edge Group' && e.props.color === 'yellow')
  );

  // Collapsed state was applied after ensuring a non-collapsed tab was active
  const activeIdx = events.findIndex((e) => e.type === 'tab.update' && e.props.active === true);
  const collapseIdx = events.findIndex((e) => e.type === 'tabGroups.update' && e.props.collapsed === true);
  assert.ok(activeIdx !== -1 && collapseIdx > activeIdx);
});

test('readSingleBrowserGroup and readAllOpenBrowserGroups read Edge groups in exact index order (read-only)', async () => {
  const mockApi = {
    runtime: { getURL: () => 'chrome-extension://tabmanager-test/' },
    tabGroups: {
      query: async () => [{ id: 88, windowId: 1, title: 'VPN', color: 'purple', collapsed: false }],
      get: async (id) => (id === 88 ? { id: 88, windowId: 1, title: 'VPN', color: 'purple', collapsed: false } : null),
    },
    tabs: {
      query: async ({ groupId }) => (groupId === 88
        ? [
            { id: 20, index: 5, pendingUrl: 'https://second-vpn.dev', title: '', groupId: 88, discarded: true },
            { id: 19, index: 4, url: 'https://first-vpn.dev', title: 'First VPN', groupId: 88 },
          ]
        : []),
    },
  };

  const single = await readSingleBrowserGroup(88, mockApi);
  assert.equal(single.title, 'VPN');
  assert.equal(single.color, 'purple');
  assert.deepEqual(
    single.tabs.map((t) => t.url),
    ['https://first-vpn.dev', 'https://second-vpn.dev']
  );
  assert.equal(single.tabs[1].discarded, true);

  const all = await readAllOpenBrowserGroups(mockApi);
  assert.equal(all.length, 1);
});
