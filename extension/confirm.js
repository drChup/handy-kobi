const msg = (k, s) => chrome.i18n.getMessage(k, s);

chrome.commands.getAll().then((cmds) => {
  const key = cmds.find((c) => c.name === 'close-tab')?.shortcut || '';
  document.getElementById('title').textContent = msg('closeConfirmTitle', [key]);
  document.getElementById('sub').textContent = msg('closeConfirmSub');
  const box = document.getElementById('keys');
  key.split('+').filter(Boolean).forEach((part, i) => {
    if (i) { const plus = document.createElement('span'); plus.className = 'plus'; plus.textContent = '+'; box.append(plus); }
    const k = document.createElement('kbd'); k.textContent = part; box.append(k);
  });

  // Second press while this prompt has keyboard focus
  const parts = key.toLowerCase().split('+');
  const main = parts[parts.length - 1];
  document.addEventListener('keydown', async (e) => {
    if (!key) return;
    const ok = e.key.toLowerCase() === main &&
      e.altKey === parts.includes('alt') &&
      e.ctrlKey === parts.includes('ctrl') &&
      e.shiftKey === parts.includes('shift');
    if (ok) {
      e.preventDefault();
      await chrome.runtime.sendMessage({ type: 'confirmClose' });
      window.close();
    }
  });
});

// If the background already closed the tab, or time ran out, go away.
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.pendingClose && !changes.pendingClose.newValue) window.close();
});
setTimeout(() => window.close(), 3000);
