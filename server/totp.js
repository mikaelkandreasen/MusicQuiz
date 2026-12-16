'use strict';
// Tidsbaserede engangskoder (RFC 6238, SHA-1, 6 cifre, 30 s) og gendannelseskoder.
const crypto = require('node:crypto');

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function b32encode(buf) {
  let bits = 0; let val = 0; let out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += ALPHA[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += ALPHA[(val << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  let bits = 0; let val = 0; const out = [];
  for (const ch of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) { val = (val << 5) | ALPHA.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const newSecret = () => b32encode(crypto.randomBytes(20));

function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}
const stepOf = (now = Date.now()) => Math.floor(now / 1000 / STEP);
const code = (secret, now = Date.now()) => hotp(secret, stepOf(now));

// Returnerer det step, koden passer til (til beskyttelse mod genbrug), ellers 0. Tillader ±1 step for urforskydning.
function verify(secret, token, lastStep = 0, now = Date.now()) {
  const tk = String(token || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(tk) || !secret) return 0;
  const cur = stepOf(now);
  let hit = 0;
  for (const s of [cur - 1, cur, cur + 1]) {
    const a = Buffer.from(hotp(secret, s)); const b = Buffer.from(tk);
    if (crypto.timingSafeEqual(a, b) && s > lastStep) hit = s;
  }
  return hit;
}

const otpauth = (email, secret, issuer = 'MusicQuiz') => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

const RC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRecoveryCodes(n = 8) {
  const out = [];
  for (let i = 0; i < n; i++) { const r = crypto.randomBytes(10); let s = ''; for (const b of r) s += RC[b % RC.length]; out.push(`${s.slice(0, 5)}-${s.slice(5)}`); }
  return out;
}
const hashRecovery = (c) => crypto.createHash('sha256').update(String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

module.exports = { newSecret, code, verify, otpauth, newRecoveryCodes, hashRecovery, b32encode, b32decode, stepOf };
