'use strict';
// Backup: øjebliksbillede af databasen + egne pakker (+ lydfiler) i én zip. Automatisk tidsplan og gendannelse.
const fs = require('node:fs');
const path = require('node:path');
const { ZipWriter, openZip } = require('./zip');
const audio = require('./audio');

const NAME_RE = /^musicquiz-(auto|manual|upload)-\d{8}-\d{6}(-[a-z0-9]{4})?\.zip$/;
const dirOf = (dataDir) => path.join(dataDir, 'backups');
const stamp = (d = new Date()) => {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function walk(dir, base = dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, base));
    else if (e.isFile() && !e.name.startsWith('.') && !e.name.endsWith('.tmp')) out.push({ file: p, rel: path.relative(base, p).split(path.sep).join('/') });
  }
  return out;
}

function list(dataDir) {
  const dir = dirOf(dataDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => NAME_RE.test(n)).map((name) => {
    const st = fs.statSync(path.join(dir, name));
    return { name, size: st.size, created: st.mtimeMs, kind: name.split('-')[1] };
  }).sort((a, b) => b.created - a.created);
}

async function create({ store, dataDir, version, kind = 'manual', includeAudio = true, now = new Date() }) {
  const dir = dirOf(dataDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let name = `musicquiz-${kind}-${stamp(now)}.zip`;
  if (fs.existsSync(path.join(dir, name))) name = name.replace('.zip', `-${Math.random().toString(36).slice(2, 6)}.zip`);
  const final = path.join(dir, name);
  const tmp = `${final}.tmp`;
  const snap = path.join(dir, `.snap-${process.pid}-${Date.now()}.db`);
  try {
    store.snapshotTo(snap);
    const packs = walk(path.join(dataDir, 'packs'));
    const audios = includeAudio ? walk(audio.dirOf(dataDir)) : [];
    const manifest = { app: 'musicquiz', version, schema: store.schemaVersion(), created: now.toISOString(), kind, includesAudio: includeAudio, packs: new Set(packs.map((f) => f.rel.split('/')[0])).size, audioFiles: audios.length };
    const zw = new ZipWriter(tmp);
    await zw.add('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
    await zw.add('musicquiz.db', { file: snap });
    for (const f of packs) await zw.add(`packs/${f.rel}`, { file: f.file });
    for (const f of audios) await zw.add(`audio/${f.rel}`, { file: f.file }, { deflate: false });
    await zw.finish();
    fs.renameSync(tmp, final);
    return { name, size: fs.statSync(final).size, manifest };
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  } finally {
    fs.rmSync(snap, { force: true });
  }
}

// Behold de nyeste `keep` automatiske backups. Manuelle og uploadede røres ikke.
function prune(dataDir, keep) {
  const autos = list(dataDir).filter((b) => b.kind === 'auto');
  const gone = autos.slice(Math.max(1, keep));
  for (const b of gone) fs.rmSync(path.join(dirOf(dataDir), b.name), { force: true });
  return gone.map((b) => b.name);
}

const resolve = (dataDir, name) => (NAME_RE.test(name) && fs.existsSync(path.join(dirOf(dataDir), name)) ? path.join(dirOf(dataDir), name) : null);

// Kontrollér en backup uden at røre driften: manifest, database og zip-sikkerhed
async function inspect(zipPath, { knownSchema }) {
  const z = openZip(zipPath, { maxEntries: 20000 });
  try {
    const man = z.entries.find((e) => e.name === 'manifest.json');
    const dbE = z.entries.find((e) => e.name === 'musicquiz.db');
    if (!man || !dbE) throw new Error('Ikke en MusicQuiz-backup (manifest eller database mangler)');
    const manifest = JSON.parse((await z.readBuf(man)).toString('utf8'));
    if (manifest.app !== 'musicquiz') throw new Error('Ikke en MusicQuiz-backup');
    if (manifest.schema > knownSchema) throw new Error('Backuppen er fra en nyere version end denne server');
    for (const e of z.entries) {
      const ok = e.name === 'manifest.json' || e.name === 'musicquiz.db' || /^packs\/[a-z0-9-]+\/(pack\.yaml|tracks\.csv)$/.test(e.name) || /^audio\/[a-f0-9]{24}\.mp3$/.test(e.name);
      if (!ok) throw new Error(`Uventet fil i backup: ${e.name}`);
    }
    return { manifest, entries: z.entries };
  } finally { z.close(); }
}

// Pak backuppen ud i restore-pending/. Selve udskiftningen sker ved næste opstart (applyPending).
async function stage(dataDir, zipPath, { knownSchema }) {
  const info = await inspect(zipPath, { knownSchema });
  const pend = path.join(dataDir, 'restore-pending');
  fs.rmSync(pend, { recursive: true, force: true });
  fs.mkdirSync(pend, { recursive: true, mode: 0o700 });
  const z = openZip(zipPath, { maxEntries: 20000 });
  try {
    for (const e of z.entries) {
      if (e.dir) continue;
      const dest = path.join(pend, ...e.name.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      await z.extract(e, dest);
    }
    // Integritetskontrol af den udpakkede database, før noget kan udskiftes
    const { DatabaseSync } = require('node:sqlite');
    const t = new DatabaseSync(path.join(pend, 'musicquiz.db'), { readOnly: true });
    const ic = t.prepare('PRAGMA integrity_check').get();
    t.close();
    if (Object.values(ic)[0] !== 'ok') throw new Error('Databasen i backuppen er ødelagt');
    fs.writeFileSync(path.join(pend, 'READY'), new Date().toISOString());
  } catch (e) {
    fs.rmSync(pend, { recursive: true, force: true });
    throw e;
  } finally { z.close(); }
  return info.manifest;
}

// Kaldes før databasen åbnes. Flytter det nuværende til pre-restore-<tid>/ og lægger backuppen på plads.
function applyPending(dataDir) {
  const pend = path.join(dataDir, 'restore-pending');
  if (!fs.existsSync(path.join(pend, 'READY'))) {
    if (fs.existsSync(pend)) fs.rmSync(pend, { recursive: true, force: true }); // halvfærdig udpakning
    return false;
  }
  const keep = path.join(dataDir, `pre-restore-${stamp()}`);
  fs.mkdirSync(keep, { recursive: true, mode: 0o700 });
  const mv = (rel) => { const from = path.join(dataDir, rel); if (fs.existsSync(from)) fs.renameSync(from, path.join(keep, rel.replace(/\//g, '_'))); };
  for (const f of ['musicquiz.db', 'musicquiz.db-wal', 'musicquiz.db-shm', 'packs']) mv(f);
  fs.renameSync(path.join(pend, 'musicquiz.db'), path.join(dataDir, 'musicquiz.db'));
  if (fs.existsSync(path.join(pend, 'packs'))) fs.renameSync(path.join(pend, 'packs'), path.join(dataDir, 'packs'));
  const man = JSON.parse(fs.readFileSync(path.join(pend, 'manifest.json'), 'utf8'));
  if (man.includesAudio && fs.existsSync(path.join(pend, 'audio'))) {
    mv('audio');
    fs.renameSync(path.join(pend, 'audio'), path.join(dataDir, 'audio'));
  }
  fs.rmSync(pend, { recursive: true, force: true });
  // Ryd gamle pre-restore-mapper (behold de to nyeste)
  const olds = fs.readdirSync(dataDir).filter((n) => n.startsWith('pre-restore-')).sort().reverse().slice(2);
  for (const o of olds) fs.rmSync(path.join(dataDir, o), { recursive: true, force: true });
  return true;
}

// Tidsplan: tjekker hvert minut, om der er gået nok tid siden sidste automatiske backup
class Scheduler {
  constructor({ store, dataDir, version, onRun, log = console.log, tickMs = 60000 }) {
    Object.assign(this, { store, dataDir, version, onRun, log });
    this.running = false;
    this.lastError = null;
    this.timer = setInterval(() => this.tick().catch(() => {}), tickMs);
    this.timer.unref();
  }

  config() {
    const g = (k, d) => this.store.getSetting(k) ?? d;
    return { hours: Math.max(0, Math.min(720, Number(g('backupHours', '24')) || 0)), keep: Math.max(1, Math.min(60, Number(g('backupKeep', '7')) || 7)), audio: g('backupAudio', '1') !== '0' };
  }

  lastAuto() { return list(this.dataDir).find((b) => b.kind === 'auto')?.created || Number(this.store.getSetting('backupStarted')) || 0; }

  nextRun() {
    const c = this.config();
    if (!c.hours) return null;
    return Math.max(Date.now(), this.lastAuto() + c.hours * 3600 * 1000);
  }

  async tick(now = Date.now()) {
    const c = this.config();
    if (!c.hours || this.running) return null;
    if (!this.lastAuto()) { this.store.setSetting('backupStarted', now); return null; } // første gang: start uret, tag ikke backup straks
    if (now - this.lastAuto() < c.hours * 3600 * 1000) return null;
    return this.runNow('auto');
  }

  async runNow(kind = 'manual') {
    if (this.running) throw new Error('backup_running');
    this.running = true;
    try {
      const c = this.config();
      const r = await create({ store: this.store, dataDir: this.dataDir, version: this.version, kind, includeAudio: c.audio });
      if (kind === 'auto') prune(this.dataDir, c.keep);
      this.lastError = null;
      this.onRun?.(kind, r);
      return r;
    } catch (e) {
      this.lastError = e.message;
      this.log(`Backup fejlede: ${e.message}`);
      throw e;
    } finally { this.running = false; }
  }

  stop() { clearInterval(this.timer); }
}

// Gendannelsestest: pak en backup ud i en midlertidig mappe, tjek databasens integritet og tæl indhold.
// Rører aldrig live-data.
async function verify(dataDir, zipPath, { knownSchema }) {
  const { DatabaseSync } = require('node:sqlite');
  const os = require('node:os');
  const info = await inspect(zipPath, { knownSchema });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-verify-'));
  const z = openZip(zipPath, { maxEntries: 20000 });
  try {
    const dbE = z.entries.find((e) => e.name === 'musicquiz.db');
    const dest = path.join(tmp, 'musicquiz.db');
    await z.extract(dbE, dest);
    const db = new DatabaseSync(dest, { readOnly: true });
    try {
      const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
      const count = (t) => { try { return db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n; } catch { return null; } };
      const ok = integrity.length === 1 && integrity[0] === 'ok';
      return {
        ok, integrity: integrity.slice(0, 3), schema: info.manifest.schema, created: info.manifest.created || null,
        rows: { users: count('users'), games: count('games'), feedback: count('feedback'), audit: count('audit') },
        files: { packs: info.entries.filter((e) => /^packs\/[^/]+\/pack\.yaml$/.test(e.name)).length, audio: info.entries.filter((e) => e.name.startsWith('audio/')).length },
      };
    } finally { db.close(); }
  } finally { z.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

module.exports = { verify, NAME_RE, dirOf, list, create, prune, resolve, inspect, stage, applyPending, Scheduler };
