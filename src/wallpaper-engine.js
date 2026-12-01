// AGY GPU Wallpaper Engine: renders ANY background (images, HEIC-converted photos,
// GIFs, looping MP4/MOV/WebM videos, curated mesh presets, CSS gradients, or solid
// colors) on a single GPU-composited fixed layer (#agy-wallpaper-backdrop) behind
// Antigravity's UI. Zero `background-attachment: fixed` jank on Retina / 120Hz displays.
function agyWallpaperEngine(initial = {}, hooks = {}) {
  const PREFS_COOKIE = 'agy-wp-prefs';
  const presets = Array.isArray(initial.presets) ? initial.presets : [];
  let apiUrl = initial.apiUrl || null;
  let apiToken = initial.apiToken || null;

  const DEFAULT = {
    version: 1,
    kind: 'preset',
    preset: presets[0]?.id || 'sonoma-horizon',
    activeId: null,
    gradient: 'linear-gradient(135deg, #0f172a 0%, #312e81 50%, #701a75 100%)',
    color: '#0d1117',
    fit: 'cover',
    posX: 50,
    posY: 50,
    dim: 0.34,
    bgBlur: 0,
    brightness: 1.0,
    saturation: 1.08,
    vignette: 0.22,
    glassOpacity: 0.68,
    glassBlur: 18,
    surfaceTint: 'auto',
    accent: '#7aa2f7',
    accentAuto: true,
    applyToAllThemes: false,
    allThemesOpacity: 0.84,
    batterySaver: false,
    fullGlassCards: false,
    pauseVideoOnBlur: true,
    videoMuted: true,
    videoSpeed: 1.0,
    wallpapers: [],
  };

  function readCookiePrefs() {
    try {
      const m = document.cookie.match(/(?:^|;\s*)agy-wp-prefs=([^;]+)/);
      if (!m) return null;
      return JSON.parse(decodeURIComponent(m[1]));
    } catch {
      return null;
    }
  }

  function writeCookiePrefs(cfg) {
    try {
      const slim = {
        kind: (cfg.kind === 'image' || cfg.kind === 'video') ? undefined : cfg.kind,
        preset: cfg.preset,
        gradient: cfg.gradient,
        color: cfg.color,
        fit: cfg.fit,
        posX: cfg.posX,
        posY: cfg.posY,
        dim: cfg.dim,
        bgBlur: cfg.bgBlur,
        brightness: cfg.brightness,
        saturation: cfg.saturation,
        vignette: cfg.vignette,
        glassOpacity: cfg.glassOpacity,
        glassBlur: cfg.glassBlur,
        surfaceTint: cfg.surfaceTint,
        accent: cfg.accent,
        accentAuto: cfg.accentAuto,
        applyToAllThemes: cfg.applyToAllThemes,
        allThemesOpacity: cfg.allThemesOpacity,
        batterySaver: cfg.batterySaver,
        fullGlassCards: cfg.fullGlassCards,
        pauseVideoOnBlur: cfg.pauseVideoOnBlur,
        videoSpeed: cfg.videoSpeed,
      };
      const encoded = encodeURIComponent(JSON.stringify(slim));
      if (encoded.length < 3600) {
        document.cookie = `${PREFS_COOKIE}=${encoded}; Max-Age=31536000; Path=/; SameSite=Strict; Secure`;
      }
    } catch { /* ignore cookie quota errors */ }
  }

  // Prefer server-backed config when connected; fall back to cookie prefs offline.
  let config = {
    ...DEFAULT,
    ...(apiUrl ? {} : (readCookiePrefs() || {})),
    ...(initial.config && typeof initial.config === 'object' ? initial.config : {}),
  };

  let currentTheme = 'wallpaper';
  let currentMode = 'dark';
  let localObjectUrl = null;
  let localMediaKind = null;
  let localMediaName = null;
  let extractedAccent = null;
  let lastExtractedSrc = null;
  let backdropEl = null;
  let stageEl = null;
  let scrimEl = null;
  let vignetteEl = null;
  let activeMediaEl = null;
  let activeMediaKey = '';
  let saveTimer = null;
  let suspended = false;
  const listeners = new Set();

  function notify() {
    const snap = getState();
    for (const fn of listeners) {
      try { fn(snap); } catch { /* ignore listener errors */ }
    }
    hooks.onMetaChange?.(getFrameMeta());
  }

  function mediaUrlFor(entry) {
    if (!entry || !apiUrl || !apiToken) return null;
    return `${apiUrl}/media/${encodeURIComponent(entry.filename)}?token=${encodeURIComponent(apiToken)}`;
  }

  function activeEntry() {
    if (!config.activeId || !Array.isArray(config.wallpapers)) return null;
    return config.wallpapers.find((w) => w.id === config.activeId) || null;
  }

  function isWallpaperVisible() {
    if (suspended) return false;
    if (config.kind === 'none') return false;
    if (currentTheme === 'wallpaper') return true;
    return Boolean(config.applyToAllThemes);
  }

  function resolvedSurfaceTint() {
    if (config.surfaceTint === 'dark' || config.surfaceTint === 'light') return config.surfaceTint;
    if (config.kind === 'preset') {
      const p = presets.find((item) => item.id === config.preset);
      if (p?.surfaceTint && currentMode === p.surfaceTint) return p.surfaceTint;
    }
    return currentMode === 'light' ? 'light' : 'dark';
  }

  function contrastInk(hex) {
    const clean = String(hex || '#7aa2f7').replace('#', '');
    if (clean.length !== 6) return '#ffffff';
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luma > 0.62 ? '#0b0d12' : '#ffffff';
  }

  function resolvedAccent() {
    if (!config.accentAuto) return config.accent || '#7aa2f7';
    if ((config.kind === 'image' || config.kind === 'video') && extractedAccent) return extractedAccent;
    if (config.kind === 'preset') {
      const p = presets.find((item) => item.id === config.preset);
      if (p?.accent) return p.accent;
    }
    return config.accent || '#7aa2f7';
  }

  // Samples an image or video frame onto a 28x28 canvas to extract a harmonious vibrant accent.
  function sampleAccentFromMedia(el, srcKey) {
    if (!el || srcKey === lastExtractedSrc) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 28;
      canvas.height = 28;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(el, 0, 0, 28, 28);
      const data = ctx.getImageData(0, 0, 28, 28).data;
      let bestScore = -1;
      let best = [122, 162, 247];
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3];
        if (a < 180) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const sat = max === 0 ? 0 : (max - min) / max;
        const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        // Prefer vibrant mid-bright colors that read cleanly on dark/light glass
        if (luma < 0.14 || luma > 0.92) continue;
        const score = sat * 1.6 + (1 - Math.abs(luma - 0.58));
        if (score > bestScore) {
          bestScore = score;
          best = [r, g, b];
        }
      }
      // Gently lift luminance if too dark for dark glass UI
      const [r0, g0, b0] = best;
      const luma0 = (0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0) / 255;
      const lift = luma0 < 0.42 ? (0.48 - luma0) * 255 : 0;
      const r = Math.min(255, Math.round(r0 + lift));
      const g = Math.min(255, Math.round(g0 + lift));
      const b = Math.min(255, Math.round(b0 + lift));
      extractedAccent = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
      lastExtractedSrc = srcKey;
      applyTokens();
      notify();
    } catch {
      // Tainted canvas or unsupported codec: fall back to manual accent silently
    }
  }

  function ensureBackdrop() {
    if (!document.body) return false;
    if (backdropEl?.isConnected) return true;
    backdropEl = document.createElement('div');
    backdropEl.id = 'agy-wallpaper-backdrop';
    backdropEl.setAttribute('aria-hidden', 'true');
    backdropEl.innerHTML = '<div class="agy-wp-stage"></div><div class="agy-wp-scrim"></div><div class="agy-wp-vignette"></div>';
    stageEl = backdropEl.querySelector('.agy-wp-stage');
    scrimEl = backdropEl.querySelector('.agy-wp-scrim');
    vignetteEl = backdropEl.querySelector('.agy-wp-vignette');
    document.body.prepend(backdropEl);
    return true;
  }

  function applyTokens() {
    const root = document.documentElement;
    if (!root) return;
    const visible = isWallpaperVisible();
    const tint = resolvedSurfaceTint();
    const accent = resolvedAccent();
    const ink = contrastInk(accent);
    const glassBlur = config.batterySaver ? 0 : config.glassBlur;
    const cardBlur = config.batterySaver || !config.fullGlassCards ? 0 : Math.max(8, Math.round(config.glassBlur * 0.62));
    const isAllBackdrop = visible && currentTheme !== 'wallpaper' && Boolean(config.applyToAllThemes);

    root.toggleAttribute('data-agy-wallpaper-active', visible);
    root.toggleAttribute('data-agy-backdrop-all', isAllBackdrop);
    root.toggleAttribute('data-agy-battery-saver', Boolean(config.batterySaver));
    root.toggleAttribute('data-agy-full-glass', Boolean(config.fullGlassCards && !config.batterySaver));
    if (visible) root.setAttribute('data-agy-surface-tint', tint);
    else root.removeAttribute('data-agy-surface-tint');

    root.style.setProperty('--w-dim', String(config.dim));
    root.style.setProperty('--w-vignette', String(config.vignette));
    root.style.setProperty('--w-glass-alpha', String(config.glassOpacity));
    root.style.setProperty('--w-glass-blur', `${glassBlur}px`);
    root.style.setProperty('--w-card-blur', `${cardBlur}px`);
    root.style.setProperty('--w-all-themes-alpha', String(config.allThemesOpacity));
    root.style.setProperty('--w-accent', accent);
    root.style.setProperty('--w-accent-ink', ink);
  }

  function syncVideoPlayback() {
    if (!activeMediaEl || activeMediaEl.tagName !== 'VIDEO') return;
    activeMediaEl.muted = config.videoMuted !== false;
    activeMediaEl.playbackRate = Number(config.videoSpeed) || 1.0;
    const shouldPause = !isWallpaperVisible()
      || document.hidden
      || (config.pauseVideoOnBlur && !document.hasFocus());
    if (shouldPause) {
      if (!activeMediaEl.paused) activeMediaEl.pause();
    } else if (activeMediaEl.paused) {
      activeMediaEl.play().catch(() => {});
    }
  }

  function applyMediaStyles(el) {
    if (!el) return;
    const blur = Math.max(0, Number(config.bgBlur) || 0);
    const bright = Number(config.brightness) || 1;
    const sat = Number(config.saturation) || 1;
    // Slight overscan when blurred prevents soft dark/white edges around viewport borders.
    const overscan = blur > 0 ? 1 + Math.min(0.18, blur * 0.0045) : 1;
    el.style.objectFit = config.fit || 'cover';
    el.style.objectPosition = `${config.posX ?? 50}% ${config.posY ?? 50}%`;
    el.style.filter = `blur(${blur}px) brightness(${bright}) saturate(${sat})`;
    el.style.transform = overscan > 1 ? `scale(${overscan.toFixed(4)}) translateZ(0)` : 'translateZ(0)';
  }

  function renderBackdrop() {
    applyTokens();
    if (!ensureBackdrop()) return;

    const visible = isWallpaperVisible();
    backdropEl.hidden = !visible;
    if (!visible) {
      syncVideoPlayback();
      return;
    }

    const tint = resolvedSurfaceTint();
    const scrimRgb = tint === 'light' ? '248, 250, 252' : '7, 10, 16';
    scrimEl.style.background = `rgba(${scrimRgb}, ${config.dim})`;
    vignetteEl.style.opacity = String(config.vignette);
    vignetteEl.style.background = tint === 'light'
      ? 'radial-gradient(ellipse at center, transparent 42%, rgba(15, 23, 42, 0.22) 100%)'
      : 'radial-gradient(ellipse at center, transparent 42%, rgba(0, 0, 0, 0.72) 100%)';

    const blur = Math.max(0, Number(config.bgBlur) || 0);
    const bright = Number(config.brightness) || 1;
    const sat = Number(config.saturation) || 1;

    // Determine effective source
    let mediaKind = config.kind;
    let mediaUrl = null;
    if (localObjectUrl && (config.kind === 'image' || config.kind === 'video') && !apiUrl) {
      mediaKind = localMediaKind || config.kind;
      mediaUrl = localObjectUrl;
    } else if (config.kind === 'image' || config.kind === 'video') {
      const entry = activeEntry();
      if (entry) {
        mediaKind = entry.kind;
        mediaUrl = mediaUrlFor(entry) || localObjectUrl;
      }
    }

    if ((mediaKind === 'image' || mediaKind === 'video') && mediaUrl) {
      const key = `${mediaKind}:${mediaUrl}`;
      stageEl.style.background = '#090b10';
      stageEl.style.filter = '';
      if (activeMediaKey !== key) {
        activeMediaKey = key;
        stageEl.innerHTML = '';
        if (mediaKind === 'video') {
          const video = document.createElement('video');
          video.className = 'agy-wp-media';
          video.crossOrigin = 'anonymous';
          video.autoplay = true;
          video.loop = true;
          video.muted = config.videoMuted !== false;
          video.playsInline = true;
          video.preload = 'auto';
          video.src = mediaUrl;
          video.addEventListener('loadeddata', () => {
            video.classList.add('loaded');
            if (config.accentAuto) sampleAccentFromMedia(video, key);
            syncVideoPlayback();
          }, { once: true });
          activeMediaEl = video;
          stageEl.appendChild(video);
        } else {
          const img = document.createElement('img');
          img.className = 'agy-wp-media';
          img.crossOrigin = 'anonymous';
          img.decoding = 'async';
          img.alt = '';
          img.src = mediaUrl;
          img.addEventListener('load', () => {
            img.classList.add('loaded');
            if (config.accentAuto) sampleAccentFromMedia(img, key);
          }, { once: true });
          activeMediaEl = img;
          stageEl.appendChild(img);
        }
      }
      applyMediaStyles(activeMediaEl);
      syncVideoPlayback();
      return;
    }

    // Pure CSS layers: preset, gradient, or solid color (zero network, instant GPU paint)
    if (activeMediaEl) {
      if (activeMediaEl.tagName === 'VIDEO') {
        try { activeMediaEl.pause(); } catch {}
      }
      activeMediaEl = null;
      activeMediaKey = '';
      stageEl.innerHTML = '';
    }

    if (config.kind === 'color') {
      stageEl.style.background = config.color || '#0d1117';
    } else if (config.kind === 'gradient') {
      stageEl.style.background = config.gradient || DEFAULT.gradient;
    } else {
      const preset = presets.find((p) => p.id === config.preset) || presets[0];
      stageEl.style.background = preset?.css || DEFAULT.gradient;
    }
    const overscan = blur > 0 ? 1 + Math.min(0.18, blur * 0.0045) : 1;
    stageEl.style.filter = blur > 0 || bright !== 1 || sat !== 1
      ? `blur(${blur}px) brightness(${bright}) saturate(${sat})`
      : '';
    stageEl.style.transform = overscan > 1 ? `scale(${overscan.toFixed(4)}) translateZ(0)` : 'translateZ(0)';
  }

  async function apiFetch(pathname, options = {}) {
    if (!apiUrl || !apiToken) throw new Error('Background service not connected');
    const headers = { 'X-Agy-Token': apiToken, ...(options.headers || {}) };
    const res = await fetch(`${apiUrl}${pathname}`, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function persistConfigDebounced() {
    writeCookiePrefs(config);
    if (!apiUrl || !apiToken) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const payload = { ...config };
      delete payload.wallpapers;
      apiFetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    }, 160);
  }

  function updateConfig(partial, { persist = true } = {}) {
    config = { ...config, ...partial };
    renderBackdrop();
    notify();
    if (persist) persistConfigDebounced();
  }

  function applyExternal({ config: nextCfg, apiUrl: nextUrl, apiToken: nextToken } = {}) {
    if (nextUrl) apiUrl = nextUrl;
    if (nextToken) apiToken = nextToken;
    if (nextCfg && typeof nextCfg === 'object') {
      config = { ...DEFAULT, ...nextCfg };
      writeCookiePrefs(config);
    }
    renderBackdrop();
    notify();
  }

  async function uploadFile(file) {
    if (!file) throw new Error('No file provided');
    if (apiUrl && apiToken) {
      const params = new URLSearchParams({ name: file.name || 'wallpaper.png', mime: file.type || '' });
      const data = await apiFetch(`/api/upload?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      if (data.config) {
        config = { ...DEFAULT, ...data.config };
        writeCookiePrefs(config);
        renderBackdrop();
        notify();
      }
      return data;
    }
    // Offline/one-shot fallback: render immediately via ObjectURL
    if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
    localObjectUrl = URL.createObjectURL(file);
    localMediaKind = file.type?.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(file.name || '') ? 'video' : 'image';
    localMediaName = file.name || 'Local Media';
    config = { ...config, kind: localMediaKind, activeId: null };
    renderBackdrop();
    notify();
    return { offline: true, entry: { name: localMediaName, kind: localMediaKind } };
  }

  async function importUrl(url) {
    const data = await apiFetch('/api/import-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    if (data.config) {
      config = { ...DEFAULT, ...data.config };
      renderBackdrop();
      notify();
    }
    return data;
  }

  async function importMacDesktop() {
    const data = await apiFetch('/api/import-macos', { method: 'POST' });
    if (data.config) {
      config = { ...DEFAULT, ...data.config };
      renderBackdrop();
      notify();
    }
    return data;
  }

  async function deleteWallpaper(id) {
    const data = await apiFetch(`/api/wallpapers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (data.config) {
      config = { ...DEFAULT, ...data.config };
      renderBackdrop();
      notify();
    }
    return data;
  }

  function selectSaved(id) {
    const entry = (config.wallpapers || []).find((w) => w.id === id);
    if (!entry) return;
    updateConfig({ kind: entry.kind, activeId: entry.id });
  }

  function selectPreset(presetId) {
    if (!presets.some((p) => p.id === presetId)) return;
    updateConfig({ kind: 'preset', preset: presetId });
  }

  function toggleSuspended() {
    suspended = !suspended;
    renderBackdrop();
    notify();
    return !suspended;
  }

  function setContext({ theme, mode } = {}) {
    if (typeof theme === 'string') currentTheme = theme;
    if (typeof mode === 'string') currentMode = mode;
    renderBackdrop();
    notify();
  }

  function getFrameMeta() {
    return {
      active: isWallpaperVisible(),
      accent: resolvedAccent(),
      accentInk: contrastInk(resolvedAccent()),
      surfaceTint: resolvedSurfaceTint(),
      glassOpacity: config.glassOpacity,
      glassBlur: config.batterySaver ? 0 : config.glassBlur,
      batterySaver: Boolean(config.batterySaver),
    };
  }

  function getSummary() {
    const entry = activeEntry();
    return {
      kind: config.kind,
      preset: config.preset,
      activeName: entry?.name || localMediaName || config.preset || config.kind,
      applyToAllThemes: Boolean(config.applyToAllThemes),
      batterySaver: Boolean(config.batterySaver),
      connected: Boolean(apiUrl && apiToken),
    };
  }

  function getState() {
    return {
      config: { ...config, wallpapers: [...(config.wallpapers || [])] },
      presets,
      connected: Boolean(apiUrl && apiToken),
      suspended,
      currentTheme,
      currentMode,
      resolvedAccent: resolvedAccent(),
      resolvedTint: resolvedSurfaceTint(),
      mediaUrlFor,
    };
  }

  function onVisibilityOrFocus() {
    syncVideoPlayback();
  }
  document.addEventListener('visibilitychange', onVisibilityOrFocus);
  window.addEventListener('focus', onVisibilityOrFocus);
  window.addEventListener('blur', onVisibilityOrFocus);

  function dispose() {
    clearTimeout(saveTimer);
    document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    window.removeEventListener('focus', onVisibilityOrFocus);
    window.removeEventListener('blur', onVisibilityOrFocus);
    if (localObjectUrl) {
      URL.revokeObjectURL(localObjectUrl);
      localObjectUrl = null;
    }
    backdropEl?.remove();
    backdropEl = null;
    const root = document.documentElement;
    if (root) {
      root.removeAttribute('data-agy-wallpaper-active');
      root.removeAttribute('data-agy-backdrop-all');
      root.removeAttribute('data-agy-battery-saver');
      root.removeAttribute('data-agy-full-glass');
      root.removeAttribute('data-agy-surface-tint');
    }
    listeners.clear();
  }

  return {
    render: renderBackdrop,
    setContext,
    updateConfig,
    applyExternal,
    uploadFile,
    importUrl,
    importMacDesktop,
    deleteWallpaper,
    selectSaved,
    selectPreset,
    toggleSuspended,
    getState,
    getSummary,
    getFrameMeta,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose,
  };
}

if (typeof module === 'object' && module.exports) module.exports = agyWallpaperEngine;
