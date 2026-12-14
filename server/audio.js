'use strict';
// Lokale mp3-filer: kontrol, ID3-tags, lagring (indholdsadresseret) og udlevering med Range.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const MAX_FILE = 40 * 1024 * 1024;
const NAME_RE = /^[a-f0-9]{24}\.mp3$/;

function decode(buf) {
  if (!buf.length) return '';
  const enc = buf[0];
  const b = buf.subarray(1);
  let s;
  if (enc === 1 || enc === 2) {
    if (enc === 1 && b[0] === 0xff && b[1] === 0xfe) s = b.subarray(2).toString('utf16le');
    else if (enc === 1 && b[0] === 0xfe && b[1] === 0xff) s = Buffer.from(b.subarray(2)).swap16().toString('utf16le');
    else if (enc === 2) s = Buffer.from(b).swap16().toString('utf16le');
    else s = b.toString('utf16le');
  } else s = b.toString(enc === 3 ? 'utf8' : 'latin1');
  return s.replace(/\u0000.*$/s, '').replace(/[\u0000-\u001f]/g, ' ').trim();
}

// Læser titel, kunstner og år fra et ID3v2-tag (v2.3/v2.4). Mangler det, returneres tomt.
function readTags(buf) {
  const out = { title: '', artist: '', year: null };
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return out;
  const ver = buf[3];
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  const end = Math.min(buf.length, 10 + size);
  let p = 10;
  if (buf[5] & 0x40) { // udvidet header
    const ex = ver === 4 ? ((buf[p] & 0x7f) << 21) | ((buf[p + 1] & 0x7f) << 14) | ((buf[p + 2] & 0x7f) << 7) | (buf[p + 3] & 0x7f) : buf.readUInt32BE(p) + 4;
    p += ex;
  }
  while (ver >= 3 && p + 10 <= end) {
    const id = buf.toString('latin1', p, p + 4);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const sz = ver === 4 ? ((buf[p + 4] & 0x7f) << 21) | ((buf[p + 5] & 0x7f) << 14) | ((buf[p + 6] & 0x7f) << 7) | (buf[p + 7] & 0x7f) : buf.readUInt32BE(p + 4);
    const body = buf.subarray(p + 10, p + 10 + sz);
    if (id === 'TIT2') out.title = decode(body).slice(0, 120);
    else if (id === 'TPE1') out.artist = decode(body).slice(0, 120);
    else if (id === 'TDRC' || id === 'TYER' || id === 'TORY' || id === 'TDOR') {
      const y = Number(decode(body).slice(0, 4));
      if (y >= 1900 && y <= 2100 && (id === 'TDOR' || id === 'TORY' || !out.year)) out.year = y;
    }
    if (sz <= 0) break;
    p += 10 + sz;
  }
  return out;
}

// En mp3 starter med ID3 eller en MPEG-frame (0xFFEx). Alt andet afvises.
function looksLikeMp3(head) {
  if (head.length < 4) return false;
  if (head.toString('latin1', 0, 3) === 'ID3') return true;
  return head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && (head[1] & 0x06) !== 0;
}

const dirOf = (dataDir) => path.join(dataDir, 'audio');
const pathOf = (dataDir, name) => (NAME_RE.test(name) ? path.join(dirOf(dataDir), name) : null);
const exists = (dataDir, name) => { const p = pathOf(dataDir, name); return Boolean(p) && fs.existsSync(p); };

function totalBytes(dataDir) {
  let n = 0;
  try { for (const f of fs.readdirSync(dirOf(dataDir))) n += fs.statSync(path.join(dirOf(dataDir), f)).size; } catch { /* ingen mappe endnu */ }
  return n;
}

// Gem en uploadet strøm. Returnerer { name, size, tags }. Afviser for store eller ugyldige filer.
async function saveUpload(dataDir, req, { maxTotal = 2 * 1024 ** 3 } = {}) {
  const len = Number(req.headers['content-length'] || 0);
  if (len > MAX_FILE) throw Object.assign(new Error('too_large'), { status: 413 });
  if (totalBytes(dataDir) + len > maxTotal) throw Object.assign(new Error('storage_full'), { status: 507 });
  const dir = dirOf(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.up-${crypto.randomBytes(6).toString('hex')}.tmp`);
  const hash = crypto.createHash('sha256');
  let size = 0;
  let head = Buffer.alloc(0);
  let tagBuf = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk, _e, cb) {
      size += chunk.length;
      if (size > MAX_FILE) return cb(Object.assign(new Error('too_large'), { status: 413 }));
      if (head.length < 4) head = Buffer.concat([head, chunk]).subarray(0, 4);
      if (tagBuf.length < 256 * 1024) tagBuf = Buffer.concat([tagBuf, chunk]).subarray(0, 256 * 1024);
      hash.update(chunk);
      return cb(null, chunk);
    },
  });
  try {
    await pipeline(req, meter, fs.createWriteStream(tmp, { mode: 0o600 }));
    if (size < 1024 || !looksLikeMp3(head)) throw Object.assign(new Error('not_mp3'), { status: 415 });
    const name = `${hash.digest('hex').slice(0, 24)}.mp3`;
    const dest = path.join(dir, name);
    if (fs.existsSync(dest)) fs.rmSync(tmp); else fs.renameSync(tmp, dest);
    return { name, size, tags: readTags(tagBuf) };
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

// Udlever filen med understøttelse af Range (kræves af Safari/iOS for lyd)
function serve(req, res, file, headers = {}) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404); return res.end(); }
  const base = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=600', 'X-Content-Type-Options': 'nosniff', ...headers };
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
  if (m && (m[1] !== '' || m[2] !== '')) {
    let start = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
    let end = m[1] === '' || m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1);
    if (start > end || start >= st.size) { res.writeHead(416, { ...base, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...base, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(file).pipe(res);
}

// Ryd filer, som ingen pakke peger på
function prune(dataDir, usedNames) {
  const used = new Set(usedNames);
  let removed = 0;
  let bytes = 0;
  try {
    for (const f of fs.readdirSync(dirOf(dataDir))) {
      if (f.startsWith('.up-') || (NAME_RE.test(f) && !used.has(f))) {
        const p = path.join(dirOf(dataDir), f);
        bytes += fs.statSync(p).size;
        fs.rmSync(p);
        removed++;
      }
    }
  } catch { /* ingen mappe */ }
  return { removed, bytes };
}

module.exports = { MAX_FILE, NAME_RE, readTags, looksLikeMp3, saveUpload, serve, prune, pathOf, exists, totalBytes, dirOf };
