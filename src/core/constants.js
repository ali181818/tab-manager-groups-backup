/**
 * Tab Manager Core Constants & Official Chrome / Microsoft Edge Tab Group Metadata
 */

export const APP_NAME = 'Tab Manager';
export const APP_VERSION = '1.0.0';
export const SCHEMA_VERSION = '1.0.0';
export const SUPPORTED_SCHEMA_MAJOR = 1;

export const STORAGE_KEYS = Object.freeze({
  STAGING_DRAFT: 'tabmanager_staging_draft_v1',
  PREFERENCES: 'tabmanager_preferences_v1',
});

export const HIGH_RESTORE_TAB_THRESHOLD = 35;
export const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety limit
export const MAX_UNDO_HISTORY = 40;

/**
 * Official Chromium / Chrome / Microsoft Edge `chrome.tabGroups.Color` values
 * tuned for Material Design 3 Dark Theme contrast and readability.
 */
export const TAB_GROUP_COLORS = Object.freeze({
  grey: {
    id: 'grey',
    label: 'Grey',
    accent: '#BDC1C6',
    container: '#2C2F33',
    onContainer: '#E8EAED',
    border: 'rgba(189, 193, 198, 0.35)',
    fallback: 'grey',
  },
  blue: {
    id: 'blue',
    label: 'Blue',
    accent: '#8AB4F8',
    container: '#1B2C47',
    onContainer: '#D2E3FC',
    border: 'rgba(138, 180, 248, 0.38)',
    fallback: 'grey',
  },
  red: {
    id: 'red',
    label: 'Red',
    accent: '#F28B82',
    container: '#442022',
    onContainer: '#FAD2CF',
    border: 'rgba(242, 139, 130, 0.38)',
    fallback: 'grey',
  },
  yellow: {
    id: 'yellow',
    label: 'Yellow',
    accent: '#FDD663',
    container: '#423514',
    onContainer: '#FEEFC3',
    border: 'rgba(253, 214, 99, 0.38)',
    fallback: 'grey',
  },
  green: {
    id: 'green',
    label: 'Green',
    accent: '#81C995',
    container: '#193725',
    onContainer: '#CEEAD6',
    border: 'rgba(129, 201, 149, 0.38)',
    fallback: 'grey',
  },
  pink: {
    id: 'pink',
    label: 'Pink',
    accent: '#FF8BCB',
    container: '#441E36',
    onContainer: '#FDCFE8',
    border: 'rgba(255, 139, 203, 0.38)',
    fallback: 'purple',
  },
  purple: {
    id: 'purple',
    label: 'Purple',
    accent: '#C58AF9',
    container: '#35204B',
    onContainer: '#E9D2FD',
    border: 'rgba(197, 138, 249, 0.38)',
    fallback: 'blue',
  },
  cyan: {
    id: 'cyan',
    label: 'Cyan',
    accent: '#78D9EC',
    container: '#16363E',
    onContainer: '#CBF0F8',
    border: 'rgba(120, 217, 236, 0.38)',
    fallback: 'blue',
  },
  orange: {
    id: 'orange',
    label: 'Orange',
    accent: '#FCAD70',
    container: '#442B16',
    onContainer: '#FEDFC8',
    border: 'rgba(252, 173, 112, 0.38)',
    fallback: 'yellow',
  },
});

export const TAB_GROUP_COLOR_LIST = Object.freeze(Object.keys(TAB_GROUP_COLORS));

export const BLOCKED_URL_SCHEMES = Object.freeze([
  'javascript:',
  'vbscript:',
  'data:',
]);

export const INTERNAL_BROWSER_SCHEMES = Object.freeze([
  'chrome:',
  'edge:',
  'chrome-extension:',
  'extension:',
  'about:',
  'devtools:',
  'view-source:',
  'chrome-search:',
  'chrome-untrusted:',
]);

export const TRACKING_QUERY_PARAMS = Object.freeze(new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'utm_source_platform',
  'utm_creative_format',
  'utm_marketing_tactic',
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'yclid',
  '_hsenc',
  '_hsmi',
  'igshid',
  'si',
]));

export const DEFAULT_DEDUP_OPTIONS = Object.freeze({
  normalizeTrailingSlash: true,
  ignoreHash: false,
  ignoreTrackingParams: false,
  removeEmptyGroups: true,
  strategy: 'best-group', // 'best-group' | 'pinned-first' | 'first-seen'
});

export const DEFAULT_PREFERENCES = Object.freeze({
  density: 'comfortable', // 'comfortable' | 'compact'
  displayOrder: 'newest-first', // 'newest-first' | 'browser-order'
  dedupOptions: DEFAULT_DEDUP_OPTIONS,
});
