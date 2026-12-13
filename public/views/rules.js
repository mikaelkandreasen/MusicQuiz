import { h, mount } from '../lib/dom.js';
import { t, lang } from '../lib/i18n.js';

function inline(text) {
  const out = [];
  text.split(/(\*\*[^*]+\*\*)/).forEach((p) => out.push(p.startsWith('**') ? h('strong', {}, p.slice(2, -2)) : p));
  return out;
}

export function renderMd(md) {
  const root = h('div', { class: 'rules' });
  let list = null;
  let para = [];
  const flush = () => { if (para.length) { root.append(h('p', {}, inline(para.join(' ')))); para = []; } };
  for (const line of md.split(/\r?\n/)) {
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) { flush(); list = null; root.append(h(`h${m[1].length}`, {}, m[2])); }
    else if ((m = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line))) {
      flush();
      const ordered = /^\s*\d+\./.test(line);
      if (!list || list.ordered !== ordered) { list = { ordered, el: h(ordered ? 'ol' : 'ul', {}) }; root.append(list.el); }
      list.el.append(h('li', {}, inline(m[1])));
    } else if (!line.trim()) { flush(); list = null; }
    else para.push(line.trim());
  }
  flush();
  return root;
}

export default async function rules({ main }) {
  mount(main, h('p', {}, t('common.loading')));
  try {
    const r = await fetch(`/api/rules/${lang}`);
    if (!r.ok) throw new Error();
    mount(main, renderMd(await r.text()));
  } catch { mount(main, h('h1', {}, t('rules.title')), h('p', {}, t('err.not_found'))); }
}
