'use strict';

// Eclipse in Discord, on this device.
//
// The /eclipse command (cloud/discord.mjs) is answered with a share card, and
// share cards are drawn in Eclipse's window. So while you're signed in with an
// account that has a Discord sign-in, and once you've added Eclipse to
// Discord, this device keeps one question open with Eclipse's site: "has
// Discord asked for anything?". The site answers the moment something has, or
// after about 20 seconds with nothing, and the question is asked again. A
// command is handed to one open device; the window draws its card
// (src/renderer/discordshare.js) and this sends it back. A device that
// doesn't answer in time is passed over: the site answers in words instead.
//
// Nothing here posts anything. The card goes to a preview only you see in
// Discord, and your press of Post there puts it in the chat.

const { EventEmitter } = require('./emitter');
const host = require('./host');

const DRAW_MS = 15_000;       // the window has this long to draw a card; the site waits a little longer, then answers in words
const TROUBLE_S = 60;         // how long to leave it after the site couldn't be reached
const LOOK_MS = 30_000;       // how stale what the site said may be before it's asked again

class DiscordShare extends EventEmitter {
  /**
   * @param {object} deps
   *   `account`, `sync`: who is signed in on this device, and how it asks the site.
   *   `prefs`: where the switch for this device is kept.
   */
  constructor({ account, sync, prefs }) {
    super();
    Object.assign(this, { account, sync, prefs });
    this.state = null;        // how things stand, as the site last said: { ready, linked, used, add, owner }
    this.checkedAt = 0;
    this.waiting = false;     // the question is open (or about to be asked again)
    this.wake = null;
    this.drawing = new Map(); // ask id -> the timer that gives up on it
  }

  /** The signed-in account, when this device can ask the site as it. */
  get me() {
    const a = this.account.data.account;
    return a && !this.account.data.leaving && host.account && host.account.has() ? a : null;
  }

  /** Whether this device draws cards for Discord. On unless switched off. */
  get draw() { return this.prefs.get('discordShare').draw; }

  get device() { return this.sync.state.device; }

  info() {
    const me = this.me;
    return { signedIn: Boolean(me), owner: Boolean(me && me.owner), draw: this.draw, waiting: this.waiting && this.wanted(), state: me ? this.state : null };
  }

  json(method, b) { return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }; }

  /** Whether there is any reason to wait on Discord here. */
  wanted() { return Boolean(this.me && this.draw && this.state && this.state.ready && this.state.linked); }

  /** Starting, signing in or out, the switch: ask the site how things stand, then wait on Discord if there's reason to. */
  async refresh() {
    await this.check();
    this.listen();
  }

  /** The settings screen is being looked at: what the site said may have changed since (the owner setting Discord up, say). */
  look() {
    if (this.me && Date.now() - this.checkedAt > LOOK_MS) this.refresh().catch(() => {});
  }

  async check() {
    const me = this.me;
    if (!me) {
      if (this.state) { this.state = null; this.emit('change'); }
      return;
    }
    this.checkedAt = Date.now();
    try {
      const state = await this.sync.ask('/api/discord');
      if (!this.me || this.me.id !== me.id) return;
      this.state = state;
    } catch (err) {
      // An older site that has no Discord commands, or no way to reach it: what was known stays.
      if (err.status === 404) this.state = null;
    }
    this.emit('change');
  }

  listen() {
    if (!this.wanted()) return; // a question that is open ends by itself
    if (this.waiting) { if (this.wake) this.wake(); return; }
    this.waiting = true;
    this.loop().catch((err) => console.error('[eclipse] Discord:', err.message)).finally(() => { this.waiting = false; });
  }

  async loop() {
    while (this.wanted()) {
      const me = this.me.id;
      let again = TROUBLE_S;
      try {
        const got = await this.sync.ask(`/api/discord/asks?device=${this.device}`);
        if (!this.me || this.me.id !== me) continue; // somebody else signed in meanwhile: not theirs to draw
        again = Math.max(0, Math.min(3600, Number(got.again) || 0));
        for (const ask of Array.isArray(got.asks) ? got.asks : []) this.hand(ask);
      } catch (err) {
        if (err.status === 401) return; // signed out: account.js hears of it from sync
      }
      if (again > 0) await new Promise((resolve) => { this.wake = resolve; setTimeout(resolve, again * 1000); });
      this.wake = null;
    }
  }

  /** A command for this device: the window draws it, within a time. */
  hand(ask) {
    if (!ask || typeof ask.id !== 'string' || this.drawing.has(ask.id)) return;
    this.drawing.set(ask.id, setTimeout(() => this.fail(ask.id).catch(() => {}), DRAW_MS));
    this.emit('ask', { id: ask.id, kind: String(ask.kind || ''), opts: ask.opts && typeof ask.opts === 'object' ? ask.opts : {}, name: String(ask.name || '') });
  }

  /** Whether a card is still this device's to send: once, and in time. */
  take(id) {
    const timer = this.drawing.get(id);
    if (!timer) return false;
    clearTimeout(timer);
    this.drawing.delete(id);
    return true;
  }

  /** The card the window drew, as a PNG or JPEG. It goes to your preview in Discord. */
  async answer(id, bytes, type) {
    if (!this.take(id)) return { ok: false };
    if (!bytes || !bytes.byteLength || !/^image\/(png|jpeg)$/.test(type)) return this.send(id, this.json('POST', { fail: true }));
    return this.send(id, { method: 'POST', headers: { 'Content-Type': type }, body: Buffer.from(bytes) });
  }

  /** The window couldn't draw it (or took too long): the site answers in words. */
  async fail(id) {
    if (!this.take(id)) return { ok: false };
    return this.send(id, this.json('POST', { fail: true }));
  }

  async send(id, init) {
    try {
      return { ok: true, ...(await this.sync.ask(`/api/discord/asks/${encodeURIComponent(id)}?device=${this.device}`, init)) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async call(path, init) {
    try {
      return { ok: true, state: await this.sync.ask(path, init) };
    } catch (err) {
      return { ok: false, error: err.offline ? 'Eclipse’s site couldn’t be reached. Try again when you’re online.' : err.message };
    }
  }

  /** "Add to Discord" was pressed: from now on this account's open devices wait on Discord, this one at once. */
  async added() {
    const res = await this.call('/api/discord/on', this.json('POST'));
    if (res.ok && this.state) { this.state = { ...this.state, used: true }; this.emit('change'); }
    this.listen();
    return { ok: res.ok, error: res.error };
  }

  /** The owner: tell Discord about the /eclipse command. */
  async setup() {
    const res = await this.call('/api/discord/setup', this.json('POST'));
    if (res.ok) { this.state = res.state; this.checkedAt = Date.now(); this.emit('change'); this.listen(); }
    return { ok: res.ok, error: res.error };
  }

  /** The switch: whether this device draws cards for Discord. */
  setDraw(on) {
    this.prefs.set('discordShare', { draw: Boolean(on) });
    if (on) this.listen(); else this.bye();
    this.emit('change');
    return this.info();
  }

  /** Closing, or switched off: the site stops counting on this device at once. Settles when it has been told (or couldn't be). */
  bye() {
    if (!this.me || !this.waiting) return Promise.resolve();
    return this.sync.ask(`/api/discord/asks?device=${this.device}`, { method: 'DELETE', keepalive: true }).catch(() => {});
  }
}

module.exports = { DiscordShare };
