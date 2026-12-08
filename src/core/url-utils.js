/**
 * URL normalization, safety validation, and display utilities.
 * Strictly guards against unsafe schemes and handles Chrome & Edge URLs cleanly.
 */

import {
  BLOCKED_URL_SCHEMES,
  INTERNAL_BROWSER_SCHEMES,
  TRACKING_QUERY_PARAMS,
} from './constants.js';

let fallbackCounter = 0;

/**
 * Generates a unique local identifier for virtual windows, groups, and tabs.
 */
export function generateId(prefix = 'tv') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  fallbackCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackCounter}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Classifies a URL for security and Chrome/Edge cross-browser compatibility.
 */
export function classifyUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { safe: false, blocked: true, internal: false, browserScheme: null, reason: 'Missing or non-string URL' };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { safe: false, blocked: true, internal: false, browserScheme: null, reason: 'Empty URL' };
  }

  const lower = trimmed.toLowerCase();

  for (const scheme of BLOCKED_URL_SCHEMES) {
    if (lower.startsWith(scheme)) {
      return {
        safe: false,
        blocked: true,
        internal: false,
        browserScheme: null,
        reason: `Blocked unsafe scheme (${scheme})`,
      };
    }
  }

  for (const scheme of INTERNAL_BROWSER_SCHEMES) {
    if (lower.startsWith(scheme)) {
      let browserScheme = 'other';
      if (scheme === 'chrome:' || scheme === 'chrome-extension:' || scheme === 'chrome-search:' || scheme === 'chrome-untrusted:') {
        browserScheme = 'chrome';
      } else if (scheme === 'edge:' || scheme === 'extension:') {
        browserScheme = 'edge';
      }
      return {
        safe: true,
        blocked: false,
        internal: true,
        browserScheme,
        reason: `Browser-internal page (${scheme})`,
      };
    }
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'file:' || protocol === 'ftp:') {
      return {
        safe: true,
        blocked: false,
        internal: protocol === 'file:',
        browserScheme: protocol === 'file:' ? 'file' : null,
      };
    }
    return {
      safe: false,
      blocked: true,
      internal: false,
      browserScheme: null,
      reason: `Unsupported URL protocol (${protocol})`,
    };
  } catch {
    return {
      safe: false,
      blocked: true,
      internal: false,
      browserScheme: null,
      reason: 'Malformed URL',
    };
  }
}

/**
 * Normalizes a URL for accurate duplicate detection.
 */
export function normalizeUrl(rawUrl, options = {}) {
  const {
    normalizeTrailingSlash = true,
    ignoreHash = false,
    ignoreTrackingParams = false,
  } = options;

  if (typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();

    // Handle default ports
    let port = parsed.port;
    if ((protocol === 'http:' && port === '80') || (protocol === 'https:' && port === '443')) {
      port = '';
    }

    // Normalize path
    let pathname = parsed.pathname || '';
    if (normalizeTrailingSlash) {
      if (pathname.length > 1 && pathname.endsWith('/')) {
        pathname = pathname.replace(/\/+$/, '');
      } else if (pathname === '/' && (protocol === 'http:' || protocol === 'https:' || protocol === 'chrome:' || protocol === 'edge:')) {
        pathname = '';
      }
    }

    // Handle query string
    let search = parsed.search || '';
    if (ignoreTrackingParams && search.length > 1) {
      const params = new URLSearchParams(search);
      const kept = new URLSearchParams();
      for (const [key, value] of params.entries()) {
        const lowerKey = key.toLowerCase();
        if (!TRACKING_QUERY_PARAMS.has(lowerKey) && !lowerKey.startsWith('utm_')) {
          kept.append(key, value);
        }
      }
      const nextSearch = kept.toString();
      search = nextSearch ? `?${nextSearch}` : '';
    }

    // Handle hash fragment
    const hash = ignoreHash ? '' : (parsed.hash || '');

    // Preserve opaque protocols like about:blank cleanly
    if (protocol === 'about:' || protocol === 'view-source:') {
      return `${protocol}${pathname}${search}${hash}`.toLowerCase();
    }

    const auth = parsed.username
      ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
      : '';
    const hostPart = hostname ? `//${auth}${hostname}${port ? `:${port}` : ''}` : '';
    return `${protocol}${hostPart}${pathname}${search}${hash}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

/**
 * Validates that a favicon URL is safe to render inside an <img> element.
 * Rejects javascript:, chrome://, edge://, and data:image/svg+xml.
 */
export function isSafeFaviconUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^data:image\/(png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon);base64,/i.test(trimmed)) {
    return trimmed.length < 150000;
  }
  return false;
}

/**
 * Extracts a concise, user-friendly domain or scheme label for display.
 */
export function getDisplayDomain(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return 'Unknown';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname.replace(/^www\./i, '') || rawUrl;
    }
    if (parsed.protocol === 'edge:' || parsed.protocol === 'chrome:') {
      return `${parsed.protocol}//${parsed.hostname}`;
    }
    if (parsed.protocol === 'file:') {
      return 'Local File';
    }
    return parsed.protocol.replace(/:$/, '') || rawUrl;
  } catch {
    return rawUrl.slice(0, 40);
  }
}

/**
 * Computes a clean fallback monogram letter for tabs without favicons.
 */
export function getDomainMonogram(rawUrl, fallbackTitle = '') {
  const domain = getDisplayDomain(rawUrl);
  const candidate = (domain && domain !== 'Unknown' ? domain : fallbackTitle || '?').trim();
  const match = candidate.match(/[a-zA-Z0-9]/);
  return match ? match[0].toUpperCase() : '?';
}
