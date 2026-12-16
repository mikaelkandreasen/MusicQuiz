import { h, mount, svgFrom, toast, announce } from '../lib/dom.js';
import { ask } from '../lib/dialog.js';
import { t, err } from '../lib/i18n.js';
import { get, post, del, ApiError } from '../lib/api.js';
import { createPlayer } from '../lib/audio.js';
import { connect } from '../lib/conn.js';
import { board, scoreboard } from './board.js';
import { marker } from '../lib/markers.js';
import { clearTickers } from '../lib/ticker.js';
import { keepAwake } from '../lib/wake.js';

const KEY = 'mq_room';
const getRoom = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
const setRoom = (c) => { try { c ? sessionStorage.setItem(KEY, c) : sessionStorage.removeItem(KEY); } catch { /* ok */ } };
const qrBox = (svg, big) => h('div', { class: `qr${big ? ' big' : ''}` }, svgFrom(svg));

function radio(name, value, title, desc, checked) {
  return h('label', { class: 'choice' }, h('input', { type: 'radio', name, value, checked }), h('span', {}, h('b', {}, title), h('span', { class: 'hint' }, desc)));
}

const LAST = 'mq_last';
const readLast = () => { try { return JSON.parse(localStorage.getItem(LAST)) || {}; } catch { return {}; } };
const writeLast = (v) => { try { localStorage.setItem(LAST, JSON.stringify(v)); } catch { /* ok */ } };

async function configForm({ main, app, enter, onUnlock }) {
  mount(main, h('p', {}, t('common.loading')));
  const [{ packs }, mine] = await Promise.all([get('/api/packs'), get('/api/rooms/mine').catch(() => ({ rooms: [] }))]);
  const last = readLast();
  const msg = h('div', { class: 'err', role: 'alert' });
  const live = h('p', { class: 'small', role: 'status' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    const v = values();
    if (!v.packs.length) { msg.textContent = t('host.noPack'); return; }
    try {
      onUnlock?.();
      const r = await post('/api/rooms', { type: v.type, packs: v.packs, solo: v.who === 'solo', mode: v.mode, turnSeconds: v.turn });
      writeLast(v);
      enter(r.code);
    } catch (e2) {
      if (e2.code === 'few_tracks') msg.textContent = t('host.notEnough', { n: e2.data?.have ?? 0, need: e2.data?.need ?? '?' });
      else msg.textContent = err(e2.code);
    }
  } },
  h('fieldset', {}, h('legend', {}, t('host.type')),
    radio('type', 'timeline', t('host.timeline'), t('host.timelineD'), (last.type || 'timeline') === 'timeline'), radio('type', 'bingo', t('host.bingo'), t('host.bingoD'), last.type === 'bingo')),
  h('fieldset', {}, h('legend', {}, t('host.who')),
    radio('who', 'teams', t('host.teams'), t('host.teamsD'), last.who !== 'solo'), radio('who', 'solo', t('host.solo'), t('host.soloD'), last.who === 'solo')),
  h('fieldset', {}, h('legend', {}, t('host.mode')),
    radio('mode', 'scan', t('host.scan'), t('host.scanD'), last.mode !== 'direct'), radio('mode', 'direct', t('host.direct'), t('host.directD'), last.mode === 'direct')),
  h('div', { class: 'field' }, h('label', { for: 'turn' }, t('host.turn')), h('input', { id: 'turn', name: 'turn', type: 'number', min: app.init.limits.minTurn, max: app.init.limits.maxTurn, step: '10', value: last.turn || app.init.defaultTurn })),
  h('fieldset', {}, h('legend', {}, t('host.packs')),
    packs.map((p) => h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'pack', value: p.id, disabled: p.playable === 0, checked: p.playable > 0 && (last.packs || []).includes(p.id) }),
      h('span', {}, h('b', {}, p.name[app.lang] || p.name.da), h('span', { class: 'hint' }, t('host.tracks', { n: p.playable }), p.kids ? ` · ${t('host.kids')}` : '')))),
    packs.every((p) => p.playable === 0) ? h('p', { class: 'warn' }, t('host.noPlayable')) : null),
  live, msg, h('button', { class: 'btn big gold', type: 'submit' }, t('host.create')));

  function values() {
    const fd = new FormData(form);
    return { type: fd.get('type'), who: fd.get('who'), mode: fd.get('mode'), turn: Number(fd.get('turn')), packs: fd.getAll('pack') };
  }
  // Levende tjek: er der nok spilbare numre til det valgte spil? (pakker kan overlappe, så tallet er et øvre skøn)
  function check() {
    const v = values();
    const sum = packs.filter((p) => v.packs.includes(p.id)).reduce((n, p) => n + p.playable, 0);
    const need = app.init.need?.[v.type]?.[v.who === 'solo' ? 0 : 1];
    if (!v.packs.length || need == null) { live.textContent = ''; return; }
    live.className = `small ${sum >= need ? 'muted' : 'warn'}`;
    live.textContent = sum >= need ? t('host.liveOk', { n: sum }) : t('host.live', { n: sum, need });
  }
  form.addEventListener('change', check);
  check();

  const running = mine.rooms.filter((r) => r.phase !== 'over' || r.mine);
  const resume = running.length ? h('section', { class: 'card', 'aria-labelledby': 'resume-h' }, h('h2', { id: 'resume-h' }, t('host.resume')),
    h('ul', { class: 'stack plain' }, running.map((r) => h('li', { class: 'row' }, h('span', { class: 'badge' }, r.code), h('span', { class: 'small' }, `${t(r.type === 'bingo' ? 'host.bingo' : 'host.timeline')} · ${t(`host.phase.${r.phase}`)}`),
      h('button', { class: 'btn gold', type: 'button', onclick: () => enter(r.code) }, t('host.resumeBtn')),
      h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (!(await ask(t('host.closeConfirm', { code: r.code }), { danger: true, okLabel: t('host.close') }))) return; try { await del(`/api/rooms/${r.code}`); configForm({ main, app, enter, onUnlock }); } catch (e) { toast(err(e.code)); } } }, t('host.close')))))) : null;
  mount(main, h('h1', {}, t('host.title')), resume, h('h2', {}, t('host.new')), h('div', { class: 'card white' }, form));
}

const PANEL = 'mq_panel';
const readPanel = () => { try { const v = localStorage.getItem(PANEL); return v === null ? window.innerWidth >= 900 : v === '1'; } catch { return false; } };
const writePanel = (v) => { try { localStorage.setItem(PANEL, v ? '1' : '0'); } catch { /* ok */ } };

export default async function host({ main, app, cleanup, go }) {
  if (!app.init.user) { sessionStorage.setItem('mq_after', '/host'); go('/login'); return; }
  let conn = null;
  let last = null;
  let panelOpen = readPanel();
  let ps = { unlocked: false, playing: false, paused: false };
  // Lyd på denne enhed bruges kun i "én telefon"-tilstand (direct)
  const out = createPlayer((s) => { ps = s; if (last && last.room.mode === 'direct') render(last, skewNow); });
  let skewNow = 0;
  cleanup(() => { conn?.close(); out.stop(); keepAwake(false); });
  const enter = (code) => { setRoom(code); run(code); };
  const leave = () => { conn?.close(); conn = null; out.stop(); last = null; setRoom(null); keepAwake(false); clearTickers(); configForm({ main, app, enter, onUnlock: () => out.unlock() }); };
  const send = (m) => conn?.send(m);

  function teamsBlock(st) {
    const r = st.room;
    const out2 = [];
    if (!r.solo) {
      out2.push(h('div', { class: 'center' },
        h('div', { class: 'small muted' }, t('lobby.code')), h('div', { class: 'code', 'aria-label': r.code.split('').join(' ') }, r.code),
        st.host.joinQr ? qrBox(st.host.joinQr) : null,
        h('p', { class: 'small' }, t('lobby.scanToJoin')), h('p', { class: 'small breakall' }, st.host.joinUrl)));
      out2.push(h('h3', {}, t('lobby.teams')),
        r.teams.length ? h('ul', { class: 'stack plain' }, r.teams.map((tm, i) => h('li', { class: 'row' }, marker(i + 1, tm.name), h('span', { class: 'badge soft' }, tm.online ? t('lobby.online') : t('lobby.offline')), h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'kick', teamId: tm.id }) }, t('lobby.kick'))))) : h('p', { class: 'muted' }, t('lobby.none')));
    }
    return out2;
  }

  function playerBlock(st) {
    const r = st.room;
    if (r.mode === 'direct') {
      return [h('p', { class: 'muted' }, t('lobby.directInfo')),
        ps.unlocked ? h('p', { class: 'small' }, t('host.audioReady')) : h('button', { class: 'btn alt', type: 'button', onclick: () => out.unlock() }, t('host.audioEnable'))];
    }
    const kids = [];
    if (st.host.pairQr) kids.push(h('p', {}, t('lobby.pairHelp')), qrBox(st.host.pairQr));
    else kids.push(h('div', { class: 'row' }, h('span', { class: 'verdict good' }, t('lobby.paired')), h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'pair_reset' }) }, t('lobby.repair'))));
    if (st.host.hasAudio) kids.push(h('p', { class: `small ${st.host.players ? '' : 'warn'}` }, st.host.players ? t('host.playerOnline') : t('host.playerOffline')));
    return kids;
  }

  function lobby(st) {
    const solo = st.room.solo;
    const blocks = [h('h1', {}, solo ? t('lobby.soloReady') : t('lobby.join'))];
    if (!solo) blocks.push(...teamsBlock(st).map((x) => (x.classList?.contains('center') ? h('div', { class: 'card center' }, ...x.childNodes) : x)));
    blocks.push(h('div', { class: 'card' }, h('h2', {}, t('host.panelPlayer')), ...playerBlock(st)));
    const ready = solo || st.room.teams.length > 0;
    blocks.push(h('button', { class: 'btn big gold', type: 'button', disabled: !ready, onclick: () => { if (st.room.mode === 'direct' && st.host.hasAudio) out.unlock(); send({ t: 'start' }); } }, t('lobby.start')), ready ? null : h('p', { class: 'muted' }, t('lobby.needTeams')));
    return blocks;
  }

  // Skjulbart spilpanel: hold, afspillertelefon, info
  function panel(st) {
    const r = st.room;
    const sections = [];
    if (!r.solo) sections.push(h('details', { open: true }, h('summary', {}, t('host.panelTeams')), ...teamsBlock(st)));
    sections.push(h('details', { open: !st.host.paired && r.mode === 'scan' }, h('summary', {}, t('host.panelPlayer')), ...playerBlock(st)));
    sections.push(h('details', {}, h('summary', {}, t('host.panelGame')), h('p', { class: 'small' }, `${t(r.type === 'bingo' ? 'host.bingo' : 'host.timeline')} · ${r.solo ? t('host.solo') : t('host.teams')} · ${r.code}`),
      h('p', { class: 'small muted' }, t('game.remaining', { n: st.game.remaining })), null));
    return h('aside', { class: 'gpanel', id: 'gpanel', 'aria-label': t('host.panel'), hidden: !panelOpen }, sections);
  }

  function controls(st) {
    const g = st.game;
    const out2 = [];
    const trackQr = st.host.trackQr;
    const isAudio = st.host.audio;
    const direct = st.room.mode === 'direct';
    const needPair = st.room.mode === 'scan' && !st.host.paired;
    if (needPair && !g.over && !isAudio) out2.push(h('p', { class: 'warn', role: 'status' }, t('game.pairedNo')));
    const again = isAudio ? t('host.audioAgain') : t('game.qrAgain');
    const how = () => {
      if (!isAudio) return [h('p', {}, h('b', {}, t('game.scanQr'))), trackQr ? qrBox(trackQr, true) : null];
      if (direct) return [h('p', {}, h('b', {}, t('host.audioHere'))), ps.unlocked ? h('div', { class: 'row center' }, h('button', { class: 'btn alt', type: 'button', onclick: () => (ps.playing ? out.pause() : out.resume()) }, ps.playing ? t('host.audioPause') : t('host.audioResume'))) : h('button', { class: 'btn alt', type: 'button', onclick: () => out.unlock() }, t('host.audioEnable'))];
      return [h('p', { class: st.host.players ? '' : 'warn' }, h('b', {}, st.host.players ? t('host.audioPlaying') : t('host.needPlayer')))];
    };
    if (g.type === 'timeline') {
      const turn = g.turn;
      if (!turn || g.over) return out2;
      if (turn.phase === 'qr') {
        out2.push(h('div', { class: 'card center' }, ...how(), h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'qr' }) }, again), h('button', { class: 'btn gold', type: 'button', onclick: () => send({ t: 'begin' }) }, t('game.startTime')))));
      } else if (turn.phase === 'placing') {
        out2.push(h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'qr' }) }, again)));
        if (!isAudio && trackQr && st.room.mode === 'scan') out2.push(h('details', {}, h('summary', {}, t('game.qrAgain')), qrBox(trackQr)));
      } else if (turn.phase === 'reveal') {
        out2.push(h('p', { class: 'muted' }, t('game.pauseHint')), h('button', { class: 'btn big gold', type: 'button', onclick: () => send({ t: 'next' }) }, t('game.next')));
      }
    } else {
      const cur = g.cur;
      if (g.over || !cur) return out2;
      if (cur.phase === 'playing') {
        out2.push(h('div', { class: 'card center' }, ...how(), h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'qr' }) }, again), h('button', { class: 'btn gold', type: 'button', onclick: () => send({ t: 'reveal' }) }, t('bingo.reveal')))));
      } else {
        out2.push(h('p', { class: 'muted' }, t('game.pauseHint')), h('button', { class: 'btn big gold', type: 'button', onclick: () => send({ t: 'next' }) }, t('bingo.next')));
      }
    }
    return out2;
  }

  function render(st, skew) {
    clearTickers();
    last = st;
    skewNow = skew;
    document.title = `${st.room.code} · MusicQuiz`;
    if (st.room.phase === 'lobby') { mount(main, ...lobby(st)); return; }
    const g = st.game;
    const parts = [];
    const tog = h('button', { type: 'button', class: 'btn alt small arrow', 'aria-expanded': String(panelOpen), 'aria-controls': 'gpanel', onclick: () => { panelOpen = !panelOpen; writePanel(panelOpen); render(last, skewNow); } }, t('host.panel'));
    parts.push(h('div', { class: 'row between' }, h('div', { class: 'row' }, h('span', { class: 'badge' }, st.room.code), h('span', { class: 'small muted' }, t('game.remaining', { n: g.remaining }))), tog));
    parts.push(...controls(st));
    if (st.room.solo) parts.push(...board(st, send, skew));
    else if (g.type === 'timeline') {
      parts.push(...board(st, send, skew));
      const active = g.turn && g.teams.find((x) => x.id === g.turn.teamId);
      if (active && g.turn.phase !== 'reveal') parts.push(h('h2', {}, t('game.teamTimeline', { team: active.name })), h('ol', { class: 'timeline' }, active.cards.map((c) => h('li', { class: 'tcard' }, h('span', { class: 'y' }, c.year), h('span', { class: 'a' }, c.artist), h('span', { class: 's' }, c.title)))));
    } else {
      parts.push(scoreboard(st));
      if (g.cur?.track) parts.push(h('div', { class: 'verdict good', role: 'status' }, `${t('bingo.revealed')}: ${g.cur.track.artist} – ${g.cur.track.title} (${g.cur.track.year})`));
      else parts.push(h('p', {}, t('bingo.playing', { n: g.turnNo })));
      if (g.over) parts.push(h('div', { class: 'card winner' }, h('div', { class: 'hand' }, g.winner ? t('game.winner', { team: st.room.teams.find((x) => x.id === g.winner)?.name }) : t('game.draw'))));
    }
    if (g.over) {
      parts.push(h('div', { class: 'card' }, h('p', {}, h('b', {}, t('fb.prompt'))), h('a', { class: 'btn alt', href: `/feedback?kind=praise&game=${g.type}&from=host`, 'data-link': '' }, t('fb.promptBtn'))));
      parts.push(h('div', { class: 'row' }, h('button', { class: 'btn gold', type: 'button', onclick: leave }, t('game.newGame')), h('a', { class: 'btn alt', href: '/admin#stats', 'data-link': '' }, t('stats.title'))));
    } else parts.push(h('button', { class: 'btn danger', type: 'button', onclick: async () => { if (await ask(t('game.endConfirm'), { danger: true, okLabel: t('game.end') })) send({ t: 'end' }); } }, t('game.end')));
    mount(main, h('div', { class: `gamegrid${panelOpen ? ' withpanel' : ''}` }, h('div', { class: 'gmain' }, ...parts), panel(st)));
    main.classList.toggle('wide', panelOpen);
    const key = g.turn ? `${g.turn.teamId}:${g.turn.phase}` : g.cur ? g.cur.phase : '';
    if (render.k !== key && (g.turn?.phase === 'reveal' || g.cur?.phase === 'reveal')) announce(g.turn?.result?.correct ? t('game.correct') : '');
    render.k = key;
  }

  function run(code) {
    keepAwake(true);
    mount(main, h('p', {}, t('common.loading')));
    conn?.close();
    conn = connect({
      code, role: 'host',
      onState: (st, skew) => render(st, skew),
      onMsg: (m) => { if (m.t === 'audio') out.handle(m); },
      onError: (m) => {
        if (m.code === 'no_room' || m.code === 'forbidden') { leave(); return; }
        if (m.code === 'few_tracks') toast(`${err('few_tracks')} (${m.have ?? 0})`);
        else if (m.t === 'error') toast(err(m.code));
      },
      onStatus: (ok) => { if (!ok && last) toast(t('team.lost')); },
    });
  }
  cleanup(() => { main.classList.remove('wide'); });

  const existing = getRoom();
  if (existing) run(existing);
  else await configForm({ main, app, enter, onUnlock: () => out.unlock() }).catch((e) => { if (e instanceof ApiError && e.status === 401) { app.init.user = null; go('/login'); } else toast(err(e.code)); });
}
