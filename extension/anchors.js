// 편리한 코비 — "keep first" tabs (맨 앞 고정).
// Tabs on this list stay at the front of their window when sorting and are skipped by the
// "close all of this domain/site" and "keep only this tab" actions. The list holds tab ids,
// so it follows a tab dragged to another window and a new window starts with none.
// At browser start the tabs Chrome opened (the user's startup pages) are put on the list.
// Optionally the page title gets a 📌 prefix — only on sites the user allowed.

export const MARK = '📌 ';
const START_WAIT_MS = 700;
const START_MAX_MS = 8000;

let cache = null;          // Set of tab ids
let markOn = true;         // mirrors sync.anchorMark, so menu clicks can ask for permission without awaiting
chrome.storage.sync.get({ anchorMark: true }).then((s) => { markOn = s.anchorMark; });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && ch.anchorMark) {
    markOn = ch.anchorMark.newValue !== false;
    refreshMarks();
  }
});
export const markEnabled = () => markOn;

export async function getAnchors() {
  if (!cache) {
    const { anchors } = await chrome.storage.local.get({ anchors: [] });
    cache = new Set(anchors);
  }
  return cache;
}
async function save() {
  await chrome.storage.local.set({ anchors: [...cache] });
}

export const originOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.protocol}//${u.host}/*` : '';
  } catch { return ''; }
};

/* ---------- title mark ---------- */

// Runs inside the page (isolated world). Must be self-contained.
function pageMark(on, P) {
  if (window.__kobiMarkObs) { window.__kobiMarkObs.disconnect(); window.__kobiMarkObs = null; }
  if (!on) {
    if (document.title.startsWith(P)) document.title = document.title.slice(P.length);
    return;
  }
  const fix = () => { if (!document.title.startsWith(P)) document.title = P + document.title; };
  fix();
  const obs = new MutationObserver(fix);   // pages that rewrite their title (unread counts, SPAs)
  obs.observe(document.head || document.documentElement, { subtree: true, childList: true, characterData: true });
  window.__kobiMarkObs = obs;
}

async function mark(tabId, on) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, func: pageMark, args: [on, MARK] });
    return true;
  } catch {
    return false;   // site not allowed, chrome:// page, new tab page, Web Store…
  }
}

export async function refreshMarks() {
  const ids = await getAnchors();
  for (const id of ids) mark(id, markOn);
}

/* ---------- list changes ---------- */

export async function setAnchored(tabIds, on) {
  const ids = await getAnchors();
  for (const id of tabIds) {
    if (on) ids.add(id); else ids.delete(id);
    if (markOn || !on) mark(id, on);
  }
  await save();
  if (on) await moveToFront(tabIds);
}

// Make the first n (unpinned) tabs of a window the window's whole "keep first" list.
export async function setWindowFront(windowId, n) {
  const ids = await getAnchors();
  const tabs = (await chrome.tabs.query({ windowId })).filter((tb) => !tb.pinned).sort((a, b) => a.index - b.index);
  const front = new Set(tabs.slice(0, Math.max(0, n)).map((tb) => tb.id));
  for (const tb of tabs) {
    const was = ids.has(tb.id);
    const now = front.has(tb.id);
    if (was === now) continue;
    if (now) ids.add(tb.id); else ids.delete(tb.id);
    if (markOn || !now) mark(tb.id, now);
  }
  await save();
  return front.size;
}

// Anchored tabs go right after Chrome's pinned tabs, in their current order.
async function moveToFront(tabIds) {
  const byWindow = new Map();
  for (const id of tabIds) {
    try {
      const tb = await chrome.tabs.get(id);
      if (!byWindow.has(tb.windowId)) byWindow.set(tb.windowId, true);
    } catch { /* gone */ }
  }
  for (const windowId of byWindow.keys()) await frontInWindow(windowId);
}

export async function frontInWindow(windowId) {
  const ids = await getAnchors();
  const tabs = (await chrome.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
  const pinned = tabs.filter((tb) => tb.pinned).length;
  const first = tabs.filter((tb) => !tb.pinned && ids.has(tb.id));
  if (first.length && first.some((tb, i) => tb.index !== pinned + i)) {
    await chrome.tabs.move(first.map((tb) => tb.id), { index: pinned });
  }
  return first.length;
}

/* ---------- browser start ---------- */

// Wait until Chrome has finished opening the startup pages (tab count stops changing).
async function startupTabs(windowId) {
  const started = Date.now();
  let last = -1;
  let tabs = [];
  const q = windowId ? { windowId } : { windowType: 'normal' };
  while (Date.now() - started < START_MAX_MS) {
    await new Promise((r) => setTimeout(r, START_WAIT_MS));
    tabs = await chrome.tabs.query(q);
    if (tabs.length && tabs.length === last) break;
    last = tabs.length;
  }
  return tabs.filter((tb) => !tb.pinned);
}

let starting = null;   // one start at a time (onStartup and the first window can both fire)
let quietUntil = 0;
// true while Chrome is opening its startup pages (other features should not react to those tabs)
export const startingNow = () => !!starting || Date.now() < quietUntil;
function onBrowserStart(windowId) {
  if (starting) return starting;
  starting = (async () => {
    const { startupAnchor } = await chrome.storage.sync.get({ startupAnchor: true });
    cache = new Set();
    if (startupAnchor) {
      for (const tb of await startupTabs(windowId)) cache.add(tb.id);
    }
    await save();
    refreshMarks();
  })().finally(() => { starting = null; quietUntil = Date.now() + 3000; });
  return starting;
}

// Chrome often keeps running after its last window is closed (background apps, startup boost),
// so onStartup does not fire when the user "restarts" it. The first normal window that opens
// while no other normal window exists is treated as a browser start, too.
async function onWindowCreated(win) {
  if (win.type !== 'normal' || win.incognito) return;
  const normal = await chrome.windows.getAll({ windowTypes: ['normal'] });
  if (normal.filter((w) => !w.incognito).length === 1) onBrowserStart(win.id);
}

// After an update or reload of the extension, keep the list but drop tabs that no longer exist.
async function onExtensionReload() {
  const ids = await getAnchors();
  const alive = new Set((await chrome.tabs.query({})).map((tb) => tb.id));
  for (const id of [...ids]) if (!alive.has(id)) ids.delete(id);
  await save();
  refreshMarks();
}

export function installAnchors() {
  chrome.runtime.onStartup.addListener(() => onBrowserStart());
  chrome.windows.onCreated.addListener(onWindowCreated);
  chrome.runtime.onInstalled.addListener(onExtensionReload);
  chrome.tabs.onRemoved.addListener(async (tabId) => {
    const ids = await getAnchors();
    if (ids.delete(tabId)) await save();
  });
  chrome.tabs.onReplaced.addListener(async (added, removed) => {
    const ids = await getAnchors();
    if (ids.delete(removed)) { ids.add(added); await save(); }
  });
  // re-apply the 📌 after the page loads or navigates
  chrome.tabs.onUpdated.addListener(async (tabId, info) => {
    if (info.status !== 'complete' || !markOn) return;
    if ((await getAnchors()).has(tabId)) mark(tabId, true);
  });
}

// Panel state for one window.
export async function anchorState(windowId, activeTabId) {
  const ids = await getAnchors();
  const tabs = (await chrome.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
  const mine = tabs.filter((tb) => !tb.pinned && ids.has(tb.id));
  // anchored tabs (any window) whose site still needs permission for the 📌
  const need = [];
  if (markOn) {
    const all = await chrome.tabs.query({});
    for (const tb of all) {
      if (!ids.has(tb.id)) continue;
      const origin = originOf(tb.url || tb.pendingUrl || '');
      if (origin && !need.includes(origin) && !(await chrome.permissions.contains({ origins: [origin] }))) need.push(origin);
    }
  }
  return {
    count: mine.length,
    titles: mine.map((tb) => (tb.title || tb.url || '').replace(MARK, '')),
    current: ids.has(activeTabId),
    need
  };
}
