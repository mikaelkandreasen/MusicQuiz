'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/index');

let app;
let base;
let tmp;
const jar = {};
async function call(method, url, body, { cookies = jar, headers = {} } = {}) {
  const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(ck ? { Cookie: ck } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  for (const sc of r.headers.getSetCookie?.() || []) {
    const [kv] = sc.split(';');
    const i = kv.indexOf('=');
    cookies[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1));
  }
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}

function client(role, code, token, cookies = jar) {
  const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: ck ? { Cookie: ck } : {} });
  const c = { ws, last: null, errors: [], waiters: [] };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') { c.last = m; c.waiters = c.waiters.filter((w) => !w(m)); }
    if (m.t === 'error') c.errors.push(m);
  };
  c.open = new Promise((res) => { ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', code, role, token })); res(); }; });
  c.send = (o) => ws.send(JSON.stringify(o));
  c.until = (pred, ms = 3000) => new Promise((res, rej) => {
    if (c.last && pred(c.last)) return res(c.last);
    const to = setTimeout(() => rej(new Error('timeout waiting for state: ' + JSON.stringify(c.last?.game?.turn || c.last?.room))), ms);
    c.waiters.push((m) => { if (pred(m)) { clearTimeout(to); res(m); return true; } return false; });
    return undefined;
  });
  return c;
}

test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-'));
  app = createApp({ dataDir: tmp, demo: true, secureCookies: false, quiet: true, trustProxy: false });
  const port = await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${port}`;
});
const dropRooms = () => { for (const r of app.rooms.rooms.values()) r.close(); app.rooms.rooms.clear(); };
test.afterEach(() => dropRooms());
test.after(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('security headers and static files', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal((await call('GET', '/../server/config.js')).status, 404);
  assert.equal((await call('GET', '/%2e%2e/package.json')).status, 404);
  assert.equal((await call('GET', '/theme/logo/SAEM_logo_primary.svg')).status, 200);
});

test('setup requires the setup token, then logs the owner in', async () => {
  assert.equal((await call('GET', '/api/init')).data.needsSetup, true);
  assert.equal((await call('POST', '/api/setup', { token: 'wrong', email: 'o@x.dk', password: 'longenoughpw' })).status, 403);
  const t = app.setupToken();
  assert.equal((await call('POST', '/api/setup', { token: t, email: 'o@x.dk', password: 'short' })).status, 400);
  const r = await call('POST', '/api/setup', { token: t, email: 'o@x.dk', password: 'longenoughpw' });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.role, 'owner');
  assert.equal((await call('POST', '/api/setup', { token: t, email: 'b@x.dk', password: 'longenoughpw' })).status, 403);
  assert.ok(jar.mq_s);
});

test('CSRF: cross-origin and non-JSON writes are refused', async () => {
  assert.equal((await call('POST', '/api/rooms', { packs: ['demo'] }, { headers: { Origin: 'https://evil.example' } })).status, 403);
  const r = await fetch(base + '/api/logout', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
});

test('registration is pending until the owner approves; login lockout', async () => {
  const guest = {};
  assert.equal((await call('POST', '/api/register', { email: 'v@x.dk', password: 'friendpassword1' }, { cookies: guest })).status, 200);
  assert.equal((await call('POST', '/api/login', { email: 'v@x.dk', password: 'friendpassword1' }, { cookies: guest })).data.error, 'pending');
  const users = (await call('GET', '/api/admin/users')).data.users;
  const v = users.find((u) => u.email === 'v@x.dk');
  assert.equal((await call('POST', `/api/admin/users/${v.id}`, { status: 'active' })).status, 200);
  assert.equal((await call('POST', '/api/login', { email: 'v@x.dk', password: 'friendpassword1' }, { cookies: guest })).status, 200);
  assert.equal((await call('GET', '/api/admin/users', null, { cookies: guest })).status, 403);
  const g2 = {};
  for (let i = 0; i < 5; i++) await call('POST', '/api/login', { email: 'o@x.dk', password: 'nope-nope-nope' }, { cookies: g2 });
  assert.equal((await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, { cookies: g2 })).status, 429);
  // nulstil låsning så resten af testene kan bruge ejeren
  app.store.setFailed(1, 0, 0);
});

test('packs: list, seed packs not playable, demo playable; custom pack CRUD + import', async () => {
  const list = (await call('GET', '/api/packs')).data.packs;
  assert.equal(list.filter((p) => p.source === 'bundled').length, 10);
  assert.ok(list.find((p) => p.id === 'demo').playable >= 60);
  assert.equal(list.find((p) => p.id === 'rock').playable, 0);
  assert.equal((await call('POST', '/api/packs', { id: 'Bad Id', name: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/packs', { id: 'mine', name: 'Mine' })).status, 200);
  const imp = await call('POST', '/api/packs/mine/import', { text: 'Queen - Radio Ga Ga\nhttps://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc\nrubbish' });
  assert.equal(imp.data.tracks.length, 2);
  const put = await call('PUT', '/api/packs/mine', { name: { da: 'Min pakke' }, tracks: [{ ...imp.data.tracks[0], year: 1984 }, { artist: 'X', title: 'Y', year: 1800 }] });
  assert.equal(put.data.error, 'invalid_pack');
  const ok = await call('PUT', '/api/packs/mine', { name: { da: 'Min pakke' }, shared: false, tracks: [{ ...imp.data.tracks[0], spotify_id: '4cOdK2wGLETKBW3PvgPWqT', year: 1984 }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.validation.playable, 1);
  // en anden vært kan ikke se den
  const guest = {};
  await call('POST', '/api/login', { email: 'v@x.dk', password: 'friendpassword1' }, { cookies: guest });
  const gl = (await call('GET', '/api/packs', null, { cookies: guest })).data.packs;
  assert.ok(!gl.find((p) => p.id === 'mine'));
  assert.equal((await call('PUT', '/api/packs/rock', { name: { da: 'x' }, tracks: [] }, { cookies: guest })).status, 403);
  assert.equal((await call('DELETE', '/api/packs/mine')).status, 200);
});

test('full timeline game with two teams, pairing and one-time QR tokens', async () => {
  const created = await call('POST', '/api/rooms', { type: 'timeline', packs: ['demo'], solo: false, mode: 'scan', turnSeconds: 30 });
  assert.equal(created.status, 200);
  const code = created.data.code;
  const host = client('host', code, null);
  await host.open;
  const lobby = await host.until((m) => m.room.phase === 'lobby' && m.host);
  assert.ok(lobby.host.joinQr.startsWith('<svg'));
  assert.ok(lobby.host.pairQr.startsWith('<svg'));
  const a = (await call('POST', `/api/rooms/${code}/join`, { name: 'Røde' }, { cookies: {} })).data;
  const b = (await call('POST', `/api/rooms/${code}/join`, { name: 'Blå' }, { cookies: {} })).data;
  assert.equal((await call('POST', `/api/rooms/${code}/join`, { name: 'røde' }, { cookies: {} })).data.error, 'name_taken');
  const ca = client('team', code, a.token, {});
  const cb = client('team', code, b.token, {});
  await ca.open; await cb.open;
  const bad = client('team', code, 'nope', {});
  await bad.open;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(bad.errors[0]?.code, 'bad_token');

  // parring: afspillertelefon åbner /p/<token>
  const pairUrl = new URL(lobby.host.joinUrl.replace(/\/j\/.*/, ''));
  assert.ok(pairUrl);
  const room = app.rooms.get(code);
  const player = {};
  const pr = await call('GET', `/p/${room.pairToken}`, null, { cookies: player });
  assert.equal(pr.status, 302);
  assert.ok(player.mq_dev);

  host.send({ t: 'start' });
  const st = await host.until((m) => m.game && m.game.turn);
  const first = st.game.turn.teamId;
  assert.equal(st.game.turn.phase, 'qr');
  assert.ok(st.host.trackQr.startsWith('<svg'));
  // hemmeligt nummer må ikke ligge i hold-visningen
  const ta = await (first === a.teamId ? ca : cb).until((m) => m.game?.turn);
  assert.equal(ta.game.turn.result, null);
  const secret = app.rooms.get(code).g.tracks[app.rooms.get(code).g.turn.trackId].title;
  assert.ok(!JSON.stringify(ta).includes(`"${secret}"`));

  // Spor-QR: ét-gangs, kun med parret cookie
  const tk = [...app.rooms.trackTokens.keys()][0];
  assert.equal((await call('GET', `/t/${tk}`, null, { cookies: {} })).headers.get('location').startsWith('/player?e='), true);
  assert.equal(app.rooms.trackTokens.has(tk), false, 'token er brugt op, også ved afvist forsøg');
  host.send({ t: 'qr' });
  await host.until((m) => m.game.turn.qrShows === 2);
  const tk2 = [...app.rooms.trackTokens.keys()][0];
  const ok = await call('GET', `/t/${tk2}`, null, { cookies: player });
  assert.match(ok.headers.get('location'), /^https:\/\/open\.spotify\.com\/track\/[A-Za-z0-9]{22}$/);
  assert.equal((await call('GET', `/t/${tk2}`, null, { cookies: player })).headers.get('location').startsWith('/player?e='), true);

  // spil: start tid, placér, lås
  host.send({ t: 'begin' });
  const active = first === a.teamId ? ca : cb;
  const other = first === a.teamId ? cb : ca;
  await active.until((m) => m.game.turn.phase === 'placing');
  other.send({ t: 'place', index: 0 });
  active.send({ t: 'place', index: 0 });
  active.send({ t: 'lock' });
  const rev = await active.until((m) => m.game.turn.phase === 'reveal');
  assert.ok(rev.game.turn.result.track.title.startsWith('Demo-sang'));
  host.send({ t: 'next' });
  const nx = await host.until((m) => m.game.turn.phase === 'qr' && m.game.turn.teamId !== first);
  assert.ok(nx);
  host.send({ t: 'end' });
  await host.until((m) => m.game.over);
  await new Promise((r) => setTimeout(r, 50));
  const stats = (await call('GET', '/api/stats')).data;
  assert.equal(stats.games.n >= 1, true);
  assert.equal(stats.teams.length >= 1, true);
  [host, ca, cb, bad].forEach((c) => c.ws.close());
});

test('solo bingo: host acts as team 0', async () => {
  const code = (await call('POST', '/api/rooms', { type: 'bingo', packs: ['demo'], solo: true, mode: 'direct' })).data.code;
  const host = client('host', code, null);
  await host.open;
  host.send({ t: 'start' });
  const st = await host.until((m) => m.game?.card);
  assert.equal(st.game.card.length, 16);
  assert.equal(st.game.cur.track, null);
  const room = app.rooms.get(code);
  room.g.cur.trackId = room.g.teams[0].card[5]; // sørg for at nummeret findes på kortet
  room.afterChange();
  const cell = 5;
  host.send({ t: 'mark', cell });
  const m = await host.until((s) => s.game.card[cell]?.marked);
  assert.ok(m);
  host.send({ t: 'reveal' });
  const rv = await host.until((s) => s.game.cur.track);
  assert.ok(rv.game.cur.track.title);
  host.ws.close();
});

test('timer expiry resolves a turn by itself', async () => {
  const code = (await call('POST', '/api/rooms', { type: 'timeline', packs: ['demo'], solo: true, mode: 'direct', turnSeconds: 20 })).data.code;
  const room = app.rooms.get(code);
  const host = client('host', code, null);
  await host.open;
  host.send({ t: 'start' });
  await host.until((m) => m.game?.turn);
  host.send({ t: 'begin' });
  await host.until((m) => m.game.turn.phase === 'placing');
  room.g.turn.deadline = Date.now() + 100; // forkort uden at vente 20 s
  room.afterChange();
  const r = await host.until((m) => m.game.turn.phase === 'reveal', 2000);
  assert.equal(r.game.turn.result.reason, 'timeout');
  host.ws.close();
});

test('websocket: host role needs a session, foreign origin refused', async () => {
  const code = (await call('POST', '/api/rooms', { type: 'timeline', packs: ['demo'], solo: true, mode: 'direct' })).data.code;
  const anon = client('host', code, null, {});
  await anon.open;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(anon.errors[0]?.code, 'forbidden');
  const evil = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { Origin: 'https://evil.example' } });
  const closed = await new Promise((res) => { evil.onerror = () => res('error'); evil.onclose = () => res('closed'); evil.onopen = () => res('open'); });
  assert.notEqual(closed, 'open');
  anon.ws.close();
});

test('too few playable tracks is refused when the room is created', async () => {
  const r = await call('POST', '/api/rooms', { type: 'timeline', packs: ['rock'], solo: true, mode: 'direct' });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'few_tracks');
  assert.equal(r.data.have, 0);
  assert.equal(app.rooms.rooms.size, 0, 'no room left behind');
});
