'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cfg = require('./config');
const dbm = require('./db');
const auth = require('./auth');
const wsm = require('./ws');
const packsm = require('./packs');
const { RoomManager } = require('./rooms');
const { Builder } = require('./builder');
const engine = require('./engine');
const audio = require('./audio');
const backup = require('./backup');
const makeRoutes = require('./routes');
const makeSecurity = require('./security');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
};
const SPA = new Set(['/', '/host', '/admin', '/rules', '/setup', '/player', '/login', '/feedback', '/account', '/changelog']);
const SESSION_MS = 14 * 24 * 3600 * 1000;
const SESSION_COOKIE = 'mq_s';
const DEVICE_COOKIE = 'mq_dev';

function createApp(opts = {}) {
  const c = { ...cfg, ...opts };
  fs.mkdirSync(c.dataDir, { recursive: true });
  const restored = backup.applyPending(c.dataDir);
  if (restored && !opts.quiet) console.log('Backup gendannet. Den tidligere tilstand ligger i pre-restore-mappen.');
  const db = dbm.open(c.dataDir);
  const store = dbm.makeStore(db);
  if (restored) store.audit(null, 'backup.restored', 'ved opstart');
  const customDir = path.join(c.dataDir, 'packs');
  let packs = new Map();
  const reloadPacks = () => {
    const dirs = [[customDir, 'custom'], [c.bundledPacksDir, 'bundled']];
    if (c.demo) dirs.push([c.demoPacksDir, 'demo']);
    packs = packsm.loadAll(dirs);
  };
  reloadPacks();

  const settings = () => ({
    allowSeed: store.getSetting('allowSeed') !== '0',
    allowExplicit: store.getSetting('allowExplicit') !== '0',
    defaultTurn: Number(store.getSetting('defaultTurn')) || c.limits.defaultTurn,
    registration: store.getSetting('registration') !== '0',
    audioMaxMb: Number(store.getSetting('audioMaxMb')) || 2000,
    feedbackKeepDays: store.getSetting('feedbackKeepDays') === undefined || store.getSetting('feedbackKeepDays') === null ? 365 : Number(store.getSetting('feedbackKeepDays')),
  });
  const visible = (p, user) => p.source !== 'custom' || p.meta.shared === true || (user && (user.role === 'owner' || Number(p.meta.owner) === user.id));
  const editable = (p, user) => Boolean(user) && (user.role === 'owner' || (p.source === 'custom' && Number(p.meta.owner) === user.id));
  const getPack = (id, hostId) => {
    const p = packs.get(id);
    if (!p) return null;
    return visible(p, hostId ? { id: hostId, role: store.userById(hostId)?.role } : null) ? p : null;
  };
  const rooms = new RoomManager({ store, getPack, settings, audioFiles: (n) => audio.exists(c.dataDir, n) });
  const resumed = rooms.load();
  if (resumed && !opts.quiet) console.log(`${resumed} igangværende spil genoptaget.`);
  const builder = new Builder({ version: c.version });
  const jobs = new Map();

  let setupToken = null;
  if (store.countUsers() === 0) {
    setupToken = auth.token(12);
    try {
      fs.mkdirSync(c.dataDir, { recursive: true });
      fs.writeFileSync(path.join(c.dataDir, 'setup-token.txt'), `${setupToken}\n`, { mode: 0o600 });
    } catch { /* hukommelsesdatabase */ }
    if (!opts.quiet) console.log(`\n  Førstegangsopsætning: åbn /setup og brug koden ${setupToken}\n  (koden står også i data/setup-token.txt)\n`);
  }

  // ---------- hjælpere ----------
  const ipOf = (req) => {
    if (c.trustProxy) {
      const h = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (h) return h;
    }
    return req.socket.remoteAddress || 'x';
  };
  const hostOf = (req) => {
    if (c.baseUrl) return c.baseUrl;
    const h = String(req.headers.host || 'localhost').replace(/[^A-Za-z0-9.:\-\[\]]/g, '');
    const proto = c.trustProxy && req.headers['x-forwarded-proto'] === 'https' ? 'https' : req.socket.encrypted ? 'https' : (c.secureCookies && c.trustProxy ? 'https' : 'http');
    return `${proto}://${h}`;
  };
  const userOf = (req) => {
    const id = auth.parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!id) return null;
    const s = store.session(auth.sha(id));
    if (!s) return null;
    const u = store.userById(s.user_id);
    return u && u.status === 'active' ? u : null;
  };
  const sec = (extra = {}) => ({
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    ...(c.secureCookies ? { 'Strict-Transport-Security': 'max-age=15552000' } : {}),
    ...extra,
  });
  const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
  const json = (res, status, body, headers = {}) => {
    const s = JSON.stringify(body);
    res.writeHead(status, sec({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(s), ...headers }));
    res.end(s);
  };
  const fail = (res, status, code, extra) => json(res, status, { error: code, ...extra });
  const readBody = (req, max = 512 * 1024) => new Promise((resolve, reject) => {
    const parts = [];
    let n = 0;
    req.on('data', (d) => {
      n += d.length;
      if (n > max) {
        reject(Object.assign(new Error('too_large'), { status: 413 }));
        req.destroy();
      } else parts.push(d);
    });
    req.on('end', () => {
      try { resolve(n ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad_json'), { status: 400 })); }
    });
    req.on('error', reject);
  });
  const sameOrigin = (req) => {
    const o = req.headers.origin;
    if (!o) return true;
    try { return new URL(o).host === req.headers.host; } catch { return false; }
  };

  const limits = { login: auth.limiter(10, 15 * 60 * 1000), register: auth.limiter(5, 3600 * 1000), join: auth.limiter(30, 60 * 1000), api: auth.limiter(600, 60 * 1000), token: auth.limiter(60, 60 * 1000), upload: auth.limiter(120, 60 * 1000), feedback: auth.limiter(6, 3600 * 1000), audio: auth.limiter(1200, 60 * 1000) };

  function startSession(res, user, extra = []) {
    const id = auth.token(32);
    store.addSession(auth.sha(id), user.id, Date.now() + SESSION_MS);
    res.setHeader('Set-Cookie', [auth.cookie(SESSION_COOKIE, id, { maxAge: SESSION_MS / 1000, secure: c.secureCookies }), ...extra]);
  }
  const publicUser = (u) => u && { id: u.id, email: u.email, role: u.role };
  const packSummary = (p, user) => {
    const s = settings();
    return {
      id: p.meta.id, name: p.meta.name, description: p.meta.description || null, kids: p.meta.kids === true || p.meta.audience === 'kids',
      source: p.source, shared: p.source !== 'custom' || p.meta.shared === true, editable: editable(p, user),
      total: p.tracks.length, playable: p.tracks.filter((t) => packsm.isPlayable(t, { allowSeed: s.allowSeed })).length,
    };
  };

  const scheduler = new backup.Scheduler({ store, dataDir: c.dataDir, version: c.version, tickMs: opts.backupTickMs || 60000, log: (m) => !opts.quiet && console.log(m), onRun: (kind, r) => store.audit(null, `backup.${kind}`, r.name) });
  const restart = () => { (opts.onRestart || (() => { console.log('Genstarter for at gendanne backup…'); process.exit(0); }))(); };
  const routes = makeRoutes({
    c, store, rooms, json, fail, sec, limits, ipOf, readBody, customDir, reloadPacks, packs: () => packs, visible, editable,
    audioMax: () => settings().audioMaxMb * 1024 * 1024, scheduler: () => scheduler, restart,
  });
  const security = makeSecurity({ c, store, rooms, json, fail, limits, ipOf, startSession, publicUser, scheduler: () => scheduler });
  // Opbevaring: feedback-kontaktoplysninger slettes efter den valgte tid (0 = aldrig)
  const retention = setInterval(() => { try { store.purgeFeedbackContacts(settings().feedbackKeepDays); } catch { /* ok */ } }, 6 * 3600 * 1000);
  retention.unref();

  // ---------- API ----------
  async function api(req, res, url) {
    const m = req.method;
    const p = url.pathname;
    if (!limits.api(ipOf(req))) return fail(res, 429, 'rate_limited');
    const user = userOf(req);
    if (m !== 'GET' && m !== 'HEAD') {
      if (!sameOrigin(req)) return fail(res, 403, 'bad_origin');
      if (m === 'POST' && await routes.raw(req, res, url, user)) return undefined;
      if (m !== 'DELETE' && !String(req.headers['content-type'] || '').startsWith('application/json')) return fail(res, 415, 'json_only');
    }
    const need = () => { if (!user) { fail(res, 401, 'login_required'); return false; } return true; };
    const owner = () => { if (!need()) return false; if (user.role !== 'owner') { fail(res, 403, 'owner_only'); return false; } return true; };
    const body = m === 'GET' || m === 'HEAD' || m === 'DELETE' ? {} : await readBody(req);
    let mm;

    if (p === '/api/init' && m === 'GET') {
      return json(res, 200, { user: publicUser(user), needsSetup: store.countUsers() === 0, langs: c.langs, demo: c.demo, version: c.version, builder: builder.ready, registration: settings().registration, limits: c.limits, defaultTurn: settings().defaultTurn, need: { timeline: [engine.minTracks('timeline', 1), engine.minTracks('timeline', 2)], bingo: [engine.minTracks('bingo', 1), engine.minTracks('bingo', 2)] }, argon: auth.HAS_ARGON });
    }
    if (p === '/api/setup' && m === 'POST') {
      if (store.countUsers() > 0 || !setupToken) return fail(res, 403, 'already_setup');
      if (!limits.login(ipOf(req))) return fail(res, 429, 'rate_limited');
      const given = Buffer.from(String(body.token || ''));
      const want = Buffer.from(setupToken);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return fail(res, 403, 'bad_setup_token');
      if (!auth.validEmail(body.email)) return fail(res, 400, 'bad_email');
      if (!auth.validPassword(body.password)) return fail(res, 400, 'bad_password');
      const id = store.addUser(body.email.toLowerCase(), auth.hashPassword(body.password), 'owner', 'active');
      setupToken = null;
      store.audit({ id }, 'setup');
      try { fs.rmSync(path.join(c.dataDir, 'setup-token.txt'), { force: true }); } catch { /* ok */ }
      startSession(res, { id });
      return json(res, 200, { user: publicUser(store.userById(id)) }, res.getHeader('Set-Cookie') ? { 'Set-Cookie': res.getHeader('Set-Cookie') } : {});
    }
    if (p === '/api/register' && m === 'POST') {
      if (!settings().registration) return fail(res, 403, 'registration_closed');
      if (!limits.register(ipOf(req))) return fail(res, 429, 'rate_limited');
      if (!auth.validEmail(body.email)) return fail(res, 400, 'bad_email');
      if (!auth.validPassword(body.password)) return fail(res, 400, 'bad_password');
      if (!store.userByEmail(body.email.toLowerCase())) store.addUser(body.email.toLowerCase(), auth.hashPassword(body.password), 'host', 'pending');
      return json(res, 200, { ok: true }); // samme svar, uanset om adressen findes
    }
    if (p === '/api/login' && m === 'POST') {
      const email = String(body.email || '').toLowerCase();
      if (!limits.login(`${ipOf(req)}|${email}`)) return fail(res, 429, 'rate_limited');
      const u = store.userByEmail(email);
      const fakeHash = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
      if (u && u.locked_until > Date.now()) return fail(res, 429, 'locked');
      const ok = auth.verifyPassword(String(body.password || ''), u ? u.pass_hash : fakeHash);
      if (!u || !ok) {
        security.logLogin(req, u ? u.id : null, 'password', false);
        if (u) store.setFailed(u.id, u.failed + 1 >= 5 ? 0 : u.failed + 1, u.failed + 1 >= 5 ? Date.now() + 15 * 60 * 1000 : 0);
        return fail(res, 401, 'bad_login');
      }
      if (u.status !== 'active') return fail(res, 403, 'pending');
      store.setFailed(u.id, 0, 0);
      if (u.totp_on) return json(res, 200, { need2fa: true, ticket: security.beginTicket(u) });
      security.logLogin(req, u.id, 'password', true);
      store.audit(u, 'login');
      startSession(res, u);
      return json(res, 200, { user: publicUser(u) }, { 'Set-Cookie': res.getHeader('Set-Cookie') });
    }
    if (p === '/api/logout' && m === 'POST') {
      const id = auth.parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (id) store.dropSession(auth.sha(id));
      return json(res, 200, { ok: true }, { 'Set-Cookie': auth.cookie(SESSION_COOKIE, '', { maxAge: 0, secure: c.secureCookies }) });
    }
    if (p === '/api/password' && m === 'POST') {
      if (!need()) return undefined;
      if (!auth.verifyPassword(String(body.old || ''), user.pass_hash)) return fail(res, 403, 'bad_login');
      if (!auth.validPassword(body.password)) return fail(res, 400, 'bad_password');
      store.setHash(user.id, auth.hashPassword(body.password));
      return json(res, 200, { ok: true });
    }

    // Pakker
    if (p === '/api/packs' && m === 'GET') {
      return json(res, 200, { packs: [...packs.values()].filter((x) => visible(x, user)).map((x) => packSummary(x, user)) });
    }
    if (p === '/api/packs' && m === 'POST') {
      if (!need()) return undefined;
      const id = String(body.id || '').toLowerCase();
      if (!packsm.ID_RE.test(id)) return fail(res, 400, 'bad_pack_id');
      if (packs.has(id)) return fail(res, 409, 'pack_exists');
      const meta = { id, name: { da: packsm.cleanText(body.name || id, 60) }, owner: user.id, shared: false };
      packsm.writePack(path.join(customDir, id), meta, []);
      reloadPacks();
      return json(res, 200, { id });
    }
    if ((mm = /^\/api\/packs\/([a-z0-9-]+)$/.exec(p))) {
      const pk = packs.get(mm[1]);
      if (!pk || !visible(pk, user)) return fail(res, 404, 'not_found');
      if (m === 'GET') {
        if (!user) return fail(res, 401, 'login_required');
        return json(res, 200, { pack: packSummary(pk, user), meta: pk.meta, tracks: pk.tracks, validation: packsm.validate(pk.meta, pk.tracks) });
      }
      if (!need()) return undefined;
      if (m === 'PUT') {
        if (!editable(pk, user)) return fail(res, 403, 'forbidden');
        const meta = { ...pk.meta, name: {}, owner: pk.source === 'custom' ? pk.meta.owner : user.id };
        for (const l of packsm.LANGS) if (body.name?.[l]) meta.name[l] = packsm.cleanText(body.name[l], 60);
        if (!meta.name.da) return fail(res, 400, 'name_required');
        meta.description = packsm.cleanText(body.description || '', 200) || undefined;
        meta.shared = pk.source === 'custom' ? body.shared === true : true;
        if (user.role !== 'owner' && body.shared === true) meta.shared = true;
        const tracks = (Array.isArray(body.tracks) ? body.tracks : []).slice(0, 2000).map((t) => {
          const o = {
            spotify_id: String(t.spotify_id || '').trim(), isrc: String(t.isrc || '').toUpperCase().slice(0, 12),
            artist: packsm.cleanText(t.artist), title: packsm.cleanText(t.title),
            year: t.year === '' || t.year === null || t.year === undefined ? null : Number(t.year),
            year_source: packsm.cleanText(t.year_source || '', 20), explicit: t.explicit === true, flag: packsm.cleanText(t.flag || '', 40),
            audio: packsm.AUDIO_RE.test(String(t.audio || '')) ? String(t.audio) : '', clip_start: Math.max(0, Math.min(3600, Number(t.clip_start) || 0)),
          };
          if (o.year !== null && o.year_source === '') o.year_source = 'manual';
          o.id = packsm.trackId(o);
          return o;
        });
        const v = packsm.validate(meta, tracks);
        if (v.errors.length) return fail(res, 400, 'invalid_pack', { details: v.errors.slice(0, 20) });
        packsm.writePack(path.join(customDir, meta.id), meta, tracks);
        reloadPacks();
        store.audit(user, 'pack.save', `${meta.id} (${tracks.length})`);
        return json(res, 200, { ok: true, validation: v });
      }
      if (m === 'DELETE') {
        if (pk.source !== 'custom' || !editable(pk, user)) return fail(res, 403, 'forbidden');
        fs.rmSync(path.join(customDir, pk.meta.id), { recursive: true, force: true });
        reloadPacks();
        store.audit(user, 'pack.delete', pk.meta.id);
        return json(res, 200, { ok: true });
      }
    }
    if ((mm = /^\/api\/packs\/([a-z0-9-]+)\/csv$/.exec(p)) && m === 'GET') {
      const pk = packs.get(mm[1]);
      if (!need()) return undefined;
      if (!pk || !visible(pk, user)) return fail(res, 404, 'not_found');
      res.writeHead(200, sec({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${pk.meta.id}.csv"`, 'Cache-Control': 'no-store' }));
      return res.end(packsm.tracksToCsv(pk.tracks));
    }
    if ((mm = /^\/api\/packs\/([a-z0-9-]+)\/import$/.exec(p)) && m === 'POST') {
      const pk = packs.get(mm[1]);
      if (!need()) return undefined;
      if (!pk || !editable(pk, user)) return fail(res, 403, 'forbidden');
      const rows = packsm.parseList(String(body.text || '').slice(0, 200000));
      const have = new Set(pk.tracks.map((t) => t.id));
      return json(res, 200, { tracks: rows.filter((r) => !have.has(r.id)) });
    }
    if ((mm = /^\/api\/packs\/([a-z0-9-]+)\/build$/.exec(p)) && m === 'POST') {
      if (!owner()) return undefined;
      const pk = packs.get(mm[1]);
      if (!pk) return fail(res, 404, 'not_found');
      if (!builder.ready) return fail(res, 400, 'builder_not_configured');
      if ([...jobs.values()].some((j) => j.state === 'running')) return fail(res, 409, 'job_running');
      const id = auth.token(8);
      const job = { id, pack: pk.meta.id, state: 'running', i: 0, total: pk.tracks.length, errors: [] };
      jobs.set(id, job);
      const meta = { ...pk.meta, owner: pk.source === 'custom' ? pk.meta.owner : user.id, shared: pk.source === 'custom' ? pk.meta.shared : true };
      builder.run(pk.tracks, (pr) => { job.i = pr.i; if (pr.error && job.errors.length < 5) job.errors.push(pr.error); })
        .then((out) => { packsm.writePack(path.join(customDir, meta.id), meta, out); reloadPacks(); job.state = 'done'; })
        .catch((e) => { job.state = 'failed'; job.errors.push(e.message); });
      return json(res, 200, { job: id });
    }
    if ((mm = /^\/api\/jobs\/([\w-]+)$/.exec(p)) && m === 'GET') {
      if (!owner()) return undefined;
      const j = jobs.get(mm[1]);
      return j ? json(res, 200, j) : fail(res, 404, 'not_found');
    }

    // Rum
    if (p === '/api/rooms' && m === 'POST') {
      if (!need()) return undefined;
      const type = body.type === 'bingo' ? 'bingo' : 'timeline';
      const packIds = (Array.isArray(body.packs) ? body.packs : []).filter((x) => typeof x === 'string' && getPack(x, user.id)).slice(0, 12);
      if (!packIds.length) return fail(res, 400, 'no_pack');
      const solo = body.solo === true;
      const mode = body.mode === 'direct' ? 'direct' : 'scan';
      const turnSeconds = Math.min(c.limits.maxTurn, Math.max(c.limits.minTurn, Number(body.turnSeconds) || settings().defaultTurn));
      const r = rooms.create(user.id, { type, packIds, solo, mode, turnSeconds, baseUrl: hostOf(req) });
      if (r.error) return fail(res, 429, r.error);
      const have = r.room.buildPool().length;
      const minNeeded = engine.minTracks(type, solo ? 1 : 2);
      if (have < minNeeded) {
        r.room.close();
        rooms.rooms.delete(r.room.code);
        return fail(res, 400, 'few_tracks', { have, need: minNeeded });
      }
      return json(res, 200, { code: r.room.code, tracks: have, needed: minNeeded });
    }
    if ((mm = /^\/api\/rooms\/([A-Za-z0-9]{6})$/.exec(p)) && m === 'GET') {
      const r = rooms.get(mm[1]);
      if (!r) return fail(res, 404, 'no_room');
      return json(res, 200, { code: r.code, phase: r.phase, type: r.type, solo: r.solo, teams: r.teams.length });
    }
    if ((mm = /^\/api\/rooms\/([A-Za-z0-9]{6})\/join$/.exec(p)) && m === 'POST') {
      if (!limits.join(ipOf(req))) return fail(res, 429, 'rate_limited');
      const r = rooms.get(mm[1]);
      if (!r) return fail(res, 404, 'no_room');
      const out = r.addTeam(body.name);
      if (out.error) return fail(res, 400, out.error);
      return json(res, 200, { code: r.code, teamId: out.team.id, token: out.team.token });
    }

    // Admin
    if (p === '/api/admin/users' && m === 'GET') {
      if (!owner()) return undefined;
      return json(res, 200, { users: store.listUsers() });
    }
    if ((mm = /^\/api\/admin\/users\/(\d+)$/.exec(p))) {
      if (!owner()) return undefined;
      const id = Number(mm[1]);
      const u = store.userById(id);
      if (!u || u.role === 'owner') return fail(res, 404, 'not_found');
      if (m === 'POST') { store.setStatus(id, body.status === 'pending' ? 'pending' : 'active'); store.audit(user, 'user.status', `#${u.id} -> ${body.status === 'pending' ? 'pending' : 'active'}`); return json(res, 200, { ok: true }); }
      if (m === 'DELETE') { store.deleteUser(id); store.audit(user, 'user.delete', `#${u.id}`); return json(res, 200, { ok: true }); }
    }
    if (p === '/api/admin/settings') {
      if (!owner()) return undefined;
      if (m === 'GET') return json(res, 200, { settings: settings(), builder: builder.ready, contact: c.contact, argon: auth.HAS_ARGON });
      if (m === 'POST') {
        if ('allowSeed' in body) store.setSetting('allowSeed', body.allowSeed ? '1' : '0');
        if ('allowExplicit' in body) store.setSetting('allowExplicit', body.allowExplicit ? '1' : '0');
        if ('registration' in body) store.setSetting('registration', body.registration ? '1' : '0');
        if ('defaultTurn' in body) store.setSetting('defaultTurn', Math.min(c.limits.maxTurn, Math.max(c.limits.minTurn, Number(body.defaultTurn) || c.limits.defaultTurn)));
        if ('feedbackKeepDays' in body) store.setSetting('feedbackKeepDays', Math.min(3650, Math.max(0, Math.floor(Number(body.feedbackKeepDays)) || 0)));
        if ('audioMaxMb' in body) store.setSetting('audioMaxMb', Math.min(100000, Math.max(50, Math.floor(Number(body.audioMaxMb)) || 2000)));
        store.audit(user, 'settings', Object.keys(body).join(','));
        return json(res, 200, { settings: settings() });
      }
    }
    if (p === '/api/stats' && m === 'GET') {
      if (!need()) return undefined;
      const all = user.role === 'owner' && url.searchParams.get('all') === '1';
      return json(res, 200, store.stats(all ? null : user.id));
    }
    if ((mm = /^\/api\/rules\/(da|en|sv|de)$/.exec(p)) && m === 'GET') {
      const f = path.join(c.docsDir, `rules.${mm[1]}.md`);
      if (!fs.existsSync(f)) return fail(res, 404, 'not_found');
      res.writeHead(200, sec({ 'Content-Type': MIME['.md'], 'Cache-Control': 'public, max-age=300' }));
      return res.end(fs.readFileSync(f));
    }
    if (await routes.handle(req, res, url, user, body)) return undefined;
    if (await security.handle(req, res, url, user, body)) return undefined;
    return fail(res, 404, 'not_found');
  }

  // ---------- statiske filer og spillerruter ----------
  function sendFile(req, res, file, headers = {}) {
    let st;
    try { st = fs.statSync(file); } catch { return false; }
    if (!st.isFile()) return false;
    const ext = path.extname(file);
    const isHtml = ext === '.html';
    res.writeHead(200, sec({
      'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size,
      'Cache-Control': isHtml || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=86400',
      ...(isHtml ? { 'Content-Security-Policy': CSP } : {}), ...headers,
    }));
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
    return true;
  }
  const page = (req, res) => sendFile(req, res, path.join(c.publicDir, 'index.html'));

  function route(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const handle = (fn) => fn().catch((e) => {
      if (e.status) return fail(res, e.status, e.message);
      console.error(e);
      return fail(res, 500, 'server_error');
    });
    if (p.startsWith('/api/')) return handle(() => api(req, res, url));
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method');
    let mm;
    if (p === '/healthz') return json(res, 200, { ok: true, version: c.version });
    if ((mm = /^\/p\/([\w-]{10,40})$/.exec(p))) {
      const r = rooms.byPairToken(mm[1]);
      if (!r || !limits.token(ipOf(req))) { res.writeHead(302, sec({ Location: '/player?e=pair' })); return res.end(); }
      const cookieVal = r.pairDevice();
      res.writeHead(302, sec({ Location: `/player?ok=1&c=${r.code}`, 'Set-Cookie': auth.cookie(DEVICE_COOKIE, cookieVal, { maxAge: 12 * 3600, sameSite: 'Lax', secure: c.secureCookies }), 'Cache-Control': 'no-store' }));
      return res.end();
    }
    if ((mm = /^\/t\/([\w-]{10,40})$/.exec(p))) {
      const dev = auth.parseCookies(req.headers.cookie)[DEVICE_COOKIE];
      const r = limits.token(ipOf(req)) ? rooms.useTrackToken(mm[1], dev) : { error: 'rate' };
      res.writeHead(302, sec({ Location: r.url || `/player?e=${r.error}`, 'Cache-Control': 'no-store' }));
      return res.end();
    }
    if ((mm = /^\/a\/([\w-]{10,40})$/.exec(p))) {
      if (!limits.audio(ipOf(req))) return fail(res, 429, 'rate_limited');
      const r = rooms.useAudioToken(mm[1], auth.parseCookies(req.headers.cookie)[DEVICE_COOKIE], userOf(req));
      const f = r.name && audio.pathOf(c.dataDir, r.name);
      if (!f) return fail(res, r.error === 'not_paired' ? 403 : 404, r.error || 'not_found');
      return audio.serve(req, res, f, sec());
    }
    if (/^\/j\/[A-Za-z0-9]{6}$/.test(p) || SPA.has(p)) return page(req, res) || fail(res, 404, 'not_found');
    // Statiske filer under public/ (kun indlæsning af filer, aldrig mapper uden for roden)
    const rel = decodeURIComponent(p).replace(/^\/+/, '');
    const file = path.resolve(c.publicDir, rel);
    if (!file.startsWith(c.publicDir + path.sep) || rel.includes('\0')) return fail(res, 404, 'not_found');
    return sendFile(req, res, file) || fail(res, 404, 'not_found');
  }

  const server = http.createServer(route);
  server.headersTimeout = 20000;
  server.requestTimeout = 30000;

  const wsCtl = wsm.attach(server, {
    verify: (req) => {
      const o = req.headers.origin;
      if (o) { try { if (new URL(o).host !== req.headers.host) return false; } catch { return false; } }
      return limits.join(ipOf(req));
    },
    onConnection: (sock, req) => {
      const user = userOf(req);
      const bye = setTimeout(() => sock.close(1008), 5000);
      sock.on('message', (raw) => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
        if (!sock.ctx.room) {
          if (msg.t !== 'hello') return;
          clearTimeout(bye);
          rooms.attach(sock, user, { code: String(msg.code || ''), role: msg.role === 'host' ? 'host' : msg.role === 'player' ? 'player' : 'team', token: String(msg.token || ''), device: auth.parseCookies(req.headers.cookie)[DEVICE_COOKIE] });
          return;
        }
        const room = rooms.get(sock.ctx.room);
        if (room) room.handle(sock, msg);
      });
      sock.on('close', () => clearTimeout(bye));
    },
  });

  return {
    server, store, rooms, builder, reloadPacks, scheduler, restart, setupToken: () => setupToken,
    listen: (port = c.port, host = '0.0.0.0') => new Promise((r) => server.listen(port, host, () => r(server.address().port))),
    close: () => new Promise((r) => { wsCtl.stop(); scheduler.stop(); clearInterval(retention); rooms.shutdown(); for (const s of wsCtl.sockets) s.finish(); server.closeAllConnections?.(); server.close(() => { db.close(); r(); }); }),
  };
}

if (require.main === module) {
  const app = createApp();
  app.listen().then((port) => console.log(`MusicQuiz ${cfg.version} lytter på port ${port}`));
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createApp };
