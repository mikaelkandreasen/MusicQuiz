'use strict';
const crypto = require('node:crypto');
const engine = require('./engine');
const qr = require('./qr');
const { isPlayable, cleanText } = require('./packs');
const { token, sha } = require('./auth');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TOKEN_TTL = 90 * 1000;
const IDLE_MS = 8 * 3600 * 1000;
const MAX_ROOMS = 200;
const MAX_ROOMS_PER_HOST = 3;
const spotifyUrl = (id) => `https://open.spotify.com/track/${id}`;

function newCode(exists) {
  for (let i = 0; i < 50; i++) {
    let c = '';
    for (let j = 0; j < 6; j++) c += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!exists(c)) return c;
  }
  throw new Error('Kunne ikke lave spilkode');
}

class Room {
  constructor(mgr, opts) {
    this.mgr = mgr;
    Object.assign(this, {
      code: opts.code, hostId: opts.hostId, type: opts.type, packIds: opts.packIds, mode: opts.mode,
      solo: opts.solo, turnSeconds: opts.turnSeconds, baseUrl: opts.baseUrl,
    });
    this.phase = 'lobby'; // lobby | playing | over
    this.teams = [];
    this.nextTeamId = 1;
    this.sockets = new Set();
    this.g = null;
    this.pairToken = token(16);
    this.devices = new Set();
    this.qrCache = null;
    this.timer = null;
    this.lastActive = Date.now();
    this.gameId = null;
    this.dbTeams = new Map();
    this.pairSvg = null;
    this.joinSvg = null;
    if (this.solo) this.teams.push({ id: this.nextTeamId++, name: 'Solo', token: null });
  }

  get joinUrl() { return `${this.baseUrl}/j/${this.code}`; }
  get pairUrl() { return `${this.baseUrl}/p/${this.pairToken}`; }
  touch() { this.lastActive = Date.now(); }

  addTeam(name) {
    if (this.phase !== 'lobby' || this.solo) return { error: 'closed' };
    const n = cleanText(name, 24);
    if (n.length < 1) return { error: 'bad_name' };
    if (this.teams.length >= 8) return { error: 'full' };
    if (this.teams.some((t) => t.name.toLowerCase() === n.toLowerCase())) return { error: 'name_taken' };
    const t = { id: this.nextTeamId++, name: n, token: token(18) };
    this.teams.push(t);
    this.broadcast();
    return { team: t };
  }

  kick(teamId) {
    if (this.phase !== 'lobby' || this.solo) return;
    this.teams = this.teams.filter((t) => t.id !== teamId);
    for (const s of this.sockets) if (s.ctx.teamId === teamId) s.close(1000);
    this.broadcast();
  }

  buildPool() {
    const { allowSeed, allowExplicit } = this.mgr.settings();
    const seen = new Set();
    const pool = [];
    for (const pid of this.packIds) {
      const p = this.mgr.getPack(pid, this.hostId);
      if (!p) continue;
      for (const t of p.tracks) {
        if (!isPlayable(t, { allowSeed })) continue;
        if (t.explicit && !allowExplicit) continue;
        if (seen.has(t.spotify_id) || seen.has(t.id)) continue;
        seen.add(t.spotify_id);
        seen.add(t.id);
        pool.push({ id: t.id, spotify: t.spotify_id, artist: t.artist, title: t.title, year: t.year });
      }
    }
    return pool;
  }

  start() {
    if (this.phase !== 'lobby') return { error: 'wrong_phase' };
    if (!this.teams.length) return { error: 'no_teams' };
    const pool = this.buildPool();
    try {
      this.g = engine.create({ type: this.type, tracks: pool, teams: this.teams.map((t) => ({ id: t.id, name: t.name })), turnSeconds: this.turnSeconds });
    } catch (e) {
      return { error: 'few_tracks', detail: e.message, have: pool.length };
    }
    this.phase = 'playing';
    const store = this.mgr.store;
    this.gameId = store.addGame({ code: this.code, hostId: this.hostId, type: this.type, mode: this.mode, packs: this.packIds, solo: this.solo, turnSeconds: this.turnSeconds });
    this.teams.forEach((t, i) => this.dbTeams.set(t.id, store.addTeam(this.gameId, i, t.name)));
    if (this.type === 'timeline') engine.startTurn(this.g);
    else engine.bingoNext(this.g, Date.now());
    this.afterChange();
    return { ok: true };
  }

  record(event) {
    if (!event || !this.gameId) return;
    const t = this.g.tracks[event.trackId];
    this.mgr.store.addTurn({ gameId: this.gameId, teamId: this.dbTeams.get(event.teamId), trackRef: t.id, artist: t.artist, title: t.title, kind: event.kind, ms: event.ms, correct: event.correct, qrShows: event.qrShows });
  }

  scoreOf(t) {
    return this.type === 'timeline' ? t.timeline.length : Object.keys(t.marks).length;
  }

  // Efter hver ændring: opdater QR, timer og send til alle
  afterChange() {
    this.touch();
    const g = this.g;
    clearTimeout(this.timer);
    if (g && g.over && this.phase !== 'over') {
      this.phase = 'over';
      this.mgr.store.endGame(this.gameId, g.winner ? this.dbTeams.get(g.winner) : null, g.teams.map((t) => [this.dbTeams.get(t.id), this.scoreOf(t)]));
    }
    if (g && g.type === 'timeline' && g.turn && g.turn.phase === 'placing') {
      this.timer = setTimeout(() => this.tick(), Math.max(0, g.turn.deadline - Date.now()) + 30);
    }
    this.refreshQr();
    this.broadcast();
  }

  tick() {
    if (!this.g) return;
    const r = engine.expire(this.g, Date.now());
    if (r && r.event) this.record(r.event);
    this.afterChange();
  }

  currentTrackId() {
    const g = this.g;
    if (!g) return null;
    if (g.type === 'timeline') return g.turn && ['qr', 'placing'].includes(g.turn.phase) ? g.turn.trackId : null;
    return g.cur && g.cur.phase === 'playing' ? g.cur.trackId : null;
  }

  refreshQr() {
    const id = this.currentTrackId();
    const shows = this.g ? (this.g.type === 'timeline' ? this.g.turn?.qrShows : this.g.cur?.qrShows) : 0;
    if (!id) {
      this.qrCache = null;
      return;
    }
    if (this.qrCache && this.qrCache.id === id && this.qrCache.shows === shows) return;
    const sp = spotifyUrl(this.g.tracks[id].spotify);
    let text = sp;
    if (this.mode === 'scan') {
      const tk = token(16);
      this.mgr.trackTokens.set(tk, { room: this.code, spotify: sp, exp: Date.now() + TOKEN_TTL });
      text = `${this.baseUrl}/t/${tk}`;
    }
    this.qrCache = { id, shows, svg: qr.toSvg(text, { label: 'QR-kode til afspillertelefonen' }) };
  }

  pairDevice() {
    const secret = token(18);
    this.devices.add(sha(secret));
    this.broadcast();
    return `${this.code}.${secret}`;
  }

  hasDevice(cookieVal) {
    const [code, secret] = String(cookieVal || '').split('.');
    return code === this.code && secret && this.devices.has(sha(secret));
  }

  resetPairing() {
    this.pairToken = token(16);
    this.devices.clear();
    this.pairSvg = null;
    this.broadcast();
  }

  // ---- Beskeder fra klienter ----
  handle(sock, msg) {
    const c = sock.ctx;
    this.touch();
    const isHost = c.role === 'host';
    const actingTeam = c.teamId ?? (isHost && this.solo ? this.teams[0].id : null);
    const g = this.g;
    const now = Date.now();
    let res = { ok: true };
    switch (msg.t) {
      case 'start': if (isHost) { res = this.start(); if (res.error) return sock.send(JSON.stringify({ t: 'error', code: res.error, detail: res.detail, have: res.have })); } return undefined;
      case 'kick': if (isHost && Number.isInteger(msg.teamId)) this.kick(msg.teamId); return undefined;
      case 'pair_reset': if (isHost) this.resetPairing(); return undefined;
      case 'qr': if (isHost && g) { res = engine.qrAgain(g); } break;
      case 'begin': if (isHost && g?.type === 'timeline') res = engine.beginTime(g, now); break;
      case 'reveal': if (isHost && g?.type === 'bingo') res = engine.bingoReveal(g); break;
      case 'next':
        if (isHost && g) res = g.type === 'timeline' ? engine.nextTurn(g) : engine.bingoNext(g, now);
        break;
      case 'end': if (isHost && g && !g.over) { engine.finish(g); } break;
      case 'place': if (actingTeam && g?.type === 'timeline') res = engine.place(g, actingTeam, msg.index); break;
      case 'lock': if (actingTeam && g?.type === 'timeline') { res = engine.lock(g, actingTeam, now); if (res.event) this.record(res.event); } break;
      case 'mark': if (actingTeam && g?.type === 'bingo') { res = engine.mark(g, actingTeam, msg.cell, now); if (res.event) this.record(res.event); } break;
      case 'claim': if (actingTeam && g?.type === 'bingo') { res = engine.claim(g, actingTeam); sock.send(JSON.stringify({ t: 'claim', bingo: res.bingo, removed: res.removed || [] })); } break;
      default: return undefined;
    }
    if (res && res.ok === false) return sock.send(JSON.stringify({ t: 'error', code: res.error }));
    return this.afterChange();
  }

  stateFor(sock) {
    const c = sock.ctx;
    const host = c.role === 'host';
    const teamId = c.teamId ?? (host && this.solo ? this.teams[0].id : null);
    const out = {
      t: 'state',
      now: Date.now(),
      room: {
        code: this.code, phase: this.phase, type: this.type, mode: this.mode, solo: this.solo, turnSeconds: this.turnSeconds,
        teams: this.teams.map((t) => ({ id: t.id, name: t.name, online: [...this.sockets].some((s) => s.ctx.teamId === t.id) })),
      },
      you: { role: c.role, teamId },
      game: this.g ? engine.view(this.g, { teamId, host }) : null,
    };
    if (host) {
      out.host = { paired: this.devices.size > 0, joinUrl: this.joinUrl, packs: this.packIds };
      if (this.phase === 'lobby') {
        this.joinSvg = this.joinSvg || qr.toSvg(this.joinUrl, { label: 'QR-kode til at deltage' });
        out.host.joinQr = this.joinSvg;
      }
      if (this.mode === 'scan' && !this.devices.size) {
        this.pairSvg = this.pairSvg || qr.toSvg(this.pairUrl, { label: 'QR-kode til at parre afspillertelefonen' });
        out.host.pairQr = this.pairSvg;
      }
      if (this.qrCache) out.host.trackQr = this.qrCache.svg;
    }
    return JSON.stringify(out);
  }

  broadcast() {
    for (const s of this.sockets) if (!s.closed) s.send(this.stateFor(s));
  }

  close() {
    clearTimeout(this.timer);
    if (this.gameId && this.phase !== 'over' && this.g) {
      this.mgr.store.endGame(this.gameId, null, this.g.teams.map((t) => [this.dbTeams.get(t.id), this.scoreOf(t)]));
    }
    for (const s of this.sockets) s.close(1001);
  }
}

class RoomManager {
  constructor({ store, getPack, settings }) {
    this.store = store;
    this.getPack = getPack;
    this.settings = settings;
    this.rooms = new Map();
    this.trackTokens = new Map();
    this.sweeper = setInterval(() => this.sweep(), 5 * 60 * 1000);
    this.sweeper.unref();
  }

  create(hostId, opts) {
    if (this.rooms.size >= MAX_ROOMS) return { error: 'busy' };
    const mine = [...this.rooms.values()].filter((r) => r.hostId === hostId && r.phase !== 'over').length;
    if (mine >= MAX_ROOMS_PER_HOST) return { error: 'too_many_rooms' };
    const code = newCode((c) => this.rooms.has(c));
    const room = new Room(this, { ...opts, hostId, code });
    this.rooms.set(code, room);
    return { room };
  }

  get(code) { return this.rooms.get(String(code || '').toUpperCase()); }

  byPairToken(tk) {
    for (const r of this.rooms.values()) if (r.pairToken === tk) return r;
    return null;
  }

  useTrackToken(tk, deviceCookie) {
    const e = this.trackTokens.get(tk);
    this.trackTokens.delete(tk);
    if (!e || e.exp < Date.now()) return { error: 'expired' };
    const room = this.rooms.get(e.room);
    if (!room || !room.hasDevice(deviceCookie)) return { error: 'not_paired' };
    return { url: e.spotify };
  }

  sweep() {
    const now = Date.now();
    for (const [code, r] of this.rooms) {
      if (now - r.lastActive > IDLE_MS) {
        r.close();
        this.rooms.delete(code);
      }
    }
    for (const [k, v] of this.trackTokens) if (v.exp < now) this.trackTokens.delete(k);
    this.store.purgeSessions();
  }

  // Tilslut en socket efter 'hello'
  attach(sock, user, hello) {
    const room = this.get(hello.code);
    if (!room) return sock.send(JSON.stringify({ t: 'error', code: 'no_room' }));
    if (hello.role === 'host') {
      if (!user || (user.id !== room.hostId && user.role !== 'owner')) return sock.send(JSON.stringify({ t: 'error', code: 'forbidden' }));
      sock.ctx = { role: 'host', room: room.code };
    } else {
      const team = room.teams.find((t) => t.token && t.token === hello.token);
      if (!team) return sock.send(JSON.stringify({ t: 'error', code: 'bad_token' }));
      sock.ctx = { role: 'team', teamId: team.id, room: room.code };
    }
    room.sockets.add(sock);
    sock.on('close', () => {
      room.sockets.delete(sock);
      room.broadcast();
    });
    return room.broadcast();
  }

  closeAll() {
    clearInterval(this.sweeper);
    for (const r of this.rooms.values()) r.close();
  }
}

module.exports = { RoomManager, Room };
