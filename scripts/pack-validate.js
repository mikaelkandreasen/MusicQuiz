#!/usr/bin/env node
'use strict';
// Kontrollerer alle pakker (mapper med pack.yaml). Bruges i CI og lokalt: npm run pack:validate
const fs = require('node:fs');
const path = require('node:path');
const P = require('../server/packs');

const dirs = process.argv.slice(2).length ? process.argv.slice(2) : [path.join(__dirname, '..', 'packs'), path.join(__dirname, '..', 'packs-demo')];
let bad = 0;
for (const d of dirs) {
  if (!fs.existsSync(d)) continue;
  for (const name of fs.readdirSync(d).sort()) {
    const dir = path.join(d, name);
    if (!fs.existsSync(path.join(dir, 'pack.yaml'))) continue;
    try {
      const { meta, tracks } = P.readPack(dir, 'bundled');
      const v = P.validate(meta, tracks);
      console.log(`${v.errors.length ? 'FEJL' : 'ok  '} ${meta.id.padEnd(18)} ${String(v.total).padStart(4)} numre, ${String(v.playable).padStart(4)} spilbare, ${v.warnings.filter((w) => !/mangler Spotify|mangler årstal/.test(w)).length} advarsler`);
      v.errors.forEach((e) => console.log(`     ${e}`));
      if (v.errors.length) bad++;
    } catch (e) {
      console.log(`FEJL ${name}: ${e.message}`);
      bad++;
    }
  }
}
process.exit(bad ? 1 : 0);
