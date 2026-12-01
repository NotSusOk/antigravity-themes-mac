// macOS-native utilities: zero external dependencies.
// Uses built-in macOS binaries (/usr/bin/sips, /usr/bin/osascript, /usr/bin/plutil,
// /bin/launchctl, /usr/bin/codesign) when available.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { macAppBundle } from './paths.mjs';

export const isMacOS = () => process.platform === 'darwin';
export const isAppleSilicon = () => process.platform === 'darwin' && process.arch === 'arm64';

export function hasSips() {
  return isMacOS() && existsSync('/usr/bin/sips');
}

function execSafe(cmd, args, timeout = 12000) {
  try {
    return {
      ok: true,
      stdout: execFileSync(cmd, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim(),
    };
  } catch (err) {
    return {
      ok: false,
      stdout: String(err.stdout ?? '').trim(),
      stderr: String(err.stderr ?? err.message ?? '').trim(),
      code: err.status ?? err.code ?? 1,
    };
  }
}

// Formats that Chromium cannot display natively but macOS `sips` converts effortlessly.
const SIPS_CONVERTIBLE = new Set(['.heic', '.heif', '.tiff', '.tif', '.bmp', '.pict', '.psd']);
// Raster image formats `sips` can safely inspect & downscale if oversized (>3840px).
const SIPS_RESIZABLE = new Set(['.jpg', '.jpeg', '.png']);

export function readImageDimensions(filePath) {
  if (!hasSips()) return null;
  const res = execSafe('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath], 5000);
  if (!res.ok) return null;
  const w = Number((res.stdout.match(/pixelWidth:\s*(\d+)/) || [])[1]);
  const h = Number((res.stdout.match(/pixelHeight:\s*(\d+)/) || [])[1]);
  return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? { width: w, height: h } : null;
}

// On macOS, converts HEIC/HEIF/TIFF/BMP to JPEG and optionally caps giant photos
// (>3840px on the longest edge) so Apple Silicon Retina GPU textures stay fast and lean.
// Returns { filePath, ext, mime, converted, resized } or null if no sips transform was applied.
export function optimizeImageWithSips(srcPath, destDir, baseId, { maxDimension = 3840, quality = 88 } = {}) {
  if (!hasSips()) return null;
  const ext = path.extname(srcPath).toLowerCase();
  const needsConvert = SIPS_CONVERTIBLE.has(ext);
  let needsResize = false;

  if (!needsConvert && SIPS_RESIZABLE.has(ext)) {
    const dims = readImageDimensions(srcPath);
    if (dims && Math.max(dims.width, dims.height) > maxDimension) {
      needsResize = true;
    }
  }

  if (!needsConvert && !needsResize) return null;

  mkdirSync(destDir, { recursive: true });
  const keepPng = ext === '.png';
  const outExt = keepPng ? '.png' : '.jpg';
  const outFormat = keepPng ? 'png' : 'jpeg';
  const outMime = keepPng ? 'image/png' : 'image/jpeg';
  const outPath = path.join(destDir, `${baseId}${outExt}`);

  const args = ['-s', 'format', outFormat];
  if (!keepPng) args.push('-s', 'formatOptions', String(quality));
  if (needsResize || needsConvert) {
    const dims = readImageDimensions(srcPath);
    if (dims && Math.max(dims.width, dims.height) > maxDimension) {
      args.push('-Z', String(maxDimension));
      needsResize = true;
    }
  }
  args.push(srcPath, '--out', outPath);

  const res = execSafe('/usr/bin/sips', args, 20000);
  if (!res.ok || !existsSync(outPath)) return null;
  return { filePath: outPath, ext: outExt, mime: outMime, converted: needsConvert, resized: needsResize };
}

// Recursively search a parsed Sonoma/Sequoia Wallpaper Index.plist JSON tree for a file:// URL or image path.
export function extractWallpaperPathFromIndex(node) {
  if (!node || typeof node !== 'object') return null;
  if (typeof node.relative === 'string' && node.relative.startsWith('file://')) {
    try {
      const p = decodeURIComponent(new URL(node.relative).pathname);
      if (p && existsSync(p)) return p;
    } catch { /* ignore malformed URL */ }
  }
  for (const val of Object.values(node)) {
    if (typeof val === 'string') {
      if (val.startsWith('file://')) {
        try {
          const p = decodeURIComponent(new URL(val).pathname);
          if (p && /\.(heic|heif|jpe?g|png|webp|avif|tiff?|mov|mp4)$/i.test(p) && existsSync(p)) return p;
        } catch { /* ignore */ }
      } else if (val.startsWith('/') && /\.(heic|heif|jpe?g|png|webp|avif|tiff?|mov|mp4)$/i.test(val) && existsSync(val)) {
        return val;
      }
    } else if (val && typeof val === 'object') {
      const found = extractWallpaperPathFromIndex(val);
      if (found) return found;
    }
  }
  return null;
}

// Detect the user's current macOS Desktop wallpaper path.
export function getMacDesktopWallpaper() {
  if (!isMacOS()) return null;

  // 1. System Events AppleScript (works across macOS 12–26 for user-chosen images)
  const osa = execSafe('/usr/bin/osascript', [
    '-e',
    'tell application "System Events" to get picture of first desktop',
  ], 5000);
  if (osa.ok && osa.stdout && osa.stdout !== 'missing value') {
    const candidate = osa.stdout.replace(/^POSIX file\s+"?|"$/g, '').trim();
    if (candidate && existsSync(candidate)) {
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch { /* ignore */ }
    }
  }

  // 2. macOS 14+ (Sonoma / Sequoia / Tahoe) Wallpaper Store Index.plist
  const indexPlist = path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.wallpaper', 'Store', 'Index.plist');
  if (existsSync(indexPlist) && existsSync('/usr/bin/plutil')) {
    const jsonRes = execSafe('/usr/bin/plutil', ['-convert', 'json', '-o', '-', indexPlist], 5000);
    if (jsonRes.ok && jsonRes.stdout) {
      try {
        const parsed = JSON.parse(jsonRes.stdout);
        const found = extractWallpaperPathFromIndex(parsed);
        if (found) return found;
      } catch { /* ignore parse errors */ }
    }
  }

  // 3. Fallback: pick a default macOS system wallpaper if present
  const fallbacks = [
    '/System/Library/Desktop Pictures/Sequoia.heic',
    '/System/Library/Desktop Pictures/Sonoma.heic',
    '/System/Library/Desktop Pictures/Ventura Graphic.heic',
    '/System/Library/Desktop Pictures/Monterey Graphic.heic',
  ];
  for (const fb of fallbacks) {
    if (existsSync(fb)) return fb;
  }
  return null;
}

// Inspect Antigravity.app code signature & ElectronAsarIntegrity on macOS.
export function inspectMacAppBundle(bundlePath = macAppBundle()) {
  if (!isMacOS()) return { supported: false };
  const exists = existsSync(bundlePath);
  if (!exists) return { supported: true, exists: false, bundlePath };

  const plistPath = path.join(bundlePath, 'Contents', 'Info.plist');
  let hasAsarIntegrity = false;
  let version = null;
  if (existsSync(plistPath)) {
    try {
      const plist = readFileSync(plistPath, 'utf8');
      hasAsarIntegrity = plist.includes('ElectronAsarIntegrity');
      const m = plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
      if (m) version = m[1];
    } catch { /* ignore */ }
  }

  const cs = execSafe('/usr/bin/codesign', ['-dv', bundlePath], 5000);
  const infoText = `${cs.stdout}\n${cs.stderr}`;
  const hardenedRuntime = /flags=.*\(runtime\)/i.test(infoText);
  const sealedResources = /Sealed Resources/i.test(infoText);
  const signed = cs.ok || /Identifier=/i.test(infoText);

  return {
    supported: true,
    exists: true,
    bundlePath,
    version,
    signed,
    hardenedRuntime,
    sealedResources,
    hasAsarIntegrity,
    // Modifying files inside a sealed, notarized Hardened Runtime .app breaks its signature.
    nativePatchUnsafe: signed && (sealedResources || hardenedRuntime || hasAsarIntegrity),
  };
}

// macOS LaunchAgent lifecycle via launchctl (bootstrap / bootout on gui/<uid>).
export function launchctlDomain() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
  return `gui/${uid}`;
}

export function launchctlBootout(label, plistPath) {
  if (!isMacOS()) return false;
  const domain = launchctlDomain();
  const res = execSafe('/bin/launchctl', ['bootout', `${domain}/${label}`], 5000);
  if (res.ok) return true;
  if (plistPath && existsSync(plistPath)) {
    const res2 = execSafe('/bin/launchctl', ['bootout', domain, plistPath], 5000);
    if (res2.ok) return true;
  }
  return false;
}

export function launchctlBootstrap(label, plistPath) {
  if (!isMacOS() || !existsSync(plistPath)) return { ok: false, error: 'Not macOS or plist missing' };
  const domain = launchctlDomain();
  // Cleanly unload any stale registration first so bootstrap never returns EIO/already loaded.
  launchctlBootout(label, plistPath);
  const res = execSafe('/bin/launchctl', ['bootstrap', domain, plistPath], 8000);
  if (res.ok) {
    execSafe('/bin/launchctl', ['kickstart', '-k', `${domain}/${label}`], 5000);
    return { ok: true };
  }
  return { ok: false, error: res.stderr || `launchctl exited with ${res.code}` };
}

export function launchctlIsLoaded(label) {
  if (!isMacOS()) return false;
  const res = execSafe('/bin/launchctl', ['print', `${launchctlDomain()}/${label}`], 4000);
  return res.ok;
}

export function macOSVersion() {
  if (!isMacOS()) return null;
  const res = execSafe('/usr/bin/sw_vers', ['-productVersion'], 3000);
  return res.ok ? res.stdout : os.release();
}
