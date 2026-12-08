// 편리한 코비 — site lists for the tab rules (shared by the service worker, panel and settings page)
import { siteOf } from './sortkey.js';

export const TAB_DEFAULTS = { multiTabSites: [], dupAsk: false, autoSort: false };

/** "www.example.com", "https://example.com/x" or "example.com" -> "example.com" */
export function normSite(input) {
  let s = String(input || '').trim().toLowerCase();
  if (!s) return '';
  if (!/^[a-z][\w+.-]*:\/\//.test(s)) s = 'https://' + s;
  return siteOf(s);
}
/** a list entry covers the site itself and its sub-sites (example.com covers mail.example.com) */
export const inList = (list, site) => !!site && (list || []).some((e) => site === e || site.endsWith('.' + e));

/** Add a site to, or remove it from, the "sites allowed many tabs" list. */
export async function setSiteRule(site, _kind, on) {
  const { multiTabSites } = await chrome.storage.sync.get({ multiTabSites: [] });
  const next = multiTabSites.filter((e) => e !== site);
  if (on) next.push(site);
  next.sort();
  await chrome.storage.sync.set({ multiTabSites: next });
}
