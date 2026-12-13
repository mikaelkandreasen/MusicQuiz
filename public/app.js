import { h, mount, toast } from './lib/dom.js';
import { pickLang, setLang, t, lang, LANGS, NAMES } from './lib/i18n.js';
import { get, post } from './lib/api.js';
import { clearTickers } from './lib/ticker.js';

const app = { init: null, get lang() { return lang; }, renderChrome: () => {} };
const main = document.getElementById('main');
let cleanups = [];
const cleanup = (fn) => cleanups.push(fn);

function link(href, text, cls) {
  return h('a', { href, 'data-link': '', class: cls || null }, text);
}

app.renderChrome = () => {
  const u = app.init?.user;
  const sel = h('select', { 'aria-label': t('lang'), onchange: async (e) => { await setLang(e.target.value); app.renderChrome(); route(); } },
    LANGS.map((l) => h('option', { value: l, selected: l === lang }, NAMES[l])));
  mount(document.getElementById('top'),
    h('a', { href: '/', 'data-link': '', class: 'brand', 'aria-label': 'MusicQuiz' }, 'Music', h('b', {}, 'Quiz')),
    h('nav', { 'aria-label': 'Navigation', class: 'on-navy' },
      link('/host', t('nav.host')), u ? link('/admin', t('nav.admin')) : null, link('/rules', t('nav.rules')),
      u ? h('button', { type: 'button', onclick: async () => { await post('/api/logout'); app.init = await get('/api/init'); app.renderChrome(); go('/'); } }, t('nav.logout')) : link('/login', t('nav.login')),
      sel));
  mount(document.getElementById('foot'),
    h('img', { src: '/theme/logo/SAEM_logo_primary.svg', alt: 'SAEM', width: 120 }),
    h('div', {}, t('foot.text')), h('div', {}, `MusicQuiz ${app.init?.version || ''}`));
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
  [/^\/j\/([A-Za-z0-9]{6})$/, () => import('./views/team.js'), (m) => ({ code: m[1] })],
];

let navToken = 0;
async function route() {
  const my = ++navToken;
  for (const fn of cleanups.splice(0)) { try { fn(); } catch { /* ok */ } }
  clearTickers();
  main.classList.remove('wide');
  const path = location.pathname.replace(/\/+$/, '') || '/';
  if (app.init.needsSetup && path !== '/setup' && !path.startsWith('/j/') && path !== '/player') { history.replaceState(null, '', '/setup'); return route(); }
  const hit = routes.find(([re]) => re.test(path));
  if (!hit) { mount(main, h('h1', {}, '404'), link('/', t('nav.home'), 'btn')); return; }
  try {
    const mod = await hit[1]();
    if (my !== navToken) return;
    const params = hit[2] ? hit[2](hit[0].exec(path)) : {};
    document.title = 'MusicQuiz';
    await mod.default({ main, app, cleanup, go, params });
    if (my !== navToken) return;
    main.focus({ preventScroll: true });
  } catch (e) {
    console.error(e);
    toast(t('err.generic'));
  }
}

export function go(path) {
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

(async () => {
  await setLang(pickLang());
  try { app.init = await get('/api/init'); } catch { app.init = { user: null, needsSetup: false, langs: LANGS, limits: { minTurn: 20, maxTurn: 600 }, defaultTurn: 120 }; toast(t('err.network')); }
  app.renderChrome();
  route();
})();
