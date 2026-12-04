'use strict';

const BROWSERS = new Set([
  'chrome',
  'msedge',
  'brave',
  'firefox',
  'opera',
  'vivaldi',
  'iexplore',
  'google chrome',
  'microsoft edge',
  'brave browser',
  'safari',
  'arc',
  'chromium',
  'chromium-browser',
  'google-chrome',
  'firefox-esr',
]);

function normApp(app) {
  return String(app || '')
    .toLowerCase()
    .replace(/\.(exe|app)$/, '')
    .trim();
}

function isBrowser(app) {
  return BROWSERS.has(normApp(app));
}

/** "https://www.youtube.com/watch?v=1" or "youtube.com/watch" -> "youtube.com" */
function domainOf(url) {
  if (!url) return null;
  let s = String(url).trim();
  if (!s || /\s/.test(s)) return null; // address bar contains a search, not a URL
  if (/^(about|chrome|edge|brave|file|view-source|chrome-extension|moz-extension):/i.test(s)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  try {
    const host = new URL(s).hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.') && host !== 'localhost') return null;
    return host;
  } catch {
    return null;
  }
}

/** Strip the query string and fragment: keeps the page, drops tokens/search terms. */
function cleanUrl(url) {
  if (!url) return null;
  let s = String(url).trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 500);
  } catch {
    return null;
  }
}

/** Browser window titles end with " - Google Chrome" etc.; drop that suffix. */
function cleanTitle(title, app) {
  if (!title) return '';
  let t = String(title);
  if (isBrowser(app)) {
    t = t.replace(/\s[-–—]\s(Google Chrome|Microsoft​? Edge|Brave|Mozilla Firefox|Firefox|Opera|Vivaldi|Chromium|Safari)$/i, '');
    t = t.replace(/\sand \d+ more pages?$/i, '');
  }
  return t.slice(0, 300);
}

module.exports = { isBrowser, domainOf, cleanUrl, cleanTitle, normApp };
