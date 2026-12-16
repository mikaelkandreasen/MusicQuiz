'use strict';
// Udvidede API-ruter: lyd, zip, backup, feedback, log, konto og rum. Monteres fra index.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const audio = require('./audio');
const backup = require('./backup');
const packsm = require('./packs');
const authm = require('./auth');
const { ZipWriter, openZip } = require('./zip');
const dbm = require('./db');

const KINDS = ['bug', 'idea', 'praise', 'pack', 'other'];
const STATUSES = ['new', 'seen', 'done'];
const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

module.exports = function makeRoutes(ctx) {
  const { c, store, rooms, json, fail, sec, limits, ipOf, readBody } = ctx;
  const tmpDir = () => { const d = path.join(c.dataDir, 'tmp'); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; };

  // Gem en rå upload på disk med størrelsesloft
  async function receive(req, max) {
    const len = Number(req.headers['content-length'] || 0);
    if (len > max) throw Object.assign(new Error('too_large'), { status: 413 });
    const file = path.join(tmpDir(), `up-${crypto.randomBytes(6).toString('hex')}.tmp`);
    let n = 0;
    const meter = new Transform({ transform(ch, _e, cb) { n += ch.length; return n > max ? cb(Object.assign(new Error('too_large'), { status: 413 })) : cb(null, ch); } });
    try { await pipeline(req, meter, fs.createWriteStream(file, { mode: 0o600 })); } catch (e) { fs.rmSync(file, { force: true }); throw e; }
    return file;
  }

  const sendFile = (res, file, name, type = 'application/zip') => {
    const st = fs.statSync(file);
    res.writeHead(200, sec({ 'Content-Type': type, 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }));
    return new Promise((resolve) => { const s = fs.createReadStream(file); s.pipe(res); res.on('close', resolve); });
  };

  const usedAudio = () => {
    const names = new Set();
    for (const p of ctx.packs().values()) for (const t of p.tracks) if (t.audio) names.add(t.audio);
    return names;
  };

  // ---------- Rå uploads (ingen JSON-krop) ----------
  async function raw(req, res, url, user) {
    const p = url.pathname;
    if (req.method !== 'POST') return false;
    let mm;
    if ((mm = /^\/api\/packs\/([a-z0-9-]+)\/audio$/.exec(p))) {
      if (!user) return fail(res, 401, 'login_required') || true;
      const pk = ctx.packs().get(mm[1]);
      if (!pk || !ctx.editable(pk, user)) return fail(res, 403, 'forbidden') || true;
      if (!limits.upload(`${user.id}`)) return fail(res, 429, 'rate_limited') || true;
      if (!String(req.headers['content-type'] || '').startsWith('application/octet-stream')) return fail(res, 415, 'octet_only') || true;
      try {
        const r = await audio.saveUpload(c.dataDir, req, { maxTotal: ctx.audioMax() });
        const fname = decodeURIComponent(String(req.headers['x-filename'] || '')).replace(/\.mp3$/i, '').slice(0, 120);
        store.audit(user, 'audio.upload', `${mm[1]} ${r.name} ${r.size}`);
        json(res, 200, { audio: r.name, size: r.size, tags: r.tags, filename: fname });
      } catch (e) { fail(res, e.status || 500, e.message === 'not_mp3' || e.message === 'too_large' || e.message === 'storage_full' ? e.message : 'server_error'); }
      return true;
    }
    if (p === '/api/packs/import-zip') {
      if (!user) return fail(res, 401, 'login_required') || true;
      if (!String(req.headers['content-type'] || '').startsWith('application/octet-stream')) return fail(res, 415, 'octet_only') || true;
      let file;
      try {
        file = await receive(req, 400 * 1024 * 1024);
        const r = await importPackZip(file, user, url.searchParams.get('id'));
        store.audit(user, 'pack.import', r.id);
        json(res, 200, r);
      } catch (e) { fail(res, e.status || 400, e.code || 'bad_zip', { detail: e.message }); } finally { if (file) fs.rmSync(file, { force: true }); }
      return true;
    }
    if (p === '/api/admin/backups/upload') {
      if (!user || user.role !== 'owner') return fail(res, user ? 403 : 401, user ? 'owner_only' : 'login_required') || true;
      if (!String(req.headers['content-type'] || '').startsWith('application/octet-stream')) return fail(res, 415, 'octet_only') || true;
      let file;
      try {
        file = await receive(req, 4 * 1024 ** 3);
        await backup.inspect(file, { knownSchema: dbm.SCHEMA_VERSION });
        const dir = backup.dirOf(c.dataDir);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const name = `musicquiz-upload-${new Date().toISOString().replace(/\D/g, '').slice(0, 8)}-${new Date().toISOString().replace(/\D/g, '').slice(8, 14)}.zip`;
        fs.renameSync(file, path.join(dir, name));
        file = null;
        store.audit(user, 'backup.upload', name);
        json(res, 200, { name });
      } catch (e) { fail(res, e.status || 400, 'bad_backup', { detail: e.message }); } finally { if (file) fs.rmSync(file, { force: true }); }
      return true;
    }
    return false;
  }

  async function importPackZip(file, user, forceId) {
    const z = openZip(file);
    const stagedAudio = [];
    try {
      const yE = z.entries.find((e) => e.name === 'pack.yaml');
      const cE = z.entries.find((e) => e.name === 'tracks.csv');
      if (!yE || !cE) throw Object.assign(new Error('pack.yaml eller tracks.csv mangler'), { code: 'bad_zip' });
      const meta = packsm.parseYaml((await z.readBuf(yE, 256 * 1024)).toString('utf8'));
      let tracks = packsm.parseTracks((await z.readBuf(cE)).toString('utf8'));
      const id = String(forceId || meta.id || '').toLowerCase();
      if (!packsm.ID_RE.test(id)) throw Object.assign(new Error('Ugyldigt pakke-id'), { code: 'bad_pack_id' });
      if (ctx.packs().has(id)) throw Object.assign(new Error('Der findes allerede en pakke med det id'), { code: 'pack_exists', status: 409 });
      meta.id = id;
      meta.owner = user.id;
      meta.shared = false;
      delete meta.override;
      const dir = audio.dirOf(c.dataDir);
      fs.mkdirSync(dir, { recursive: true });
      for (const t of tracks) {
        if (!t.audio) continue;
        const e = z.entries.find((x) => x.name === `audio/${t.audio}`);
        if (audio.exists(c.dataDir, t.audio)) continue;
        if (!e || !audio.NAME_RE.test(t.audio) || e.size > audio.MAX_FILE) { t.audio = ''; continue; }
        const tmp = path.join(dir, `.up-${crypto.randomBytes(6).toString('hex')}.tmp`);
        await z.extract(e, tmp);
        stagedAudio.push(tmp);
        const buf = fs.readFileSync(tmp);
        const ok = audio.looksLikeMp3(buf.subarray(0, 4)) && crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24) === t.audio.slice(0, 24);
        if (!ok) { fs.rmSync(tmp, { force: true }); stagedAudio.pop(); t.audio = ''; continue; }
        fs.renameSync(tmp, path.join(dir, t.audio));
        stagedAudio.pop();
      }
      const v = packsm.validate(meta, tracks);
      if (v.errors.length) throw Object.assign(new Error(v.errors.slice(0, 3).join('; ')), { code: 'invalid_pack' });
      packsm.writePack(path.join(ctx.customDir, id), meta, tracks);
      ctx.reloadPacks();
      return { id, tracks: tracks.length, playable: v.playable };
    } finally {
      for (const f of stagedAudio) fs.rmSync(f, { force: true });
      z.close();
    }
  }

  async function exportPackZip(pk) {
    const out = path.join(tmpDir(), `exp-${crypto.randomBytes(6).toString('hex')}.zip`);
    const zw = new ZipWriter(out);
    const meta = { ...pk.meta };
    delete meta.owner;
    await zw.add('pack.yaml', Buffer.from(packsm.dumpYaml(meta)));
    await zw.add('tracks.csv', Buffer.from(packsm.tracksToCsv(pk.tracks)));
    for (const name of new Set(pk.tracks.map((t) => t.audio).filter(Boolean))) {
      const f = audio.pathOf(c.dataDir, name);
      if (f && fs.existsSync(f)) await zw.add(`audio/${name}`, { file: f }, { deflate: false });
    }
    await zw.finish();
    return out;
  }

  // ---------- JSON-ruter ----------
  async function handle(req, res, url, user, body) {
    const m = req.method;
    const p = url.pathname;
    const need = () => { if (!user) { fail(res, 401, 'login_required'); return false; } return true; };
    const owner = () => { if (!need()) return false; if (user.role !== 'owner') { fail(res, 403, 'owner_only'); return false; } return true; };
    let mm;

    if (p === '/api/me' && m === 'GET') {
      if (!need()) return true;
      return json(res, 200, { id: user.id, email: user.email, role: user.role, created: user.created_at, totp: Boolean(user.totp_on) }) || true;
    }
    if (p === '/api/logout-all' && m === 'POST') {
      if (!need()) return true;
      store.dropUserSessions(user.id);
      store.audit(user, 'logout.all');
      return json(res, 200, { ok: true }, { 'Set-Cookie': authm.cookie('mq_s', '', { maxAge: 0, secure: c.secureCookies }) }) || true;
    }
    if (p === '/api/changelog' && m === 'GET') {
      const f = path.join(c.root, 'CHANGELOG.md');
      if (!fs.existsSync(f)) return fail(res, 404, 'not_found') || true;
      res.writeHead(200, sec({ 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-cache' }));
      return res.end(fs.readFileSync(f)) || true;
    }
    if ((mm = /^\/api\/feedback-template\/(da|en)$/.exec(p)) && m === 'GET') {
      const f = path.join(c.docsDir, `feedback-template.${mm[1]}.md`);
      res.writeHead(200, sec({ 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="musicquiz-feedback-${mm[1]}.md"` }));
      return res.end(fs.readFileSync(f)) || true;
    }

    // Feedback (åben for alle, med hastighedsgrænse og honningkrukke)
    if (p === '/api/feedback' && m === 'POST') {
      if (!limits.feedback(ipOf(req))) return fail(res, 429, 'rate_limited') || true;
      if (body.website) return json(res, 200, { ok: true }) || true; // robot udfyldte skjult felt
      const kind = KINDS.includes(body.kind) ? body.kind : 'other';
      const rating = Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5 ? body.rating : null;
      const clip = (s, n) => packsm.cleanText(s, n);
      const liked = clip(body.liked, 1000);
      const improve = clip(body.improve, 1000);
      if (!liked && !improve && rating === null) return fail(res, 400, 'feedback_empty') || true;
      const x = body.ctx && typeof body.ctx === 'object' ? body.ctx : {};
      const ctxOut = { version: c.version, page: clip(x.page, 60), lang: clip(x.lang, 5), role: clip(x.role, 10), game: clip(x.game, 20), pack: clip(x.pack, 60), ua: clip(req.headers['user-agent'], 120) };
      const id = store.addFeedback({ kind, rating, liked, improve, contact: clip(body.contact, 120), ctx: ctxOut });
      return json(res, 200, { ok: true, id }) || true;
    }
    if (p === '/api/admin/feedback' && m === 'GET') {
      if (!owner()) return true;
      const st = STATUSES.includes(url.searchParams.get('status')) ? url.searchParams.get('status') : null;
      return json(res, 200, { items: store.listFeedback(st).map((f) => ({ ...f, ctx: JSON.parse(f.ctx || '{}') })), counts: store.feedbackCounts() }) || true;
    }
    if (p === '/api/admin/feedback.csv' && m === 'GET') {
      if (!owner()) return true;
      const rows = store.listFeedback(null);
      const head = 'id,date,type,rating,liked,improve,contact,status,note,version,page,lang,game,ua';
      const lines = rows.map((f) => { const x = JSON.parse(f.ctx || '{}'); return [f.id, new Date(f.created_at).toISOString(), f.kind, f.rating ?? '', f.liked, f.improve, f.contact, f.status, f.note, x.version, x.page, x.lang, x.game, x.ua].map(csvCell).join(','); });
      res.writeHead(200, sec({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="musicquiz-feedback.csv"' }));
      return res.end(`${head}\n${lines.join('\n')}\n`) || true;
    }
    if ((mm = /^\/api\/admin\/feedback\/(\d+)$/.exec(p))) {
      if (!owner()) return true;
      if (m === 'POST') {
        if (!STATUSES.includes(body.status)) return fail(res, 400, 'bad_status') || true;
        store.updateFeedback(Number(mm[1]), body.status, packsm.cleanText(body.note, 500));
        return json(res, 200, { ok: true }) || true;
      }
      if (m === 'DELETE') { store.deleteFeedback(Number(mm[1])); store.audit(user, 'feedback.delete', mm[1]); return json(res, 200, { ok: true }) || true; }
    }

    // Log, om og lager
    if (p === '/api/admin/audit' && m === 'GET') {
      if (!owner()) return true;
      return json(res, 200, { items: store.listAudit(300) }) || true;
    }
    if (p === '/api/admin/about' && m === 'GET') {
      if (!owner()) return true;
      const dirSize = (d) => { let n = 0; try { for (const f of fs.readdirSync(d)) { const s = fs.statSync(path.join(d, f)); n += s.isFile() ? s.size : 0; } } catch { /* ingen mappe */ } return n; };
      let dbBytes = 0;
      try { dbBytes = fs.statSync(path.join(c.dataDir, 'musicquiz.db')).size; } catch { /* ok */ }
      return json(res, 200, {
        version: c.version, node: process.version, schema: store.schemaVersion(), uptime: Math.round(process.uptime()), argon: authm.HAS_ARGON,
        audioBytes: audio.totalBytes(c.dataDir), audioFiles: (() => { try { return fs.readdirSync(audio.dirOf(c.dataDir)).filter((f) => audio.NAME_RE.test(f)).length; } catch { return 0; } })(),
        audioMax: ctx.audioMax(), backupBytes: dirSize(backup.dirOf(c.dataDir)), dbBytes, rooms: rooms.rooms.size, packs: ctx.packs().size,
      }) || true;
    }
    if (p === '/api/admin/audio/prune' && m === 'POST') {
      if (!owner()) return true;
      const r = audio.prune(c.dataDir, usedAudio());
      store.audit(user, 'audio.prune', `${r.removed} filer`);
      return json(res, 200, r) || true;
    }

    // Lydfiler til forhåndslytning i pakkeeditoren
    if ((mm = /^\/api\/audio\/([a-f0-9]{24}\.mp3)$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
      if (!need()) return true;
      // Navnet er et 96-bit indholdshash, så kun den, der har uploadet filen (eller ser pakken), kender det.
      // Forhåndslytning skal virke, før pakken er gemt, derfor kræves kun login og at filen findes.
      if (!audio.exists(c.dataDir, mm[1])) return fail(res, 404, 'not_found') || true;
      audio.serve(req, res, audio.pathOf(c.dataDir, mm[1]), sec({ 'Cache-Control': 'private, max-age=300' }));
      return true;
    }

    // Pakke som zip
    if ((mm = /^\/api\/packs\/([a-z0-9-]+)\/zip$/.exec(p)) && m === 'GET') {
      if (!need()) return true;
      const pk = ctx.packs().get(mm[1]);
      if (!pk || !ctx.visible(pk, user)) return fail(res, 404, 'not_found') || true;
      const f = await exportPackZip(pk);
      try { await sendFile(res, f, `${pk.meta.id}.zip`); } finally { fs.rmSync(f, { force: true }); }
      return true;
    }

    // Brugere: nulstil kodeord
    if ((mm = /^\/api\/admin\/users\/(\d+)\/reset$/.exec(p)) && m === 'POST') {
      if (!owner()) return true;
      const u = store.userById(Number(mm[1]));
      if (!u || u.role === 'owner') return fail(res, 404, 'not_found') || true;
      const temp = crypto.randomBytes(9).toString('base64url');
      store.setHash(u.id, authm.hashPassword(temp));
      store.dropUserSessions(u.id);
      store.audit(user, 'user.reset', `#${u.id}`);
      return json(res, 200, { password: temp }) || true;
    }

    // Mine spil
    if (p === '/api/rooms/mine' && m === 'GET') {
      if (!need()) return true;
      const list = [...rooms.rooms.values()].filter((r) => r.hostId === user.id || user.role === 'owner').map((r) => ({
        code: r.code, phase: r.phase, type: r.type, solo: r.solo, teams: r.teams.length, mine: r.hostId === user.id, lastActive: r.lastActive,
      }));
      return json(res, 200, { rooms: list }) || true;
    }
    if ((mm = /^\/api\/rooms\/([A-Za-z0-9]{6})$/.exec(p)) && m === 'DELETE') {
      if (!need()) return true;
      const r = rooms.get(mm[1]);
      if (!r) return fail(res, 404, 'no_room') || true;
      if (r.hostId !== user.id && user.role !== 'owner') return fail(res, 403, 'forbidden') || true;
      rooms.closeRoom(r.code);
      return json(res, 200, { ok: true }) || true;
    }

    // Backup
    if (p === '/api/admin/backups' && m === 'GET') {
      if (!owner()) return true;
      const s = ctx.scheduler();
      return json(res, 200, { list: backup.list(c.dataDir), config: s.config(), next: s.nextRun(), running: s.running, lastError: s.lastError, pending: fs.existsSync(path.join(c.dataDir, 'restore-pending', 'READY')) }) || true;
    }
    if (p === '/api/admin/backups' && m === 'POST') {
      if (!owner()) return true;
      try { const r = await ctx.scheduler().runNow('manual'); store.audit(user, 'backup.create', r.name); return json(res, 200, r) || true; } catch (e) { return fail(res, e.message === 'backup_running' ? 409 : 500, e.message === 'backup_running' ? 'backup_running' : 'backup_failed', { detail: e.message }) || true; }
    }
    if (p === '/api/admin/backups/config' && m === 'POST') {
      if (!owner()) return true;
      const hours = Math.max(0, Math.min(720, Math.floor(Number(body.hours) || 0)));
      const keep = Math.max(1, Math.min(60, Math.floor(Number(body.keep) || 7)));
      store.setSetting('backupHours', hours);
      store.setSetting('backupKeep', keep);
      store.setSetting('backupAudio', body.audio === false ? '0' : '1');
      store.audit(user, 'backup.config', `hver ${hours}. time, behold ${keep}`);
      return json(res, 200, { config: ctx.scheduler().config(), next: ctx.scheduler().nextRun() }) || true;
    }
    if ((mm = /^\/api\/admin\/backups\/([\w.-]+)$/.exec(p)) && (m === 'GET' || m === 'DELETE')) {
      if (!owner()) return true;
      const f = backup.resolve(c.dataDir, mm[1]);
      if (!f) return fail(res, 404, 'not_found') || true;
      if (m === 'DELETE') { fs.rmSync(f); store.audit(user, 'backup.delete', mm[1]); return json(res, 200, { ok: true }) || true; }
      store.audit(user, 'backup.download', mm[1]);
      await sendFile(res, f, mm[1]);
      return true;
    }
    if ((mm = /^\/api\/admin\/backups\/([\w.-]+)\/restore$/.exec(p)) && m === 'POST') {
      if (!owner()) return true;
      if (body.confirm !== 'GENDAN') return fail(res, 400, 'confirm_required') || true;
      const f = backup.resolve(c.dataDir, mm[1]);
      if (!f) return fail(res, 404, 'not_found') || true;
      try {
        // Sikkerhedskopi af nuværende tilstand, før noget udskiftes
        await ctx.scheduler().runNow('manual').catch(() => {});
        const man = await backup.stage(c.dataDir, f, { knownSchema: dbm.SCHEMA_VERSION });
        store.audit(user, 'backup.restore', mm[1]);
        json(res, 200, { ok: true, restarting: true, manifest: man });
        setTimeout(() => ctx.restart(), 600);
      } catch (e) { fail(res, 400, 'bad_backup', { detail: e.message }); }
      return true;
    }
    return false;
  }

  return { raw, handle };
};
