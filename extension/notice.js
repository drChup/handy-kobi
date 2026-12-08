// 편리한 코비 — small notices in the toolbar popup (or a small window):
//   mode=toast : a message that goes away by itself
//   mode=ask   : "a 3rd tab of this site — allow many tabs for it?"
const msg = (k, s) => chrome.i18n.getMessage(k, s);
const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
document.documentElement.lang = chrome.i18n.getUILanguage();
if (q.get('win')) document.body.classList.add('win');

if (q.get('mode') === 'ask') {
  const site = q.get('site') || '';
  let answered = false;
  $('title').textContent = msg('dupAskTitle', [site, q.get('n') || '2']);
  $('sub').textContent = msg('dupAskSub');
  $('yes').textContent = msg('dupAskYes');
  $('no').textContent = msg('dupAskNo');
  $('hint').textContent = msg('dupAskHint');
  $('btns').hidden = false;
  const answer = async (yes) => {
    answered = true;
    await chrome.runtime.sendMessage({ type: 'dupAnswer', site, tabId: Number(q.get('tab')), prevUrl: q.get('prev') || '', yes });
    window.close();
  };
  $('yes').addEventListener('click', () => answer(true));
  $('no').addEventListener('click', () => answer(false));
  $('no').focus();
  // closed without an answer (clicked elsewhere): leave the tab, ask again next time
  addEventListener('pagehide', () => { if (!answered) chrome.runtime.sendMessage({ type: 'dupDismissed', site }); });
} else {
  $('title').textContent = q.get('text') || '';
  $('bar').hidden = false;
  setTimeout(() => window.close(), 1800);
}
