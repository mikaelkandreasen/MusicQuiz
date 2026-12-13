// Holdmarkører: Okabe-Ito-farve + form + navn. Farve alene bærer aldrig information.
import { h } from './dom.js';
const NS = 'http://www.w3.org/2000/svg';
const SHAPES = [
  () => ['circle', { cx: 12, cy: 12, r: 9 }],
  () => ['rect', { x: 3.5, y: 3.5, width: 17, height: 17 }],
  () => ['polygon', { points: '12,3 22,20 2,20' }],
  () => ['polygon', { points: '12,2 22,12 12,22 2,12' }],
  () => ['polygon', { points: '12,2 15,9 22,9.5 16.5,14.5 18.5,22 12,17.5 5.5,22 7.5,14.5 2,9.5 9,9' }],
  () => ['polygon', { points: '7,3.5 17,3.5 22,12 17,20.5 7,20.5 2,12' }],
  () => ['polygon', { points: '9,2 15,2 15,9 22,9 22,15 15,15 15,22 9,22 9,15 2,15 2,9 9,9' }],
  () => ['polygon', { points: '12,2 22,9.5 18.5,21 5.5,21 2,9.5' }],
];
export function marker(index, name, { label = true } = {}) {
  const i = ((index - 1) % 8 + 8) % 8;
  const [tag, attrs] = SHAPES[i]();
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const s = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  s.setAttribute('fill', `var(--t${i + 1})`);
  svg.append(s);
  return h('span', { class: 'mark' }, svg, label ? h('span', {}, name) : null);
}
