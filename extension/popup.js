import { siteOf } from './sortkey.js';
import { TAB_DEFAULTS, inList, setSiteRule } from './siterules.js';

const msg = (k, s) => chrome.i18n.getMessage(k, s);
const $ = (id) => document.getElementById(id);

document.documentElement.lang = chrome.i18n.getUILanguage();
document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = msg(el.dataset.i18n); });

const status = $('status');
const say = (text) => { status.textContent = text; status.classList.add('show'); };

/* settings profile chip */
chrome.storage.sync.get({ profileName: '', titleRules: [] }).then(({ profileName, titleRules }) => {
  const chip = $('profile');
  if (profileName || titleRules.length) {
    chip.textContent = msg('popProfileOn', [profileName || msg('popProfileUnnamed')]);
    chip.classList.add('on');
  } else {
    chip.textContent = msg('popProfileOff');
  }
});

/* shortcuts */
chrome.commands.getAll().then((cmds) => {
  const map = Object.fromEntries(cmds.map((c) => [c.name, c.shortcut]));
  document.querySelectorAll('kbd[data-cmd]').forEach((el) => {
    const key = map[el.dataset.cmd];
    el.textContent = key || msg('popNotSet');
    el.classList.toggle('unset', !key);
  });
  if (map['sort-tabs']) $('sortKbd').textContent = map['sort-tabs'];
  else $('sortKbd').remove();
  const missing = cmds.filter((c) => !['_execute_action', 'close-doc-popups'].includes(c.name) && !c.shortcut).length;
  if (missing) {
    $('keysMissing').textContent = msg('popKeysMissing', [String(missing)]);
    $('keysPill').title = msg('popKeysHint');
    $('keysPill').hidden = false;
  }
});
$('keysPill').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

/* sort */
$('sort').addEventListener('click', async () => {
  const btn = $('sort');
  btn.disabled = true;
  $('sortLabel').textContent = msg('popSorting');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'sort' });
    say(res?.ok ? msg('popSorted', [String(res.count)]) : String(res?.error || 'Error'));
  } finally {
    $('sortLabel').textContent = msg('popSortBtn');
    btn.disabled = false;
  }
});

/* current tab: "keep only this tab" closes the other tabs of exactly this site */
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const url = tab?.url || '';
const names = { site: siteOf(url) };
$('curSite').textContent = names.site || msg('popNotWeb');

async function refreshKeepOnly() {
  const b = $('keepOnly');
  if (!names.site) { b.disabled = true; $('keepN').textContent = ''; b.title = ''; return; }
  const { anchors = [] } = await chrome.storage.local.get({ anchors: [] });
  const n = (await chrome.tabs.query({ windowId: tab.windowId }))
    .filter((tb) => tb.id !== tab.id && !tb.pinned && !anchors.includes(tb.id) && siteOf(tb.url || tb.pendingUrl || '') === names.site).length;
  $('keepN').textContent = String(n);
  b.disabled = n === 0;
  b.title = n ? msg('popKeepOnlyTip', [names.site, String(n)]) : msg('popKeepOnlyNone', [names.site]);
}
$('keepOnly').addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'keepOnly', tabId: tab.id });
  say(res?.ok ? msg('popClosedN', [String(res.count)]) : String(res?.error || 'Error'));
  refreshKeepOnly();
});
refreshKeepOnly();

/* keep-first tabs (맨 앞 고정) */
const winTabs = (await chrome.tabs.query({ windowId: tab.windowId })).filter((tb) => !tb.pinned).sort((a, b) => a.index - b.index);
const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? `${x.protocol}//${x.host}/*` : ''; } catch { return ''; } };
let { anchorMark: markOn } = await chrome.storage.sync.get({ anchorMark: true });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && ch.anchorMark) { markOn = ch.anchorMark.newValue !== false; setTimeout(refreshAnchor, 300); }
});
let anchorNow = false;
let needOrigins = [];
// Ask for sites before anything else is awaited, so Chrome still treats it as the user's click.
const askSites = (origins) => {
  const list = [...new Set(origins.filter(Boolean))];
  return markOn && list.length ? chrome.permissions.request({ origins: list }).catch(() => false) : Promise.resolve(false);
};
async function refreshAnchor() {
  const s = await chrome.runtime.sendMessage({ type: 'anchorState', windowId: tab.windowId, tabId: tab.id });
  if (!s?.ok) return;
  $('anchorN').max = String(winTabs.length);
  $('anchorN').value = String(s.count);
  $('anchorBox').title = s.titles.length ? msg('popAnchorTip', [s.titles.join('\n')]) : msg('popAnchorNone');
  anchorNow = s.current;
  $('anchorThis').textContent = msg(anchorNow ? 'popAnchorRelease' : 'popAnchorThis');
  needOrigins = s.need;
  $('markBanner').hidden = !needOrigins.length;
  $('markNeed').textContent = msg('popMarkNeed', [String(needOrigins.length)]);
}
$('anchorThis').addEventListener('click', async () => {
  const on = !anchorNow;
  const asked = on ? askSites([originOf(url)]) : null;
  await chrome.runtime.sendMessage({ type: 'anchorToggle', tabId: tab.id, on });
  if (asked && (await asked)) await chrome.runtime.sendMessage({ type: 'refreshMarks' });
  say(msg(on ? 'popAnchoredThis' : 'popReleasedThis'));
  refreshAnchor();
});
$('anchorN').addEventListener('change', async () => {
  const n = Math.max(0, Math.min(winTabs.length, parseInt($('anchorN').value, 10) || 0));
  const asked = askSites(winTabs.slice(0, n).map((tb) => originOf(tb.url || '')));
  await chrome.runtime.sendMessage({ type: 'anchorFront', windowId: tab.windowId, n });
  if (await asked) await chrome.runtime.sendMessage({ type: 'refreshMarks' });
  say(msg('popAnchoredN', [String(n)]));
  refreshAnchor();
});
$('markAllow').addEventListener('click', async () => {
  if (await askSites(needOrigins)) await chrome.runtime.sendMessage({ type: 'refreshMarks' });
  refreshAnchor();
});
refreshAnchor();

/* sites allowed many tabs (3rd-tab question) */
const entryFor = (list) => (list || []).find((e) => names.site === e || names.site.endsWith('.' + e));
async function refreshSiteRule() {
  const s = await chrome.storage.sync.get(TAB_DEFAULTS);
  if (!names.site) { $('multiNote').hidden = true; return; }
  const multi = inList(s.multiTabSites, names.site);
  $('multiNote').hidden = !multi;
  if (multi) {
    $('multiText').textContent = msg('popMultiOn', [names.site]);
    $('multiOff').onclick = async (e) => {
      e.preventDefault();
      await setSiteRule(entryFor(s.multiTabSites), 'multi', false);
      say(msg('popMultiRemoved', [names.site]));
    };
  }
}
$('tabRulesLink').addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('options.html#tabs') }); });
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && ch.multiTabSites) refreshSiteRule();
});
refreshSiteRule();

/* popup windows: the buttons show only while there are popups they would act on */
chrome.runtime.sendMessage({ type: 'popupCount' }).then((r) => {
  if (!r?.ok || !r.count) return;
  $('popupLabel').textContent = msg(r.rules ? 'popPopupsDocs' : 'popPopupsAny', [String(r.count)]);
  $('popupGroup').hidden = false;
});

/* favorites + recently opened */
const fmtDate = (t) => new Date(t).toLocaleDateString(chrome.i18n.getUILanguage(), { month: 'numeric', day: 'numeric' });
const openDoc = async (url) => {
  await chrome.windows.create({ url, type: 'popup', width: 1050, height: 900 });
  window.close();
};

// Items saved before kinds existed get their kind from the loaded settings' rules.
let kindRules = [];
const wild = (p) => new RegExp(String(p).split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*'), 'i');
const decodeAll = (u) => { let s = u; for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(s); if (d === s) break; s = d; } catch { break; } } return s; };
function kindOf(item) {
  if (item.kind) return item.kind;
  const u = decodeAll(item.url || '');
  for (const rule of kindRules) {
    if (!(rule.match || []).some((p) => wild(p).test(u))) continue;
    const k = (rule.kinds || []).find((x) => (x.match || []).some((p) => wild(p).test(u)));
    if (k) return k.label;
  }
  return '';
}

function itemButton(f) {
  const open = document.createElement('button');
  open.className = 'item-open';
  open.title = f.title;
  const kind = kindOf(f);
  if (kind) {
    const tag = document.createElement('span');
    tag.className = 'kind';
    tag.textContent = `[${kind}]`;
    open.append(tag);
  }
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = f.title;
  const when = document.createElement('small');
  when.textContent = fmtDate(f.at);
  open.append(name, when);
  open.addEventListener('click', () => openDoc(f.url));
  return open;
}

// favorites with checkboxes
const selected = new Set();
let favs = [];
function syncSelectionUi() {
  const all = $('favAll');
  all.checked = favs.length > 0 && selected.size === favs.length;
  all.indeterminate = selected.size > 0 && selected.size < favs.length;
  all.disabled = favs.length === 0;
  $('favDelete').disabled = selected.size === 0;
  $('favDelete').textContent = selected.size ? msg('popDeleteN', [String(selected.size)]) : msg('popDelete');
}
function renderFavs(list) {
  favs = list;
  for (const u of [...selected]) if (!list.some((f) => f.url === u)) selected.delete(u);
  const ul = $('favList');
  ul.replaceChildren();
  $('favEmpty').hidden = list.length > 0;
  $('favCount').textContent = list.length ? `(${list.length})` : '';
  list.forEach((f) => {
    const li = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = selected.has(f.url);
    box.setAttribute('aria-label', f.title);
    box.addEventListener('change', () => {
      box.checked ? selected.add(f.url) : selected.delete(f.url);
      syncSelectionUi();
    });
    li.append(box, itemButton(f));
    ul.append(li);
  });
  syncSelectionUi();
}
$('favAll').addEventListener('change', () => {
  // first click selects everything; clicking again clears everything
  if (selected.size === favs.length) selected.clear();
  else favs.forEach((f) => selected.add(f.url));
  renderFavs(favs);
});
$('favDelete').addEventListener('click', async () => {
  if (!selected.size) return;
  const { favorites } = await chrome.storage.local.get({ favorites: [] });
  const n = selected.size;
  await chrome.storage.local.set({ favorites: favorites.filter((f) => !selected.has(f.url)) });
  selected.clear();
  say(msg('popDeletedN', [String(n)]));
});

// recently opened (newest first, up to 20)
function renderRecent(list) {
  const ul = $('recentList');
  ul.replaceChildren();
  $('recentEmpty').hidden = list.length > 0;
  $('recentCount').textContent = list.length ? `(${list.length})` : '';
  list.forEach((r) => {
    const li = document.createElement('li');
    li.append(itemButton(r));
    ul.append(li);
  });
}

Promise.all([
  chrome.storage.local.get({ favorites: [], recent: [] }),
  chrome.storage.sync.get({ titleRules: [] })
]).then(([{ favorites, recent }, { titleRules }]) => {
  kindRules = titleRules;
  renderFavs(favorites);
  renderRecent(recent);
});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.favorites) renderFavs(ch.favorites.newValue || []);
  if (ch.recent) renderRecent(ch.recent.newValue || []);
});

// fold / unfold, remembered per section
const foldState = (() => { try { return JSON.parse(localStorage.getItem('kobiFold') || '{}'); } catch { return {}; } })();
document.querySelectorAll('.fold').forEach((sec) => {
  const name = sec.dataset.fold;
  const btn = sec.querySelector('.fold-toggle');
  const set = (open) => {
    sec.classList.toggle('closed', !open);
    btn.setAttribute('aria-expanded', String(open));
  };
  set(name in foldState ? foldState[name] !== false : !('closed' in sec.dataset));
  btn.addEventListener('click', () => {
    const open = sec.classList.contains('closed');
    set(open);
    foldState[name] = open;
    try { localStorage.setItem('kobiFold', JSON.stringify(foldState)); } catch { /* ignore */ }
  });
});

/* on/off switches */
const togCount = () => {
  const all = [...document.querySelectorAll('#togBody input[data-setting]')];
  $('togCount').textContent = msg('popTogglesOn', [String(all.length), String(all.filter((x) => x.checked).length)]);
};
chrome.storage.sync.get({ singleEnabled: true, autoCascade: false, titleEnabled: true, favEnabled: true, startupAnchor: true, anchorMark: true, dupAsk: false, autoSort: false }).then((st) => {
  document.querySelectorAll('input[data-setting]').forEach((el) => {
    el.checked = !!st[el.dataset.setting];
    el.addEventListener('change', () => { chrome.storage.sync.set({ [el.dataset.setting]: el.checked }); togCount(); });
  });
  togCount();
});

/* popup windows */
document.querySelectorAll('button[data-action]').forEach((b) => {
  b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({ type: b.dataset.action });
      say(res?.ok ? msg('popDoneN', [String(res.count)]) : String(res?.error || 'Error'));
    } finally { b.disabled = false; }
  });
});

/* settings: the file picker lives on the settings page (an action popup closes when a file dialog opens) */
$('importBtn').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL('options.html#import') });
});
$('openOptions').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
$('keysLink').addEventListener('click', (e) => {
  e.preventDefault();
  const g = $('guide');
  g.hidden = !g.hidden;
  $('keysLink').setAttribute('aria-expanded', String(!g.hidden));
  if (!g.hidden) g.scrollIntoView({ block: 'start', behavior: 'smooth' });
});
$('editKeys').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});
