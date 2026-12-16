import { h, mount, toast } from './lib/dom.js';
import { pickLang, setLang, t, lang, LANGS, NAMES } from './lib/i18n.js';
import { get, post } from './lib/api.js';
import { clearTickers } from './lib/ticker.js';

const app = { init: null, guard: null, get lang() { return lang; }, renderChrome: () => {} };
const main = document.getElementById('main');
let cleanups = [];
const cleanup = (fn) => cleanups.push(fn);

function link(href, text, cls) {
  return h('a', { href, 'data-link': '', class: cls || null }, text);
}

let menuOpen = false;
const setMenu = (open) => {
  menuOpen = open;
  const nav = document.getElementById('nav');
  const btn = document.getElementById('menubtn');
  if (!nav || !btn) return;
  nav.classList.toggle('open', open);
  btn.setAttribute('aria-expanded', String(open));
  btn.textContent = open ? t('nav.close') : t('nav.menu');
};

app.renderChrome = () => {
  const u = app.init?.user;
  const sel = h('select', { 'aria-label': t('lang'), onchange: async (e) => { await setLang(e.target.value); app.renderChrome(); route(); } },
    LANGS.map((l) => h('option', { value: l, selected: l === lang }, NAMES[l])));
  mount(document.getElementById('top'),
    h('a', { href: '/', 'data-link': '', class: 'brand', 'aria-label': 'MusicQuiz' }, 'Music', h('b', {}, 'Quiz')),
    h('button', { type: 'button', id: 'menubtn', class: 'menubtn on-navy', 'aria-expanded': 'false', 'aria-controls': 'nav', onclick: () => setMenu(!menuOpen) }, t('nav.menu')),
    h('nav', { id: 'nav', 'aria-label': 'Navigation', class: 'on-navy' },
      link('/host', t('nav.host')), u ? link('/admin', t('nav.admin')) : null, link('/rules', t('nav.rules')), link('/feedback', t('nav.feedback')),
      u ? link('/account', t('nav.account')) : null,
      u ? h('button', { type: 'button', onclick: async () => { await post('/api/logout'); app.init = await get('/api/init'); app.renderChrome(); go('/'); } }, t('nav.logout')) : link('/login', t('nav.login')),
      sel));
  setMenu(false);
  mount(document.getElementById('foot'),
    h('img', { src: '/theme/logo/SAEM_logo_primary.svg', alt: 'SAEM', width: 120 }),
    h('div', {}, t('foot.text')),
    h('div', { class: 'footlinks' }, link('/feedback', t('nav.feedback')), link('/changelog', t('nav.changelog')), h('span', {}, `MusicQuiz ${app.init?.version || ''}`)));
  document.getElementById('skip').textContent = t('skip');
};

const routes = [
  [/^\/$/, () => import('./views/home.js')],
  [/^\/login$/, async () => ({ default: (await import('./views/auth.js')).login })],
  [/^\/setup$/, async () => ({ default: (await import('./views/auth.js')).setup })],
  [/^\/host$/, () => import('./views/host.js')],
  [/^\/admin$/, () => import('./views/admin.js')],
  [/^\/rules$/, () => import('./views/rules.js')],
  [/^\/player$/, () => import('./views/player.js')],
  [/^\/feedback$/, () => import('./views/feedback.js')],
  [/^\/account$/, () => import('./views/account.js')],
  [/^\/changelog$/, () => import('./views/changelog.js')],
  [/^\/j\/([A-Za-z0-9]{6})$/, () => import('./views/team.js'), (m) => ({ code: m[1] })],
];

let navToken = 0;
async function route() {
  const my = ++navToken;
  for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ok */ } }
  clearTickers();
  setMenu(false);
  main.classList.remove('wide');
  const path = location.pathname.replace(/\/+$/, '') || '/';
  if (app.init.needsSetup && path !== '/setup' && !path.startsWith('/j/') && path !== '/player') { history.replaceState(null, '', '/setup'); return route(); }
  const hit = routes.find(([re]) => re.test(path));
  if (!hit) { mount(main, h('h1', {}, '404'), link('/', t('nav.home'), 'btn')); return; }
  try {
    const mod = await hit[1]();
    if (my !== navToken) return;
    const params = hit[2] ? hit[2](hit[0].exec(path)) : {};
    const TITLES = { '/host': 'nav.host', '/admin': 'nav.admin', '/rules': 'nav.rules', '/feedback': 'fb.title', '/account': 'acct.title', '/changelog': 'changelog.title', '/login': 'nav.login' };
    document.title = TITLES[path] ? `${t(TITLES[path])} · MusicQuiz` : 'MusicQuiz';
    await mod.default({ main, app, cleanup, go, params });
    if (my !== navToken) return;
    main.focus({ preventScroll: true });
  } catch (e) {
    console.error(e);
    toast(t('err.generic'));
  }
}

export async function go(path) {
  if (app.guard && !(await app.guard())) return;
  history.pushState(null, '', path);
  route();
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-link]');
  if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
window.addEventListener('popstate', route);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menuOpen) { setMenu(false); document.getElementById('menubtn')?.focus(); } });

(async () => {
  await setLang(pickLang());
  try { app.init = await get('/api/init'); } catch { app.init = { user: null, needsSetup: false, langs: LANGS, limits: { minTurn: 20, maxTurn: 600 }, defaultTurn: 120 }; toast(t('err.network')); }
  app.renderChrome();
  route();
})();
