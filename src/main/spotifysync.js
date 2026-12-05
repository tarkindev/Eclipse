'use strict';

// Spotify sync: your recently played tracks from Spotify's Web API, from any
// device (your phone included), added to your listening history. Optional and
// off until you connect. Spotify only gives the last 50 plays, so Eclipse looks
// when it starts and every 15 minutes while it's open.
//
// Sign-in is OAuth with PKCE: no client secret, so nothing secret ships in the
// app. Spotify has to know the app, so you register your own (free) app in the
// Spotify Developer Dashboard and paste its Client ID. The sign-in opens in your
// browser and comes back to a one-time listener on 127.0.0.1. The refresh token
// is encrypted with Windows' data protection (Electron safeStorage) and kept
// next to the library.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const PORT = 43827;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = 'user-read-recently-played';
const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const RECENT_URL = 'https://api.spotify.com/v1/me/player/recently-played?limit=50';
const ME_URL = 'https://api.spotify.com/v1/me';
const SYNC_EVERY_MS = 15 * 60_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const CLIENT_ID_PATTERN = /^[0-9a-f]{32}$/i;

const clean = (s, max = 300) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Plays from a recently-played response, and the time they fully cover. */
function playsFromRecent(body, now = Date.now()) {
  const items = Array.isArray(body && body.items) ? body.items : [];
  const plays = [];
  let oldest = Infinity;
  for (const it of items) {
    const tr = it && it.track;
    const end = Date.parse(it && it.played_at);
    if (!tr || !Number.isFinite(end)) continue;
    const ms = Math.round(Number(tr.duration_ms) || 0);
    const start = end - ms;
    oldest = Math.min(oldest, start);
    const album = tr.album || {};
    const albumArtist = clean(album.artists && album.artists[0] && album.artists[0].name);
    const trackArtist = clean(tr.artists && tr.artists[0] && tr.artists[0].name);
    const play = { t: start, ms, track: clean(tr.name), artist: albumArtist || trackArtist, album: clean(album.name) };
    if (!play.track || !play.artist || !play.album || ms < 30_000) continue;
    plays.push(play);
  }
  // Spotify returns the 50 newest plays, so nothing in between is missing:
  // the time from the oldest one to now is fully covered.
  const range = Number.isFinite(oldest) ? [oldest, now] : null;
  return { plays, range, full: items.length >= 50 };
}

class SpotifySync extends EventEmitter {
  /**
   * @param {{ dir: string, prefs: any, plays: any, clientId: () => string, safeStorage: any, openExternal: (url: string) => void }} opts
   */
  constructor({ dir, prefs, plays, clientId, safeStorage, openExternal }) {
    super();
    this.tokenFile = path.join(dir, 'spotify-token.bin');
    this.prefs = prefs;
    this.plays = plays;
    this.clientId = clientId;
    this.safeStorage = safeStorage;
    this.openExternal = openExternal;
    this.access = null; // { token, expires }
    this.timer = null;
    this.syncing = null;
    this.signIn = null; // { server, reject }
    this.state = { status: 'off', error: '', user: '' };
  }

  // -------------------------------------------------------------------------
  // The refresh token, encrypted on disk
  // -------------------------------------------------------------------------
  readRefresh() {
    try {
      const buf = fs.readFileSync(this.tokenFile);
      return this.safeStorage.isEncryptionAvailable() ? this.safeStorage.decryptString(buf) : '';
    } catch { return ''; }
  }

  writeRefresh(token) {
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Windows couldn’t protect the Spotify sign-in on this computer, so Eclipse won’t store it.');
    fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true });
    const tmp = `${this.tokenFile}.tmp`;
    fs.writeFileSync(tmp, this.safeStorage.encryptString(token));
    fs.renameSync(tmp, this.tokenFile);
  }

  connected() { return Boolean(this.readRefresh()); }

  setState(changes) {
    this.state = { ...this.state, ...changes };
    this.emit('status', this.info());
  }

  info() {
    const p = this.prefs.get('spotify');
    return {
      ...this.state,
      enabled: p.enabled,
      connected: this.connected(),
      lastSync: p.lastSync || null,
      gapFrom: p.gapFrom || null,
      gapTo: p.gapTo || null,
      hasClientId: Boolean(this.clientId()),
      redirectUri: REDIRECT_URI,
    };
  }

  // -------------------------------------------------------------------------
  // Starting and stopping
  // -------------------------------------------------------------------------
  start() {
    const p = this.prefs.get('spotify');
    if (!p.enabled || !this.connected() || !this.clientId()) { this.setState({ status: 'off' }); return; }
    this.setState({ status: 'idle', error: '' });
    this.syncNow().catch(() => {});
    clearInterval(this.timer);
    this.timer = setInterval(() => this.syncNow().catch(() => {}), SYNC_EVERY_MS);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.cancelSignIn();
  }

  /** Sign in to Spotify in the browser, then turn sync on. */
  async connect() {
    const clientId = this.clientId();
    if (!clientId) throw new Error('Paste the Client ID of your Spotify app first.');
    this.cancelSignIn();
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const stateParam = b64url(crypto.randomBytes(16));
    this.setState({ status: 'signing-in', error: '' });
    let code;
    try {
      code = await this.waitForCode(clientId, challenge, stateParam);
    } catch (err) {
      this.setState({ status: this.connected() ? 'idle' : 'off', error: err.message });
      throw err;
    }
    const tokens = await this.tokenRequest({
      grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier,
    });
    if (!tokens.refresh_token) throw new Error('Spotify didn’t return a sign-in that lasts. Try again.');
    this.writeRefresh(tokens.refresh_token);
    this.access = { token: tokens.access_token, expires: Date.now() + (Number(tokens.expires_in) || 3600) * 1000 };
    // A new account (or a first connection) starts with no gap to report.
    this.prefs.set('spotify', { enabled: true, gapFrom: 0, gapTo: 0 });
    try {
      const me = await this.api(ME_URL);
      this.setState({ user: clean(me.display_name || me.id, 80) });
    } catch { /* the name is only for show */ }
    this.start();
    return this.info();
  }

  /** Forget the sign-in and stop syncing. Plays already synced stay unless removed too. */
  disconnect({ removePlays = false } = {}) {
    this.stop();
    this.access = null;
    try { fs.rmSync(this.tokenFile, { force: true }); } catch { /* already gone */ }
    this.prefs.set('spotify', { enabled: false, lastSync: 0, gapFrom: 0, gapTo: 0 });
    if (removePlays) this.plays.clearSynced();
    this.setState({ status: 'off', error: '', user: '' });
    return this.info();
  }

  cancelSignIn() {
    const s = this.signIn;
    this.signIn = null;
    if (!s) return;
    try { s.server.close(); } catch { /* closed */ }
    s.reject(new Error('Sign-in canceled.'));
  }

  /** Open Spotify's sign-in in the browser and wait for it to come back to 127.0.0.1. */
  waitForCode(clientId, challenge, stateParam) {
    return new Promise((resolve, reject) => {
      const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>Eclipse</title><body style="font:16px system-ui;background:#000;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="max-width:28em;text-align:center"><h1 style="font-weight:600">${title}</h1><p style="color:#aaa">${text}</p></div>`;
      let timeout = null;
      const finish = (err, code) => {
        clearTimeout(timeout);
        if (this.signIn && this.signIn.server === server) this.signIn = null;
        setTimeout(() => { try { server.close(); } catch { /* closed */ } }, 500);
        if (err) reject(err); else resolve(code);
      };
      const server = http.createServer((req, res) => {
        const u = new URL(req.url, REDIRECT_URI);
        if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
        const err = u.searchParams.get('error');
        const code = u.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (u.searchParams.get('state') !== stateParam) {
          res.end(page('That didn’t work', 'This sign-in didn’t come from Eclipse. Start again from Eclipse.'));
          return;
        }
        if (err || !code) {
          res.end(page('Not connected', 'Spotify wasn’t connected. You can close this tab.'));
          finish(new Error(err === 'access_denied' ? 'Spotify wasn’t connected: access was declined.' : `Spotify sign-in failed (${err || 'no code'}).`));
          return;
        }
        res.end(page('Spotify connected', 'You can close this tab and go back to Eclipse.'));
        finish(null, code);
      });
      server.on('error', (e) => finish(new Error(e.code === 'EADDRINUSE'
        ? `Port ${PORT} is in use by another program, so the sign-in can’t come back to Eclipse. Close it and try again.`
        : `Couldn’t start the sign-in (${e.message}).`)));
      server.listen(PORT, '127.0.0.1', () => {
        const q = new URLSearchParams({
          client_id: clientId, response_type: 'code', redirect_uri: REDIRECT_URI, scope: SCOPE,
          code_challenge_method: 'S256', code_challenge: challenge, state: stateParam,
        });
        this.openExternal(`${AUTH_URL}?${q}`);
      });
      timeout = setTimeout(() => finish(new Error('The Spotify sign-in timed out. Try again.')), SIGN_IN_TIMEOUT_MS);
      this.signIn = { server, reject: (e) => finish(e) };
    });
  }

  // -------------------------------------------------------------------------
  // Talking to Spotify
  // -------------------------------------------------------------------------
  async tokenRequest(params) {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(15_000),
    });
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !body || !body.access_token) {
      const e = new Error(body && body.error === 'invalid_grant'
        ? 'Spotify ended Eclipse’s sign-in. Connect again.'
        : body && body.error === 'invalid_client'
          ? 'Spotify didn’t recognize the Client ID. Check it in your Spotify app’s settings.'
          : `Spotify sign-in failed (${(body && (body.error_description || body.error)) || `HTTP ${res.status}`}).`);
      e.signedOut = Boolean(body && body.error === 'invalid_grant');
      throw e;
    }
    return body;
  }

  async accessToken() {
    if (this.access && this.access.expires - 60_000 > Date.now()) return this.access.token;
    const refresh = this.readRefresh();
    if (!refresh) { const e = new Error('Not connected to Spotify.'); e.signedOut = true; throw e; }
    const tokens = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh, client_id: this.clientId() });
    if (tokens.refresh_token && tokens.refresh_token !== refresh) this.writeRefresh(tokens.refresh_token);
    this.access = { token: tokens.access_token, expires: Date.now() + (Number(tokens.expires_in) || 3600) * 1000 };
    return this.access.token;
  }

  async api(url) {
    const token = await this.accessToken();
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401) { this.access = null; throw new Error('Spotify rejected the sign-in. Try again, or connect again.'); }
    if (res.status === 403) {
      throw new Error('Spotify refused. In the Spotify Developer Dashboard, add your Spotify account under your app’s User Management, then connect again.');
    }
    if (res.status === 429) throw new Error('Spotify asked Eclipse to slow down. It will try again later.');
    if (!res.ok) throw new Error(`Spotify returned HTTP ${res.status}.`);
    return res.json();
  }

  /** Fetch recent plays and add the new ones. */
  syncNow() {
    if (this.syncing) return this.syncing;
    this.syncing = (async () => {
      this.setState({ status: 'syncing', error: '' });
      try {
        const now = Date.now();
        const body = await this.api(RECENT_URL);
        const { plays, range, full } = playsFromRecent(body, now);
        const p = this.prefs.get('spotify');
        // 50 plays newer than the last sync means some may have been missed in between.
        const changes = { lastSync: now };
        if (p.lastSync && full && range && range[0] > p.lastSync) { changes.gapFrom = p.lastSync; changes.gapTo = range[0]; }
        const added = this.plays.addSynced(plays, range);
        this.prefs.set('spotify', changes);
        this.setState({ status: 'idle', error: '' });
        return { added };
      } catch (err) {
        if (err.signedOut) {
          try { fs.rmSync(this.tokenFile, { force: true }); } catch { /* gone */ }
          this.stop();
          this.prefs.set('spotify', { enabled: false });
          this.setState({ status: 'off', error: err.message, user: '' });
        } else {
          this.setState({ status: 'idle', error: err.name === 'TimeoutError' ? 'Spotify didn’t respond in time. Eclipse will try again.' : err.message });
        }
        throw err;
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing;
  }
}

module.exports = { SpotifySync, playsFromRecent, CLIENT_ID_PATTERN, REDIRECT_URI };
