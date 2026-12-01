// Sidecar entrypoints run by Antigravity itself from ~/.gemini/config/plugins/:
//   1. runSidecarLive: signature-safe macOS mode! Starts the local Wallpaper Media
//      Server + CDP theme watcher ONLY while Antigravity is running, then exits cleanly
//      when Antigravity quits (zero LaunchAgent, zero .app bundle modifications).
//   2. runKeeper: for optional --native mode, with fixed macOS `Contents/Resources`
//      path resolution (Contents/MacOS/Antigravity -> ../Resources).
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, pageScript, frameScript } from './bundle.mjs';
import { appState, ensureApp, patchApp } from './native.mjs';
import { evaluateEverywhere, scriptFor, watch } from './injector.mjs';
import { installDir, resourcesDirFromExecPath, stateFile } from './paths.mjs';
import { createDaemonServer, listenLocalhost } from './media-server.mjs';
import { loadConfig } from './wallpaper-store.mjs';

export function resourcesDir() {
  return resourcesDirFromExecPath(process.execPath);
}

function logger(filename = 'sidecar.log') {
  const dir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || installDir();
  const file = path.join(dir, filename);
  try {
    mkdirSync(dir, { recursive: true });
    if (statSync(file).size > 256 * 1024) writeFileSync(file, '');
  } catch {}
  return (line) => {
    const entry = `${new Date().toISOString()} ${line}`;
    console.log(entry);
    try { appendFileSync(file, `${entry}\n`); } catch {}
  };
}

// Signature-safe live sidecar: runs themes + local Wallpaper Studio media server
// solely for the lifetime of the Antigravity session.
export async function runSidecarLive(root = ROOT) {
  const log = logger('sidecar.log');
  const dataDir = installDir();
  mkdirSync(dataDir, { recursive: true });
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const token = randomUUID();
  let watcher = null;
  let serverUrl = null;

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
  const statePath = stateFile(dataDir);
  writeFileSync(statePath, JSON.stringify({
    pid: process.pid,
    port,
    token,
    version: pkg.version,
    mode: 'sidecar',
  }));
  const cleanup = () => {
    try {
      const cur = JSON.parse(readFileSync(statePath, 'utf8'));
      if (cur?.token === token) rmSync(statePath, { force: true });
    } catch {}
  };
  process.on('exit', cleanup);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { watcher?.stop(); server.close(); process.exit(0); });

  log(`antigravity-themes-mac ${pkg.version} sidecar active on ${url}`);
  const getSource = () => scriptFor({
    page: pageScript(root, { apiUrl: serverUrl, apiToken: token, dataDir, wallpaperConfig: loadConfig(dataDir) }),
    frame: frameScript(root),
  });

  await new Promise((resolve) => {
    watcher = watch({ getSource, log, onGone: resolve });
  });
  log('Antigravity closed; sidecar exiting cleanly');
  server.close();
  cleanup();
}

export async function runKeeper(root = ROOT) {
  const log = logger('keeper.log');
  try {
    const { build } = JSON.parse(readFileSync(path.join(root, 'build.json'), 'utf8'));
    const resources = resourcesDir();
    const state = appState(resources);
    if (state.extractedVersion && state.extractedVersion === state.appVersion && state.stamp?.build === build) {
      log(`current: app ${state.appVersion}, build ${build}`);
      return;
    }
    const page = pageScript(root), frame = frameScript(root);
    const extracted = ensureApp(resources);
    patchApp(state.appDir, { page, frame, build });
    log(`${extracted ? 'extracted and patched' : 'patched'} app ${appState(resources).appVersion} with build ${build}`);
    const scripts = scriptFor({ page, frame });
    if (!extracted) {
      const results = await evaluateEverywhere(scripts).catch((err) => { log(`not applied to open windows: ${err.message}`); return []; });
      if (results.length) log(`applied to ${results.filter((r) => !r.error).length} open window(s)`);
      return;
    }
    await new Promise((resolve) => watch({ getSource: () => scripts, log, onGone: resolve }));
    log('app closed');
  } catch (err) {
    log(`failed: ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}
