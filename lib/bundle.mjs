// Builds the scripts injected into Antigravity Desktop windows and sidecar frames.
//
// pageScript: vendored md3e components, GPU wallpaper engine, in-app Wallpaper Studio,
// theme modules, and macOS-optimized theme host.
//
// frameScript: lightweight host for cross-origin plugin:// sidecar frames (e.g. Swarm).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESETS, loadConfig } from './wallpaper-store.mjs';
import { installDir } from './paths.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MODULES = [
  'vendor/md3e/components.js',
  'src/wallpaper-engine.js',
  'src/wallpaper-studio.js',
  'src/context-card.js',
  'src/turn-tokens.js',
  'src/loading-indicator.js',
  'src/progress-indicators.js',
  'src/code-tools.js',
  'src/theme-host.js',
];

const FRAME_COMPONENT = 'components/md-loading-indicator.js';

const readFiles = (themesDir, files) =>
  [].concat(files ?? []).map((file) => readFileSync(path.join(themesDir, file), 'utf8')).join('\n');

const readThemes = (themesDir, map) => {
  const out = {};
  for (const [id, files] of Object.entries(map ?? {})) {
    out[id] = readFiles(themesDir, files);
  }
  return out;
};

export function loadBundle(root = ROOT, runtime = {}) {
  const themesDir = path.join(root, 'themes');
  const index = JSON.parse(readFileSync(path.join(themesDir, 'index.json'), 'utf8'));
  const baseCss = readFiles(themesDir, index.base);
  const fonts = {};
  for (const [id, list] of Object.entries(index.fonts ?? {})) {
    fonts[id] = list.map(({ file, ...descriptors }) => ({
      ...descriptors,
      data: readFileSync(path.join(themesDir, file)).toString('base64'),
    }));
  }
  const dataDir = runtime.dataDir || installDir();
  const wallpaperConfig = runtime.wallpaperConfig ?? loadConfig(dataDir);
  return {
    default: index.default,
    baseCss,
    themes: readThemes(themesDir, index.themes),
    fonts,
    ripple: index.ripple ?? [],
    options: index.options,
    wallpaper: {
      config: wallpaperConfig,
      presets: PRESETS,
      apiUrl: runtime.apiUrl || null,
      apiToken: runtime.apiToken || null,
    },
  };
}

const hashOf = (text) => JSON.stringify(createHash('sha1').update(text).digest('hex').slice(0, 12));
const whenRooted = (body, flag, hash = hashOf(body)) => `(() => {
if (window.${flag} === ${hash}) return;
window.${flag} = ${hash};
const start = () => {
${body}
};
if (document.documentElement) start();
else new MutationObserver((_, observer) => {
  if (!document.documentElement) return;
  observer.disconnect();
  start();
}).observe(document, { childList: true });
})();`;

export function pageScript(root = ROOT, runtime = {}) {
  const parts = MODULES.map((file) => readFileSync(path.join(root, file), 'utf8'));
  return whenRooted(`${parts.join('\n;')}
;agyThemeHost(${JSON.stringify(loadBundle(root, runtime))});`, '__agyPageScript');
}

function componentSlice(root, last) {
  const source = readFileSync(path.join(root, 'vendor/md3e/components.js'), 'utf8');
  const first = source.indexOf('\n// ---- ');
  const marker = `\n// ---- ${last} ----`;
  const at = source.indexOf(marker);
  if (first < 0 || at < 0) throw new Error(`vendor/md3e/components.js has no module ${last}`);
  const next = source.indexOf('\n// ---- ', at + marker.length);
  return `'use strict';\nconst __md3e = {};${source.slice(first, next < 0 ? source.lastIndexOf('})();') : next)}`;
}

export function frameScript(root = ROOT) {
  const themesDir = path.join(root, 'themes');
  const index = JSON.parse(readFileSync(path.join(themesDir, 'index.json'), 'utf8'));
  const host = readFileSync(path.join(root, 'src/frame-host.js'), 'utf8');
  const bundle = JSON.stringify({ frames: readThemes(themesDir, index.frames), fonts: Object.keys(index.fonts ?? {}) });
  return whenRooted(`${host}
;agyFrameHost(Object.assign(${bundle}, { md3e: () => {
${componentSlice(root, FRAME_COMPONENT)}
} }));`, '__agyFrameScript');
}

export const FRAME_SCHEME = 'plugin://';
export const isFrameUrl = (url) => typeof url === 'string' && url.startsWith(FRAME_SCHEME);

export const REMOVE_SCRIPT = `(() => {
  window.__agyThemeHost?.dispose();
  window.__agyFrameHost?.dispose();
  document.getElementById('agy-theme-css')?.remove();
  document.getElementById('agy-base-css')?.remove();
  document.getElementById('agy-wallpaper-backdrop')?.remove();
  document.getElementById('agy-wallpaper-studio')?.remove();
  document.documentElement?.removeAttribute('data-agy-theme');
  document.documentElement?.removeAttribute('data-agy-os');
  document.documentElement?.removeAttribute('data-agy-wallpaper-active');
  document.documentElement?.removeAttribute('data-agy-backdrop-all');
  document.documentElement?.removeAttribute('data-agy-battery-saver');
})();`;

export const PROBE_SCRIPT = `JSON.stringify(window.__agyThemeHost ? { version: window.__agyThemeHost.version, theme: window.__agyThemeHost.get(), wallpaper: window.__agyThemeHost.wallpaper?.getSummary?.() || null } : window.__agyFrameHost ? { version: window.__agyFrameHost.version, theme: window.__agyFrameHost.get(), frame: true } : null)`;

export const selectScript = (key) => `(() => {
  const host = window.__agyThemeHost;
  if (!host) return 'no-host';
  if (!host.options().some((o) => o.key === ${JSON.stringify(key)})) return 'unknown';
  host.select(${JSON.stringify(key)});
  return 'ok';
})()`;

// Fast live wallpaper sync over CDP (updates active windows in <5ms with zero flicker)
export const wallpaperSyncScript = (config, apiUrl = null, apiToken = null) => `(() => {
  const host = window.__agyThemeHost;
  if (!host?.wallpaper) return 'no-host';
  host.wallpaper.applyExternal(${JSON.stringify({ config, apiUrl, apiToken })});
  return 'ok';
})()`;

export const openStudioScript = () => `(() => {
  const host = window.__agyThemeHost;
  if (!host?.openStudio) return 'no-host';
  host.openStudio();
  return 'ok';
})()`;
