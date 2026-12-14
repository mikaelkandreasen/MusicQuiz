import { h, mount, toast } from '../lib/dom.js';
import { t, err } from '../lib/i18n.js';
import { get, post, ApiError } from '../lib/api.js';

export default async function account({ main, app, go }) {
  if (!app.init.user) { sessionStorage.setItem('mq_after', '/account'); go('/login'); return; }
  let me;
  try { me = await get('/api/me'); } catch (e) { if (e instanceof ApiError && e.status === 401) { app.init.user = null; go('/login'); return; } toast(err(e.code)); return; }
  const msg = h('div', { class: 'err', role: 'alert' });
  const ok = h('div', { class: 'verdict good', role: 'status', hidden: true }, t('acct.changed'));
  const old = h('input', { id: 'pw-old', type: 'password', autocomplete: 'current-password', required: true });
  const nw = h('input', { id: 'pw-new', type: 'password', autocomplete: 'new-password', minlength: '12', required: true });
  mount(main, h('h1', {}, t('acct.title')),
    h('div', { class: 'card' }, h('div', {}, h('b', {}, me.email)), h('div', { class: 'small muted' }, t(`acct.role.${me.role === 'owner' ? 'owner' : 'host'}`))),
    h('h2', {}, t('acct.password')),
    h('form', { class: 'card white', onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = ''; ok.hidden = true;
      try { await post('/api/password', { old: old.value, password: nw.value }); old.value = ''; nw.value = ''; ok.hidden = false; } catch (e2) { msg.textContent = err(e2.code); }
    } }, h('div', { class: 'field' }, h('label', { for: 'pw-old' }, t('acct.old')), old), h('div', { class: 'field' }, h('label', { for: 'pw-new' }, t('acct.new')), nw), msg, ok, h('button', { class: 'btn', type: 'submit' }, t('acct.password'))),
    h('h2', {}, t('acct.logoutAll')),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      try { await post('/api/logout-all'); app.init = await get('/api/init'); app.renderChrome(); toast(t('acct.loggedOut')); go('/'); } catch (e) { toast(err(e.code)); }
    } }, t('acct.logoutAll')));
}
