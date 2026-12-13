import { h, mount, announce, toast } from '../lib/dom.js';
import { t, err } from '../lib/i18n.js';
import { post } from '../lib/api.js';
import { connect } from '../lib/conn.js';
import { board } from './board.js';
import { marker } from '../lib/markers.js';
import { clearTickers } from '../lib/ticker.js';
import { keepAwake } from '../lib/wake.js';

const key = (code) => `mq_team_${code}`;
const load = (code) => { try { return JSON.parse(localStorage.getItem(key(code))); } catch { return null; } };
const save = (code, v) => { try { v ? localStorage.setItem(key(code), JSON.stringify(v)) : localStorage.removeItem(key(code)); } catch { /* ok */ } };

export default function team({ main, cleanup, params }) {
  const code = params.code.toUpperCase();
  let conn = null;
  let last = null;
  cleanup(() => { conn?.close(); keepAwake(false); });

  const showJoin = (msgText) => {
    conn?.close(); conn = null;
    const msg = h('div', { class: 'err', role: 'alert' }, msgText || '');
    const name = h('input', { type: 'text', id: 'tn', maxlength: '24', autocomplete: 'nickname', required: true });
    mount(main, h('h1', {}, t('team.join')), h('p', { class: 'muted' }, `${t('home.code')}: ${code}`),
      h('form', { class: 'card white', onsubmit: async (e) => {
        e.preventDefault(); msg.textContent = '';
        try {
          const r = await post(`/api/rooms/${code}/join`, { name: name.value });
          save(code, { token: r.token, name: name.value });
          start();
        } catch (e2) { msg.textContent = t(`team.${e2.code}`) !== `team.${e2.code}` ? t(`team.${e2.code}`) : e2.code === 'no_room' ? t('team.noRoom') : e2.code === 'closed' ? t('team.closed') : err(e2.code); }
      } }, h('div', { class: 'field' }, h('label', { for: 'tn' }, t('team.name')), name), msg, h('button', { class: 'btn big', type: 'submit' }, t('team.joinBtn'))));
    name.focus();
  };

  const render = (st, skew) => {
    clearTickers();
    last = st;
    const me = st.room.teams.find((x) => x.id === st.you.teamId);
    const idx = st.room.teams.findIndex((x) => x.id === st.you.teamId) + 1;
    const head = h('div', { class: 'row' }, marker(idx, me?.name || ''), h('span', { class: 'badge soft' }, code));
    if (st.room.phase === 'lobby') {
      mount(main, h('h1', {}, t('team.joined', { name: me?.name || '' })), h('div', { class: 'card' }, h('p', {}, t('team.wait')), h('ul', {}, st.room.teams.map((x, i) => h('li', {}, marker(i + 1, x.name))))));
      return;
    }
    mount(main, head, ...board(st, (m) => conn.send(m), skew));
    const turnKey = st.game.turn ? `${st.game.turn.teamId}:${st.game.turn.phase}:${st.game.turnNo}` : '';
    if (render.k !== turnKey && st.game.turn?.teamId === st.you.teamId && st.game.turn.phase === 'qr') announce(t('game.yourTurn'));
    render.k = turnKey;
  };

  function start() {
    const saved = load(code);
    if (!saved) return showJoin();
    keepAwake(true);
    mount(main, h('p', {}, t('common.loading')));
    conn = connect({
      code, role: 'team', token: saved.token,
      onState: (st, skew) => render(st, skew),
      onError: (m) => {
        if (m.code === 'bad_token') { save(code, null); showJoin(err('bad_token')); }
        else if (m.code === 'no_room') { save(code, null); mount(main, h('h1', {}, t('team.noRoom')), h('a', { class: 'btn', href: '/', 'data-link': '' }, t('nav.home'))); }
        else if (m.t === 'claim') toast(m.bingo ? t('bingo.won') : t('bingo.wrong'));
        else if (m.t === 'error') toast(err(m.code));
      },
      onStatus: (ok) => { if (!ok && last) toast(t('team.lost')); },
    });
  }
  if (load(code)) start(); else showJoin();
}
