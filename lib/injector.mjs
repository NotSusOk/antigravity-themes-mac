// Chrome DevTools Protocol injector on 127.0.0.1.
// macOS battery-conscious: adaptive polling backs off when Antigravity is closed
// and uses persistent WebSocket sessions when attached. Supports instant
// cross-window wallpaper config broadcasts without full script reloads.
import { readFileSync } from 'node:fs';
import { portFile } from './paths.mjs';
import { isFrameUrl, wallpaperSyncScript } from './bundle.mjs';

const TARGET_TYPES = new Set(['page', 'webview', 'iframe']);
const APP_URL = new RegExp(String.raw`^https://(127\.0\.0\.1|localhost):\d+/`);
const isAppUrl = (url) => typeof url === 'string' && APP_URL.test(url);

export const scriptFor = ({ page, frame }) => (target) => {
  if (target.type === 'iframe') return isFrameUrl(target.url) ? frame : null;
  return target.type === 'page' && isAppUrl(target.url) ? page : null;
};
const sourceFor = (script, target) => (typeof script === 'function' ? script(target) : script);

export function readPort() {
  const file = portFile();
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`${file} was not found. Is Antigravity running?`);
  }
  const port = Number(text.split(/\r?\n/)[0]);
  if (!Number.isInteger(port) || port <= 0) throw new Error(`${file} holds no port.`);
  return port;
}

export async function listTargets(port) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  } catch {
    throw new Error(`Antigravity does not answer on port ${port}. Is it running?`);
  }
  const targets = await res.json();
  return targets.filter((t) => TARGET_TYPES.has(t.type) && t.webSocketDebuggerUrl && !t.url.startsWith('devtools://'));
}

export class Session {
  constructor(target) {
    this.target = target;
    this.nextId = 0;
    this.pending = new Map();
    this.scriptId = null;
    this.pageEnabled = false;
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.target.webSocketDebuggerUrl);
      this.ws.onopen = () => resolve(this);
      this.ws.onerror = () => reject(new Error(`cannot connect to ${this.target.url}`));
      this.ws.onclose = () => {
        for (const { reject: fail } of this.pending.values()) fail(new Error('connection closed'));
        this.pending.clear();
        this.onclose?.();
      };
      this.ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        const call = msg.id && this.pending.get(msg.id);
        if (!call) return;
        this.pending.delete(msg.id);
        if (msg.error) call.reject(new Error(msg.error.message));
        else call.resolve(msg.result);
      };
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async apply(source) {
    if (!this.pageEnabled) {
      await this.send('Page.enable');
      this.pageEnabled = true;
    }
    if (this.scriptId) {
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.scriptId }).catch(() => {});
    }
    ({ identifier: this.scriptId } = await this.send('Page.addScriptToEvaluateOnNewDocument', { source }));
    await this.evaluate(source);
  }

  async evaluate(expression) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result?.value;
  }

  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

export async function evaluateEverywhere(script, port = readPort()) {
  const results = [];
  for (const target of await listTargets(port)) {
    const source = sourceFor(script, target);
    if (source == null) continue;
    const session = new Session(target);
    try {
      await session.open();
      results.push({ url: target.url, value: await session.evaluate(source) });
    } catch (err) {
      results.push({ url: target.url, error: err.message });
    } finally {
      session.close();
    }
  }
  return results;
}

export function watch({ getSource, log = () => {}, onGone = null, activeIntervalMs = 2500, idleIntervalMs = 5000 }) {
  const sessions = new Map();
  let port = null;
  let source = getSource();
  let waiting = false;
  let found = false;
  let misses = 0;
  let stopped = false;
  let timer = null;

  function followPort() {
    const next = readPort();
    if (next === port) return;
    for (const session of sessions.values()) session.close();
    sessions.clear();
    if (port !== null) log(`Antigravity restarted (port ${next})`);
    port = next;
  }

  async function attachNew() {
    for (const target of await listTargets(port)) {
      if (sessions.has(target.id)) continue;
      const script = sourceFor(source, target);
      if (script == null) continue;
      const session = new Session(target);
      sessions.set(target.id, session);
      session.onclose = () => sessions.delete(target.id);
      try {
        await session.open();
        await session.apply(script);
        log(`themed ${target.type} ${target.url}`);
      } catch (err) {
        log(`${target.url}: ${err.message}`);
        sessions.delete(target.id);
      }
    }
  }

  function scheduleNext(ms) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(tick, ms);
  }

  async function tick() {
    if (stopped) return;
    try {
      followPort();
      await attachNew();
      if (waiting) log(`Antigravity found on port ${port}`);
      waiting = false;
      found = true;
      misses = 0;
      scheduleNext(activeIntervalMs);
    } catch (err) {
      if (onGone && (found || ++misses >= 15)) {
        log(`Antigravity is gone (${err.message})`);
        api.stop();
        onGone();
        return;
      }
      if (!waiting) log(`waiting for Antigravity (${err.message})`);
      waiting = true;
      scheduleNext(idleIntervalMs);
    }
  }

  const api = {
    async reload() {
      source = getSource();
      for (const session of sessions.values()) {
        const script = sourceFor(source, session.target);
        if (script == null) continue;
        try {
          await session.apply(script);
        } catch (err) {
          log(`reload failed for ${session.target.url}: ${err.message}`);
        }
      }
      log(`reloaded into ${sessions.size} target(s)`);
    },
    // Broadcast wallpaper config updates to all open page windows in place,
    // and refresh the cached source so future reloads/windows get the new state.
    async pushWallpaper(config, apiUrl = null, apiToken = null) {
      source = getSource();
      const expr = wallpaperSyncScript(config, apiUrl, apiToken);
      for (const session of sessions.values()) {
        if (session.target.type !== 'page') continue;
        try {
          await session.evaluate(expr);
          // Also refresh the new-document bootstrap script silently
          const fresh = sourceFor(source, session.target);
          if (fresh && session.pageEnabled) {
            if (session.scriptId) {
              await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: session.scriptId }).catch(() => {});
            }
            ({ identifier: session.scriptId } = await session.send('Page.addScriptToEvaluateOnNewDocument', { source: fresh }));
          }
        } catch (err) {
          log(`wallpaper sync failed for ${session.target.url}: ${err.message}`);
        }
      }
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      for (const session of sessions.values()) session.close();
      sessions.clear();
    },
  };
  tick();
  return api;
}
