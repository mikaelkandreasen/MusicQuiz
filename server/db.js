'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL,
     role TEXT NOT NULL CHECK (role IN ('owner','host')),
     status TEXT NOT NULL CHECK (status IN ('pending','active')),
     failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL);
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     expires INTEGER NOT NULL);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE games (
     id INTEGER PRIMARY KEY, code TEXT NOT NULL, host_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
     type TEXT NOT NULL, mode TEXT NOT NULL, packs TEXT NOT NULL, solo INTEGER NOT NULL,
     turn_seconds INTEGER NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER, winner_team INTEGER);
   CREATE TABLE teams (
     id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
     idx INTEGER NOT NULL, name TEXT NOT NULL, score INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE turns (
     id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
     team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
     track_ref TEXT NOT NULL, artist TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
     ms INTEGER, correct INTEGER NOT NULL, qr_shows INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
   CREATE INDEX turns_game ON turns(game_id);
   CREATE INDEX games_host ON games(host_id);`,
  `CREATE TABLE feedback (
     id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL, kind TEXT NOT NULL, rating INTEGER,
     liked TEXT NOT NULL DEFAULT '', improve TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '',
     ctx TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'new', note TEXT NOT NULL DEFAULT '');
   CREATE INDEX feedback_status ON feedback(status, created_at);
   CREATE TABLE audit (
     id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, user_id INTEGER, email TEXT NOT NULL DEFAULT '',
     action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
   CREATE INDEX audit_ts ON audit(ts);
   CREATE TABLE rooms (code TEXT PRIMARY KEY, json TEXT NOT NULL, updated INTEGER NOT NULL);`,
];
const SCHEMA_VERSION = MIGRATIONS.length;

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'musicquiz.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const cur = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = cur; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

function makeStore(db) {
  const q = (sql) => db.prepare(sql);
  return {
    db,
    countUsers: () => q('SELECT COUNT(*) AS n FROM users').get().n,
    userByEmail: (email) => q('SELECT * FROM users WHERE email = ?').get(email),
    userById: (id) => q('SELECT * FROM users WHERE id = ?').get(id),
    listUsers: () => q('SELECT id, email, role, status, created_at FROM users ORDER BY id').all(),
    addUser: (email, hash, role, status) =>
      Number(q('INSERT INTO users (email, pass_hash, role, status, created_at) VALUES (?,?,?,?,?)').run(email, hash, role, status, Date.now()).lastInsertRowid),
    setStatus: (id, status) => q('UPDATE users SET status = ? WHERE id = ?').run(status, id),
    deleteUser: (id) => q("DELETE FROM users WHERE id = ? AND role <> 'owner'").run(id),
    setHash: (id, hash) => q('UPDATE users SET pass_hash = ?, failed = 0, locked_until = 0 WHERE id = ?').run(hash, id),
    setFailed: (id, failed, lockedUntil) => q('UPDATE users SET failed = ?, locked_until = ? WHERE id = ?').run(failed, lockedUntil, id),
    addSession: (id, userId, expires) => q('INSERT INTO sessions (id, user_id, expires) VALUES (?,?,?)').run(id, userId, expires),
    session: (id) => q('SELECT * FROM sessions WHERE id = ? AND expires > ?').get(id, Date.now()),
    dropSession: (id) => q('DELETE FROM sessions WHERE id = ?').run(id),
    purgeSessions: () => q('DELETE FROM sessions WHERE expires <= ?').run(Date.now()),
    getSetting: (k) => q('SELECT value FROM settings WHERE key = ?').get(k)?.value,
    setSetting: (k, v) => q('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v)),
    addGame: (g) =>
      Number(q('INSERT INTO games (code, host_id, type, mode, packs, solo, turn_seconds, started_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(g.code, g.hostId, g.type, g.mode, JSON.stringify(g.packs), g.solo ? 1 : 0, g.turnSeconds, Date.now()).lastInsertRowid),
    addTeam: (gameId, idx, name) => Number(q('INSERT INTO teams (game_id, idx, name) VALUES (?,?,?)').run(gameId, idx, name).lastInsertRowid),
    addTurn: (t) =>
      q('INSERT INTO turns (game_id, team_id, track_ref, artist, title, kind, ms, correct, qr_shows, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(t.gameId, t.teamId, t.trackRef, t.artist, t.title, t.kind, t.ms ?? null, t.correct ? 1 : 0, t.qrShows || 1, Date.now()),
    endGame: (id, winnerTeam, scores) => {
      q('UPDATE games SET ended_at = ?, winner_team = ? WHERE id = ?').run(Date.now(), winnerTeam ?? null, id);
      for (const [teamId, score] of scores) q('UPDATE teams SET score = ? WHERE id = ?').run(score, teamId);
    },
    dropUserSessions: (userId) => q('DELETE FROM sessions WHERE user_id = ?').run(userId),
    addFeedback: (f) =>
      Number(q('INSERT INTO feedback (created_at, kind, rating, liked, improve, contact, ctx) VALUES (?,?,?,?,?,?,?)')
        .run(Date.now(), f.kind, f.rating ?? null, f.liked, f.improve, f.contact, JSON.stringify(f.ctx || {})).lastInsertRowid),
    listFeedback: (status) => q(`SELECT * FROM feedback ${status ? 'WHERE status = ?' : ''} ORDER BY created_at DESC LIMIT 500`).all(...(status ? [status] : [])),
    feedbackCounts: () => q('SELECT status, COUNT(*) AS n FROM feedback GROUP BY status').all(),
    updateFeedback: (id, status, note) => q('UPDATE feedback SET status = ?, note = ? WHERE id = ?').run(status, note, id),
    deleteFeedback: (id) => q('DELETE FROM feedback WHERE id = ?').run(id),
    audit: (user, action, detail = '') => { try { q('INSERT INTO audit (ts, user_id, email, action, detail) VALUES (?,?,?,?,?)').run(Date.now(), user?.id ?? null, user?.email || '', action, String(detail).slice(0, 300)); q('DELETE FROM audit WHERE ts < ?').run(Date.now() - 180 * 86400000); } catch { /* log må aldrig vælte et kald */ } },
    listAudit: (limit = 200) => q('SELECT * FROM audit ORDER BY ts DESC, id DESC LIMIT ?').all(limit),
    saveRoom: (code, json) => q('INSERT INTO rooms (code, json, updated) VALUES (?,?,?) ON CONFLICT(code) DO UPDATE SET json = excluded.json, updated = excluded.updated').run(code, json, Date.now()),
    dropRoom: (code) => q('DELETE FROM rooms WHERE code = ?').run(code),
    loadRooms: () => q('SELECT code, json, updated FROM rooms').all(),
    snapshotTo: (file) => { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.exec(`VACUUM INTO '${String(file).replace(/'/g, "''")}'`); },
    schemaVersion: () => q('PRAGMA user_version').get().user_version,
    stats(hostId) {
      const w = hostId ? 'WHERE g.host_id = ?' : '';
      const args = hostId ? [hostId] : [];
      const one = (sql) => q(sql.replace('{W}', w)).all(...args);
      return {
        games: one(`SELECT COUNT(*) AS n, COALESCE(SUM(g.ended_at IS NOT NULL),0) AS finished FROM games g {W}`)[0],
        fastest: one(`SELECT t.name AS team, u.artist, u.title, u.ms, g.type FROM turns u JOIN teams t ON t.id = u.team_id JOIN games g ON g.id = u.game_id {W} ${hostId ? 'AND' : 'WHERE'} u.correct = 1 AND u.ms IS NOT NULL ORDER BY u.ms ASC LIMIT 10`),
        teams: one(`SELECT t.name AS team, COUNT(*) AS turns, ROUND(100.0 * SUM(u.correct) / COUNT(*), 1) AS pct, ROUND(AVG(CASE WHEN u.correct = 1 THEN u.ms END) / 1000.0, 1) AS avg_s FROM turns u JOIN teams t ON t.id = u.team_id JOIN games g ON g.id = u.game_id {W} GROUP BY t.name HAVING COUNT(*) >= 1 ORDER BY pct DESC, turns DESC LIMIT 20`),
        tracks: one(`SELECT u.artist, u.title, COUNT(*) AS plays, ROUND(100.0 * SUM(u.correct) / COUNT(*), 0) AS pct, SUM(u.qr_shows) AS qr FROM turns u JOIN games g ON g.id = u.game_id {W} GROUP BY u.track_ref, u.artist, u.title ORDER BY pct ASC, plays DESC LIMIT 100`),
      };
    },
  };
}

module.exports = { open, makeStore, SCHEMA_VERSION };
