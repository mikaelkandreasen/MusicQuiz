import { h, mount, toast } from '../lib/dom.js';
import { t, err, lang } from '../lib/i18n.js';
import { post } from '../lib/api.js';

const KINDS = ['bug', 'idea', 'praise', 'pack', 'other'];

export default function feedback({ main, app }) {
  const q = new URLSearchParams(location.search);
  const ctx = { page: q.get('from') || '', lang, game: q.get('game') || '', ver: app.init?.version || '', ua: /iPhone|iPad/.test(navigator.userAgent) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'desktop', w: window.innerWidth };
  let rating = 0;
  const msg = h('div', { class: 'err', role: 'alert' });
  const liked = h('textarea', { id: 'fb-liked', maxlength: '2000' });
  const improve = h('textarea', { id: 'fb-improve', maxlength: '2000' });
  const contact = h('input', { id: 'fb-contact', type: 'text', maxlength: '120', autocomplete: 'email', 'aria-describedby': 'fb-contact-h' });
  const trap = h('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
  const stars = h('div', { class: 'stars', role: 'radiogroup', 'aria-label': t('fb.rating') });
  const drawStars = () => mount(stars, [1, 2, 3, 4, 5].map((n) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(rating === n), 'aria-label': t('fb.stars', { n }), class: n === rating ? 'on' : '', onclick: () => { rating = rating === n ? 0 : n; drawStars(); } }, String(n))));
  drawStars();
  const first = KINDS.includes(q.get('kind')) ? q.get('kind') : 'idea';
  const kinds = KINDS.map((k) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'kind', value: k, checked: k === first }), h('span', {}, t(`fb.kind.${k}`))));
  const form = h('form', { class: 'card white', onsubmit: async (e) => {
    e.preventDefault(); msg.textContent = '';
    const kind = new FormData(form).get('kind');
    try {
      await post('/api/feedback', { kind, rating: rating || undefined, liked: liked.value, improve: improve.value, contact: contact.value, website: trap.value, ctx });
      done();
    } catch (e2) { msg.textContent = err(e2.code); }
  } },
  h('fieldset', {}, h('legend', {}, t('fb.kind')), h('div', { class: 'choices' }, kinds)),
  h('div', { class: 'field' }, h('div', { class: 'lbl', id: 'fb-r' }, t('fb.rating')), stars),
  h('div', { class: 'field' }, h('label', { for: 'fb-liked' }, t('fb.liked')), liked),
  h('div', { class: 'field' }, h('label', { for: 'fb-improve' }, t('fb.improve')), improve),
  h('div', { class: 'field' }, h('label', { for: 'fb-contact' }, t('fb.contact')), contact, h('div', { class: 'hint', id: 'fb-contact-h' }, t('fb.contactHint'))),
  h('div', { class: 'hp', 'aria-hidden': 'true' }, trap),
  msg, h('button', { class: 'btn gold', type: 'submit' }, t('fb.send')),
  h('p', { class: 'hint' }, t('fb.ctx')));
  const draw = () => mount(main, h('h1', {}, t('fb.title')), h('p', { class: 'muted' }, t('fb.intro')), form,
    h('p', {}, h('a', { href: '/api/feedback-template/' + (lang === 'da' ? 'da' : 'en'), download: `musicquiz-feedback-${lang === 'da' ? 'da' : 'en'}.md` }, t('fb.template'))));
  const done = () => {
    mount(main, h('h1', {}, t('fb.thanks')), h('div', { class: 'verdict good', role: 'status' }, t('fb.thanks')),
      h('div', { class: 'row' }, h('button', { class: 'btn alt', type: 'button', onclick: () => { liked.value = ''; improve.value = ''; rating = 0; drawStars(); draw(); } }, t('fb.again')), h('a', { class: 'btn', href: '/', 'data-link': '' }, t('nav.home'))));
    toast(t('fb.thanks'));
  };
  draw();
}
