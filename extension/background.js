// 편리한 코비 (Handy Kobi) — service worker
import { sortTabs } from './sortkey.js';
import { installPopupWatcher, cascadePopups, closePopups, popupCount } from './popups.js';
import { installMenus, keepOnly } from './menus.js';
import { syncTitleScript, fromFile } from './settings.js';
import { installAnchors, getAnchors, setAnchored, setWindowFront, anchorState, refreshMarks } from './anchors.js';
import { installTabRules, setToastDrawer, answerAsk, askDismissed, setSiteRule } from './tabrules.js';

installPopupWatcher();
installMenus();
installAnchors();
installTabRules();
setToastDrawer((tabId, text) => showToast(tabId, { title: text, keys: [], sub: '', duration: 1800 }));

// keep the window-title script registered on the sites the user allowed
const resync = () => syncTitleScript().catch(() => {});

// A build may ship default-settings.json (e.g. a personal copy). Load it once when nothing is set yet.
async function loadBundledDefaults() {
  let file;
  try {
    const res = await fetch(chrome.runtime.getURL('default-settings.json'));
    if (!res.ok) return;
    file = await res.json();
  } catch { return; }   // no bundled settings in this build
  const cur = await chrome.storage.sync.get({ profileName: '', profileRev: 0, titleRules: [] });
  const empty = !cur.titleRules.length;
  const newerSameProfile = cur.profileName === file.name && cur.profileRev < (Number(file.revision) || 0);
  if (empty || newerSameProfile) await chrome.storage.sync.set(fromFile(file));   // keeps the user's on/off switches
}
chrome.runtime.onInstalled.addListener(() => loadBundledDefaults().finally(resync));
chrome.runtime.onStartup.addListener(resync);
chrome.permissions.onAdded.addListener(resync);
chrome.permissions.onRemoved.addListener(resync);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && (changes.titleRules || changes.inPageRules || changes.sites)) resync();
});

const CLOSE_CONFIRM_MS = 3000;
const HISTORY_MAX = 100;
const t = (key, subs) => chrome.i18n.getMessage(key, subs);

/* ---------------- Sort tabs (Alt+G) ---------------- */

async function sortWindow(windowId) {
  const tabs = (await chrome.tabs.query(windowId ? { windowId } : { currentWindow: true })).sort((a, b) => a.index - b.index);
  const anchors = await getAnchors();
  const pinnedCount = tabs.filter((tb) => tb.pinned).length;
  const unpinned = tabs.filter((tb) => !tb.pinned);
  const first = unpinned.filter((tb) => anchors.has(tb.id));    // "keep first" tabs stay in front, as they are
  const movable = unpinned.filter((tb) => !anchors.has(tb.id));
  if (movable.length < 2 && !first.length) return movable.length;

  const order = [...first, ...sortTabs(movable)];
  const changed = order.some((tb, i) => tb.id !== unpinned[i].id);
  if (changed) {
    await chrome.tabs.move(order.map((tb) => tb.id), { index: pinnedCount });
  }
  return movable.length;
}

/* ---------------- Auto sort ---------------- */

let autoSort = false;
chrome.storage.sync.get({ autoSort: false }).then((s) => { autoSort = !!s.autoSort; });
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== 'sync' || !ch.autoSort) return;
  autoSort = !!ch.autoSort.newValue;
  if (autoSort) for (const w of await chrome.windows.getAll({ windowTypes: ['normal'] })) sortWindow(w.id).catch(() => {});
});
const sortTimers = new Map();
function autoSortSoon(windowId) {
  if (!autoSort || windowId == null || windowId < 0) return;
  clearTimeout(sortTimers.get(windowId));
  // wait a moment: the address is often still changing, and the tab rules may close the tab
  sortTimers.set(windowId, setTimeout(async () => {
    sortTimers.delete(windowId);
    try { if ((await chrome.windows.get(windowId)).type === 'normal') await sortWindow(windowId); } catch { /* window gone */ }
  }, 700));
}
chrome.tabs.onCreated.addListener((tab) => autoSortSoon(tab.windowId));
chrome.tabs.onUpdated.addListener((_id, info, tab) => { if (info.url) autoSortSoon(tab.windowId); });
chrome.tabs.onAttached.addListener((_id, info) => autoSortSoon(info.newWindowId));

/* ---------------- Recent-tab history (Alt+Q) ---------------- */

let history = null; // array of tabIds, most recent last
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

async function loadHistory() {
  if (history) return history;
  const { hist } = await chrome.storage.session.get('hist');
  history = Array.isArray(hist) ? hist : [];
  return history;
}
async function saveHistory() {
  await chrome.storage.session.set({ hist: history });
}

function touch(tabId) {
  return serial(async () => {
    await loadHistory();
    history = history.filter((id) => id !== tabId);
    history.push(tabId);
    if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_MAX);
    await saveHistory();
  });
}

chrome.tabs.onActivated.addListener(({ tabId }) => touch(tabId));

chrome.tabs.onRemoved.addListener((tabId) =>
  serial(async () => {
    await loadHistory();
    history = history.filter((id) => id !== tabId);
    await saveHistory();
  })
);

chrome.tabs.onReplaced.addListener((added, removed) =>
  serial(async () => {
    await loadHistory();
    history = history.map((id) => (id === removed ? added : id));
    await saveHistory();
  })
);

async function seedHistory() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab) await touch(tab.id);
}
chrome.runtime.onStartup.addListener(seedHistory);
chrome.runtime.onInstalled.addListener(seedHistory);

async function goToPreviousTab() {
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!current) return;
  const hist = [...(await serial(loadHistory))];
  for (let i = hist.length - 1; i >= 0; i--) {
    const id = hist[i];
    if (id === current.id) continue;
    try {
      const tab = await chrome.tabs.get(id);
      if (tab.windowId === current.windowId) {
        await chrome.tabs.update(id, { active: true });
        return;
      }
    } catch {
      /* tab no longer exists */
    }
  }
}

/* ---------------- Close with confirmation (Alt+W) ---------------- */

async function closeShortcut() {
  const cmds = await chrome.commands.getAll();
  return cmds.find((c) => c.name === 'close-tab')?.shortcut || '';
}

async function closeWithConfirm() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const { pendingClose } = await chrome.storage.session.get('pendingClose');

  if (pendingClose && pendingClose.tabId === tab.id && Date.now() - pendingClose.at < CLOSE_CONFIRM_MS) {
    await chrome.storage.session.remove('pendingClose');
    await hideToast(tab.id);
    await chrome.tabs.remove(tab.id);
    return;
  }

  await chrome.storage.session.set({ pendingClose: { tabId: tab.id, at: Date.now() } });
  const key = await closeShortcut();
  const shown = await showToast(tab.id, {
    title: t('closeConfirmTitle', [key]),
    keys: key ? key.split('+') : [],
    sub: t('closeConfirmSub'),
    duration: CLOSE_CONFIRM_MS
  });
  if (!shown && !(await showConfirmPopup(tab))) badgeHint(tab.id, '?', t('closeConfirmTitle', [key]));
}

/* ---------------- In-page toast ---------------- */

async function showToast(tabId, opts) {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: renderToast, args: [opts] });
    return res?.result === true;
  } catch {
    return false; // new tab page, chrome://, Web Store, PDF viewer, etc.
  }
}

// Fallback for pages we can't draw on: open the extension's own popup as the prompt.
async function showConfirmPopup(tab) {
  try {
    await chrome.action.setPopup({ tabId: tab.id, popup: 'confirm.html' });
    await chrome.action.openPopup({ windowId: tab.windowId });
    return true;
  } catch {
    return false;
  } finally {
    setTimeout(() => chrome.action.setPopup({ tabId: tab.id, popup: 'popup.html' }).catch(() => {}), 500);
  }
}

async function hideToast(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.getElementById('rgtg-toast-host')?.remove()
    });
  } catch { /* ignore */ }
}

function badgeHint(tabId, text, title) {
  chrome.action.setBadgeBackgroundColor({ color: '#6D4AFF', tabId });
  chrome.action.setBadgeText({ text, tabId });
  chrome.action.setTitle({ title, tabId });
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '', tabId }).catch(() => {});
    chrome.action.setTitle({ title: t('actionTitle'), tabId }).catch(() => {});
  }, CLOSE_CONFIRM_MS);
}

// Runs inside the page. Must be self-contained.
function renderToast({ title, keys, sub, duration }) {
  const ID = 'rgtg-toast-host';
  document.getElementById(ID)?.remove();
  clearTimeout(window.__rgtgToastTimer);

  // DOM APIs only (no innerHTML) so this also works on Trusted-Types pages (YouTube, Google…)
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const host = el('div');
  host.id = ID;
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  const style = el('style');
  style.textContent = `
      .wrap{position:fixed;left:50%;top:18%;transform:translate(-50%,-8px) scale(.97);opacity:0;
        transition:opacity .16s ease,transform .16s ease;
        font:500 15px/1.45 system-ui,-apple-system,"Segoe UI","Malgun Gothic","Apple SD Gothic Neo",sans-serif;
        color:#fff;background:rgba(24,20,44,.92);backdrop-filter:blur(10px);
        border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:18px 26px;
        box-shadow:0 18px 50px rgba(0,0,0,.35);text-align:center;min-width:260px;max-width:80vw}
      .wrap.on{opacity:1;transform:translate(-50%,0) scale(1)}
      .title{font-weight:650;font-size:16px}
      .keys{margin:10px 0 2px;display:flex;gap:6px;justify-content:center;align-items:center}
      kbd{font:600 13px/1 ui-monospace,Consolas,monospace;color:#fff;padding:7px 10px;border-radius:8px;
        background:linear-gradient(#7b5cff,#5a3be0);box-shadow:0 2px 0 #3a22a8}
      .plus{opacity:.6}
      .sub{margin-top:8px;font-size:12.5px;opacity:.7}
      .bar{position:absolute;left:14px;right:14px;bottom:7px;height:3px;border-radius:3px;
        background:rgba(255,255,255,.12);overflow:hidden}
      .bar i{display:block;height:100%;width:100%;background:#9b84ff;transform-origin:left;
        animation:shrink ${Number(duration) || 3000}ms linear forwards}
      @keyframes shrink{to{transform:scaleX(0)}}`;

  const wrap = el('div', 'wrap');
  wrap.appendChild(el('div', 'title', title));
  if (keys && keys.length) {
    const k = el('div', 'keys');
    keys.forEach((key, i) => {
      if (i) k.appendChild(el('span', 'plus', '+'));
      k.appendChild(el('kbd', null, key));
    });
    wrap.appendChild(k);
  }
  if (sub) wrap.appendChild(el('div', 'sub', sub));
  const bar = el('div', 'bar');
  bar.appendChild(el('i'));
  wrap.appendChild(bar);
  root.append(style, wrap);

  (document.body || document.documentElement).appendChild(host);
  void wrap.offsetWidth; // force layout so the fade-in transition runs
  wrap.classList.add('on');
  window.__rgtgToastTimer = setTimeout(() => {
    wrap.classList.remove('on');
    setTimeout(() => host.remove(), 200);
  }, duration);
  return true;
}

/* ---------------- Wiring ---------------- */

async function sortAndNotify() {
  const n = await sortWindow();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) {
    await showToast(tab.id, { title: t('sortedToast', [String(n)]), keys: [], sub: '', duration: 1400 });
  }
  return n;
}

chrome.commands.onCommand.addListener((command) => {
  if (command === 'sort-tabs') sortAndNotify();
  else if (command === 'prev-tab') goToPreviousTab();
  else if (command === 'close-tab') closeWithConfirm();
  else if (command === 'cascade-popups') cascadePopups();
  else if (command === 'close-doc-popups') closePopups();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'confirmClose') {
    // second Alt+W pressed while the fallback prompt (confirm.html) has focus
    chrome.storage.session.get('pendingClose').then(async ({ pendingClose }) => {
      if (pendingClose && Date.now() - pendingClose.at < CLOSE_CONFIRM_MS) {
        await chrome.storage.session.remove('pendingClose');
        await chrome.tabs.remove(pendingClose.tabId).catch(() => {});
      }
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg?.type === 'sort') {
    sortAndNotify().then((n) => sendResponse({ ok: true, count: n }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'keepOnly') {
    chrome.tabs.get(msg.tabId)
      .then((tab) => keepOnly(tab))
      .then((n) => sendResponse({ ok: true, count: n || 0 }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'anchorState') {
    anchorState(msg.windowId, msg.tabId).then((s) => sendResponse({ ok: true, ...s }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'anchorToggle') {
    setAnchored([msg.tabId], !!msg.on).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'anchorFront') {
    setWindowFront(msg.windowId, Number(msg.n) || 0).then((n) => sendResponse({ ok: true, count: n }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'popupCount') {
    popupCount().then((r) => sendResponse({ ok: true, ...r }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'dupAnswer') {
    answerAsk(msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'dupDismissed') { askDismissed(msg.site); return; }
  if (msg?.type === 'siteRule') {
    setSiteRule(msg.site, msg.kind, !!msg.on).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'refreshMarks') {
    refreshMarks().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg?.type === 'resyncTitles') {
    syncTitleScript().then((on) => sendResponse({ ok: true, on }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg?.type === 'cascade' || msg?.type === 'closePopups') {
    (msg.type === 'cascade' ? cascadePopups() : closePopups())
      .then((n) => sendResponse({ ok: true, count: n }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
});
