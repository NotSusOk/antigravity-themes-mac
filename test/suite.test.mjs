import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import vm from 'node:vm';

import { buildLaunchAgentPlist, xmlEscape } from '../lib/autostart.mjs';
import {
  PROBE_SCRIPT, REMOVE_SCRIPT, ROOT, frameScript, loadBundle, openStudioScript, pageScript, selectScript, wallpaperSyncScript,
} from '../lib/bundle.mjs';
import { extractWallpaperPathFromIndex, hasSips, inspectMacAppBundle, isMacOS } from '../lib/macos.mjs';
import { createRequestHandler } from '../lib/media-server.mjs';
import { resourcesDirFromExecPath } from '../lib/paths.mjs';
import {
  PRESETS, importWallpaperBuffer, importWallpaperFile, loadConfig, patchConfig, removeWallpaper, sanitizeConfig, sanitizeCssValue, selectWallpaper,
} from '../lib/wallpaper-store.mjs';

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function makeTempDir() {
  return mkdtempSync(path.join(os.tmpdir(), 'agtm-test-'));
}

// In-memory HTTP dispatcher for testing createRequestHandler cleanly in any sandbox/CI.
async function invokeHandler(handler, { method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const req = new Readable({ read() {} });
  req.method = method;
  req.url = url;
  req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (body != null) req.push(Buffer.isBuffer(body) ? body : Buffer.from(String(body)));
  req.push(null);

  const chunks = [];
  const resHeaders = {};
  let statusCode = 200;

  return new Promise((resolve, reject) => {
    const res = new Writable({
      write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
    });
    res.setHeader = (k, v) => { resHeaders[k.toLowerCase()] = v; };
    res.getHeader = (k) => resHeaders[k.toLowerCase()];
    res.writeHead = (code, hdrs = {}) => {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) resHeaders[k.toLowerCase()] = v;
      return res;
    };
    res.on('finish', () => {
      const buf = Buffer.concat(chunks);
      resolve({
        status: statusCode,
        headers: resHeaders,
        body: buf,
        text: () => buf.toString('utf8'),
        json: () => JSON.parse(buf.toString('utf8')),
      });
    });
    res.on('error', reject);
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test('paths: fixes macOS Contents/MacOS/Antigravity -> Contents/Resources resolution', () => {
  const macRes = resourcesDirFromExecPath('/Applications/Antigravity.app/Contents/MacOS/Antigravity');
  assert.equal(macRes, '/Applications/Antigravity.app/Contents/Resources');

  const prev = process.env.AGY_THEMES_RESOURCES;
  try {
    process.env.AGY_THEMES_RESOURCES = '/custom/res';
    assert.equal(resourcesDirFromExecPath('/Applications/Antigravity.app/Contents/MacOS/Antigravity'), '/custom/res');
  } finally {
    if (prev === undefined) delete process.env.AGY_THEMES_RESOURCES;
    else process.env.AGY_THEMES_RESOURCES = prev;
  }
});

test('autostart: generates valid macOS LaunchAgent plist with Background ProcessType & XML escaping', () => {
  assert.equal(xmlEscape(`a & b <c> "d" 'e'`), 'a &amp; b &lt;c&gt; &quot;d&quot; &apos;e&apos;');
  const plist = buildLaunchAgentPlist('/opt/homebrew/bin/node', '/Users/test/App & Support/cli.mjs', {
    label: 'dev.antigravity-themes-mac',
    logPath: '/Users/test/Library/Logs/antigravity-themes-mac.log',
  });
  assert.match(plist, /<key>ProcessType<\/key>\s*<string>Background<\/string>/);
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(plist, /\/opt\/homebrew\/bin/);
  assert.match(plist, /App &amp; Support\/cli\.mjs/);
  assert.ok(!plist.includes('App & Support'));
});

test('wallpaper-store: sanitizes CSS injection, clamps ranges, and rejects traversal filenames', () => {
  assert.equal(sanitizeCssValue('linear-gradient(90deg, #000, #fff)', 'fallback'), 'linear-gradient(90deg, #000, #fff)');
  assert.equal(sanitizeCssValue('url(https://evil.example/x.png)', 'fallback'), 'fallback');
  assert.equal(sanitizeCssValue('red; background: url(x)', 'fallback'), 'fallback');

  const cfg = sanitizeConfig({
    dim: 99,
    bgBlur: -20,
    glassOpacity: 5,
    fit: 'hacked',
    color: 'not-a-color',
    wallpapers: [
      { id: 'bad', filename: '../../etc/passwd', kind: 'image', mime: 'image/png', size: 10 },
      { id: 'wp_good1', filename: 'wp_good1.png', name: 'Good', kind: 'image', mime: 'image/png', size: 100 },
    ],
    activeId: 'wp_good1',
    kind: 'image',
  });
  assert.equal(cfg.dim, 0.9);
  assert.equal(cfg.bgBlur, 0);
  assert.equal(cfg.glassOpacity, 0.96);
  assert.equal(cfg.fit, 'cover');
  assert.equal(cfg.color, '#0d1117');
  assert.equal(cfg.wallpapers.length, 1);
  assert.equal(cfg.wallpapers[0].id, 'wp_good1');
});

test('wallpaper-store: imports files/buffers, switches presets, and cleans up on remove', () => {
  const dir = makeTempDir();
  try {
    const srcImg = path.join(dir, 'sample.png');
    writeFileSync(srcImg, TINY_PNG);

    const imp = importWallpaperFile(srcImg, { base: dir, name: 'Test PNG', optimize: false });
    assert.equal(imp.entry.kind, 'image');
    assert.equal(imp.entry.mime, 'image/png');
    assert.equal(imp.config.kind, 'image');
    assert.equal(imp.config.activeId, imp.entry.id);
    assert.ok(existsSync(path.join(dir, 'wallpapers', imp.entry.filename)));

    const fakeMp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
    const vid = importWallpaperBuffer(fakeMp4, { filename: 'loop.mp4', mime: 'video/mp4', base: dir });
    assert.equal(vid.entry.kind, 'video');
    assert.equal(vid.config.activeId, vid.entry.id);

    const presetCfg = selectWallpaper(PRESETS[1].id, dir);
    assert.equal(presetCfg.kind, 'preset');
    assert.equal(presetCfg.preset, PRESETS[1].id);

    const patched = patchConfig({ dim: 0.42, batterySaver: true, applyToAllThemes: true }, dir);
    assert.equal(patched.dim, 0.42);
    assert.equal(patched.batterySaver, true);
    assert.equal(patched.applyToAllThemes, true);

    const rmRes = removeWallpaper(vid.entry.id, dir);
    assert.equal(rmRes.removed, true);
    assert.ok(!existsSync(path.join(dir, 'wallpapers', vid.entry.filename)));

    const reloaded = loadConfig(dir);
    assert.equal(reloaded.wallpapers.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('media-server: enforces token auth, strict CORS, upload, Range 206 streaming, ETag 304, and traversal protection', async () => {
  const dir = makeTempDir();
  const token = 'test-secret-token-123';
  const changed = [];
  const handler = createRequestHandler({
    token,
    version: '1.0.0-test',
    dataDir: dir,
    onConfigChange: (cfg) => changed.push(cfg),
  });

  try {
    // 1. Rejects missing token
    const forbidden = await invokeHandler(handler, { url: '/api/config' });
    assert.equal(forbidden.status, 403);

    // 2. Strict CORS allowlist
    const goodCors = await invokeHandler(handler, {
      url: '/api/config',
      headers: { 'x-agy-token': token, origin: 'https://127.0.0.1:54321' },
    });
    assert.equal(goodCors.status, 200);
    assert.equal(goodCors.headers['access-control-allow-origin'], 'https://127.0.0.1:54321');

    const badCors = await invokeHandler(handler, {
      url: '/api/config',
      headers: { 'x-agy-token': token, origin: 'https://evil.example' },
    });
    assert.equal(badCors.headers['access-control-allow-origin'], undefined);

    // 3. Upload PNG + verify full 200, ETag 304, and Range 206 streaming
    const upRes = await invokeHandler(handler, {
      method: 'POST',
      url: '/api/upload?name=hero.png&mime=image/png',
      headers: { 'x-agy-token': token, 'content-type': 'image/png' },
      body: TINY_PNG,
    });
    assert.equal(upRes.status, 200);
    const upJson = upRes.json();
    assert.equal(upJson.entry.kind, 'image');
    assert.equal(changed.length, 1);

    const mediaPath = `/media/${encodeURIComponent(upJson.entry.filename)}?token=${token}`;
    const fullRes = await invokeHandler(handler, { url: mediaPath });
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers['content-type'], 'image/png');
    const etag = fullRes.headers.etag;
    assert.ok(etag);
    assert.deepEqual(fullRes.body, TINY_PNG);

    const notMod = await invokeHandler(handler, { url: mediaPath, headers: { 'if-none-match': etag } });
    assert.equal(notMod.status, 304);

    const rangeRes = await invokeHandler(handler, { url: mediaPath, headers: { range: 'bytes=0-15' } });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers['content-range'], `bytes 0-15/${TINY_PNG.length}`);
    assert.equal(rangeRes.body.length, 16);
    assert.deepEqual(rangeRes.body, TINY_PNG.subarray(0, 16));

    // 4. Blocks path traversal
    const trav = await invokeHandler(handler, { url: `/media/..%2F..%2Fetc%2Fpasswd?token=${token}` });
    assert.equal(trav.status, 404);

    // 5. Updates config live and deletes wallpaper
    const cfgRes = await invokeHandler(handler, {
      method: 'POST',
      url: '/api/config',
      headers: { 'x-agy-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ dim: 0.5, bgBlur: 12 }),
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json().config.bgBlur, 12);

    const delRes = await invokeHandler(handler, {
      method: 'DELETE',
      url: `/api/wallpapers/${encodeURIComponent(upJson.entry.id)}`,
      headers: { 'x-agy-token': token },
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json().removed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bundle: pageScript, frameScript, and helper expressions parse cleanly with zero base64 image bloat', () => {
  const dir = makeTempDir();
  try {
    const bundle = loadBundle(ROOT, { dataDir: dir, apiUrl: 'http://127.0.0.1:43210', apiToken: 'abc' });
    assert.equal(bundle.default, 'wallpaper');
    assert.ok(bundle.themes.wallpaper.includes('--w-glass-blur'));
    assert.ok(bundle.baseCss.includes('#agy-wallpaper-backdrop'));
    assert.ok(bundle.wallpaper.presets.length >= 8);
    // Wallpaper CSS must stay tiny (media streams over localhost, never base64-baked into CSS)
    assert.ok(bundle.themes.wallpaper.length < 25 * 1024, `Wallpaper CSS bloated: ${bundle.themes.wallpaper.length} bytes`);
    assert.ok(!bundle.themes.wallpaper.includes('data:image/'));

    const page = pageScript(ROOT, { dataDir: dir, apiUrl: 'http://127.0.0.1:43210', apiToken: 'abc' });
    const frame = frameScript(ROOT);
    new vm.Script(page);
    new vm.Script(frame);
    new vm.Script(REMOVE_SCRIPT);
    new vm.Script(PROBE_SCRIPT);
    new vm.Script(selectScript('wallpaper'));
    new vm.Script(wallpaperSyncScript(bundle.wallpaper.config, 'http://127.0.0.1:43210', 'abc'));
    new vm.Script(openStudioScript());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('macos helpers & CLI smoke test', () => {
  const dir = makeTempDir();
  try {
    const sample = path.join(dir, 'desk.jpg');
    writeFileSync(sample, TINY_PNG);
    const extracted = extractWallpaperPathFromIndex({
      AllSpacesAndDisplays: { Desktop: { Content: { Choices: [{ Files: [{ relative: `file://${sample}` }] }] } } },
    });
    assert.equal(extracted, sample);

    if (isMacOS()) {
      assert.equal(hasSips(), true);
      const bundle = inspectMacAppBundle();
      assert.equal(bundle.supported, true);
    }

    const cli = path.join(ROOT, 'bin', 'cli.mjs');
    const env = { ...process.env, AGY_THEMES_DATA_DIR: dir };
    const helpOut = execFileSync(process.execPath, [cli, 'help'], { encoding: 'utf8', env });
    assert.match(helpOut, /Wallpaper Studio/);
    assert.match(helpOut, /wallpaper macos/);

    const presetOut = execFileSync(process.execPath, [cli, 'wallpaper', 'preset'], { encoding: 'utf8', env });
    assert.match(presetOut, /sonoma-horizon/);

    const setPresetOut = execFileSync(process.execPath, [cli, 'wallpaper', 'preset', 'sequoia-twilight'], { encoding: 'utf8', env });
    assert.match(setPresetOut, /sequoia-twilight/);

    const tuneOut = execFileSync(process.execPath, [cli, 'wallpaper', 'tune', '--dim', '0.4', '--blur', '6', '--all-themes', 'on'], { encoding: 'utf8', env });
    assert.match(tuneOut, /Updated wallpaper settings/);

    const doctorOut = execFileSync(process.execPath, [cli, 'doctor'], { encoding: 'utf8', env });
    assert.match(doctorOut, /macOS Diagnostics/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
