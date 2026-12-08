# Tab Manager: Safe Tab Groups Backup, JSON Export & Duplicate Finder

**Tab Manager** is a Material Design 3 dark-theme Manifest V3 browser extension for **Google Chrome** and **Microsoft Edge** that lets you inspect, organize, deduplicate, selectively export to JSON, and safely restore your browser tabs and tab groups — **without ever closing, moving, or altering your open tabs**.

## Key Features

- **Zero-Touch Live Browser Guarantee**: All viewing, editing, group management, and duplicate cleanup happen inside an isolated **Virtual Staging Workspace**. Tab Manager contains no browser tab-closing or window-closing APIs.
- **Full Chrome & Microsoft Edge Tab Group Support**:
  - Captures and restores tab group titles, all 9 official colors (`grey`, `blue`, `red`, `yellow`, `green`, `pink`, `purple`, `cyan`, `orange`), collapsed states, untitled groups, pinned tabs, and sleeping tabs.
  - Handles Edge & Chrome quirks automatically (keeps pinned tabs separate from groups, uses a reliable two-pass collapsed-state restore, and falls back cleanly on older browser color palettes).
- **Live Saved Tab Groups Collector**:
  - Because Chrome and Microsoft Edge do not expose closed Saved Tab Groups directly to extensions, Tab Manager includes a read-only **Collect Saved Groups** mode: turn it on and open any saved group from your browser's Tab Groups menu—Tab Manager captures it automatically into Staging and preserves it even after you close or hide it again.
- **Smart Duplicate Finder ("Keep Best Group")**:
  - Detects duplicate URLs across all windows and tab groups.
  - Automatically preserves the copy inside the **primary tab group with the most distinct/total tabs** (preferring grouped over ungrouped, larger groups over smaller groups, and named groups over untitled groups).
  - Shows a transparent reason for every keep/remove decision, supports per-URL manual override (`Keep This Instead`) or skipping (`Keep All`), and previews any secondary groups that will become empty.
  - Configurable URL matching options: normalize trailing slashes, ignore `#hash` fragments, and ignore tracking parameters (`utm_*`, `fbclid`, `gclid`, `msclkid`, etc.).
- **Selective JSON Export & Two-Stage Validated Import**:
  - Interactive 3-level Window / Tab Group / Individual Tab selection tree with search filter right inside the **Export JSON** dialog.
  - Latest-first display order in the Staging UI (with 1-click toggle to Browser Order), while exported JSON and browser restore always preserve your **exact native browser left-to-right order**.
  - Imports `.json` files via file picker or drag-and-drop with strict schema validation and URL security sanitization. Lets you either load into Staging or **merge** alongside your live tabs.
- **Safe New-Window Restore Wizard**:
  - Always restores into **brand-new browser window(s)**—existing tabs are never touched.
  - Selective window & tab group checkboxes, optional single-window combine mode, memory-saving collapsed group option, high-tab-count confirmation guard (`> 35` tabs), and cancellable live progress modal.
- **Safety & UX Guardrails**:
  - Explicit Material Design 3 confirmation dialogs for all sensitive actions.
  - Full Undo / Redo history (`Ctrl+Z` / `Ctrl+Y`), Reset to Original Snapshot, and automatic local draft recovery.
  - 100% local & offline (zero telemetry, zero external CDNs, minimal permissions: `tabs`, `tabGroups`, `storage`).

## Installation (Chrome & Microsoft Edge)

No build step is required—the extension loads directly from this folder:

### Microsoft Edge
1. Open `edge://extensions`
2. Enable **Developer mode** (left sidebar toggle)
3. Click **Load unpacked**
4. Select this repository folder

### Google Chrome
1. Open `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked**
4. Select this repository folder

## Running Automated Tests

Requires Node.js 18+ (zero external npm dependencies):

```bash
npm test
```

## Project Structure

```text
tab-manager-groups-backup/
├── manifest.json                 # Chrome & Edge Manifest V3
├── assets/icons/                 # Material 3 dark PNG icons (16/32/48/128)
├── src/
│   ├── background/
│   │   └── service-worker.js     # Singleton workspace launcher
│   ├── core/
│   │   ├── constants.js          # Schema version & official group color tokens
│   │   ├── url-utils.js          # URL normalization & security classification
│   │   ├── deduplicator.js       # "Keep Best Group (Most Tabs)" analyzer
│   │   ├── schema.js             # Selective JSON export & strict import sanitizer
│   │   ├── staging-store.js      # Isolated staging state with Undo/Redo & drafts
│   │   └── browser-api.js        # Read-only capture + safe new-window restore
│   ├── ui/
│   │   ├── theme.css             # Material Design 3 dark theme tokens
│   │   ├── components.css        # M3 buttons, chips, cards, dialogs, snackbars
│   │   ├── icons.js              # Offline CSP-safe Material SVG icons
│   │   ├── dialog.js             # Accessible M3 confirmation modal system
│   │   └── snackbar.js           # M3 snackbar with Undo support
│   ├── popup/                    # Compact M3 quick launcher & live telemetry
│   └── workspace/                # Full-page Staging Workspace & safety wizards
└── tests/                        # Unit, security, safety & Edge/Chrome API tests
```
