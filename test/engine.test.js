'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../server/engine');

const mk = (n, f = (i) => 1950 + i) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, artist: `A${i}`, title: `T${i}`, year: f(i) }));
const seeded = () => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };

test('win cards scale with team count', () => {
  assert.equal(E.winCardsFor(1), 10);
  assert.equal(E.winCardsFor(2), 10);
  assert.equal(E.winCardsFor(3), 7);
  assert.equal(E.winCardsFor(5), 7);
  assert.equal(E.winCardsFor(6), 5);
  assert.equal(E.winCardsFor(8), 5);
});

test('timeline: too few tracks is rejected', () => {
  assert.throws(() => E.create({ type: 'timeline', tracks: mk(5), teams: [{ id: 1, name: 'a' }] }), /For få/);
});

function setup(years, placed) {
  const tracks = mk(40);
  const g = E.create({ type: 'timeline', tracks, teams: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], rng: seeded() });
  E.startTurn(g);
  // tving årstal for kontrolleret test
  g.tracks[g.teams[0].timeline[0]].year = years.have;
  g.tracks[g.turn.trackId].year = years.guess;
  E.beginTime(g, 1000);
  E.place(g, 1, placed);
  return g;
}

test('timeline: correct placement before/after', () => {
  let g = setup({ have: 1980, guess: 1970 }, 0);
  assert.equal(E.lock(g, 1, 2000).event.correct, true);
  assert.equal(g.teams[0].timeline.length, 2);
  g = setup({ have: 1980, guess: 1970 }, 1);
  assert.equal(E.lock(g, 1, 2000).event.correct, false);
  assert.equal(g.teams[0].timeline.length, 1);
});

test('timeline: equal year counts as correct on either side', () => {
  for (const idx of [0, 1]) {
    const g = setup({ have: 1980, guess: 1980 }, idx);
    assert.equal(E.lock(g, 1, 2000).event.correct, true);
  }
});

test('timeline: only the active team can place; wrong index rejected', () => {
  const g = setup({ have: 1980, guess: 1970 }, 0);
  assert.equal(E.place(g, 2, 0).ok, false);
  assert.equal(E.place(g, 1, 5).ok, false);
  assert.equal(E.place(g, 1, -1).ok, false);
});

test('timeline: timeout without placement counts as wrong, with placement is judged', () => {
  const g = E.create({ type: 'timeline', tracks: mk(40), teams: [{ id: 1, name: 'a' }], turnSeconds: 30, rng: seeded() });
  E.startTurn(g);
  E.beginTime(g, 0);
  assert.equal(E.expire(g, 29000), null);
  const r = E.expire(g, 30001);
  assert.equal(r.event.correct, false);
  assert.equal(r.event.ms, 30000);
  assert.equal(g.turn.phase, 'reveal');
});

test('timeline: cannot lock without placing; hidden info before reveal', () => {
  const g = E.create({ type: 'timeline', tracks: mk(40), teams: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], rng: seeded() });
  E.startTurn(g);
  E.beginTime(g, 0);
  assert.equal(E.lock(g, 1, 10).error, 'nothing_placed');
  const v = JSON.stringify(E.view(g, { teamId: 2 }));
  assert.ok(!v.includes(g.tracks[g.turn.trackId].title + '"'), 'secret track not in view');
  assert.equal(E.view(g, { teamId: 2 }).turn.result, null);
});

test('timeline: game ends at win cards and winner is set', () => {
  const g = E.create({ type: 'timeline', tracks: mk(60, () => 2000), teams: [{ id: 1, name: 'a' }], rng: seeded() });
  let guard = 0;
  E.startTurn(g);
  while (!g.over && guard++ < 50) {
    E.beginTime(g, 0);
    E.place(g, 1, 0);
    E.lock(g, 1, 100);
    if (!g.over) E.nextTurn(g);
  }
  assert.equal(g.over, true);
  assert.equal(g.winner, 1);
  assert.equal(g.teams[0].timeline.length, 10);
});

test('bingo: card contains only tracks from the first 32', () => {
  const g = E.create({ type: 'bingo', tracks: mk(60), teams: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }], rng: seeded() });
  const pool = new Set(g.order.slice(0, E.BINGO_POOL));
  for (const t of g.teams) {
    assert.equal(t.card.length, 16);
    assert.equal(new Set(t.card).size, 16);
    assert.ok(t.card.every((id) => pool.has(id)));
  }
});

test('bingo: claim validates against played tracks, wrong claim removes false marks', () => {
  const g = E.create({ type: 'bingo', tracks: mk(60), teams: [{ id: 1, name: 'a' }], rng: seeded() });
  const tm = g.teams[0];
  // spil de 4 første numre i række 0, så de ikke er spillet endnu: marker alle 4 (falsk)
  [0, 1, 2, 3].forEach((c) => E.mark(g, 1, c, 5));
  const bad = E.claim(g, 1);
  assert.equal(bad.bingo, false);
  assert.equal(Object.keys(tm.marks).length, 0);
  assert.equal(tm.strikes, 1);
  // spil rækkens numre og marker dem rigtigt
  [0, 1, 2, 3].forEach((c) => {
    g.cur = null;
    g.played.push(tm.card[c]);
    g.cur = { trackId: tm.card[c], phase: 'playing', startedAt: 0, qrShows: 1 };
    E.mark(g, 1, c, 1500);
  });
  const ok = E.claim(g, 1);
  assert.equal(ok.bingo, true);
  assert.equal(g.winner, 1);
  assert.equal(g.over, true);
});

test('bingo: mark records ms and correctness; unmark toggles', () => {
  const g = E.create({ type: 'bingo', tracks: mk(60), teams: [{ id: 1, name: 'a' }], rng: seeded() });
  E.bingoNext(g, 1000);
  const cell = g.teams[0].card.indexOf(g.cur.trackId);
  const r = E.mark(g, 1, cell, 3500);
  assert.equal(r.event.correct, true);
  assert.equal(r.event.ms, 2500);
  E.mark(g, 1, cell, 4000);
  assert.equal(g.teams[0].marks[cell], undefined);
});

test('bingo view hides the current track until reveal', () => {
  const g = E.create({ type: 'bingo', tracks: mk(60), teams: [{ id: 1, name: 'a' }], rng: seeded() });
  E.bingoNext(g, 0);
  assert.equal(E.view(g, { teamId: 1 }).cur.track, null);
  E.bingoReveal(g);
  assert.equal(E.view(g, { teamId: 1 }).cur.track.id, g.cur.trackId);
});
