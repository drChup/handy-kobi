// 편리한 코비 — popup-window manager (rules are configured by the user on the options page)
//  1) "Keep only one" rules: when a matching popup opens, older matching popups close
//     and the new one takes the old one's position.
//  2) "Cascade" rules: matching popups are placed in a cascade as they open.
//  3) Manual "cascade popups" / "close popups" (matching popups; all popups if no rules).

export const DEFAULT_SETTINGS = {
  singleEnabled: true,
  singleRules: '',
  autoCascade: false,
  cascadeRules: ''
};

const STEP = 32;     // cascade offset in px
const MARGIN = 24;   // distance from screen edge

export async function getSettings() {
  const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...s };
}

/* ---------- URL rules ---------- */

// One pattern per line, "*" = anything, case-insensitive, matches anywhere in the URL.
// Lines starting with # are comments.
export function compileRules(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => new RegExp(l.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*'), 'i'));
}

export function matchesAny(rules, url) {
  if (!url || !rules.length) return false;
  let decoded = url;
  try { decoded = decodeURIComponent(url); } catch { /* keep raw */ }
  return rules.some((re) => re.test(url) || re.test(decoded));
}

async function compiled() {
  const s = await getSettings();
  return { s, single: compileRules(s.singleRules), cascade: compileRules(s.cascadeRules) };
}

const tabUrl = (tab) => tab?.url || tab?.pendingUrl || '';
const windowMatches = (w, rules) => w.tabs?.some((tb) => matchesAny(rules, tabUrl(tb)));

async function popupWindows() {
  const wins = await chrome.windows.getAll({ populate: true, windowTypes: ['popup'] });
  return wins.sort((a, b) => a.id - b.id); // creation order
}

/* ---------- screen geometry ---------- */

async function workAreaFor(win) {
  const displays = await chrome.system.display.getInfo();
  if (!displays.length) return { left: 0, top: 0, width: 1600, height: 900 };
  if (win && win.left != null) {
    const cx = win.left + (win.width || 0) / 2;
    const cy = win.top + (win.height || 0) / 2;
    const hit = displays.find(({ workArea: a }) =>
      cx >= a.left && cx < a.left + a.width && cy >= a.top && cy < a.top + a.height);
    if (hit) return hit.workArea;
  }
  return (displays.find((d) => d.isPrimary) || displays[0]).workArea;
}

export function slotBounds(area, slot, width, height) {
  const w = Math.min(width || 900, area.width - MARGIN * 2);
  const h = Math.min(height || 700, area.height - MARGIN * 2);
  const maxX = Math.max(1, Math.floor((area.width - MARGIN * 2 - w) / STEP) + 1);
  const maxY = Math.max(1, Math.floor((area.height - MARGIN * 2 - h) / STEP) + 1);
  const steps = Math.max(1, Math.min(maxX, maxY));
  const i = slot % steps;               // wrap back to the top when we run out of room
  const wrap = Math.floor(slot / steps);
  const left = area.left + MARGIN + i * STEP + wrap * STEP * 4;
  return {
    left: Math.round(Math.min(left, area.left + area.width - w - MARGIN)),
    top: Math.round(area.top + MARGIN + i * STEP),
    width: Math.round(w),
    height: Math.round(h)
  };
}

/* ---------- automatic handling of new popups ---------- */

const handled = new Map(); // windowId -> 'single' | 'cascade'

async function onPopupUrl(tab, url) {
  if (!url || url === 'about:blank' || !/^https?:/i.test(url)) return;
  const { s, single, cascade } = await compiled();
  const isSingle = s.singleEnabled && matchesAny(single, url);
  const isCascade = s.autoCascade && matchesAny(cascade, url);
  if (!isSingle && !isCascade) return;

  let win;
  try { win = await chrome.windows.get(tab.windowId, { populate: true }); } catch { return; }
  if (win.type !== 'popup') return;

  if (isSingle) {
    if (handled.get(win.id) === 'single') return;
    handled.set(win.id, 'single');
    const others = (await popupWindows()).filter((w) => w.id !== win.id && windowMatches(w, single));
    if (others.length) {
      const prev = others[others.length - 1];
      const bounds = { left: prev.left, top: prev.top, width: prev.width, height: prev.height };
      await Promise.all(others.map((w) => chrome.windows.remove(w.id).catch(() => {})));
      await chrome.windows.update(win.id, { ...bounds, focused: true }).catch(() => {});
    }
    return;
  }

  if (!handled.has(win.id)) {
    handled.set(win.id, 'cascade');
    const placed = (await popupWindows()).filter((w) =>
      w.id !== win.id && w.state === 'normal' && windowMatches(w, cascade) && !windowMatches(w, single));
    const area = await workAreaFor(win);
    await chrome.windows.update(win.id, slotBounds(area, placed.length, win.width, win.height)).catch(() => {});
  }
}

export function installPopupWatcher() {
  chrome.tabs.onCreated.addListener((tab) => onPopupUrl(tab, tabUrl(tab)));
  chrome.tabs.onUpdated.addListener((_id, info, tab) => {
    if (info.url) onPopupUrl(tab, info.url);
  });
  chrome.windows.onRemoved.addListener((id) => handled.delete(id));
}

/* ---------- manual actions ---------- */

async function targetPopups() {
  const { cascade } = await compiled();
  const wins = await popupWindows();
  return cascade.length ? wins.filter((w) => windowMatches(w, cascade)) : wins;
}

/** {count, rules}: popups "cascade" / "close popups" would act on, and whether cascade rules exist */
export async function popupCount() {
  const { cascade } = await compiled();
  return { count: (await targetPopups()).length, rules: cascade.length > 0 };
}

export async function cascadePopups() {
  const wins = await targetPopups();
  if (!wins.length) return 0;
  const normals = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const ref = normals.find((w) => w.focused) || normals[0] || wins[0];
  const area = await workAreaFor(ref);
  for (let i = 0; i < wins.length; i++) {
    const w = wins[i];
    if (w.state !== 'normal') await chrome.windows.update(w.id, { state: 'normal' }).catch(() => {});
    await chrome.windows.update(w.id, { ...slotBounds(area, i, w.width, w.height), focused: true }).catch(() => {});
  }
  return wins.length;
}

export async function closePopups() {
  const wins = await targetPopups();
  await Promise.all(wins.map((w) => chrome.windows.remove(w.id).catch(() => {})));
  return wins.length;
}
