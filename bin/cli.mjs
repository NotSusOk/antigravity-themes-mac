#!/usr/bin/env node
// antigravity-themes-mac (agtm): macOS-optimized themes + universal custom wallpaper engine.
import { randomUUID } from 'node:crypto';
import {
  appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, watch as watchFiles, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  PROBE_SCRIPT, REMOVE_SCRIPT, ROOT, frameScript, openStudioScript, pageScript, selectScript, wallpaperSyncScript,
} from '../lib/bundle.mjs';
import { evaluateEverywhere, readPort, scriptFor, watch } from '../lib/injector.mjs';
import {
  APP_NAME, LAUNCH_AGENT_LABEL, appResourcesDir, installDir, logFile, macAppBundle, portFile, stateFile, wallpapersDir,
} from '../lib/paths.mjs';
import { autostartFile, hasAutostart, launch, removeAutostart, writeAutostart } from '../lib/autostart.mjs';
import { appState, buildId, ensureApp, patchApp, removeLegacyArchive, restoreArchive, unpatchApp } from '../lib/native.mjs';
import { installKeeperPlugin, installSidecarPlugin, pluginDir, pluginMode, removePlugin } from '../lib/plugin.mjs';
import { removeTree } from '../lib/asar.mjs';
import { createDaemonServer, listenLocalhost } from '../lib/media-server.mjs';
import {
  DEFAULT_CONFIG, PRESETS, importMacDesktopWallpaper, importWallpaperFile, importWallpaperUrl,
  libraryDiskUsage, loadConfig, patchConfig, removeWallpaper, saveConfig, selectWallpaper,
} from '../lib/wallpaper-store.mjs';
import {
  hasSips, inspectMacAppBundle, isAppleSilicon, isMacOS, launchctlIsLoaded, macOSVersion,
} from '../lib/macos.mjs';

const NAME = APP_NAME;
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const [command = 'help', ...args] = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const flagVal = (flag) => {
  const i = args.indexOf(flag);
  if (i !== -1 && i + 1 < args.length && !args[i + 1].startsWith('--')) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1) : null;
};
const say = (line = '') => console.log(line);
function fail(message) {
  console.error(`${NAME}: ${message}`);
  process.exit(1);
}

if (typeof WebSocket !== 'function') {
  fail(`Node.js 22 or newer is needed (this is ${process.version}). On macOS: brew install node`);
}

// ---- Daemon control helpers -------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function readState() {
  try { return JSON.parse(readFileSync(stateFile(), 'utf8')); } catch { return null; }
}
async function running() {
  const state = readState();
  if (!state) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${state.port}/ping?token=${state.token}`, { signal: AbortSignal.timeout(1000) });
    if (res.ok) return state;
  } catch {}
  return null;
}
async function stopBackground() {
  const state = await running();
  if (!state) return false;
  try {
    await fetch(`http://127.0.0.1:${state.port}/stop?token=${state.token}`, { method: 'POST', signal: AbortSignal.timeout(2000) });
  } catch {}
  for (let i = 0; i < 30 && await running(); i++) await sleep(100);
  return true;
}
async function startBackground(cli) {
  mkdirSync(installDir(), { recursive: true });
  launch(process.execPath, cli);
  for (let i = 0; i < 100; i++) {
    const state = await running();
    if (state) return state;
    await sleep(100);
  }
  return null;
}

// Push updated wallpaper config live into all open windows (via running daemon or direct CDP)
async function pushConfigLive(cfg) {
  const state = await running();
  if (state) {
    const apiUrl = `http://127.0.0.1:${state.port}`;
    try {
      await fetch(`${apiUrl}/reload?token=${state.token}`, { method: 'POST', signal: AbortSignal.timeout(3000) });
      const results = await evaluateEverywhere(wallpaperSyncScript(cfg, apiUrl, state.token));
      return results.filter((r) => r.value === 'ok').length;
    } catch {
      return 0;
    }
  }
  try {
    const results = await evaluateEverywhere(wallpaperSyncScript(cfg, null, null));
    return results.filter((r) => r.value === 'ok').length;
  } catch {
    return 0;
  }
}

// ---- Foreground / Daemon runner ---------------------------------------------
async function run() {
  const other = await running();
  if (other) {
    say(`Already running (process ${other.pid}, port ${other.port}).`);
    return;
  }
  const dataDir = installDir();
  mkdirSync(dataDir, { recursive: true });
  const token = randomUUID();
  let watcher = null;
  let serverUrl = null;

  const logPath = logFile(dataDir);
  mkdirSync(path.dirname(logPath), { recursive: true });
  try { if (statSync(logPath).size > 512 * 1024) rmSync(logPath); } catch {}
  const log = (line) => {
    const entry = `${new Date().toISOString()} ${line}`;
    say(entry);
    try { appendFileSync(logPath, `${entry}\n`); } catch {}
  };

  const server = createDaemonServer({
    token,
    version: pkg.version,
    dataDir,
    onStop: () => {
      watcher?.stop();
      server.close();
      process.exit(0);
    },
    onReload: async () => {
      if (watcher) await watcher.reload();
    },
    onConfigChange: (cfg) => {
      watcher?.pushWallpaper(cfg, serverUrl, token).catch((err) => log(err.message));
    },
  });

  const { port, url } = await listenLocalhost(server, 0);
  serverUrl = url;
  writeFileSync(stateFile(dataDir), JSON.stringify({
    pid: process.pid,
    port,
    token,
    version: pkg.version,
    mode: has('--exit-on-gone') ? 'sidecar' : 'daemon',
  }));
  process.on('exit', () => {
    if (readState()?.token === token) rmSync(stateFile(dataDir), { force: true });
  });
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      watcher?.stop();
      server.close();
      process.exit(0);
    });
  }
  setInterval(() => {
    if (readState()?.token !== token) {
      watcher?.stop();
      server.close();
      process.exit(0);
    }
  }, 2500);
  process.on('uncaughtException', (err) => {
    log(err.stack || err.message);
    process.exit(1);
  });

  log(`${NAME} ${pkg.version} running from ${ROOT} (media server ${url})`);
  const getSource = () => scriptFor({
    page: pageScript(ROOT, { apiUrl: serverUrl, apiToken: token, dataDir, wallpaperConfig: loadConfig(dataDir) }),
    frame: frameScript(ROOT),
  });

  watcher = watch({
    getSource,
    log,
    onGone: has('--exit-on-gone') ? () => { server.close(); process.exit(0); } : null,
  });

  if (has('--dev')) {
    let timer;
    for (const dir of ['src', 'themes', 'vendor']) {
      watchFiles(path.join(ROOT, dir), { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => watcher.reload().catch((err) => log(err.message)), 150);
      });
    }
    log('--dev: live reloading on changes to src/, themes/, and vendor/');
  }
}

// ---- Install / Uninstall ----------------------------------------------------
const RUNTIME = ['bin', 'lib', 'src', 'themes', 'vendor', 'package.json', 'README.md', 'LICENSE', 'NOTICE'];
const isThemed = (result) => Boolean(result.value && JSON.parse(result.value));
const PROBE = scriptFor({ page: PROBE_SCRIPT, frame: PROBE_SCRIPT });

async function themedWindows() {
  let results = [];
  for (let i = 0; i < 40; i++) {
    results = await evaluateEverywhere(PROBE);
    if (results.length && results.every(isThemed)) break;
    await sleep(200);
  }
  return { themed: results.filter(isThemed).length, total: results.length };
}

async function installSidecar() {
  if (await stopBackground()) say('Stopped previous background daemon.');
  const removedAuto = removeAutostart();
  if (removedAuto) say(`Removed LaunchAgent: ${removedAuto}`);

  const dest = installSidecarPlugin(ROOT, { version: pkg.version });
  say(`Installed signature-safe Antigravity Sidecar Plugin: ${dest}`);
  say('  Zero modifications to /Applications/Antigravity.app, zero LaunchAgent.');
  say('  Antigravity starts it automatically on launch and stops it when you quit.');

  // Also apply immediately to currently open windows if Antigravity is running
  try {
    const cfg = loadConfig();
    const results = await evaluateEverywhere(scriptFor({
      page: pageScript(ROOT, { wallpaperConfig: cfg }),
      frame: frameScript(ROOT),
    }));
    const ok = results.filter((r) => !r.error).length;
    if (ok) say(`Applied immediately to ${ok} open target(s). Restart Antigravity once to activate live sidecar media streaming.`);
  } catch {
    say('Antigravity is not open: themes and Wallpaper Studio will start automatically on next launch.');
  }
  say('Done.');
}

async function installNative() {
  if (isMacOS()) {
    const bundle = inspectMacAppBundle();
    if (bundle.nativePatchUnsafe && !has('--force')) {
      fail(
        `Refusing to patch ${bundle.bundlePath} on macOS: it has a sealed Apple code signature`
        + `${bundle.hasAsarIntegrity ? ' + ElectronAsarIntegrity' : ''}. Modifying Contents/Resources breaks notarization & TCC permissions.\n`
        + `Use signature-safe macOS install instead:\n`
        + `  node bin/cli.mjs install            (LaunchAgent + full live Wallpaper Studio)\n`
        + `  node bin/cli.mjs install --sidecar  (Antigravity Plugin Sidecar, zero LaunchAgent)\n`
        + `If you understand the risk and still insist, re-run with --native --force.`
      );
    }
  }
  const resources = appResourcesDir();
  if (!existsSync(path.join(resources, 'app.asar')) && !existsSync(path.join(resources, 'app'))) {
    fail(`Could not find Antigravity resources at ${resources}. Is Antigravity installed?`);
  }
  if (await stopBackground()) say('Stopped previous background process.');
  const entry = removeAutostart();
  if (entry) say(`Removed logon entry: ${entry}`);

  const page = pageScript(ROOT), frame = frameScript(ROOT), build = buildId(page, frame);
  try {
    if (restoreArchive(resources)) say("Restored app.asar from an earlier patch.");
  } catch (err) {
    say(`app.asar is locked (${err.code || err.message}); continuing with resources/app.`);
  }
  removeLegacyArchive(resources);
  if (ensureApp(resources)) say(`Extracted app to ${path.join(resources, 'app')}.`);
  const { appVersion } = patchApp(path.join(resources, 'app'), { page, frame, build });
  say(`Patched Antigravity ${appVersion}.`);
  say(`Keeper plugin: ${installKeeperPlugin(ROOT, { build, version: pkg.version })}`);

  try {
    const results = await evaluateEverywhere(scriptFor({ page, frame }));
    say(`Applied to ${results.filter((r) => !r.error).length} open window(s) and pane(s).`);
  } catch {
    say('Antigravity is not open: themes appear on next launch.');
  }
  say('Done.');
}

async function install() {
  if (has('--sidecar')) return installSidecar();
  if (has('--native')) return installNative();

  const dir = installDir();
  const same = path.resolve(dir) === path.resolve(ROOT);
  const wasRunning = await stopBackground();
  removePlugin(); // Avoid running sidecar + LaunchAgent simultaneously

  if (!same) {
    mkdirSync(dir, { recursive: true });
    for (const entry of RUNTIME) {
      const from = path.join(ROOT, entry);
      if (!existsSync(from)) continue;
      rmSync(path.join(dir, entry), { recursive: true, force: true });
      cpSync(from, path.join(dir, entry), { recursive: true });
    }
  }
  // Ensure default config exists on disk
  saveConfig(loadConfig(dir), dir);

  const cli = path.join(dir, 'bin', 'cli.mjs');
  say(`Installed ${NAME} ${pkg.version} in ${dir}`);

  const permanent = !has('--no-autostart');
  let state = null;
  if (permanent) {
    const res = writeAutostart(process.execPath, cli, { activate: true });
    say(`Autostart entry: ${res.file}${isMacOS() ? (res.activated ? ' (loaded via launchctl)' : ` (written; launchctl note: ${res.error || 'fallback spawn'})`) : ''}`);
    if (isMacOS() && res.activated) {
      for (let i = 0; i < 40; i++) {
        state = await running();
        if (state) break;
        await sleep(100);
      }
    }
  } else {
    removeAutostart();
    say('Not started at logon (--no-autostart).');
  }

  if (!state) state = await startBackground(cli);
  if (!state) fail(`Could not start the background service; see ${logFile()}`);
  say(`${wasRunning ? 'Restarted' : 'Started'} background service + local Wallpaper Media Server (pid ${state.pid}, port ${state.port}).`);

  let windows = null;
  try { windows = await themedWindows(); } catch {}
  if (!windows?.total) say('Antigravity is not open: themes & Wallpaper Studio apply automatically when it starts.');
  else if (!windows.themed) fail(`Antigravity is open, but no window got themed; see ${logFile()}`);
  else say(`Applied to ${windows.themed} of ${windows.total} Antigravity window(s) and pane(s).`);

  say();
  if (isMacOS()) {
    say('macOS shortcuts inside Antigravity:');
    say('  ⌥⌘W   Open Wallpaper Studio (drop ANY image/HEIC/GIF/MP4/MOV, paste ⌘V, or sync Mac wallpaper)');
    say('  ⌥⌘T   Cycle themes   ·   ⌥⌘B   Toggle wallpaper backdrop');
    say('Or click the Theme pill in the title bar (right-click for Wallpaper Studio).');
  }
  say('Done.');
}

async function uninstall() {
  const plugin = removePlugin();
  if (plugin) say(`Removed plugin: ${plugin}`);
  if (await stopBackground()) say('Stopped background service.');

  let open = false;
  try {
    const results = await evaluateEverywhere(REMOVE_SCRIPT);
    open = true;
    say(`Restored ${results.filter((r) => !r.error).length} open window(s) to default Antigravity.`);
  } catch {
    say('Antigravity is not running.');
  }

  const entry = removeAutostart();
  if (entry) say(`Removed autostart entry: ${entry}`);

  const dir = installDir();
  if (existsSync(dir)) {
    if (has('--purge')) {
      removeTree(dir);
      say(`Deleted ${dir} (including saved wallpapers).`);
    } else {
      for (const item of [...RUNTIME, 'run.json', 'run.log', 'start.vbs']) {
        rmSync(path.join(dir, item), { recursive: true, force: true });
      }
      say(`Removed runtime from ${dir}. Kept your saved wallpapers in ${wallpapersDir(dir)} (pass --purge to delete them).`);
    }
  }

  const resources = appResourcesDir();
  try { if (restoreArchive(resources)) say('Restored app.asar.'); } catch {}
  removeLegacyArchive(resources);
  const appDir = path.join(resources, 'app');
  if (existsSync(appDir) && existsSync(path.join(appDir, 'agy-themes.json'))) {
    if (open) {
      unpatchApp(appDir);
      say(`Unpatched ${appDir}. Close Antigravity and run uninstall again to remove extracted app folder.`);
    } else {
      removeTree(appDir);
      say(`Removed extracted ${appDir}.`);
    }
  }
  say('Done.');
}

// ---- Theme & Wallpaper commands ---------------------------------------------
async function on() {
  const state = await running();
  const cfg = loadConfig();
  const runtime = state
    ? { apiUrl: `http://127.0.0.1:${state.port}`, apiToken: state.token, wallpaperConfig: cfg }
    : { wallpaperConfig: cfg };
  const results = await evaluateEverywhere(scriptFor({ page: pageScript(ROOT, runtime), frame: frameScript(ROOT) }));
  say(`Applied to ${results.filter((r) => !r.error).length} window(s) and pane(s).`);
}

async function off() {
  if (await stopBackground()) say('Stopped background service.');
  const results = await evaluateEverywhere(REMOVE_SCRIPT);
  say(`Removed from ${results.filter((r) => !r.error).length} window(s).`);
}

async function theme() {
  const index = JSON.parse(readFileSync(path.join(ROOT, 'themes', 'index.json'), 'utf8'));
  const key = args.find((a) => !a.startsWith('-'));
  if (!key) {
    say('Available themes:');
    for (const o of index.options) say(`  ${o.key.padEnd(14)} ${o.name}`);
    say('\nSwitch with: node bin/cli.mjs theme <key>');
    return;
  }
  if (!index.options.some((o) => o.key === key)) fail(`Unknown theme "${key}". Run "theme" to list them.`);
  const results = await evaluateEverywhere(selectScript(key));
  const ok = results.filter((r) => r.value === 'ok').length;
  if (!ok) fail('No themed Antigravity window found. Is the service running? Try "status".');
  say(`Switched ${ok} window(s) to ${key}.`);
}

async function wallpaper() {
  const sub = args[0] || 'list';
  const rest = args.slice(1);

  if (sub === 'set') {
    const target = rest.find((a) => !a.startsWith('-'));
    if (!target) fail('Usage: wallpaper set <path-to-image-or-video | https://url>');
    let res;
    if (/^https?:\/\//i.test(target)) {
      say(`Downloading ${target}…`);
      res = await importWallpaperUrl(target, { name: flagVal('--name') });
    } else {
      res = importWallpaperFile(target, { name: flagVal('--name') });
    }
    const synced = await pushConfigLive(res.config);
    say(`Wallpaper set: ${res.entry.name} (${res.entry.kind}, ${(res.entry.size / 1024).toFixed(1)} KB${res.optimizedNote ? `, ${res.optimizedNote}` : ''})`);
    if (synced) say(`Updated ${synced} open Antigravity window(s) live.`);
    else say('Saved to library. Start the service or open Antigravity to see it.');
    return;
  }

  if (sub === 'macos' || sub === 'desktop') {
    if (!isMacOS()) fail('macOS desktop wallpaper sync is only available on macOS.');
    const res = importMacDesktopWallpaper();
    const synced = await pushConfigLive(res.config);
    say(`Synced macOS Desktop wallpaper: ${res.entry.name} (${(res.entry.size / 1024).toFixed(1)} KB${res.optimizedNote ? `, ${res.optimizedNote}` : ''})`);
    if (synced) say(`Updated ${synced} open Antigravity window(s) live.`);
    return;
  }

  if (sub === 'preset') {
    const id = rest[0];
    if (!id) {
      say('macOS Studio Presets:');
      for (const p of PRESETS) say(`  ${p.id.padEnd(18)} ${p.name} (${p.surfaceTint})`);
      return;
    }
    if (!PRESETS.some((p) => p.id === id)) fail(`Unknown preset "${id}". Run "wallpaper preset" to list them.`);
    const cfg = patchConfig({ kind: 'preset', preset: id });
    const synced = await pushConfigLive(cfg);
    say(`Applied preset "${id}"${synced ? ` to ${synced} window(s)` : ''}.`);
    return;
  }

  if (sub === 'gradient') {
    const css = rest.join(' ').trim();
    if (!css) fail('Usage: wallpaper gradient "linear-gradient(135deg, #0f172a, #312e81)"');
    const cfg = patchConfig({ kind: 'gradient', gradient: css });
    const synced = await pushConfigLive(cfg);
    say(`Applied custom gradient${synced ? ` to ${synced} window(s)` : ''}.`);
    return;
  }

  if (sub === 'color') {
    const hex = rest[0];
    if (!hex || !/^#[0-9a-fA-F]{3,8}$/.test(hex)) fail('Usage: wallpaper color "#0d1117"');
    const cfg = patchConfig({ kind: 'color', color: hex });
    const synced = await pushConfigLive(cfg);
    say(`Applied solid color ${hex}${synced ? ` to ${synced} window(s)` : ''}.`);
    return;
  }

  if (sub === 'tune') {
    const patch = {};
    const numFlag = (f, key) => { const v = flagVal(f); if (v !== null) patch[key] = Number(v); };
    const boolFlag = (f, key) => {
      const v = flagVal(f);
      if (v !== null) patch[key] = /^(1|true|on|yes)$/i.test(v);
      else if (has(f)) patch[key] = true;
    };
    numFlag('--dim', 'dim');
    numFlag('--blur', 'bgBlur');
    numFlag('--glass', 'glassOpacity');
    numFlag('--glass-blur', 'glassBlur');
    numFlag('--brightness', 'brightness');
    numFlag('--saturation', 'saturation');
    numFlag('--vignette', 'vignette');
    numFlag('--video-speed', 'videoSpeed');
    const fit = flagVal('--fit');
    if (fit) patch.fit = fit;
    const pos = flagVal('--pos');
    if (pos) {
      const [x, y] = pos.split(',').map(Number);
      if (Number.isFinite(x)) patch.posX = x;
      if (Number.isFinite(y)) patch.posY = y;
    }
    const tint = flagVal('--tint');
    if (tint) patch.surfaceTint = tint;
    const accent = flagVal('--accent');
    if (accent === 'auto') patch.accentAuto = true;
    else if (accent) { patch.accentAuto = false; patch.accent = accent; }
    boolFlag('--all-themes', 'applyToAllThemes');
    boolFlag('--battery-saver', 'batterySaver');
    boolFlag('--full-glass', 'fullGlassCards');
    if (!Object.keys(patch).length) fail('Pass at least one flag: --dim, --blur, --glass, --glass-blur, --brightness, --saturation, --vignette, --fit, --pos, --tint, --accent, --all-themes, --battery-saver, --full-glass');
    const cfg = patchConfig(patch);
    const synced = await pushConfigLive(cfg);
    say(`Updated wallpaper settings${synced ? ` across ${synced} open window(s)` : ''}.`);
    return;
  }

  if (sub === 'use') {
    const id = rest[0];
    if (!id) fail('Usage: wallpaper use <id-or-name-or-preset>');
    const cfg = selectWallpaper(id);
    const synced = await pushConfigLive(cfg);
    say(`Selected "${id}"${synced ? ` across ${synced} window(s)` : ''}.`);
    return;
  }

  if (sub === 'remove' || sub === 'rm') {
    const id = rest[0];
    if (!id) fail('Usage: wallpaper remove <id>');
    const res = removeWallpaper(id);
    if (!res.removed) fail(`Wallpaper "${id}" not found.`);
    await pushConfigLive(res.config);
    say(`Removed ${res.entry.name} (${res.entry.id}).`);
    return;
  }

  if (sub === 'open' || sub === 'studio') {
    const results = await evaluateEverywhere(openStudioScript());
    const ok = results.filter((r) => r.value === 'ok').length;
    if (!ok) fail('No themed Antigravity window found. Run "install" or "on" first.');
    say(`Opened Wallpaper Studio in ${ok} window(s).`);
    return;
  }

  if (sub === 'clear' || sub === 'reset') {
    const current = loadConfig();
    const cfg = saveConfig({ ...DEFAULT_CONFIG, wallpapers: current.wallpapers });
    const synced = await pushConfigLive(cfg);
    say(`Reset wallpaper tuning to defaults (kept ${cfg.wallpapers.length} saved item(s))${synced ? ` and synced ${synced} window(s)` : ''}.`);
    return;
  }

  // Default: list
  const cfg = loadConfig();
  const activeEntry = cfg.wallpapers.find((w) => w.id === cfg.activeId);
  say(`Active mode:   ${cfg.kind}${cfg.kind === 'preset' ? ` (${cfg.preset})` : activeEntry ? ` (${activeEntry.name})` : ''}`);
  say(`Tuning:        dim=${Math.round(cfg.dim * 100)}%  bgBlur=${cfg.bgBlur}px  glass=${Math.round(cfg.glassOpacity * 100)}%  glassBlur=${cfg.glassBlur}px  tint=${cfg.surfaceTint}`);
  say(`macOS options: allThemes=${cfg.applyToAllThemes ? 'on' : 'off'}  batterySaver=${cfg.batterySaver ? 'on' : 'off'}  fullGlassCards=${cfg.fullGlassCards ? 'on' : 'off'}`);
  say(`\nSaved library (${cfg.wallpapers.length}) in ${wallpapersDir()}:`);
  if (!cfg.wallpapers.length) {
    say('  (empty — add one with "wallpaper set <file>", "wallpaper macos", or press ⌥⌘W in Antigravity)');
  } else {
    for (const w of cfg.wallpapers) {
      const mark = w.id === cfg.activeId && (cfg.kind === 'image' || cfg.kind === 'video') ? '*' : ' ';
      say(`  ${mark} ${w.id}  [${w.kind.padEnd(5)}]  ${(w.size / 1024).toFixed(0).padStart(6)} KB  ${w.name}`);
    }
  }
}

// ---- Status & macOS Doctor --------------------------------------------------
async function status() {
  const dir = installDir();
  let installed = null;
  try { installed = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version; } catch {}
  const pMode = pluginMode();
  const state = await running();
  const cfg = loadConfig();
  const usage = libraryDiskUsage();

  say(`Package:     ${NAME} ${pkg.version}`);
  say(`Install dir: ${installed ? `${dir} (v${installed})` : 'not installed'}`);
  say(`LaunchAgent: ${hasAutostart() ? `${autostartFile()}${isMacOS() ? ` (${launchctlIsLoaded(LAUNCH_AGENT_LABEL) ? 'loaded' : 'not loaded'})` : ''}` : 'no'}`);
  say(`Plugin:      ${pMode ? `${pluginDir()} (${pMode})` : 'no'}`);
  say(`Service:     ${state ? `running (pid ${state.pid}, port ${state.port}, mode ${state.mode || 'daemon'})` : 'not running'}`);
  say(`Wallpaper:   ${cfg.kind}${cfg.kind === 'preset' ? `:${cfg.preset}` : ''} (${usage.count} saved, ${(usage.totalBytes / (1024 * 1024)).toFixed(1)} MB)`);

  try {
    const port = readPort();
    const results = await evaluateEverywhere(PROBE, port);
    say(`Antigravity: running on port ${port}, ${results.length} target(s)`);
    for (const r of results) {
      const host = r.value ? JSON.parse(r.value) : null;
      say(`  ${host ? `themed (${host.theme}${host.wallpaper ? `, bg: ${host.wallpaper.activeName}` : ''})` : 'not themed'}  ${r.url}`);
    }
  } catch (err) {
    say(`Antigravity: ${existsSync(portFile()) ? err.message : `not running (no ${portFile()})`}`);
  }

  say();
  if ((installed && hasAutostart() && state) || pMode === 'sidecar') {
    say('OK: permanent and signature-safe.');
  } else {
    say('Not permanent yet. Run: node bin/cli.mjs install  (or install --sidecar)');
    process.exitCode = 1;
  }
}

async function doctor() {
  say(`${NAME} ${pkg.version} — macOS Diagnostics\n`);
  const check = (label, ok, detail) => say(`  [${ok ? 'OK' : '!!'}] ${label.padEnd(24)} ${detail}`);

  check('Node.js', typeof WebSocket === 'function', `${process.version} (${process.arch})`);
  check('Operating System', isMacOS(), isMacOS() ? `macOS ${macOSVersion()} (${isAppleSilicon() ? 'Apple Silicon' : process.arch})` : `${process.platform} (${process.arch})`);
  if (isMacOS()) {
    check('macOS sips (HEIC/4K)', hasSips(), hasSips() ? '/usr/bin/sips ready' : 'missing');
    const appInfo = inspectMacAppBundle(macAppBundle());
    check('Antigravity.app', appInfo.exists, appInfo.exists
      ? `${appInfo.bundlePath} (v${appInfo.version || '?'}${appInfo.nativePatchUnsafe ? ', sealed signature + Hardened Runtime -> LaunchAgent/Sidecar recommended' : ''})`
      : `Not found at ${appInfo.bundlePath}`);
    check('LaunchAgent', hasAutostart(), hasAutostart() ? `${autostartFile()} (${launchctlIsLoaded(LAUNCH_AGENT_LABEL) ? 'loaded' : 'unloaded'})` : 'not installed');
  }
  const pMode = pluginMode();
  check('Antigravity Plugin', Boolean(pMode), pMode ? `${pMode} at ${pluginDir()}` : 'not installed');
  const state = await running();
  check('Media & Theme Daemon', Boolean(state), state ? `running pid ${state.pid} on http://127.0.0.1:${state.port}` : 'stopped');
  const hasPort = existsSync(portFile());
  check('DevToolsActivePort', hasPort, hasPort ? portFile() : `not found (${portFile()})`);
  const usage = libraryDiskUsage();
  check('Wallpaper Library', true, `${usage.count} item(s), ${(usage.totalBytes / (1024 * 1024)).toFixed(2)} MB in ${wallpapersDir()}`);
}

function help() {
  say(`${NAME} ${pkg.version} — macOS-optimized themes & universal wallpaper engine for Antigravity Desktop

Usage: node bin/cli.mjs <command>   (or: agtm <command>)

Setup & Service (Signature-Safe on macOS):
  install                   Install LaunchAgent + live Wallpaper Media Server (recommended on macOS)
  install --sidecar         Install as Antigravity Plugin Sidecar (zero LaunchAgent, runs only with app)
  install --native          Patch app resources (Windows/Linux; guarded on macOS, requires --force)
  uninstall [--purge]       Remove service, LaunchAgent, and plugin (--purge deletes saved wallpapers)
  start | stop | on | off   Control the live theme & media service
  run [--dev]               Run in foreground (--dev live-reloads src/, themes/, vendor/)
  status | doctor           Show live state or run macOS diagnostics

Themes:
  theme [key]               List themes or switch all windows live (wallpaper, matte, nordic, paper, md3e-*)

Wallpapers (Use ANY background you want):
  wallpaper open            Open the in-app Wallpaper Studio (shortcut inside app: ⌥⌘W)
  wallpaper set <path|url>  Set ANY image (JPG/PNG/WebP/AVIF/GIF/HEIC/SVG), video (MP4/MOV/WebM), or URL
  wallpaper macos           Sync your current macOS Desktop wallpaper in one command
  wallpaper preset [id]     List or apply a macOS Studio mesh preset
  wallpaper gradient <css>  Apply any CSS gradient
  wallpaper color <#hex>    Apply any solid color
  wallpaper tune [flags]    Tune --dim, --blur, --glass, --glass-blur, --brightness, --saturation,
                            --vignette, --fit, --pos X,Y, --tint, --accent, --all-themes, --battery-saver
  wallpaper list | use <id> | remove <id> | clear`);
}

const commands = {
  install,
  uninstall,
  on,
  off,
  theme,
  wallpaper,
  wp: wallpaper,
  status,
  doctor,
  run,
  help,
  start: async () => {
    const state = await running() ?? await startBackground(path.join(ROOT, 'bin', 'cli.mjs'));
    if (!state) fail(`Could not start; see ${logFile()}`);
    say(`Running in background (pid ${state.pid}, port ${state.port}).`);
  },
  stop: async () => say(await stopBackground() ? 'Stopped.' : 'Not running.'),
  '--version': () => say(pkg.version),
  '-v': () => say(pkg.version),
  '--help': help,
  '-h': help,
};

const handler = commands[command];
if (!handler) fail(`Unknown command "${command}". Run "help" for the list.`);
try {
  await handler();
} catch (err) {
  fail(err.message);
}
