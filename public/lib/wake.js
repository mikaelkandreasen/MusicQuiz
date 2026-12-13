// Hold skærmen tændt, hvor browseren tillader det (Safari fra iOS 16.4).
let lock = null;
let wanted = false;
async function grab() {
  try { if (wanted && 'wakeLock' in navigator && !lock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } } catch { /* afvist */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') grab(); });
export function keepAwake(on) {
  wanted = on;
  if (on) grab(); else { lock?.release?.(); lock = null; }
}
