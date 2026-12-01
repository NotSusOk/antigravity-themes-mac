// AGY Wallpaper Studio: a native macOS-styled translucent control sheet inside
// Shadow DOM. Lets users pick ANY background — drag & drop images/HEIC/GIF/MP4/MOV,
// paste from clipboard (⌘V), sync macOS Desktop wallpaper in 1 click, import URLs,
// choose Studio mesh presets, build custom CSS gradients/colors, and tune glass &
// Apple Silicon GPU settings in real time.
function agyWallpaperStudio(engine, { onSelectWallpaperTheme = () => {}, isMac = true } = {}) {
  let host = null;
  let shadow = null;
  let isOpen = false;
  let activeTab = 'media'; // 'media' | 'presets' | 'tuning'
  let toastTimer = null;
  let unsub = null;

  const SHORTCUT = isMac ? '⌥⌘W' : 'Ctrl+Shift+B';
  const PASTE_KEY = isMac ? '⌘V' : 'Ctrl+V';

  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const fmtSize = (b) => {
    if (!b) return '';
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(b / 1024))} KB`;
  };

  function showToast(msg, kind = 'info') {
    const el = shadow?.querySelector('.toast');
    if (!el) return;
    el.textContent = msg;
    el.dataset.kind = kind;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
  }

  function ensureWallpaperVisible() {
    const st = engine.getState();
    if (st.currentTheme !== 'wallpaper' && !st.config.applyToAllThemes) {
      onSelectWallpaperTheme();
    }
  }

  async function handleFiles(fileList) {
    const file = fileList?.[0];
    if (!file) return;
    showToast(`Importing ${file.name}…`);
    try {
      const res = await engine.uploadFile(file);
      ensureWallpaperVisible();
      if (res.offline) {
        showToast(`Applied ${file.name} (live session — run "agtm install" to persist across restarts)`);
      } else {
        showToast(`Applied ${res.entry?.name || file.name}${res.optimizedNote ? ` (${res.optimizedNote})` : ''}`, 'ok');
      }
    } catch (err) {
      showToast(err.message || 'Could not import file', 'err');
    }
  }

  function mount() {
    if (host || !document.body) return;
    host = document.createElement('div');
    host.id = 'agy-wallpaper-studio';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483500;display:none;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif;
          font-size: 13px;
          color: #f4f6fb;
          -webkit-font-smoothing: antialiased;
        }
        * { box-sizing: border-box; }
        .backdrop {
          position: fixed; inset: 0; display: flex; justify-content: flex-end; align-items: stretch;
          padding: 14px; background: rgba(4, 6, 12, 0.36);
        }
        .sheet {
          position: relative; width: 410px; max-width: calc(100vw - 28px);
          display: flex; flex-direction: column; overflow: hidden;
          border-radius: 18px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: rgba(16, 19, 27, 0.84);
          backdrop-filter: blur(28px) saturate(1.5);
          -webkit-backdrop-filter: blur(28px) saturate(1.5);
          box-shadow: 0 28px 80px -16px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.12);
          color: #f4f6fb;
          animation: slideIn 180ms cubic-bezier(0.2, 0.9, 0.25, 1);
        }
        @keyframes slideIn {
          from { opacity: 0; transform: translateX(18px) scale(0.985); }
          to { opacity: 1; transform: none; }
        }
        .head {
          display: flex; align-items: center; gap: 10px;
          padding: 15px 16px 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.09);
        }
        .head-title { font-size: 15px; font-weight: 600; letter-spacing: -0.015em; }
        .head-sub { font-size: 11px; color: rgba(226, 232, 240, 0.65); margin-top: 1px; }
        .head-spacer { flex: 1; }
        .kbd {
          font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 10.5px;
          padding: 2px 6px; border-radius: 6px;
          background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.12);
          color: rgba(226, 232, 240, 0.75);
        }
        .close-btn {
          width: 28px; height: 28px; border-radius: 8px; border: 0;
          background: rgba(255, 255, 255, 0.07); color: #e2e8f0;
          display: grid; place-items: center; cursor: pointer; font-size: 15px;
          transition: background 120ms ease;
        }
        .close-btn:hover { background: rgba(255, 255, 255, 0.15); }

        .tabs {
          display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;
          margin: 12px 16px 0; padding: 3px; border-radius: 10px;
          background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.08);
        }
        .tab {
          height: 28px; border: 0; border-radius: 7px; background: transparent;
          color: rgba(226, 232, 240, 0.72); font: inherit; font-size: 12px; font-weight: 500;
          cursor: pointer; transition: background 120ms ease, color 120ms ease;
        }
        .tab:hover { color: #fff; }
        .tab[aria-selected="true"] {
          background: rgba(255, 255, 255, 0.16); color: #fff;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
        }

        .body {
          flex: 1; overflow-y: auto; padding: 14px 16px 20px;
          display: flex; flex-direction: column; gap: 14px;
        }
        .body::-webkit-scrollbar { width: 6px; }
        .body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.18); border-radius: 99px; }

        .section-label {
          font-size: 10.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
          color: rgba(203, 213, 225, 0.65); margin-bottom: 6px;
        }
        .card {
          padding: 12px; border-radius: 12px;
          background: rgba(255, 255, 255, 0.05);
          border: 1px solid rgba(255, 255, 255, 0.09);
        }
        .dropzone {
          border: 1.5px dashed rgba(255, 255, 255, 0.24); border-radius: 14px;
          padding: 18px 14px; text-align: center; cursor: pointer;
          background: rgba(255, 255, 255, 0.03);
          transition: border-color 140ms ease, background 140ms ease;
        }
        .dropzone:hover, .dropzone.dragover {
          border-color: var(--w-accent, #7aa2f7);
          background: rgba(122, 162, 247, 0.12);
        }
        .drop-title { font-weight: 600; font-size: 13px; color: #fff; }
        .drop-sub { font-size: 11.5px; color: rgba(203, 213, 225, 0.72); margin-top: 4px; line-height: 1.4; }

        .row-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 10px; }
        .btn {
          height: 32px; padding: 0 12px; border-radius: 9px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(255, 255, 255, 0.09); color: #f8fafc;
          font: inherit; font-size: 12px; font-weight: 500; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center; gap: 6px;
          transition: background 120ms ease, border-color 120ms ease;
        }
        .btn:hover { background: rgba(255, 255, 255, 0.16); border-color: rgba(255, 255, 255, 0.24); }
        .btn.primary {
          background: var(--w-accent, #7aa2f7); color: var(--w-accent-ink, #0b0d12); border-color: transparent;
          font-weight: 600;
        }
        .btn.primary:hover { filter: brightness(1.08); }
        .btn:disabled { opacity: 0.45; cursor: not-allowed; }

        .url-row { display: flex; gap: 6px; }
        .input {
          flex: 1; height: 32px; padding: 0 10px; border-radius: 9px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(8, 10, 16, 0.55); color: #f8fafc;
          font: inherit; font-size: 12px; outline: none;
        }
        .input:focus { border-color: var(--w-accent, #7aa2f7); }
        .input.mono { font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 11.5px; }

        .library-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
        .thumb {
          position: relative; aspect-ratio: 16 / 10; border-radius: 10px; overflow: hidden;
          border: 1.5px solid rgba(255, 255, 255, 0.12); background: #0c0f17; cursor: pointer;
          transition: border-color 120ms ease, transform 120ms ease;
        }
        .thumb:hover { border-color: rgba(255, 255, 255, 0.35); transform: translateY(-1px); }
        .thumb.active { border-color: var(--w-accent, #7aa2f7); box-shadow: 0 0 0 2px color-mix(in srgb, var(--w-accent, #7aa2f7) 35%, transparent); }
        .thumb img, .thumb video { width: 100%; height: 100%; object-fit: cover; display: block; }
        .thumb-label {
          position: absolute; inset: auto 0 0 0; padding: 14px 7px 5px;
          background: linear-gradient(transparent, rgba(0, 0, 0, 0.82));
          font-size: 11px; color: #f8fafc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        }
        .thumb-badge {
          position: absolute; top: 5px; left: 5px; padding: 1px 5px; border-radius: 5px;
          background: rgba(0, 0, 0, 0.65); font-size: 9.5px; font-weight: 600; text-transform: uppercase;
        }
        .thumb-del {
          position: absolute; top: 5px; right: 5px; width: 20px; height: 20px; border-radius: 999px;
          border: 0; background: rgba(0, 0, 0, 0.72); color: #fff; font-size: 12px; cursor: pointer;
          opacity: 0; transition: opacity 120ms ease, background 120ms ease;
        }
        .thumb:hover .thumb-del { opacity: 1; }
        .thumb-del:hover { background: #ef4444; }

        .preset-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
        .preset-card {
          height: 62px; border-radius: 11px; padding: 8px 10px; cursor: pointer;
          border: 1.5px solid rgba(255, 255, 255, 0.14);
          display: flex; flex-direction: column; justify-content: flex-end; align-items: flex-start;
          text-align: left; position: relative; overflow: hidden;
          transition: border-color 120ms ease, transform 120ms ease;
        }
        .preset-card:hover { transform: translateY(-1px); border-color: rgba(255, 255, 255, 0.38); }
        .preset-card.active { border-color: var(--w-accent, #7aa2f7); box-shadow: 0 0 0 2px color-mix(in srgb, var(--w-accent, #7aa2f7) 35%, transparent); }
        .preset-name {
          font-size: 11.5px; font-weight: 600; color: #fff;
          text-shadow: 0 1px 6px rgba(0, 0, 0, 0.8);
        }

        .control { display: flex; flex-direction: column; gap: 5px; }
        .control-head { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
        .control-val {
          font-family: "SF Mono", ui-monospace, Menlo, monospace; font-size: 11px;
          color: rgba(203, 213, 225, 0.78);
        }
        input[type="range"] {
          width: 100%; accent-color: var(--w-accent, #7aa2f7); cursor: pointer; height: 4px;
        }

        .seg { display: flex; gap: 4px; padding: 3px; border-radius: 9px; background: rgba(255, 255, 255, 0.06); }
        .seg button {
          flex: 1; height: 26px; border: 0; border-radius: 6px; background: transparent;
          color: rgba(226, 232, 240, 0.72); font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer;
        }
        .seg button.active { background: rgba(255, 255, 255, 0.18); color: #fff; }

        .toggle-row {
          display: flex; align-items: center; justify-content: space-between; gap: 12px;
          padding: 6px 0;
        }
        .toggle-row + .toggle-row { border-top: 1px solid rgba(255, 255, 255, 0.07); }
        .toggle-title { font-size: 12.5px; font-weight: 500; }
        .toggle-desc { font-size: 11px; color: rgba(203, 213, 225, 0.64); margin-top: 1px; }
        .switch {
          position: relative; width: 34px; height: 20px; border-radius: 999px; border: 0;
          background: rgba(255, 255, 255, 0.16); cursor: pointer; flex: none;
          transition: background 140ms ease;
        }
        .switch::after {
          content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px;
          border-radius: 50%; background: #fff; transition: transform 140ms ease;
        }
        .switch[aria-checked="true"] { background: var(--w-accent, #7aa2f7); }
        .switch[aria-checked="true"]::after { transform: translateX(14px); }

        .focal-wrap { display: flex; align-items: center; gap: 12px; }
        .focal-grid {
          display: grid; grid-template-columns: repeat(3, 22px); gap: 4px;
          padding: 5px; border-radius: 8px; background: rgba(255, 255, 255, 0.06);
        }
        .focal-dot {
          width: 22px; height: 22px; border-radius: 5px; border: 1px solid rgba(255, 255, 255, 0.12);
          background: rgba(255, 255, 255, 0.05); cursor: pointer; display: grid; place-items: center;
        }
        .focal-dot::after { content: ""; width: 5px; height: 5px; border-radius: 50%; background: rgba(255, 255, 255, 0.45); }
        .focal-dot.active { background: var(--w-accent, #7aa2f7); border-color: transparent; }
        .focal-dot.active::after { background: var(--w-accent-ink, #0b0d12); }

        .color-row { display: flex; align-items: center; gap: 8px; }
        input[type="color"] {
          width: 32px; height: 32px; border: 0; padding: 0; background: transparent; cursor: pointer;
          border-radius: 8px; overflow: hidden;
        }
        .banner {
          padding: 8px 10px; border-radius: 9px; font-size: 11.5px; line-height: 1.4;
          background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.32); color: #fde68a;
        }
        .empty { text-align: center; font-size: 12px; color: rgba(203, 213, 225, 0.6); padding: 14px 6px; }
        .toast {
          position: absolute; left: 16px; right: 16px; bottom: 14px;
          padding: 9px 12px; border-radius: 10px; font-size: 12px; font-weight: 500;
          background: rgba(15, 23, 42, 0.94); border: 1px solid rgba(255, 255, 255, 0.18);
          box-shadow: 0 12px 30px rgba(0, 0, 0, 0.6);
        }
        .toast[data-kind="err"] { border-color: rgba(248, 113, 113, 0.55); color: #fecaca; }
        .toast[data-kind="ok"] { border-color: rgba(52, 211, 153, 0.55); color: #a7f3d0; }
      </style>
      <div class="backdrop">
        <div class="sheet" role="dialog" aria-label="Wallpaper Studio">
          <div class="head">
            <div>
              <div class="head-title">Wallpaper Studio</div>
              <div class="head-sub">macOS Glass &amp; Universal Background Engine</div>
            </div>
            <span class="head-spacer"></span>
            <span class="kbd">${SHORTCUT}</span>
            <button class="close-btn" type="button" aria-label="Close">×</button>
          </div>
          <div class="tabs" role="tablist">
            <button class="tab" data-tab="media" role="tab" aria-selected="true">Media</button>
            <button class="tab" data-tab="presets" role="tab" aria-selected="false">Presets &amp; Color</button>
            <button class="tab" data-tab="tuning" role="tab" aria-selected="false">Glass &amp; Mac</button>
          </div>
          <div class="body"></div>
          <div class="toast" hidden></div>
          <input class="file-input" type="file" accept="image/*,video/mp4,video/webm,video/quicktime,.heic,.heif,.avif,.webp,.gif,.mov,.mp4,.webm" hidden />
        </div>
      </div>`;

    const backdrop = shadow.querySelector('.backdrop');
    const sheet = shadow.querySelector('.sheet');
    const fileInput = shadow.querySelector('.file-input');

    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
    shadow.querySelector('.close-btn').addEventListener('click', close);
    shadow.querySelector('.tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.tab');
      if (!tab) return;
      activeTab = tab.dataset.tab;
      render();
    });
    fileInput.addEventListener('change', () => {
      handleFiles(fileInput.files);
      fileInput.value = '';
    });

    // Global drag-and-drop onto the studio sheet
    sheet.addEventListener('dragover', (e) => {
      e.preventDefault();
      shadow.querySelector('.dropzone')?.classList.add('dragover');
    });
    sheet.addEventListener('dragleave', (e) => {
      if (!sheet.contains(e.relatedTarget)) shadow.querySelector('.dropzone')?.classList.remove('dragover');
    });
    sheet.addEventListener('drop', (e) => {
      e.preventDefault();
      shadow.querySelector('.dropzone')?.classList.remove('dragover');
      if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
    });

    document.body.appendChild(host);
    unsub = engine.subscribe(() => { if (isOpen) render(); });
  }

  function render() {
    if (!shadow) return;
    const state = engine.getState();
    const { config, presets, connected, mediaUrlFor } = state;

    for (const tab of shadow.querySelectorAll('.tab')) {
      tab.setAttribute('aria-selected', String(tab.dataset.tab === activeTab));
    }

    const body = shadow.querySelector('.body');
    if (activeTab === 'media') {
      const items = config.wallpapers || [];
      body.innerHTML = `
        ${!connected ? `<div class="banner">Running in one-shot session mode. Drop or paste images now; run <code>agtm install</code> to save media &amp; videos permanently across restarts.</div>` : ''}
        <div>
          <div class="dropzone" tabindex="0" role="button">
            <div class="drop-title">Drop ANY image, HEIC, GIF, or MP4/MOV video</div>
            <div class="drop-sub">Click to open Finder, or press <strong>${PASTE_KEY}</strong> to paste from clipboard</div>
          </div>
          <div class="row-actions">
            <button class="btn primary" data-action="browse">Choose File…</button>
            <button class="btn" data-action="macos-desktop" ${!connected ? 'disabled title="Requires background service"' : ''}>Use Mac Wallpaper</button>
          </div>
        </div>
        <div class="card">
          <div class="section-label">Import from URL</div>
          <div class="url-row">
            <input class="input" data-role="url-input" type="url" placeholder="https://images.unsplash.com/..." ${!connected ? 'disabled' : ''} />
            <button class="btn" data-action="import-url" ${!connected ? 'disabled' : ''}>Import</button>
          </div>
        </div>
        <div>
          <div class="section-label">Your Saved Library (${items.length})</div>
          ${items.length ? `<div class="library-grid">${items.map((w) => {
            const url = mediaUrlFor(w);
            const active = (config.kind === 'image' || config.kind === 'video') && config.activeId === w.id;
            return `<div class="thumb${active ? ' active' : ''}" data-select-id="${esc(w.id)}">
              ${w.kind === 'video'
                ? `<video src="${esc(url)}" muted playsinline preload="metadata"></video>`
                : `<img src="${esc(url)}" loading="lazy" alt="" />`}
              <span class="thumb-badge">${w.kind === 'video' ? 'VIDEO' : esc(fmtSize(w.size) || 'IMG')}</span>
              <button class="thumb-del" type="button" data-del-id="${esc(w.id)}" title="Remove">×</button>
              <div class="thumb-label">${esc(w.name)}</div>
            </div>`;
          }).join('')}</div>` : `<div class="empty">No saved files yet. Drop any photo or video above, or pick a Studio Preset.</div>`}
        </div>`;

      body.querySelector('.dropzone')?.addEventListener('click', () => shadow.querySelector('.file-input').click());
      body.querySelector('[data-action="browse"]')?.addEventListener('click', () => shadow.querySelector('.file-input').click());
      body.querySelector('[data-action="macos-desktop"]')?.addEventListener('click', async () => {
        showToast('Reading current macOS Desktop wallpaper…');
        try {
          const res = await engine.importMacDesktop();
          ensureWallpaperVisible();
          showToast(`Synced ${res.entry?.name || 'macOS Desktop Wallpaper'}`, 'ok');
        } catch (err) {
          showToast(err.message || 'Could not sync macOS wallpaper', 'err');
        }
      });
      body.querySelector('[data-action="import-url"]')?.addEventListener('click', async () => {
        const val = body.querySelector('[data-role="url-input"]')?.value?.trim();
        if (!val) return;
        showToast('Downloading media…');
        try {
          const res = await engine.importUrl(val);
          ensureWallpaperVisible();
          showToast(`Imported ${res.entry?.name || 'URL'}`, 'ok');
        } catch (err) {
          showToast(err.message || 'URL import failed', 'err');
        }
      });
      body.querySelectorAll('[data-select-id]').forEach((el) => {
        el.addEventListener('click', (e) => {
          if (e.target.closest('[data-del-id]')) return;
          engine.selectSaved(el.dataset.selectId);
          ensureWallpaperVisible();
        });
      });
      body.querySelectorAll('[data-del-id]').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await engine.deleteWallpaper(btn.dataset.delId);
            showToast('Removed wallpaper');
          } catch (err) {
            showToast(err.message || 'Could not remove', 'err');
          }
        });
      });
    } else if (activeTab === 'presets') {
      body.innerHTML = `
        <div>
          <div class="section-label">macOS Studio Presets</div>
          <div class="preset-grid">${presets.map((p) => `
            <button type="button" class="preset-card${config.kind === 'preset' && config.preset === p.id ? ' active' : ''}" data-preset="${esc(p.id)}" style="background:${esc(p.css)}">
              <span class="preset-name">${esc(p.name)}</span>
            </button>`).join('')}
          </div>
        </div>
        <div class="card">
          <div class="section-label">Custom CSS Gradient</div>
          <div class="color-row" style="margin-bottom:8px;">
            <input type="color" data-grad="c1" value="#0f172a" title="Start color" />
            <input type="color" data-grad="c2" value="#312e81" title="Middle color" />
            <input type="color" data-grad="c3" value="#701a75" title="End color" />
            <input type="range" data-grad="angle" min="0" max="360" value="135" title="Angle" />
          </div>
          <div class="url-row">
            <input class="input mono" data-role="gradient-css" value="${esc(config.gradient)}" />
            <button class="btn" data-action="apply-gradient">Apply</button>
          </div>
        </div>
        <div class="card">
          <div class="section-label">Solid Color</div>
          <div class="color-row">
            <input type="color" data-role="solid-picker" value="${esc(config.color)}" />
            <input class="input mono" data-role="solid-hex" value="${esc(config.color)}" />
            <button class="btn" data-action="apply-color">Use Color</button>
          </div>
        </div>`;

      body.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          engine.selectPreset(btn.dataset.preset);
          ensureWallpaperVisible();
        });
      });

      const rebuildGrad = () => {
        const c1 = body.querySelector('[data-grad="c1"]').value;
        const c2 = body.querySelector('[data-grad="c2"]').value;
        const c3 = body.querySelector('[data-grad="c3"]').value;
        const angle = body.querySelector('[data-grad="angle"]').value;
        const css = `linear-gradient(${angle}deg, ${c1} 0%, ${c2} 52%, ${c3} 100%)`;
        body.querySelector('[data-role="gradient-css"]').value = css;
        engine.updateConfig({ kind: 'gradient', gradient: css });
        ensureWallpaperVisible();
      };
      body.querySelectorAll('[data-grad]').forEach((el) => el.addEventListener('input', rebuildGrad));
      body.querySelector('[data-action="apply-gradient"]')?.addEventListener('click', () => {
        const css = body.querySelector('[data-role="gradient-css"]').value.trim();
        if (!css) return;
        engine.updateConfig({ kind: 'gradient', gradient: css });
        ensureWallpaperVisible();
      });
      const picker = body.querySelector('[data-role="solid-picker"]');
      const hexInput = body.querySelector('[data-role="solid-hex"]');
      picker?.addEventListener('input', () => {
        hexInput.value = picker.value;
        engine.updateConfig({ kind: 'color', color: picker.value });
        ensureWallpaperVisible();
      });
      body.querySelector('[data-action="apply-color"]')?.addEventListener('click', () => {
        const val = hexInput.value.trim();
        if (/^#[0-9a-fA-F]{3,8}$/.test(val)) {
          picker.value = val.length === 7 ? val : picker.value;
          engine.updateConfig({ kind: 'color', color: val });
          ensureWallpaperVisible();
        }
      });
    } else {
      const focalPoints = [
        [0, 0], [50, 0], [100, 0],
        [0, 50], [50, 50], [100, 50],
        [0, 100], [50, 100], [100, 100],
      ];
      body.innerHTML = `
        <div class="card" style="display:flex;flex-direction:column;gap:11px;">
          <div class="section-label" style="margin-bottom:0;">Backdrop Adjustments</div>
          ${sliderRow('dim', 'Scrim Dim', config.dim, 0, 0.85, 0.02, `${Math.round(config.dim * 100)}%`)}
          ${sliderRow('bgBlur', 'Background Blur', config.bgBlur, 0, 40, 1, `${config.bgBlur}px`)}
          ${sliderRow('brightness', 'Brightness', config.brightness, 0.4, 1.5, 0.02, `${Math.round(config.brightness * 100)}%`)}
          ${sliderRow('saturation', 'Saturation', config.saturation, 0, 1.8, 0.02, `${Math.round(config.saturation * 100)}%`)}
          ${sliderRow('vignette', 'Edge Vignette', config.vignette, 0, 0.85, 0.02, `${Math.round(config.vignette * 100)}%`)}
        </div>

        <div class="card" style="display:flex;flex-direction:column;gap:11px;">
          <div class="section-label" style="margin-bottom:0;">Frosted Glass Surfaces</div>
          ${sliderRow('glassOpacity', 'Panel Opacity', config.glassOpacity, 0.2, 0.94, 0.02, `${Math.round(config.glassOpacity * 100)}%`)}
          ${sliderRow('glassBlur', 'Glass Blur', config.glassBlur, 0, 34, 1, `${config.glassBlur}px`)}
          <div class="control">
            <div class="control-head"><span>Glass Surface Tone</span></div>
            <div class="seg" data-seg="surfaceTint">
              <button type="button" data-val="auto" class="${config.surfaceTint === 'auto' ? 'active' : ''}">Auto</button>
              <button type="button" data-val="dark" class="${config.surfaceTint === 'dark' ? 'active' : ''}">Dark Glass</button>
              <button type="button" data-val="light" class="${config.surfaceTint === 'light' ? 'active' : ''}">Light Frost</button>
            </div>
          </div>
          <div class="toggle-row">
            <div>
              <div class="toggle-title">Auto-Extract Accent from Wallpaper</div>
              <div class="toggle-desc">Adapts buttons &amp; highlights to current image</div>
            </div>
            <button type="button" class="switch" role="switch" data-toggle="accentAuto" aria-checked="${String(config.accentAuto)}"></button>
          </div>
          ${!config.accentAuto ? `<div class="color-row">
            <span style="font-size:12px;flex:1;">Manual Accent</span>
            <input type="color" data-role="accent-picker" value="${esc(config.accent)}" />
          </div>` : ''}
        </div>

        <div class="card" style="display:flex;flex-direction:column;gap:10px;">
          <div class="section-label" style="margin-bottom:0;">Framing &amp; Focal Point</div>
          <div class="seg" data-seg="fit">
            <button type="button" data-val="cover" class="${config.fit === 'cover' ? 'active' : ''}">Cover</button>
            <button type="button" data-val="contain" class="${config.fit === 'contain' ? 'active' : ''}">Contain</button>
            <button type="button" data-val="fill" class="${config.fit === 'fill' ? 'active' : ''}">Stretch</button>
          </div>
          <div class="focal-wrap">
            <div class="focal-grid">
              ${focalPoints.map(([x, y]) => `<button type="button" class="focal-dot${config.posX === x && config.posY === y ? ' active' : ''}" data-fx="${x}" data-fy="${y}" title="${x}%, ${y}%"></button>`).join('')}
            </div>
            <div style="flex:1;display:flex;flex-direction:column;gap:8px;">
              ${sliderRow('posX', 'Horizontal', config.posX, 0, 100, 1, `${config.posX}%`)}
              ${sliderRow('posY', 'Vertical', config.posY, 0, 100, 1, `${config.posY}%`)}
            </div>
          </div>
        </div>

        <div class="card">
          <div class="section-label">macOS Performance &amp; Scope</div>
          <div class="toggle-row">
            <div>
              <div class="toggle-title">Apply Behind All Themes</div>
              <div class="toggle-desc">Show wallpaper subtly behind Matte, Nordic, Paper &amp; MD3E</div>
            </div>
            <button type="button" class="switch" role="switch" data-toggle="applyToAllThemes" aria-checked="${String(config.applyToAllThemes)}"></button>
          </div>
          ${config.applyToAllThemes ? `<div style="padding:6px 0 8px;">${sliderRow('allThemesOpacity', 'Theme Surface Opacity', config.allThemesOpacity, 0.45, 0.96, 0.02, `${Math.round(config.allThemesOpacity * 100)}%`)}</div>` : ''}
          <div class="toggle-row">
            <div>
              <div class="toggle-title">Apple Silicon Battery Saver</div>
              <div class="toggle-desc">Disables expensive backdrop blur passes for max 120Hz FPS</div>
            </div>
            <button type="button" class="switch" role="switch" data-toggle="batterySaver" aria-checked="${String(config.batterySaver)}"></button>
          </div>
          <div class="toggle-row">
            <div>
              <div class="toggle-title">Full Frosted Chat Cards</div>
              <div class="toggle-desc">Apply glass blur to individual message bubbles</div>
            </div>
            <button type="button" class="switch" role="switch" data-toggle="fullGlassCards" aria-checked="${String(config.fullGlassCards)}"></button>
          </div>
          <div class="toggle-row">
            <div>
              <div class="toggle-title">Pause Live Video When Unfocused</div>
              <div class="toggle-desc">0% GPU usage when Antigravity is in background</div>
            </div>
            <button type="button" class="switch" role="switch" data-toggle="pauseVideoOnBlur" aria-checked="${String(config.pauseVideoOnBlur)}"></button>
          </div>
        </div>`;

      body.querySelectorAll('input[data-slider]').forEach((slider) => {
        slider.addEventListener('input', () => {
          const key = slider.dataset.slider;
          const val = Number(slider.value);
          engine.updateConfig({ [key]: val });
        });
      });
      body.querySelectorAll('[data-seg]').forEach((seg) => {
        seg.addEventListener('click', (e) => {
          const btn = e.target.closest('button[data-val]');
          if (!btn) return;
          engine.updateConfig({ [seg.dataset.seg]: btn.dataset.val });
        });
      });
      body.querySelectorAll('[data-toggle]').forEach((sw) => {
        sw.addEventListener('click', () => {
          const key = sw.dataset.toggle;
          engine.updateConfig({ [key]: !config[key] });
        });
      });
      body.querySelectorAll('[data-fx]').forEach((dot) => {
        dot.addEventListener('click', () => {
          engine.updateConfig({ posX: Number(dot.dataset.fx), posY: Number(dot.dataset.fy) });
        });
      });
      body.querySelector('[data-role="accent-picker"]')?.addEventListener('input', (e) => {
        engine.updateConfig({ accent: e.target.value });
      });
    }
  }

  function sliderRow(key, label, value, min, max, step, display) {
    return `<div class="control">
      <div class="control-head"><span>${label}</span><span class="control-val">${display}</span></div>
      <input type="range" data-slider="${key}" min="${min}" max="${max}" step="${step}" value="${value}" />
    </div>`;
  }

  function onPaste(e) {
    if (!isOpen) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.kind === 'file' && (item.type.startsWith('image/') || item.type.startsWith('video/'))) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          handleFiles([file]);
          return;
        }
      }
    }
  }

  function onKeyDown(e) {
    if (isOpen && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }

  function open(tab) {
    mount();
    if (!host) return;
    if (tab) activeTab = tab;
    isOpen = true;
    host.style.display = 'block';
    render();
  }

  function close() {
    isOpen = false;
    if (host) host.style.display = 'none';
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  window.addEventListener('paste', onPaste);
  window.addEventListener('keydown', onKeyDown, true);

  return {
    open,
    close,
    toggle,
    isOpen: () => isOpen,
    dispose() {
      clearTimeout(toastTimer);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('keydown', onKeyDown, true);
      unsub?.();
      host?.remove();
      host = null;
    },
  };
}

if (typeof module === 'object' && module.exports) module.exports = agyWallpaperStudio;
