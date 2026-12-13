'use strict';
// Pakkebygger: finder Spotify-id (søgning) og første udgivelsesår (MusicBrainz).
// fetch og sleep kan indsættes udefra, så modulen kan testes uden netværk.
const cfg = require('./config');

const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Builder {
  constructor({ fetch: f = globalThis.fetch, sleep: sl = sleep, clientId = cfg.spotify.id, clientSecret = cfg.spotify.secret, contact = cfg.contact, version = '0.1.0' } = {}) {
    Object.assign(this, { f, sleep: sl, clientId, clientSecret, contact, version });
    this.tokenVal = null;
    this.tokenExp = 0;
    this.lastMb = 0;
  }

  get ua() { return `MusicQuiz/${this.version} (${this.contact || 'kontakt-ikke-sat'})`; }
  get ready() { return Boolean(this.clientId && this.clientSecret); }

  async spotifyToken() {
    if (this.tokenVal && Date.now() < this.tokenExp - 30000) return this.tokenVal;
    const auth = Buffer.from(`${this.clientId}:${this.clientSecret}`).toString('base64');
    const r = await this.f('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    if (!r.ok) throw new Error(`Spotify-login fejlede (${r.status})`);
    const j = await r.json();
    this.tokenVal = j.access_token;
    this.tokenExp = Date.now() + (j.expires_in || 3600) * 1000;
    return this.tokenVal;
  }

  async spotifySearch(artist, title) {
    const q = `track:${title} artist:${artist}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const tk = await this.spotifyToken();
      const r = await this.f(`https://api.spotify.com/v1/search?type=track&limit=10&q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${tk}` } });
      if (r.status === 429) {
        await this.sleep((Number(r.headers?.get?.('retry-after')) || 2) * 1000);
        continue;
      }
      if (!r.ok) throw new Error(`Spotify-søgning fejlede (${r.status})`);
      const j = await r.json();
      return (j.tracks?.items || []).map((i) => ({
        id: i.id, title: i.name, artist: (i.artists || []).map((a) => a.name).join(', '),
        explicit: Boolean(i.explicit), isrc: i.external_ids?.isrc || '', albumYear: Number(String(i.album?.release_date || '').slice(0, 4)) || null,
      }));
    }
    throw new Error('Spotify svarer ikke (for mange kald)');
  }

  // Vælg bedste match: samme kunstner og titel, ellers ingen
  pick(items, artist, title) {
    const a = norm(artist);
    const t = norm(title);
    const scored = items.map((i) => {
      let s = 0;
      if (norm(i.title) === t) s += 2;
      else if (norm(i.title).startsWith(t) || t.startsWith(norm(i.title))) s += 1;
      const ia = norm(i.artist);
      if (ia === a || ia.includes(a) || a.includes(ia)) s += 2;
      if (/remaster|live|karaoke|tribute|version|remix/i.test(i.title) && !/remaster/i.test(title)) s -= 1;
      return { i, s };
    }).sort((x, y) => y.s - x.s);
    return scored[0] && scored[0].s >= 3 ? scored[0].i : null;
  }

  async mbYear(isrc, artist, title) {
    const wait = 1100 - (Date.now() - this.lastMb);
    if (wait > 0) await this.sleep(wait);
    this.lastMb = Date.now();
    const url = isrc
      ? `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(`isrc:${isrc}`)}&fmt=json&limit=5`
      : `https://musicbrainz.org/ws/2/recording?query=${encodeURIComponent(`recording:"${title}" AND artist:"${artist}"`)}&fmt=json&limit=5`;
    const r = await this.f(url, { headers: { 'User-Agent': this.ua, Accept: 'application/json' } });
    if (!r.ok) return null;
    const j = await r.json();
    const years = (j.recordings || []).map((x) => Number(String(x['first-release-date'] || '').slice(0, 4))).filter((y) => y >= 1900);
    return years.length ? Math.min(...years) : null;
  }

  // Berig én række. Ændrer aldrig rækker, der allerede har Spotify-id og årstal fra en kilde.
  async enrich(t) {
    const out = { ...t };
    const flags = [];
    if (!out.spotify_id) {
      const hit = this.pick(await this.spotifySearch(out.artist, out.title), out.artist, out.title);
      if (!hit) return { ...out, flag: 'not_found' };
      out.spotify_id = hit.id;
      out.isrc = hit.isrc;
      out.explicit = hit.explicit;
      out.spotifyYear = hit.albumYear;
    }
    if (out.year_source !== 'musicbrainz') {
      const mb = await this.mbYear(out.isrc, out.artist, out.title);
      if (mb) {
        out.year = mb;
        out.year_source = 'musicbrainz';
        if (out.spotifyYear && Math.abs(out.spotifyYear - mb) > 1) flags.push('year_mismatch');
      } else if (out.spotifyYear) {
        out.year = out.spotifyYear;
        out.year_source = 'spotify';
        flags.push('year_unverified');
      }
    }
    delete out.spotifyYear;
    out.flag = flags[0] || (out.flag === 'check' ? 'check' : '');
    return out;
  }

  async run(tracks, onProgress = () => {}) {
    const res = [];
    let i = 0;
    for (const t of tracks) {
      try {
        res.push(t.spotify_id && t.year && t.year_source !== 'seed' ? t : await this.enrich(t));
      } catch (e) {
        res.push({ ...t, flag: 'error' });
        onProgress({ i: ++i, total: tracks.length, error: e.message });
        continue;
      }
      onProgress({ i: ++i, total: tracks.length });
    }
    return res;
  }
}

module.exports = { Builder, norm };
