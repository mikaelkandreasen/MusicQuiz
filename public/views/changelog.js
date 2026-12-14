import { h, mount } from '../lib/dom.js';
import { t } from '../lib/i18n.js';
import { changelogView } from '../lib/changelog.js';

export default async function changelog({ main, app }) {
  mount(main, h('h1', {}, t('changelog.title')), h('p', {}, t('common.loading')));
  let md = '';
  try { md = await (await fetch('/api/changelog', { credentials: 'same-origin' })).text(); } catch { /* tom */ }
  mount(main, h('h1', {}, t('changelog.title')), h('p', { class: 'muted' }, `${t('changelog.current')}: ${app.init?.version || ''}`), changelogView(md, app.init?.version));
}
