// Electron asar archives: just enough for the native install, with no package
// and no network. An archive is a size field and a header (two Chromium
// Pickles; the header holds JSON), then the files back to back; files marked
// "unpacked" live beside it in <archive>.unpacked/ instead.
//
// Electron's own Node (ELECTRON_RUN_AS_NODE, how Antigravity runs a sidecar)
// shows an archive as a folder through fs; process.noAsar turns that off so
// the archive reads as the file it is.
import { createHash } from 'node:crypto';
import {
  closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, writeSync,
} from 'node:fs';
import path from 'node:path';

process.noAsar = true;

const BLOCK = 4 * 1024 * 1024;   // integrity block size, as @electron/asar

export function readHeader(archive) {
  const fd = openSync(archive, 'r');
  try {
    const size = Buffer.alloc(8);
    readSync(fd, size, 0, 8, 0);
    const headerSize = size.readUInt32LE(4);
    const pickle = Buffer.alloc(headerSize);
    readSync(fd, pickle, 0, headerSize, 8);
    const length = pickle.readUInt32LE(4);
    return { header: JSON.parse(pickle.toString('utf8', 8, 8 + length)), base: 8 + headerSize };
  } finally {
    closeSync(fd);
  }
}

// The entry for a path inside the archive ('dist/preload.js'), or null
function entryAt(header, file) {
  let node = header;
  for (const part of file.split(/[\\/]/)) {
    node = node?.files?.[part];
    if (!node) return null;
  }
  return node;
}

function readEntry(fd, base, entry) {
  const buffer = Buffer.alloc(entry.size);
  if (entry.size) readSync(fd, buffer, 0, entry.size, base + Number(entry.offset));
  return buffer;
}

// One file's bytes, read without unpacking the rest
export function readFile(archive, file) {
  const { header, base } = readHeader(archive);
  const entry = entryAt(header, file);
  if (!entry || entry.files || entry.link) throw new Error(`${file} is not a file in ${archive}`);
  if (entry.unpacked) return readFileSync(path.join(`${archive}.unpacked`, file));
  const fd = openSync(archive, 'r');
  try { return readEntry(fd, base, entry); } finally { closeSync(fd); }
}

// Every file into dest, unpacked ones copied from <archive>.unpacked.
// Links become copies of what they point to.
export function extract(archive, dest) {
  const { header, base } = readHeader(archive);
  const unpacked = `${archive}.unpacked`;
  const links = [];
  const fd = openSync(archive, 'r');
  try {
    const walk = (node, rel) => {
      for (const [name, entry] of Object.entries(node.files)) {
        const file = rel ? `${rel}/${name}` : name;
        const out = path.join(dest, file);
        if (entry.files) {
          mkdirSync(out, { recursive: true });
          walk(entry, file);
        } else if (entry.link) {
          links.push([out, path.join(dest, entry.link)]);
        } else if (entry.unpacked) {
          mkdirSync(path.dirname(out), { recursive: true });
          copyFileSync(path.join(unpacked, file), out);
        } else {
          mkdirSync(path.dirname(out), { recursive: true });
          const out_fd = openSync(out, 'w');
          try { writeSync(out_fd, readEntry(fd, base, entry)); } finally { closeSync(out_fd); }
        }
      }
    };
    mkdirSync(dest, { recursive: true });
    walk(header, '');
  } finally {
    closeSync(fd);
  }
  for (const [out, target] of links) {
    if (existsSync(target)) copyFileSync(target, out);
  }
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
function integrity(buffer) {
  const blocks = [];
  for (let i = 0; i < buffer.length; i += BLOCK) blocks.push(sha256(buffer.subarray(i, i + BLOCK)));
  return { algorithm: 'SHA256', hash: sha256(buffer), blockSize: BLOCK, blocks };
}

// The archive again with some files' contents replaced ({ 'dist/main.js':
// Buffer }): same entries, order and unpacked files; offsets, sizes and
// integrity follow the new contents. Written beside it, then swapped in.
export function rewrite(archive, replacements) {
  const { header, base } = readHeader(archive);
  for (const file of Object.keys(replacements)) {
    const entry = entryAt(header, file);
    if (!entry || entry.files || entry.link || entry.unpacked) throw new Error(`cannot replace ${file} in ${archive}`);
  }
  const chunks = [];
  let offset = 0;
  const fd = openSync(archive, 'r');
  try {
    const walk = (node, rel) => {
      for (const [name, entry] of Object.entries(node.files)) {
        const file = rel ? `${rel}/${name}` : name;
        if (entry.files) { walk(entry, file); continue; }
        if (entry.link || entry.unpacked) continue;
        const data = replacements[file] ?? readEntry(fd, base, entry);
        if (replacements[file]) {
          entry.size = data.length;
          entry.integrity = integrity(data);
        }
        entry.offset = String(offset);
        offset += data.length;
        chunks.push(data);
      }
    };
    walk(header, '');
  } finally {
    closeSync(fd);
  }
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const padded = (json.length + 3) & ~3;
  const headerPickle = Buffer.alloc(8 + padded);
  headerPickle.writeUInt32LE(4 + padded, 0);
  headerPickle.writeUInt32LE(json.length, 4);
  json.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);

  const temp = `${archive}.agy-tmp`;
  const out = openSync(temp, 'w');
  try {
    writeSync(out, sizePickle);
    writeSync(out, headerPickle);
    for (const chunk of chunks) writeSync(out, chunk);
  } finally {
    closeSync(out);
  }
  try {
    renameSync(temp, archive);
  } catch (err) {
    rmSync(temp, { force: true });   // in use (the app is running): leave the archive as it was
    throw err;
  }
}

export const removeTree = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
