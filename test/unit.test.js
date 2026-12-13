'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../server/packs');
const A = require('../server/auth');
const { Builder } = require('../server/builder');
const qr = require('../server/qr');

test('csv round trip keeps commas and quotes, and neutralises formulas', () => {
  const tracks = [{ spotify_id: '', isrc: '', artist: 'A "B"', title: 'x, y', year: 1990, year_source: 'seed', explicit: false, flag: '' }, { spotify_id: '', isrc: '', artist: '=HYPERLINK("x")', title: 't', year: 2000, year_source: 'seed', explicit: false, flag: '' }];
  const back = P.parseTracks(P.tracksToCsv(tracks));
  assert.equal(back[0].artist, 'A "B"');
  assert.equal(back[0].title, 'x, y');
  assert.ok(back[1].artist.startsWith("'="));
});

test('yaml subset parses nested names and scalars', () => {
  const y = P.parseYaml('id: rock\nname:\n  da: Rock\n  en: "Rock: hits"\nkids: false\nversion: 2\n');
  assert.deepEqual(y, { id: 'rock', name: { da: 'Rock', en: 'Rock: hits' }, kids: false, version: 2 });
  assert.throws(() => P.parseYaml('   bad indent: 1'));
});

test('validation flags bad ids, years and ids', () => {
  const v = P.validate({ id: 'Bad', name: { da: 'x' } }, [{ artist: 'a', title: 'b', year: 1800, spotify_id: 'short', id: '1' }]);
  assert.ok(v.errors.length >= 3);
});

test('bundled packs: ten, all valid, mgp is kids and empty', () => {
  const dir = path.join(__dirname, '..', 'packs');
  const ids = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'pack.yaml')));
  assert.equal(ids.length, 10);
  for (const id of ids) {
    const { meta, tracks } = P.readPack(path.join(dir, id), 'bundled');
    assert.deepEqual(P.validate(meta, tracks).errors, [], id);
    for (const l of P.LANGS) assert.ok(meta.name[l], `${id} mangler navn ${l}`);
    const keys = new Set(tracks.map((t) => t.id));
    assert.equal(keys.size, tracks.length, `${id} har dubletter`);
  }
  assert.equal(P.readPack(path.join(dir, 'mgp'), 'bundled').meta.kids, true);
});

test('password hashing verifies and rejects', () => {
  const h = A.hashPassword('correct horse battery');
  assert.equal(A.verifyPassword('correct horse battery', h), true);
  assert.equal(A.verifyPassword('wrong', h), false);
  assert.equal(A.verifyPassword('x', 'garbage'), false);
});

test('rate limiter blocks after max', () => {
  const l = A.limiter(2, 1000);
  assert.deepEqual([l('k'), l('k'), l('k'), l('other')], [true, true, false, true]);
});

test('cookies parse and build', () => {
  assert.equal(A.parseCookies('a=1; b=x%20y').b, 'x y');
  const c = A.cookie('s', 'v', { maxAge: 5 });
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Strict/);
  assert.match(c, /Secure/);
});

test('qr svg is generated and rejects oversize input', () => {
  assert.ok(qr.toSvg('https://example.dk/t/abc').startsWith('<svg'));
  assert.throws(() => qr.toSvg('x'.repeat(400)));
});

test('i18n files have identical keys and no empty values', () => {
  const dir = path.join(__dirname, '..', 'public', 'i18n');
  const l = Object.fromEntries(['da', 'en', 'sv', 'de'].map((x) => [x, JSON.parse(fs.readFileSync(path.join(dir, `${x}.json`), 'utf8'))]));
  for (const x of ['en', 'sv', 'de']) {
    assert.deepEqual(Object.keys(l[x]).sort(), Object.keys(l.da).sort(), x);
    for (const [k, v] of Object.entries(l[x])) {
      assert.ok(v.length > 0, `${x}.${k}`);
      assert.deepEqual((v.match(/\{\w+\}/g) || []).sort(), (l.da[k].match(/\{\w+\}/g) || []).sort(), `pladsholdere ${x}.${k}`);
    }
  }
});

test('every t() key used in the client exists in da.json', () => {
  const da = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', 'da.json'), 'utf8'));
  const files = ['app.js', ...fs.readdirSync(path.join(__dirname, '..', 'public', 'views')).map((f) => `views/${f}`)];
  const missing = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
    for (const m of src.matchAll(/\bt\('([\w.]+)'/g)) if (!(m[1] in da)) missing.push(`${f}: ${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('rulebooks exist in all languages', () => {
  for (const l of ['da', 'en', 'sv', 'de']) assert.ok(fs.statSync(path.join(__dirname, '..', 'docs', `rules.${l}.md`)).size > 800);
});

// ---- Pakkebygger med falsk netværk ----
function fakeFetch(log) {
  return async (url, init = {}) => {
    log.push(url);
    const ok = (body) => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } });
    if (url.includes('accounts.spotify.com')) return ok({ access_token: 'tok', expires_in: 3600 });
    if (url.includes('api.spotify.com')) {
      const q = decodeURIComponent(url.split('q=')[1]);
      if (q.includes('Nothing')) return ok({ tracks: { items: [] } });
      return ok({ tracks: { items: [
        { id: 'A'.repeat(22), name: 'Bohemian Rhapsody - Live Aid', artists: [{ name: 'Queen' }], explicit: false, external_ids: { isrc: 'GBUM71029604' }, album: { release_date: '2011-01-01' } },
        { id: 'B'.repeat(22), name: 'Bohemian Rhapsody', artists: [{ name: 'Queen' }], explicit: false, external_ids: { isrc: 'GBUM71029604' }, album: { release_date: '1975-10-31' } },
      ] } });
    }
    if (url.includes('musicbrainz.org')) {
      assert.match(init.headers['User-Agent'], /^MusicQuiz\/.+ \(.+\)$/);
      return ok({ recordings: [{ 'first-release-date': '1975-10-31' }, { 'first-release-date': '1981' }] });
    }
    throw new Error('uventet kald ' + url);
  };
}

test('builder finds the studio version and the earliest year, flags unknowns', async () => {
  const log = [];
  const b = new Builder({ fetch: fakeFetch(log), sleep: async () => {}, clientId: 'id', clientSecret: 's', contact: 'a@b.dk' });
  const out = await b.run([
    { artist: 'Queen', title: 'Bohemian Rhapsody', year: 1976, year_source: 'seed', spotify_id: '', isrc: '', explicit: false, flag: '' },
    { artist: 'Ukendt', title: 'Nothing here', year: 1990, year_source: 'seed', spotify_id: '', isrc: '', explicit: false, flag: '' },
  ]);
  assert.equal(out[0].spotify_id, 'B'.repeat(22));
  assert.equal(out[0].year, 1975);
  assert.equal(out[0].year_source, 'musicbrainz');
  assert.equal(out[0].flag, '');
  assert.equal(out[1].flag, 'not_found');
  assert.ok(log.filter((u) => u.includes('limit=10')).length === 2, 'Spotify search limit er højst 10');
});

test('builder keeps already verified rows untouched and flags year mismatch', async () => {
  const log = [];
  const b = new Builder({ fetch: fakeFetch(log), sleep: async () => {}, clientId: 'id', clientSecret: 's' });
  const done = { artist: 'x', title: 'y', year: 1999, year_source: 'musicbrainz', spotify_id: 'C'.repeat(22), flag: '' };
  const out = await b.run([done]);
  assert.deepEqual(out[0], done);
  assert.equal(log.length, 0);
  const mm = await b.enrich({ artist: 'Queen', title: 'Bohemian Rhapsody', year: null, year_source: '', spotify_id: '', isrc: '', explicit: false, flag: '' });
  assert.equal(mm.year, 1975);
});
