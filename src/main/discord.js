'use strict';

// Discord Rich Presence. Eclipse talks to the Discord desktop app through its
// local IPC pipe (no dependency), and Discord shows the activity on your
// profile. Off until you turn it on. Covers saved on this computer reach it as
// uploaded copies (publiccovers.js); everything else stays on the pipe.
// The application ID decides the name and art Discord shows. Eclipse has its
// own; you can use yours instead under Settings (or in config.local.json).
// Discord opens one pipe for each account signed in on this computer, and says
// whose it is when greeted. The status goes to the account chosen under
// Settings and waits while that one isn't there; with none chosen, to the first.

const net = require('node:net');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2, PING: 3, PONG: 4 };
const RETRY_MS = 15_000;
const DEBOUNCE_MS = 500;
const MIN_GAP_MS = 4_000;   // Discord allows 5 activity updates per 20 s
const GREET_MS = 3_000;     // how long a pipe gets to say whose it is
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

/** The whole frames at the start of `buffer`, and what's left after them. */
function decode(buffer) {
  const frames = [];
  while (buffer.length >= 8) {
    const end = 8 + buffer.readInt32LE(4);
    if (buffer.length < end) break;
    let msg = null;
    try { msg = JSON.parse(buffer.subarray(8, end).toString('utf8')); } catch { /* ignore a bad frame */ }
    frames.push({ op: buffer.readInt32LE(0), msg: msg || {} });
    buffer = buffer.subarray(end);
  }
  return { frames, rest: buffer };
}

/**
 * Connect to a pipe and learn whose it is. Nothing shows on a profile from this.
 * Resolves with { socket, account: { id, name, username } }, the socket paused;
 * { rejected: message } for a bad application ID; or null when nobody answers.
 */
function greet(pipe, clientId) {
  return new Promise((resolve) => {
    const socket = net.createConnection(pipe);
    let inbox = Buffer.alloc(0);
    const done = (result) => {
      clearTimeout(timer);
      socket.off('data', read);
      socket.off('close', gone);
      if (result && result.socket) { socket.pause(); if (inbox.length) socket.unshift(inbox); } else socket.destroy();
      resolve(result);
    };
    const gone = () => done(null);
    const read = (chunk) => {
      const { frames, rest } = decode(Buffer.concat([inbox, chunk]));
      inbox = rest;
      for (const { op, msg } of frames) {
        if (op === OP.PING) { socket.write(encode(OP.PONG, msg)); continue; }
        if (op === OP.FRAME && msg.evt === 'READY') {
          const user = (msg.data && msg.data.user) || {};
          done({ socket, account: { id: String(user.id || ''), name: user.global_name || user.username || '', username: user.username || '' } });
          return;
        }
        const err = op === OP.CLOSE ? msg : msg.evt === 'ERROR' ? msg.data || {} : null;
        if (!err) continue;
        done(err.code === INVALID_CLIENT_ID ? { rejected: err.message || 'invalid client ID' } : null);
        return;
      }
    };
    const timer = setTimeout(gone, GREET_MS);
    socket.on('error', () => {}); // 'close' follows and handles it
    socket.on('close', gone);
    socket.on('data', read);
    socket.once('connect', () => socket.write(encode(OP.HANDSHAKE, { v: 1, client_id: clientId })));
  });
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
 * not-running, no-account (the chosen one isn't signed in), connected (with
 * user) or rejected (bad application ID). `accounts` are those signed in, as
 * last seen.
 */
class DiscordPresence extends EventEmitter {
  /** @param {{ clientId: () => string, account?: () => string, pipes?: string[] }} opts account: the chosen one's ID, or '' for any */
  constructor(opts) {
    super();
    this.readClientId = opts.clientId;
    this.readAccount = opts.account || (() => '');
    this.pipes = opts.pipes || PIPES;
    this.accounts = [];
    this.pipe = '';           // the one in use, and whose it is
    this.account = null;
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

  /** The application ID or the chosen account changed: reconnect. */
  restart() {
    clearTimeout(this.retryTimer);
    if (this.connecting) return; // connect() reads both again before settling
    this.close();
    this.status = { state: 'off', user: '' };
    if (this.enabled) this.connect(); else this.emit('status', this.status);
  }

  setActivity(activity) {
    this.activity = activity;
    if (!this.sendTimer) this.sendTimer = setTimeout(() => this.flush(), DEBOUNCE_MS);
  }

  setAccounts(accounts) {
    const list = accounts.filter((a, i) => a.id && accounts.findIndex((b) => b.id === a.id) === i);
    if (JSON.stringify(list) === JSON.stringify(this.accounts)) return;
    this.accounts = list;
    this.emit('accounts', list);
  }

  /** See again which accounts are signed in, leaving the connection in use alone. Works with the status off. */
  async look() {
    const clientId = this.readClientId();
    if (!clientId || this.connecting || this.looking) return;
    this.looking = true;
    const inUse = this.pipe;
    const found = await Promise.all(this.pipes.map((pipe) => (pipe === inUse ? { account: this.account } : greet(pipe, clientId))));
    for (const f of found) if (f && f.socket) f.socket.destroy();
    this.looking = false;
    if (this.connecting || this.pipe !== inUse) return; // connecting looks too, and knows better
    this.setAccounts(found.filter((f) => f && f.account).map((f) => f.account));
  }

  async connect() {
    clearTimeout(this.retryTimer);
    this.clientId = this.readClientId();
    if (!this.clientId) { this.setStatus('no-client-id'); return; }
    this.connecting = true;
    if (this.status.state !== 'not-running' && this.status.state !== 'no-account') this.setStatus('connecting');
    const found = await Promise.all(this.pipes.map((pipe) => greet(pipe, this.clientId)));
    this.connecting = false;
    const open = found.map((f, i) => ({ ...f, pipe: this.pipes[i] })).filter((f) => f.socket);
    const wanted = this.readAccount();
    const again = this.readClientId() !== this.clientId;
    const chosen = this.enabled && !again ? open.find((f) => !wanted || f.account.id === wanted) : null;
    for (const f of open) if (f !== chosen) f.socket.destroy();
    this.setAccounts(open.map((f) => f.account));
    if (!this.enabled) return;
    if (again) { this.connect(); return; }
    if (chosen) { this.attach(chosen); return; }
    const refused = found.find((f) => f && f.rejected);
    if (!open.length && refused) { this.reject(refused.rejected); return; }
    this.setStatus(open.length ? 'no-account' : 'not-running');
    this.retryLater();
  }

  retryLater() {
    clearTimeout(this.retryTimer);
    if (this.enabled) this.retryTimer = setTimeout(() => this.connect(), RETRY_MS);
  }

  attach({ socket, pipe, account }) {
    this.socket = socket;
    this.pipe = pipe;
    this.account = account;
    this.inbox = Buffer.alloc(0);
    this.ready = true;
    this.sent = null;
    const closed = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.pipe = '';
      this.ready = false;
      this.sent = null;
      this.pending.clear();
      if (!this.enabled) return;
      this.setStatus('not-running');
      this.retryLater();
    };
    if (socket.destroyed) { closed(); return; } // it went while the other pipes were answering
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('close', closed);
    socket.resume();
    this.setStatus('connected', account.name);
    this.flush();
  }

  write(op, payload) {
    if (this.socket && !this.socket.destroyed) this.socket.write(encode(op, payload));
  }

  receive(chunk) {
    const { frames, rest } = decode(Buffer.concat([this.inbox, chunk]));
    this.inbox = rest;
    for (const { op, msg } of frames) this.handle(op, msg);
  }

  handle(op, msg) {
    if (op === OP.PING) { this.write(OP.PONG, msg); return; }
    if (op === OP.CLOSE) {
      console.error(`[eclipse] Discord closed the connection: ${msg.message || msg.code}`);
      if (this.socket) this.socket.destroy();
      return;
    }
    if (op !== OP.FRAME) return;
    if (msg.evt === 'CURRENT_USER_UPDATE') {
      // Someone else signed in on this pipe: find the chosen account again.
      if (this.account && msg.data && msg.data.id && msg.data.id !== this.account.id) this.restart();
      return;
    }
    if (msg.evt !== 'ERROR') { this.pending.delete(msg.nonce); return; }
    const err = msg.data || {};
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
    this.pipe = '';
    this.pending.clear();
    if (this.socket) { const s = this.socket; this.socket = null; s.destroy(); }
  }

  stop() {
    this.enabled = false;
    clearTimeout(this.retryTimer);
    this.close();
  }
}

module.exports = { DiscordPresence, buildActivity, sameActivity, encode, OP, DEFAULT_CLIENT_ID, CLIENT_ID_PATTERN };
