import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyUrl,
  getDisplayDomain,
  getDomainMonogram,
  isSafeFaviconUrl,
  normalizeUrl,
} from '../src/core/url-utils.js';

test('normalizeUrl standardizes trailing slashes, hostname case, and default ports', () => {
  assert.equal(
    normalizeUrl('HTTPS://Example.COM:443/docs/'),
    normalizeUrl('https://example.com/docs')
  );
  assert.equal(
    normalizeUrl('https://example.com/'),
    normalizeUrl('https://example.com')
  );
  assert.equal(
    normalizeUrl('http://example.com:80/page/'),
    normalizeUrl('http://example.com/page')
  );
  assert.notEqual(
    normalizeUrl('https://example.com/page#a', { ignoreHash: false }),
    normalizeUrl('https://example.com/page#b', { ignoreHash: false })
  );
  assert.equal(
    normalizeUrl('https://example.com/page#a', { ignoreHash: true }),
    normalizeUrl('https://example.com/page#b', { ignoreHash: true })
  );
});

test('normalizeUrl strips tracking parameters only when opted in while preserving functional params', () => {
  const urlA = 'https://news.site/article?id=42&utm_source=twitter&fbclid=abc123';
  const urlB = 'https://news.site/article?id=42';

  assert.notEqual(normalizeUrl(urlA, { ignoreTrackingParams: false }), normalizeUrl(urlB, { ignoreTrackingParams: false }));
  assert.equal(normalizeUrl(urlA, { ignoreTrackingParams: true }), normalizeUrl(urlB, { ignoreTrackingParams: true }));
});

test('classifyUrl blocks unsafe URL schemes and identifies Edge/Chrome internal schemes', () => {
  assert.equal(classifyUrl('javascript:alert(1)').blocked, true);
  assert.equal(classifyUrl('vbscript:msgbox(1)').blocked, true);
  assert.equal(classifyUrl('data:text/html,<script>alert(1)</script>').blocked, true);
  assert.equal(classifyUrl('').blocked, true);

  const edgeSettings = classifyUrl('edge://settings/profiles');
  assert.equal(edgeSettings.safe, true);
  assert.equal(edgeSettings.internal, true);
  assert.equal(edgeSettings.browserScheme, 'edge');

  const chromeExt = classifyUrl('chrome://extensions');
  assert.equal(chromeExt.safe, true);
  assert.equal(chromeExt.internal, true);
  assert.equal(chromeExt.browserScheme, 'chrome');

  const normalHttps = classifyUrl('https://github.com/openai');
  assert.equal(normalHttps.safe, true);
  assert.equal(normalHttps.internal, false);
  assert.equal(normalHttps.blocked, false);
});

test('isSafeFaviconUrl rejects SVG data URIs and unsafe schemes while accepting safe icons', () => {
  assert.equal(isSafeFaviconUrl('https://github.com/favicon.ico'), true);
  assert.equal(isSafeFaviconUrl('data:image/png;base64,iVBORw0KGgo='), true);
  assert.equal(isSafeFaviconUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isSafeFaviconUrl('javascript:alert(1)'), false);
  assert.equal(isSafeFaviconUrl('chrome://favicon/https://example.com'), false);
});

test('display helpers extract clean domains and monograms', () => {
  assert.equal(getDisplayDomain('https://www.github.com/repo'), 'github.com');
  assert.equal(getDisplayDomain('edge://settings'), 'edge://settings');
  assert.equal(getDomainMonogram('https://www.mozilla.org'), 'M');
});
