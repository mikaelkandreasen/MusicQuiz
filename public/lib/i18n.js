const LANGS = ['da', 'en', 'sv', 'de'];
const NAMES = { da: 'Dansk', en: 'English', sv: 'Svenska', de: 'Deutsch' };
let dict = {};
let fallback = {};
export let lang = 'da';

export function pickLang() {
  let l = null;
  try { l = localStorage.getItem('mq_lang'); } catch { /* ingen lagring */ }
  if (!LANGS.includes(l)) {
    const nav = (navigator.language || 'da').slice(0, 2).toLowerCase();
    l = LANGS.includes(nav) ? nav : 'da';
  }
  return l;
}

export async function setLang(l) {
  if (!LANGS.includes(l)) l = 'da';
  if (!Object.keys(fallback).length) fallback = await (await fetch('/i18n/da.json')).json();
  dict = l === 'da' ? fallback : await (await fetch(`/i18n/${l}.json`)).json();
  lang = l;
  document.documentElement.lang = l;
  try { localStorage.setItem('mq_lang', l); } catch { /* ok */ }
}

export function t(key, vars) {
  let s = dict[key] ?? fallback[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}
// Fejlkode fra serveren til tekst
export const err = (code) => (dict[`err.${code}`] || fallback[`err.${code}`]) ? t(`err.${code}`) : t('err.generic');
export { LANGS, NAMES };
