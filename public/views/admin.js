import { h, mount, toast } from '../lib/dom.js';
import { t, err, LANGS, NAMES } from '../lib/i18n.js';
import { get, post, put, del, ApiError } from '../lib/api.js';

const SRC = { bundled: 'admin.sourceBundled', custom: 'admin.sourceCustom', demo: 'admin.sourceDemo' };
const fail = (e) => toast(e instanceof ApiError ? err(e.code) : t('err.generic'));

export default async function admin({ main, app, cleanup, go }) {
  if (!app.init.user) { sessionStorage.setItem('mq_after', '/admin'); go('/login'); return; }
  const isOwner = app.init.user.role === 'owner';
  const tabs = [['packs', 'admin.packs'], ['stats', 'admin.stats'], ...(isOwner ? [['users', 'admin.users'], ['settings', 'admin.settings']] : [])];
  let tab = location.hash.slice(1);
  if (!tabs.some(([k]) => k === tab)) tab = 'packs';
  let poll = null;
  cleanup(() => clearInterval(poll));
  const body = h('div', {});
  const nav = () => h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([k, label]) => h('button', { role: 'tab', 'aria-selected': String(k === tab), onclick: () => { clearInterval(poll); tab = k; history.replaceState(null, '', `#${k}`); draw(); } }, t(label))));
  const draw = async () => {
    mount(main, h('h1', {}, t('admin.title')), nav(), body);
    mount(body, h('p', {}, t('common.loading')));
    try { await ({ packs: packsTab, stats: statsTab, users: usersTab, settings: settingsTab })[tab](); } catch (e) { fail(e); }
  };
  main.classList.add('wide');
  cleanup(() => main.classList.remove('wide'));

  // ---------- Pakker ----------
  async function packsTab() {
    const { packs } = await get('/api/packs');
    const msg = h('div', { class: 'err', role: 'alert' });
    const idIn = h('input', { id: 'npid', type: 'text', maxlength: '41', autocapitalize: 'none', required: true });
    const nmIn = h('input', { id: 'npname', type: 'text', maxlength: '60', required: true });
    mount(body,
      h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, t('admin.packName')), h('th', {}, ''), h('th', { class: 'num' }, t('admin.tracks')), h('th', {}, ''))),
        h('tbody', {}, packs.map((p) => h('tr', {}, h('td', {}, h('b', {}, p.name[app.lang] || p.name.da), p.kids ? h('span', { class: 'badge soft' }, t('host.kids')) : null), h('td', {}, h('span', { class: 'badge soft' }, t(SRC[p.source]))),
          h('td', { class: 'num' }, t('admin.playable', { p: p.playable, t: p.total })),
          h('td', {}, h('button', { class: 'btn alt', type: 'button', onclick: () => editor(p.id) }, p.editable ? t('admin.edit') : t('admin.tracks')))))))),
      h('h2', {}, t('admin.newPack')),
      h('form', { class: 'card white', onsubmit: async (e) => {
        e.preventDefault(); msg.textContent = '';
        try { await post('/api/packs', { id: idIn.value, name: nmIn.value }); editor(idIn.value.toLowerCase()); } catch (e2) { msg.textContent = err(e2.code); }
      } }, h('div', { class: 'field' }, h('label', { for: 'npid' }, t('admin.packId')), idIn), h('div', { class: 'field' }, h('label', { for: 'npname' }, t('admin.packName')), nmIn), msg, h('button', { class: 'btn', type: 'submit' }, t('admin.create'))));
  }

  async function editor(id) {
    clearInterval(poll);
    mount(body, h('p', {}, t('common.loading')));
    let data;
    try { data = await get(`/api/packs/${id}`); } catch (e) { fail(e); return packsTab(); }
    const { pack, meta } = data;
    let tracks = data.tracks.map((x) => ({ ...x }));
    const canEdit = pack.editable;
    const names = {};
    const nameIn = LANGS.map((l) => { const i = h('input', { id: `n-${l}`, type: 'text', maxlength: '60', value: meta.name?.[l] || '', disabled: !canEdit, oninput: () => { names[l] = i.value; } }); names[l] = meta.name?.[l] || ''; return h('div', { class: 'field' }, h('label', { for: `n-${l}` }, `${t('admin.packName')} (${NAMES[l]})`), i); });
    const shared = h('input', { id: 'shared', type: 'checkbox', checked: meta.shared === true, disabled: !canEdit || pack.source !== 'custom' });
    const status = h('div', { role: 'status', class: 'small' });
    const tbody = h('tbody', {});
    const drawRows = () => {
      mount(tbody, tracks.map((tr, i) => h('tr', {},
        h('td', {}, inp(tr, 'artist', 'text', t('admin.artist'), i)), h('td', {}, inp(tr, 'title', 'text', t('admin.title2'), i)),
        h('td', {}, inp(tr, 'year', 'number', t('admin.year'), i, 'yr')), h('td', {}, inp(tr, 'spotify_id', 'text', t('admin.spotify'), i)),
        h('td', { class: tr.flag ? 'warn' : '' }, tr.flag || ''),
        canEdit ? h('td', {}, h('button', { class: 'btn alt', type: 'button', onclick: () => { tracks.splice(i, 1); drawRows(); } }, t('admin.removeRow'))) : null)));
    };
    function inp(tr, k, type, label, i, cls) {
      return h('input', { type, class: cls || null, value: tr[k] ?? '', disabled: !canEdit, 'aria-label': `${label} ${i + 1}`, maxlength: k === 'spotify_id' ? '22' : '120', oninput: (e) => { tr[k] = type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value; } });
    }
    drawRows();
    const warnList = h('ul', { class: 'small' }, (data.validation.warnings || []).slice(0, 15).map((w) => h('li', {}, w)));
    const importBox = h('textarea', { id: 'imp', 'aria-describedby': 'imp-h' });
    const doSave = async () => {
      status.textContent = '';
      try {
        const r = await put(`/api/packs/${id}`, { name: names, description: meta.description, shared: shared.checked, tracks });
        status.textContent = `${t('admin.saved')} ${t('admin.playable', { p: r.validation.playable, t: r.validation.total })}`;
        return true;
      } catch (e) { status.textContent = e.code === 'invalid_pack' ? `${err('invalid_pack')} ${(e.data?.details || []).slice(0, 3).join('; ')}` : err(e.code); return false; }
    };
    const buildBtn = h('button', { class: 'btn alt', type: 'button', disabled: !app.init.builder, onclick: async () => {
      if (!(await doSave())) return;
      try {
        const { job } = await post(`/api/packs/${id}/build`);
        buildBtn.disabled = true;
        poll = setInterval(async () => {
          try {
            const j = await get(`/api/jobs/${job}`);
            status.textContent = t('admin.building', { i: j.i, n: j.total });
            if (j.state !== 'running') { clearInterval(poll); status.textContent = j.state === 'done' ? t('admin.built') : j.errors.join('; '); if (j.state === 'done') setTimeout(() => editor(id), 800); else buildBtn.disabled = false; }
          } catch (e) { clearInterval(poll); fail(e); }
        }, 1500);
      } catch (e) { status.textContent = err(e.code); }
    } }, t('admin.build'));
    mount(body,
      h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => packsTab() }, `← ${t('admin.back')}`), h('span', { class: 'badge soft' }, t(SRC[pack.source])), h('span', {}, t('admin.playable', { p: pack.playable, t: pack.total }))),
      h('h2', {}, meta.name?.[app.lang] || meta.name?.da || id),
      canEdit ? null : h('p', { class: 'muted' }, t('admin.readonly')),
      h('div', { class: 'card white' }, nameIn, h('label', { class: 'choice' }, shared, h('span', {}, t('admin.shared')))),
      h('h2', {}, t('admin.tracks')),
      h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, [t('admin.artist'), t('admin.title2'), t('admin.year'), t('admin.spotify'), t('admin.flag'), canEdit ? '' : null].map((x) => (x === null ? null : h('th', {}, x))))), tbody)),
      canEdit ? h('div', { class: 'card' },
        h('div', { class: 'field' }, h('label', { for: 'imp' }, t('admin.addRows')), importBox, h('div', { class: 'hint', id: 'imp-h' }, t('admin.importHint'))),
        h('button', { class: 'btn alt', type: 'button', onclick: async () => {
          try { const r = await post(`/api/packs/${id}/import`, { text: importBox.value }); tracks = tracks.concat(r.tracks); importBox.value = ''; drawRows(); } catch (e) { fail(e); }
        } }, t('admin.import'))) : null,
      data.validation.warnings?.length ? h('details', {}, h('summary', {}, `${t('admin.warnings')} (${data.validation.warnings.length})`), warnList) : null,
      h('div', { class: 'row' },
        canEdit ? h('button', { class: 'btn gold', type: 'button', onclick: doSave }, t('admin.save')) : null,
        isOwner ? buildBtn : null,
        h('a', { class: 'btn alt', href: `/api/packs/${id}/csv`, download: `${id}.csv` }, t('admin.csv')),
        canEdit && pack.source === 'custom' ? h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (confirm(t('admin.delConfirm'))) { try { await del(`/api/packs/${id}`); packsTab(); } catch (e) { fail(e); } } } }, t('admin.del')) : null),
      isOwner && !app.init.builder ? h('p', { class: 'hint' }, t('admin.noBuilder')) : null,
      status);
  }

  // ---------- Statistik ----------
  async function statsTab() {
    let all = false;
    const show = async () => {
      const s = await get(`/api/stats${all ? '?all=1' : ''}`);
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

  // ---------- Brugere ----------
  async function usersTab() {
    const { users } = await get('/api/admin/users');
    const toggle = async (u) => { try { await post(`/api/admin/users/${u.id}`, { status: u.status === 'active' ? 'pending' : 'active' }); usersTab(); } catch (e) { fail(e); } };
    const remove = async (u) => { if (!confirm(t('admin.delConfirm'))) return; try { await del(`/api/admin/users/${u.id}`); usersTab(); } catch (e) { fail(e); } };
    const label = (u) => (u.role === 'owner' ? t('admin.owner') : u.status === 'active' ? t('admin.active') : t('admin.pending'));
    const row = (u) => h('tr', {},
      h('td', {}, u.email),
      h('td', {}, h('span', { class: 'badge soft' }, label(u))),
      h('td', {}, u.role === 'owner' ? null : h('div', { class: 'row' },
        h('button', { class: 'btn alt', type: 'button', onclick: () => toggle(u) }, u.status === 'active' ? t('admin.suspend') : t('admin.approve')),
        h('button', { class: 'btn danger', type: 'button', onclick: () => remove(u) }, t('admin.del')))));
    mount(body, h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, t('admin.email')), h('th', {}, t('admin.status')), h('th', {}, ''))),
      h('tbody', {}, users.map(row)))));
  }

  // ---------- Indstillinger ----------
  async function settingsTab() {
    const r = await get('/api/admin/settings');
    const s = r.settings;
    const save = async (patch) => { try { await post('/api/admin/settings', patch); toast(t('admin.saved')); } catch (e) { fail(e); } };
    const chk = (k, label) => h('label', { class: 'choice' }, h('input', { type: 'checkbox', checked: s[k], onchange: (e) => save({ [k]: e.target.checked }) }), h('span', {}, label));
    const turn = h('input', { id: 'dt', type: 'number', min: app.init.limits.minTurn, max: app.init.limits.maxTurn, value: s.defaultTurn, onchange: (e) => save({ defaultTurn: Number(e.target.value) }) });
    mount(body, h('div', { class: 'card white' }, chk('registration', t('admin.reg')), chk('allowSeed', t('admin.seed')), chk('allowExplicit', t('admin.explicit')),
      h('div', { class: 'field' }, h('label', { for: 'dt' }, t('admin.defaultTurn')), turn)),
    h('p', { class: 'muted small' }, t('admin.hash', { alg: r.argon ? 'Argon2id' : 'scrypt' })),
    h('p', { class: 'muted small' }, r.builder ? t('admin.builderOn') : t('admin.noBuilder')),
    h('p', { class: 'muted small' }, t('admin.contact', { c: r.contact })));
  }

  draw();
}
