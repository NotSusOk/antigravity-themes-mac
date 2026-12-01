// Platform-aware paths for Antigravity Desktop and antigravity-themes-mac.
// macOS-first with full support for custom app bundle locations, isolated test
// directories (AGY_THEMES_DATA_DIR), and cross-platform fallbacks.
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APP_NAME = 'antigravity-themes-mac';
export const LAUNCH_AGENT_LABEL = `dev.${APP_NAME}`;

const home = () => os.homedir();

// Electron's userData folder for Antigravity Desktop
export function appDataDir() {
  if (process.env.AGY_APP_DATA_DIR) return process.env.AGY_APP_DATA_DIR;
  if (process.platform === 'darwin') return path.join(home(), 'Library', 'Application Support', 'Antigravity');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(home(), 'AppData', 'Roaming'), 'Antigravity');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home(), '.config'), 'Antigravity');
}

// Antigravity writes its local CDP debugging port here on launch.
export const portFile = () => process.env.AGY_THEMES_PORT_FILE || path.join(appDataDir(), 'DevToolsActivePort');

// Where antigravity-themes-mac stores its runtime install, config, and wallpapers.
export function installDir() {
  if (process.env.AGY_THEMES_DATA_DIR) return process.env.AGY_THEMES_DATA_DIR;
  if (process.platform === 'darwin') return path.join(home(), 'Library', 'Application Support', APP_NAME);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? path.join(home(), 'AppData', 'Local'), APP_NAME);
  return path.join(process.env.XDG_DATA_HOME ?? path.join(home(), '.local', 'share'), APP_NAME);
}

// Persistent user wallpaper config and saved media library.
export const configFile = (base = installDir()) => path.join(base, 'config.json');
export const wallpapersDir = (base = installDir()) => path.join(base, 'wallpapers');

// Locate Antigravity's .app bundle on macOS (supports /Applications, ~/Applications, Insiders, or AGY_APP_PATH).
export function macAppBundle() {
  if (process.env.AGY_APP_PATH) return process.env.AGY_APP_PATH;
  const candidates = [
    '/Applications/Antigravity.app',
    path.join(home(), 'Applications', 'Antigravity.app'),
    '/Applications/Antigravity Insiders.app',
    path.join(home(), 'Applications', 'Antigravity Insiders.app'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0];
}

// Where Antigravity's Electron application resources reside.
export function appResourcesDir() {
  if (process.env.AGY_THEMES_RESOURCES) return process.env.AGY_THEMES_RESOURCES;
  if (process.platform === 'darwin') return path.join(macAppBundle(), 'Contents', 'Resources');
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? path.join(home(), 'AppData', 'Local'), 'Programs', 'Antigravity', 'resources');
  }
  return '/opt/Antigravity/resources';
}

// Given an Antigravity executable path (e.g. ELECTRON_RUN_AS_NODE), resolve its Resources folder correctly per OS.
export function resourcesDirFromExecPath(execPath = process.execPath) {
  if (process.env.AGY_THEMES_RESOURCES) return process.env.AGY_THEMES_RESOURCES;
  const base = path.basename(execPath);
  if (/^antigravity(\.exe)?$/i.test(base)) {
    const dir = path.dirname(execPath);
    // macOS bundle: Antigravity.app/Contents/MacOS/Antigravity -> ../Resources
    if (process.platform === 'darwin' || path.basename(dir) === 'MacOS') {
      return path.resolve(dir, '..', 'Resources');
    }
    return path.join(dir, 'resources');
  }
  return appResourcesDir();
}

// Runtime files for the background process.
export const stateFile = (base = installDir()) => path.join(base, 'run.json');
export const logFile = (base = installDir()) => {
  if (process.platform === 'darwin' && !process.env.AGY_THEMES_DATA_DIR) {
    return path.join(home(), 'Library', 'Logs', `${APP_NAME}.log`);
  }
  return path.join(base, 'run.log');
};
