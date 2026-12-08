// 편리한 코비 — tab rules
//  When a 3rd tab of the same site opens (address bar, bookmark, link from another site), ask once
//  whether the site may have many tabs. Yes → remember it and never ask again.
//  No → open that address in the newest existing tab instead.
// Tabs a site opens itself (links inside the same site) are left alone.
import { siteOf } from './sortkey.js';
import { startingNow } from './anchors.js';
import { TAB_DEFAULTS, inList, setSiteRule } from './siterules.js';
export { setSiteRule };

const DUP_LIMIT = 3;            // ask when the tab about to open would be the 3rd of its site
const t = (key, subs) => chrome.i18n.getMessage(key, subs);

/* ---------- where each tab was (to tell a new site from moving around inside one) ---------- */

let urls = null;   // tabId -> last url
async function loadUrls() {
  if (urls) return urls;
  const { tabUrls } = await chrome.storage.session.get('tabUrls');
  if (tabUrls) urls = new Map(Object.entries(tabUrls).map(([k, v]) => [Number(k), v]));
  else {
    urls = new Map();
    for (const tb of await chrome.tabs.query({})) urls.set(tb.id, tb.url || tb.pendingUrl || '');
  }
  return urls;
}
let saveTimer = 0;
function saveUrls() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => chrome.storage.session.set({ tabUrls: Object.fromEntries(urls) }), 300);
}

/* ---------- moving to the existing tab ---------- */

const isWeb = (u) => /^https?:/i.test(u || '');

// The tab the user just opened goes away: a new tab is closed, a tab that showed something else goes back.
async function undoOpen(tabId, prevUrl) {
  if (isWeb(prevUrl)) {
    try { await chrome.tabs.goBack(tabId); return; } catch { /* no history: close it */ }
  }
  await chrome.tabs.remove(tabId).catch(() => {});
}

async function goTo(tab) {
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
}

// Open the address the user was going to in the existing tab, then show the notice once it has loaded
// (a notice drawn before that would be wiped by the new page).
async function openInExisting(target, url, text) {
  await goTo(target);
  const same = (target.url || '').replace(/#.*$/, '') === String(url).replace(/#.*$/, '');
  if (!url || same) { toast(target, text); return; }
  const loaded = new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(on); clearTimeout(timer); resolve(); };
    const on = (id, info) => { if (id === target.id && info.status === 'complete') done(); };
    const timer = setTimeout(done, 6000);
    chrome.tabs.onUpdated.addListener(on);
  });
  try { await chrome.tabs.update(target.id, { url }); } catch { toast(target, text); return; }
  await loaded;
  toast(target, text);
}

// newest = the one the user looked at last
const newest = (tabs) => [...tabs].sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0) || b.id - a.id)[0];

/* ---------- notices (in the page when we may draw there, else the toolbar popup) ---------- */

let pageToast = null;   // set by background.js: (tabId, text) => Promise<boolean>
export function setToastDrawer(fn) { pageToast = fn; }

async function openNotice(windowId, tabId, params) {
  const page = 'notice.html?' + new URLSearchParams(params);
  try {
    await chrome.action.setPopup({ tabId, popup: page });
    await chrome.action.openPopup({ windowId });
    return true;
  } catch {
    return false;
  } finally {
    setTimeout(() => chrome.action.setPopup({ tabId, popup: 'popup.html' }).catch(() => {}), 600);
  }
}

async function toast(tab, text) {
  if (pageToast && (await pageToast(tab.id, text))) return;
  if (await openNotice(tab.windowId, tab.id, { mode: 'toast', text })) return;
  chrome.action.setBadgeBackgroundColor({ color: '#6D4AFF', tabId: tab.id });
  chrome.action.setBadgeText({ text: '↩', tabId: tab.id });
  setTimeout(() => chrome.action.setBadgeText({ text: '', tabId: tab.id }).catch(() => {}), 2500);
}

/* ---------- asking about a 3rd tab ---------- */

const asking = new Set();   // sites with a question on screen (don't ask twice at once)

async function ask(tab, site, prevUrl, count) {
  if (asking.has(site)) return;
  asking.add(site);
  setTimeout(() => asking.delete(site), 60000);
  const params = { mode: 'ask', site, tab: String(tab.id), prev: prevUrl, n: String(count) };
  const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (active && (await openNotice(tab.windowId, active.id, params))) return;
  // the toolbar popup could not open (window not in front…): a small window instead
  try {
    const win = await chrome.windows.get(tab.windowId);
    const w = 380, h = 230;
    await chrome.windows.create({
      url: 'notice.html?' + new URLSearchParams({ ...params, win: '1' }), type: 'popup', width: w, height: h,
      left: Math.round((win.left || 0) + ((win.width || w) - w) / 2), top: Math.round((win.top || 0) + 120)
    });
  } catch { asking.delete(site); }
}

/** answer from notice.html: {site, tabId, prevUrl, yes} */
export async function answerAsk({ site, tabId, prevUrl, yes }) {
  asking.delete(site);
  if (yes) { await setSiteRule(site, 'multi', true); return; }
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch { return; }   // already closed
  const url = tab.url || tab.pendingUrl || '';
  const others = (await chrome.tabs.query({ windowType: 'normal' }))
    .filter((tb) => tb.id !== tab.id && !tb.incognito && siteOf(tb.url || tb.pendingUrl || '') === site);
  const target = newest(others);
  if (!target) return;
  await undoOpen(tab.id, prevUrl);
  await openInExisting(target, url, t('dupMovedToast'));
}
export const askDismissed = (site) => asking.delete(site);

/* ---------- watching navigations ---------- */

async function onUrl(tabId, newUrl, tab) {
  const map = await loadUrls();
  const prevUrl = map.get(tabId) || '';
  map.set(tabId, newUrl);
  saveUrls();

  const site = siteOf(newUrl);
  if (!site || site === siteOf(prevUrl) || startingNow()) return;
  if (tab.incognito || tab.pinned) return;
  try { if ((await chrome.windows.get(tab.windowId)).type !== 'normal') return; } catch { return; }

  // opened by a page of the same site (a link inside the site): the site's own doing
  if (!isWeb(prevUrl) && tab.openerTabId != null) {
    try { if (siteOf((await chrome.tabs.get(tab.openerTabId)).url || '') === site) return; } catch { /* opener gone */ }
  }

  const s = await chrome.storage.sync.get(TAB_DEFAULTS);
  const others = (await chrome.tabs.query({ windowType: 'normal' }))
    .filter((tb) => tb.id !== tabId && !tb.incognito && siteOf(tb.url || tb.pendingUrl || '') === site);
  if (!others.length) return;

  if (s.dupAsk && !inList(s.multiTabSites, site) && others.length + 1 >= DUP_LIMIT) {
    ask(tab, site, prevUrl, others.length);
  }
}

export function installTabRules() {
  loadUrls();
  chrome.tabs.onUpdated.addListener((tabId, info, tab) => { if (info.url) onUrl(tabId, info.url, tab); });
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    (await loadUrls()).delete(tabId);
    saveUrls();
  });
  chrome.tabs.onReplaced.addListener(async (added, removed) => {
    const map = await loadUrls();
    if (map.has(removed)) { map.set(added, map.get(removed)); map.delete(removed); saveUrls(); }
  });
}
