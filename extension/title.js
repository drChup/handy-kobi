// 편리한 코비 — page helper (content script)
// Runs only on sites the user allowed for their loaded settings file. It
//  1) gives popup windows their real title (title rules),
//  2) shows a favorites star and records "recently opened" for documents,
//  3) does the same for documents opened inside a page, not in a popup (in-page rules).
(() => {
  if (window.__kobiTitle) return;
  window.__kobiTitle = true;

  const wild = (p) =>
    new RegExp(String(p).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*'), 'i');

  const fullyDecoded = (u) => {
    let s = u;
    for (let i = 0; i < 3; i++) {
      try { const d = decodeURIComponent(s); if (d === s) break; s = d; } catch { break; }
    }
    return s;
  };

  const matchesUrl = (patterns, u) => {
    const d = fullyDecoded(u);
    return (patterns || []).some((p) => { const re = wild(p); return re.test(u) || re.test(d); });
  };
  const here = location.href;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const favKey = (u) => fullyDecoded(u).replace(/[&?]_=\d+/g, '');   // ignore cache-busting stamps
  const t = (k) => chrome.i18n.getMessage(k);

  let titleRules = [];
  const kindFor = (u) => {
    const rule = titleRules.find((r) => matchesUrl(r.match, u));
    return ((rule && rule.kinds) || []).find((k) => matchesUrl(k.match, u))?.label || '';
  };

  /* ---------- favorites & recently opened (shared) ---------- */
  const isFav = (list, key) => list.some((f) => favKey(f.url) === key);

  async function toggleFav(item) {
    const key = favKey(item.url);
    const { favorites } = await chrome.storage.local.get({ favorites: [] });
    const next = isFav(favorites, key)
      ? favorites.filter((f) => favKey(f.url) !== key)
      : [{ ...item, at: Date.now() }, ...favorites].slice(0, 20);
    await chrome.storage.local.set({ favorites: next });
  }

  const remembered = new Set();
  async function remember(item) {
    const key = favKey(item.url);
    if (remembered.has(key)) return;
    remembered.add(key);
    const { recent } = await chrome.storage.local.get({ recent: [] });
    const next = [{ ...item, at: Date.now() }, ...recent.filter((r) => favKey(r.url) !== key)].slice(0, 100);
    await chrome.storage.local.set({ recent: next });
  }

  // A small star drawn as SVG (not a font glyph, so it sits centred on the title line in any font),
  // placed inside the title element at its end.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STAR_PATH = 'M12 2.6l2.9 5.9 6.5.95-4.7 4.6 1.1 6.45L12 17.45l-5.8 3.05 1.1-6.45-4.7-4.6 6.5-.95z';

  function makeStar(item) {
    const host = document.createElement('span');
    host.className = 'kobi-star-host';
    // "middle" aligns to Latin x-height, which sits low next to Korean text; lift by a font-relative amount
    host.style.cssText = 'all:initial;display:inline-block;vertical-align:middle;position:relative;top:-0.17em;' +
      'margin-left:10px;line-height:0;font-size:inherit;';
    const root = host.attachShadow({ mode: 'closed' });
    const css = document.createElement('style');
    css.textContent = `
      button{all:initial;box-sizing:border-box;cursor:pointer;width:30px;height:30px;border-radius:7px;
        display:inline-flex;align-items:center;justify-content:center;vertical-align:middle}
      button:hover{background:rgba(60,70,90,.10)}
      button:focus-visible{outline:2px solid #3f8cff;outline-offset:1px}
      svg{width:22px;height:22px;display:block;overflow:visible}
      path{fill:none;stroke:#5b6170;stroke-width:2.3;stroke-linejoin:round}
      button:hover path{stroke:#3a3f4b}
      button.on path{fill:#f7b500;stroke:#d08f00}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', STAR_PATH);
    svg.append(path);
    btn.append(svg);
    root.append(css, btn);

    const key = favKey(item.url);
    const render = (on) => {
      btn.classList.toggle('on', on);
      const label = t(on ? 'favRemove' : 'favAdd');
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.setAttribute('aria-pressed', String(on));
    };
    chrome.storage.local.get({ favorites: [] }).then(({ favorites }) => render(isFav(favorites, key)));
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch.favorites) render(isFav(ch.favorites.newValue || [], key));
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();   // don't trigger the page's own click handlers on the title
      toggleFav(item);
    });
    return host;
  }

  // Put the star at the end of the title element (inside it, so ":last-child" selectors keep matching).
  function attachStar(el, item) {
    if (!el || el.querySelector('.kobi-star-host')) return;
    el.append(makeStar(item));
  }

  /* ---------- 1+2: popup windows ---------- */
  function startPopup(rule, opts) {
    const format = rule.format || '{title}';
    const isDoc = !rule.queryParam;   // stars and history are for documents, not searches
    const kind = kindFor(here);
    let wanted = '';
    let applying = false;
    let titleEl = null;
    let item = null;

    const readTitle = () => {
      if (rule.queryParam) {
        const m = fullyDecoded(here).match(new RegExp('[?&]' + rule.queryParam + '=([^&#]*)', 'i'));
        return m ? clean(m[1].replace(/\+/g, ' ')) : '';
      }
      for (const sel of rule.selectors || []) {
        let el = null;
        try { el = document.querySelector(sel); } catch { continue; }
        const text = clean(el && el.textContent);
        if (text) { titleEl = el; return text; }
      }
      return '';
    };
    const apply = () => {
      // keep a "keep first" 📌 prefix if the tab has one (avoids the two scripts fighting over the title)
      const want = document.title.startsWith('📌 ') ? '📌 ' + wanted : wanted;
      if (!opts.titleEnabled || !wanted || document.title === want) return;
      applying = true;
      document.title = want;
      applying = false;
    };
    const tryFind = () => {
      const found = readTitle();
      if (!found) return;
      wanted = format.replace('{title}', found);
      apply();
      if (isDoc) {
        item = { url: here, title: found, kind };
        if (opts.favEnabled) attachStar(titleEl, item);
        remember(item);
      }
    };
    // keep the star in place if the page re-renders its header
    const keepStar = () => {
      if (!item || !opts.favEnabled || (titleEl && titleEl.isConnected && titleEl.querySelector('.kobi-star-host'))) return;
      readTitle();
      attachStar(titleEl, item);
    };
    watch(() => { if (wanted) { apply(); keepStar(); } else tryFind(); }, () => applying);
  }

  /* ---------- 3: documents opened inside a page ---------- */
  function startInPage(rule, opts) {
    const scan = () => {
      for (const wrap of document.querySelectorAll(rule.container)) {
        let el = null;
        let text = '';
        for (const sel of rule.selectors || []) {
          try { el = wrap.querySelector(sel); } catch { el = null; }
          text = clean(el && el.textContent);
          if (text) break;
        }
        if (!text) continue;   // still loading, or a list view

        const scope = (rule.scope && wrap.closest(rule.scope)) || wrap;
        const src = [...scope.querySelectorAll('script')].map((s) => s.textContent).join('\n');
        const vals = {};
        let ok = true;
        for (const [name, re] of Object.entries(rule.extract || {})) {
          let m = null;
          try { m = src.match(new RegExp(re, 'i')); } catch { m = null; }
          if (!m) { ok = false; break; }
          vals[name] = m[1];
        }
        if (!ok) continue;

        const inner = (rule.inner || '').replace(/\{(\w+)\}/g, (_, k) => vals[k] ?? '');
        const url = (rule.template || '{inner}').replace('{inner}', encodeURIComponent(inner));
        if (wrap.__kobiDoc === url && wrap.querySelector('.kobi-star-host')) continue;   // already handled
        wrap.__kobiDoc = url;
        wrap.querySelectorAll('.kobi-star-host').forEach((h) => h.remove());

        const item = { url, title: text, kind: kindFor(url) };
        remember(item);
        if (opts.favEnabled) attachStar(el, item);
      }
    };
    watch(scan, () => false);
  }

  /* ---------- page watching ---------- */
  function watch(run, busy) {
    let queued = false;
    const observer = new MutationObserver(() => {
      if (busy() || queued) return;
      queued = true;
      setTimeout(() => { queued = false; run(); }, 80);   // not rAF: it pauses in background tabs
    });
    const begin = () => {
      run();
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    };
    if (document.documentElement) begin();
    else document.addEventListener('DOMContentLoaded', begin, { once: true });
  }

  chrome.storage.sync.get({ titleRules: [], inPageRules: [], titleEnabled: true, favEnabled: true }).then((o) => {
    titleRules = Array.isArray(o.titleRules) ? o.titleRules : [];
    const popupRule = titleRules.find((r) => matchesUrl(r.match, here));
    if (popupRule) { startPopup(popupRule, o); return; }
    const inPage = (o.inPageRules || []).find((r) => matchesUrl(r.match, here) && r.container);
    if (inPage) startInPage(inPage, o);
  });
})();
