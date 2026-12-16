import { h, mount, toast } from '../lib/dom.js';
import { ask } from '../lib/dialog.js';
import { t, err, LANGS, NAMES } from '../lib/i18n.js';
import { get, post, put, del, upload, ApiError } from '../lib/api.js';

const SRC = { bundled: 'admin.sourceBundled', custom: 'admin.sourceCustom', demo: 'admin.sourceDemo' };
const AUDIO_RE = /^[a-f0-9]{24}\.mp3$/;
const fail = (e) => toast(e instanceof ApiError ? err(e.code) : t('err.generic'));
const fmtMB = (b) => (b / 1048576).toFixed(1);

export async function packsView(ctx) {
  const { body, app, isOwner, arg, setDirty, onLeave } = ctx;
  const alive = ctx.alive;
  let poll = null;
  const preview = new Audio();
  preview.preload = 'none';
  onLeave(() => { clearInterval(poll); preview.pause(); preview.removeAttribute('src'); });

  async function list() {
    clearInterval(poll); setDirty(false); history.replaceState(null, '', '#packs');
    const { packs } = await get('/api/packs');
    if (!alive()) return;
    const msg = h('div', { class: 'err', role: 'alert' });
    const idIn = h('input', { id: 'npid', type: 'text', maxlength: '41', autocapitalize: 'none', required: true });
    const nmIn = h('input', { id: 'npname', type: 'text', maxlength: '60', required: true });
    const zipIn = h('input', { id: 'zipin', type: 'file', accept: '.zip,application/zip', onchange: async () => {
      const f = zipIn.files[0]; if (!f) return;
      zipMsg.textContent = t('common.loading');
      try {
        const r = await upload(`/api/packs/import-zip${zipId.value ? `?id=${encodeURIComponent(zipId.value.toLowerCase())}` : ''}`, f);
        toast(t('pack.importOk', { id: r.id, n: r.total ?? r.playable ?? '' }));
        list();
      } catch (e) { zipMsg.textContent = e.code === 'bad_zip' ? err('bad_zip') : err(e.code); zipIn.value = ''; }
    } });
    const zipId = h('input', { id: 'zipid', type: 'text', maxlength: '41', autocapitalize: 'none' });
    const zipMsg = h('div', { class: 'err', role: 'alert' });
    mount(body,
      h('ul', { class: 'plain packlist' }, packs.map((p) => h('li', { class: 'card white packrow' },
        h('div', { class: 'packname' }, h('b', {}, p.name[app.lang] || p.name.da), h('div', { class: 'row tight' }, h('span', { class: 'badge soft' }, t(SRC[p.source])), p.kids ? h('span', { class: 'badge soft' }, t('host.kids')) : null, h('span', { class: 'small muted' }, t('admin.playable', { p: p.playable, t: p.total })))),
        h('button', { class: 'btn alt', type: 'button', onclick: () => editor(p.id) }, p.editable ? t('admin.edit') : t('admin.tracks'))))),
      h('h2', {}, t('admin.newPack')),
      h('form', { class: 'card white', onsubmit: async (e) => {
        e.preventDefault(); msg.textContent = '';
        try { await post('/api/packs', { id: idIn.value, name: nmIn.value }); editor(idIn.value.toLowerCase()); } catch (e2) { msg.textContent = err(e2.code); }
      } }, h('div', { class: 'field' }, h('label', { for: 'npid' }, t('admin.packId')), idIn), h('div', { class: 'field' }, h('label', { for: 'npname' }, t('admin.packName')), nmIn), msg, h('button', { class: 'btn', type: 'submit' }, t('admin.create'))),
      h('details', { class: 'card' }, h('summary', {}, t('pack.importZip')),
        h('div', { class: 'field' }, h('label', { for: 'zipid' }, t('pack.id')), zipId),
        h('div', { class: 'field' }, h('label', { for: 'zipin' }, t('pack.importZip')), zipIn), zipMsg));
    if (!alive()) return;
  }

  async function editor(id) {
    clearInterval(poll);
    mount(body, h('p', {}, t('common.loading')));
    history.replaceState(null, '', `#packs/${id}`);
    let data;
    try { data = await get(`/api/packs/${id}`); } catch (e) { fail(e); return list(); }
    if (!alive()) return;
    const { pack, meta } = data;
    let tracks = data.tracks.map((x) => ({ ...x }));
    const canEdit = pack.editable;
    let dirty = false;
    const mark = () => { if (!dirty) { dirty = true; setDirty(true); dirtyBadge.hidden = false; } };
    const clean = () => { dirty = false; setDirty(false); dirtyBadge.hidden = true; };
    const dirtyBadge = h('span', { class: 'badge warnbadge', hidden: true, role: 'status' }, t('pack.dirty'));
    const names = {};
    const nameIn = LANGS.map((l) => { const i = h('input', { id: `n-${l}`, type: 'text', maxlength: '60', value: meta.name?.[l] || '', disabled: !canEdit, oninput: () => { names[l] = i.value; mark(); } }); names[l] = meta.name?.[l] || ''; return h('div', { class: 'field' }, h('label', { for: `n-${l}` }, `${t('admin.packName')} (${NAMES[l]})`), i); });
    const shared = h('input', { id: 'shared', type: 'checkbox', checked: meta.shared === true, disabled: !canEdit || pack.source !== 'custom', onchange: mark });
    const status = h('div', { role: 'status', class: 'small' });
    const tbody = h('tbody', {});
    let playing = null;
    const playBtns = new Map();
    const togglePlay = (tr) => {
      if (playing === tr.audio && !preview.paused) { preview.pause(); return; }
      playing = tr.audio;
      preview.src = `/api/audio/${tr.audio}`;
      preview.currentTime = 0;
      const start = Number(tr.clip_start) || 0;
      preview.addEventListener('loadedmetadata', () => { if (start > 0) preview.currentTime = start; }, { once: true });
      preview.play().catch(() => toast(t('player.blocked')));
    };
    preview.onplay = preview.onpause = preview.onended = () => { for (const [a, b] of playBtns) b.textContent = a === playing && !preview.paused ? t('audio.stop') : t('audio.play'); };

    const inp = (tr, k, type, label, i, cls) => h('input', { type, class: cls || null, value: tr[k] ?? '', disabled: !canEdit, 'aria-label': `${label} ${i + 1}`, maxlength: k === 'spotify_id' ? '22' : '120', min: type === 'number' ? '0' : null, step: k === 'clip_start' ? '1' : null,
      oninput: (e) => { tr[k] = type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value; mark(); } });
    const drawRows = () => {
      playBtns.clear();
      mount(tbody, tracks.map((tr, i) => {
        const hasAudio = AUDIO_RE.test(tr.audio || '');
        let audioCell = null;
        if (hasAudio) {
          const b = h('button', { class: 'btn alt small', type: 'button', onclick: () => togglePlay(tr) }, t('audio.play'));
          playBtns.set(tr.audio, b);
          audioCell = h('div', { class: 'audiocell' }, h('span', { class: 'badge soft' }, t('audio.local')), b, h('label', { class: 'inl' }, h('span', { class: 'sr-only' }, `${t('audio.start')} ${i + 1}`), inp(tr, 'clip_start', 'number', t('audio.start'), i, 'yr')), h('span', { class: 'hint' }, t('audio.start')));
        }
        return h('tr', { class: tr.year ? '' : 'noyear' },
          h('td', { 'data-l': t('admin.artist') }, inp(tr, 'artist', 'text', t('admin.artist'), i)), h('td', { 'data-l': t('admin.title2') }, inp(tr, 'title', 'text', t('admin.title2'), i)),
          h('td', { 'data-l': t('admin.year') }, inp(tr, 'year', 'number', t('admin.year'), i, 'yr'), tr.year ? null : h('div', { class: 'warn small' }, t('audio.yearMissing'))),
          h('td', { 'data-l': hasAudio ? t('audio.file') : t('admin.spotify') }, hasAudio ? null : inp(tr, 'spotify_id', 'text', t('admin.spotify'), i), audioCell),
          h('td', { class: tr.flag ? 'warn' : 'flagcell', 'data-l': t('admin.flag') }, tr.flag || ''),
          canEdit ? h('td', { class: 'actcell' }, h('button', { class: 'btn alt', type: 'button', onclick: () => { tracks.splice(i, 1); mark(); drawRows(); } }, t('admin.removeRow'))) : null);
      }));
    };
    drawRows();

    // ---- mp3-upload ----
    const upMsg = h('div', { role: 'status', class: 'small' });
    const fileIn = h('input', { id: 'mp3in', type: 'file', accept: 'audio/mpeg,.mp3', multiple: true, class: 'sr-only', onchange: () => addFiles([...fileIn.files]) });
    const drop = h('label', { class: 'drop', for: 'mp3in' }, h('b', {}, t('audio.drop')), h('span', { class: 'hint' }, t('audio.hint')));
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
    drop.addEventListener('drop', (e) => addFiles([...(e.dataTransfer?.files || [])]));
    async function addFiles(files) {
      files = files.filter((f) => /\.mp3$/i.test(f.name) || f.type === 'audio/mpeg');
      if (!files.length) { upMsg.textContent = err('not_mp3'); return; }
      let added = 0;
      for (let i = 0; i < files.length; i++) {
        upMsg.textContent = t('audio.uploading', { i: i + 1, n: files.length });
        try {
          const r = await upload(`/api/packs/${id}/audio`, files[i]);
          if (tracks.some((x) => x.audio === r.audio)) continue;
          tracks.push({ artist: r.tags?.artist || '', title: r.tags?.title || r.filename || '', year: r.tags?.year || null, spotify_id: '', audio: r.audio, clip_start: 0 });
          added++;
        } catch (e) { upMsg.textContent = `${files[i].name}: ${err(e.code)}`; fileIn.value = ''; if (added) { mark(); drawRows(); } return; }
      }
      fileIn.value = '';
      if (added) { mark(); drawRows(); }
      upMsg.textContent = t('audio.done', { n: added });
    }

    const warnList = h('ul', { class: 'small' }, (data.validation.warnings || []).slice(0, 15).map((w) => h('li', {}, w)));
    const importBox = h('textarea', { id: 'imp', 'aria-describedby': 'imp-h' });
    const doSave = async () => {
      status.textContent = '';
      try {
        const r = await put(`/api/packs/${id}`, { name: names, description: meta.description, shared: shared.checked, tracks });
        status.textContent = `${t('admin.saved')} ${t('admin.playable', { p: r.validation.playable, t: r.validation.total })}`;
        clean();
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
    const back = async () => { if (dirty && !(await ask(t('audio.unsaved')))) return; list(); };
    const audioCount = tracks.filter((x) => AUDIO_RE.test(x.audio || '')).length;
    mount(body,
      h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: back }, `← ${t('admin.back')}`), h('span', { class: 'badge soft' }, t(SRC[pack.source])), h('span', {}, t('admin.playable', { p: pack.playable, t: pack.total })), audioCount ? h('span', { class: 'muted small' }, t('host.audioCount', { n: audioCount })) : null, dirtyBadge),
      h('h2', {}, meta.name?.[app.lang] || meta.name?.da || id),
      canEdit ? null : h('p', { class: 'muted' }, t('admin.readonly')),
      h('div', { class: 'card white' }, nameIn, h('label', { class: 'choice' }, shared, h('span', {}, t('admin.shared')))),
      canEdit ? h('section', { 'aria-labelledby': 'audio-h' }, h('h2', { id: 'audio-h' }, t('audio.title')), fileIn, drop, upMsg) : null,
      h('h2', {}, t('admin.tracks')),
      h('div', { class: 'scroll' }, h('table', { class: 'tracks' }, h('thead', {}, h('tr', {}, [t('admin.artist'), t('admin.title2'), t('admin.year'), `${t('admin.spotify')} / ${t('audio.file')}`, t('admin.flag'), canEdit ? '' : null].map((x) => (x === null ? null : h('th', {}, x))))), tbody)),
      canEdit ? h('details', { class: 'card' }, h('summary', {}, t('admin.addRows')),
        h('div', { class: 'field' }, h('label', { for: 'imp' }, t('admin.addRows')), importBox, h('div', { class: 'hint', id: 'imp-h' }, t('admin.importHint'))),
        h('button', { class: 'btn alt', type: 'button', onclick: async () => {
          try { const r = await post(`/api/packs/${id}/import`, { text: importBox.value }); tracks = tracks.concat(r.tracks); importBox.value = ''; mark(); drawRows(); } catch (e) { fail(e); }
        } }, t('admin.import'))) : null,
      data.validation.warnings?.length ? h('details', {}, h('summary', {}, `${t('admin.warnings')} (${data.validation.warnings.length})`), warnList) : null,
      h('div', { class: 'row' },
        canEdit ? h('button', { class: 'btn gold', type: 'button', onclick: doSave }, t('admin.save')) : null,
        isOwner ? buildBtn : null,
        h('a', { class: 'btn alt', href: `/api/packs/${id}/csv`, download: `${id}.csv` }, t('admin.csv')),
        h('a', { class: 'btn alt', href: `/api/packs/${id}/zip`, download: `${id}.zip` }, t('pack.zip')),
        canEdit && pack.source === 'custom' ? h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await ask(t('admin.delConfirm'), { danger: true, okLabel: t('admin.del') })) { try { clean(); await del(`/api/packs/${id}`); list(); } catch (e) { fail(e); } } } }, t('admin.del')) : null),
      isOwner && !app.init.builder ? h('p', { class: 'hint' }, t('admin.noBuilder')) : null,
      status);
  }

  if (arg && /^[a-z0-9][a-z0-9-]{1,40}$/.test(arg)) await editor(arg); else await list();
}
