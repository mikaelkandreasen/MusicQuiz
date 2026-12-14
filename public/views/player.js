import { h, mount } from '../lib/dom.js';
import { t, err } from '../lib/i18n.js';
import { connect } from '../lib/conn.js';
import { createPlayer } from '../lib/audio.js';
import { keepAwake } from '../lib/wake.js';

const KEY = 'mq_pcode';
const store = { get: () => { try { return localStorage.getItem(KEY); } catch { return null; } }, set: (v) => { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch { /* ok */ } } };

// Afspillertelefonen. Siden bliver åben under hele spillet: Spotify-numre åbnes via QR-kode,
// lokale mp3-filer afspilles her, når værten viser nummeret.
export default function player({ main, cleanup }) {
  const q = new URLSearchParams(location.search);
  const e = q.get('e');
  const inApp = /Instagram|FBAN|FBAV|TikTok|Line\//i.test(navigator.userAgent);
  document.title = `${t('player.title')} · MusicQuiz`;
  if (q.get('c')) { store.set(q.get('c').toUpperCase()); history.replaceState(null, '', '/player'); }
  const code = store.get();

  if (e || !code) {
    mount(main, h('h1', {}, t('player.title')),
      h('div', { class: 'verdict bad', role: 'alert' }, t(`player.${['pair', 'expired', 'not_paired', 'rate'].includes(e) ? e : 'pair'}`)),
      inApp ? h('p', { class: 'warn' }, t('player.inapp')) : null);
    return;
  }

  keepAwake(true);
  let online = false;
  let st = { unlocked: false, blocked: false, playing: false, paused: false };
  let hasTrack = false;
  let fatal = null;
  const out = createPlayer((s) => { st = s; draw(); });
  const conn = connect({
    code, role: 'player',
    onStatus: (ok) => { online = ok; draw(); },
    onState: () => {},
    onMsg: (m) => { if (m.t === 'audio') { hasTrack = m.op === 'play'; out.handle(m); draw(); } },
    onError: (m) => { if (m.code === 'not_paired' || m.code === 'no_room' || m.code === 'forbidden') { fatal = m.code; store.set(null); draw(); } },
  });
  cleanup(() => { conn.close(); out.stop(); keepAwake(false); });

  const status = h('div', { role: 'status', class: 'verdict' });
  const body = h('div', { class: 'stack' });
  mount(main, h('h1', {}, t('player.title')), status, body, h('p', { class: 'muted small' }, t('player.spotifyNote')), inApp ? h('p', { class: 'warn' }, t('player.inapp')) : null);

  function draw() {
    if (fatal) {
      status.className = 'verdict bad';
      status.textContent = t(fatal === 'not_paired' ? 'player.not_paired' : 'player.pair');
      mount(body);
      return;
    }
    status.className = `verdict ${online ? 'good' : 'bad'}`;
    status.textContent = online ? t('player.connected') : t('player.disconnected');
    const kids = [];
    if (!st.unlocked) {
      kids.push(h('button', { class: 'btn big gold', type: 'button', onclick: () => out.unlock() }, t('player.tap')));
      if (st.blocked) kids.push(h('p', { class: 'warn', role: 'alert' }, t('player.blocked')));
    } else {
      kids.push(h('p', { class: 'center' }, st.playing ? t('player.playing') : st.paused ? t('player.paused') : hasTrack ? t('player.blocked') : t('player.ready')));
      if (st.playing || st.paused) kids.push(h('button', { class: 'btn big', type: 'button', onclick: () => (st.playing ? out.pause() : out.resume()) }, st.playing ? t('player.pause') : t('player.resume')));
      if (st.blocked) kids.push(h('button', { class: 'btn big gold', type: 'button', onclick: () => out.unlock() }, t('player.tap')));
    }
    mount(body, ...kids);
  }
  draw();
}
