// Antigravity plugin installer (~/.gemini/config/plugins/antigravity-themes-mac).
// Supports:
//   - mode: "sidecar" (recommended macOS zero-LaunchAgent mode: Antigravity starts
//     the live theme + wallpaper server with its built-in Node and stops it on quit)
//   - mode: "keeper"  (optional --native mode for Windows/Linux or --force on macOS)
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTree } from './asar.mjs';
import { APP_NAME, installDir } from './paths.mjs';

export const PLUGIN = APP_NAME;
export const pluginDir = () => path.join(os.homedir(), '.gemini', 'config', 'plugins', PLUGIN);

const RUNTIME = ['lib', 'src', 'themes', 'vendor', 'package.json', 'LICENSE', 'NOTICE'];

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -960 960 960"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#60a5fa"/><stop offset="50%" stop-color="#a855f7"/><stop offset="100%" stop-color="#f43f5e"/></linearGradient></defs><path fill="url(#g)" d="M480 -96Q401 -96 331 -126Q261 -156 208 -208Q156 -261 126 -331Q96 -401 96 -480Q96 -560 126 -630Q157 -699 210 -752Q264 -804 336 -834Q407 -864 488 -864Q566 -864 634 -837Q703 -810 754 -763Q805 -716 834 -653Q864 -590 864 -518Q864 -422 797 -355Q730 -288 634 -288H566Q558 -288 552 -283Q546 -278 546 -270Q546 -255 561 -245Q576 -235 576 -192Q576 -155 549 -126Q522 -96 480 -96Z"/></svg>
`;

function stageAndSwap(staging) {
  const dest = pluginDir();
  mkdirSync(path.dirname(dest), { recursive: true });
  try {
    if (existsSync(dest)) {
      const old = path.join(installDir(), 'plugin-old');
      removeTree(old);
      renameSync(dest, old);
      removeTree(old);
    }
    renameSync(staging, dest);
  } catch {
    cpSync(staging, dest, { recursive: true, force: true });
    removeTree(staging);
  }
  return dest;
}

export function installSidecarPlugin(root, { version }) {
  const staging = path.join(installDir(), 'plugin-staging');
  removeTree(staging);
  mkdirSync(path.join(staging, 'sidecars', 'themes'), { recursive: true });
  mkdirSync(path.join(staging, 'assets'), { recursive: true });
  for (const entry of RUNTIME) {
    const from = path.join(root, entry);
    if (existsSync(from)) cpSync(from, path.join(staging, 'runtime', entry), { recursive: true });
  }
  writeFileSync(path.join(staging, 'plugin.json'), `${JSON.stringify({
    name: PLUGIN,
    displayName: 'Antigravity Themes Mac',
    description: 'macOS-optimized themes and universal custom wallpaper studio for Antigravity Desktop (signature-safe sidecar).',
    version,
    mode: 'sidecar',
    logo: 'assets/logo.svg',
    homepage: 'https://github.com/NotSusOk/antigravity-themes-mac',
  }, null, 2)}\n`);
  writeFileSync(path.join(staging, 'assets', 'logo.svg'), LOGO);
  writeFileSync(path.join(staging, 'sidecars', 'themes', 'sidecar.json'), `${JSON.stringify({
    command: 'node',
    args: ['live.mjs'],
    restart_policy: 'on-failure',
    display_name: 'Antigravity Themes & Wallpaper Studio',
    description: 'Applies macOS themes and streams custom wallpapers locally while Antigravity is running.',
  }, null, 2)}\n`);
  writeFileSync(path.join(staging, 'sidecars', 'themes', 'live.mjs'), `import { runSidecarLive } from '../../runtime/lib/keeper.mjs';\nawait runSidecarLive();\n`);
  return stageAndSwap(staging);
}

export function installKeeperPlugin(root, { build, version }) {
  const staging = path.join(installDir(), 'plugin-staging');
  removeTree(staging);
  mkdirSync(path.join(staging, 'sidecars', 'keeper'), { recursive: true });
  mkdirSync(path.join(staging, 'assets'), { recursive: true });
  for (const entry of RUNTIME) {
    const from = path.join(root, entry);
    if (existsSync(from)) cpSync(from, path.join(staging, 'runtime', entry), { recursive: true });
  }
  writeFileSync(path.join(staging, 'runtime', 'build.json'), `${JSON.stringify({ build, version }, null, 2)}\n`);
  writeFileSync(path.join(staging, 'plugin.json'), `${JSON.stringify({
    name: PLUGIN,
    displayName: 'Antigravity Themes Mac (Keeper)',
    description: 'Keeps native themes installed across Antigravity updates.',
    version,
    mode: 'keeper',
    logo: 'assets/logo.svg',
  }, null, 2)}\n`);
  writeFileSync(path.join(staging, 'assets', 'logo.svg'), LOGO);
  writeFileSync(path.join(staging, 'sidecars', 'keeper', 'sidecar.json'), `${JSON.stringify({
    command: 'node',
    args: ['keeper.mjs'],
    restart_policy: 'never',
    display_name: 'Antigravity Themes keeper',
    description: 'Restores patched themes after an Antigravity update, then exits.',
  }, null, 2)}\n`);
  writeFileSync(path.join(staging, 'sidecars', 'keeper', 'keeper.mjs'), `import { runKeeper } from '../../runtime/lib/keeper.mjs';\nawait runKeeper();\n`);
  return stageAndSwap(staging);
}

export function pluginMode() {
  const meta = path.join(pluginDir(), 'plugin.json');
  if (!existsSync(meta)) return null;
  try { return JSON.parse(readFileSync(meta, 'utf8')).mode || 'keeper'; } catch { return 'unknown'; }
}

export function removePlugin() {
  const dest = pluginDir();
  if (!existsSync(dest)) return null;
  removeTree(dest);
  return dest;
}
