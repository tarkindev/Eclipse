'use strict';

// Discord Rich Presence. Eclipse talks to the Discord desktop app through its
// local IPC pipe (no dependency), and Discord shows the activity on your
// profile. Off until you turn it on. Covers saved on this computer reach it as
// uploaded copies (publiccovers.js); everything else stays on the pipe.
// The application ID decides the name and art Discord shows. Eclipse has its
// own; you can use yours instead under Settings (or in config.local.json).

const net = require('node:net');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const RETRY_MS = 15_000;
const DEBOUNCE_MS = 500;
const MIN_GAP_MS = 4_000;   // Discord allows 5 activity updates per 20 s
const DRIFT_MS = 3_000;     // ignore progress-bar jitter smaller than this
const INVALID_CLIENT_ID = 4000;
const FALLBACK_IMAGE = 'eclipse'; // optional art asset uploaded to the Discord app
// Eclipse's own Discord application. Not a secret: Discord shows it to anyone who sees the status.
const DEFAULT_CLIENT_ID = '1578298889327616040';
const CLIENT_ID_PATTERN = /^\d{15,25}$/;

const PIPES = Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);

function encode(op, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** Discord wants 2–128 characters; pad one-character text and trim long text. */
function text(value, max = 128) {
  let s = String(value || '').replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  if (s.length > max) s = `${s.slice(0, max - 1).trimEnd()}…`;
  return s.length < 2 ? `${s}⠀` : s;
}

const stars = (rating) => '★'.repeat(Math.floor(rating / 2)) + (rating % 2 ? '½' : '');

const VIEW_DETAILS = {
  home: 'On the home screen',
  library: 'Browsing the library',
  lists: 'Looking over lists',
  map: 'Exploring the taste map',
  taste: 'Reading the taste profile',
  import: 'In settings',
};

/**
 * The activity to show, or null to show nothing.
 * Music from your library wins: `album` is the library entry for what's
 * playing (its album, or the unreleased single itself). Anything else that
 * plays stays off your profile, and Eclipse shows which view is open.
 * @param {{ media: object, album: object|null, view: { name: string, comparing: boolean },
 *           prefs: { showListening: boolean, showRatings: boolean }, since: number, rated: number }} input
 */
function buildActivity({ media, album, view, prefs, since, rated }) {
  if (prefs.showListening && album && media && media.status === 'active' && media.playing && media.title) {
    const rating = prefs.showRatings && album.rating ? stars(album.rating) : '';
    const by = media.artist ? `by ${media.artist}` : '';
    const state = rating ? [text(by, 128 - rating.length - 3), rating].filter(Boolean).join(' · ') : by;
    const activity = {
      type: 2, // "Listening to"
      details: text(media.title),
      state: text(state),
      assets: {
        // Discord only shows https links; main.js swaps a local cover for its uploaded copy.
        large_image: (/^https:/.test(album.image || '') && album.image) || FALLBACK_IMAGE,
        large_text: text(media.album || album.title || 'Eclipse'),
      },
    };
    if (media.durationMs > 0) {
      const start = Math.round((media.receivedAt - media.positionMs) / 1000) * 1000;
      activity.timestamps = { start, end: start + media.durationMs };
    }
    if (album.mbid) {
      activity.buttons = [{ label: 'Album on MusicBrainz', url: `https://musicbrainz.org/release-group/${album.mbid}` }];
    }
    return activity;
  }
  const name = view && view.name;
  return {
    type: 0, // "Playing"
    details: text(view && view.comparing && name === 'map' ? 'Comparing tastes on the map' : VIEW_DETAILS[name] || 'Rating albums'),
    state: rated > 0 ? text(`${rated.toLocaleString('en-US')} album${rated === 1 ? '' : 's'} rated`) : undefined,
    timestamps: { start: since },
    assets: { large_image: FALLBACK_IMAGE, large_text: 'Eclipse' },
  };
}

/** Same activity apart from a progress bar that moved by less than DRIFT_MS. */
function sameActivity(a, b) {
  if (!a || !b) return a === b;
  const strip = (x) => JSON.stringify({ ...x, timestamps: undefined });
  if (strip(a) !== strip(b)) return false;
  const ta = a.timestamps || {};
  const tb = b.timestamps || {};
  return Math.abs((ta.start || 0) - (tb.start || 0)) < DRIFT_MS && Math.abs((ta.end || 0) - (tb.end || 0)) < DRIFT_MS;
}

/**
 * Connection to the Discord app. Status: off, no-client-id, connecting,
 * not-running, connected (with user) or rejected (bad application ID).
 */
class DiscordPresence extends EventEmitter {
  /** @param {{ clientId: () => string, pipes?: string[] }} opts */
  constructor(opts) {
    super();
    this.readClientId = opts.clientId;
    this.pipes = opts.pipes || PIPES;
    this.enabled = false;
    this.socket = null;
    this.connecting = false;
    this.ready = false;
    this.status = { state: 'off', user: '' };
    this.activity = null;
    this.sent = null;
    this.sentAt = 0;
    this.sendTimer = null;
    this.retryTimer = null;
    this.inbox = Buffer.alloc(0);
    this.pending = new Map(); // nonce → activity sent
    this.noType = false;      // Discord build that refuses activity.type
  }

  setStatus(state, user = '') {
    if (this.status.state === state && this.status.user === user) return;
    this.status = { state, user };
    this.emit('status', this.status);
  }

  /** Turn presence on or off. Safe to call repeatedly; re-reads the application ID. */
  configure({ enabled }) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      clearTimeout(this.retryTimer);
      this.close();
      this.setStatus('off');
      return;
    }
    if (this.socket || this.connecting) return;
    if (this.status.state === 'rejected' && this.clientId === this.readClientId()) return;
    this.connect();
  }

  /** The application ID changed: reconnect with the new one. */
  restart() {
    clearTimeout(this.retryTimer);
    if (this.connecting) { this.restartPending = true; return; }
    this.close();
    this.status = { state: 'off', user: '' };
    if (this.enabled) this.connect(); else this.emit('status', this.status);
  }

  setActivity(activity) {
    this.activity = activity;
    if (!this.sendTimer) this.sendTimer = setTimeout(() => this.flush(), DEBOUNCE_MS);
  }

  async connect() {
    clearTimeout(this.retryTimer);
    this.clientId = this.readClientId();
    if (!this.clientId) { this.setStatus('no-client-id'); return; }
    this.connecting = true;
    if (this.status.state !== 'not-running') this.setStatus('connecting');
    let socket = null;
    for (const pipe of this.pipes) {
      socket = await new Promise((resolve) => {
        const s = net.createConnection(pipe);
        const fail = () => { s.destroy(); resolve(null); };
        s.once('error', fail);
        s.once('connect', () => { s.off('error', fail); resolve(s); });
      });
      if (socket) break;
    }
    this.connecting = false;
    if (!this.enabled) { if (socket) socket.destroy(); return; }
    if (this.restartPending) { this.restartPending = false; if (socket) socket.destroy(); this.connect(); return; }
    if (!socket) { this.setStatus('not-running'); this.retryLater(); return; }
    this.attach(socket);
  }

  retryLater() {
    clearTimeout(this.retryTimer);
    if (this.enabled) this.retryTimer = setTimeout(() => this.connect(), RETRY_MS);
  }

  attach(socket) {
    this.socket = socket;
    this.inbox = Buffer.alloc(0);
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('error', () => {}); // 'close' follows and handles it
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.ready = false;
      this.sent = null;
      this.pending.clear();
      if (!this.enabled || this.status.state === 'rejected') return;
      this.setStatus('not-running');
      this.retryLater();
    });
    this.write(OP.HANDSHAKE, { v: 1, client_id: this.clientId });
  }

  write(op, payload) {
    if (this.socket && !this.socket.destroyed) this.socket.write(encode(op, payload));
  }

  receive(chunk) {
    this.inbox = Buffer.concat([this.inbox, chunk]);
    while (this.inbox.length >= 8) {
      const op = this.inbox.readInt32LE(0);
      const len = this.inbox.readInt32LE(4);
      if (this.inbox.length < 8 + len) return;
      let payload = null;
      try { payload = JSON.parse(this.inbox.subarray(8, 8 + len).toString('utf8')); } catch { /* ignore a bad frame */ }
      this.inbox = this.inbox.subarray(8 + len);
      this.handle(op, payload || {});
    }
  }

  handle(op, msg) {
    if (op === OP.PING) { this.write(OP.PONG, msg); return; }
    if (op === OP.CLOSE) {
      if (msg.code === INVALID_CLIENT_ID) this.reject(msg.message);
      else console.error(`[eclipse] Discord closed the connection: ${msg.message || msg.code}`);
      if (this.socket) this.socket.destroy();
      return;
    }
    if (op !== OP.FRAME) return;
    if (msg.cmd === 'DISPATCH' && msg.evt === 'READY') {
      this.ready = true;
      this.sent = null;
      const user = (msg.data && msg.data.user) || {};
      this.setStatus('connected', user.global_name || user.username || '');
      this.flush();
      return;
    }
    if (msg.evt !== 'ERROR') { this.pending.delete(msg.nonce); return; }
    const err = msg.data || {};
    if (!this.ready && err.code === INVALID_CLIENT_ID) { this.reject(err.message); return; }
    const activity = this.pending.get(msg.nonce);
    this.pending.delete(msg.nonce);
    if (activity && activity.type != null && !this.noType) {
      // Older Discord builds refuse activity types over RPC; send it without.
      this.noType = true;
      this.sent = null;
      this.flush();
      return;
    }
    console.error(`[eclipse] Discord rejected the activity: ${err.message || err.code}`);
  }

  reject(message) {
    console.error(`[eclipse] Discord rejected the application ID: ${message || 'invalid client ID'}`);
    this.setStatus('rejected');
  }

  flush() {
    clearTimeout(this.sendTimer);
    this.sendTimer = null;
    if (!this.ready) return;
    let activity = this.activity;
    if (activity && this.noType) activity = { ...activity, type: undefined };
    if (this.sent && sameActivity(activity, this.sent.activity)) return;
    if (!this.sent && !activity) { this.sent = { activity: null }; return; }
    const wait = this.sentAt + MIN_GAP_MS - Date.now();
    if (wait > 0) { this.sendTimer = setTimeout(() => this.flush(), wait); return; }
    const nonce = crypto.randomUUID();
    this.sent = { activity };
    this.sentAt = Date.now();
    if (activity) this.pending.set(nonce, activity);
    const args = activity ? { pid: process.pid, activity: JSON.parse(JSON.stringify(activity)) } : { pid: process.pid };
    this.write(OP.FRAME, { cmd: 'SET_ACTIVITY', args, nonce });
  }

  /** Disconnect. Discord clears the activity when the pipe closes. */
  close() {
    clearTimeout(this.sendTimer);
    this.sendTimer = null;
    this.ready = false;
    this.sent = null;
    if (this.socket) { const s = this.socket; this.socket = null; s.destroy(); }
  }

  stop() {
    this.enabled = false;
    clearTimeout(this.retryTimer);
    this.close();
  }
}

module.exports = { DiscordPresence, buildActivity, sameActivity, encode, OP, DEFAULT_CLIENT_ID, CLIENT_ID_PATTERN };
