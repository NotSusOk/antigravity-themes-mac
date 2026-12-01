// Starts the background theme + wallpaper daemon at logon.
//   macOS    LaunchAgent plist with ProcessType=Background (Apple Silicon E-cores),
//            KeepAlive (crash recovery only), proper PATH, and launchctl bootstrap/bootout.
//   Windows  .vbs launcher in Startup folder.
//   Linux    XDG autostart .desktop entry.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './bundle.mjs';
import { APP_NAME, LAUNCH_AGENT_LABEL, installDir, logFile } from './paths.mjs';
import { launchctlBootout, launchctlBootstrap } from './macos.mjs';

const PACKAGE = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).name;

function vbsRun(node, cli) {
  const q = (s) => s.replace(/"/g, '""');
  return `CreateObject("WScript.Shell").Run """${q(node)}"" ""${q(cli)}"" run", 0, False`;
}

export function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildLaunchAgentPlist(nodePath, cliPath, { label = LAUNCH_AGENT_LABEL, logPath = logFile() } = {}) {
  const safePath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodePath)}</string>
    <string>${xmlEscape(cliPath)}</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(safePath)}</string>
  </dict>
</dict>
</plist>
`;
}

export function launch(node, cli) {
  if (process.platform !== 'win32') {
    spawn(node, [cli, 'run'], { detached: true, stdio: 'ignore' }).unref();
    return;
  }
  const file = path.join(installDir(), 'start.vbs');
  writeFileSync(file, `${vbsRun(node, cli)}\r\n`);
  spawn('wscript.exe', ['//B', '//Nologo', file], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
}

export function autostartFile() {
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
  if (process.platform === 'win32') {
    const roaming = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    return path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', `${APP_NAME}.vbs`);
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'autostart', `${APP_NAME}.desktop`);
}

export function writeAutostart(node, cli, { activate = true } = {}) {
  const file = autostartFile();
  mkdirSync(path.dirname(file), { recursive: true });
  if (process.platform === 'darwin') {
    const logPath = logFile();
    mkdirSync(path.dirname(logPath), { recursive: true });
    writeFileSync(file, buildLaunchAgentPlist(node, cli, { label: LAUNCH_AGENT_LABEL, logPath }), 'utf8');
    if (activate) {
      const boot = launchctlBootstrap(LAUNCH_AGENT_LABEL, file);
      return { file, activated: boot.ok, error: boot.error || null };
    }
    return { file, activated: false, error: null };
  }
  if (process.platform === 'win32') {
    writeFileSync(file, [
      `' ${APP_NAME}: applies themes and wallpapers to Antigravity at logon.`,
      `' Remove it with: npx ${PACKAGE} uninstall`,
      vbsRun(node, cli),
      '',
    ].join('\r\n'));
    return { file, activated: true, error: null };
  }
  const q = (s) => `"${s.replace(/(["\\`$])/g, '\\$1')}"`;
  writeFileSync(file, `[Desktop Entry]
Type=Application
Name=${APP_NAME}
Comment=Applies themes and custom wallpapers to Antigravity
Exec=${q(node)} ${q(cli)} run
X-GNOME-Autostart-enabled=true
NoDisplay=true
`);
  return { file, activated: true, error: null };
}

export function removeAutostart() {
  const file = autostartFile();
  if (process.platform === 'darwin') {
    launchctlBootout(LAUNCH_AGENT_LABEL, file);
  }
  if (!existsSync(file)) return null;
  rmSync(file, { force: true });
  return file;
}

export const hasAutostart = () => existsSync(autostartFile());
