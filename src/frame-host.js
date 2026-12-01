// AGY frame host: styles sidecar frames (Swarm and other plugin:// iframes)
// and harmonizes them with macOS typography + live wallpaper accent/tint tokens.
function agyFrameHost(bundle) {
  const VERSION = 2;
  const existing = window.__agyFrameHost;
  if (existing?.version === VERSION) return existing.update(bundle);
  existing?.dispose();
  try { window.__agyThemeHost?.dispose?.(); } catch {}
  try {
    const inline = document.documentElement.style;
    for (const name of [...inline]) {
      if (/^--(sw-|o2-|md-|m-|p-|n-|w-|agy-|nord\d)/.test(name)) inline.removeProperty(name);
    }
  } catch {}

  const STORE = 'agy-frame-theme';
  const read = () => {
    try { return JSON.parse(localStorage.getItem(STORE)) || null; } catch { return null; }
  };
  const save = (state) => {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch {}
  };

  let current = null;
  let answered = false;
  const fontsLoaded = new Set();
  let fontsPending = false;
  const features = new Map();

  const needsFonts = (theme) => (bundle.fonts || []).includes(theme) && !fontsLoaded.has(theme);
  const ask = () => {
    const fonts = needsFonts(current?.theme);
    if (fonts) fontsPending = true;
    try { window.parent.postMessage(fonts ? { type: 'agy-theme-query', fonts: true } : { type: 'agy-theme-query' }, '*'); } catch {}
  };

  function applyWallpaperMeta(meta) {
    const root = document.documentElement;
    if (!root) return;
    if (!meta) {
      root.removeAttribute('data-agy-surface-tint');
      root.removeAttribute('data-agy-battery-saver');
      return;
    }
    if (meta.surfaceTint) root.setAttribute('data-agy-surface-tint', meta.surfaceTint);
    root.toggleAttribute('data-agy-battery-saver', Boolean(meta.batterySaver));
    if (meta.accent) root.style.setProperty('--w-accent', meta.accent);
    if (meta.accentInk) root.style.setProperty('--w-accent-ink', meta.accentInk);
    if (meta.glassOpacity != null) root.style.setProperty('--w-glass-alpha', String(meta.glassOpacity));
    if (meta.glassBlur != null) root.style.setProperty('--w-glass-blur', `${meta.glassBlur}px`);
  }

  function apply() {
    const root = document.documentElement;
    if (!root) return;
    const theme = current?.theme;
    const css = (theme && bundle.frames[theme]) || '';
    let style = document.getElementById('agy-theme-css');
    if (current?.os === 'macos') root.setAttribute('data-agy-os', 'macos');
    else root.removeAttribute('data-agy-os');

    if (!css) {
      root.removeAttribute('data-agy-theme');
      root.removeAttribute('data-agy-seed');
      root.removeAttribute('data-agy-mode');
      style?.remove();
    } else {
      root.setAttribute('data-agy-theme', theme);
      if (current.seed) root.setAttribute('data-agy-seed', current.seed);
      else root.removeAttribute('data-agy-seed');
      root.setAttribute('data-agy-mode', current.mode === 'light' ? 'light' : 'dark');
      if (!style) {
        style = document.createElement('style');
        style.id = 'agy-theme-css';
      }
      if (style.textContent !== css) style.textContent = css;
      const parent = document.head || root;
      if (style.parentNode !== parent || style !== parent.lastElementChild) parent.appendChild(style);
      if (needsFonts(theme) && !fontsPending) ask();
    }

    applyWallpaperMeta(current?.wallpaperMeta || null);

    for (const [name, feature] of features) {
      if (name !== theme) { feature.dispose(); features.delete(name); }
    }
    const start = theme && !features.has(theme) && FEATURES[theme];
    if (start) {
      try { features.set(theme, start()); } catch {}
    }
    if (css) root.style.setProperty('--agy-frame-theme', `${theme} ${current.seed ?? '-'} ${current.mode}`);
    else root.style.removeProperty('--agy-frame-theme');
    window.dispatchEvent(new Event('theme-change'));
  }

  function onMessage(e) {
    const d = e.data;
    if (!d || e.source !== window.parent || e.source === window) return;
    if (d.type === 'agy-theme-change') {
      answered = true;
      const next = {
        theme: typeof d.theme === 'string' ? d.theme : null,
        seed: typeof d.seed === 'string' ? d.seed : null,
        mode: d.mode === 'light' ? 'light' : 'dark',
        os: d.os === 'macos' ? 'macos' : 'other',
        wallpaperMeta: d.wallpaperMeta || null,
      };
      current = next;
      save(current);
      apply();
    } else if (d.type === 'agy-theme-fonts' && Array.isArray(d.fonts) && document.fonts) {
      fontsPending = false;
      if (fontsLoaded.has(d.theme)) return;
      fontsLoaded.add(d.theme);
      for (const f of d.fonts) {
        try {
          const face = new FontFace(f.family, f.buffer, { weight: f.weight, stretch: f.stretch, style: 'normal', display: 'swap' });
          document.fonts.add(face);
          face.load().catch(() => {});
        } catch {}
      }
    }
  }
  window.addEventListener('message', onMessage);

  // Decode literal \uXXXX escapes in Swarm posts
  const ESCAPE = /\\u([0-9a-fA-F]{4})/g;
  function decodeEscapes(node) {
    if (node.nodeType !== 1 || !node.textContent.includes('\\u')) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const clamps = new Set();
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const value = text.nodeValue;
      if (!value.includes('\\u') || text.parentElement?.closest('code, pre, script, style')) continue;
      const decoded = value.replace(ESCAPE, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      if (decoded === value) continue;
      text.nodeValue = decoded;
      const body = text.parentElement?.closest('.feed .msg-body');
      if (body) clamps.add(body);
    }
    for (const body of clamps) {
      const open = body.classList.contains('open');
      body.classList.add('clamped');
      body.classList.remove('open');
      const overflows = body.scrollHeight > body.clientHeight + 4;
      if (open) body.classList.add('open');
      body.classList.toggle('clamped', overflows);
      body.nextElementSibling?.classList.toggle('hidden', !overflows);
    }
  }
  const escapeObserver = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) decodeEscapes(node);
    }
  });
  function watchEscapes() {
    if (!document.body) return;
    decodeEscapes(document.body);
    escapeObserver.observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) watchEscapes();
  else document.addEventListener('DOMContentLoaded', watchEscapes, { once: true });

  function md3eFrame() {
    if (!customElements.get('md-loading-indicator')) {
      try { bundle.md3e?.(); } catch { return { dispose() {} }; }
      if (!customElements.get('md-loading-indicator')) return { dispose() {} };
    }
    const MORPH_MS = 650 * 3;
    let live = null, indicator = null, still = null, observer = null, timer = 0, mounted = false;
    const make = () => {
      const el = document.createElement('md-loading-indicator');
      el.className = 'agy-live';
      el.setAttribute('size', '24');
      el.setAttribute('progress', '1');
      el.setAttribute('aria-hidden', 'true');
      return el;
    };
    function sync() {
      if (!indicator) return;
      const busy = live.classList.contains('stale') || timer !== 0;
      if (busy) indicator.removeAttribute('progress');
      else if (indicator.getAttribute('progress') !== '1') indicator.setAttribute('progress', '1');
    }
    function onClass() {
      if (live.classList.contains('flash') && !timer) {
        timer = setTimeout(() => { timer = 0; sync(); }, MORPH_MS);
      }
      sync();
    }
    function mount() {
      if (mounted) return;
      live = document.getElementById('live');
      if (!live) return;
      mounted = true;
      indicator = make();
      live.prepend(indicator);
      const hint = document.querySelector('.empty-hint');
      if (hint) { still = make(); hint.prepend(still); }
      observer = new MutationObserver(onClass);
      observer.observe(live, { attributes: true, attributeFilter: ['class'] });
      sync();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
    else mount();
    return {
      dispose() {
        document.removeEventListener('DOMContentLoaded', mount);
        observer?.disconnect();
        clearTimeout(timer);
        indicator?.remove();
        still?.remove();
        mounted = true;
      },
    };
  }
  const FEATURES = { md3e: md3eFrame };

  function update(nextBundle) {
    bundle = nextBundle;
    apply();
    return api;
  }
  function dispose() {
    window.removeEventListener('message', onMessage);
    document.removeEventListener('DOMContentLoaded', watchEscapes);
    escapeObserver.disconnect();
    for (const feature of features.values()) feature.dispose();
    features.clear();
    document.getElementById('agy-theme-css')?.remove();
    const root = document.documentElement;
    root?.removeAttribute('data-agy-theme');
    root?.removeAttribute('data-agy-seed');
    root?.removeAttribute('data-agy-mode');
    root?.removeAttribute('data-agy-os');
    root?.removeAttribute('data-agy-surface-tint');
    root?.removeAttribute('data-agy-battery-saver');
    root?.style.removeProperty('--agy-frame-theme');
    delete window.__agyFrameHost;
    delete window.__agyFrameScript;
  }

  const api = { version: VERSION, update, dispose, get: () => current?.theme ?? null };
  window.__agyFrameHost = api;

  current = read();
  apply();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { if (window.__agyFrameHost === api) apply(); }, { once: true });
  }
  ask();
  for (const delay of [400, 1500, 4000]) setTimeout(() => { if (!answered && window.__agyFrameHost === api) ask(); }, delay);
  return api;
}

if (typeof module === 'object' && module.exports) module.exports = agyFrameHost;
