import { h } from './dom.js';
import { t } from './i18n.js';

// Læser CHANGELOG.md (# Versionslog, ## version - dato, "- punkt") til en liste af versioner.
export function parseChangelog(md) {
  const out = [];
  let cur = null;
  for (const line of String(md).split('\n')) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) { const [v, ...rest] = m[1].split(/\s+-\s+/); cur = { version: v.replace(/^\[|\]$/g, ''), date: rest.join(' - '), items: [] }; out.push(cur); continue; }
    const it = /^\s*[-*]\s+(.*)$/.exec(line);
    if (it && cur) cur.items.push(it[1]);
  }
  return out;
}

export function changelogView(md, current) {
  const list = parseChangelog(md);
  return h('div', { class: 'stack' }, list.map((v, i) => h('details', { open: i === 0 || v.version === current, class: 'card' },
    h('summary', {}, h('b', {}, `v${v.version}`), v.date ? h('span', { class: 'muted' }, ` · ${v.date} `) : null, v.version === current ? h('span', { class: 'badge soft' }, t('changelog.current')) : null),
    h('ul', {}, v.items.map((x) => h('li', {}, x))))));
}
