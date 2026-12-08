/**
 * Tab Manager Interactive Safety Modals & Wizards
 *
 * Every sensitive or impactful workflow goes through an explicit, clear
 * Material Design 3 confirmation dialog with full impact preview.
 */

import {
  HIGH_RESTORE_TAB_THRESHOLD,
  TAB_GROUP_COLORS,
  TAB_GROUP_COLOR_LIST,
} from '../core/constants.js';
import {
  detectBrowser,
  planRestorePreview,
  restoreSnapshotToBrowser,
} from '../core/browser-api.js';
import {
  buildExportPayload,
  computeSnapshotStats,
  generateExportFilename,
} from '../core/schema.js';
import { getDisplayDomain, getDomainMonogram, isSafeFaviconUrl } from '../core/url-utils.js';
import { createCallout, showDialog } from '../ui/dialog.js';
import { createIcon } from '../ui/icons.js';

function makeStatBox(value, label) {
  const box = document.createElement('div');
  box.className = 'dialog-stat';
  const num = document.createElement('div');
  num.className = 'dialog-stat__num';
  num.textContent = String(value);
  const lbl = document.createElement('div');
  lbl.className = 'dialog-stat__lbl';
  lbl.textContent = label;
  box.append(num, lbl);
  return box;
}

function makeCheckboxRow(title, desc, checked, onChange) {
  const row = document.createElement('label');
  row.className = 'md-checkbox-row';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  if (onChange) {
    input.addEventListener('change', () => onChange(input.checked));
  }
  const textWrap = document.createElement('div');
  textWrap.className = 'md-checkbox-row__text';
  const t = document.createElement('span');
  t.className = 'md-checkbox-row__title';
  t.textContent = title;
  textWrap.appendChild(t);
  if (desc) {
    const d = document.createElement('span');
    d.className = 'md-checkbox-row__desc';
    d.textContent = desc;
    textWrap.appendChild(d);
  }
  row.append(input, textWrap);
  return { row, input };
}

/**
 * 1. Safety & Privacy Guarantee Explainer Dialog
 */
export function openSafetyGuaranteeDialog() {
  const items = [
    [
      'Zero-Touch Live Browser Guarantee',
      'Tab Manager never closes, moves, ungroups, discards, or modifies any of your open browser tabs or tab groups.',
    ],
    [
      'Isolated Virtual Sandbox',
      'All duplicate cleanup, group editing, and tab removal happen exclusively inside your temporary staging copy.',
    ],
    [
      'Full Chrome & Microsoft Edge Tab Group Fidelity',
      'Preserves group titles, official colors, collapsed states, pinned tabs, and window layouts on JSON export and restore.',
    ],
    [
      'Safe New-Window Restore',
      'Restoring a backup always opens brand-new browser window(s) and asks for explicit confirmation—with extra protection for large tab sets.',
    ],
    [
      '100% Local & Offline',
      'No cloud sync, no telemetry, and no external servers. Your tab data stays strictly on your device.',
    ],
  ];

  const list = document.createElement('div');
  list.className = 'dialog-list-box';
  list.style.maxHeight = '320px';
  list.style.gap = '10px';
  list.style.padding = '12px';

  for (const [heading, detail] of items) {
    const block = document.createElement('div');
    const strong = document.createElement('div');
    strong.style.fontWeight = '600';
    strong.style.color = 'var(--md-sys-color-on-surface)';
    strong.textContent = heading;
    const p = document.createElement('div');
    p.style.fontSize = '12.5px';
    p.style.color = 'var(--md-sys-color-on-surface-variant)';
    p.textContent = detail;
    block.append(strong, p);
    list.appendChild(block);
  }

  return showDialog({
    title: 'Tab Manager Safety Guarantee',
    subtitle: 'Built to protect your live browsing sessions',
    icon: 'shieldCheck',
    tone: 'success',
    body: [
      createCallout(
        'success',
        'lock',
        'Tab Manager does not contain any browser tab-closing or window-closing actions. Your live tabs are structurally protected.'
      ),
      list,
    ],
    cancelLabel: '',
    confirmLabel: 'Got it',
    confirmStyle: 'filled',
  });
}

/**
 * 2. Deduplication Confirmation Dialog (Staging Only)
 */
export function openDeduplicateConfirmDialog(analysis, removeEmptyGroups) {
  const { summary, emptiedGroups, clusters } = analysis;
  const activeClusters = clusters.filter((c) => !c.skipped);

  const grid = document.createElement('div');
  grid.className = 'dialog-summary-grid';
  grid.append(
    makeStatBox(summary.totalDuplicateTabsToRemove, 'Duplicate Tabs Removed'),
    makeStatBox(summary.activeClusterCount, 'Duplicate URLs Cleaned'),
    makeStatBox(summary.totalTabsAfter, 'Remaining Staged Tabs')
  );

  const nodes = [
    createCallout(
      'success',
      'shieldCheck',
      'Staging only: Your open browser tabs will NOT be closed or altered. You can also Undo this action anytime (Ctrl+Z).'
    ),
    grid,
  ];

  // Highlight preserved primary groups
  const preservedGroups = new Map();
  for (const cluster of activeClusters) {
    const kept = cluster.items.find((i) => i.action === 'keep');
    if (kept?.isGrouped) {
      const key = `${kept.windowId}::${kept.groupId}`;
      if (!preservedGroups.has(key)) {
        preservedGroups.set(key, {
          title: kept.groupTitle,
          color: kept.groupColor,
          count: kept.groupTotalTabCount,
          windowName: kept.windowName,
        });
      }
    }
  }

  if (preservedGroups.size > 0) {
    const label = document.createElement('div');
    label.className = 'md-field__label';
    label.textContent = `Primary Tab Groups Preserved (${preservedGroups.size})`;
    nodes.push(label);

    const pillWrap = document.createElement('div');
    pillWrap.style.display = 'flex';
    pillWrap.style.flexWrap = 'wrap';
    pillWrap.style.gap = '6px';
    for (const grp of Array.from(preservedGroups.values()).slice(0, 12)) {
      const pill = document.createElement('span');
      pill.className = `group-pill gcolor-${grp.color || 'grey'}`;
      const dot = document.createElement('span');
      dot.className = `group-dot gcolor-${grp.color || 'grey'}`;
      const text = document.createElement('span');
      text.textContent = `${grp.title} (${grp.count} tabs)`;
      pill.append(dot, text);
      pillWrap.appendChild(pill);
    }
    nodes.push(pillWrap);
  }

  if (removeEmptyGroups && emptiedGroups.length > 0) {
    const emptyLabel = document.createElement('div');
    emptyLabel.className = 'md-field__label';
    emptyLabel.textContent = `Redundant groups that will become empty and be removed (${emptiedGroups.length})`;
    nodes.push(emptyLabel);

    const listBox = document.createElement('div');
    listBox.className = 'dialog-list-box';
    for (const grp of emptiedGroups) {
      const row = document.createElement('div');
      row.className = 'dialog-list-item';
      const left = document.createElement('span');
      left.style.display = 'inline-flex';
      left.style.alignItems = 'center';
      left.style.gap = '8px';
      const dot = document.createElement('span');
      dot.className = `group-dot gcolor-${grp.color || 'grey'}`;
      const name = document.createElement('span');
      name.textContent = `${grp.title} (${grp.windowName})`;
      left.append(dot, name);
      const count = document.createElement('span');
      count.className = 'md-badge md-badge--neutral';
      count.textContent = `${grp.originalTabCount} duplicate(s)`;
      row.append(left, count);
      listBox.appendChild(row);
    }
    nodes.push(listBox);
  }

  return showDialog({
    title: 'Confirm Duplicate Cleanup',
    subtitle: 'Applies strictly inside your virtual staging snapshot',
    icon: 'duplicates',
    tone: 'warning',
    wide: true,
    body: nodes,
    cancelLabel: 'Cancel',
    confirmLabel: `Remove ${summary.totalDuplicateTabsToRemove} Duplicate${summary.totalDuplicateTabsToRemove === 1 ? '' : 's'} (Staging)`,
    confirmStyle: 'filled',
  });
}

function makeSmallFavicon(tab) {
  if (isSafeFaviconUrl(tab.favIconUrl)) {
    const img = document.createElement('img');
    img.className = 'tab-favicon';
    img.style.width = '15px';
    img.style.height = '15px';
    img.src = tab.favIconUrl;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      const m = document.createElement('span');
      m.className = 'tab-monogram';
      m.style.width = '15px';
      m.style.height = '15px';
      m.style.fontSize = '9.5px';
      m.textContent = getDomainMonogram(tab.url, tab.title);
      img.replaceWith(m);
    });
    return img;
  }
  const m = document.createElement('span');
  m.className = 'tab-monogram';
  m.style.width = '15px';
  m.style.height = '15px';
  m.style.fontSize = '9.5px';
  m.textContent = getDomainMonogram(tab.url, tab.title);
  return m;
}

/**
 * 3. Export JSON Confirmation & Interactive Tab/Group Selection Dialog
 */
export function openExportDialog(snapshot, sourceMeta, dedupAnalysis, { displayOrder = 'newest-first' } = {}) {
  const stats = computeSnapshotStats(snapshot);
  const allTabIds = [];
  for (const w of snapshot?.windows || []) {
    for (const t of w.tabs || []) {
      allTabIds.push(t.id);
    }
  }

  const selectedTabIds = new Set(allTabIds);
  const expandedSections = new Set();
  const autoExpandAll = allTabIds.length <= 25;

  const state = {
    backupName: sourceMeta?.backupName || '',
    notes: sourceMeta?.notes || '',
    includeInternalPages: true,
    includeFavicons: true,
    filterQuery: '',
  };

  const container = document.createElement('div');
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.gap = '12px';

  if (dedupAnalysis?.summary?.totalDuplicateTabsToRemove > 0) {
    container.appendChild(
      createCallout(
        'warning',
        'warning',
        `There are still ${dedupAnalysis.summary.totalDuplicateTabsToRemove} duplicate tab(s) in staging. You can export as-is or cancel and review them in Duplicate Finder first.`
      )
    );
  }

  const statGrid = document.createElement('div');
  statGrid.className = 'dialog-summary-grid';
  const winBox = makeStatBox(stats.windows, 'Windows');
  const grpBox = makeStatBox(stats.groups, 'Tab Groups');
  const tabBox = makeStatBox(stats.tabs, 'Tabs to Export');
  statGrid.append(winBox, grpBox, tabBox);
  container.appendChild(statGrid);

  // --- Selective Export Picker ---
  const pickerHeader = document.createElement('div');
  pickerHeader.className = 'export-picker__head';

  const pickerTitleWrap = document.createElement('div');
  pickerTitleWrap.style.display = 'flex';
  pickerTitleWrap.style.alignItems = 'center';
  pickerTitleWrap.style.gap = '8px';

  const pickerLabel = document.createElement('span');
  pickerLabel.className = 'md-field__label';
  pickerLabel.textContent = 'Select tabs & groups to include in JSON';

  const selBadge = document.createElement('span');
  selBadge.className = 'md-badge md-badge--primary';
  selBadge.textContent = `${selectedTabIds.size} / ${allTabIds.length}`;
  pickerTitleWrap.append(pickerLabel, selBadge);

  const pickerQuickBtns = document.createElement('div');
  pickerQuickBtns.style.display = 'flex';
  pickerQuickBtns.style.gap = '4px';

  const btnSelectAll = document.createElement('button');
  btnSelectAll.type = 'button';
  btnSelectAll.className = 'md-btn md-btn--text md-btn--sm';
  btnSelectAll.textContent = 'Select All';

  const btnDeselectAll = document.createElement('button');
  btnDeselectAll.type = 'button';
  btnDeselectAll.className = 'md-btn md-btn--text md-btn--sm';
  btnDeselectAll.textContent = 'Deselect All';

  const btnExpandAll = document.createElement('button');
  btnExpandAll.type = 'button';
  btnExpandAll.className = 'md-btn md-btn--text md-btn--sm';
  btnExpandAll.textContent = 'Expand All';

  const btnCollapseAll = document.createElement('button');
  btnCollapseAll.type = 'button';
  btnCollapseAll.className = 'md-btn md-btn--text md-btn--sm';
  btnCollapseAll.textContent = 'Collapse All';

  pickerQuickBtns.append(btnSelectAll, btnDeselectAll, btnExpandAll, btnCollapseAll);
  pickerHeader.append(pickerTitleWrap, pickerQuickBtns);
  container.appendChild(pickerHeader);

  const filterInput = document.createElement('input');
  filterInput.type = 'search';
  filterInput.className = 'md-input export-picker__search';
  filterInput.placeholder = 'Filter groups or tabs inside export selector…';
  container.appendChild(filterInput);

  const pickerTree = document.createElement('div');
  pickerTree.className = 'export-tree';
  container.appendChild(pickerTree);

  // Build ordered section descriptor per window (respecting displayOrder in UI while JSON keeps native browser order!)
  const isReversed = displayOrder === 'newest-first';
  const windowTreeData = (snapshot?.windows || []).map((win) => {
    const pinned = win.tabs.filter((t) => t.pinned);
    const ungrouped = win.tabs.filter((t) => !t.pinned && !t.groupId);
    const groupSections = win.groups
      .map((g) => {
        const gTabs = win.tabs.filter((t) => t.groupId === g.id);
        return {
          key: `${win.id}::${g.id}`,
          kind: 'group',
          title: g.title || 'Untitled group',
          color: g.color || 'grey',
          tabs: isReversed ? [...gTabs].reverse() : gTabs,
        };
      })
      .filter((s) => s.tabs.length > 0);

    const sections = [];
    if (isReversed) {
      if (ungrouped.length > 0) {
        sections.push({
          key: `${win.id}::__UNGROUPED__`,
          kind: 'ungrouped',
          title: 'Ungrouped Tabs',
          color: null,
          tabs: [...ungrouped].reverse(),
        });
      }
      sections.push(...[...groupSections].reverse());
      if (pinned.length > 0) {
        sections.push({
          key: `${win.id}::__PINNED__`,
          kind: 'pinned',
          title: 'Pinned Tabs',
          color: null,
          tabs: [...pinned].reverse(),
        });
      }
    } else {
      if (pinned.length > 0) {
        sections.push({
          key: `${win.id}::__PINNED__`,
          kind: 'pinned',
          title: 'Pinned Tabs',
          color: null,
          tabs: pinned,
        });
      }
      sections.push(...groupSections);
      if (ungrouped.length > 0) {
        sections.push({
          key: `${win.id}::__UNGROUPED__`,
          kind: 'ungrouped',
          title: 'Ungrouped Tabs',
          color: null,
          tabs: ungrouped,
        });
      }
    }

    if (autoExpandAll) {
      for (const s of sections) expandedSections.add(s.key);
    }

    return { win, sections };
  });

  // Filename preview & metadata inputs
  const metaRow = document.createElement('div');
  metaRow.className = 'export-meta-grid';

  const nameField = document.createElement('div');
  nameField.className = 'md-field';
  const nameLabel = document.createElement('label');
  nameLabel.className = 'md-field__label';
  nameLabel.textContent = 'Backup Name (optional)';
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'md-input';
  nameInput.placeholder = 'e.g. Edge Work Backup';
  nameInput.value = state.backupName;
  nameField.append(nameLabel, nameInput);

  const notesField = document.createElement('div');
  notesField.className = 'md-field';
  const notesLabel = document.createElement('label');
  notesLabel.className = 'md-field__label';
  notesLabel.textContent = 'Notes (optional)';
  const notesInput = document.createElement('input');
  notesInput.type = 'text';
  notesInput.className = 'md-input';
  notesInput.placeholder = 'Optional note stored inside JSON…';
  notesInput.value = state.notes;
  notesInput.addEventListener('input', () => {
    state.notes = notesInput.value;
  });
  notesField.append(notesLabel, notesInput);

  metaRow.append(nameField, notesField);
  container.appendChild(metaRow);

  const filenamePreview = document.createElement('div');
  filenamePreview.style.fontSize = '12px';
  filenamePreview.style.fontFamily = 'var(--md-font-mono)';
  filenamePreview.style.color = 'var(--md-sys-color-on-surface-muted)';
  container.appendChild(filenamePreview);

  let exportConfirmBtn = null;

  const updatePreview = () => {
    const payload = buildExportPayload(snapshot, {
      ...state,
      selectedTabIds,
      sourceBrowser: sourceMeta?.browserName || detectBrowser().name,
    });
    winBox.firstChild.textContent = String(payload.stats.windows);
    grpBox.firstChild.textContent = String(payload.stats.groups);
    tabBox.firstChild.textContent = String(payload.stats.tabs);
    selBadge.textContent = `${selectedTabIds.size} / ${allTabIds.length}`;
    filenamePreview.textContent = `File: ${generateExportFilename(state.backupName)} · Native browser order preserved for restore`;
    if (exportConfirmBtn) {
      exportConfirmBtn.disabled = payload.stats.tabs === 0;
      exportConfirmBtn.textContent = payload.stats.tabs === 0
        ? 'Select at least 1 tab'
        : `Download JSON (${payload.stats.tabs} tab${payload.stats.tabs === 1 ? '' : 's'})`;
    }
  };

  const renderPickerTree = () => {
    pickerTree.replaceChildren();
    const q = state.filterQuery.trim().toLowerCase();
    let renderedSections = 0;

    for (const { win, sections } of windowTreeData) {
      const matchedSections = [];
      for (const sec of sections) {
        if (!q) {
          matchedSections.push({ sec, visibleTabs: sec.tabs });
        } else {
          const secTitleMatches = sec.title.toLowerCase().includes(q);
          const matchingTabs = secTitleMatches
            ? sec.tabs
            : sec.tabs.filter((t) => `${t.title} ${t.url}`.toLowerCase().includes(q));
          if (matchingTabs.length > 0) {
            matchedSections.push({ sec, visibleTabs: matchingTabs });
          }
        }
      }
      if (matchedSections.length === 0) continue;

      const winWrap = document.createElement('div');
      winWrap.className = 'export-tree__win';

      const winAllTabs = win.tabs || [];
      const winSelectedCount = winAllTabs.filter((t) => selectedTabIds.has(t.id)).length;

      const winHeader = document.createElement('label');
      winHeader.className = 'export-tree__win-row';
      const winCb = document.createElement('input');
      winCb.type = 'checkbox';
      winCb.checked = winAllTabs.length > 0 && winSelectedCount === winAllTabs.length;
      winCb.indeterminate = winSelectedCount > 0 && winSelectedCount < winAllTabs.length;
      winCb.addEventListener('change', () => {
        for (const t of winAllTabs) {
          if (winCb.checked) selectedTabIds.add(t.id);
          else selectedTabIds.delete(t.id);
        }
        renderPickerTree();
        updatePreview();
      });

      const winName = document.createElement('span');
      winName.style.fontWeight = '600';
      winName.textContent = win.name;

      const winCount = document.createElement('span');
      winCount.className = 'md-badge md-badge--neutral';
      winCount.style.marginLeft = 'auto';
      winCount.textContent = `${winSelectedCount}/${winAllTabs.length} tabs`;

      winHeader.append(winCb, winName, winCount);
      winWrap.appendChild(winHeader);

      const secList = document.createElement('div');
      secList.className = 'export-tree__sections';

      for (const { sec, visibleTabs } of matchedSections) {
        renderedSections += 1;
        const secSelected = sec.tabs.filter((t) => selectedTabIds.has(t.id)).length;
        const isExpanded = Boolean(q) || expandedSections.has(sec.key);

        const secWrap = document.createElement('div');
        secWrap.className = 'export-tree__section';

        const secRow = document.createElement('div');
        secRow.className = 'export-tree__sec-row';

        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        expandBtn.className = 'md-icon-btn md-icon-btn--sm';
        expandBtn.setAttribute('aria-label', isExpanded ? 'Collapse group' : 'Expand group');
        expandBtn.appendChild(createIcon(isExpanded ? 'chevronDown' : 'chevronRight', 'md-icon--sm'));
        expandBtn.addEventListener('click', () => {
          if (expandedSections.has(sec.key)) expandedSections.delete(sec.key);
          else expandedSections.add(sec.key);
          renderPickerTree();
        });

        const secCb = document.createElement('input');
        secCb.type = 'checkbox';
        secCb.checked = sec.tabs.length > 0 && secSelected === sec.tabs.length;
        secCb.indeterminate = secSelected > 0 && secSelected < sec.tabs.length;
        secCb.addEventListener('change', () => {
          for (const t of sec.tabs) {
            if (secCb.checked) selectedTabIds.add(t.id);
            else selectedTabIds.delete(t.id);
          }
          renderPickerTree();
          updatePreview();
        });

        const secLabel = document.createElement('span');
        secLabel.className = 'export-tree__sec-label';
        secLabel.addEventListener('click', () => {
          if (expandedSections.has(sec.key)) expandedSections.delete(sec.key);
          else expandedSections.add(sec.key);
          renderPickerTree();
        });

        if (sec.color) {
          const dot = document.createElement('span');
          dot.className = `group-dot gcolor-${sec.color}`;
          secLabel.appendChild(dot);
        } else if (sec.kind === 'pinned') {
          secLabel.appendChild(createIcon('pin', 'md-icon--sm'));
        }

        const titleSpan = document.createElement('span');
        titleSpan.textContent = sec.title;
        secLabel.appendChild(titleSpan);

        const countSpan = document.createElement('span');
        countSpan.className = 'export-tree__count';
        countSpan.textContent = `${secSelected}/${sec.tabs.length}`;

        secRow.append(expandBtn, secCb, secLabel, countSpan);
        secWrap.appendChild(secRow);

        if (isExpanded) {
          const tabsWrap = document.createElement('div');
          tabsWrap.className = 'export-tree__tabs';
          for (const tab of visibleTabs) {
            const tRow = document.createElement('label');
            tRow.className = 'export-tree__tab-row';
            const tCb = document.createElement('input');
            tCb.type = 'checkbox';
            tCb.checked = selectedTabIds.has(tab.id);
            tCb.addEventListener('change', () => {
              if (tCb.checked) selectedTabIds.add(tab.id);
              else selectedTabIds.delete(tab.id);
              renderPickerTree();
              updatePreview();
            });
            const tTitle = document.createElement('span');
            tTitle.className = 'export-tree__tab-title';
            tTitle.textContent = tab.title || tab.url;
            tTitle.title = tab.url;
            const tDom = document.createElement('span');
            tDom.className = 'export-tree__tab-dom';
            tDom.textContent = getDisplayDomain(tab.url);

            tRow.append(tCb, makeSmallFavicon(tab), tTitle, tDom);
            tabsWrap.appendChild(tRow);
          }
          secWrap.appendChild(tabsWrap);
        }

        secList.appendChild(secWrap);
      }

      winWrap.appendChild(secList);
      pickerTree.appendChild(winWrap);
    }

    if (renderedSections === 0) {
      const empty = document.createElement('div');
      empty.style.padding = '16px';
      empty.style.textAlign = 'center';
      empty.style.fontSize = '12.5px';
      empty.style.color = 'var(--md-sys-color-on-surface-muted)';
      empty.textContent = 'No tabs or groups match your filter.';
      pickerTree.appendChild(empty);
    }
  };

  btnSelectAll.addEventListener('click', () => {
    for (const id of allTabIds) selectedTabIds.add(id);
    renderPickerTree();
    updatePreview();
  });
  btnDeselectAll.addEventListener('click', () => {
    selectedTabIds.clear();
    renderPickerTree();
    updatePreview();
  });
  btnExpandAll.addEventListener('click', () => {
    for (const { sections } of windowTreeData) {
      for (const s of sections) expandedSections.add(s.key);
    }
    renderPickerTree();
  });
  btnCollapseAll.addEventListener('click', () => {
    expandedSections.clear();
    renderPickerTree();
  });
  filterInput.addEventListener('input', () => {
    state.filterQuery = filterInput.value;
    renderPickerTree();
  });

  nameInput.addEventListener('input', () => {
    state.backupName = nameInput.value;
    updatePreview();
  });

  const optsRow = document.createElement('div');
  optsRow.style.display = 'flex';
  optsRow.style.flexDirection = 'column';
  optsRow.style.gap = '8px';

  const internalToggle = makeCheckboxRow(
    `Include browser-internal pages (${stats.internalTabs} found)`,
    'Keep edge://, chrome://, and local file:// tabs in the JSON backup.',
    state.includeInternalPages,
    (checked) => {
      state.includeInternalPages = checked;
      updatePreview();
    }
  );
  const faviconToggle = makeCheckboxRow(
    'Include website favicon URLs',
    'Preserves site icons when inspecting backups later. Uncheck for smaller JSON files.',
    state.includeFavicons,
    (checked) => {
      state.includeFavicons = checked;
      updatePreview();
    }
  );
  optsRow.append(internalToggle.row, faviconToggle.row);
  container.appendChild(optsRow);

  renderPickerTree();
  updatePreview();

  return showDialog({
    title: 'Export Backup to JSON',
    subtitle: 'Choose exactly which windows, tab groups, and tabs to save as .json',
    icon: 'download',
    tone: 'primary',
    wide: true,
    body: container,
    cancelLabel: 'Cancel',
    confirmLabel: 'Download JSON Backup',
    confirmStyle: 'filled',
    onMount: ({ confirmBtn }) => {
      exportConfirmBtn = confirmBtn;
      updatePreview();
    },
    onConfirm: () => {
      const payload = buildExportPayload(snapshot, {
        ...state,
        selectedTabIds,
        sourceBrowser: sourceMeta?.browserName || detectBrowser().name,
      });
      if (payload.stats.tabs === 0) {
        return false;
      }
      return {
        payload,
        filename: generateExportFilename(state.backupName),
      };
    },
  });
}

/**
 * 4. Import JSON Review & Mode Selection Dialog
 * Lets the user inspect validated contents before loading or merging into staging.
 */
export function openImportReviewDialog(validation, fileName, hasExistingTabs, hasUnsavedEdits) {
  const { stats, meta, warnings } = validation;
  const nodes = [];

  nodes.push(
    createCallout(
      'info',
      'shieldCheck',
      'Safe two-step import: Loading a JSON file places it into your isolated Staging Workspace first—no browser tabs will open until you explicitly choose Restore.'
    )
  );

  const grid = document.createElement('div');
  grid.className = 'dialog-summary-grid';
  grid.append(
    makeStatBox(stats.windows, 'Windows'),
    makeStatBox(stats.groups, 'Tab Groups'),
    makeStatBox(stats.tabs, 'Valid Tabs')
  );
  nodes.push(grid);

  // Backup metadata summary
  const metaBox = document.createElement('div');
  metaBox.className = 'dialog-list-box';
  const rows = [
    ['File', fileName],
    ['Source Browser', meta.sourceBrowser || 'Unknown'],
    ['Backup Name', meta.backupName || '—'],
    ['Exported At', meta.exportedAt ? new Date(meta.exportedAt).toLocaleString() : 'Unknown'],
    ['Schema Version', meta.schemaVersion],
  ];
  if (meta.notes) rows.push(['Notes', meta.notes]);

  for (const [k, v] of rows) {
    const r = document.createElement('div');
    r.className = 'dialog-list-item';
    const left = document.createElement('span');
    left.style.color = 'var(--md-sys-color-on-surface-muted)';
    left.textContent = k;
    const right = document.createElement('span');
    right.style.fontWeight = '500';
    right.style.textAlign = 'right';
    right.textContent = v;
    r.append(left, right);
    metaBox.appendChild(r);
  }
  nodes.push(metaBox);

  if (warnings.length > 0) {
    for (const w of warnings) {
      nodes.push(createCallout('warning', 'warning', w));
    }
  }

  let selectedMode = 'replace';
  if (hasExistingTabs) {
    const modeWrap = document.createElement('div');
    modeWrap.style.display = 'flex';
    modeWrap.style.flexDirection = 'column';
    modeWrap.style.gap = '8px';

    const modeLabel = document.createElement('div');
    modeLabel.className = 'md-field__label';
    modeLabel.textContent = 'How would you like to load this backup into staging?';
    modeWrap.appendChild(modeLabel);

    const makeRadio = (value, title, desc, checked) => {
      const lbl = document.createElement('label');
      lbl.className = 'md-checkbox-row';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'import-mode';
      radio.value = value;
      radio.checked = checked;
      radio.style.marginTop = '3px';
      radio.style.accentColor = 'var(--md-sys-color-primary)';
      radio.addEventListener('change', () => {
        if (radio.checked) selectedMode = value;
      });
      const wrap = document.createElement('div');
      wrap.className = 'md-checkbox-row__text';
      const t = document.createElement('span');
      t.className = 'md-checkbox-row__title';
      t.textContent = title;
      const d = document.createElement('span');
      d.className = 'md-checkbox-row__desc';
      d.textContent = desc;
      wrap.append(t, d);
      lbl.append(radio, wrap);
      return lbl;
    };

    modeWrap.append(
      makeRadio(
        'replace',
        'Load as Staging Workspace (Replace current draft)',
        hasUnsavedEdits
          ? 'Replaces your current unsaved staging edits. Your live browser tabs remain untouched.'
          : 'Opens this backup cleanly in staging for inspection, deduplication, or restore.',
        true
      ),
      makeRadio(
        'merge',
        'Merge into Current Staging Workspace',
        'Appends imported windows alongside your current staged tabs so you can compare and deduplicate them together.',
        false
      )
    );
    nodes.push(modeWrap);
  }

  return showDialog({
    title: 'Review JSON Backup Import',
    subtitle: 'Validated successfully — ready to load into Virtual Staging',
    icon: 'upload',
    tone: 'primary',
    wide: true,
    body: nodes,
    cancelLabel: 'Cancel',
    confirmLabel: 'Load into Staging',
    confirmStyle: 'filled',
    onConfirm: () => ({ mode: selectedMode }),
  });
}

/**
 * 5. Safe Restore Wizard + Progress Dialog
 * Opens brand-new Chrome/Edge window(s) preserving all tab groups without touching existing tabs.
 */
export async function openRestoreWizardDialog(snapshot, initialWindowId = null) {
  const browser = detectBrowser();
  const windows = snapshot?.windows || [];
  if (windows.length === 0) return null;

  // Build selective section keys: `${winId}::${groupId | '__PINNED__' | '__UNGROUPED__'}`
  const selectedKeys = new Set();
  const allSectionMeta = [];

  for (const win of windows) {
    const isIncluded = !initialWindowId || win.id === initialWindowId;
    const sections = [];

    const pinnedCount = win.tabs.filter((t) => t.pinned).length;
    if (pinnedCount > 0) {
      const key = `${win.id}::__PINNED__`;
      if (isIncluded) selectedKeys.add(key);
      sections.push({ key, label: 'Pinned Tabs', count: pinnedCount, color: null, isPinned: true });
    }

    for (const grp of win.groups) {
      const count = win.tabs.filter((t) => t.groupId === grp.id).length;
      if (count > 0) {
        const key = `${win.id}::${grp.id}`;
        if (isIncluded) selectedKeys.add(key);
        sections.push({
          key,
          label: grp.title || 'Untitled group',
          count,
          color: grp.color || 'grey',
          collapsed: grp.collapsed,
        });
      }
    }

    const ungroupedCount = win.tabs.filter((t) => !t.pinned && !t.groupId).length;
    if (ungroupedCount > 0) {
      const key = `${win.id}::__UNGROUPED__`;
      if (isIncluded) selectedKeys.add(key);
      sections.push({ key, label: 'Ungrouped Tabs', count: ungroupedCount, color: null });
    }

    allSectionMeta.push({ win, sections });
  }

  const initialPreview = planRestorePreview(snapshot, {
    selectedGroupKeys: selectedKeys,
    includeInternalUrls: false,
    combineIntoSingleWindow: false,
    currentBrowserId: browser.id,
  });

  const opts = {
    combineIntoSingleWindow: false,
    forceCollapseGroups: initialPreview.tabCount > 25,
    includeInternalUrls: false,
  };

  const container = document.createElement('div');
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  container.style.gap = '12px';

  container.appendChild(
    createCallout(
      'success',
      'shieldCheck',
      `Safe Restore (${browser.name}): Opens brand-new browser window(s) with your tab groups, colors, and titles. Your existing open tabs and windows will NOT be touched.`
    )
  );

  // Live impact preview grid
  const impactGrid = document.createElement('div');
  impactGrid.className = 'dialog-summary-grid';
  const winStat = makeStatBox(0, 'New Window(s)');
  const grpStat = makeStatBox(0, 'Tab Group(s)');
  const tabStat = makeStatBox(0, 'Tabs to Open');
  impactGrid.append(winStat, grpStat, tabStat);
  container.appendChild(impactGrid);

  // Dynamic warning slot (cross-browser / high tab count)
  const warningSlot = document.createElement('div');
  warningSlot.style.display = 'flex';
  warningSlot.style.flexDirection = 'column';
  warningSlot.style.gap = '8px';
  container.appendChild(warningSlot);

  // Selective window/group tree
  const treeLabel = document.createElement('div');
  treeLabel.className = 'md-field__label';
  treeLabel.textContent = 'Select windows & tab groups to restore';
  container.appendChild(treeLabel);

  const tree = document.createElement('div');
  tree.className = 'restore-tree';

  // High-tab-count explicit safety confirmation checkbox (dynamically shown/required)
  const guardWrap = document.createElement('div');
  guardWrap.hidden = true;
  const guardCheck = makeCheckboxRow(
    'I confirm opening a large number of tabs in new window(s)',
    'Your existing tabs remain untouched. Collapsing tab groups is recommended to reduce memory usage.',
    false,
    () => syncConfirmButton()
  );
  guardWrap.appendChild(guardCheck.row);

  let confirmButtonRef = null;
  let latestPreview = initialPreview;

  const syncConfirmButton = () => {
    if (!confirmButtonRef) return;
    const isHigh = latestPreview.tabCount > HIGH_RESTORE_TAB_THRESHOLD;
    const zeroTabs = latestPreview.tabCount === 0;
    confirmButtonRef.disabled = zeroTabs || (isHigh && !guardCheck.input.checked);
    confirmButtonRef.textContent = zeroTabs
      ? 'Select at least 1 tab'
      : `Open ${latestPreview.tabCount} Tab${latestPreview.tabCount === 1 ? '' : 's'} in New Window${latestPreview.windowCount === 1 ? '' : 's'}`;
  };

  const refreshPreview = () => {
    latestPreview = planRestorePreview(snapshot, {
      selectedGroupKeys: selectedKeys,
      includeInternalUrls: opts.includeInternalUrls,
      combineIntoSingleWindow: opts.combineIntoSingleWindow,
      currentBrowserId: browser.id,
    });

    winStat.firstChild.textContent = String(latestPreview.windowCount);
    grpStat.firstChild.textContent = String(latestPreview.groupCount);
    tabStat.firstChild.textContent = String(latestPreview.tabCount);

    warningSlot.replaceChildren();
    if (latestPreview.tabCount > HIGH_RESTORE_TAB_THRESHOLD) {
      warningSlot.appendChild(
        createCallout(
          'warning',
          'warning',
          `High tab count (${latestPreview.tabCount} tabs): Opening many tabs at once uses extra RAM. Tab Manager will throttle creation gently and recommends keeping tab groups collapsed.`
        )
      );
      guardWrap.hidden = false;
    } else {
      guardWrap.hidden = true;
    }

    if (latestPreview.crossBrowserInternalCount > 0) {
      warningSlot.appendChild(
        createCallout(
          'info',
          'info',
          `${latestPreview.crossBrowserInternalCount} cross-browser internal page(s) (e.g., edge:// on Chrome or chrome:// on Edge) will be skipped automatically for stability.`
        )
      );
    } else if (latestPreview.skippedInternal > 0 && !opts.includeInternalUrls) {
      warningSlot.appendChild(
        createCallout(
          'info',
          'info',
          `${latestPreview.skippedInternal} browser-internal URL(s) are excluded by default. Enable the toggle below if you want to restore them.`
        )
      );
    }

    syncConfirmButton();
  };

  for (const { win, sections } of allSectionMeta) {
    const winWrap = document.createElement('div');
    winWrap.className = 'restore-tree__win';

    const winRow = document.createElement('label');
    winRow.className = 'restore-tree__row';
    winRow.style.fontWeight = '600';
    const winCb = document.createElement('input');
    winCb.type = 'checkbox';
    const childCheckboxes = [];

    const updateWinCb = () => {
      const checkedCount = childCheckboxes.filter((c) => c.checked).length;
      winCb.checked = checkedCount === childCheckboxes.length && childCheckboxes.length > 0;
      winCb.indeterminate = checkedCount > 0 && checkedCount < childCheckboxes.length;
    };

    winCb.addEventListener('change', () => {
      for (const cb of childCheckboxes) {
        cb.checked = winCb.checked;
        if (winCb.checked) selectedKeys.add(cb.dataset.key);
        else selectedKeys.delete(cb.dataset.key);
      }
      refreshPreview();
    });

    const winText = document.createElement('span');
    winText.textContent = `${win.name} (${win.tabs.length} tabs)`;
    winRow.append(winCb, winText);
    winWrap.appendChild(winRow);

    const childrenEl = document.createElement('div');
    childrenEl.className = 'restore-tree__children';

    for (const sec of sections) {
      const secRow = document.createElement('label');
      secRow.className = 'restore-tree__row';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.key = sec.key;
      cb.checked = selectedKeys.has(sec.key);
      cb.addEventListener('change', () => {
        if (cb.checked) selectedKeys.add(sec.key);
        else selectedKeys.delete(sec.key);
        updateWinCb();
        refreshPreview();
      });
      childCheckboxes.push(cb);
      secRow.appendChild(cb);

      if (sec.color) {
        const dot = document.createElement('span');
        dot.className = `group-dot gcolor-${sec.color}`;
        secRow.appendChild(dot);
      }

      const label = document.createElement('span');
      label.textContent = `${sec.label} (${sec.count})`;
      secRow.appendChild(label);
      childrenEl.appendChild(secRow);
    }

    updateWinCb();
    winWrap.appendChild(childrenEl);
    tree.appendChild(winWrap);
  }
  container.appendChild(tree);

  // Restore options
  const collapseOpt = makeCheckboxRow(
    'Open tab groups collapsed (Recommended for memory)',
    'Creates all tab groups in collapsed state so Chrome/Edge stays fast and tidy.',
    opts.forceCollapseGroups,
    (v) => { opts.forceCollapseGroups = v; }
  );
  container.appendChild(collapseOpt.row);

  if (windows.length > 1) {
    const combineOpt = makeCheckboxRow(
      'Combine all selected windows into 1 new window',
      'Keeps every tab group intact while opening only one new browser window.',
      opts.combineIntoSingleWindow,
      (v) => {
        opts.combineIntoSingleWindow = v;
        refreshPreview();
      }
    );
    container.appendChild(combineOpt.row);
  }

  const internalOpt = makeCheckboxRow(
    'Include compatible browser-internal URLs (e.g. chrome:// or edge://)',
    'Off by default for safer cross-browser restores.',
    opts.includeInternalUrls,
    (v) => {
      opts.includeInternalUrls = v;
      refreshPreview();
    }
  );
  container.appendChild(internalOpt.row);

  container.appendChild(guardWrap);

  const decision = await showDialog({
    title: 'Safe Restore to Browser',
    subtitle: 'Creates brand-new window(s) with full Chrome & Edge tab group support',
    icon: 'restore',
    tone: 'primary',
    wide: true,
    body: container,
    cancelLabel: 'Cancel',
    confirmLabel: 'Restore Tabs',
    confirmStyle: 'filled',
    onMount: ({ confirmBtn }) => {
      confirmButtonRef = confirmBtn;
      refreshPreview();
    },
    onConfirm: () => ({
      selectedGroupKeys: new Set(selectedKeys),
      combineIntoSingleWindow: opts.combineIntoSingleWindow,
      forceCollapseGroups: opts.forceCollapseGroups,
      includeInternalUrls: opts.includeInternalUrls,
      currentBrowserId: browser.id,
    }),
  });

  if (!decision.confirmed || !decision.value) return null;

  // Execute Safe Restore with Live Progress Modal + Cancel Support
  return runRestoreWithProgressModal(snapshot, decision.value);
}

/**
 * Live Progress & Completion Modal for Safe Restore
 */
async function runRestoreWithProgressModal(snapshot, restoreOpts) {
  const abortController = new AbortController();

  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.gap = '12px';

  const statusText = document.createElement('div');
  statusText.style.fontWeight = '500';
  statusText.style.color = 'var(--md-sys-color-on-surface)';
  statusText.textContent = 'Preparing new browser window(s)…';

  const progressOuter = document.createElement('div');
  progressOuter.className = 'md-progress';
  const progressBar = document.createElement('div');
  progressBar.className = 'md-progress__bar';
  progressBar.style.width = '4%';
  progressOuter.appendChild(progressBar);

  const note = document.createElement('div');
  note.style.fontSize = '12.5px';
  note.textContent = 'Your existing browser windows and tabs are not being modified.';

  wrap.append(statusText, progressOuter, note);

  // Open non-dismissible progress dialog with Cancel Restore button
  const progressDialog = showDialog({
    title: 'Restoring Tabs & Groups…',
    subtitle: 'Opening new browser window(s) safely',
    icon: 'restore',
    tone: 'primary',
    dismissible: false,
    body: wrap,
    cancelLabel: '',
    confirmLabel: 'Stop Remaining Tabs',
    confirmStyle: 'danger',
    onConfirm: () => {
      abortController.abort();
      statusText.textContent = 'Stopping safely… already opened tabs will stay open.';
      return false;
    },
  });

  let report;
  try {
    report = await restoreSnapshotToBrowser(
      snapshot,
      { ...restoreOpts, signal: abortController.signal },
      (progress) => {
        const pct = Math.max(4, Math.round((progress.processedTabs / Math.max(1, progress.totalTabs)) * 100));
        progressBar.style.width = `${pct}%`;
        statusText.textContent = progress.statusText;
      }
    );
  } catch (err) {
    report = {
      createdWindows: 0,
      createdGroups: 0,
      createdTabs: 0,
      skippedBlocked: 0,
      skippedInternal: 0,
      failedTabs: [{ title: 'Restore failed', url: '', error: err?.message || 'Unknown error' }],
      cancelled: false,
    };
  }

  // Replace progress modal with crisp final report dialog
  const resultNodes = [];
  const grid = document.createElement('div');
  grid.className = 'dialog-summary-grid';
  grid.append(
    makeStatBox(report.createdWindows, 'New Window(s)'),
    makeStatBox(report.createdGroups, 'Tab Group(s)'),
    makeStatBox(report.createdTabs, 'Tabs Opened')
  );
  resultNodes.push(grid);

  if (report.cancelled) {
    resultNodes.push(
      createCallout('warning', 'warning', 'Restore was stopped early by your request. Tabs opened before stopping remain intact.')
    );
  } else {
    resultNodes.push(
      createCallout('success', 'checkCircle', 'Restore completed safely. All your previously open tabs remain untouched.')
    );
  }

  if (report.skippedInternal > 0 || report.skippedBlocked > 0) {
    resultNodes.push(
      createCallout(
        'info',
        'info',
        `Skipped ${report.skippedInternal} browser-internal URL(s) and ${report.skippedBlocked} unsafe URL(s).`
      )
    );
  }

  if (report.failedTabs.length > 0) {
    const errList = document.createElement('div');
    errList.className = 'dialog-list-box';
    for (const f of report.failedTabs.slice(0, 10)) {
      const item = document.createElement('div');
      item.className = 'dialog-list-item';
      item.textContent = `${f.title || f.url}: ${f.error}`;
      errList.appendChild(item);
    }
    resultNodes.push(errList);
  }

  await showDialog({
    title: report.cancelled ? 'Restore Partially Completed' : 'Restore Complete',
    subtitle: 'Summary of newly created browser windows and tab groups',
    icon: report.cancelled ? 'warning' : 'checkCircle',
    tone: report.cancelled ? 'warning' : 'success',
    body: resultNodes,
    cancelLabel: '',
    confirmLabel: 'Done',
    confirmStyle: 'filled',
  });

  // Avoid unhandled promise from superseded progress modal
  progressDialog.catch?.(() => {});
  return report;
}

/**
 * 6. Create or Edit Virtual Tab Group Modal (supports all 9 official Chrome/Edge colors)
 */
export function openGroupEditorDialog({ mode = 'create', windows = [], windowId = null, group = null }) {
  const state = {
    windowId: windowId || windows[0]?.id || '',
    title: group?.title || '',
    color: group?.color || 'blue',
    collapsed: Boolean(group?.collapsed),
  };

  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.gap = '14px';

  if (mode === 'create' && windows.length > 1) {
    const winField = document.createElement('div');
    winField.className = 'md-field';
    const lbl = document.createElement('label');
    lbl.className = 'md-field__label';
    lbl.textContent = 'Target Window (Staging)';
    const sel = document.createElement('select');
    sel.className = 'md-select';
    for (const w of windows) {
      const opt = document.createElement('option');
      opt.value = w.id;
      opt.textContent = `${w.name} (${w.tabs.length} tabs)`;
      if (w.id === state.windowId) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => { state.windowId = sel.value; });
    winField.append(lbl, sel);
    wrap.appendChild(winField);
  }

  const titleField = document.createElement('div');
  titleField.className = 'md-field';
  const titleLbl = document.createElement('label');
  titleLbl.className = 'md-field__label';
  titleLbl.textContent = 'Group Title';
  const titleInput = document.createElement('input');
  titleInput.type = 'text';
  titleInput.className = 'md-input';
  titleInput.placeholder = 'e.g. Work, Documentation, Shopping (optional)';
  titleInput.value = state.title;
  titleInput.addEventListener('input', () => { state.title = titleInput.value; });
  titleField.append(titleLbl, titleInput);
  wrap.appendChild(titleField);

  const colorField = document.createElement('div');
  colorField.className = 'md-field';
  const colorLbl = document.createElement('span');
  colorLbl.className = 'md-field__label';
  colorLbl.textContent = 'Chrome / Edge Tab Group Color';
  const swatchGrid = document.createElement('div');
  swatchGrid.className = 'color-swatch-grid';

  const swatchButtons = [];
  for (const colorKey of TAB_GROUP_COLOR_LIST) {
    const meta = TAB_GROUP_COLORS[colorKey];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `color-swatch gcolor-${colorKey}${state.color === colorKey ? ' color-swatch--selected' : ''}`;
    btn.title = meta.label;
    btn.setAttribute('aria-label', meta.label);
    if (state.color === colorKey) {
      btn.appendChild(createIcon('check', 'md-icon--sm'));
    }
    btn.addEventListener('click', () => {
      state.color = colorKey;
      for (const b of swatchButtons) {
        b.classList.remove('color-swatch--selected');
        b.replaceChildren();
      }
      btn.classList.add('color-swatch--selected');
      btn.appendChild(createIcon('check', 'md-icon--sm'));
    });
    swatchButtons.push(btn);
    swatchGrid.appendChild(btn);
  }
  colorField.append(colorLbl, swatchGrid);
  wrap.appendChild(colorField);

  const collapsedToggle = makeCheckboxRow(
    'Save group as collapsed',
    'When restored to Chrome or Edge, this tab group will open collapsed.',
    state.collapsed,
    (v) => { state.collapsed = v; }
  );
  wrap.appendChild(collapsedToggle.row);

  return showDialog({
    title: mode === 'create' ? 'New Virtual Tab Group' : 'Edit Tab Group (Staging)',
    subtitle: 'Changes apply only inside your isolated staging copy',
    icon: 'folderGroup',
    tone: 'primary',
    body: wrap,
    cancelLabel: 'Cancel',
    confirmLabel: mode === 'create' ? 'Create Group' : 'Save Changes',
    confirmStyle: 'filled',
    onConfirm: () => ({ ...state }),
  });
}

/**
 * 7. Move Tab(s) to Another Virtual Group or Window Modal
 */
export function openMoveTabsDialog({ tabCount, windows, currentWindowId, currentGroupId }) {
  const state = {
    windowId: currentWindowId || windows[0]?.id || '',
    groupId: currentGroupId || '',
  };

  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.gap = '12px';

  const winField = document.createElement('div');
  winField.className = 'md-field';
  const winLbl = document.createElement('label');
  winLbl.className = 'md-field__label';
  winLbl.textContent = 'Destination Window';
  const winSel = document.createElement('select');
  winSel.className = 'md-select';

  const grpField = document.createElement('div');
  grpField.className = 'md-field';
  const grpLbl = document.createElement('label');
  grpLbl.className = 'md-field__label';
  grpLbl.textContent = 'Destination Tab Group';
  const grpSel = document.createElement('select');
  grpSel.className = 'md-select';

  const populateGroups = () => {
    grpSel.replaceChildren();
    const ungroupedOpt = document.createElement('option');
    ungroupedOpt.value = '';
    ungroupedOpt.textContent = 'Ungrouped (No Tab Group)';
    grpSel.appendChild(ungroupedOpt);

    const win = windows.find((w) => w.id === state.windowId);
    for (const g of win?.groups || []) {
      const opt = document.createElement('option');
      opt.value = g.id;
      const tabCnt = win.tabs.filter((t) => t.groupId === g.id).length;
      opt.textContent = `${g.title || 'Untitled group'} (${TAB_GROUP_COLORS[g.color]?.label || 'Grey'} · ${tabCnt} tabs)`;
      if (g.id === state.groupId) opt.selected = true;
      grpSel.appendChild(opt);
    }
    state.groupId = grpSel.value;
  };

  for (const w of windows) {
    const opt = document.createElement('option');
    opt.value = w.id;
    opt.textContent = `${w.name} (${w.tabs.length} tabs)`;
    if (w.id === state.windowId) opt.selected = true;
    winSel.appendChild(opt);
  }

  winSel.addEventListener('change', () => {
    state.windowId = winSel.value;
    state.groupId = '';
    populateGroups();
  });
  grpSel.addEventListener('change', () => {
    state.groupId = grpSel.value;
  });

  populateGroups();
  winField.append(winLbl, winSel);
  grpField.append(grpLbl, grpSel);
  wrap.append(winField, grpField);

  return showDialog({
    title: `Move ${tabCount} Tab${tabCount === 1 ? '' : 's'} (Staging)`,
    subtitle: 'Reorganizes tabs in your virtual workspace without touching open browser tabs',
    icon: 'swap',
    tone: 'primary',
    body: wrap,
    cancelLabel: 'Cancel',
    confirmLabel: 'Move Tab' + (tabCount === 1 ? '' : 's'),
    confirmStyle: 'filled',
    onConfirm: () => ({
      windowId: state.windowId,
      groupId: state.groupId || null,
    }),
  });
}
