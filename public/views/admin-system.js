import { h, mount, toast } from '../lib/dom.js';
import { t, err, lang } from '../lib/i18n.js';
import { get, post, del, upload, ApiError } from '../lib/api.js';
import { ask } from '../lib/dialog.js';
import { changelogView } from '../lib/changelog.js';

const fail = (e) => toast(e instanceof ApiError ? err(e.code) : t('err.generic'));
const mb = (b) => (b / 1048576).toFixed(1);
const fmt = (ms) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));

// ---------- Statistik ----------
export async function statsTab({ body, isOwner, alive }) {
  let all = false;
  const show = async () => {
    const s = await get(`/api/stats${all ? '?all=1' : ''}`);
    if (!alive()) return;
    const tbl = (head, rows) => (rows.length ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, head.map((x, i) => h('th', { class: i ? 'num' : '' }, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { class: i ? 'num' : '' }, c))))))) : h('p', { class: 'muted' }, t('stats.none')));
    const hardest = s.tracks.filter((x) => x.plays >= 1).slice(0, 10);
    const easiest = [...s.tracks].sort((a, b) => b.pct - a.pct || b.plays - a.plays).slice(0, 10);
    mount(body,
      isOwner ? h('label', { class: 'choice' }, h('input', { type: 'checkbox', checked: all, onchange: (e) => { all = e.target.checked; show(); } }), h('span', {}, t('stats.all'))) : null,
      h('p', {}, t('stats.games', { n: s.games.n, f: s.games.finished })),
      h('h2', {}, t('stats.fastest')), tbl([t('stats.team'), t('stats.track'), `${t('stats.avg')} (${t('stats.sec')})`], s.fastest.map((f) => [f.team, `${f.artist} – ${f.title}`, (f.ms / 1000).toFixed(1)])),
      h('h2', {}, t('stats.teams')), tbl([t('stats.team'), t('stats.turns'), `${t('stats.pct')} %`, `${t('stats.avg')} (${t('stats.sec')})`], s.teams.map((x) => [x.team, x.turns, x.pct, x.avg_s ?? '–'])),
      h('h2', {}, t('stats.hard')), tbl([t('stats.track'), t('stats.plays'), `${t('stats.pct')} %`], hardest.map((x) => [`${x.artist} – ${x.title}`, x.plays, x.pct])),
      h('h2', {}, t('stats.easy')), tbl([t('stats.track'), t('stats.plays'), `${t('stats.pct')} %`], easiest.map((x) => [`${x.artist} – ${x.title}`, x.plays, x.pct])));
  };
  await show();
}

// ---------- Feedback ----------
export async function feedbackTab({ body, alive }) {
  let filter = '';
  const asMarkdown = (f) => [
    `### ${t(`fb.kind.${f.kind}`)}${f.rating ? ` · ${t('fb.stars', { n: f.rating })}` : ''}`, `${fmt(f.created_at)}${f.contact ? ` · ${t('fb.from')} ${f.contact}` : ''}`, '',
    f.liked ? `**${t('fb.liked')}**\n${f.liked}\n` : '', f.improve ? `**${t('fb.improve')}**\n${f.improve}\n` : '',
    Object.keys(f.ctx || {}).length ? `\`${JSON.stringify(f.ctx)}\`` : '',
  ].filter((x) => x !== '').join('\n');
  async function draw() {
    const r = await get(`/api/admin/feedback${filter ? `?status=${filter}` : ''}`);
    if (!alive()) return;
    const counts = Object.fromEntries((r.counts || []).map((c) => [c.status, c.n]));
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const chip = (k, label, n) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(filter === k), onclick: () => { filter = k; draw(); } }, `${label} (${n})`);
    const item = (f) => {
      const sel = h('select', { class: 'in', 'aria-label': t('admin.status') }, ['new', 'seen', 'done'].map((s) => h('option', { value: s, selected: s === f.status }, t(`fb.status.${s}`))));
      const note = h('input', { type: 'text', maxlength: '500', value: f.note || '', 'aria-label': t('fb.note') });
      return h('article', { class: 'card white fb' },
        h('div', { class: 'row' }, h('span', { class: 'badge' }, t(`fb.kind.${f.kind}`)), f.rating ? h('span', { class: 'stars-ro' }, t('fb.stars', { n: f.rating })) : null, h('span', { class: 'muted small' }, fmt(f.created_at)), f.contact ? h('span', { class: 'small' }, `${t('fb.from')}: ${f.contact}`) : null),
        f.liked ? h('p', {}, h('b', {}, `${t('fb.liked')}: `), f.liked) : null,
        f.improve ? h('p', {}, h('b', {}, `${t('fb.improve')}: `), f.improve) : null,
        Object.keys(f.ctx || {}).length ? h('p', { class: 'small muted' }, Object.entries(f.ctx).filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}: ${v}`).join(' · ')) : null,
        h('div', { class: 'row' }, sel, note,
          h('button', { class: 'btn alt', type: 'button', onclick: async () => { try { await post(`/api/admin/feedback/${f.id}`, { status: sel.value, note: note.value }); toast(t('admin.saved')); draw(); } catch (e) { fail(e); } } }, t('admin.save')),
          h('button', { class: 'btn alt', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(asMarkdown(f)); toast(t('fb.copied')); } catch { toast(t('err.generic')); } } }, t('fb.copy')),
          h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await ask(t('admin.delConfirm'), { danger: true, okLabel: t('admin.del') })) { try { await del(`/api/admin/feedback/${f.id}`); draw(); } catch (e) { fail(e); } } } }, t('fb.delete'))));
    };
    mount(body,
      h('div', { class: 'row' }, chip('', t('fb.all'), total), ['new', 'seen', 'done'].map((s) => chip(s, t(`fb.status.${s}`), counts[s] || 0)),
        h('a', { class: 'btn alt', href: '/api/admin/feedback.csv', download: 'feedback.csv' }, t('fb.export')),
        h('a', { class: 'btn alt', href: `/api/feedback-template/${lang === 'da' ? 'da' : 'en'}`, download: `musicquiz-feedback-${lang === 'da' ? 'da' : 'en'}.md` }, t('fb.template')),
        h('a', { class: 'btn alt', href: '/feedback', 'data-link': '' }, t('fb.title'))),
      r.items.length ? h('div', { class: 'stack' }, r.items.map(item)) : h('p', { class: 'muted' }, t('fb.none')));
  }
  await draw();
}

// ---------- Brugere ----------
export async function usersTab({ body, app, alive }) {
  const { users } = await get('/api/admin/users');
  if (!alive()) return;
  const reset = h('div', { role: 'status', class: 'card white', hidden: true });
  const toggle = async (u) => { try { await post(`/api/admin/users/${u.id}`, { status: u.status === 'active' ? 'pending' : 'active' }); usersTab({ body, app, alive }); } catch (e) { fail(e); } };
  const remove = async (u) => { if (!(await ask(t('admin.delConfirm'), { danger: true, okLabel: t('admin.del') }))) return; try { await del(`/api/admin/users/${u.id}`); usersTab({ body, app, alive }); } catch (e) { fail(e); } };
  const doReset = async (u) => {
    if (!(await ask(`${t('admin.reset')}: ${u.email}?`, { danger: true, okLabel: t('admin.reset') }))) return;
    try { const r = await post(`/api/admin/users/${u.id}/reset`); reset.hidden = false; mount(reset, h('b', {}, t('admin.resetDone', { email: u.email, pw: '' })), h('code', { class: 'pw' }, r.password)); reset.scrollIntoView({ block: 'nearest' }); } catch (e) { fail(e); }
  };
  const label = (u) => (u.role === 'owner' ? t('admin.owner') : u.status === 'active' ? t('admin.active') : t('admin.pending'));
  const row = (u) => h('li', { class: 'card white packrow wrap' },
    h('div', { class: 'packname' }, h('b', { class: 'breakall' }, u.email), h('span', { class: 'badge soft' }, label(u))),
    u.role === 'owner' ? null : h('div', { class: 'row tight' },
      h('button', { class: 'btn alt small', type: 'button', onclick: () => toggle(u) }, u.status === 'active' ? t('admin.suspend') : t('admin.approve')),
      h('button', { class: 'btn alt small', type: 'button', onclick: () => doReset(u) }, t('admin.reset')),
      h('button', { class: 'btn alt small', type: 'button', onclick: async () => { if (!(await ask(t('tfa.resetConfirm'), { danger: true, okLabel: t('tfa.reset') }))) return; try { await post(`/api/admin/users/${u.id}/reset2fa`); toast(t('admin.saved')); } catch (e) { fail(e); } } }, t('tfa.reset')),
      h('button', { class: 'btn danger small', type: 'button', onclick: () => remove(u) }, t('admin.del'))));
  mount(body, reset, h('ul', { class: 'plain' }, users.map(row)));
}

// ---------- Backup ----------
export async function backupTab({ body, alive, onLeave }) {
  let timer = null;
  onLeave(() => clearInterval(timer));
  const PRESETS = [0, 1, 6, 12, 24, 72, 168];
  async function draw() {
    const r = await get('/api/admin/backups');
    if (!alive()) return;
    const cfg = r.config;
    const opts = PRESETS.includes(cfg.hours) ? PRESETS : [...PRESETS, cfg.hours].sort((a, b) => a - b);
    const label = (hrs) => (hrs === 0 ? t('backup.off') : PRESETS.includes(hrs) ? t(`backup.h${hrs}`) : `${hrs} t`);
    const every = h('select', { id: 'bk-every', class: 'in' }, opts.map((o) => h('option', { value: o, selected: o === cfg.hours }, label(o))));
    const keep = h('input', { id: 'bk-keep', type: 'number', min: '1', max: '60', value: cfg.keep });
    const withAudio = h('input', { type: 'checkbox', checked: cfg.audio });
    const msg = h('div', { role: 'status', class: 'small' });
    const restoreBox = h('div', { class: 'card white', hidden: true });
    const verifyBox = h('div', { class: 'card white', role: 'status', hidden: true });
    const nowBtn = h('button', { class: 'btn gold', type: 'button', onclick: async () => {
      nowBtn.disabled = true; msg.textContent = t('backup.running');
      try { await post('/api/admin/backups'); toast(t('backup.created')); draw(); } catch (e) { msg.textContent = err(e.code); nowBtn.disabled = false; }
    } }, t('backup.now'));
    const upIn = h('input', { id: 'bk-up', type: 'file', accept: '.zip,application/zip', onchange: async () => {
      const f = upIn.files[0]; if (!f) return;
      msg.textContent = t('common.loading');
      try { await upload('/api/admin/backups/upload', f); toast(t('backup.created')); draw(); } catch (e) { msg.textContent = err(e.code === 'generic' ? 'bad_backup' : e.code); upIn.value = ''; }
    } });
    const verifyBackup = async (name) => {
      msg.textContent = t('backup.verifying');
      try {
        const v = await post(`/api/admin/backups/${encodeURIComponent(name)}/verify`);
        msg.textContent = '';
        mount(verifyBox, h('b', {}, v.ok ? t('backup.verifyOk') : t('backup.verifyBad')),
          h('p', { class: 'small' }, t('backup.verifyRows', { users: v.rows.users ?? '–', games: v.rows.games ?? '–', fb: v.rows.feedback ?? '–', packs: v.files.packs, audio: v.files.audio })));
        verifyBox.hidden = false;
      } catch (e) { msg.textContent = err(e.code === 'generic' ? 'bad_backup' : e.code); }
    };
    const askRestore = (b) => {
      const word = t('backup.confirmWord');
      const input = h('input', { id: 'bk-confirm', type: 'text', autocomplete: 'off', autocapitalize: 'characters', 'aria-label': word });
      const go = h('button', { class: 'btn danger', type: 'submit' }, t('backup.restore'));
      const em = h('div', { class: 'err', role: 'alert' });
      restoreBox.hidden = false;
      mount(restoreBox, h('form', { onsubmit: async (e) => {
        e.preventDefault(); em.textContent = '';
        if (input.value.trim().toUpperCase() !== word) { em.textContent = t('err.confirm_required'); return; }
        go.disabled = true;
        try {
          await post(`/api/admin/backups/${b.name}/restore`, { confirm: 'GENDAN' });
          mount(body, h('div', { class: 'verdict good', role: 'status' }, t('backup.restoring')));
          let tries = 0;
          timer = setInterval(async () => {
            tries++;
            try { const hz = await fetch('/healthz', { cache: 'no-store' }); if (hz.ok && tries > 2) { clearInterval(timer); location.reload(); } } catch { /* nede */ }
            if (tries > 90) { clearInterval(timer); mount(body, h('p', { class: 'warn' }, t('backup.restartNote'))); }
          }, 1500);
        } catch (e2) { em.textContent = err(e2.code === 'generic' ? 'bad_backup' : e2.code); go.disabled = false; }
      } }, h('p', {}, h('b', {}, t('backup.restoreWarn', { name: b.name }))), h('div', { class: 'row' }, input, go, h('button', { class: 'btn alt', type: 'button', onclick: () => { restoreBox.hidden = true; } }, t('common.cancel'))), em));
      input.focus();
    };
    const row = (b) => h('li', { class: 'card white packrow wrap' },
      h('div', { class: 'packname' }, h('b', {}, fmt(b.created)), h('div', { class: 'row tight' }, h('span', { class: 'badge soft' }, t(`backup.kind.${b.kind}`)), h('span', { class: 'small muted' }, `${mb(b.size)} MB`))),
      h('div', { class: 'row tight' }, h('a', { class: 'btn alt small', href: `/api/admin/backups/${b.name}`, download: b.name }, t('backup.download')),
        h('button', { class: 'btn alt small', type: 'button', onclick: () => verifyBackup(b.name) }, t('backup.verify')),
        h('button', { class: 'btn alt small', type: 'button', onclick: () => askRestore(b) }, t('backup.restore')),
        h('button', { class: 'btn danger small', type: 'button', onclick: async () => { if (await ask(t('admin.delConfirm'), { danger: true, okLabel: t('admin.del') })) { try { await del(`/api/admin/backups/${b.name}`); draw(); } catch (e) { fail(e); } } } }, t('admin.del'))));
    mount(body,
      h('p', {}, t('backup.intro')),
      h('form', { class: 'card white', onsubmit: async (e) => {
        e.preventDefault();
        try { const c = await post('/api/admin/backups/config', { hours: Number(every.value), keep: Number(keep.value), audio: withAudio.checked }); msg.textContent = t('backup.saved'); toast(t('backup.saved')); draw(); return c; } catch (e2) { msg.textContent = err(e2.code); return null; }
      } }, h('h2', {}, t('backup.auto')),
      h('div', { class: 'field' }, h('label', { for: 'bk-every' }, t('backup.every')), every),
      h('div', { class: 'field' }, h('label', { for: 'bk-keep' }, t('backup.keep')), keep, h('div', { class: 'hint' }, t('backup.keepHint'))),
      h('label', { class: 'choice' }, withAudio, h('span', {}, t('backup.audio'))),
      h('p', { class: 'small' }, r.next ? t('backup.next', { when: fmt(r.next) }) : t('backup.never')),
      r.lastError ? h('p', { class: 'err' }, t('backup.lastError', { e: r.lastError })) : null,
      h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, t('backup.save')), nowBtn), msg),
      verifyBox, restoreBox,
      h('h2', {}, t('backup.list')),
      r.list.length ? h('ul', { class: 'plain' }, r.list.map(row)) : h('p', { class: 'muted' }, t('backup.none')),
      h('div', { class: 'field' }, h('label', { for: 'bk-up' }, t('backup.upload')), upIn),
      h('p', { class: 'hint' }, t('backup.extern')), h('p', { class: 'hint' }, t('backup.restartNote')));
  }
  await draw();
}

// ---------- Indstillinger ----------
export async function settingsTab({ body, app, alive }) {
  const r = await get('/api/admin/settings');
  if (!alive()) return;
  const s = r.settings;
  const save = async (patch) => { try { await post('/api/admin/settings', patch); toast(t('admin.saved')); } catch (e) { fail(e); } };
  const chk = (k, label) => h('label', { class: 'choice' }, h('input', { type: 'checkbox', checked: s[k], onchange: (e) => save({ [k]: e.target.checked }) }), h('span', {}, label));
  const turn = h('input', { id: 'dt', type: 'number', min: app.init.limits.minTurn, max: app.init.limits.maxTurn, value: s.defaultTurn, onchange: (e) => save({ defaultTurn: Number(e.target.value) }) });
  const amax = h('input', { id: 'am', type: 'number', min: '50', max: '100000', value: s.audioMaxMb ?? 2000, onchange: (e) => save({ audioMaxMb: Number(e.target.value) }) });
  const pruneMsg = h('div', { role: 'status', class: 'small' });
  mount(body, h('div', { class: 'card white' }, chk('registration', t('admin.reg')), chk('allowSeed', t('admin.seed')), chk('allowExplicit', t('admin.explicit')),
    h('div', { class: 'field' }, h('label', { for: 'dt' }, t('admin.defaultTurn')), turn),
    h('div', { class: 'field' }, h('label', { for: 'am' }, t('admin.audioMax')), amax),
    h('div', { class: 'field' }, h('label', { for: 'fk' }, t('admin.fbKeep')), h('input', { id: 'fk', type: 'number', min: '0', max: '3650', value: s.feedbackKeepDays ?? 365, onchange: (e) => save({ feedbackKeepDays: Number(e.target.value) }) }), h('div', { class: 'hint' }, t('admin.fbKeepHint'))),
    h('button', { class: 'btn alt', type: 'button', onclick: async () => { try { const p = await post('/api/admin/audio/prune'); pruneMsg.textContent = t('admin.pruned', { n: p.removed, mb: mb(p.bytes || 0) }); } catch (e) { fail(e); } } }, t('admin.prune')), pruneMsg),
  h('p', { class: 'muted small' }, r.builder ? t('admin.builderOn') : t('admin.noBuilder')),
  h('p', { class: 'muted small' }, t('admin.contact', { c: r.contact })));
}

// ---------- Log ----------
export async function logTab({ body, alive }) {
  const { items } = await get('/api/admin/audit');
  if (!alive()) return;
  mount(body, h('h2', {}, t('log.title')), items.length ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, [t('log.when'), t('log.who'), t('log.what'), t('log.detail')].map((x) => h('th', {}, x)))),
    h('tbody', {}, items.map((a) => h('tr', {}, h('td', {}, fmt(a.ts)), h('td', {}, a.user_id ? `#${a.user_id}` : t('log.system')), h('td', {}, h('code', {}, a.action)), h('td', { class: 'small' }, a.detail)))))) : h('p', { class: 'muted' }, t('log.none')));
}

// ---------- Om og versioner ----------
export async function aboutTab({ body, app, alive }) {
  const [a, md] = await Promise.all([get('/api/admin/about'), fetch('/api/changelog', { credentials: 'same-origin' }).then((r) => (r.ok ? r.text() : '')).catch(() => '')]);
  if (!alive()) return;
  const up = (s) => { const d = Math.floor(s / 86400); const hh = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); return `${d ? `${d} d ` : ''}${hh} t ${m} min`; };
  mount(body,
    h('dl', { class: 'facts card white' },
      [[t('about.version'), a.version], [t('about.node'), a.node], [t('about.schema'), a.schema], [t('about.uptime'), up(a.uptime)], [t('about.rooms'), a.rooms], [t('about.packs'), a.packs]].map(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])),
    h('ul', { class: 'small' }, h('li', {}, t('about.audio', { n: a.audioFiles, mb: mb(a.audioBytes), max: Math.round(a.audioMax / 1048576) })), h('li', {}, t('about.db', { mb: mb(a.dbBytes) })), h('li', {}, t('about.backups', { mb: mb(a.backupBytes) })), h('li', {}, t('about.hash', { alg: a.argon ? 'Argon2id' : 'scrypt' }))),
    h('h2', {}, t('changelog.title')), changelogView(md, a.version));
}
