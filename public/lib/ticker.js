const timers = new Set();
export function every(ms, fn) { const id = setInterval(fn, ms); timers.add(id); fn(); return id; }
export function clearTickers() { for (const id of timers) clearInterval(id); timers.clear(); }
export const fmt = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
