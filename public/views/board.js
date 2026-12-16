// Spilbræt, som både hold-telefoner og solo-værten bruger.
import { h } from '../lib/dom.js';
import { t } from '../lib/i18n.js';
import { marker } from '../lib/markers.js';
import { every, fmt } from '../lib/ticker.js';

const icon = (name) => h('img', { src: `/theme/icons/${name}.svg`, alt: '', width: 28, height: 28 });
const teamIdx = (st, id) => st.room.teams.findIndex((x) => x.id === id) + 1;
const teamName = (st, id) => st.room.teams.find((x) => x.id === id)?.name || '';

export function scoreboard(st) {
  const g = st.game;
  const active = g.turn?.teamId;
  return h('div', { class: 'score', role: 'list', 'aria-label': t('lobby.teams') },
    g.teams.map((tm) => h('div', { class: `card${tm.id === active ? ' active' : ''}`, role: 'listitem' },
      marker(teamIdx(st, tm.id), tm.name),
      h('div', { class: 'n' }, st.game.type === 'timeline' ? t('game.cards', { n: tm.count }) : t('bingo.marked', { n: tm.count })))));
}

export function timerEl(deadline, skew) {
  const el = h('div', { class: 'timer', role: 'timer', 'aria-label': t('game.timeLeft') });
  every(250, () => {
    const left = deadline - (Date.now() + skew);
    el.textContent = fmt(left);
    el.classList.toggle('low', left < 10000);
  });
  return el;
}

function card(c, isNew) {
  return h('li', { class: `tcard${isNew ? ' new' : ''}` }, h('span', { class: 'y' }, c.year), h('span', { class: 'a' }, c.artist), h('span', { class: 's' }, c.title));
}

export function timelineList(cards, { slots = false, placed = null, onPlace, newId = null } = {}) {
  const items = [];
  const slot = (i) => {
    const prev = i > 0 ? cards[i - 1].year : null;
    const next = i < cards.length ? cards[i].year : null;
    const range = `${prev ?? '…'} – ${next ?? '…'}`;
    return h('li', {}, h('button', { class: 'slot', type: 'button', 'aria-pressed': String(placed === i), 'aria-label': `${t('game.place')} (${range})`, onclick: () => onPlace(i) }, placed === i ? h('span', { class: 'tick' }, t('game.placed')) : t('game.place')));
  };
  cards.forEach((c, i) => {
    if (slots) items.push(slot(i));
    items.push(card(c, c.id === newId));
  });
  if (slots) items.push(slot(cards.length));
  return h('ol', { class: 'timeline', 'aria-label': t('game.yourTimeline') }, items);
}

function verdict(st) {
  const r = st.game.turn.result;
  const good = r.correct;
  const msg = good ? t('game.correct') : r.reason === 'timeout' ? `${t('game.timeout')} ${t('game.wrong')}` : t('game.wrong');
  return h('div', { class: 'stack' },
    h('div', { class: `verdict ${good ? 'good' : 'bad'}`, role: 'status' }, icon(good ? 'lys_el_check_stor' : 'lys_el_kryds'), h('span', {}, msg, ' ', good ? t('game.inPlace') : t('game.notPlaced'))),
    h('ol', { class: 'timeline' }, card(r.track, good)));
}

function winnerBox(st) {
  const g = st.game;
  return h('div', { class: 'card winner', role: 'status' },
    h('div', { class: 'hand' }, g.winner ? t('game.winner', { team: teamName(st, g.winner) }) : t('game.draw')),
    h('p', { class: 'muted' }, t('game.finished')));
}

export function timelineBoard(st, send, skew, { hideScore = false } = {}) {
  const g = st.game;
  const me = st.you.teamId;
  const mine = g.teams.find((x) => x.id === me);
  const turn = g.turn;
  const mineActive = turn && turn.teamId === me;
  const out = [];
  if (g.over) out.push(winnerBox(st));
  if (!hideScore) out.push(scoreboard(st));
  if (turn && !g.over) {
    out.push(h('div', { class: 'turnbar on-navy' }, h('div', {}, h('div', { class: 'small' }, mineActive ? t('game.yourTurn') : ''), h('b', {}, marker(teamIdx(st, turn.teamId), t('game.turn', { team: teamName(st, turn.teamId) })))), turn.phase === 'placing' ? timerEl(turn.deadline, skew) : null));
    if (turn.phase === 'qr') out.push(h('p', { class: 'muted' }, t('game.waitScan')));
    if (turn.phase === 'placing') out.push(h('p', {}, mineActive ? t('game.listening') : t('game.waiting', { team: teamName(st, turn.teamId) })));
    if (turn.phase === 'reveal') out.push(verdict(st));
  }
  if (mine) {
    const placing = mineActive && turn.phase === 'placing' && !g.over;
    const newId = turn?.phase === 'reveal' && turn.result.correct && turn.teamId === me ? turn.result.track.id : null;
    out.push(h('h2', {}, t('game.yourTimeline')), h('p', { class: 'small muted' }, `${t('game.oldest')} ↓ ${t('game.newest')} · ${t('game.toWin', { n: g.winCards })}`));
    out.push(timelineList(mine.cards, { slots: placing, placed: turn?.placed ?? null, onPlace: (i) => send({ t: 'place', index: i }), newId }));
    if (placing) out.push(h('button', { class: 'btn big gold', type: 'button', disabled: turn.placed === null, onclick: () => send({ t: 'lock' }) }, t('game.lock')));
  }
  return out;
}

export function bingoBoard(st, send, skew) {
  const g = st.game;
  const out = [];
  if (g.over) out.push(winnerBox(st));
  if (!g.card) return out;
  const cur = g.cur;
  out.push(h('div', { class: 'turnbar on-navy' }, h('b', {}, cur ? t('bingo.playing', { n: g.turnNo }) : ''), h('span', {}, t('bingo.marked', { n: g.card.filter((c) => c.marked).length }))));
  if (cur?.track) out.push(h('div', { class: 'verdict good', role: 'status' }, icon('lys_info'), h('span', {}, `${t('bingo.revealed')}: ${cur.track.artist} – ${cur.track.title} (${cur.track.year})`)));
  else out.push(h('p', { class: 'muted' }, t('bingo.hint')));
  out.push(h('h2', {}, t('bingo.card')));
  out.push(h('div', { class: 'bingo' }, g.card.map((c) => h('button', { class: `cell${c.played && !c.marked ? ' gone' : ''}`, type: 'button', 'aria-pressed': String(c.marked), disabled: g.over, onclick: () => send({ t: 'mark', cell: c.cell }) },
    h('b', {}, c.title), h('span', {}, c.artist), c.marked ? h('span', { class: 'tick', role: 'img', 'aria-label': t('bingo.revealed') }) : null))));
  if (!g.over) out.push(h('button', { class: 'btn big gold pulse', type: 'button', onclick: () => send({ t: 'claim' }) }, t('bingo.claim')));
  out.push(h('div', { class: 'small muted' }, t('game.remaining', { n: g.remaining })));
  return out;
}

export const board = (st, send, skew, opts) => (st.game.type === 'timeline' ? timelineBoard(st, send, skew, opts) : bingoBoard(st, send, skew));
