'use strict';
// Spilmotor: rene funktioner uden netværk og ur. Al tilstand kan serialiseres.
// Spiltyper: 'timeline' (klassisk tidslinje) og 'bingo' (musikbingo).

const BINGO_SIZE = 16; // 4 x 4
const BINGO_POOL = 32;

function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Antal kort til sejr: 10 ved 1-2 hold, 7 ved 3-5, 5 ved 6-8
function winCardsFor(teamCount) {
  if (teamCount <= 2) return 10;
  if (teamCount <= 5) return 7;
  return 5;
}

function minTracks(type, teamCount) {
  if (type === 'bingo') return BINGO_POOL;
  return teamCount + winCardsFor(teamCount) * teamCount + 2;
}

function create({ type, tracks, teams, turnSeconds = 120, rng = Math.random }) {
  if (!['timeline', 'bingo'].includes(type)) throw new Error('Ukendt spiltype');
  if (!teams.length || teams.length > 8) throw new Error('1-8 hold');
  const need = minTracks(type, teams.length);
  if (tracks.length < need) throw new Error(`For få numre: ${tracks.length} af mindst ${need}`);
  const order = shuffle(tracks, rng);
  const g = {
    type,
    turnSeconds,
    tracks: Object.fromEntries(order.map((t) => [t.id, t])),
    order: order.map((t) => t.id),
    pos: 0,
    winner: null,
    over: false,
    winCards: winCardsFor(teams.length),
    teams: teams.map((t) => ({ id: t.id, name: t.name })),
    turnNo: 0,
  };
  if (type === 'timeline') {
    g.teamIdx = 0;
    g.turn = null;
    for (const t of g.teams) t.timeline = [g.order[g.pos++]];
  } else {
    g.cur = null;
    g.played = [];
    const pool = g.order.slice(0, BINGO_POOL);
    for (const t of g.teams) {
      t.card = shuffle(pool, rng).slice(0, BINGO_SIZE);
      t.marks = {};
      t.strikes = 0;
    }
  }
  return g;
}

const team = (g, id) => g.teams.find((t) => t.id === id);
const yearOf = (g, id) => g.tracks[id].year;
const err = (code) => ({ ok: false, error: code });

// ---------- Tidslinje ----------
function startTurn(g) {
  if (g.over || g.turn && g.turn.phase !== 'reveal') return err('wrong_phase');
  if (g.pos >= g.order.length) return finish(g);
  g.turnNo++;
  g.turn = { teamId: g.teams[g.teamIdx].id, trackId: g.order[g.pos++], phase: 'qr', qrShows: 1, placed: null, startedAt: null, deadline: null, result: null };
  return { ok: true };
}

function qrAgain(g) {
  const turn = g.type === 'timeline' ? g.turn : g.cur;
  if (!turn || !['qr', 'placing', 'playing'].includes(turn.phase)) return err('wrong_phase');
  turn.qrShows++;
  return { ok: true };
}

function beginTime(g, now) {
  const t = g.turn;
  if (!t || t.phase !== 'qr') return err('wrong_phase');
  t.phase = 'placing';
  t.startedAt = now;
  t.deadline = now + g.turnSeconds * 1000;
  return { ok: true };
}

function place(g, teamId, index) {
  const t = g.turn;
  if (!t || t.phase !== 'placing' || t.teamId !== teamId) return err('wrong_phase');
  const len = team(g, teamId).timeline.length;
  if (!Number.isInteger(index) || index < 0 || index > len) return err('bad_index');
  t.placed = index;
  return { ok: true };
}

function resolve(g, now, reason) {
  const t = g.turn;
  const tm = team(g, t.teamId);
  const year = yearOf(g, t.trackId);
  let correct = false;
  if (t.placed !== null) {
    const prev = t.placed > 0 ? yearOf(g, tm.timeline[t.placed - 1]) : -Infinity;
    const next = t.placed < tm.timeline.length ? yearOf(g, tm.timeline[t.placed]) : Infinity;
    correct = prev <= year && year <= next;
  }
  const ms = Math.min(now, t.deadline) - t.startedAt;
  if (correct) tm.timeline.splice(t.placed, 0, t.trackId);
  t.phase = 'reveal';
  t.result = { correct, ms: Math.max(0, ms), reason };
  const event = { kind: 'timeline', teamId: t.teamId, trackId: t.trackId, ms: t.result.ms, correct, qrShows: t.qrShows };
  if (tm.timeline.length >= g.winCards) {
    g.winner = tm.id;
    g.over = true;
  }
  return { ok: true, event };
}

function lock(g, teamId, now) {
  const t = g.turn;
  if (!t || t.phase !== 'placing' || t.teamId !== teamId) return err('wrong_phase');
  if (t.placed === null) return err('nothing_placed');
  return resolve(g, now, 'locked');
}

function expire(g, now) {
  const t = g.turn;
  if (g.type !== 'timeline' || !t || t.phase !== 'placing' || now < t.deadline) return null;
  return resolve(g, now, 'timeout');
}

function nextTurn(g) {
  if (g.over) return err('game_over');
  if (!g.turn || g.turn.phase !== 'reveal') return err('wrong_phase');
  g.teamIdx = (g.teamIdx + 1) % g.teams.length;
  return startTurn(g);
}

function finish(g) {
  g.over = true;
  if (g.winner === null) {
    const key = g.type === 'timeline' ? (t) => t.timeline.length : (t) => Object.keys(t.marks).length;
    const best = Math.max(...g.teams.map(key));
    const leaders = g.teams.filter((t) => key(t) === best);
    g.winner = leaders.length === 1 ? leaders[0].id : null;
  }
  return { ok: true, finished: true };
}

// ---------- Bingo ----------
const LINES = (() => {
  const l = [];
  for (let i = 0; i < 4; i++) {
    l.push([0, 1, 2, 3].map((c) => i * 4 + c));
    l.push([0, 1, 2, 3].map((r) => r * 4 + i));
  }
  l.push([0, 5, 10, 15], [3, 6, 9, 12]);
  return l;
})();

function bingoNext(g, now) {
  if (g.over) return err('game_over');
  if (g.cur && g.cur.phase === 'playing') return err('wrong_phase');
  if (g.pos >= g.order.length) return finish(g);
  g.turnNo++;
  const id = g.order[g.pos++];
  g.played.push(id);
  g.cur = { trackId: id, phase: 'playing', startedAt: now, qrShows: 1, firstCorrect: null };
  return { ok: true };
}

function bingoReveal(g) {
  if (!g.cur || g.cur.phase !== 'playing') return err('wrong_phase');
  g.cur.phase = 'reveal';
  return { ok: true };
}

function mark(g, teamId, cell, now) {
  const tm = team(g, teamId);
  if (!tm || g.over) return err('wrong_phase');
  if (!Number.isInteger(cell) || cell < 0 || cell >= BINGO_SIZE) return err('bad_index');
  if (tm.marks[cell]) {
    delete tm.marks[cell];
    return { ok: true };
  }
  const playing = g.cur && g.cur.phase === 'playing';
  const hit = playing && tm.card[cell] === g.cur.trackId;
  const ms = hit ? now - g.cur.startedAt : null;
  tm.marks[cell] = { at: now, ms };
  const event = playing ? { kind: 'bingo', teamId, trackId: g.cur.trackId, ms, correct: hit, qrShows: g.cur.qrShows } : null;
  return { ok: true, event };
}

function claim(g, teamId) {
  const tm = team(g, teamId);
  if (!tm || g.over) return err('wrong_phase');
  const played = new Set(g.played);
  const marked = (c) => Boolean(tm.marks[c]);
  const valid = (c) => marked(c) && played.has(tm.card[c]);
  if (LINES.some((line) => line.every(valid))) {
    g.winner = teamId;
    g.over = true;
    return { ok: true, bingo: true };
  }
  // Forkert kald: fjern markeringer på numre, der endnu ikke er spillet
  const removed = Object.keys(tm.marks).map(Number).filter((c) => !played.has(tm.card[c]));
  for (const c of removed) delete tm.marks[c];
  tm.strikes++;
  return { ok: true, bingo: false, removed };
}

// ---------- Visninger ----------
const pub = (t) => ({ id: t.id, title: t.title, artist: t.artist, year: t.year });

function view(g, { teamId = null, host = false } = {}) {
  const base = { type: g.type, over: g.over, winner: g.winner, winCards: g.winCards, turnNo: g.turnNo, remaining: g.order.length - g.pos };
  if (g.type === 'timeline') {
    const t = g.turn;
    const reveal = t && t.phase === 'reveal';
    const out = {
      ...base,
      teams: g.teams.map((tm) => ({ id: tm.id, name: tm.name, count: tm.timeline.length, cards: tm.timeline.map((id) => pub(g.tracks[id])) })),
      turn: t && {
        teamId: t.teamId,
        phase: t.phase,
        qrShows: t.qrShows,
        startedAt: t.startedAt,
        deadline: t.deadline,
        placed: host || t.teamId === teamId ? t.placed : null,
        result: reveal ? { ...t.result, track: pub(g.tracks[t.trackId]) } : null,
      },
    };
    return out;
  }
  const c = g.cur;
  const reveal = c && c.phase === 'reveal';
  const out = {
    ...base,
    played: g.played.length,
    teams: g.teams.map((tm) => ({ id: tm.id, name: tm.name, count: Object.keys(tm.marks).length, strikes: tm.strikes })),
    cur: c && { phase: c.phase, startedAt: c.startedAt, qrShows: c.qrShows, track: reveal || g.over ? pub(g.tracks[c.trackId]) : null },
  };
  const mine = g.teams.find((tm) => tm.id === teamId);
  if (mine) {
    out.card = mine.card.map((id, cell) => ({ cell, title: g.tracks[id].title, artist: g.tracks[id].artist, marked: Boolean(mine.marks[cell]), played: g.played.includes(id) && (g.over || host) }));
  }
  return out;
}

module.exports = { create, view, shuffle, winCardsFor, minTracks, startTurn, qrAgain, beginTime, place, lock, expire, nextTurn, finish, bingoNext, bingoReveal, mark, claim, LINES, BINGO_SIZE, BINGO_POOL };
