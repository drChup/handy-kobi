// 편리한 코비 — right-click menus: "keep only this tab" and "keep first"
// Chrome does not let extensions add items to the tab-strip menu, so these live in
// the page right-click menu and the Kobi toolbar-icon right-click menu.
import { siteOf } from './sortkey.js';
import { getAnchors, setAnchored, markEnabled, originOf } from './anchors.js';

const t = (key, subs) => chrome.i18n.getMessage(key, subs);
const CONTEXTS = ['page', 'frame', 'action'];

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'keep-only', title: t('menuKeepOnlyGeneric'), contexts: CONTEXTS });
    chrome.contextMenus.create({ id: 'sep2', type: 'separator', contexts: CONTEXTS });
    chrome.contextMenus.create({ id: 'anchor-on', title: t('menuAnchorOn'), contexts: CONTEXTS });
    chrome.contextMenus.create({ id: 'anchor-off', title: t('menuAnchorOff'), contexts: CONTEXTS, visible: false });
    refreshTitles();
  });
}

// Keep the menu titles showing the real name of the active tab's site.
async function refreshTitles() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const site = siteOf(tab?.url || '');
  chrome.contextMenus.update('keep-only', site
    ? { title: t('menuKeepOnly', [site]), enabled: true }
    : { title: t('menuKeepOnlyGeneric'), enabled: false }).catch(() => {});
  const on = !!tab && (await getAnchors()).has(tab.id);
  chrome.contextMenus.update('anchor-on', { visible: !on }).catch(() => {});
  chrome.contextMenus.update('anchor-off', { visible: on }).catch(() => {});
}

// Close the other tabs of exactly this site (same host; a leading www. is ignored) in this window.
// Sub-sites (mail.example.com when on example.com), pinned and "keep first" tabs stay.
export async function keepOnly(tab) {
  const site = siteOf(tab?.url || '');
  if (!site) return 0;
  const tabs = await chrome.tabs.query({ windowId: tab.windowId });
  const anchors = await getAnchors();
  const ids = tabs
    .filter((tb) => tb.id !== tab.id && !tb.pinned && !anchors.has(tb.id))
    .filter((tb) => siteOf(tb.url || tb.pendingUrl || '') === site)
    .map((tb) => tb.id);
  if (ids.length) await chrome.tabs.remove(ids);
  return ids.length;
}

export function installMenus() {
  chrome.runtime.onInstalled.addListener(createMenus);
  chrome.runtime.onStartup.addListener(createMenus);

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId === 'anchor-on' && tab && tab.id >= 0) {
      // ask for the site first, while Chrome still counts this as the user's click
      const origin = markEnabled() && originOf(tab.url || '');
      const asked = origin ? chrome.permissions.request({ origins: [origin] }).catch(() => false) : null;
      await setAnchored([tab.id], true);
      if (await asked) setAnchored([tab.id], true);   // allowed just now: draw the 📌
      return refreshTitles();
    }
    if (info.menuItemId === 'anchor-off' || info.menuItemId === 'anchor-on') {
      if (!tab || tab.id < 0) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab) await setAnchored([tab.id], info.menuItemId === 'anchor-on');
      return refreshTitles();
    }
    if (info.menuItemId !== 'keep-only') return;
    if (!tab || tab.id < 0) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) keepOnly(tab);
  });

  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.anchors) refreshTitles(); });
  chrome.tabs.onActivated.addListener(refreshTitles);
  chrome.windows.onFocusChanged.addListener(refreshTitles);
  chrome.tabs.onUpdated.addListener((_id, info, tab) => {
    if (info.url && tab.active) refreshTitles();
  });
}
