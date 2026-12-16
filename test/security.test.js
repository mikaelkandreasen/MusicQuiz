'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/index');
const totp = require('../server/totp');

let app; let base; let tmp;
const jar = {};
let ipN = 0;
async function call(method, url, body, cookies = jar, headers = {}) {
  if (!headers['cf-connecting-ip'] && url.startsWith('/api/login/2fa')) headers = { ...headers, 'cf-connecting-ip': `10.0.${Math.floor(ipN / 200)}.${ipN++ % 200 + 1}` };
  const ck = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await fetch(base + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(ck ? { Cookie: ck } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  for (const sc of r.headers.getSetCookie?.() || []) { const [kv] = sc.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); }
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}
test.before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mq3-'));
  app = createApp({ dataDir: tmp, demo: true, secureCookies: false, trustProxy: true, quiet: true, onRestart: () => {} });
  base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  await call('POST', '/api/setup', { token: app.setupToken(), email: 'o@x.dk', password: 'longenoughpw' });
});
test.after(async () => { await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('TOTP matches the RFC 6238 test vector and refuses replays', () => {
  const secret = totp.b32encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.code(secret, 59000), '287082');
  assert.equal(totp.code(secret, 1111111109000), '081804');
  const step = totp.verify(secret, '287082', 0, 59000);
  assert.ok(step > 0);
  assert.equal(totp.verify(secret, '287082', step, 59000), 0, 'samme kode to gange afvises');
  assert.equal(totp.verify(secret, '000000', 0, 59000), 0);
  assert.equal(totp.verify(secret, 'abcdef', 0, 59000), 0);
  assert.deepEqual(totp.b32decode(secret), Buffer.from('12345678901234567890'));
});

test('every response says noindex', async () => {
  for (const u of ['/', '/api/init', '/healthz', '/admin']) assert.match((await call('GET', u, null, {})).headers.get('x-robots-tag') || '', /noindex/, u);
});

test('2FA setup, login in two steps, recovery code works once, wrong codes kill the ticket, disable needs password and code', async () => {
  assert.equal((await call('POST', '/api/2fa/setup', {}, {})).status, 401);
  const setup = (await call('POST', '/api/2fa/setup', {})).data;
  assert.match(setup.uri, /^otpauth:\/\/totp\//);
  assert.match(setup.svg, /^<svg/);
  assert.equal((await call('POST', '/api/2fa/enable', { code: '000000' })).data.error, 'bad_code');
  const en = await call('POST', '/api/2fa/enable', { code: totp.code(setup.secret) });
  assert.equal(en.status, 200);
  assert.equal(en.data.recovery.length, 8);
  assert.equal((await call('GET', '/api/2fa')).data.on, true);

  // login trin 1 giver ingen session
  const fresh = {};
  const s1 = await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, fresh);
  assert.equal(s1.data.need2fa, true);
  assert.ok(!fresh.mq_s, 'ingen session før trin 2');
  assert.equal((await call('GET', '/api/me', null, fresh)).status, 401);
  // forkert kode
  assert.equal((await call('POST', '/api/login/2fa', { ticket: s1.data.ticket, code: '111111' }, fresh)).data.error, 'bad_code');
  // gendannelseskode virker én gang
  const rc = en.data.recovery[0];
  const ok = await call('POST', '/api/login/2fa', { ticket: s1.data.ticket, code: rc }, fresh);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.recoveryLeft, 7);
  assert.equal((await call('GET', '/api/me', null, fresh)).status, 200);
  const s2 = await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, {});
  assert.equal((await call('POST', '/api/login/2fa', { ticket: s2.data.ticket, code: rc }, {})).status, 401, 'brugt gendannelseskode afvises');
  // app-kode virker, men kun én gang pr. 30 sek.
  const s3 = await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, {});
  const good = totp.code(setup.secret, Date.now() + 30000);
  const c3 = {};
  assert.equal((await call('POST', '/api/login/2fa', { ticket: s3.data.ticket, code: good }, c3)).status, 200);
  const s4 = await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, {});
  assert.equal((await call('POST', '/api/login/2fa', { ticket: s4.data.ticket, code: good }, {})).status, 401, 'samme app-kode to gange afvises');
  // 6. forkerte forsøg dræber ticket
  const s5 = await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, {});
  for (let i = 0; i < 5; i++) await call('POST', '/api/login/2fa', { ticket: s5.data.ticket, code: '222222' }, {});
  assert.equal((await call('POST', '/api/login/2fa', { ticket: s5.data.ticket, code: totp.code(setup.secret, Date.now() - 30000) }, {})).data.error, 'ticket_expired');
  // slå fra
  assert.equal((await call('POST', '/api/2fa/disable', { password: 'forkert', code: '123456' })).status, 403);
  assert.equal((await call('POST', '/api/2fa/disable', { password: 'longenoughpw', code: '123456' })).data.error, 'bad_code');
  assert.equal((await call('POST', '/api/2fa/disable', { password: 'longenoughpw', code: en.data.recovery[1] })).status, 200);
  assert.equal((await call('GET', '/api/2fa')).data.on, false);
  assert.ok((await call('POST', '/api/login', { email: 'o@x.dk', password: 'longenoughpw' }, {})).data.user, 'login uden 2FA igen');
});

test('login history records successes and failures per IP, owner only', async () => {
  await call('POST', '/api/login', { email: 'o@x.dk', password: 'forkert-kode-1' }, {}, { 'cf-ipcountry': 'DK' });
  const h = (await call('GET', '/api/admin/logins')).data;
  assert.ok(h.items.some((x) => x.ok === 0 && x.method === 'password' && x.geo === 'DK'));
  assert.ok(h.items.some((x) => x.ok === 1));
  assert.ok(h.perIp.length >= 1 && h.perIp[0].n >= 1);
  assert.equal((await call('GET', '/api/admin/logins', null, {})).status, 401);
});

test('audit log never holds mail addresses', async () => {
  const guest = {};
  await call('POST', '/api/register', { email: 'g@x.dk', password: 'friendpassword1' }, guest);
  const gid = (await call('GET', '/api/admin/users')).data.users.find((u) => u.email === 'g@x.dk').id;
  await call('POST', `/api/admin/users/${gid}`, { status: 'active' });
  await call('POST', `/api/admin/users/${gid}/reset`, {});
  const items = (await call('GET', '/api/admin/audit')).data.items;
  assert.ok(items.length > 3);
  assert.ok(items.every((a) => !/@/.test(`${a.email} ${a.detail}`)), JSON.stringify(items.filter((a) => /@/.test(`${a.email} ${a.detail}`))));
  // reset af tofaktor for en vært
  assert.equal((await call('POST', `/api/admin/users/${gid}/reset2fa`, {})).status, 200);
});

test('privacy tool finds and erases one person, logs only counts, never touches the owner', async () => {
  await call('POST', '/api/feedback', { kind: 'idea', liked: 'fint', contact: 'Hanne@Eksempel.dk' }, {});
  await call('POST', '/api/feedback', { kind: 'bug', improve: 'fejl', contact: 'andre@eksempel.dk' }, {});
  assert.equal((await call('GET', '/api/admin/privacy?q=ab')).status, 400);
  const f = (await call('GET', '/api/admin/privacy?q=hanne@eksempel.dk')).data;
  assert.equal(f.feedback, 1);
  const own = (await call('GET', '/api/admin/privacy?q=o@x.dk')).data;
  assert.equal(own.owners, 1);
  assert.equal((await call('POST', '/api/admin/privacy/delete', { q: 'o@x.dk' })).data.users, 0, 'ejeren slettes aldrig');
  assert.deepEqual((await call('POST', '/api/admin/privacy/delete', { q: 'g@x.dk' })).data, { users: 1, feedback: 0 });
  assert.deepEqual((await call('POST', '/api/admin/privacy/delete', { q: 'hanne@eksempel.dk' })).data, { users: 0, feedback: 1 });
  const rest = (await call('GET', '/api/admin/feedback')).data.items;
  assert.ok(rest.every((x) => !/hanne/i.test(x.contact)));
  const audit = (await call('GET', '/api/admin/audit')).data.items.filter((a) => a.action === 'privacy.delete');
  assert.equal(audit.length, 3);
  assert.ok(audit.every((a) => !/@/.test(a.detail)));
});

test('feedback contact is removed after the retention time, the rest of the feedback stays', async () => {
  await call('POST', '/api/admin/settings', { feedbackKeepDays: 30 });
  assert.equal((await call('GET', '/api/admin/settings')).data.settings.feedbackKeepDays, 30);
  const old = Date.now() - 40 * 86400000;
  const st = app.store;
  st.addFeedback({ kind: 'other', liked: 'gammel', improve: '', contact: 'old@x.dk', ctx: {} });
  const id = st.listFeedback().find((x) => x.liked === 'gammel').id;
  st.db.prepare('UPDATE feedback SET created_at = ? WHERE id = ?').run(old, id);
  assert.equal(st.purgeFeedbackContacts(30) >= 1, true);
  const row = st.listFeedback().find((x) => x.id === id);
  assert.equal(row.contact, '');
  assert.equal(row.liked, 'gammel');
  assert.equal(st.purgeFeedbackContacts(0), 0, '0 betyder aldrig');
});

test('health page data and restore test of the newest backup', async () => {
  const hl = (await call('GET', '/api/admin/health')).data;
  assert.equal(hl.db.check[0], 'ok');
  assert.ok(hl.uptime >= 0 && hl.mem.rss > 0);
  assert.ok(hl.disk === null || hl.disk.total > 0);
  assert.equal((await call('GET', '/api/admin/health', null, {})).status, 401);
  assert.equal((await call('POST', '/api/admin/backups/latest/verify', {})).status, 404, 'ingen backup endnu');
  const b = (await call('POST', '/api/admin/backups', {})).data;
  const v = await call('POST', '/api/admin/backups/latest/verify', {});
  assert.equal(v.status, 200);
  assert.equal(v.data.ok, true);
  assert.equal(v.data.name, b.name);
  assert.ok(v.data.rows.users >= 1);
  assert.equal((await call('GET', '/api/admin/health')).data.restoreTest.ok, true);
  // intet blev ændret og intet lå tilbage
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('mq-verify-')), []);
  // ødelagt backup afvises uden bivirkninger
  fs.writeFileSync(path.join(tmp, 'backups', 'musicquiz-manual-20200101-000000.zip'), 'ikke en zip');
  assert.equal((await call('POST', '/api/admin/backups/musicquiz-manual-20200101-000000.zip/verify', {})).status, 400);
});
