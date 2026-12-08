// 편리한 코비 — sort key logic (shared by background and tests)

// Second-level labels that, under a 2-letter country TLD, form one public suffix
// (e.g. co.kr, go.kr, co.uk, com.au). These are treated the same as ".com".
const GENERIC_SLD = new Set([
  'co', 'com', 'net', 'org', 'or', 'ne', 'ac', 'go', 'gov', 'edu', 're', 'pe',
  'mil', 'ltd', 'plc', 'sch', 'gen', 'biz', 'info', 'nhs', 'gr', 'ed', 'lg', 'nm'
]);

/**
 * Turns a URL into a sort key.
 *   news.example.co.kr -> { web: true, labels: ['example', 'news'], suffix: 'co.kr' }
 *   www.google.com  -> { web: true, labels: ['google'],      suffix: 'com' }
 * Non-web URLs (chrome://, file://, …) get web:false and sort after web tabs.
 */
export function sortKey(url) {
  let u;
  try { u = new URL(url); } catch { return { web: false, labels: [String(url || '')], suffix: '' }; }

  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { web: false, labels: [u.protocol, u.hostname, u.pathname], suffix: '' };
  }

  let host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('www.')) host = host.slice(4);

  // IP addresses / localhost / single-label hosts
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[') || !host.includes('.')) {
    return { web: true, labels: [host], suffix: '' };
  }

  const parts = host.split('.');
  let suffixLen = 1;
  const tld = parts[parts.length - 1];
  if (parts.length >= 3 && tld.length === 2 && GENERIC_SLD.has(parts[parts.length - 2])) {
    suffixLen = 2;
  }
  const suffix = parts.slice(-suffixLen).join('.');
  const labels = parts.slice(0, -suffixLen).reverse(); // site name first, then sub-domains outward
  return { web: true, labels, suffix };
}

/** Registrable domain, e.g. news.example.co.kr -> example.co.kr. '' for non-web URLs. */
export function domainOf(url) {
  const k = sortKey(url);
  if (!k.web) return '';
  return k.suffix ? `${k.labels[0]}.${k.suffix}` : k.labels[0];
}

/** Full site host without leading www., e.g. news.example.co.kr. '' for non-web URLs. */
export function siteOf(url) {
  const k = sortKey(url);
  if (!k.web) return '';
  return [...k.labels].reverse().concat(k.suffix ? [k.suffix] : []).join('.');
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareKeys(a, b) {
  if (a.web !== b.web) return a.web ? -1 : 1;
  const n = Math.min(a.labels.length, b.labels.length);
  for (let i = 0; i < n; i++) {
    const c = cmpStr(a.labels[i], b.labels[i]);
    if (c) return c;
  }
  if (a.labels.length !== b.labels.length) return a.labels.length - b.labels.length;
  return cmpStr(a.suffix, b.suffix);
}

/** Stable sort of tabs ({url, index}) — same site keeps its original relative order. */
export function sortTabs(tabs) {
  return tabs
    .map((t) => ({ t, k: sortKey(t.url || t.pendingUrl || '') }))
    .sort((x, y) => compareKeys(x.k, y.k) || x.t.index - y.t.index)
    .map((x) => x.t);
}
