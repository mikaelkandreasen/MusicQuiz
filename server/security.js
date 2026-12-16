'use strict';
// Konto-sikkerhed og drift: tofaktor, login-historik, helbred, gendannelsestest og persondata.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const totp = require('./totp');
const qr = require('./qr');
const backup = require('./backup');
const dbm = require('./db');

module.exports = function makeSecurity(ctx) {
  const { c, store, rooms, json, fail, limits, ipOf, startSession, publicUser } = ctx;
  const tickets = new Map(); // ticket -> {userId, exp, tries}
  const started = Date.now();
  let lastVerify = null;

  const geoOf = (req) => String(req.headers['cf-ipcountry'] || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 2);
  const uaOf = (req) => String(req.headers['user-agent'] || '').slice(0, 200);
  const logLogin = (req, userId, method, ok) => store.addLogin(userId, ipOf(req), geoOf(req), uaOf(req), method, ok);

  setInterval(() => { const n = Date.now(); for (const [k, v] of tickets) if (v.exp < n) tickets.delete(k); }, 60000).unref();

  // Bruges af /api/login, når kodeordet er rigtigt og tofaktor er slået til
  function beginTicket(u) {
    const id = crypto.randomBytes(24).toString('base64url');
    tickets.set(id, { userId: u.id, exp: Date.now() + 5 * 60000, tries: 0 });
    return id;
  }

  // Tjekker en engangskode eller gendannelseskode. Returnerer 'totp', 'recovery' eller null.
  function checkSecondFactor(u, codeIn) {
    const step = totp.verify(u.totp_secret, codeIn, u.totp_step);
    if (step) { store.setTotpStep(u.id, step); return 'totp'; }
    const h = totp.hashRecovery(codeIn);
    let list = [];
    try { list = JSON.parse(u.recovery || '[]'); } catch { /* tom */ }
    if (list.includes(h)) { store.setRecovery(u.id, list.filter((x) => x !== h)); return 'recovery'; }
    return null;
  }

  return {
    beginTicket, logLogin,
    async handle(req, res, url, user, body) {
      const p = url.pathname; const m = req.method;
      const need = (owner) => { if (!user) { fail(res, 401, 'login_required'); return false; } if (owner && user.role !== 'owner') { fail(res, 403, 'forbidden'); return false; } return true; };

      // ---- Trin 2 af login ----
      if (p === '/api/login/2fa' && m === 'POST') {
        if (!limits.login(`${ipOf(req)}|2fa`)) return fail(res, 429, 'rate_limited') || true;
        const tk = tickets.get(String(body.ticket || ''));
        if (!tk || tk.exp < Date.now()) return fail(res, 401, 'ticket_expired') || true;
        const u = store.userById(tk.userId);
        tk.tries++;
        if (tk.tries > 5) { tickets.delete(body.ticket); logLogin(req, tk.userId, '2fa', false); return fail(res, 401, 'ticket_expired') || true; }
        const how = u && checkSecondFactor(u, body.code);
        if (!how) { logLogin(req, tk.userId, '2fa', false); return fail(res, 401, 'bad_code') || true; }
        tickets.delete(body.ticket);
        logLogin(req, u.id, how === 'totp' ? 'password+app' : 'password+recovery', true);
        store.audit(u, how === 'totp' ? 'login' : 'login.recovery');
        startSession(res, u);
        return json(res, 200, { user: publicUser(u), recoveryLeft: how === 'recovery' ? JSON.parse(store.userById(u.id).recovery).length : undefined }, { 'Set-Cookie': res.getHeader('Set-Cookie') }) || true;
      }

      // ---- Tofaktor på egen konto ----
      if (p === '/api/2fa' && m === 'GET') {
        if (!need()) return true;
        const u = store.userById(user.id);
        return json(res, 200, { on: Boolean(u.totp_on), recoveryLeft: u.totp_on ? JSON.parse(u.recovery || '[]').length : 0 }) || true;
      }
      if (p === '/api/2fa/setup' && m === 'POST') {
        if (!need()) return true;
        if (store.userById(user.id).totp_on) return fail(res, 409, 'totp_already') || true;
        const secret = totp.newSecret();
        store.setTotpSecret(user.id, secret);
        const uri = totp.otpauth(user.email, secret);
        return json(res, 200, { secret, uri, svg: qr.toSvg(uri, { label: 'QR-kode til authenticator-app' }) }) || true;
      }
      if (p === '/api/2fa/enable' && m === 'POST') {
        if (!need()) return true;
        if (!limits.login(`${ipOf(req)}|2fa-setup`)) return fail(res, 429, 'rate_limited') || true;
        const u = store.userById(user.id);
        if (u.totp_on || !u.totp_secret) return fail(res, 409, 'totp_not_started') || true;
        const step = totp.verify(u.totp_secret, body.code, 0);
        if (!step) return fail(res, 400, 'bad_code') || true;
        const codes = totp.newRecoveryCodes(8);
        store.enableTotp(u.id, codes.map(totp.hashRecovery));
        store.setTotpStep(u.id, step);
        store.audit(user, '2fa.on');
        return json(res, 200, { recovery: codes }) || true;
      }
      if (p === '/api/2fa/disable' && m === 'POST') {
        if (!need()) return true;
        if (!limits.login(`${ipOf(req)}|2fa-off`)) return fail(res, 429, 'rate_limited') || true;
        const u = store.userById(user.id);
        if (!require('./auth').verifyPassword(String(body.password || ''), u.pass_hash)) return fail(res, 403, 'bad_login') || true;
        if (u.totp_on && !checkSecondFactor(u, body.code)) return fail(res, 403, 'bad_code') || true;
        store.disableTotp(u.id);
        store.audit(user, '2fa.off');
        return json(res, 200, { ok: true }) || true;
      }
      if (p === '/api/2fa/recovery' && m === 'POST') { // nye gendannelseskoder (kræver kode)
        if (!need()) return true;
        const u = store.userById(user.id);
        if (!u.totp_on || !checkSecondFactor(u, body.code)) return fail(res, 403, 'bad_code') || true;
        const codes = totp.newRecoveryCodes(8);
        store.setRecovery(u.id, codes.map(totp.hashRecovery));
        store.audit(user, '2fa.recovery');
        return json(res, 200, { recovery: codes }) || true;
      }
      let mm = /^\/api\/admin\/users\/(\d+)\/reset2fa$/.exec(p);
      if (mm && m === 'POST') {
        if (!need(true)) return true;
        const target = store.userById(Number(mm[1]));
        if (!target || target.role === 'owner') return fail(res, 404, 'not_found') || true;
        store.disableTotp(target.id);
        store.dropUserSessions(target.id);
        store.audit(user, 'user.reset2fa', `#${target.id}`);
        return json(res, 200, { ok: true }) || true;
      }

      // ---- Login-historik ----
      if (p === '/api/admin/logins' && m === 'GET') {
        if (!need(true)) return true;
        return json(res, 200, { items: store.listLogins(200), perIp: store.loginsByIp() }) || true;
      }

      // ---- Helbred ----
      if (p === '/api/admin/health' && m === 'GET') {
        if (!need(true)) return true;
        let disk = null;
        try { const s = fs.statfsSync(c.dataDir); disk = { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) }; } catch { /* ikke understøttet */ }
        const sch = ctx.scheduler();
        const list = backup.list(c.dataDir);
        const newest = list[0] || null;
        const cfg = sch.config();
        const errors = store.listAudit(300).filter((a) => /fail|error/i.test(a.action)).slice(0, 8).map((a) => ({ ts: a.ts, action: a.action, detail: a.detail }));
        const mem = process.memoryUsage();
        return json(res, 200, {
          version: c.version, node: process.version, uptime: Math.round((Date.now() - started) / 1000),
          mem: { rss: mem.rss, heap: mem.heapUsed }, load: os.loadavg(), disk,
          db: { check: store.quickCheck(), bytes: (() => { try { return fs.statSync(path.join(c.dataDir, 'musicquiz.db')).size; } catch { return 0; } })(), schema: dbm.SCHEMA_VERSION },
          backup: { hours: cfg.hours, newest: newest && { name: newest.name, created: newest.created, kind: newest.kind }, lastAuto: sch.lastAuto(), next: sch.nextRun(), lastError: sch.lastError || null, count: list.length },
          restoreTest: lastVerify,
          rooms: rooms.rooms.size,
          unsafeDefaults: false,
          errors,
        }) || true;
      }

      // ---- Gendannelsestest ----
      mm = /^\/api\/admin\/backups\/(latest|[A-Za-z0-9._-]+)\/verify$/.exec(p);
      if (mm && m === 'POST') {
        if (!need(true)) return true;
        const name = mm[1] === 'latest' ? (backup.list(c.dataDir)[0] || {}).name : mm[1];
        const file = name && backup.resolve(c.dataDir, name);
        if (!file) return fail(res, 404, 'not_found') || true;
        try {
          const r = await backup.verify(c.dataDir, file, { knownSchema: dbm.SCHEMA_VERSION });
          lastVerify = { name, at: Date.now(), ok: r.ok };
          store.audit(user, r.ok ? 'backup.verify' : 'backup.verify.failed', name);
          return json(res, 200, { name, ...r }) || true;
        } catch (e) {
          lastVerify = { name, at: Date.now(), ok: false };
          store.audit(user, 'backup.verify.failed', name);
          return fail(res, 400, 'bad_backup', { detail: String(e.message).slice(0, 200) }) || true;
        }
      }

      // ---- Persondata ----
      if (p === '/api/admin/privacy' && m === 'GET') {
        if (!need(true)) return true;
        const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
        if (q.length < 3) return fail(res, 400, 'too_short') || true;
        const r = store.findPersonal(q);
        return json(res, 200, { users: r.users.length, owners: r.users.filter((u) => u.role === 'owner').length, feedback: r.feedback }) || true;
      }
      if (p === '/api/admin/privacy/delete' && m === 'POST') {
        if (!need(true)) return true;
        const q = String(body.q || '').trim().toLowerCase();
        if (q.length < 3) return fail(res, 400, 'too_short') || true;
        const r = store.erasePersonal(q);
        store.audit(user, 'privacy.delete', `brugere ${r.users}, feedback ${r.feedback}`);
        return json(res, 200, r) || true;
      }
      return false;
    },
  };
};
