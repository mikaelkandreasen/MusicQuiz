import { h, mount } from '../lib/dom.js';
import { t } from '../lib/i18n.js';
import { keepAwake } from '../lib/wake.js';

export default function player({ main, cleanup }) {
  const q = new URLSearchParams(location.search);
  const e = q.get('e');
  const inApp = /Instagram|FBAN|FBAV|TikTok|Line\//i.test(navigator.userAgent);
  keepAwake(true);
  cleanup(() => keepAwake(false));
  const ok = q.get('ok') === '1' && !e;
  mount(main,
    h('h1', {}, t('player.title')),
    ok ? h('div', { class: 'verdict good', role: 'status' }, t('player.ok')) : h('div', { class: 'verdict bad', role: 'alert' }, t(`player.${['pair', 'expired', 'not_paired', 'rate'].includes(e) ? e : 'pair'}`)),
    ok ? h('p', { class: 'muted' }, t('player.keep')) : null,
    inApp ? h('p', { class: 'warn' }, t('player.inapp')) : null);
}
