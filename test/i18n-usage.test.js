'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'public');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'i18n' || e.name === 'theme' || e.name === 'fonts' ? [] : walk(path.join(d, e.name))) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []));

test('every literal t(...) / err(...) key used by the client exists in the Danish dictionary', () => {
  const da = JSON.parse(fs.readFileSync(path.join(root, 'i18n', 'da.json'), 'utf8'));
  const missing = [];
  for (const f of walk(root)) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)) if (!(m[1] in da)) missing.push(`${path.relative(root, f)}: ${m[1]}`);
    for (const m of src.matchAll(/\berr\('([a-zA-Z0-9_]+)'\)/g)) if (!(`err.${m[1]}` in da)) missing.push(`${path.relative(root, f)}: err.${m[1]}`);
  }
  assert.deepEqual(missing, []);
});

test('every dynamic key family used with a template literal has all variants', () => {
  const da = JSON.parse(fs.readFileSync(path.join(root, 'i18n', 'da.json'), 'utf8'));
  for (const k of ['fb.kind.bug', 'fb.kind.idea', 'fb.kind.praise', 'fb.kind.pack', 'fb.kind.other', 'fb.status.new', 'fb.status.seen', 'fb.status.done', 'backup.kind.auto', 'backup.kind.manual', 'backup.kind.upload', 'host.phase.lobby', 'host.phase.playing', 'host.phase.over', 'acct.role.owner', 'acct.role.host', 'backup.h1', 'backup.h6', 'backup.h12', 'backup.h24', 'backup.h72', 'backup.h168']) assert.ok(k in da, k);
});
