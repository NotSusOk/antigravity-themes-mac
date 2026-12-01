// AGY macOS-optimized theme host:
// - Applies themes + universal custom wallpaper engine + in-app Wallpaper Studio.
// - Fixes macOS invisible title-bar menu (smart traffic-light & fullscreen aware pill).
// - Uses `e.code` for macOS Option+Cmd shortcuts (immune to Option dead-key remapping):
//     ⌥⌘W / Ctrl+Shift+B   Open Wallpaper Studio
//     ⌥⌘T / Ctrl+Shift+F12 Cycle next theme
//     ⌥⌘B                  Toggle wallpaper backdrop focus mode
// - Skips Windows-only setTitleBarOverlay canvas probing on macOS.
function agyThemeHost(bundle) {
  const HOST_VERSION = 40;
  if (location.protocol === 'plugin:') return null;
  const existing = window.__agyThemeHost;
  if (existing?.version === HOST_VERSION) return existing.update(bundle);
  existing?.dispose();

  const IS_MAC = (() => {
    try {
      if (navigator.userAgentData?.platform) return /mac/i.test(navigator.userAgentData.platform);
      return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
    } catch {
      return false;
    }
  })();

  const COOKIE = 'agy-theme';
  const readChoice = () => {
    try {
      return (document.cookie.match(/(?:^|;\s*)agy-theme=([^;]+)/) || [])[1];
    } catch {
      return null;
    }
  };
  const saveChoice = (key) => {
    try {
      document.cookie = `${COOKIE}=${key}; Max-Age=31536000; Path=/; SameSite=Strict; Secure`;
    } catch {}
  };

  let options = new Map();
  let current = null;

  // ---- Wallpaper Engine & Studio --------------------------------------------
  const wallpaper = typeof agyWallpaperEngine === 'function'
    ? agyWallpaperEngine(bundle.wallpaper || {}, { onMetaChange: () => syncFrames() })
    : null;
  const studio = wallpaper && typeof agyWallpaperStudio === 'function'
    ? agyWallpaperStudio(wallpaper, {
        isMac: IS_MAC,
        onSelectWallpaperTheme: () => {
          if (current?.theme !== 'wallpaper' && options.has('wallpaper')) select('wallpaper');
        },
      })
    : null;

  // ---- Fonts ----------------------------------------------------------------
  const loadedFonts = new Set();
  const fontBytes = new Map();
  function fontBuffer(f) {
    let buffer = fontBytes.get(f.data);
    if (!buffer) {
      buffer = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)).buffer;
      fontBytes.set(f.data, buffer);
    }
    return buffer;
  }
  function ensureFonts() {
    for (const f of bundle.fonts?.[current.theme] ?? []) {
      const key = `${f.family}|${f.weight}|${f.stretch}`;
      if (loadedFonts.has(key) || !document.fonts) continue;
      loadedFonts.add(key);
      try {
        const face = new FontFace(f.family, fontBuffer(f), { weight: f.weight, stretch: f.stretch, style: 'normal', display: 'swap' });
        document.fonts.add(face);
        face.load().catch(() => {});
      } catch { /* fallback stack */ }
    }
  }

  // ---- Light / Dark sync ----------------------------------------------------
  function readMode() {
    const body = document.body;
    if (!body) return 'dark';
    const light = body.classList.contains('theme-light')
      || (body.classList.contains('theme-standalone') && !body.classList.contains('dark'));
    return light ? 'light' : 'dark';
  }
  function syncMode() {
    const root = document.documentElement;
    const mode = readMode();
    if (!root || root.getAttribute('data-agy-mode') === mode) return false;
    root.setAttribute('data-agy-mode', mode);
    return true;
  }
  const modeObserver = new MutationObserver(() => {
    watchMode();
    if (!syncMode()) return;
    wallpaper?.setContext({ theme: current?.theme, mode: currentMode() });
    announceTheme();
    syncFrames();
    if (!IS_MAC) {
      requestAnimationFrame(() => syncTitleBarOverlay());
      setTimeout(syncTitleBarOverlay, 300);
    }
  });
  const announceTheme = () => window.dispatchEvent(new Event('theme-change'));

  // ---- Sidecar frames (plugin:// Swarm, etc.) -------------------------------
  const APP_TOKENS = '--background --foreground --primary --primary-foreground --secondary --secondary-foreground --muted --muted-foreground --placeholder --sidebar --sidebar-secondary --sidebar-muted --content --card --card-border --border --accent --code-foreground --error --editor-font-family'.split(' ');
  const currentMode = () => document.documentElement?.getAttribute('data-agy-mode') || 'dark';
  const themeMessage = () => ({
    type: 'agy-theme-change',
    theme: current.theme,
    seed: current.seed ?? null,
    key: current.key,
    mode: currentMode(),
    os: IS_MAC ? 'macos' : 'other',
    wallpaperMeta: wallpaper?.getFrameMeta?.() || null,
  });
  function tokensMessage() {
    const cs = getComputedStyle(document.documentElement);
    const cssVariables = {};
    for (const name of APP_TOKENS) {
      const value = cs.getPropertyValue(name).trim();
      if (value) cssVariables[name] = value;
    }
    if (!cssVariables['--accent'] && cssVariables['--primary']) cssVariables['--accent'] = cssVariables['--primary'];
    return { type: 'theme-change', payload: { themeType: currentMode(), cssVariables } };
  }
  function syncFrames() {
    if (!document.documentElement || !current) return;
    const frames = document.querySelectorAll('iframe[src^="plugin:"]');
    if (!frames.length) return;
    const theme = themeMessage(), tokens = tokensMessage();
    for (const frame of frames) {
      try {
        frame.contentWindow?.postMessage(theme, '*');
        frame.contentWindow?.postMessage(tokens, '*');
      } catch { /* frame navigating */ }
    }
  }
  function onFrameMessage(e) {
    if (e.data?.type !== 'agy-theme-query' || !current) return;
    const frame = e.source;
    try {
      if (!frame || frame === window || frame.parent !== window) return;
      frame.postMessage(themeMessage(), '*');
      const fonts = e.data.fonts === true ? bundle.fonts?.[current.theme] : null;
      if (fonts?.length) {
        const copies = fonts.map((f) => ({ family: f.family, weight: f.weight, stretch: f.stretch, buffer: fontBuffer(f).slice(0) }));
        frame.postMessage({ type: 'agy-theme-fonts', theme: current.theme, fonts: copies }, '*', copies.map((f) => f.buffer));
      }
    } catch { /* frame detached */ }
  }

  let modeTarget = null;
  function watchMode() {
    const target = document.body ?? document.documentElement;
    if (!target || target === modeTarget) return;
    modeObserver.disconnect();
    modeTarget = target;
    if (target === document.body) modeObserver.observe(target, { attributes: true, attributeFilter: ['class'] });
    else modeObserver.observe(target, { childList: true });
  }

  function ensureBaseSheet() {
    const root = document.documentElement;
    if (!root) return;
    let baseEl = document.getElementById('agy-base-css');
    if (bundle.baseCss) {
      if (!baseEl) {
        baseEl = document.createElement('style');
        baseEl.id = 'agy-base-css';
      }
      if (baseEl.textContent !== bundle.baseCss) baseEl.textContent = bundle.baseCss;
      const parent = document.head || root;
      if (baseEl.parentNode !== parent) parent.appendChild(baseEl);
    }
  }

  function apply() {
    const root = document.documentElement;
    if (!root || !current) return;
    if (IS_MAC) root.setAttribute('data-agy-os', 'macos');
    else root.removeAttribute('data-agy-os');

    ensureFonts();
    watchMode();
    syncMode();
    ensureBaseSheet();

    if (current.theme === 'antigravity') {
      root.removeAttribute('data-agy-theme');
      root.removeAttribute('data-agy-seed');
      const style = document.getElementById('agy-theme-css');
      if (style) style.textContent = '';
    } else {
      root.setAttribute('data-agy-theme', current.theme);
      if (current.seed) root.setAttribute('data-agy-seed', current.seed);
      else root.removeAttribute('data-agy-seed');
      let style = document.getElementById('agy-theme-css');
      if (!style) {
        style = document.createElement('style');
        style.id = 'agy-theme-css';
      }
      const css = bundle.themes[current.theme] || '';
      if (style.textContent !== css) style.textContent = css;
      const parent = document.head || root;
      if (style.parentNode !== parent || style !== parent.lastElementChild) parent.appendChild(style);
    }

    wallpaper?.setContext({ theme: current.theme, mode: currentMode() });
    announceTheme();
    syncFrames();
    renderMenu();
    if (appMenuBuilt) buildAppMenu(false);
    if (current.theme !== 'md3e') closeAppMenu();
    requestAnimationFrame(() => {
      position();
      if (!IS_MAC) syncTitleBarOverlay();
    });
  }

  // Windows-only titleBarOverlay color bridge (skipped on macOS where traffic lights are native).
  let overlayCanvas = null;
  function cssHex(varName) {
    const probe = document.createElement('div');
    probe.style.color = `var(${varName})`;
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    overlayCanvas ??= document.createElement('canvas');
    overlayCanvas.width = overlayCanvas.height = 1;
    const ctx = overlayCanvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  }
  function syncTitleBarOverlay() {
    if (IS_MAC || !document.body || !window.electronNative?.setTitleBarOverlay) return;
    try {
      window.electronNative.setTitleBarOverlay({ color: cssHex('--sidebar'), symbolColor: cssHex('--foreground') });
    } catch {}
  }

  function select(key) {
    const next = options.get(key);
    if (!next) return;
    current = next;
    saveChoice(key);
    apply();
  }

  function update(nextBundle) {
    bundle = nextBundle;
    options = new Map(bundle.options.map((o) => [o.key, o]));
    if (nextBundle.wallpaper && wallpaper) {
      wallpaper.applyExternal({
        config: nextBundle.wallpaper.config,
        apiUrl: nextBundle.wallpaper.apiUrl,
        apiToken: nextBundle.wallpaper.apiToken,
      });
    }
    current = options.get(readChoice()) || options.get(current?.key) || options.get(bundle.default) || bundle.options[0];
    apply();
    return api;
  }

  // ---- Title bar Theme & Wallpaper menu (Shadow DOM) ------------------------
  let hostEl = null, shadow = null, trigger = null, menu = null, retry = 0;
  let appMenu = null, appTrigger = null;

  const PALETTE_SVG = '<svg class="pill-ico" viewBox="0 -960 960 960" aria-hidden="true"><path fill="currentColor" d="M480 -96Q401 -96 331 -126Q261 -156 208 -208Q156 -261 126 -331Q96 -401 96 -480Q96 -560 126 -630Q157 -699 210 -752Q264 -804 336 -834Q407 -864 488 -864Q566 -864 634 -837Q703 -810 754 -763Q805 -716 834 -653Q864 -590 864 -518Q864 -422 797 -355Q730 -288 634 -288H566Q558 -288 552 -283Q546 -278 546 -270Q546 -255 561 -245Q576 -235 576 -192Q576 -155 549 -126Q522 -96 480 -96ZM264 -444Q289 -444 306 -462Q324 -479 324 -504Q324 -529 306 -546Q289 -564 264 -564Q239 -564 222 -546Q204 -529 204 -504Q204 -479 222 -462Q239 -444 264 -444ZM384 -588Q409 -588 426 -606Q444 -623 444 -648Q444 -673 426 -690Q409 -708 384 -708Q359 -708 342 -690Q324 -673 324 -648Q324 -623 342 -606Q359 -588 384 -588ZM576 -588Q601 -588 618 -606Q636 -623 636 -648Q636 -673 618 -690Q601 -708 576 -708Q551 -708 534 -690Q516 -673 516 -648Q516 -623 534 -606Q551 -588 576 -588ZM696 -444Q721 -444 738 -462Q756 -479 756 -504Q756 -529 738 -546Q721 -564 696 -564Q671 -564 654 -546Q636 -529 636 -504Q636 -479 654 -462Q671 -444 696 -444Z"/></svg>';

  function mount() {
    if (hostEl || !document.body) return;
    hostEl = document.createElement('div');
    hostEl.id = 'agy-theme-switcher';
    hostEl.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483000;display:none;';
    shadow = hostEl.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", system-ui, sans-serif;
          font-size: 13px;
          -webkit-font-smoothing: antialiased;
        }
        button, [role="menuitemradio"], [role="menuitem"] { -webkit-app-region: no-drag; }
        .trigger {
          display: inline-flex; align-items: center; gap: 6px; padding: 0 9px; height: 26px;
          border: 0; border-radius: 7px;
          background: transparent; color: var(--muted-foreground, #b8c0cc);
          font: inherit; font-size: 12px; font-weight: 500; cursor: default;
          transition: background 120ms ease, color 120ms ease, border-color 120ms ease;
        }
        .trigger.mac-pill {
          border: 1px solid color-mix(in srgb, var(--foreground, #fff) 12%, transparent);
          background: color-mix(in srgb, var(--card, #1a1d24) 68%, transparent);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          color: var(--foreground, #eef2f7);
          border-radius: 999px;
          padding: 0 10px 0 8px;
        }
        .trigger.compact .pill-label { display: none; }
        .trigger.compact { padding: 0 7px; }
        .pill-ico { width: 14px; height: 14px; display: block; flex: none; opacity: 0.9; }
        .trigger:hover, .trigger[aria-expanded="true"] {
          background: color-mix(in srgb, var(--foreground, #eee) 12%, transparent);
          color: var(--foreground, #fff);
        }
        .menu {
          position: absolute; top: calc(100% + 6px); left: 0; min-width: 256px; padding: 6px;
          border: 1px solid color-mix(in srgb, var(--foreground, #fff) 15%, transparent);
          border-radius: 13px;
          background: color-mix(in srgb, var(--card, #181b22) 92%, #0c0e14);
          backdrop-filter: blur(22px) saturate(1.4);
          -webkit-backdrop-filter: blur(22px) saturate(1.4);
          color: var(--foreground, #eee);
          box-shadow: 0 18px 46px -12px rgb(0 0 0 / 0.72);
        }
        .menu[hidden] { display: none; }
        .menu-sep { height: 1px; margin: 5px 6px; background: color-mix(in srgb, var(--foreground, #fff) 10%, transparent); }
        [role="menuitemradio"], [role="menuitem"], .menu-sub-trigger {
          display: flex; align-items: center; gap: 10px; height: 32px; padding: 0 10px;
          border-radius: 8px; font: inherit; color: inherit; cursor: default; outline: none;
        }
        [role="menuitem"].studio-item {
          font-weight: 600;
          background: color-mix(in srgb, var(--w-accent, #7aa2f7) 16%, transparent);
          color: var(--foreground, #fff);
        }
        [role="menuitem"].studio-item:hover {
          background: color-mix(in srgb, var(--w-accent, #7aa2f7) 26%, transparent);
        }
        [role="menuitemradio"]:hover, [role="menuitemradio"]:focus-visible,
        [role="menuitem"]:hover, [role="menuitem"]:focus-visible,
        .menu-sub-trigger:hover, .menu-sub-wrapper:hover .menu-sub-trigger {
          background: color-mix(in srgb, var(--foreground, #eee) 10%, transparent);
        }
        .swatch { width: 12px; height: 12px; border-radius: 999px; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.24); flex: none; }
        .name { flex: 1; white-space: nowrap; }
        .trail { font-size: 11px; color: var(--muted-foreground, #94a3b8); font-family: "SF Mono", ui-monospace, Menlo, monospace; }
        .check { visibility: hidden; }
        [aria-checked="true"] .check { visibility: visible; }
        .chevron { color: var(--muted-foreground, #999); font-size: 13px; margin-left: auto; }
        .menu-sub-wrapper { position: relative; }
        .menu-sub-flyout {
          display: none; position: absolute; top: -6px; left: calc(100% + 4px); min-width: 174px; padding: 6px;
          border: 1px solid color-mix(in srgb, var(--foreground, #fff) 15%, transparent);
          border-radius: 12px;
          background: color-mix(in srgb, var(--card, #181b22) 94%, #0c0e14);
          backdrop-filter: blur(22px);
          -webkit-backdrop-filter: blur(22px);
          color: var(--foreground, #eee);
          box-shadow: 0 16px 40px -12px rgb(0 0 0 / 0.75);
        }
        .menu-sub-wrapper:hover .menu-sub-flyout { display: block; }
        .hint { padding: 6px 10px 2px; color: var(--muted-foreground, #94a3b8); font-size: 11px; }

        /* MD3E menu styling preserved */
        :host-context([data-agy-theme="md3e"]) .trigger:hover { background: var(--md-hover); color: var(--md-sys-color-on-surface); }
        :host-context([data-agy-theme="md3e"]) .trigger[aria-expanded="true"] {
          background: var(--md-sys-color-secondary-container); color: var(--md-sys-color-on-secondary-container);
        }
        :host-context([data-agy-theme="md3e"]) .menu {
          top: calc(100% + 4px); min-width: 264px; padding: 6px; border: 0; border-radius: 16px;
          background: var(--md-sys-color-surface-container-low); color: var(--md-sys-color-on-surface);
          box-shadow: var(--md-sys-elevation-level2);
        }
        .appmenu { display: none; min-width: 220px; }
        :host-context([data-agy-theme="md3e"][data-agy-appmenu]) .trigger,
        :host-context([data-agy-theme="md3e"][data-agy-appmenu]) .menu { display: none !important; }
        :host-context([data-agy-theme="md3e"][data-agy-appmenu]) .appmenu { display: block; }
        .appmenu-trigger {
          display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0;
          border-radius: 9999px; background: transparent; color: var(--md-sys-color-on-surface-variant);
          cursor: default; outline: none;
        }
        .appmenu-trigger:hover { background: var(--md-hover); color: var(--md-sys-color-on-surface); }
        .appmenu svg { display: block; width: 20px; height: 20px; fill: currentColor; }
      </style>
      <button class="trigger" aria-haspopup="menu" aria-expanded="false" title="Theme & Wallpaper (Right-click for Wallpaper Studio)">${PALETTE_SVG}<span class="pill-label">Theme</span></button>
      <div class="menu" role="menu" aria-label="Theme and Wallpaper" hidden></div>`;
    trigger = shadow.querySelector('.trigger');
    menu = shadow.querySelector('.menu');
    mountAppMenu();
    trigger.addEventListener('click', (e) => {
      if (e.shiftKey && studio) { studio.toggle(); return; }
      menu.hidden ? openMenu() : closeMenu();
    });
    trigger.addEventListener('contextmenu', (e) => {
      if (!studio) return;
      e.preventDefault();
      closeMenu();
      studio.toggle();
    });
    menu.addEventListener('click', (e) => {
      const action = e.target.closest('[data-action]');
      if (action) {
        const act = action.dataset.action;
        closeMenu();
        if (act === 'open-studio') studio?.open();
        else if (act === 'toggle-all') {
          const st = wallpaper?.getState();
          if (st) wallpaper.updateConfig({ applyToAllThemes: !st.config.applyToAllThemes });
        } else if (act === 'toggle-battery') {
          const st = wallpaper?.getState();
          if (st) wallpaper.updateConfig({ batterySaver: !st.config.batterySaver });
        } else if (act === 'sync-macos') {
          wallpaper?.importMacDesktop().then(() => {
            if (current?.theme !== 'wallpaper' && !wallpaper.getState().config.applyToAllThemes && options.has('wallpaper')) {
              select('wallpaper');
            }
          }).catch(() => studio?.open('media'));
        }
        return;
      }
      const item = e.target.closest('[role="menuitemradio"]');
      if (item) { select(item.dataset.key); closeMenu(); return; }
      const subTrig = e.target.closest('.menu-sub-trigger');
      if (subTrig) {
        const activeSeed = [...options.values()].find((o) => o.theme === 'md3e' && o.key === current?.key);
        select(activeSeed ? activeSeed.key : 'md3e-teal');
        closeMenu();
      }
    });
    menu.addEventListener('keydown', onMenuKey);
    document.body.appendChild(hostEl);
    renderMenu();
    if (appMenuBuilt) buildAppMenu(false);
    position();
  }

  function renderMenu() {
    if (!menu) return;
    menu.innerHTML = '';
    const wpState = wallpaper?.getState();

    // Wallpaper Studio quick entry at top
    if (studio) {
      const studioItem = document.createElement('div');
      studioItem.className = 'studio-item';
      studioItem.setAttribute('role', 'menuitem');
      studioItem.tabIndex = -1;
      studioItem.dataset.action = 'open-studio';
      studioItem.innerHTML = `<span class="swatch" style="background:linear-gradient(135deg,#60a5fa,#a855f7,#f43f5e)"></span><span class="name">Wallpaper Studio…</span><span class="trail">${IS_MAC ? '⌥⌘W' : 'Ctrl+Shift+B'}</span>`;
      menu.appendChild(studioItem);

      if (IS_MAC && wpState?.connected) {
        const macItem = document.createElement('div');
        macItem.setAttribute('role', 'menuitem');
        macItem.tabIndex = -1;
        macItem.dataset.action = 'sync-macos';
        macItem.innerHTML = `<span class="swatch" style="background:linear-gradient(135deg,#38bdf8,#6366f1)"></span><span class="name">Use Mac Desktop Wallpaper</span>`;
        menu.appendChild(macItem);
      }

      const sep1 = document.createElement('div');
      sep1.className = 'menu-sep';
      menu.appendChild(sep1);
    }

    // Standalone themes
    for (const o of options.values()) {
      if (o.theme === 'md3e') continue;
      const item = document.createElement('div');
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(o.key === current?.key));
      item.tabIndex = -1;
      item.dataset.key = o.key;
      item.innerHTML = '<span class="swatch"></span><span class="name"></span><span class="check">✓</span>';
      item.querySelector('.swatch').style.background = o.swatch || 'transparent';
      item.querySelector('.name').textContent = o.name;
      menu.appendChild(item);
    }

    // MD3E submenu
    const md3eOptions = [...options.values()].filter((o) => o.theme === 'md3e');
    if (md3eOptions.length) {
      const isMd3eActive = current?.theme === 'md3e';
      const subWrapper = document.createElement('div');
      subWrapper.className = 'menu-sub-wrapper';
      const subTrigger = document.createElement('div');
      subTrigger.className = 'menu-sub-trigger';
      subTrigger.setAttribute('role', 'button');
      subTrigger.tabIndex = -1;
      subTrigger.innerHTML = '<span class="swatch" style="background:#a5faf9"></span><span class="name">Material 3 Expressive</span><span class="check">✓</span><span class="chevron">›</span>';
      subTrigger.querySelector('.check').style.visibility = isMd3eActive ? 'visible' : 'hidden';
      subWrapper.appendChild(subTrigger);

      const flyout = document.createElement('div');
      flyout.className = 'menu-sub-flyout';
      flyout.setAttribute('role', 'menu');
      for (const o of md3eOptions) {
        const item = document.createElement('div');
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(o.key === current?.key));
        item.tabIndex = -1;
        item.dataset.key = o.key;
        item.innerHTML = '<span class="swatch"></span><span class="name"></span><span class="check">✓</span>';
        item.querySelector('.swatch').style.background = o.swatch || 'transparent';
        item.querySelector('.name').textContent = o.name;
        flyout.appendChild(item);
      }
      subWrapper.appendChild(flyout);
      menu.appendChild(subWrapper);
    }

    // Quick macOS toggles
    if (wpState) {
      const sep2 = document.createElement('div');
      sep2.className = 'menu-sep';
      menu.appendChild(sep2);

      const allItem = document.createElement('div');
      allItem.setAttribute('role', 'menuitem');
      allItem.setAttribute('aria-checked', String(wpState.config.applyToAllThemes));
      allItem.tabIndex = -1;
      allItem.dataset.action = 'toggle-all';
      allItem.innerHTML = `<span class="name">Wallpaper Behind All Themes</span><span class="check">✓</span>`;
      menu.appendChild(allItem);

      const batItem = document.createElement('div');
      batItem.setAttribute('role', 'menuitem');
      batItem.setAttribute('aria-checked', String(wpState.config.batterySaver));
      batItem.tabIndex = -1;
      batItem.dataset.action = 'toggle-battery';
      batItem.innerHTML = `<span class="name">Battery Saver (Low GPU)</span><span class="check">✓</span>`;
      menu.appendChild(batItem);
    }

    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = IS_MAC ? '⌥⌘T: next theme · ⌥⌘W: studio · ⌥⌘B: toggle bg' : 'Ctrl+Shift+F12: next theme · Ctrl+Shift+B: studio';
    menu.appendChild(hint);
  }

  // ---- MD3E app menu (only when Windows/Linux HTML menu bar exists) ---------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const GLYPHS = {
    menu: 'M180 -264Q165 -264 154 -274Q144 -285 144 -300Q144 -315 154 -326Q165 -336 180 -336H780Q795 -336 806 -326Q816 -315 816 -300Q816 -285 806 -274Q795 -264 780 -264ZM180 -444Q165 -444 154 -454Q144 -465 144 -480Q144 -495 154 -506Q165 -516 180 -516H780Q795 -516 806 -506Q816 -495 816 -480Q816 -465 806 -454Q795 -444 780 -444ZM180 -624Q165 -624 154 -634Q144 -645 144 -660Q144 -675 154 -686Q165 -696 180 -696H780Q795 -696 806 -686Q816 -675 816 -660Q816 -645 806 -634Q795 -624 780 -624Z',
    info: 'M516 -324V-492Q516 -507 506 -518Q495 -528 480 -528Q465 -528 454 -518Q444 -507 444 -492V-324Q444 -309 454 -298Q465 -288 480 -288Q495 -288 506 -298Q516 -309 516 -324ZM516 -636Q516 -651 506 -662Q495 -672 480 -672Q465 -672 454 -662Q444 -651 444 -636Q444 -621 454 -610Q465 -600 480 -600Q495 -600 506 -610Q516 -621 516 -636ZM480 -96Q401 -96 331 -126Q261 -156 208 -208Q156 -261 126 -331Q96 -401 96 -480Q96 -560 126 -630Q156 -699 208 -752Q261 -804 331 -834Q401 -864 480 -864Q560 -864 630 -834Q699 -804 752 -752Q804 -699 834 -629Q864 -560 864 -480Q864 -401 834 -331Q804 -261 752 -208Q699 -156 629 -126Q560 -96 480 -96ZM480 -168Q610 -168 701 -259Q792 -350 792 -480Q792 -610 701 -701Q610 -792 480 -792Q350 -792 259 -701Q168 -610 168 -480Q168 -350 259 -259Q350 -168 480 -168Z',
    workspaces: 'M240 -144Q180 -144 138 -186Q96 -228 96 -288Q96 -348 138 -390Q180 -432 240 -432Q300 -432 342 -390Q384 -348 384 -288Q384 -228 342 -186Q300 -144 240 -144ZM720 -144Q660 -144 618 -186Q576 -228 576 -288Q576 -348 618 -390Q660 -432 720 -432Q780 -432 822 -390Q864 -348 864 -288Q864 -228 822 -186Q780 -144 720 -144ZM480 -528Q420 -528 378 -570Q336 -612 336 -672Q336 -732 378 -774Q420 -816 480 -816Q540 -816 582 -774Q624 -732 624 -672Q624 -612 582 -570Q540 -528 480 -528Z',
    visibility: 'M480 -312Q550 -312 599 -361Q648 -410 648 -480Q648 -550 599 -599Q550 -648 480 -648Q410 -648 361 -599Q312 -550 312 -480Q312 -410 361 -361Q410 -312 480 -312ZM68 -445Q63 -453 61 -462Q59 -471 59 -480Q59 -489 61 -498Q63 -507 68 -515Q132 -629 241 -698Q350 -768 480 -768Q610 -768 719 -698Q828 -629 892 -515Q897 -507 899 -498Q901 -489 901 -480Q901 -471 899 -462Q897 -453 892 -445Q828 -331 719 -262Q610 -192 480 -192Q350 -192 241 -262Q132 -331 68 -445Z',
    select_window: 'M168 -96Q138 -96 117 -117Q96 -138 96 -168V-504Q96 -534 117 -555Q138 -576 168 -576H240V-792Q240 -822 261 -843Q282 -864 312 -864H792Q822 -864 843 -843Q864 -822 864 -792V-456Q864 -426 843 -405Q822 -384 792 -384H720V-168Q720 -138 699 -117Q678 -96 648 -96Z',
    palette: 'M480 -96Q401 -96 331 -126Q261 -156 208 -208Q156 -261 126 -331Q96 -401 96 -480Q96 -560 126 -630Q157 -699 210 -752Q264 -804 336 -834Q407 -864 488 -864Q566 -864 634 -837Q703 -810 754 -763Q805 -716 834 -653Q864 -590 864 -518Q864 -422 797 -355Q730 -288 634 -288H566Q558 -288 552 -283Q546 -278 546 -270Q546 -255 561 -245Q576 -235 576 -192Q576 -155 549 -126Q522 -96 480 -96Z',
  };
  const MENU_GLYPHS = { Workspace: 'workspaces', View: 'visibility', Window: 'select_window' };
  const INFO_COLORS = JSON.stringify({ disabledTextColor: 'var(--md-sys-color-on-surface-variant)' });
  let appMenus = [];
  let appMenuBuilt = false;

  function glyph(name, slot) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 -960 960 960');
    svg.setAttribute('aria-hidden', 'true');
    if (slot) svg.setAttribute('slot', slot);
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', GLYPHS[name]);
    svg.appendChild(p);
    return svg;
  }
  function menuItem(headline, attrs = {}) {
    const item = document.createElement('md-menu-item');
    item.setAttribute('headline', headline);
    for (const [name, value] of Object.entries(attrs)) {
      if (value != null && value !== false) item.setAttribute(name, value === true ? '' : String(value));
    }
    return item;
  }
  function submenu(label, children) {
    const sub = document.createElement('md-menu');
    sub.slot = 'submenu';
    sub.setAttribute('label', label);
    sub.append(...children);
    return sub;
  }

  function mountAppMenu() {
    // On macOS, Antigravity uses the native system menu bar, so keep our macOS pill trigger instead of hiding it.
    if (IS_MAC || !customElements.get('md-menu')) return;
    appMenu = document.createElement('md-menu');
    appMenu.className = 'appmenu';
    appMenu.setAttribute('label', 'Application menu');
    appTrigger = document.createElement('button');
    appTrigger.className = 'appmenu-trigger';
    appTrigger.slot = 'trigger';
    appTrigger.setAttribute('aria-label', 'Application menu');
    appTrigger.title = 'Menu';
    appTrigger.appendChild(glyph('menu'));
    appMenu.appendChild(appTrigger);
    appTrigger.addEventListener('click', () => buildAppMenu(false));
    appTrigger.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') buildAppMenu(false); });
    appMenu.addEventListener('select', onAppMenuSelect);
    shadow.appendChild(appMenu);
    document.documentElement.setAttribute('data-agy-appmenu', '');
  }

  function readAppMenus() {
    const bar = document.querySelector('[data-testid="title-menu-bar"]');
    const key = bar && Object.keys(bar).find((k) => k.startsWith('__reactFiber$'));
    const menus = [];
    for (let f = key ? bar[key].child : null; f; f = f.sibling) {
      const p = f.memoizedProps;
      if (typeof p?.title === 'string' && Array.isArray(p.options) && p.options.length) menus.push({ title: p.title, options: p.options });
    }
    return menus;
  }

  function buildAppMenu(force = false) {
    const forced = force === true;
    if (!appMenu || (!forced && appMenu.open)) return;
    if (appMenuBuilt && !forced) {
      for (const item of appMenu.querySelectorAll('md-menu-item[value^="theme:"]')) {
        item.selected = (item.getAttribute('value') === `theme:${current?.key}`);
      }
      return;
    }
    appMenus = readAppMenus();
    if (!appMenus.length && !forced) return;
    const items = appMenus.map((m, i) => {
      const top = menuItem(m.title);
      top.append(glyph(MENU_GLYPHS[m.title] || 'info', 'start'), submenu(m.title, m.options.map((o, j) => menuItem(String(o.label), {
        value: `app:${i}:${j}`,
        'trailing-text': typeof o.shortcut === 'string' && o.shortcut ? o.shortcut : null,
        disabled: !!o.nonSelectable,
        colors: o.nonSelectable ? INFO_COLORS : null,
      }))));
      return top;
    });
    const choices = document.createElement('md-menu-group');
    for (const o of options.values()) {
      if (o.theme === 'md3e') continue;
      choices.appendChild(menuItem(o.name, { value: `theme:${o.key}`, 'selection-mode': 'single', selected: o.key === current?.key, 'selected-icon': 'check' }));
    }
    const md3eItems = [...options.values()].filter((o) => o.theme === 'md3e').map((o) =>
      menuItem(o.name, { value: `theme:${o.key}`, 'selection-mode': 'single', selected: o.key === current?.key, 'selected-icon': 'check' }));
    if (md3eItems.length) {
      const md3eMenu = menuItem('Material 3 Expressive');
      md3eMenu.append(glyph('palette', 'start'), submenu('Material 3 Expressive', md3eItems));
      choices.appendChild(md3eMenu);
    }
    const actions = document.createElement('md-menu-group');
    actions.appendChild(menuItem('Wallpaper Studio…', { value: 'studio:open', 'trailing-text': 'Ctrl+Shift+B' }));
    actions.appendChild(menuItem('Next theme', { value: 'theme:next', 'trailing-text': 'Ctrl+Shift+F12' }));
    const theme = menuItem('Theme');
    theme.append(glyph('palette', 'start'), submenu('Theme', [choices, actions]));
    for (const el of [...appMenu.children]) if (el !== appTrigger) el.remove();
    appMenu.append(...items, theme);
    appMenuBuilt = true;
  }

  function onAppMenuSelect(e) {
    const [kind, a, b] = String(e.detail?.item?.value ?? '').split(':');
    e.preventDefault();
    closeAppMenu();
    if (kind === 'studio') studio?.open();
    else if (kind === 'theme') {
      if (a === 'next') cycleTheme();
      else select(a);
    } else if (kind === 'app') {
      try { appMenus[Number(a)]?.options[Number(b)]?.onClick?.(); } catch {}
    }
  }
  function closeAppMenu() {
    if (!appMenu?.open) return;
    if (typeof appMenu._requestClose === 'function') appMenu._requestClose(false);
    else appMenu.open = false;
  }

  // ---- Smart macOS + Cross-Platform Title Bar Anchoring ---------------------
  function position() {
    if (!hostEl) return;

    // 1. Windows/Linux MD3E app menu
    if (appMenu && !IS_MAC && current?.theme === 'md3e') {
      const bar = document.querySelector('[data-testid="title-menu-bar"]');
      if (bar) {
        const r = bar.getBoundingClientRect();
        hostEl.style.display = 'block';
        hostEl.style.transform = `translate(${Math.round(r.left + 22)}px, ${Math.round(r.top + (r.height - 32) / 2)}px)`;
        return;
      }
    }

    // 2. Windows/Linux HTML title menu bar
    const items = document.querySelectorAll('[data-testid="title-menu-bar-item"]');
    const last = items[items.length - 1];
    if (last) {
      const r = last.getBoundingClientRect();
      const prev = items[items.length - 2]?.getBoundingClientRect();
      const gap = prev ? Math.max(0, r.left - prev.right) : 2;
      const cs = getComputedStyle(last);
      trigger.classList.remove('mac-pill', 'compact');
      hostEl.style.display = 'block';
      hostEl.style.transform = `translate(${Math.round(r.right + gap)}px, ${Math.round(r.top)}px)`;
      trigger.style.height = `${r.height}px`;
      trigger.style.font = cs.font;
      trigger.style.letterSpacing = cs.letterSpacing;
      trigger.style.padding = cs.padding;
      trigger.style.borderRadius = cs.borderRadius;
      return;
    }

    // 3. macOS native title bar (traffic lights at x:12..72, y:12..24; no HTML menu bar)
    if (IS_MAC) {
      const vw = window.innerWidth || 1200;
      const isFullscreen = window.screen && window.innerWidth >= window.screen.width - 2 && window.innerHeight >= window.screen.height - 2;
      let leftEdge = isFullscreen ? 16 : 86; // safely clear macOS traffic lights
      let rightEdge = vw - 16;
      let barTop = 6;

      // Measure existing interactive controls inside the top 48px title bar band to avoid collisions
      const topControls = document.querySelectorAll('button, [role="button"], a[href]');
      for (const el of topControls) {
        if (el.closest('#agy-theme-switcher, #agy-wallpaper-studio')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.top < 0 || rect.bottom > 52) continue;
        if (rect.left < vw * 0.42) {
          leftEdge = Math.max(leftEdge, Math.round(rect.right + 10));
          barTop = Math.max(4, Math.round(rect.top + (rect.height - 26) / 2));
        } else if (rect.right > vw * 0.58) {
          rightEdge = Math.min(rightEdge, Math.round(rect.left - 10));
        }
      }

      const compact = rightEdge - leftEdge < 110 || vw < 720;
      trigger.classList.add('mac-pill');
      trigger.classList.toggle('compact', compact);
      trigger.style.height = '26px';
      trigger.style.font = '';
      trigger.style.letterSpacing = '';
      trigger.style.padding = '';
      trigger.style.borderRadius = '';

      const pillWidth = compact ? 30 : 82;
      const x = Math.min(Math.max(isFullscreen ? 14 : 84, leftEdge), Math.max(84, rightEdge - pillWidth));
      hostEl.style.display = 'block';
      hostEl.style.transform = `translate(${x}px, ${barTop}px)`;
      return;
    }

    hostEl.style.display = 'none';
    if (retry++ < 60) setTimeout(position, 500);
  }

  function openMenu() {
    renderMenu();
    position();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    (menu.querySelector('[aria-checked="true"]') || menu.querySelector('[role="menuitemradio"]'))?.focus();
  }
  function closeMenu() {
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }
  function onMenuKey(e) {
    const items = [...menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"]')];
    const i = items.indexOf(shadow.activeElement);
    if (e.key === 'ArrowDown') { items[(i + 1) % items.length]?.focus(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { items[(i - 1 + items.length) % items.length]?.focus(); e.preventDefault(); }
    else if (e.key === 'Enter' || e.key === ' ') { items[i]?.click(); e.preventDefault(); }
    else if (e.key === 'Escape') { closeMenu(); trigger.focus(); }
  }

  // ---- M3 ripple (only active in MD3E) --------------------------------------
  const RIPPLE_TARGETS = 'button, a[href], [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], [data-testid="conversation-row-sidebar"]';
  const PRESSED_OPACITY = 0.1;
  let rippleLayer = null;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  function startRipple(e) {
    if (!(bundle.ripple ?? []).includes(current?.theme) || e.button !== 0 || reducedMotion?.matches) return;
    if (hostEl && e.composedPath().includes(hostEl)) return;
    const target = e.target instanceof Element ? e.target.closest(RIPPLE_TARGETS) : null;
    if (!target || target.isContentEditable || target.matches('[role="menu"] [role^="menuitem"]') || target.closest('[role="menu"]')) return;
    const x = e.clientX, y = e.clientY, start = performance.now();
    let released = false, onRelease = null;
    const release = () => {
      released = true;
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      onRelease?.();
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    requestAnimationFrame(() => {
      if (!target.isConnected) return;
      const box = target.getBoundingClientRect();
      if (box.width < 8 || box.height < 8) return;
      const cs = getComputedStyle(target);
      if (!rippleLayer?.isConnected) {
        rippleLayer = document.createElement('div');
        rippleLayer.id = 'agy-ripple-layer';
        rippleLayer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147482000;contain:strict;';
        document.body.appendChild(rippleLayer);
      }
      const clip = document.createElement('div');
      clip.style.cssText = `position:absolute;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;border-radius:${cs.borderRadius};overflow:hidden;`;
      const endR = Math.hypot(box.width, box.height) / 2 + 16;
      const startScale = (Math.max(box.width, box.height) * 0.3) / endR;
      const cx = box.width / 2, cy = box.height / 2;
      const ink = document.createElement('div');
      ink.style.cssText = `position:absolute;left:${cx - endR}px;top:${cy - endR}px;width:${endR * 2}px;height:${endR * 2}px;border-radius:50%;background:${cs.color};opacity:0;`;
      clip.appendChild(ink);
      rippleLayer.appendChild(clip);
      ink.animate(
        [{ transform: `translate(${x - box.left - cx}px, ${y - box.top - cy}px) scale(${startScale})` }, { transform: 'none' }],
        { duration: 225, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' },
      );
      ink.animate([{ opacity: 0 }, { opacity: PRESSED_OPACITY }], { duration: 75, fill: 'forwards' });
      const fadeOut = () => {
        const wait = Math.max(0, 225 - (performance.now() - start));
        setTimeout(() => {
          ink.animate([{ opacity: PRESSED_OPACITY }, { opacity: 0 }], { duration: 150, fill: 'forwards' })
            .finished.finally(() => clip.remove());
          setTimeout(() => clip.remove(), 400);
        }, wait);
      };
      if (released) fadeOut();
      else onRelease = fadeOut;
    });
  }

  // ---- Global listeners & macOS keyboard shortcuts --------------------------
  function onPointerDown(e) {
    startRipple(e);
    if (hostEl && !e.composedPath().includes(hostEl)) closeMenu();
  }
  function cycleTheme() {
    const keys = [...options.keys()];
    select(keys[(keys.indexOf(current.key) + 1) % keys.length]);
  }
  function onKeyDown(e) {
    // Use e.code when Alt/Option is held on macOS (Option remaps e.key to †, ∑, ∫)
    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key === 'F12') {
      cycleTheme();
      e.preventDefault();
      return;
    }
    if (IS_MAC && e.metaKey && e.altKey && !e.ctrlKey && !e.shiftKey) {
      if (e.code === 'KeyT') { cycleTheme(); e.preventDefault(); return; }
      if (e.code === 'KeyW') { studio?.toggle(); e.preventDefault(); return; }
      if (e.code === 'KeyB') { wallpaper?.toggleSuspended(); e.preventDefault(); return; }
    }
    if (!IS_MAC && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'KeyB') {
      studio?.toggle();
      e.preventDefault();
    }
  }

  let posTimer = null;
  function schedulePosition() {
    clearTimeout(posTimer);
    posTimer = setTimeout(position, 90);
  }

  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('resize', schedulePosition);
  if (!IS_MAC) window.addEventListener('focus', syncTitleBarOverlay);
  document.fonts?.addEventListener('loadingdone', schedulePosition);
  window.addEventListener('message', onFrameMessage);

  // Periodically check title-bar layout changes (e.g. sidebar toggle on macOS)
  const layoutTimer = IS_MAC ? setInterval(() => { if (!document.hidden) position(); }, 2000) : null;

  // Feature modules (every theme gets them)
  const contextCard = typeof agyContextCard === 'function' ? agyContextCard() : null;
  const turnTokens = typeof agyTurnTokens === 'function' ? agyTurnTokens() : null;
  const loadingIndicator = typeof agyLoadingIndicator === 'function' ? agyLoadingIndicator() : null;
  const progressIndicators = typeof agyProgressIndicators === 'function' ? agyProgressIndicators() : null;
  const quotaRings = typeof agyQuotaRings === 'function' ? agyQuotaRings() : null;
  const codeTools = typeof agyCodeTools === 'function' ? agyCodeTools() : null;

  function dispose() {
    clearTimeout(posTimer);
    if (layoutTimer) clearInterval(layoutTimer);
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', schedulePosition);
    window.removeEventListener('focus', syncTitleBarOverlay);
    window.removeEventListener('message', onFrameMessage);
    document.fonts?.removeEventListener('loadingdone', schedulePosition);
    hostEl?.remove();
    document.documentElement?.removeAttribute('data-agy-appmenu');
    rippleLayer?.remove();
    studio?.dispose();
    wallpaper?.dispose();
    contextCard?.dispose();
    turnTokens?.dispose();
    loadingIndicator?.dispose();
    progressIndicators?.dispose();
    quotaRings?.dispose();
    codeTools?.dispose();
    document.getElementById('agy-theme-css')?.remove();
    document.getElementById('agy-base-css')?.remove();
    document.documentElement?.removeAttribute('data-agy-theme');
    document.documentElement?.removeAttribute('data-agy-seed');
    document.documentElement?.removeAttribute('data-agy-os');
    modeObserver.disconnect();
    document.documentElement?.removeAttribute('data-agy-mode');
    if (!IS_MAC) syncTitleBarOverlay();
    delete window.__agyThemeHost;
    delete window.agyTheme;
    delete window.__agyPageScript;
  }

  const api = {
    version: HOST_VERSION,
    isMac: IS_MAC,
    update,
    dispose,
    select,
    wallpaper,
    openStudio: (tab) => studio?.open(tab),
    closeStudio: () => studio?.close(),
    get: () => current?.key,
    options: () => bundle.options.map(({ key, name }) => ({ key, name })),
  };
  window.__agyThemeHost = api;
  window.agyTheme = api;

  update(bundle);
  if (!document.documentElement) {
    new MutationObserver((_, mo) => {
      if (document.documentElement) { mo.disconnect(); apply(); }
    }).observe(document, { childList: true });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { apply(); mount(); }, { once: true });
  } else {
    mount();
  }
  return api;
}

if (typeof module === 'object' && module.exports) module.exports = agyThemeHost;
