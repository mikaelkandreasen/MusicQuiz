import { h, mount } from '../lib/dom.js';
import { t } from '../lib/i18n.js';

export default function home({ main, app, go }) {
  const input = h('input', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: '6', inputmode: 'text', 'aria-describedby': 'codeErr' });
  const errEl = h('div', { class: 'err', id: 'codeErr', role: 'alert' });
  const form = h('form', { class: 'card', onsubmit: async (e) => {
    e.preventDefault();
    const c = input.value.trim().toUpperCase();
    errEl.textContent = '';
    if (!/^[A-Z0-9]{6}$/.test(c)) { errEl.textContent = t('home.badcode'); input.focus(); return; }
    try {
      const r = await fetch(`/api/rooms/${c}`);
      if (!r.ok) throw new Error();
      go(`/j/${c}`);
    } catch { errEl.textContent = t('home.badcode'); input.focus(); }
  } },
  h('h2', {}, t('home.join')),
  h('div', { class: 'field' }, h('label', { for: 'code' }, t('home.code')), input, errEl),
  h('button', { class: 'btn big', type: 'submit' }, t('home.go')));
  mount(main,
    h('section', { class: 'hero' }, h('h1', {}, 'MusicQuiz'), h('p', {}, t('home.tagline'))),
    h('div', { class: 'stack' },
      form,
      h('div', { class: 'card' }, h('h2', {}, t('home.host')), h('p', { class: 'muted' }, t('home.hostHint')),
        h('a', { class: 'btn big gold', href: app.init.user ? '/host' : '/login', 'data-link': '' }, t('home.host'))),
      h('p', { class: 'center' }, h('a', { href: '/rules', 'data-link': '' }, t('home.rules')))));
}
