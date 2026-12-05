'use strict';

// SMTC integration.
//  - State and transport control: win-media-control-enhanced (PowerShell-backed).
//  - Artwork: our own long-running helper (smtc-artwork.ps1), because the
//    package's thumbnail reader returns empty data under Windows PowerShell 5.1.

const { spawn } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const readline = require('node:readline');
const { EventEmitter } = require('node:events');

const POLL_VISIBLE_MS = 1500;
const POLL_HIDDEN_MS = 4000;
const ART_RETRY_MS = 2500;

const EMPTY_STATE = Object.freeze({ status: 'empty' });

const KNOWN_APPS = {
  spotify: 'Spotify',
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  opera: 'Opera',
  brave: 'Brave',
  vlc: 'VLC',
  zunemusic: 'Media Player',
  'microsoft.zunemusic': 'Media Player',
  applemusic: 'Apple Music',
  applemusicwin: 'Apple Music',
  itunes: 'iTunes',
  foobar2000: 'foobar2000',
  tidal: 'TIDAL',
  deezer: 'Deezer',
};

/** Turn an AppUserModelId into something presentable, or '' if it is opaque. */
function friendlyAppName(appId) {
  if (!appId) return '';
  let name = appId.includes('!') ? appId.split('!').pop() : appId;
  // Store apps often end in a generic "!App" (AppleInc.AppleMusicWin_nzyj5cx40ttap!App): name the package instead.
  if (/^app$/i.test(name) && appId.includes('!')) name = appId.split('!')[0].replace(/_[a-z0-9]+$/i, '');
  name = name.replace(/\.exe$/i, '');
  if (/^[0-9A-F]{12,}$/i.test(name)) return ''; // opaque hash (browser tabs, PWAs)
  const known = KNOWN_APPS[name.toLowerCase()];
  if (known) return known;
  if (name.includes('.')) name = name.split('.').pop();
  if (KNOWN_APPS[name.toLowerCase()]) return KNOWN_APPS[name.toLowerCase()];
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Parse ConvertTo-Json's "/Date(1700000000000)/" (or an ISO string) to epoch ms. */
function parseDotNetDate(value) {
  if (typeof value !== 'string') return 0;
  const m = /\/Date\((-?\d+)(?:[+-]\d+)?\)\//.exec(value);
  if (m) return Number(m[1]);
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

class ArtworkHelper {
  constructor() {
    this.proc = null;
    this.pending = new Map();
    this.nextId = 1;
    this.ready = null;
  }

  start() {
    if (this.proc) return this.ready;
    const script = path.join(__dirname, 'smtc-artwork.ps1');
    // -ExecutionPolicy Bypass applies to this child process only; no system setting changes.
    this.proc = spawn('powershell.exe', ['-MTA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.ready = new Promise((resolve) => { this.resolveReady = resolve; });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      const tab = line.indexOf('\t');
      if (tab < 0) return;
      const id = line.slice(0, tab);
      const data = line.slice(tab + 1);
      if (id === 'ready') { this.resolveReady(true); return; }
      const cb = this.pending.get(id);
      if (cb) { this.pending.delete(id); cb(data); }
    });
    let stderr = '';
    this.proc.stderr.on('data', (d) => { stderr += d.toString(); });
    this.proc.on('exit', (code) => {
      if (code) console.error(`[eclipse] artwork helper exited (${code}): ${stderr.trim().slice(0, 500)}`);
      this.resolveReady(false);
      for (const cb of this.pending.values()) cb('');
      this.pending.clear();
      this.proc = null;
    });
    this.proc.on('error', (err) => console.error('[eclipse] artwork helper failed to start:', err.message));
    return this.ready;
  }

  async read(appId) {
    if (!(await this.start())) return '';
    return new Promise((resolve) => {
      const id = String(this.nextId++);
      const timer = setTimeout(() => { this.pending.delete(id); resolve(''); }, 8000);
      this.pending.set(id, (data) => { clearTimeout(timer); resolve(data); });
      this.proc.stdin.write(`${id}\t${(appId || '').replace(/[\t\r\n]/g, '')}\n`);
    });
  }

  stop() {
    if (this.proc) { this.proc.stdin.end(); this.proc.kill(); this.proc = null; }
  }
}

class MediaService extends EventEmitter {
  constructor() {
    super();
    this.state = EMPTY_STATE;
    this.artwork = { trackKey: null, dataUrl: '' };
    this.art = new ArtworkHelper();
    this.interval = POLL_VISIBLE_MS;
    this.timer = null;
    this.inFlight = false;
    this.again = false;
    this.stopped = false;
    this.lastRawPosition = null;
    this.lastError = null;
  }

  async start() {
    // The package ships inside the exe, not with the (updatable) app code, so ask the shell where it is.
    const shell = global.eclipseShell;
    this.wmc = await import(shell ? pathToFileURL(shell.resolveDependency('win-media-control-enhanced')).href : 'win-media-control-enhanced');
    this.art.start();
    this.tick();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.art.stop();
  }

  setVisible(visible) {
    this.interval = visible ? POLL_VISIBLE_MS : POLL_HIDDEN_MS;
    if (visible) this.refreshSoon(0);
  }

  refreshSoon(delay = 250) {
    if (this.stopped) return;
    if (this.inFlight) { this.again = true; return; }
    this.schedule(delay);
  }

  schedule(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), delay);
  }

  async tick() {
    if (this.stopped) return;
    if (this.inFlight) { this.again = true; return; }
    this.inFlight = true;
    try {
      await this.poll();
      this.lastError = null;
    } catch (err) {
      if (this.lastError !== err.message) console.error('[eclipse] SMTC poll failed:', err.message);
      this.lastError = err.message;
    } finally {
      this.inFlight = false;
    }
    const delay = this.again ? 0 : this.interval;
    this.again = false;
    this.schedule(delay);
  }

  async poll() {
    const snap = await this.wmc.getCurrentSessionSnapshot();
    const next = this.normalize(snap);
    const prev = this.state;
    this.hasPolled = true;
    this.polledAt = Date.now();
    if (JSON.stringify(next) !== JSON.stringify(prev)) {
      this.state = next;
      this.emit('state', next);
    }
    if (next.status === 'active' && next.trackKey !== this.artwork.trackKey) {
      this.loadArtwork(next, snap.media && snap.media.thumbnailDataUrl);
    } else if (next.status === 'empty' && this.artwork.trackKey !== null) {
      this.artwork = { trackKey: null, dataUrl: '' };
      this.emit('artwork', this.artwork);
    }
  }

  normalize(snap) {
    if (!snap || !snap.session) return EMPTY_STATE;
    const status = String((snap.playback && snap.playback.status) || '').toLowerCase();
    const media = snap.media || {};
    const title = (media.title || '').trim();
    if (!title || status === 'closed' || status === 'stopped') return EMPTY_STATE;

    const artist = (media.artist || media.albumArtist || '').trim();
    const album = (media.album || '').trim();
    const appId = snap.session.appId || '';
    const trackKey = [appId, title, artist, album].join('\u0001');
    const playing = status === 'playing';
    const tl = (snap.playback && snap.playback.timeline) || {};
    const start = Number(tl.startMs) || 0;
    const end = Number(tl.endMs) || 0;
    const durationMs = Math.max(0, end - start);
    const raw = Math.max(0, (Number(tl.positionMs) || 0) - start);
    const caps = snap.capabilities || (snap.playback && snap.playback.controls) || {};

    // Apps only refresh their timeline occasionally. SMTC records when the
    // position was last reported, so anchor extrapolation to that moment.
    const now = Date.now();
    const prev = this.state;
    let positionMs = raw;
    let receivedAt = now;
    const updatedAt = parseDotNetDate(snap.raw && snap.raw.timeline && snap.raw.timeline.LastUpdatedTime);
    if (updatedAt && updatedAt <= now + 1000 && now - updatedAt < Math.max(durationMs, 60000)) {
      receivedAt = Math.min(updatedAt, now);
    } else if (prev.status === 'active' && prev.trackKey === trackKey && prev.playing === playing && raw === this.lastRawPosition) {
      // No timestamp: keep the previous anchor while the position hasn't moved.
      positionMs = prev.positionMs;
      receivedAt = prev.receivedAt;
    }
    this.lastRawPosition = raw;

    return {
      status: 'active',
      trackKey,
      appId,
      appName: friendlyAppName(appId),
      title,
      artist,
      albumArtist: (media.albumArtist || '').trim(),
      album,
      playing,
      positionMs,
      durationMs,
      receivedAt,
      canPlayPause: Boolean(caps.canPlay || caps.canPause),
      canNext: Boolean(caps.canNext),
      canPrevious: Boolean(caps.canPrevious),
    };
  }

  async loadArtwork(state, packageDataUrl) {
    const { trackKey, appId } = state;
    this.artwork = { trackKey, dataUrl: '' };
    const apply = (dataUrl) => {
      if (this.artwork.trackKey !== trackKey || dataUrl === this.artwork.dataUrl) return;
      this.artwork = { trackKey, dataUrl };
      this.emit('artwork', this.artwork);
    };
    apply(packageDataUrl || (await this.art.read(appId)));
    // Apps often publish new metadata a moment before the new artwork. Check
    // once more so a stale or missing image gets corrected.
    setTimeout(async () => {
      if (this.stopped || this.artwork.trackKey !== trackKey) return;
      apply(await this.art.read(appId));
    }, ART_RETRY_MS);
  }

  /**
   * Pause or resume one app's playback, by its app ID. Unlike play/pause on
   * the current session, this can't start something that was already paused
   * or reach a different app.
   */
  async setPlaying(appId, playing) {
    if (!this.wmc || !appId) return false;
    try {
      const result = await this.wmc[playing ? 'play' : 'pause'](String(appId));
      this.refreshSoon(150);
      setTimeout(() => this.refreshSoon(0), 900);
      return Array.isArray(result && result.success) && result.success.length > 0;
    } catch (err) {
      console.error('[eclipse] media control:', err.message);
      return false;
    }
  }

  async command(action) {
    if (!this.wmc) return { ok: false, error: 'Media service not ready' };
    const fn = { playPause: 'togglePlayPause', next: 'next', previous: 'previous' }[action];
    if (!fn) return { ok: false, error: `Unknown action ${action}` };
    try {
      const result = await this.wmc[fn]();
      this.refreshSoon(150);
      setTimeout(() => this.refreshSoon(0), 900); // apps can take a beat to report the change
      const ok = Array.isArray(result && result.success) && result.success.length > 0;
      return { ok, error: ok ? null : 'The current app did not accept the command' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}

module.exports = { MediaService, friendlyAppName };
