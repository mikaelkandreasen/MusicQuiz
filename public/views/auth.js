import { h, mount } from '../lib/dom.js';
import { t, err } from '../lib/i18n.js';
import { post, get } from '../lib/api.js';

function field(id, label, attrs, hint) {
  return h('div', { class: 'field' }, h('label', { for: id }, label), h('input', { id, ...attrs, 'aria-describedby': hint ? `${id}-h` : null }), hint ? h('div', { class: 'hint', id: `${id}-h` }, hint) : null);
}

export function login({ main, app, go }) {
  let mode = 'login';
  // Trin 2: kode fra authenticator-appen eller en gendannelseskode
  const second = (ticket) => {
    const msg2 = h('div', { class: 'err', role: 'alert' });
    const f2 = h('form', { onsubmit: async (e) => {
      e.preventDefault(); msg2.textContent = '';
      try {
        await post('/api/login/2fa', { ticket, code: f2.code.value.trim() });
        app.init = await get('/api/init');
        app.renderChrome();
        go(sessionStorage.getItem('mq_after') || '/host');
        sessionStorage.removeItem('mq_after');
      } catch (e2) {
        if (e2.code === 'ticket_expired') { render(); return; }
        msg2.textContent = t(`tfa.${e2.code}`) !== `tfa.${e2.code}` ? t(`tfa.${e2.code}`) : err(e2.code);
      }
    } }, field('code', t('tfa.code'), { type: 'text', name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: '12' }, t('tfa.codeHint')), msg2, h('button', { class: 'btn big', type: 'submit' }, t('tfa.verify')));
    mount(main, h('h1', {}, t('tfa.title')), h('div', { class: 'card white' }, f2));
    main.querySelector('input')?.focus();
  };
  const render = () => {
    const msg = h('div', { class: 'err', role: 'alert' });
    const ok = h('p', { role: 'status' });
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      msg.textContent = '';
      const body = { email: form.email.value.trim(), password: form.password.value };
      try {
        if (mode === 'login') {
          const r1 = await post('/api/login', body);
          if (r1.need2fa) { second(r1.ticket); return; }
          app.init = await get('/api/init');
          app.renderChrome();
          go(sessionStorage.getItem('mq_after') || '/host');
          sessionStorage.removeItem('mq_after');
        } else {
          await post('/api/register', body);
          form.hidden = true;
          ok.textContent = t('auth.registered');
        }
      } catch (e2) { msg.textContent = t(`auth.${e2.code}`) !== `auth.${e2.code}` ? t(`auth.${e2.code}`) : err(e2.code); }
    } },
    field('email', t('auth.email'), { type: 'email', name: 'email', autocomplete: 'username', required: true }),
    field('password', t('auth.password'), { type: 'password', name: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', required: true, minlength: mode === 'login' ? null : '10' }, mode === 'login' ? null : t('auth.passwordHint')),
    msg,
    h('button', { class: 'btn big', type: 'submit' }, mode === 'login' ? t('auth.submitLogin') : t('auth.submitRegister')));
    mount(main,
      h('h1', {}, mode === 'login' ? t('auth.login') : t('auth.register')),
      h('div', { class: 'tabs', role: 'tablist' },
        h('button', { role: 'tab', 'aria-selected': String(mode === 'login'), onclick: () => { mode = 'login'; render(); } }, t('auth.login')),
        app.init.registration ? h('button', { role: 'tab', 'aria-selected': String(mode === 'register'), onclick: () => { mode = 'register'; render(); } }, t('auth.register')) : null),
      h('div', { class: 'card white' }, form, ok));
    main.querySelector('input')?.focus();
  };
  render();
}

export function setup({ main, app, go }) {
  if (!app.init.needsSetup) { go('/login'); return; }
  const msg = h('div', { class: 'err', role: 'alert' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    try {
      await post('/api/setup', { token: form.token.value.trim(), email: form.email.value.trim(), password: form.password.value });
      app.init = await get('/api/init');
      app.renderChrome();
      go('/admin');
    } catch (e2) { msg.textContent = t(`auth.${e2.code}`) !== `auth.${e2.code}` ? t(`auth.${e2.code}`) : (t(`setup.${e2.code}`) !== `setup.${e2.code}` ? t(`setup.${e2.code}`) : err(e2.code)); }
  } },
  field('token', t('setup.token'), { type: 'text', name: 'token', autocomplete: 'off', required: true }, t('setup.hint')),
  field('email', t('auth.email'), { type: 'email', name: 'email', autocomplete: 'username', required: true }),
  field('password', t('auth.password'), { type: 'password', name: 'password', autocomplete: 'new-password', required: true, minlength: '10' }, t('auth.passwordHint')),
  msg, h('button', { class: 'btn big', type: 'submit' }, t('setup.submit')));
  mount(main, h('h1', {}, t('setup.title')), h('p', {}, t('setup.intro')), h('div', { class: 'card white' }, form));
}
