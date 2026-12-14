// Lydafspiller til lokale mp3-filer. Ét Audio-element genbruges, så den ene
// brugerbevægelse ("Aktivér lyd") låser op for alle senere numre (iOS/Chrome autoplay).
const SILENT = '/silence.wav'; // egen fil, fordi CSP (default-src 'self') blokerer data:-lyd

export function createPlayer(onChange) {
  const el = new Audio();
  el.preload = 'auto';
  el.setAttribute('playsinline', '');
  let unlocked = false;
  let current = null; // {key,url,start}
  let blocked = false;
  const state = () => ({ unlocked, blocked, playing: !el.paused && !el.ended && !!current, paused: el.paused && !!current, key: current?.key || null });
  const emit = () => onChange?.(state());
  el.addEventListener('play', emit);
  el.addEventListener('pause', emit);
  el.addEventListener('ended', emit);
  el.addEventListener('error', emit);

  async function startAt(cur) {
    el.src = cur.url;
    el.currentTime = 0;
    const seek = () => { if (cur.start > 0) { try { el.currentTime = cur.start; } catch { /* ok */ } } };
    el.addEventListener('loadedmetadata', seek, { once: true });
    try { await el.play(); blocked = false; } catch { blocked = true; }
    emit();
  }

  return {
    state,
    // Skal kaldes direkte fra et tryk
    async unlock() {
      try {
        el.src = SILENT;
        await el.play();
        el.pause();
        unlocked = true;
        blocked = false;
      } catch { blocked = true; }
      if (current && unlocked) await startAt(current);
      emit();
      return unlocked;
    },
    handle(msg) {
      if (msg.op === 'stop') { current = null; el.pause(); el.removeAttribute('src'); emit(); return; }
      if (msg.op === 'play') {
        if (current && current.key === msg.key && !el.paused) return;
        current = { key: msg.key, url: msg.url, start: Number(msg.start) || 0 };
        startAt(current);
      }
    },
    pause() { el.pause(); },
    resume: async () => { if (!current) return; try { await el.play(); blocked = false; } catch { blocked = true; } emit(); },
    replay() { if (current) startAt(current); },
    stop() { current = null; el.pause(); el.removeAttribute('src'); emit(); },
  };
}
