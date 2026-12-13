'use strict';
const crypto = require('node:crypto');

// Argon2id hvis Node har det (24.7+), ellers scrypt. Formatet er selvbeskrivende, så begge kan læses.
const HAS_ARGON = typeof crypto.argon2Sync === 'function';
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  if (HAS_ARGON) {
    const h = crypto.argon2Sync('argon2id', { message: Buffer.from(pw), nonce: salt, parallelism: 1, tagLength: 32, memory: 19456, passes: 2 });
    return `argon2id$${salt.toString('base64')}$${h.toString('base64')}`;
  }
  const h = crypto.scryptSync(pw, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}

function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (!s || !h) return false;
  const salt = Buffer.from(s, 'base64');
  const want = Buffer.from(h, 'base64');
  let got;
  if (alg === 'argon2id' && HAS_ARGON) {
    got = crypto.argon2Sync('argon2id', { message: Buffer.from(pw), nonce: salt, parallelism: 1, tagLength: 32, memory: 19456, passes: 2 });
  } else if (alg === 'scrypt') {
    got = crypto.scryptSync(pw, salt, 32, SCRYPT);
  } else {
    return false;
  }
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, { maxAge, sameSite = 'Strict', secure = true, path = '/' } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=${sameSite}`;
  if (secure) c += '; Secure';
  if (maxAge !== undefined) c += `; Max-Age=${maxAge}`;
  return c;
}

const validEmail = (e) => typeof e === 'string' && e.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const validPassword = (p) => typeof p === 'string' && p.length >= 10 && p.length <= 200;

// Enkel hastighedsbegrænsning pr. nøgle (glidende vindue i hukommelsen)
function limiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      hits.set(key, arr);
      return false;
    }
    arr.push(now);
    hits.set(key, arr);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return true;
  };
}

module.exports = { hashPassword, verifyPassword, sha, token, parseCookies, cookie, validEmail, validPassword, limiter, HAS_ARGON };
