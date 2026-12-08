// 편리한 코비 — settings file (import / export) and title-script registration
//
// Settings file format (JSON):
// {
//   "format": "kobi-settings", "version": 1,
//   "name": "회사 포털",                       // shown in the panel after loading
//   "sites": ["*://*.example.com/*"],          // where window titles may be changed (asks permission)
//   "popups": {
//     "keepOne": ["*example.com*search*"],     // keep only the newest of these popups
//     "cascade": ["*example.com*/docs/*"]       // place these popups in a cascade
//   },
//   "titles": [                                // first matching rule wins
//     { "name": "...", "match": ["*search*"], "queryParam": "query", "format": "검색: {title}" },
//     { "name": "...", "match": ["*example.com*"], "selectors": [".subject"], "format": "{title}",
//       "kinds": [{ "label": "메일", "match": ["*/mail/*"] }] }   // label shown in "recently opened"
//   ]
// }

export const FORMAT = 'kobi-settings';
export const SCRIPT_ID = 'kobi-title';

const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => String(x).trim()).filter(Boolean);

/** Validates a parsed settings file and turns it into what we keep in storage. Throws on bad input. */
export function fromFile(obj) {
  if (!obj || typeof obj !== 'object' || obj.format !== FORMAT) {
    throw new Error('not-kobi');
  }
  const sites = asList(obj.sites).filter((p) => /^(\*|https?):\/\/[^/]+\/.*$/.test(p));
  const titles = (Array.isArray(obj.titles) ? obj.titles : []).map((r) => ({
    name: String(r.name || ''),
    match: asList(r.match),
    selectors: asList(r.selectors),
    queryParam: r.queryParam ? String(r.queryParam).replace(/[^\w-]/g, '') : '',
    format: String(r.format || '{title}'),
    kinds: (Array.isArray(r.kinds) ? r.kinds : [])
      .map((k) => ({ label: String(k.label || '').slice(0, 12), match: asList(k.match) }))
      .filter((k) => k.label && k.match.length)
  })).filter((r) => r.match.length && (r.selectors.length || r.queryParam));
  // documents that open inside a page (no popup): where the title is, and how to rebuild a link to it
  const inPage = (Array.isArray(obj.inPage) ? obj.inPage : []).map((r) => ({
    name: String(r.name || ''),
    match: asList(r.match),
    container: String(r.container || ''),
    scope: String(r.scope || ''),        // where to look for the ids (closest ancestor of the container)
    selectors: asList(r.selectors),
    extract: Object.fromEntries(Object.entries(r.extract && typeof r.extract === 'object' ? r.extract : {})
      .filter(([k, v]) => /^\w+$/.test(k) && typeof v === 'string')),
    inner: String(r.inner || ''),
    template: String(r.template || '{inner}')
  })).filter((r) => r.match.length && r.container && r.selectors.length && /^https?:\/\//.test(r.template));
  return {
    profileName: String(obj.name || '').slice(0, 60),
    profileRev: Number(obj.revision) || 0,
    sites,
    singleRules: asList(obj.popups?.keepOne).join('\n'),
    cascadeRules: asList(obj.popups?.cascade).join('\n'),
    titleRules: titles,
    inPageRules: inPage
  };
}

export async function toFile() {
  const s = await chrome.storage.sync.get({
    profileName: '', profileRev: 0, sites: [], singleRules: '', cascadeRules: '', titleRules: [], inPageRules: []
  });
  const lines = (t) => String(t || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return {
    format: FORMAT,
    version: 1,
    name: s.profileName,
    revision: s.profileRev,
    sites: s.sites,
    popups: { keepOne: lines(s.singleRules), cascade: lines(s.cascadeRules) },
    titles: s.titleRules,
    inPage: s.inPageRules
  };
}

/** Which of the settings' sites the user has allowed. */
export async function grantedSites() {
  const { sites = [] } = await chrome.storage.sync.get({ sites: [] });
  const ok = [];
  for (const origin of sites) {
    try { if (await chrome.permissions.contains({ origins: [origin] })) ok.push(origin); } catch { /* bad pattern */ }
  }
  return { sites, ok };
}

/** (Re)register the title script on the allowed sites. Safe to call any time. */
export async function syncTitleScript() {
  const { titleRules = [] } = await chrome.storage.sync.get({ titleRules: [] });
  const { ok } = await grantedSites();
  try { await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] }); } catch { /* not registered */ }
  if (!ok.length || !titleRules.length) return false;
  await chrome.scripting.registerContentScripts([{
    id: SCRIPT_ID, matches: ok, js: ['title.js'], runAt: 'document_idle', allFrames: true, persistAcrossSessions: true
  }]);
  return true;
}
