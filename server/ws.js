'use strict';
// Minimal WebSocket-server (RFC 6455) uden afhængigheder: tekstframes, ping/pong, lukning.
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 64 * 1024;

class Socket extends EventEmitter {
  constructor(raw) {
    super();
    this.raw = raw;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.alive = true;
    this.closed = false;
    this.ctx = {};
    raw.on('data', (d) => this.onData(d));
    raw.on('close', () => this.finish());
    raw.on('error', () => this.finish());
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const f = this.parse();
      if (!f) return;
      if (f === 'bad') return this.close(1002);
      this.handleFrame(f);
    }
  }

  parse() {
    const b = this.buffer;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let off = 2;
    if (!masked) return 'bad';
    if (len === 126) {
      if (b.length < 4) return null;
      len = b.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (b.length < 10) return null;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_PAYLOAD)) return 'bad';
      len = Number(big);
      off = 10;
    }
    if (len > MAX_PAYLOAD) return 'bad';
    if (b.length < off + 4 + len) return null;
    const mask = b.subarray(off, off + 4);
    const payload = Buffer.from(b.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    this.buffer = b.subarray(off + 4 + len);
    return { fin, opcode, payload };
  }

  handleFrame({ fin, opcode, payload }) {
    if (opcode === 0x8) return this.close(1000);
    if (opcode === 0x9) return this.frame(0xa, payload);
    if (opcode === 0xa) {
      this.alive = true;
      return undefined;
    }
    if (opcode === 0x1 || opcode === 0x0) {
      this.fragments.push(payload);
      if (this.fragments.reduce((s, p) => s + p.length, 0) > MAX_PAYLOAD) return this.close(1009);
      if (fin) {
        const msg = Buffer.concat(this.fragments).toString('utf8');
        this.fragments = [];
        this.emit('message', msg);
      }
      return undefined;
    }
    return this.close(1003);
  }

  frame(opcode, payload = Buffer.alloc(0)) {
    if (this.closed || this.raw.destroyed) return;
    const len = payload.length;
    let head;
    if (len < 126) {
      head = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      head = Buffer.alloc(4);
      head[0] = 0x80 | opcode;
      head[1] = 126;
      head.writeUInt16BE(len, 2);
    } else {
      head = Buffer.alloc(10);
      head[0] = 0x80 | opcode;
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(len), 2);
    }
    this.raw.write(Buffer.concat([head, payload]));
  }

  send(text) {
    this.frame(0x1, Buffer.from(String(text), 'utf8'));
  }

  ping() {
    this.alive = false;
    this.frame(0x9);
  }

  close(code = 1000) {
    if (this.closed) return;
    const p = Buffer.alloc(2);
    p.writeUInt16BE(code);
    this.frame(0x8, p);
    this.finish();
    this.raw.end();
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
    this.raw.destroy();
  }
}

function attach(server, { verify, onConnection, pingMs = 25000 }) {
  const sockets = new Set();
  server.on('upgrade', (req, raw) => {
    const url = new URL(req.url, 'http://x');
    const key = req.headers['sec-websocket-key'];
    const ok =
      url.pathname === '/ws' &&
      String(req.headers.upgrade || '').toLowerCase() === 'websocket' &&
      key &&
      req.headers['sec-websocket-version'] === '13' &&
      verify(req);
    if (!ok) {
      raw.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return raw.destroy();
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    raw.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    raw.setNoDelay(true);
    const sock = new Socket(raw);
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    return onConnection(sock, req);
  });
  const timer = setInterval(() => {
    for (const s of sockets) {
      if (!s.alive) s.finish();
      else s.ping();
    }
  }, pingMs);
  timer.unref();
  return { sockets, stop: () => clearInterval(timer) };
}

module.exports = { attach, Socket };
