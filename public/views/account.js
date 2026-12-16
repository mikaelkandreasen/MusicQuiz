import { h, mount, toast, svgFrom } from '../lib/dom.js';
import { t, err } from '../lib/i18n.js';
import { get, post, ApiError } from '../lib/api.js';
import { ask } from '../lib/dialog.js';

export default async function account({ main, app, go }) {
  if (!app.init.user) { sessionStorage.setItem('mq_after', '/account'); go('/login'); return; }
  let me;
  try { me = await get('/api/me'); } catch (e) { if (e instanceof ApiError && e.status === 401) { app.init.user = null; go('/login'); return; } toast(err(e.code)); return; }
  const tfaBox = h('div', { class: 'card white' });
  const showCodes = (codes) => mount(tfaBox, h('p', { class: 'verdict good' }, t('tfa.saveCodes')), h('ul', { class: 'codes plain' }, codes.map((c) => h('li', {}, h('code', {}, c)))), h('button', { class: 'btn', type: 'button', onclick: () => tfa() }, t('tfa.done')));
  async function tfa() {
    const st = await get('/api/2fa');
    const em = h('div', { class: 'err', role: 'alert' });
    if (!st.on) {
      mount(tfaBox, h('p', {}, t('tfa.off')), h('button', { class: 'btn', type: 'button', onclick: async () => {
        try {
          const s = await post('/api/2fa/setup');
          const code = h('input', { id: 'tf-code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', required: true, maxlength: '6' });
          mount(tfaBox, h('p', {}, t('tfa.scan')), h('div', { class: 'qrbox', role: 'img', 'aria-label': t('tfa.qrLabel') }, svgFrom(s.svg)), h('p', { class: 'small' }, t('tfa.manual'), ' ', h('code', { class: 'breakall' }, s.secret)),
            h('form', { onsubmit: async (e) => { e.preventDefault(); em.textContent = ''; try { const r = await post('/api/2fa/enable', { code: code.value.trim() }); showCodes(r.recovery); } catch (e2) { em.textContent = err(e2.code); } } },
              h('div', { class: 'field' }, h('label', { for: 'tf-code' }, t('tfa.confirmCode')), code), em, h('button', { class: 'btn', type: 'submit' }, t('tfa.enable'))));
          code.focus();
        } catch (e) { toast(err(e.code)); }
      } }, t('tfa.start')));
    } else {
      const pw = h('input', { id: 'tf-pw', type: 'password', autocomplete: 'current-password', required: true });
      const code = h('input', { id: 'tf-off', type: 'text', autocomplete: 'one-time-code', required: true, maxlength: '12' });
      mount(tfaBox, h('p', {}, t('tfa.on', { n: st.recoveryLeft })),
        h('form', { onsubmit: async (e) => { e.preventDefault(); em.textContent = ''; if (!(await ask(t('tfa.disableConfirm'), { danger: true, okLabel: t('tfa.disable') }))) return; try { await post('/api/2fa/disable', { password: pw.value, code: code.value.trim() }); tfa(); } catch (e2) { em.textContent = err(e2.code); } } },
          h('div', { class: 'field' }, h('label', { for: 'tf-pw' }, t('auth.password')), pw), h('div', { class: 'field' }, h('label', { for: 'tf-off' }, t('tfa.code')), code), em, h('button', { class: 'btn danger', type: 'submit' }, t('tfa.disable'))),
        h('button', { class: 'btn alt', type: 'button', onclick: async () => { const v = code.value.trim(); if (!v) { em.textContent = t('tfa.codeHint'); return; } try { const r = await post('/api/2fa/recovery', { code: v }); showCodes(r.recovery); } catch (e2) { em.textContent = err(e2.code); } } }, t('tfa.newCodes')));
    }
  }
  const msg = h('div', { class: 'err', role: 'alert' });
  const ok = h('div', { class: 'verdict good', role: 'status', hidden: true }, t('acct.changed'));
  const old = h('input', { id: 'pw-old', type: 'password', autocomplete: 'current-password', required: true });
  const nw = h('input', { id: 'pw-new', type: 'password', autocomplete: 'new-password', minlength: '12', required: true });
  tfa().catch(() => {});
  mount(main, h('h1', {}, t('acct.title')),
    h('div', { class: 'card' }, h('div', {}, h('b', {}, me.email)), h('div', { class: 'small muted' }, t(`acct.role.${me.role === 'owner' ? 'owner' : 'host'}`))),
    h('h2', {}, t('acct.password')),
    h('form', { class: 'card white', onsubmit: async (e) => {
      e.preventDefault(); msg.textContent = ''; ok.hidden = true;
      try { await post('/api/password', { old: old.value, password: nw.value }); old.value = ''; nw.value = ''; ok.hidden = false; } catch (e2) { msg.textContent = err(e2.code); }
    } }, h('div', { class: 'field' }, h('label', { for: 'pw-old' }, t('acct.old')), old), h('div', { class: 'field' }, h('label', { for: 'pw-new' }, t('acct.new')), nw), msg, ok, h('button', { class: 'btn', type: 'submit' }, t('acct.password'))),
    h('h2', {}, t('tfa.heading')), tfaBox,
    h('h2', {}, t('acct.logoutAll')),
    h('button', { class: 'btn danger', type: 'button', onclick: async () => {
      try { await post('/api/logout-all'); app.init = await get('/api/init'); app.renderChrome(); toast(t('acct.loggedOut')); go('/'); } catch (e) { toast(err(e.code)); }
    } }, t('acct.logoutAll')));
}
