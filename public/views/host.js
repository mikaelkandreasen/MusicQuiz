import { h, mount, svgFrom, toast, announce } from '../lib/dom.js';
import { t, err } from '../lib/i18n.js';
import { get, post, ApiError } from '../lib/api.js';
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

async function configForm({ main, app, enter }) {
  mount(main, h('p', {}, t('common.loading')));
  const { packs } = await get('/api/packs');
  const msg = h('div', { class: 'err', role: 'alert' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    const fd = new FormData(form);
    const ids = fd.getAll('pack');
    if (!ids.length) { msg.textContent = t('host.noPack'); return; }
    try {
      const r = await post('/api/rooms', { type: fd.get('type'), packs: ids, solo: fd.get('who') === 'solo', mode: fd.get('mode'), turnSeconds: Number(fd.get('turn')) });
      enter(r.code);
    } catch (e2) {
      if (e2.code === 'few_tracks') msg.textContent = t('host.notEnough', { n: e2.data?.have ?? 0, need: e2.data?.need ?? '?' });
      else msg.textContent = err(e2.code);
    }
  } },
  h('fieldset', {}, h('legend', {}, t('host.type')),
    radio('type', 'timeline', t('host.timeline'), t('host.timelineD'), true), radio('type', 'bingo', t('host.bingo'), t('host.bingoD'))),
  h('fieldset', {}, h('legend', {}, t('host.who')),
    radio('who', 'teams', t('host.teams'), t('host.teamsD'), true), radio('who', 'solo', t('host.solo'), t('host.soloD'))),
  h('fieldset', {}, h('legend', {}, t('host.mode')),
    radio('mode', 'scan', t('host.scan'), t('host.scanD'), true), radio('mode', 'direct', t('host.direct'), t('host.directD'))),
  h('div', { class: 'field' }, h('label', { for: 'turn' }, t('host.turn')), h('input', { id: 'turn', name: 'turn', type: 'number', min: app.init.limits.minTurn, max: app.init.limits.maxTurn, step: '10', value: app.init.defaultTurn })),
  h('fieldset', {}, h('legend', {}, t('host.packs')),
    packs.map((p) => h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'pack', value: p.id, disabled: p.playable === 0 }),
      h('span', {}, h('b', {}, p.name[app.lang] || p.name.da), h('span', { class: 'hint' }, t('host.tracks', { n: p.playable }), p.kids ? ` · ${t('host.kids')}` : '')))),
    packs.every((p) => p.playable === 0) ? h('p', { class: 'warn' }, t('host.noPlayable')) : null),
  msg, h('button', { class: 'btn big gold', type: 'submit' }, t('host.create')));
  mount(main, h('h1', {}, t('host.title')), h('div', { class: 'card white' }, form));
}

export default async function host({ main, app, cleanup, go }) {
  if (!app.init.user) { sessionStorage.setItem('mq_after', '/host'); go('/login'); return; }
  let conn = null;
  let last = null;
  cleanup(() => { conn?.close(); keepAwake(false); });
  const enter = (code) => { setRoom(code); run(code); };
  const leave = () => { conn?.close(); conn = null; setRoom(null); keepAwake(false); clearTickers(); configForm({ main, app, enter }); };
  const send = (m) => conn?.send(m);

  function lobby(st) {
    const r = st.room;
    const solo = r.solo;
    const hostInfo = st.host;
    const blocks = [h('h1', {}, solo ? t('lobby.soloReady') : t('lobby.join'))];
    if (!solo) {
      blocks.push(h('div', { class: 'card center' },
        h('div', { class: 'small muted' }, t('lobby.code')), h('div', { class: 'code', 'aria-label': r.code.split('').join(' ') }, r.code),
        hostInfo.joinQr ? qrBox(hostInfo.joinQr) : null,
        h('p', { class: 'small' }, t('lobby.scanToJoin')), h('p', { class: 'small' }, hostInfo.joinUrl)));
      blocks.push(h('h2', {}, t('lobby.teams')),
        r.teams.length ? h('ul', { class: 'stack' }, r.teams.map((tm, i) => h('li', { class: 'row' }, marker(i + 1, tm.name), h('span', { class: 'badge soft' }, tm.online ? t('lobby.online') : t('lobby.offline')), h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'kick', teamId: tm.id }) }, t('lobby.kick'))))) : h('p', { class: 'muted' }, t('lobby.none')));
    }
    if (r.mode === 'scan') blocks.push(pairBlock(st));
    else blocks.push(h('p', { class: 'muted' }, t('lobby.directInfo')));
    const ready = solo || r.teams.length > 0;
    blocks.push(h('button', { class: 'btn big gold', type: 'button', disabled: !ready, onclick: () => send({ t: 'start' }) }, t('lobby.start')), ready ? null : h('p', { class: 'muted' }, t('lobby.needTeams')));
    return blocks;
  }

  function pairBlock(st) {
    if (st.host.pairQr) return h('div', { class: 'card center' }, h('h2', {}, t('lobby.pair')), h('p', {}, t('lobby.pairHelp')), qrBox(st.host.pairQr));
    return h('div', { class: 'row' }, h('span', { class: 'verdict good' }, t('lobby.paired')), h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'pair_reset' }) }, t('lobby.repair')));
  }

  function controls(st) {
    const g = st.game;
    const out = [];
    const trackQr = st.host.trackQr;
    const needPair = st.room.mode === 'scan' && !st.host.paired;
    if (needPair && !g.over) out.push(h('details', { class: 'card' }, h('summary', { class: 'warn' }, t('game.pairedNo')), pairBlock(st)));
    if (g.type === 'timeline') {
      const turn = g.turn;
      if (!turn || g.over) return out;
      if (turn.phase === 'qr') {
        out.push(h('div', { class: 'card center' }, h('p', {}, h('b', {}, t('game.scanQr'))), trackQr ? qrBox(trackQr, true) : null,
          h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'qr' }) }, t('game.qrAgain')), h('button', { class: 'btn gold', type: 'button', onclick: () => send({ t: 'begin' }) }, t('game.startTime')))));
      } else if (turn.phase === 'placing') {
        out.push(h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'qr' }) }, t('game.qrAgain'))));
        if (trackQr && st.room.mode === 'scan') out.push(h('details', {}, h('summary', {}, t('game.qrAgain')), qrBox(trackQr)));
      } else if (turn.phase === 'reveal') {
        out.push(h('p', { class: 'muted' }, t('game.pauseHint')), h('button', { class: 'btn big gold', type: 'button', onclick: () => send({ t: 'next' }) }, t('game.next')));
      }
    } else {
      const cur = g.cur;
      if (g.over || !cur) return out;
      if (cur.phase === 'playing') {
        out.push(h('div', { class: 'card center' }, h('p', {}, h('b', {}, t('game.scanQr'))), trackQr ? qrBox(trackQr, true) : null,
          h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => send({ t: 'qr' }) }, t('game.qrAgain')), h('button', { class: 'btn gold', type: 'button', onclick: () => send({ t: 'reveal' }) }, t('bingo.reveal')))));
      } else {
        out.push(h('p', { class: 'muted' }, t('game.pauseHint')), h('button', { class: 'btn big gold', type: 'button', onclick: () => send({ t: 'next' }) }, t('bingo.next')));
      }
    }
    return out;
  }

  function render(st, skew) {
    clearTickers();
    last = st;
    if (st.room.phase === 'lobby') { mount(main, ...lobby(st)); return; }
    const g = st.game;
    const parts = [];
    parts.push(h('div', { class: 'row' }, h('span', { class: 'badge' }, st.room.code), h('span', { class: 'small muted' }, t('game.remaining', { n: g.remaining }))));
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
    if (g.over) parts.push(h('div', { class: 'row' }, h('button', { class: 'btn gold', type: 'button', onclick: leave }, t('game.newGame')), h('a', { class: 'btn alt', href: '/admin#stats', 'data-link': '' }, t('stats.title'))));
    else parts.push(h('button', { class: 'btn danger', type: 'button', onclick: () => { if (confirm(t('game.endConfirm'))) send({ t: 'end' }); } }, t('game.end')));
    mount(main, ...parts);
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
      onError: (m) => {
        if (m.code === 'no_room' || m.code === 'forbidden') { leave(); return; }
        if (m.code === 'few_tracks') toast(`${err('few_tracks')} (${m.have ?? 0})`);
        else if (m.t === 'error') toast(err(m.code));
      },
      onStatus: (ok) => { if (!ok && last) toast(t('team.lost')); },
    });
  }

  const existing = getRoom();
  if (existing) run(existing);
  else await configForm({ main, app, enter }).catch((e) => { if (e instanceof ApiError && e.status === 401) { app.init.user = null; go('/login'); } else toast(err(e.code)); });
}
