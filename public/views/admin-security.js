import { h, mount, toast } from '../lib/dom.js';
import { t, err, lang } from '../lib/i18n.js';
import { get, post, ApiError } from '../lib/api.js';
import { ask } from '../lib/dialog.js';

const fail = (e) => toast(e instanceof ApiError ? err(e.code) : t('err.generic'));
const fmt = (ms) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
const mb = (b) => (b / 1048576).toFixed(1);
const gb = (b) => (b / 1073741824).toFixed(1);
const dur = (s) => { const d = Math.floor(s / 86400); const hh = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); return `${d ? `${d} d ` : ''}${hh} t ${m} min`; };

// ---------- Helbred ----------
export async function healthTab({ body, alive, onLeave }) {
  let timer = null;
  onLeave(() => clearInterval(timer));
  async function draw() {
    const r = await get('/api/admin/health');
    if (!alive()) return;
    const diskPct = r.disk ? Math.round(100 * (1 - r.disk.free / r.disk.total)) : null;
    const age = r.backup.newest ? Date.now() - r.backup.newest.created : null;
    const backupLate = r.backup.hours > 0 && (age === null || age > r.backup.hours * 3600000 * 2.5);
    const rows = [
      [t('health.db'), r.db.check[0] === 'ok' ? 'ok' : 'bad', r.db.check[0] === 'ok' ? t('health.dbOk', { mb: mb(r.db.bytes), v: r.db.schema }) : r.db.check.join('; ')],
      [t('health.disk'), diskPct === null ? 'warn' : diskPct >= 95 ? 'bad' : diskPct >= 85 ? 'warn' : 'ok', r.disk ? t('health.diskText', { free: gb(r.disk.free), total: gb(r.disk.total), pct: diskPct }) : t('health.unknown')],
      [t('health.backup'), !r.backup.newest || backupLate ? 'warn' : 'ok', r.backup.newest ? t('health.backupText', { when: fmt(r.backup.newest.created), n: r.backup.count }) : t('health.noBackup')],
      [t('health.restoreTest'), !r.restoreTest ? 'warn' : r.restoreTest.ok ? 'ok' : 'bad', r.restoreTest ? `${r.restoreTest.ok ? t('backup.verifyOk') : t('backup.verifyBad')} · ${fmt(r.restoreTest.at)}` : t('health.noRestoreTest')],
      [t('health.process'), 'ok', t('health.processText', { v: r.version, node: r.node, up: dur(r.uptime), rss: mb(r.mem.rss), load: r.load[0].toFixed(2), rooms: r.rooms })],
    ];
    if (r.backup.lastError) rows.push([t('health.backupErr'), 'bad', String(r.backup.lastError).slice(0, 200)]);
    const label = { ok: t('health.ok'), warn: t('health.warn'), bad: t('health.bad') };
    mount(body,
      h('div', { class: 'scroll' }, h('table', {}, h('tbody', {}, rows.map(([k, s, v]) => h('tr', {}, h('th', { scope: 'row' }, k), h('td', {}, h('span', { class: `state ${s}` }, label[s])), h('td', { class: 'small' }, v)))))),
      h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: draw }, t('health.refresh')), h('span', { class: 'small muted' }, t('health.auto'))),
      r.errors.length ? h('div', {}, h('h3', {}, t('health.errors')), h('ul', { class: 'small' }, r.errors.map((e) => h('li', {}, `${fmt(e.ts)} · ${e.action} ${e.detail || ''}`)))) : h('p', { class: 'muted small' }, t('health.noErrors')));
  }
  await draw();
  timer = setInterval(() => { draw().catch(() => {}); }, 30000);
}

// ---------- Login-historik ----------
export async function loginsTab({ body, alive }) {
  const r = await get('/api/admin/logins');
  if (!alive()) return;
  const method = (m) => t(`logins.m.${m}`) !== `logins.m.${m}` ? t(`logins.m.${m}`) : m;
  const short = (ua) => { const s = String(ua || ''); const b = /(Firefox|Edg|Chrome|Safari)\/?/.exec(s)?.[1] || ''; const o = /(Windows|Android|iPhone|iPad|Mac OS X|Linux)/.exec(s)?.[1] || ''; return [b === 'Edg' ? 'Edge' : b, o].filter(Boolean).join(' · ') || '–'; };
  mount(body,
    h('p', { class: 'muted small' }, t('logins.intro')),
    h('h3', {}, t('logins.perIp')),
    r.perIp.length ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, [t('logins.ip'), t('logins.attempts'), t('logins.failed'), t('logins.last')].map((x) => h('th', {}, x)))),
      h('tbody', {}, r.perIp.map((x) => h('tr', {}, h('td', {}, h('code', {}, x.ip)), h('td', {}, x.n), h('td', {}, x.failed || 0), h('td', {}, fmt(x.last))))))) : h('p', { class: 'muted' }, t('logins.none')),
    h('h3', {}, t('logins.recent')),
    r.items.length ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, [t('log.when'), t('logins.user'), t('logins.ip'), t('logins.browser'), t('logins.method'), t('logins.result')].map((x) => h('th', {}, x)))),
      h('tbody', {}, r.items.map((x) => h('tr', {}, h('td', {}, fmt(x.ts)), h('td', { class: 'small breakall' }, x.email || '–'), h('td', {}, h('code', {}, `${x.ip}${x.geo ? ` (${x.geo})` : ''}`)), h('td', { class: 'small' }, short(x.ua)), h('td', { class: 'small' }, method(x.method)), h('td', {}, h('span', { class: `state ${x.ok ? 'ok' : 'bad'}` }, x.ok ? t('logins.ok') : t('logins.fail')))))))) : null);
}

// ---------- Persondata ----------
export async function privacyTab({ body, alive }) {
  if (!alive()) return;
  const out = h('div', { role: 'status', class: 'card white', hidden: true });
  const q = h('input', { id: 'pv-q', type: 'email', autocomplete: 'off', required: true, placeholder: 'navn@eksempel.dk' });
  const form = h('form', { class: 'card white', onsubmit: async (e) => {
    e.preventDefault();
    const needle = q.value.trim().toLowerCase();
    if (needle.length < 3) return;
    try {
      const f = await get(`/api/admin/privacy?q=${encodeURIComponent(needle)}`);
      out.hidden = false;
      const hit = f.users + f.feedback;
      const onlyOwner = f.users > 0 && f.users === f.owners && !f.feedback;
      mount(out, h('p', {}, t('privacy.found', { users: f.users, fb: f.feedback })),
        f.owners ? h('p', { class: 'small muted' }, t('privacy.ownerNote')) : null,
        hit && !onlyOwner ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
          if (!(await ask(t('privacy.confirm', { who: needle }), { danger: true, okLabel: t('privacy.delete') }))) return;
          try { const d = await post('/api/admin/privacy/delete', { q: needle }); mount(out, h('p', { class: 'verdict good' }, t('privacy.done', { users: d.users, fb: d.feedback }))); } catch (e2) { fail(e2); }
        } }, t('privacy.delete')) : h('p', { class: 'muted' }, t('privacy.none')));
    } catch (e2) { fail(e2); }
  } }, h('div', { class: 'field' }, h('label', { for: 'pv-q' }, t('privacy.label')), q, h('div', { class: 'hint' }, t('privacy.hint'))), h('button', { class: 'btn', type: 'submit' }, t('privacy.search')));
  mount(body, h('p', { class: 'muted small' }, t('privacy.intro')), form, out);
}
