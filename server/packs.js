'use strict';
// Musikpakker: pack.yaml + tracks.csv. Indlæsning, kontrol og skrivning.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LANGS = ['da', 'en', 'sv', 'de'];
const COLUMNS = ['spotify_id', 'isrc', 'artist', 'title', 'year', 'year_source', 'explicit', 'flag', 'audio', 'clip_start'];
const AUDIO_RE = /^[a-f0-9]{24}\.mp3$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const MAX_TRACKS = 2000;

// --- Lille YAML-delmængde: "nøgle: værdi" og én niveau af indrykket mappe ---
function parseYaml(text) {
  const out = {};
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const m = /^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/.exec(raw);
    if (!m) throw new Error(`Ugyldig linje i pack.yaml: ${raw.slice(0, 40)}`);
    const [, indent, key, val] = m;
    const v = val.replace(/^["']|["']$/g, '');
    if (!indent) {
      if (val === '') {
        out[key] = {};
        cur = out[key];
      } else {
        out[key] = /^-?\d+$/.test(v) ? Number(v) : v === 'true' ? true : v === 'false' ? false : v;
        cur = null;
      }
    } else if (cur) {
      cur[key] = v;
    } else {
      throw new Error(`Uventet indrykning: ${raw.slice(0, 40)}`);
    }
  }
  return out;
}

function dumpYaml(meta) {
  const q = (s) => (/[:#"'\n]|^\s|\s$/.test(String(s)) ? JSON.stringify(String(s)) : String(s));
  let s = '';
  for (const [k, v] of Object.entries(meta)) {
    if (v && typeof v === 'object') {
      s += `${k}:\n`;
      for (const [k2, v2] of Object.entries(v)) s += `  ${k2}: ${q(v2)}\n`;
    } else if (v !== undefined && v !== null && v !== '') {
      s += `${k}: ${typeof v === 'string' ? q(v) : v}\n`;
    }
  }
  return s;
}

// --- CSV (RFC 4180) ---
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

// Neutraliserer formelinjektion hvis CSV åbnes i et regneark
const csvField = (v) => {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@\t]/.test(s) && !/^-?\d+$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function cleanText(s, max = 120) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function trackId(t) {
  return crypto.createHash('sha1').update(`${t.artist.toLowerCase()}|${t.title.toLowerCase()}`).digest('hex').slice(0, 10);
}

function parseTracks(csv) {
  const rows = parseCsv(csv);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  const idx = Object.fromEntries(COLUMNS.map((c) => [c, head.indexOf(c)]));
  if (idx.artist < 0 || idx.title < 0) throw new Error('tracks.csv skal have kolonnerne artist og title');
  const tracks = [];
  for (const r of rows.slice(1)) {
    const get = (c) => (idx[c] >= 0 ? (r[idx[c]] || '').trim() : '');
    const t = {
      spotify_id: get('spotify_id'),
      isrc: get('isrc').toUpperCase(),
      artist: cleanText(get('artist')),
      title: cleanText(get('title')),
      year: get('year') ? Number(get('year')) : null,
      year_source: cleanText(get('year_source'), 20),
      explicit: get('explicit').toLowerCase() === 'yes' || get('explicit') === '1',
      flag: cleanText(get('flag'), 40),
      audio: get('audio'),
      clip_start: get('clip_start') ? Number(get('clip_start')) : 0,
    };
    t.id = trackId(t);
    tracks.push(t);
  }
  return tracks;
}

function tracksToCsv(tracks) {
  const lines = [COLUMNS.join(',')];
  for (const t of tracks) {
    lines.push([t.spotify_id, t.isrc, t.artist, t.title, t.year ?? '', t.year_source, t.explicit ? 'yes' : '', t.flag, t.audio || '', t.clip_start || ''].map(csvField).join(','));
  }
  return lines.join('\n') + '\n';
}

const thisYear = () => new Date().getFullYear();
const isPlayable = (t, { allowSeed = true } = {}) =>
  (SPOTIFY_ID.test(t.spotify_id || '') || AUDIO_RE.test(t.audio || '')) &&
  Number.isInteger(t.year) && t.year >= 1900 && t.year <= thisYear() + 1 &&
  (allowSeed || t.year_source !== 'seed') && t.flag !== 'skip';

function validate(meta, tracks) {
  const errors = [];
  const warnings = [];
  if (!ID_RE.test(String(meta.id || ''))) errors.push('id skal være små bogstaver, tal og bindestreg (2-41 tegn)');
  if (!meta.name || !meta.name.da) errors.push('name.da mangler');
  for (const l of LANGS) if (meta.name && !meta.name[l]) warnings.push(`name.${l} mangler`);
  if (tracks.length > MAX_TRACKS) errors.push(`for mange numre (højst ${MAX_TRACKS})`);
  const seen = new Set();
  tracks.forEach((t, i) => {
    const where = `række ${i + 2} (${t.artist} - ${t.title})`;
    if (!t.artist || !t.title) errors.push(`${where}: kunstner og titel er påkrævet`);
    if (t.spotify_id && !SPOTIFY_ID.test(t.spotify_id)) errors.push(`${where}: spotify_id skal være 22 tegn`);
    if (t.audio && !AUDIO_RE.test(t.audio)) errors.push(`${where}: ugyldigt lydfilnavn`);
    const cs = t.clip_start ?? 0;
    if (!Number.isFinite(cs) || cs < 0 || cs > 3600) errors.push(`${where}: ugyldigt startpunkt`);
    if (t.year !== null && (!Number.isInteger(t.year) || t.year < 1900 || t.year > thisYear() + 1)) errors.push(`${where}: ugyldigt årstal`);
    if (seen.has(t.id)) warnings.push(`${where}: dubletter`);
    seen.add(t.id);
    if (!t.spotify_id && !t.audio) warnings.push(`${where}: mangler Spotify-link eller lydfil (udelades af spillet)`);
    if (t.year === null) warnings.push(`${where}: mangler årstal (udelades af spillet)`);
  });
  const playable = tracks.filter((t) => isPlayable(t)).length;
  if (tracks.length < 150) warnings.push(`kun ${tracks.length} numre (forslag: mindst 150)`);
  return { errors, warnings, playable, total: tracks.length };
}

function readPack(dir, source) {
  const meta = parseYaml(fs.readFileSync(path.join(dir, 'pack.yaml'), 'utf8'));
  const csvFile = path.join(dir, 'tracks.csv');
  const tracks = fs.existsSync(csvFile) ? parseTracks(fs.readFileSync(csvFile, 'utf8')) : [];
  meta.id = meta.id || path.basename(dir);
  return { meta, tracks, source, dir };
}

function loadAll(dirs) {
  const packs = new Map();
  for (const [dir, source] of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir).sort()) {
      const d = path.join(dir, name);
      if (!fs.existsSync(path.join(d, 'pack.yaml'))) continue;
      try {
        const p = readPack(d, source);
        if (!packs.has(p.meta.id)) packs.set(p.meta.id, p);
      } catch (e) {
        console.error(`Pakken ${name} kunne ikke læses: ${e.message}`);
      }
    }
  }
  return packs;
}

function writePack(dir, meta, tracks) {
  fs.mkdirSync(dir, { recursive: true });
  const tmpY = path.join(dir, 'pack.yaml.tmp');
  const tmpC = path.join(dir, 'tracks.csv.tmp');
  fs.writeFileSync(tmpY, dumpYaml(meta));
  fs.writeFileSync(tmpC, tracksToCsv(tracks));
  fs.renameSync(tmpY, path.join(dir, 'pack.yaml'));
  fs.renameSync(tmpC, path.join(dir, 'tracks.csv'));
}

// "Kunstner - Titel"-linjer eller Spotify-links. Returnerer rækker uden årstal.
function parseList(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/).slice(0, MAX_TRACKS)) {
    const l = line.trim();
    if (!l) continue;
    const sp = /open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([A-Za-z0-9]{22})/.exec(l);
    if (sp) {
      const t = { spotify_id: sp[1], isrc: '', artist: '?', title: `Spotify ${sp[1].slice(0, 6)}`, year: null, year_source: '', explicit: false, flag: 'check' };
      t.id = trackId(t);
      out.push(t);
      continue;
    }
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(l);
    if (!m) continue;
    const t = { spotify_id: '', isrc: '', artist: cleanText(m[1]), title: cleanText(m[2]), year: null, year_source: '', explicit: false, flag: '' };
    t.id = trackId(t);
    out.push(t);
  }
  return out;
}

module.exports = { AUDIO_RE, LANGS, COLUMNS, ID_RE, SPOTIFY_ID, parseYaml, dumpYaml, parseCsv, parseTracks, tracksToCsv, validate, readPack, loadAll, writePack, isPlayable, trackId, parseList, cleanText };
