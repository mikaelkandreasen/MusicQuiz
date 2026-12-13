#!/usr/bin/env node
'use strict';
// Finder Spotify-id og første udgivelsesår for en pakke (kræver netværk og Spotify-nøgler).
// Brug: SPOTIFY_CLIENT_ID=... SPOTIFY_CLIENT_SECRET=... MQ_CONTACT=din@mail.dk npm run pack:build -- packs/rock
const path = require('node:path');
const P = require('../server/packs');
const { Builder } = require('../server/builder');

const dir = process.argv[2];
if (!dir) { console.error('Angiv en pakkemappe, fx packs/rock'); process.exit(2); }
const b = new Builder({ version: require('../package.json').version });
if (!b.ready) { console.error('Sæt SPOTIFY_CLIENT_ID og SPOTIFY_CLIENT_SECRET.'); process.exit(2); }
(async () => {
  const pack = P.readPack(path.resolve(dir), 'bundled');
  const out = await b.run(pack.tracks, (p) => process.stdout.write(`\r${p.i}/${p.total}${p.error ? ' ' + p.error : ''}   `));
  P.writePack(path.resolve(dir), pack.meta, out);
  const flagged = out.filter((t) => t.flag);
  console.log(`\nFærdig. ${out.filter((t) => P.isPlayable(t, { allowSeed: false })).length} spilbare, ${flagged.length} med flag (gennemgå dem).`);
})().catch((e) => { console.error(e.message); process.exit(1); });
