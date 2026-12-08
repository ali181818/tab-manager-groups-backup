import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeDuplicates } from '../src/core/deduplicator.js';
import { StagingStore } from '../src/core/staging-store.js';

function createBaseSnapshot() {
  return {
    windows: [
      {
        id: 'w1',
        name: 'Window 1',
        groups: [
          { id: 'g1', title: 'Research', color: 'blue', collapsed: false },
          { id: 'g2', title: 'Temp', color: 'grey', collapsed: false },
        ],
        tabs: [
          { id: 't1', url: 'https://alpha.dev', title: 'Alpha', pinned: false, groupId: 'g1' },
          { id: 't2', url: 'https://beta.dev', title: 'Beta', pinned: false, groupId: 'g1' },
          { id: 't3', url: 'https://alpha.dev', title: 'Alpha Copy', pinned: false, groupId: 'g2' },
          { id: 't4', url: 'https://gamma.dev', title: 'Gamma', pinned: false, groupId: null },
        ],
      },
    ],
  };
}

test('StagingStore supports full Undo, Redo, Reset, and diff tracking without mutating baseline', () => {
  const store = new StagingStore();
  store.loadSnapshot(createBaseSnapshot(), { kind: 'live', browserName: 'Microsoft Edge' });

  assert.equal(store.canUndo(), false);
  assert.equal(store.hasUnsavedEdits, false);

  // Apply deduplication in staging
  const analysis = analyzeDuplicates(store.currentSnapshot);
  const removed = store.applyDeduplication(analysis, { removeEmptyGroups: true });
  assert.equal(removed, 1);
  assert.equal(store.currentSnapshot.windows[0].tabs.length, 3);
  assert.equal(store.currentSnapshot.windows[0].groups.length, 1); // g2 cleaned up
  assert.equal(store.canUndo(), true);
  assert.equal(store.computeDiffSummary().tabDelta, -1);

  // Undo restores exact prior state
  store.undo();
  assert.equal(store.currentSnapshot.windows[0].tabs.length, 4);
  assert.equal(store.currentSnapshot.windows[0].groups.length, 2);
  assert.equal(store.canRedo(), true);

  // Redo re-applies deduplication
  store.redo();
  assert.equal(store.currentSnapshot.windows[0].tabs.length, 3);

  // Reset returns to original baseline
  store.resetToOriginal();
  assert.equal(store.currentSnapshot.windows[0].tabs.length, 4);
  assert.equal(store.computeDiffSummary().hasChanges, false);
});

test('StagingStore ungroup keeps tabs while delete group removes both, and mergeGroupsIntoPrimary consolidates cleanly', () => {
  const store = new StagingStore();
  store.loadSnapshot(createBaseSnapshot(), { kind: 'live', browserName: 'Google Chrome' });

  // Ungroup g2 keeps t3
  store.removeGroup('w1', 'g2', { deleteTabs: false });
  assert.equal(store.currentSnapshot.windows[0].groups.length, 1);
  assert.equal(store.currentSnapshot.windows[0].tabs.length, 4);
  assert.equal(store.currentSnapshot.windows[0].tabs.find((t) => t.id === 't3').groupId, null);

  store.undo();

  // Merge g2 into g1
  const moved = store.mergeGroupsIntoPrimary('w1', 'g1', [{ windowId: 'w1', groupId: 'g2' }]);
  assert.equal(moved, 1);
  assert.equal(store.currentSnapshot.windows[0].groups.length, 1);
  assert.equal(store.currentSnapshot.windows[0].tabs.filter((t) => t.groupId === 'g1').length, 3);
});

test('StagingStore draft serialization and hydration preserve state cleanly', () => {
  const store = new StagingStore();
  store.loadSnapshot(createBaseSnapshot(), { kind: 'live', browserName: 'Microsoft Edge' });
  store.removeTab('w1', 't4');

  const draft = store.toDraftObject();
  const restoredStore = new StagingStore();
  assert.equal(restoredStore.hydrateFromDraft(draft), true);
  assert.equal(restoredStore.currentSnapshot.windows[0].tabs.length, 3);
  assert.equal(restoredStore.originalSnapshot.windows[0].tabs.length, 4);
  assert.equal(restoredStore.hasUnsavedEdits, true);
});

test('StagingStore upsertCollectedGroup collects saved groups cleanly, updates titles in-place, and avoids duplicating reopened groups', () => {
  const store = new StagingStore();
  store.loadSnapshot(createBaseSnapshot(), { kind: 'live', browserName: 'Microsoft Edge' });

  // 1. First saved group opened from Edge menu
  const r1 = store.upsertCollectedGroup({
    collectorKey: 'live_grp_901',
    title: 'SKILLS',
    color: 'cyan',
    collapsed: false,
    tabs: [
      { url: 'https://skill-a.dev', title: 'https://skill-a.dev' },
      { url: 'https://skill-b.dev', title: 'Skill B' },
    ],
  });
  assert.equal(r1.added, true);
  assert.equal(store.undoStack.length, 1);

  const collectedWin = store.currentSnapshot.windows.find((w) => w.id === 'win_collected_saved_groups');
  assert.ok(collectedWin);
  assert.equal(collectedWin.groups.length, 1);
  assert.equal(collectedWin.tabs.length, 2);

  // 2. Edge finishes loading tab title -> updates in-place without adding another Undo step
  const r2 = store.upsertCollectedGroup({
    collectorKey: 'live_grp_901',
    title: 'SKILLS',
    color: 'cyan',
    collapsed: false,
    tabs: [
      { url: 'https://skill-a.dev', title: 'Skill A Loaded Title' },
      { url: 'https://skill-b.dev', title: 'Skill B' },
    ],
  });
  assert.equal(r2.added, false);
  assert.equal(r2.updated, true);
  assert.equal(store.undoStack.length, 1);
  assert.equal(collectedWin.tabs[0].title, 'Skill A Loaded Title');

  // 3. Re-opening the same saved group later (new numeric browserGroupId 999) does NOT duplicate it
  const r3 = store.upsertCollectedGroup({
    collectorKey: 'live_grp_999',
    title: 'SKILLS',
    color: 'cyan',
    collapsed: false,
    tabs: [
      { url: 'https://skill-a.dev', title: 'Skill A Loaded Title' },
      { url: 'https://skill-b.dev', title: 'Skill B' },
    ],
  });
  assert.equal(r3.added, false);
  assert.equal(collectedWin.groups.length, 1);

  // 4. Opening a DIFFERENT untitled group adds cleanly as a 2nd collected group
  const r4 = store.upsertCollectedGroup({
    collectorKey: 'live_grp_1001',
    title: '',
    color: 'purple',
    collapsed: false,
    tabs: [{ url: 'https://unique-saved.dev', title: 'Unique Saved' }],
  });
  assert.equal(r4.added, true);
  assert.equal(store.currentSnapshot.windows.find((w) => w.id === 'win_collected_saved_groups').groups.length, 2);
});
