'use strict';
// Minimal ZIP-skriver (streaming, deflate eller store) og -læser (central directory). Ingen afhængigheder.
const fs = require('node:fs');
const zlib = require('node:zlib');
const { once } = require('node:events');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crcUpdate(crc, buf) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const dosTime = (d) => ({ time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() });

// Sikre navne: ingen absolutte stier, "..", backslash eller kontroltegn
function safeName(name) {
  const n = String(name).replace(/\\/g, '/');
  if (!n || n.startsWith('/') || n.split('/').some((p) => p === '..' || p === '') || /[\u0000-\u001f]/.test(n)) return null;
  return n;
}

class ZipWriter {
  constructor(file) {
    this.out = fs.createWriteStream(file, { mode: 0o600 });
    this.offset = 0;
    this.entries = [];
    this.failed = null;
    this.out.on('error', (e) => { this.failed = e; });
  }

  async write(buf) {
    if (this.failed) throw this.failed;
    this.offset += buf.length;
    if (!this.out.write(buf)) await once(this.out, 'drain');
  }

  // data: Buffer eller { file } der streames fra disken
  async add(name, data, { deflate = true, mtime = new Date() } = {}) {
    const safe = safeName(name);
    if (!safe) throw new Error(`Ugyldigt filnavn i zip: ${name}`);
    const nameBuf = Buffer.from(safe, 'utf8');
    const { time, date } = dosTime(mtime);
    const method = deflate ? 8 : 0;
    const start = this.offset;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0808, 6); // bit 3 = data descriptor, bit 11 = utf-8
    head.writeUInt16LE(method, 8);
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt16LE(nameBuf.length, 26);
    await this.write(Buffer.concat([head, nameBuf]));
    let crc = 0;
    let size = 0;
    let csize = 0;
    const emit = async (chunk) => { csize += chunk.length; await this.write(chunk); };
    const source = Buffer.isBuffer(data) ? [data] : fs.createReadStream(data.file, { highWaterMark: 256 * 1024 });
    const def = deflate ? zlib.createDeflateRaw({ level: 6 }) : null;
    const pump = def ? (async () => { for await (const c of def) await emit(c); })() : null;
    for await (const chunk of source) {
      crc = crcUpdate(crc, chunk);
      size += chunk.length;
      if (def) { if (!def.write(chunk)) await once(def, 'drain'); } else await emit(chunk);
    }
    if (def) { def.end(); await pump; }
    const dd = Buffer.alloc(16);
    dd.writeUInt32LE(0x08074b50, 0);
    dd.writeUInt32LE(crc, 4);
    dd.writeUInt32LE(csize, 8);
    dd.writeUInt32LE(size, 12);
    await this.write(dd);
    this.entries.push({ nameBuf, method, time, date, crc, csize, size, offset: start });
    return { size, csize };
  }

  async finish() {
    const cdStart = this.offset;
    for (const e of this.entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4);
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0808, 8);
      h.writeUInt16LE(e.method, 10);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.csize, 20);
      h.writeUInt32LE(e.size, 24);
      h.writeUInt16LE(e.nameBuf.length, 28);
      h.writeUInt32LE(e.offset, 42);
      await this.write(Buffer.concat([h, e.nameBuf]));
    }
    const cdSize = this.offset - cdStart;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(cdStart, 16);
    await this.write(end);
    this.out.end();
    await once(this.out, 'close');
    if (this.failed) throw this.failed;
  }
}

// Læser en zip fra disk. Afviser zip64, flere diske og krypterede filer.
function openZip(file, { maxEntries = 5000, maxTotal = 4 * 1024 ** 3 } = {}) {
  const fd = fs.openSync(file, 'r');
  const size = fs.fstatSync(fd).size;
  const close = () => fs.closeSync(fd);
  try {
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let p = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (p < 0) throw new Error('Ikke en zip-fil');
    const count = tail.readUInt16LE(p + 10);
    const cdSize = tail.readUInt32LE(p + 12);
    const cdOff = tail.readUInt32LE(p + 16);
    if (count === 0xffff || cdOff === 0xffffffff) throw new Error('zip64 understøttes ikke');
    if (count > maxEntries) throw new Error('For mange filer i zip');
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    const entries = [];
    let total = 0;
    p = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error('Ødelagt zip');
      const flags = cd.readUInt16LE(p + 8);
      if (flags & 1) throw new Error('Krypteret zip understøttes ikke');
      const e = { method: cd.readUInt16LE(p + 10), crc: cd.readUInt32LE(p + 16), csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42) };
      const nl = cd.readUInt16LE(p + 28);
      const xl = cd.readUInt16LE(p + 30);
      const cl = cd.readUInt16LE(p + 32);
      e.name = cd.toString('utf8', p + 46, p + 46 + nl);
      e.dir = e.name.endsWith('/');
      total += e.size;
      if (total > maxTotal) throw new Error('Zip er for stor udpakket');
      entries.push(e);
      p += 46 + nl + xl + cl;
    }
    const raw = (e) => {
      const h = Buffer.alloc(30);
      fs.readSync(fd, h, 0, 30, e.offset);
      if (h.readUInt32LE(0) !== 0x04034b50) throw new Error('Ødelagt zip');
      return e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
    };
    // Pak én fil ud til disk (streaming) og kontrollér CRC
    const extract = async (e, dest) => {
      const start = raw(e);
      const src = fs.createReadStream(file, { start, end: Math.max(start, start + e.csize - 1), highWaterMark: 256 * 1024 });
      const out = fs.createWriteStream(dest, { mode: 0o600 });
      let crc = 0;
      let n = 0;
      const check = new (require('node:stream').Transform)({ transform(c, _e, cb) { crc = crcUpdate(crc, c); n += c.length; if (n > e.size + 1) return cb(new Error('Filen er større end angivet')); return cb(null, c); } });
      const chain = [];
      if (e.csize > 0) chain.push(src);
      if (e.method === 8) chain.push(zlib.createInflateRaw());
      else if (e.method !== 0) throw new Error('Ukendt komprimering');
      if (e.csize === 0) { out.end(); await once(out, 'close'); return; }
      await require('node:stream/promises').pipeline(...chain, check, out);
      if (crc !== e.crc || n !== e.size) throw new Error(`CRC-fejl i ${e.name}`);
    };
    const readBuf = async (e, max = 4 * 1024 * 1024) => {
      if (e.size > max) throw new Error('Filen er for stor til at læse');
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
      try { await extract(e, tmp); return fs.readFileSync(tmp); } finally { fs.rmSync(tmp, { force: true }); }
    };
    return { entries, extract, readBuf, close };
  } catch (e) {
    close();
    throw e;
  }
}

module.exports = { ZipWriter, openZip, safeName, crcUpdate };
