import { h, mount, toast } from '../lib/dom.js';
import { ask } from '../lib/dialog.js';
import { t, err } from '../lib/i18n.js';
import { ApiError } from '../lib/api.js';

const fail = (e) => toast(e instanceof ApiError ? err(e.code) : t('err.generic'));
const SIDE = 'mq_side';
const readSide = () => { try { const v = localStorage.getItem(SIDE); return v === null ? window.innerWidth < 720 : v === '1'; } catch { return false; } };
const narrow = () => window.innerWidth < 720;
const writeSide = (v) => { try { localStorage.setItem(SIDE, v ? '1' : '0'); } catch { /* ok */ } };

export default async function admin({ main, app, cleanup, go }) {
  if (!app.init.user) { sessionStorage.setItem('mq_after', '/admin'); go('/login'); return; }
  const isOwner = app.init.user.role === 'owner';
  const sections = [
    ['packs', 'admin.packs', true], ['stats', 'admin.stats', true], ['feedback', 'admin.feedback', true],
    ['users', 'admin.users', isOwner], ['logins', 'admin.logins', isOwner], ['privacy', 'admin.privacy', isOwner], ['backup', 'admin.backup', isOwner], ['health', 'admin.health', isOwner], ['settings', 'admin.settings', isOwner], ['log', 'admin.log', isOwner], ['about', 'admin.about', isOwner],
  ].filter((x) => x[2]);
  let tab = location.hash.slice(1).split('/')[0];
  if (!sections.some(([k]) => k === tab)) tab = 'packs';
  let hidden = readSide();
  let token = 0;
  const cleanups = [];
  const ctx = { app, isOwner, fail, go, onLeave: (fn) => cleanups.push(fn), guard: () => true, tabs: null };
  cleanup(() => { app.guard = null; window.onbeforeunload = null; main.classList.remove('wide'); for (const f of cleanups.splice(0)) { try { f(); } catch { /* ok */ } } });
  main.classList.add('wide');

  const outer = h('div', { class: 'admin-body', id: 'admin-body', tabindex: '-1' });
  const head = h('h2', { class: 'sechead' });
  const body = h('div', {});
  mount(outer, head, body);
  const side = h('nav', { class: 'side', id: 'side', 'aria-label': t('side.sections') });
  const toggle = h('button', { type: 'button', class: 'btn alt sidebtn', 'aria-controls': 'side', onclick: () => { hidden = !hidden; writeSide(hidden); paint(); } });
  const shell = h('div', { class: 'shell' }, side, h('div', { class: 'content' }, outer));

  function paint() {
    shell.classList.toggle('collapsed', hidden);
    toggle.setAttribute('aria-expanded', String(!hidden));
    toggle.textContent = hidden ? t('side.show') : t('side.hide');
    mount(side, h('ul', {}, sections.map(([k, label]) => h('li', {}, h('a', { href: `#${k}`, 'aria-current': k === tab ? 'page' : null, onclick: (e) => { e.preventDefault(); if (narrow()) { hidden = true; } show(k); } }, t(label))))));
  }

  // Forlad ikke et ændret felt uden at spørge
  const confirmLeave = async () => (await ctx.guard()) || ask(t('audio.unsaved'));

  async function show(k, arg) {
    if (!(await confirmLeave())) return;
    ctx.guard = () => true; app.guard = null; window.onbeforeunload = null;
    for (const f of cleanups.splice(0)) { try { f(); } catch { /* ok */ } }
    tab = k;
    history.replaceState(null, '', `#${k}${arg ? `/${arg}` : ''}`);
    paint();
    const my = ++token;
    head.textContent = t(sections.find((x) => x[0] === k)[1]);
    mount(body, h('p', {}, t('common.loading')));
    try {
      const mod = await ({
        packs: () => import('./admin-packs.js'), stats: () => import('./admin-system.js'), feedback: () => import('./admin-system.js'), users: () => import('./admin-system.js'),
        backup: () => import('./admin-system.js'), logins: () => import('./admin-security.js'), privacy: () => import('./admin-security.js'), health: () => import('./admin-security.js'), settings: () => import('./admin-system.js'), log: () => import('./admin-system.js'), about: () => import('./admin-system.js'),
      })[k]();
      if (my !== token) return;
      const fn = k === 'packs' ? mod.packsView : mod[`${k}Tab`];
      // body skiftes ud, så sene svar fra en tidligere fane ikke tegner ovenpå
      await fn({ ...ctx, body, arg, show, alive: () => my === token, setDirty: (d) => {
        ctx.guard = () => !d;
        app.guard = d ? () => ask(t('audio.unsaved')) : null;
        window.onbeforeunload = d ? (e) => { e.preventDefault(); e.returnValue = ''; } : null;
      } });
      if (my === token) outer.focus({ preventScroll: true });
    } catch (e) { fail(e); }
  }

  mount(main, h('div', { class: 'row between' }, h('h1', {}, t('admin.title')), toggle), shell);
  paint();
  show(tab, location.hash.split('/')[1]);
}
