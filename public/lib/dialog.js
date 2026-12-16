import { h } from './dom.js';
import { t } from './i18n.js';

// Bekræftelse i en <dialog> i stedet for browserens egen dialog: tilgængelig, stylet og med fokus på den sikre knap.
export function ask(message, { danger = false, okLabel } = {}) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    let result = false;
    const cancel = h('button', { type: 'button', class: 'btn alt', onclick: () => dlg.close() }, t('common.cancel'));
    const ok = h('button', { type: 'button', class: `btn${danger ? ' danger' : ''}`, onclick: () => { result = true; dlg.close(); } }, okLabel || t('common.ok'));
    const dlg = h('dialog', { class: 'dlg', 'aria-labelledby': 'dlg-msg' },
      h('p', { id: 'dlg-msg' }, message),
      h('div', { class: 'row' }, cancel, ok));
    dlg.addEventListener('close', () => { dlg.remove(); if (prev && prev.focus) prev.focus(); resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
    cancel.focus();
  });
}
