// Localhost-only (127.0.0.1) control + wallpaper media/API server.
// Streams images and looping 4K videos via HTTP Range (206 Partial Content)
// so wallpapers never bloat injected JS bundles with base64 blobs.
import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  MAX_MEDIA_BYTES,
  MEDIA_TYPES,
  PRESETS,
  importMacDesktopWallpaper,
  importWallpaperBuffer,
  importWallpaperUrl,
  loadConfig,
  mediaFilePath,
  patchConfig,
  removeWallpaper,
  selectWallpaper,
} from './wallpaper-store.mjs';
import { installDir } from './paths.mjs';

const ALLOWED_ORIGIN = /^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?|plugin:\/\/[^\s]+)$/i;

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGIN.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Agy-Token, X-File-Name, X-File-Mime');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, maxBytes = MAX_MEDIA_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!failed) reject(err);
    });
  });
}

function streamMediaFile(req, res, filePath) {
  const st = statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = MEDIA_TYPES[ext]?.mime || 'application/octet-stream';
  const total = st.size;
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=31536000, immutable' });
    res.end();
    return;
  }

  const baseHeaders = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    ETag: etag,
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };

  // Prevent active SVG script execution if someone imports an SVG wallpaper.
  if (ext === '.svg') {
    baseHeaders['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  }

  const range = req.headers.range;
  if (range && range.startsWith('bytes=')) {
    const [startStr, endStr] = range.slice(6).split(',')[0].trim().split('-');
    let start = startStr === '' ? total - Number(endStr) : Number(startStr);
    let end = endStr === '' || endStr === undefined ? total - 1 : Number(endStr);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end >= total || start > end) {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(filePath).pipe(res);
}

export function createRequestHandler({
  token,
  version,
  dataDir = installDir(),
  onStop = () => {},
  onReload = () => {},
  onConfigChange = () => {},
}) {
  return async function handleRequest(req, res) {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const reqToken = req.headers['x-agy-token'] || url.searchParams.get('token');
    if (reqToken !== token) {
      sendJson(res, 403, { error: 'Forbidden' });
      return;
    }

    try {
      // ---- Control endpoints ------------------------------------------------
      if (url.pathname === '/ping' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(String(version || '1.0.0'));
        return;
      }
      if (url.pathname === '/stop' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('stopping');
        setTimeout(() => onStop(), 40);
        return;
      }
      if (url.pathname === '/reload' && req.method === 'POST') {
        await onReload();
        sendJson(res, 200, { ok: true });
        return;
      }

      // ---- Wallpaper media streaming ---------------------------------------
      if (url.pathname.startsWith('/media/') && (req.method === 'GET' || req.method === 'HEAD')) {
        const filename = decodeURIComponent(url.pathname.slice('/media/'.length));
        const filePath = mediaFilePath(filename, dataDir);
        if (!filePath) {
          sendJson(res, 404, { error: 'Media not found' });
          return;
        }
        streamMediaFile(req, res, filePath);
        return;
      }

      // ---- Wallpaper config & library API ----------------------------------
      if (url.pathname === '/api/config' && req.method === 'GET') {
        sendJson(res, 200, { config: loadConfig(dataDir), presets: PRESETS });
        return;
      }

      if (url.pathname === '/api/config' && req.method === 'POST') {
        const buf = await readBody(req, 256 * 1024);
        const body = JSON.parse(buf.toString('utf8') || '{}');
        const next = patchConfig(body, dataDir);
        onConfigChange(next);
        sendJson(res, 200, { config: next });
        return;
      }

      if (url.pathname === '/api/select' && req.method === 'POST') {
        const buf = await readBody(req, 32 * 1024);
        const { id } = JSON.parse(buf.toString('utf8') || '{}');
        const next = selectWallpaper(id, dataDir);
        onConfigChange(next);
        sendJson(res, 200, { config: next });
        return;
      }

      if (url.pathname === '/api/upload' && req.method === 'POST') {
        const filename = url.searchParams.get('name') || String(req.headers['x-file-name'] || 'wallpaper.png');
        const mime = url.searchParams.get('mime') || String(req.headers['x-file-mime'] || req.headers['content-type'] || '');
        const buf = await readBody(req, MAX_MEDIA_BYTES);
        const result = importWallpaperBuffer(buf, { filename, mime, source: 'upload', base: dataDir, activate: true });
        onConfigChange(result.config);
        sendJson(res, 200, { entry: result.entry, config: result.config, optimizedNote: result.optimizedNote });
        return;
      }

      if (url.pathname === '/api/import-url' && req.method === 'POST') {
        const buf = await readBody(req, 64 * 1024);
        const { url: remoteUrl, name } = JSON.parse(buf.toString('utf8') || '{}');
        const result = await importWallpaperUrl(remoteUrl, { base: dataDir, name, activate: true });
        onConfigChange(result.config);
        sendJson(res, 200, { entry: result.entry, config: result.config, optimizedNote: result.optimizedNote });
        return;
      }

      if (url.pathname === '/api/import-macos' && req.method === 'POST') {
        const result = importMacDesktopWallpaper({ base: dataDir, activate: true });
        onConfigChange(result.config);
        sendJson(res, 200, { entry: result.entry, config: result.config, optimizedNote: result.optimizedNote });
        return;
      }

      if (url.pathname.startsWith('/api/wallpapers/') && req.method === 'DELETE') {
        const id = decodeURIComponent(url.pathname.slice('/api/wallpapers/'.length));
        const result = removeWallpaper(id, dataDir);
        if (result.removed) onConfigChange(result.config);
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const code = Number(err?.statusCode) || 400;
      sendJson(res, code, { error: err?.message || 'Request failed' });
    }
  };
}

export function createDaemonServer(options) {
  return http.createServer(createRequestHandler(options));
}

export async function listenLocalhost(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  return { port: addr.port, url: `http://127.0.0.1:${addr.port}` };
}
