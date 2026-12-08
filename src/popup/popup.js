/**
 * Tab Manager Quick Popup Controller
 * Strictly read-only live browser telemetry + fast launchers into the isolated Staging Workspace.
 */

import { captureLiveBrowserSnapshot, detectBrowser } from '../core/browser-api.js';
import { STORAGE_KEYS } from '../core/constants.js';
import { analyzeDuplicates } from '../core/deduplicator.js';
import { computeSnapshotStats } from '../core/schema.js';
import { createIcon } from '../ui/icons.js';

function mountIcons() {
  document.getElementById('shield-icon')?.appendChild(createIcon('shieldCheck', 'md-icon--sm'));
  document.getElementById('draft-icon')?.appendChild(createIcon('info', 'md-icon--sm'));
  document.getElementById('open-icon')?.appendChild(createIcon('layers'));
  document.getElementById('dup-icon')?.appendChild(createIcon('duplicates', 'md-icon--sm'));
  document.getElementById('export-icon')?.appendChild(createIcon('download', 'md-icon--sm'));
  document.getElementById('import-icon')?.appendChild(createIcon('upload', 'md-icon--sm'));
  document.getElementById('restore-icon')?.appendChild(createIcon('restore', 'md-icon--sm'));
  document.getElementById('lock-icon')?.appendChild(createIcon('lock', 'md-icon--sm'));
}

async function openWorkspace(intent = '') {
  try {
    await chrome.runtime.sendMessage({ type: 'OPEN_WORKSPACE', intent });
    window.close();
  } catch {
    const baseUrl = chrome.runtime.getURL('src/workspace/workspace.html');
    const url = intent ? `${baseUrl}#intent=${encodeURIComponent(intent)}` : baseUrl;
    await chrome.tabs.create({ url, active: true });
    window.close();
  }
}

async function initPopup() {
  mountIcons();

  document.getElementById('btn-open-workspace').addEventListener('click', () => openWorkspace(''));
  document.getElementById('btn-open-duplicates').addEventListener('click', () => openWorkspace('duplicates'));
  document.getElementById('btn-open-export').addEventListener('click', () => openWorkspace('export'));
  document.getElementById('btn-open-import').addEventListener('click', () => openWorkspace('import'));
  document.getElementById('btn-open-restore').addEventListener('click', () => openWorkspace('restore'));

  const browser = detectBrowser();
  document.getElementById('browser-label').textContent = `${browser.name} · Tab Groups Ready`;

  // Check if there's an unsaved staging draft
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.STAGING_DRAFT);
    const draft = res?.[STORAGE_KEYS.STAGING_DRAFT];
    if (draft?.hasUnsavedEdits) {
      document.getElementById('draft-notice').hidden = false;
    }
  } catch {
    // Ignore storage lookup errors
  }

  // Read-only live scan
  try {
    const { snapshot } = await captureLiveBrowserSnapshot({ includeSelfTab: false });
    const stats = computeSnapshotStats(snapshot);
    const dedup = analyzeDuplicates(snapshot);

    document.getElementById('stat-windows').textContent = String(stats.windows);
    document.getElementById('stat-groups').textContent = String(stats.groups);
    document.getElementById('stat-tabs').textContent = String(stats.tabs);
    document.getElementById('stat-dups').textContent = String(dedup.summary.totalDuplicateTabsToRemove);

    if (dedup.summary.totalDuplicateTabsToRemove > 0) {
      document.getElementById('stat-dups-tile').classList.add('stat-tile--highlight');
      document.getElementById('dup-btn-label').textContent = `Duplicates (${dedup.summary.totalDuplicateTabsToRemove})`;
    }

    // Show preview pills of live Chrome/Edge tab groups
    const allGroups = [];
    for (const win of snapshot.windows) {
      for (const grp of win.groups) {
        const count = win.tabs.filter((t) => t.groupId === grp.id).length;
        if (count > 0) {
          allGroups.push({ ...grp, count });
        }
      }
    }

    if (allGroups.length > 0) {
      const section = document.getElementById('groups-preview-section');
      const list = document.getElementById('groups-preview-list');
      const moreLabel = document.getElementById('groups-more-label');
      section.hidden = false;
      list.replaceChildren();

      const maxVisible = 6;
      const shown = allGroups.slice(0, maxVisible);
      for (const grp of shown) {
        const pill = document.createElement('span');
        pill.className = `group-pill gcolor-${grp.color || 'grey'}`;

        const dot = document.createElement('span');
        dot.className = `group-dot gcolor-${grp.color || 'grey'}`;
        pill.appendChild(dot);

        const label = document.createElement('span');
        label.textContent = `${grp.title || 'Untitled'} (${grp.count})`;
        pill.appendChild(label);

        list.appendChild(pill);
      }

      if (allGroups.length > maxVisible) {
        moreLabel.textContent = `+${allGroups.length - maxVisible} more`;
      } else {
        moreLabel.textContent = `${allGroups.length} total`;
      }
    }
  } catch (err) {
    document.getElementById('browser-label').textContent = 'Ready to open workspace';
  }
}

initPopup();
