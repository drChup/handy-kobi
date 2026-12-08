import { fromFile, toFile, grantedSites } from './settings.js';
import { TAB_DEFAULTS, normSite, setSiteRule } from './siterules.js';

const msg = (k, s) => chrome.i18n.getMessage(k, s);
const $ = (id) => document.getElementById(id);
const DEFAULTS = {
  profileName: '', sites: [], singleEnabled: true, singleRules: '',
  autoCascade: false, cascadeRules: '', titleRules: []
};

document.documentElement.lang = chrome.i18n.getUILanguage();
document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = msg(el.dataset.i18n); });

async function render() {
  const s = await chrome.storage.sync.get(DEFAULTS);
  $('singleEnabled').checked = !!s.singleEnabled;
  $('autoCascade').checked = !!s.autoCascade;
  $('singleRules').value = s.singleRules || '';
  $('cascadeRules').value = s.cascadeRules || '';
  $('titleCount').textContent = msg('optTitlesCount', [String(s.titleRules.length)]);
  $('loaded').textContent = s.profileName || s.titleRules.length
    ? msg('optLoaded', [s.profileName || msg('popProfileUnnamed')])
    : msg('optNothingLoaded');

  // does the title feature still need the user's OK for some sites?
  const { sites, ok } = await grantedSites();
  const missing = sites.filter((x) => !ok.includes(x));
  $('permBox').hidden = !(missing.length && s.titleRules.length);
  $('permSites').textContent = missing.join('  ');
}

/* import */
$('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = fromFile(JSON.parse(await file.text()));
    await chrome.storage.sync.set(data);
    $('fileMsg').textContent = msg('optImported', [data.profileName || file.name]);
  } catch (err) {
    $('fileMsg').textContent = msg(String(err.message) === 'not-kobi' ? 'optImportNotKobi' : 'optImportBad');
  }
  await render();
});

/* site permission (must come from a click) */
$('permBtn').addEventListener('click', async () => {
  const { sites } = await chrome.storage.sync.get({ sites: [] });
  let granted = false;
  try { granted = await chrome.permissions.request({ origins: sites }); } catch { granted = false; }
  if (granted) await chrome.runtime.sendMessage({ type: 'resyncTitles' });
  $('fileMsg').textContent = msg(granted ? 'optPermOk' : 'optPermNo');
  await render();
});

/* export */
$('exportBtn').addEventListener('click', async () => {
  const data = await toFile();
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (data.name ? `kobi-settings-${data.name}` : 'kobi-settings') + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

/* advanced manual edit */
$('save').addEventListener('click', async () => {
  await chrome.storage.sync.set({
    singleEnabled: $('singleEnabled').checked,
    autoCascade: $('autoCascade').checked,
    singleRules: $('singleRules').value.trim(),
    cascadeRules: $('cascadeRules').value.trim()
  });
  $('saved').textContent = msg('optSaved');
  setTimeout(() => ($('saved').textContent = ''), 2000);
});

/* tab rules: switches and the two site lists */
async function renderTabs() {
  const s = await chrome.storage.sync.get(TAB_DEFAULTS);
  $('autoSort').checked = !!s.autoSort;
  $('dupAsk').checked = !!s.dupAsk;
  document.querySelectorAll('.sitelist').forEach((box) => {
    const list = s[box.dataset.list] || [];
    const ul = box.querySelector('.sites-ul');
    ul.replaceChildren(...list.map((site) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = site;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = '✕';
      del.title = msg('optRemove');
      del.setAttribute('aria-label', msg('optRemove') + ' ' + site);
      del.addEventListener('click', () => setSiteRule(site, 'multi', false));
      li.append(name, del);
      return li;
    }));
    box.querySelector('.empty').hidden = list.length > 0;
  });
}
['autoSort', 'dupAsk'].forEach((id) => $(id).addEventListener('change', () => chrome.storage.sync.set({ [id]: $(id).checked })));
document.querySelectorAll('.sitelist form').forEach((form) => {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = form.querySelector('input');
    const site = normSite(input.value);
    if (!site) { input.select(); return; }
    await setSiteRule(site, 'multi', true);
    input.value = '';
  });
});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'sync' && Object.keys(TAB_DEFAULTS).some((k) => ch[k])) renderTabs();
});
renderTabs();

await render();
if (location.hash === '#tabs') $('tabSection').scrollIntoView({ block: 'start' });
if (location.hash === '#import') {
  $('fileSection').classList.add('flash');
  $('fileSection').scrollIntoView({ block: 'start' });
}
