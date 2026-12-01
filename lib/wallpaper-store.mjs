// Persistent Wallpaper & Backdrop Store.
// Saves user media files (images, GIFs, MP4/MOV/WebM live wallpapers) and
// styling parameters on disk under installDir(), so they persist across
// Antigravity's changing local server ports and app updates.
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { configFile, installDir, wallpapersDir } from './paths.mjs';
import { getMacDesktopWallpaper, optimizeImageWithSips } from './macos.mjs';

export const MAX_MEDIA_BYTES = 150 * 1024 * 1024; // 150 MB cap for local images & 4K video loops

// Strict extension -> { kind, mime } allowlist (never serves HTML/JS/SVG-with-script unexpectedly)
export const MEDIA_TYPES = {
  '.jpg':  { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.png':  { kind: 'image', mime: 'image/png' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.avif': { kind: 'image', mime: 'image/avif' },
  '.gif':  { kind: 'image', mime: 'image/gif' },
  '.svg':  { kind: 'image', mime: 'image/svg+xml' },
  '.heic': { kind: 'image', mime: 'image/heic' },
  '.heif': { kind: 'image', mime: 'image/heif' },
  '.tiff': { kind: 'image', mime: 'image/tiff' },
  '.tif':  { kind: 'image', mime: 'image/tiff' },
  '.bmp':  { kind: 'image', mime: 'image/bmp' },
  '.mp4':  { kind: 'video', mime: 'video/mp4' },
  '.m4v':  { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.mov':  { kind: 'video', mime: 'video/quicktime' },
};

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/tiff': '.tiff',
  'image/bmp': '.bmp',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

// Built-in macOS-inspired studio gradient/mesh presets (0 KB external assets, instant GPU render)
export const PRESETS = [
  {
    id: 'sonoma-horizon',
    name: 'Sonoma Horizon',
    accent: '#f59e0b',
    surfaceTint: 'dark',
    css: 'radial-gradient(120% 90% at 15% 10%, #1e3a8a 0%, transparent 55%), radial-gradient(95% 85% at 88% 18%, #9a3412 0%, transparent 52%), radial-gradient(110% 95% at 52% 96%, #312e81 0%, #090c14 70%)',
  },
  {
    id: 'sequoia-twilight',
    name: 'Sequoia Twilight',
    accent: '#38bdf8',
    surfaceTint: 'dark',
    css: 'radial-gradient(110% 85% at 18% 16%, #0f766e 0%, transparent 55%), radial-gradient(90% 80% at 85% 24%, #1d4ed8 0%, transparent 55%), linear-gradient(160deg, #06131a 0%, #0b1629 52%, #070b14 100%)',
  },
  {
    id: 'midnight-aurora',
    name: 'Midnight Aurora',
    accent: '#34d399',
    surfaceTint: 'dark',
    css: 'radial-gradient(95% 75% at 24% 8%, rgba(16, 185, 129, 0.45) 0%, transparent 55%), radial-gradient(100% 85% at 78% 18%, rgba(99, 102, 241, 0.48) 0%, transparent 58%), radial-gradient(90% 80% at 50% 95%, rgba(14, 116, 144, 0.35) 0%, #07090f 72%)',
  },
  {
    id: 'kyoto-dusk',
    name: 'Kyoto Dusk',
    accent: '#fb7185',
    surfaceTint: 'dark',
    css: 'radial-gradient(105% 80% at 80% 14%, rgba(225, 29, 72, 0.42) 0%, transparent 55%), radial-gradient(95% 85% at 16% 82%, rgba(217, 119, 6, 0.32) 0%, transparent 58%), linear-gradient(155deg, #120c18 0%, #1c1224 48%, #0b0d14 100%)',
  },
  {
    id: 'sakura-frost',
    name: 'Sakura Frost',
    accent: '#ec4899',
    surfaceTint: 'light',
    css: 'radial-gradient(100% 80% at 15% 12%, #fbcfe8 0%, transparent 56%), radial-gradient(95% 85% at 86% 22%, #bae6fd 0%, transparent 58%), linear-gradient(160deg, #f8fafc 0%, #f1e8f7 55%, #e2e8f0 100%)',
  },
  {
    id: 'studio-linen',
    name: 'Studio Linen',
    accent: '#6366f1',
    surfaceTint: 'light',
    css: 'radial-gradient(95% 80% at 20% 15%, #e0e7ff 0%, transparent 58%), radial-gradient(90% 80% at 84% 78%, #fef3c7 0%, transparent 60%), linear-gradient(160deg, #f7f7f5 0%, #eceef2 100%)',
  },
  {
    id: 'cyber-indigo',
    name: 'Cyber Indigo',
    accent: '#a78bfa',
    surfaceTint: 'dark',
    css: 'radial-gradient(90% 80% at 18% 20%, rgba(124, 58, 237, 0.55) 0%, transparent 55%), radial-gradient(95% 85% at 84% 75%, rgba(6, 182, 212, 0.36) 0%, transparent 55%), linear-gradient(145deg, #090814 0%, #13112b 55%, #070912 100%)',
  },
  {
    id: 'obsidian-slate',
    name: 'Obsidian Slate',
    accent: '#94a3b8',
    surfaceTint: 'dark',
    css: 'radial-gradient(110% 85% at 50% 0%, #1e2430 0%, transparent 60%), linear-gradient(180deg, #0d1017 0%, #090b10 100%)',
  },
];

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  kind: 'preset',
  preset: 'sonoma-horizon',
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
});

const clamp = (v, min, max, fallback) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const VALID_KINDS = new Set(['preset', 'image', 'video', 'gradient', 'color', 'none']);
const VALID_FITS = new Set(['cover', 'contain', 'fill']);
const VALID_TINTS = new Set(['auto', 'dark', 'light']);
const SAFE_FILENAME = /^[a-zA-Z0-9_-]{4,64}\.[a-z0-9]{2,5}$/;
const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;

export function sanitizeCssValue(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 600) return fallback;
  // Block CSS injection / external url() exfiltration in gradient or color strings
  if (/[;{}<>]|url\s*\(|expression\s*\(|@import/i.test(trimmed)) return fallback;
  return trimmed;
}

export function sanitizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const wallpapers = Array.isArray(src.wallpapers)
    ? src.wallpapers
      .filter((w) => w && typeof w.id === 'string' && typeof w.filename === 'string' && SAFE_FILENAME.test(w.filename))
      .map((w) => ({
        id: w.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48),
        filename: path.basename(w.filename),
        name: String(w.name || w.filename).slice(0, 80),
        kind: w.kind === 'video' ? 'video' : 'image',
        mime: typeof w.mime === 'string' && MIME_TO_EXT[w.mime] ? w.mime : 'image/jpeg',
        size: Math.max(0, Number(w.size) || 0),
        addedAt: typeof w.addedAt === 'string' ? w.addedAt : new Date().toISOString(),
        source: typeof w.source === 'string' ? w.source.slice(0, 24) : 'file',
      }))
    : [];

  const kind = VALID_KINDS.has(src.kind) ? src.kind : DEFAULT_CONFIG.kind;
  const preset = PRESETS.some((p) => p.id === src.preset) ? src.preset : DEFAULT_CONFIG.preset;
  const activeId = typeof src.activeId === 'string' && wallpapers.some((w) => w.id === src.activeId)
    ? src.activeId
    : null;

  return {
    version: 1,
    kind: (kind === 'image' || kind === 'video') && !activeId ? 'preset' : kind,
    preset,
    activeId,
    gradient: sanitizeCssValue(src.gradient, DEFAULT_CONFIG.gradient),
    color: HEX_COLOR.test(String(src.color ?? '').trim()) ? String(src.color).trim() : DEFAULT_CONFIG.color,
    fit: VALID_FITS.has(src.fit) ? src.fit : DEFAULT_CONFIG.fit,
    posX: Math.round(clamp(src.posX, 0, 100, DEFAULT_CONFIG.posX)),
    posY: Math.round(clamp(src.posY, 0, 100, DEFAULT_CONFIG.posY)),
    dim: Number(clamp(src.dim, 0, 0.9, DEFAULT_CONFIG.dim).toFixed(2)),
    bgBlur: Math.round(clamp(src.bgBlur, 0, 48, DEFAULT_CONFIG.bgBlur)),
    brightness: Number(clamp(src.brightness, 0.3, 1.6, DEFAULT_CONFIG.brightness).toFixed(2)),
    saturation: Number(clamp(src.saturation, 0, 2.0, DEFAULT_CONFIG.saturation).toFixed(2)),
    vignette: Number(clamp(src.vignette, 0, 0.85, DEFAULT_CONFIG.vignette).toFixed(2)),
    glassOpacity: Number(clamp(src.glassOpacity, 0.15, 0.96, DEFAULT_CONFIG.glassOpacity).toFixed(2)),
    glassBlur: Math.round(clamp(src.glassBlur, 0, 36, DEFAULT_CONFIG.glassBlur)),
    surfaceTint: VALID_TINTS.has(src.surfaceTint) ? src.surfaceTint : DEFAULT_CONFIG.surfaceTint,
    accent: HEX_COLOR.test(String(src.accent ?? '').trim()) ? String(src.accent).trim() : DEFAULT_CONFIG.accent,
    accentAuto: typeof src.accentAuto === 'boolean' ? src.accentAuto : DEFAULT_CONFIG.accentAuto,
    applyToAllThemes: Boolean(src.applyToAllThemes),
    allThemesOpacity: Number(clamp(src.allThemesOpacity, 0.35, 0.98, DEFAULT_CONFIG.allThemesOpacity).toFixed(2)),
    batterySaver: Boolean(src.batterySaver),
    fullGlassCards: Boolean(src.fullGlassCards),
    pauseVideoOnBlur: src.pauseVideoOnBlur !== false,
    videoMuted: src.videoMuted !== false,
    videoSpeed: Number(clamp(src.videoSpeed, 0.25, 2.0, DEFAULT_CONFIG.videoSpeed).toFixed(2)),
    wallpapers,
  };
}

export function loadConfig(base = installDir()) {
  const file = configFile(base);
  if (!existsSync(file)) return sanitizeConfig(DEFAULT_CONFIG);
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const cfg = sanitizeConfig(raw);
    // Drop entries whose media files were manually removed from disk
    const dir = wallpapersDir(base);
    cfg.wallpapers = cfg.wallpapers.filter((w) => existsSync(path.join(dir, w.filename)));
    if (cfg.activeId && !cfg.wallpapers.some((w) => w.id === cfg.activeId)) {
      cfg.activeId = cfg.wallpapers[0]?.id ?? null;
      if (!cfg.activeId && (cfg.kind === 'image' || cfg.kind === 'video')) cfg.kind = 'preset';
    }
    return cfg;
  } catch {
    return sanitizeConfig(DEFAULT_CONFIG);
  }
}

export function saveConfig(nextConfig, base = installDir()) {
  const cfg = sanitizeConfig(nextConfig);
  mkdirSync(base, { recursive: true });
  const file = configFile(base);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
  return cfg;
}

export function patchConfig(partial, base = installDir()) {
  const current = loadConfig(base);
  const merged = { ...current, ...partial };
  // Never allow callers to overwrite the library array via general patch unless explicitly intended
  if (!Array.isArray(partial?.wallpapers)) merged.wallpapers = current.wallpapers;
  return saveConfig(merged, base);
}

function makeId() {
  return `wp_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

export function resolveMediaInfo(filename, mimeHint) {
  const ext = path.extname(filename || '').toLowerCase();
  if (MEDIA_TYPES[ext]) return { ext, ...MEDIA_TYPES[ext] };
  const cleanMime = String(mimeHint || '').split(';')[0].trim().toLowerCase();
  const mappedExt = MIME_TO_EXT[cleanMime];
  if (mappedExt && MEDIA_TYPES[mappedExt]) return { ext: mappedExt, ...MEDIA_TYPES[mappedExt] };
  return null;
}

// Import a local image or video file into the managed wallpaper library.
export function importWallpaperFile(srcPath, { base = installDir(), name = null, source = 'file', activate = true, optimize = true } = {}) {
  const resolved = path.resolve(srcPath);
  if (!existsSync(resolved)) throw new Error(`File not found: ${resolved}`);
  const st = statSync(resolved);
  if (!st.isFile()) throw new Error(`Not a file: ${resolved}`);
  if (st.size > MAX_MEDIA_BYTES) {
    throw new Error(`File exceeds ${(MAX_MEDIA_BYTES / (1024 * 1024)).toFixed(0)} MB limit (${(st.size / (1024 * 1024)).toFixed(1)} MB)`);
  }

  const info = resolveMediaInfo(resolved);
  if (!info) {
    throw new Error(`Unsupported file type "${path.extname(resolved) || '(none)'}". Supported: jpg, png, webp, avif, gif, svg, heic, tiff, bmp, mp4, webm, mov.`);
  }

  const dir = wallpapersDir(base);
  mkdirSync(dir, { recursive: true });
  const id = makeId();

  let finalExt = info.ext;
  let finalMime = info.mime;
  let finalKind = info.kind;
  let finalPath = path.join(dir, `${id}${finalExt}`);
  let optimizedNote = null;

  if (optimize && info.kind === 'image') {
    const converted = optimizeImageWithSips(resolved, dir, id);
    if (converted) {
      finalPath = converted.filePath;
      finalExt = converted.ext;
      finalMime = converted.mime;
      optimizedNote = converted.converted && converted.resized
        ? 'converted & resized via macOS sips'
        : converted.converted ? 'converted via macOS sips' : 'resized for Retina GPU via macOS sips';
    } else {
      copyFileSync(resolved, finalPath);
    }
  } else {
    copyFileSync(resolved, finalPath);
  }

  const finalStat = statSync(finalPath);
  const entry = {
    id,
    filename: path.basename(finalPath),
    name: (name || path.basename(resolved, path.extname(resolved))).slice(0, 80),
    kind: finalKind,
    mime: finalMime,
    size: finalStat.size,
    addedAt: new Date().toISOString(),
    source,
  };

  const cfg = loadConfig(base);
  cfg.wallpapers = [entry, ...cfg.wallpapers];
  if (activate) {
    cfg.kind = entry.kind;
    cfg.activeId = entry.id;
  }
  const saved = saveConfig(cfg, base);
  return { entry, config: saved, optimizedNote };
}

// Import an uploaded Buffer (from Wallpaper Studio drag-and-drop / clipboard paste).
export function importWallpaperBuffer(buffer, { filename = 'wallpaper.png', mime = '', name = null, source = 'upload', base = installDir(), activate = true, optimize = true } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Empty upload buffer');
  if (buffer.length > MAX_MEDIA_BYTES) {
    throw new Error(`Upload exceeds ${(MAX_MEDIA_BYTES / (1024 * 1024)).toFixed(0)} MB limit`);
  }
  const info = resolveMediaInfo(filename, mime);
  if (!info) throw new Error(`Unsupported media type (${mime || filename})`);

  const dir = wallpapersDir(base);
  mkdirSync(dir, { recursive: true });
  const id = makeId();
  const rawPath = path.join(dir, `${id}_raw${info.ext}`);
  writeFileSync(rawPath, buffer);
  try {
    return importWallpaperFile(rawPath, {
      base,
      name: name || path.basename(filename, path.extname(filename)) || 'Uploaded Wallpaper',
      source,
      activate,
      optimize,
    });
  } finally {
    rmSync(rawPath, { force: true });
  }
}

// Download a remote https:// image/video URL into the local wallpaper library.
export async function importWallpaperUrl(rawUrl, { base = installDir(), name = null, activate = true } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('Only http:// and https:// URLs are supported');
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (${res.status} ${res.statusText})`);
  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_MEDIA_BYTES) throw new Error('Remote media exceeds size limit');

  const contentType = res.headers.get('content-type') || '';
  const urlPath = decodeURIComponent(url.pathname || '');
  const guessedName = path.basename(urlPath) || 'remote-wallpaper';
  const info = resolveMediaInfo(guessedName, contentType);
  if (!info) throw new Error(`Remote resource is not a supported image/video (${contentType || guessedName})`);

  const buf = Buffer.from(await res.arrayBuffer());
  const cleanName = name || path.basename(guessedName, path.extname(guessedName)) || url.hostname;
  return importWallpaperBuffer(buf, {
    filename: `${cleanName}${info.ext}`,
    mime: info.mime,
    name: cleanName,
    source: 'url',
    base,
    activate,
  });
}

// Import the user's current macOS Desktop wallpaper.
export function importMacDesktopWallpaper({ base = installDir(), activate = true } = {}) {
  const macPath = getMacDesktopWallpaper();
  if (!macPath) {
    throw new Error('Could not detect current macOS Desktop wallpaper. Try selecting a file directly in Wallpaper Studio.');
  }
  const label = `macOS Desktop (${path.basename(macPath, path.extname(macPath))})`;
  return importWallpaperFile(macPath, { base, name: label, source: 'macos', activate, optimize: true });
}

export function selectWallpaper(idOrName, base = installDir()) {
  const cfg = loadConfig(base);
  const preset = PRESETS.find((p) => p.id === idOrName);
  if (preset) {
    cfg.kind = 'preset';
    cfg.preset = preset.id;
    return saveConfig(cfg, base);
  }
  const entry = cfg.wallpapers.find((w) => w.id === idOrName || w.name.toLowerCase() === String(idOrName).toLowerCase());
  if (!entry) throw new Error(`Wallpaper "${idOrName}" not found`);
  cfg.kind = entry.kind;
  cfg.activeId = entry.id;
  return saveConfig(cfg, base);
}

export function removeWallpaper(id, base = installDir()) {
  const cfg = loadConfig(base);
  const idx = cfg.wallpapers.findIndex((w) => w.id === id);
  if (idx === -1) return { removed: false, config: cfg };
  const [entry] = cfg.wallpapers.splice(idx, 1);
  const filePath = path.join(wallpapersDir(base), path.basename(entry.filename));
  rmSync(filePath, { force: true });
  if (cfg.activeId === id) {
    const next = cfg.wallpapers[0];
    if (next) {
      cfg.activeId = next.id;
      cfg.kind = next.kind;
    } else {
      cfg.activeId = null;
      cfg.kind = 'preset';
    }
  }
  return { removed: true, entry, config: saveConfig(cfg, base) };
}

export function mediaFilePath(filename, base = installDir()) {
  const clean = path.basename(String(filename || ''));
  if (!SAFE_FILENAME.test(clean)) return null;
  const full = path.join(wallpapersDir(base), clean);
  return existsSync(full) ? full : null;
}

export function libraryDiskUsage(base = installDir()) {
  const cfg = loadConfig(base);
  const totalBytes = cfg.wallpapers.reduce((sum, w) => sum + (w.size || 0), 0);
  return { count: cfg.wallpapers.length, totalBytes };
}
