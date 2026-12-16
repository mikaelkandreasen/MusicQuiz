'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/index');
const backup = require('../server/backup');
const { openZip } = require('../server/zip');

const FIX = path.join(__dirname, 'fixtures');
const toneA = fs.readFileSync(path.join(FIX, 'tone-a.mp3'));
const toneB = fs.readFileSync(path.join(FIX, 'tone-b.mp3'));

let app, base, tmp, restarted = 0;
const jar = {};
async function call(method, url, body, { cookies = jar, headers = {}, raw = false } = {}) {
  const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const isBuf = Buffer.isBuffer(body);
  const r = await fetch(base + url, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': isBuf ? 'application/octet-stream' : 'application/json' } : {}), ...(ck ? { Cookie: ck } : {}), ...headers }, body: body ? (isBuf ? body : JSON.stringify(body)) : undefined });
  for (const sc of r.headers.getSetCookie?.() || []) { const [kv] = sc.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); }
  if (raw) return { status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}
function client(role, code, cookies = jar, token) {
  const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: ck ? { Cookie: ck } : {} });
  const c = { ws, last: null, msgs: [], errors: [], waiters: [] };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); c.msgs.push(m); if (m.t === 'state') c.last = m; if (m.t === 'error') c.errors.push(m); c.waiters = c.waiters.filter((w) => !w(m)); };
  c.open = new Promise((res) => { ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', code, role, token })); res(); }; });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.wait = (pred, ms = 3000) => new Promise((res, rej) => {
    const hit = c.msgs.find(pred); if (hit) return res(hit);
    const to = setTimeout(() => rej(new Error('timeout: ' + JSON.stringify(c.msgs.slice(-3)))), ms);
    c.waiters.push((m) => { if (pred(m)) { clearTimeout(to); res(m); return true; } return false; });
    return undefined;
  });
  return c;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mq2-'));
  const boot = async () => {
    app = createApp({ dataDir: tmp, demo: true, secureCookies: false, quiet: true, onRestart: () => { restarted++; }, backupTickMs: 3600000 });
    base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  };
  test.boot = boot;
  await boot();
  await call('POST', '/api/setup', { token: app.setupToken(), email: 'o@x.dk', password: 'longenoughpw' });
});
test.after(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('mp3 upload: validates type, reads ID3, dedupes by content, enforces login and ownership', async () => {
  await call('POST', '/api/packs', { id: 'lyd', name: 'Lyd' });
  const anon = await call('POST', '/api/packs/lyd/audio', toneA, { cookies: {} });
  assert.equal(anon.status, 401);
  assert.equal((await call('POST', '/api/packs/lyd/audio', Buffer.from('GIF89a'.repeat(400)))).data.error, 'not_mp3');
  assert.equal((await call('POST', '/api/packs/lyd/audio', Buffer.from('MZ'.repeat(10)))).data.error, 'not_mp3');
  const up = await call('POST', '/api/packs/lyd/audio', toneA, { headers: { 'X-Filename': encodeURIComponent('Min fil.mp3') } });
  assert.equal(up.status, 200);
  assert.match(up.data.audio, /^[a-f0-9]{24}\.mp3$/);
  assert.equal(up.data.tags.title, 'Testsang æøå');
  assert.equal(up.data.tags.artist, 'Testkunstner');
  assert.equal(up.data.tags.year, 1987);
  assert.equal(up.data.filename, 'Min fil');
  const again = await call('POST', '/api/packs/lyd/audio', toneA);
  assert.equal(again.data.audio, up.data.audio);
  assert.equal(fs.readdirSync(path.join(tmp, 'audio')).filter((f) => f.endsWith('.mp3')).length, 1);
  // en anden vært må ikke uploade til min pakke
  const guest = {};
  await call('POST', '/api/register', { email: 'g@x.dk', password: 'friendpassword1' }, { cookies: guest });
  const gid = (await call('GET', '/api/admin/users')).data.users.find((u) => u.email === 'g@x.dk').id;
  await call('POST', `/api/admin/users/${gid}`, { status: 'active' });
  await call('POST', '/api/login', { email: 'g@x.dk', password: 'friendpassword1' }, { cookies: guest });
  assert.equal((await call('POST', '/api/packs/lyd/audio', toneA, { cookies: guest })).status, 403);
  test.audioName = up.data.audio;
});

test('audio-only pack becomes playable and can be previewed with Range', async () => {
  const mk = (i, name) => ({ artist: `A${i}`, title: `T${i}`, year: 1950 + i, audio: name, clip_start: 0 });
  const tracks = [];
  // 40 forskellige filer (samme tone + en ekstra byte, så indholdet og dermed navnet er unikt)
  for (let i = 0; i < 40; i++) {
    const buf = i === 0 ? toneA : Buffer.concat([i % 2 ? toneB : toneA, Buffer.from([i, i + 1, i + 2])]);
    const up = await call('POST', '/api/packs/lyd/audio', buf);
    assert.equal(up.status, 200);
    tracks.push(mk(i, up.data.audio));
  }
  const put = await call('PUT', '/api/packs/lyd', { name: { da: 'Lyd' }, shared: false, tracks });
  assert.equal(put.status, 200);
  const info = (await call('GET', '/api/packs')).data.packs.find((p) => p.id === 'lyd');
  assert.equal(info.playable, 40);
  const full = await call('GET', `/api/audio/${test.audioName}`, null, { raw: true });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'audio/mpeg');
  assert.ok(full.buf.equals(toneA));
  const part = await call('GET', `/api/audio/${test.audioName}`, null, { raw: true, headers: { Range: 'bytes=10-99' } });
  assert.equal(part.status, 206);
  assert.equal(part.buf.length, 90);
  assert.equal(part.headers.get('content-range'), `bytes 10-99/${toneA.length}`);
  assert.equal((await call('GET', `/api/audio/${test.audioName}`, null, { raw: true, headers: { Range: 'bytes=999999-' } })).status, 416);
  assert.equal((await call('GET', `/api/audio/${test.audioName}`, null, { cookies: {} })).status, 401);
});

test('local mp3 game: player phone pairs by cookie, receives play/stop, audio URL is gated', async () => {
  const created = await call('POST', '/api/rooms', { type: 'timeline', packs: ['lyd'], solo: true, mode: 'scan', turnSeconds: 30 });
  assert.equal(created.status, 200);
  const code = created.data.code;
  const room = app.rooms.get(code);
  const player = {};
  assert.equal((await call('GET', `/p/${room.pairToken}`, null, { cookies: player })).status, 302);
  const pl = client('player', code, player);
  await pl.open;
  await pl.wait((m) => m.t === 'paired');
  const stopFirst = await pl.wait((m) => m.t === 'audio');
  assert.equal(stopFirst.op, 'stop');
  const host = client('host', code);
  await host.open;
  const lobbyState = await host.wait((m) => m.t === 'state');
  assert.equal(lobbyState.host.hasAudio, true, 'lobbyen ved, at pakken har lydfiler');
  assert.equal(lobbyState.host.players, 1, 'afspillertelefonen er forbundet');
  host.send({ t: 'start' });
  const play = await pl.wait((m) => m.t === 'audio' && m.op === 'play');
  assert.match(play.url, /^\/a\/[\w-]+$/);
  const hs = await host.wait((m) => m.t === 'state' && m.host?.audio === true);
  assert.ok(!hs.host.trackQr, 'ingen QR til lokale numre');
  // gating
  assert.equal((await call('GET', play.url, null, { cookies: {}, raw: true })).status, 403);
  const ok = await call('GET', play.url, null, { cookies: player, raw: true, headers: { Range: 'bytes=0-9' } });
  assert.equal(ok.status, 206);
  assert.equal((await call('GET', play.url, null, { cookies: jar, raw: true })).status, 200, 'værten må også høre den');
  // afspil igen giver ny nøgle
  host.send({ t: 'qr' });
  const again = await pl.wait((m) => m.t === 'audio' && m.op === 'play' && m.key !== play.key);
  assert.ok(again);
  // en uparret enhed kan ikke blive afspiller
  const stranger = client('player', code, {});
  await stranger.open;
  assert.equal((await stranger.wait((m) => m.t === 'error')).code, 'not_paired');
  // slut: stop
  host.send({ t: 'end' });
  assert.equal((await pl.wait((m) => m.t === 'audio' && m.op === 'stop' && m.seen !== 1 && pl.msgs.indexOf(m) > pl.msgs.indexOf(again))).op, 'stop');
  [pl, host, stranger].forEach((c) => c.ws.close());
  assert.equal((await call('DELETE', `/api/rooms/${code}`)).status, 200);
});

test('pack zip: export includes audio, import restores it under a new id', async () => {
  const z = await call('GET', '/api/packs/lyd/zip', null, { raw: true });
  assert.equal(z.status, 200);
  const f = path.join(tmp, 'exp.zip');
  fs.writeFileSync(f, z.buf);
  const zz = openZip(f);
  const names = zz.entries.map((e) => e.name).sort();
  zz.close();
  assert.deepEqual(names.filter((n) => !n.startsWith('audio/')), ['pack.yaml', 'tracks.csv']);
  assert.equal(names.filter((n) => n.startsWith('audio/')).length, 40);
  assert.equal((await call('POST', '/api/packs/import-zip', z.buf)).data.error, 'pack_exists');
  const imp = await call('POST', '/api/packs/import-zip?id=lyd-kopi', z.buf);
  assert.equal(imp.status, 200);
  assert.equal(imp.data.playable, 40);
  assert.equal((await call('POST', '/api/packs/import-zip?id=x', Buffer.from('not a zip at all'.repeat(10)))).status, 400);
  const lst = (await call('GET', '/api/packs')).data.packs.find((p) => p.id === 'lyd-kopi');
  assert.equal(lst.shared, false);
});

test('init tells the client how many tracks each game type needs', async () => {
  const init = (await call('GET', '/api/init')).data;
  assert.ok(init.need.timeline[0] <= init.need.timeline[1]);
  assert.ok(init.need.bingo.every((n) => n > 0));
});

test('feedback: public submit, validation, honeypot, admin list/update/csv', async () => {
  const none = {};
  assert.equal((await call('POST', '/api/feedback', {}, { cookies: none })).data.error, 'feedback_empty');
  const ok = await call('POST', '/api/feedback', { kind: 'bug', rating: 4, liked: 'Hurtigt <b>spil</b>', improve: 'Mere musik', contact: 'a@b.dk', ctx: { page: 'host', lang: 'da', game: 'timeline' } }, { cookies: none });
  assert.equal(ok.status, 200);
  await call('POST', '/api/feedback', { kind: 'idea', liked: 'robot', website: 'http://spam' }, { cookies: none });
  assert.equal((await call('GET', '/api/admin/feedback', null, { cookies: none })).status, 401);
  const list = (await call('GET', '/api/admin/feedback')).data;
  assert.equal(list.items.length, 1, 'honningkrukken blev ikke gemt');
  assert.ok(!list.items[0].liked.includes('<'));
  assert.equal(list.items[0].ctx.game, 'timeline');
  assert.equal((await call('POST', `/api/admin/feedback/${list.items[0].id}`, { status: 'done', note: 'rettet' })).status, 200);
  assert.equal((await call('GET', '/api/admin/feedback?status=new')).data.items.length, 0);
  const csv = await call('GET', '/api/admin/feedback.csv', null, { raw: true });
  assert.match(csv.buf.toString(), /^id,date,type,rating/);
  assert.equal((await call('GET', '/api/feedback-template/da', null, { cookies: {}, raw: true })).status, 200);
});

test('backup: manual backup contains db, packs and audio; prune keeps newest autos; scheduler respects frequency', async () => {
  const r = await call('POST', '/api/admin/backups', {});
  assert.equal(r.status, 200);
  const file = path.join(tmp, 'backups', r.data.name);
  const z = openZip(file);
  const names = z.entries.map((e) => e.name);
  z.close();
  assert.ok(names.includes('manifest.json') && names.includes('musicquiz.db'));
  assert.ok(names.some((n) => n === 'packs/lyd/pack.yaml'));
  assert.ok(names.some((n) => /^audio\/.+\.mp3$/.test(n)));
  const dl = await call('GET', `/api/admin/backups/${r.data.name}`, null, { raw: true });
  assert.equal(dl.status, 200);
  assert.equal(dl.buf.length, fs.statSync(file).size);
  assert.equal((await call('GET', '/api/admin/backups/..%2f..%2fetc%2fpasswd', null, { raw: true })).status, 404);

  // tidsplan
  assert.equal((await call('POST', '/api/admin/backups/config', { hours: 24, keep: 2, audio: false })).status, 200);
  const sch = app.scheduler;
  assert.equal(await sch.tick(), null, 'første tick starter kun uret');
  const t0 = Date.now();
  assert.equal(await sch.tick(t0 + 23 * 3600e3), null, 'for tidligt');
  fs.mkdirSync(path.join(tmp, 'backups'), { recursive: true });
  // lav tre gamle automatiske backups
  const mk = (n, ageH) => { const f = path.join(tmp, 'backups', `musicquiz-auto-2020010${n}-000000.zip`); fs.writeFileSync(f, 'x'); const t = new Date(Date.now() - ageH * 3600e3); fs.utimesSync(f, t, t); };
  mk(1, 90); mk(2, 70); mk(3, 50);
  const ran = await sch.tick();
  assert.ok(ran && ran.name.startsWith('musicquiz-auto-'), 'forfalden backup kørte');
  const autos = backup.list(tmp).filter((b) => b.kind === 'auto');
  assert.equal(autos.length, 2, 'kun de to nyeste automatiske beholdes');
  assert.equal(backup.list(tmp).filter((b) => b.kind === 'manual').length >= 1, true, 'manuelle røres ikke');
  const z2 = openZip(path.join(tmp, 'backups', ran.name));
  assert.ok(!z2.entries.some((e) => e.name.startsWith('audio/')), 'lyd udeladt efter indstilling');
  z2.close();
  assert.equal((await call('POST', '/api/admin/backups/config', { hours: 0, keep: 7, audio: true })).data.next, null);
  assert.equal(await sch.tick(Date.now() + 1e9), null, 'slået fra');
});

test('restore: stages a verified backup, swaps it in on next start, keeps a pre-restore copy, rejects bad zips', async () => {
  // gem noget, der skal forsvinde ved gendannelse
  const snapName = (await call('POST', '/api/admin/backups', {})).data.name;
  await call('POST', '/api/feedback', { kind: 'other', liked: 'efter backup' }, { cookies: {} });
  assert.equal((await call('GET', '/api/admin/feedback')).data.items.length, 2);
  assert.equal((await call('POST', `/api/admin/backups/${snapName}/restore`, {})).data.error, 'confirm_required');
  const rs = await call('POST', `/api/admin/backups/${snapName}/restore`, { confirm: 'GENDAN' });
  assert.equal(rs.status, 200);
  await sleep(900);
  assert.equal(restarted, 1);
  assert.ok(fs.existsSync(path.join(tmp, 'restore-pending', 'READY')));
  await app.close();
  await test.boot(); // "genstart"
  assert.ok(!fs.existsSync(path.join(tmp, 'restore-pending')));
  assert.ok(fs.readdirSync(tmp).some((n) => n.startsWith('pre-restore-')));
  for (const k of Object.keys(jar)) delete jar[k];
  assert.equal((await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' })).status, 200);
  assert.equal((await call('GET', '/api/admin/feedback')).data.items.length, 1, 'feedback efter backup er væk');
  assert.ok((await call('GET', '/api/packs')).data.packs.find((p) => p.id === 'lyd'));
  // ugyldige backups afvises, og intet bliver liggende
  const bogus = path.join(tmp, 'backups', 'musicquiz-manual-20200101-000000.zip');
  fs.writeFileSync(bogus, Buffer.from('PK\u0005\u0006' + '\u0000'.repeat(18)));
  const bad = await call('POST', '/api/admin/backups/musicquiz-manual-20200101-000000.zip/restore', { confirm: 'GENDAN' });
  assert.equal(bad.status, 400);
  assert.ok(!fs.existsSync(path.join(tmp, 'restore-pending')));
  assert.equal((await call('POST', '/api/admin/backups/upload', Buffer.from('nope'.repeat(50)))).status, 400);
});

test('games survive a restart, including the player pairing and the running clock', async () => {
  const code = (await call('POST', '/api/rooms', { type: 'timeline', packs: ['demo'], solo: false, mode: 'scan', turnSeconds: 60 })).data.code;
  const room = app.rooms.get(code);
  const j = (await call('POST', `/api/rooms/${code}/join`, { name: 'Rød' }, { cookies: {} })).data;
  const pairTok = room.pairToken;
  const dev = {};
  await call('GET', `/p/${pairTok}`, null, { cookies: dev });
  const host = client('host', code);
  await host.open;
  await host.wait((m) => m.t === 'state');
  host.send({ t: 'start' });
  await host.wait((m) => m.t === 'state' && m.game?.turn);
  host.send({ t: 'begin' });
  await host.wait((m) => m.t === 'state' && m.game?.turn?.phase === 'placing');
  host.ws.close();
  const before = JSON.parse(JSON.stringify(room.g.turn));
  await app.close();
  await test.boot();
  const r2 = app.rooms.get(code);
  assert.ok(r2, 'spillet blev genoptaget');
  assert.equal(r2.phase, 'playing');
  assert.equal(r2.g.turn.trackId, before.trackId);
  assert.equal(r2.g.turn.deadline, before.deadline);
  assert.equal(r2.teams[0].token, j.token);
  assert.ok(r2.hasDevice(dev.mq_dev), 'afspillertelefonen er stadig parret');
  for (const k of Object.keys(jar)) delete jar[k];
  await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' });
  const h2 = client('host', code);
  await h2.open;
  const st = await h2.wait((m) => m.t === 'state' && m.game?.turn);
  assert.equal(st.game.turn.phase, 'placing');
  // holdet kan genforbinde med sit gamle token
  const team = client('team', code, {}, j.token);
  await team.open;
  assert.equal((await team.wait((m) => m.t === 'state')).you.teamId, j.teamId);
  // udløbet tid under nedetid afgøres ved genstart
  r2.g.turn.deadline = Date.now() - 1000;
  app.rooms.store.saveRoom(code, r2.serialize());
  [h2, team].forEach((c) => c.ws.close());
  await app.close();
  await test.boot();
  assert.equal(app.rooms.get(code).g.turn.phase, 'reveal');
  assert.equal(app.rooms.get(code).g.turn.result.reason, 'timeout');
});

test('mine rooms, closing, password reset, audit log, changelog and about', async () => {
  for (const k of Object.keys(jar)) delete jar[k];
  await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' });
  const mine = (await call('GET', '/api/rooms/mine')).data.rooms;
  assert.ok(mine.length >= 1);
  assert.equal((await call('DELETE', `/api/rooms/${mine[0].code}`)).status, 200);
  assert.ok(!app.rooms.get(mine[0].code));
  const gid = (await call('GET', '/api/admin/users')).data.users.find((u) => u.email === 'g@x.dk')?.id;
  if (gid) {
    const rs = await call('POST', `/api/admin/users/${gid}/reset`, {});
    assert.ok(rs.data.password.length >= 10);
    const g = {};
    assert.equal((await call('POST', '/api/login', { email: 'g@x.dk', password: rs.data.password }, { cookies: g })).status, 200);
    assert.equal((await call('POST', '/api/logout-all', {}, { cookies: g })).status, 200);
    assert.equal((await call('GET', '/api/me', null, { cookies: g })).status, 401);
  }
  const audit = (await call('GET', '/api/admin/audit')).data.items.map((a) => a.action);
  for (const a of ['login', 'audio.upload', 'pack.save', 'backup.create', 'backup.restored']) assert.ok(audit.includes(a), a);
  assert.match((await call('GET', '/api/changelog', null, { cookies: {} })).data, /^# /m);
  const about = (await call('GET', '/api/admin/about')).data;
  assert.equal(about.schema, require('../server/db').SCHEMA_VERSION);
  assert.ok(about.audioFiles >= 1);
  const pr = (await call('POST', '/api/admin/audio/prune', {})).data;
  assert.equal(pr.removed, 0, 'brugte filer ryddes ikke');
});
