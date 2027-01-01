'use strict';

// Friends, and what's playing on your other devices.
//
// While you're signed in, Eclipse asks its site every few seconds (while its
// window is in front) one thing: who your friends are, what they and your
// other devices are playing, and whether a friend has changed anything. A
// friend's albums are then fetched as they change and kept here, on this
// device (friends.json), so they show at once and offline. Of a friend you
// get their albums with ratings and genres, the lists they chose to share,
// and the song they have on while they share it. Nothing else of theirs is ever sent (cloud/friends.mjs).
//
// This device also says what it is playing, as it changes, for your other
// devices and for your friends.

const { EventEmitter } = require('./emitter');
const blood = require('./blood');
const host = require('./host');

const FILE = 'friends.json';
const PARTS = ['info', 'rating', 'genres', 'cover'];
const ARTS_KEPT = 24;
const SAY_AFTER_MS = 1200;         // a song change settles before it is said
const SAY_AGAIN_MS = 4 * 60_000;   // while something plays, it is said again this often, so it isn't taken for stopped

class Friends extends EventEmitter {
  /**
   * @param {object} deps
   *   `account`, `sync`: who is signed in on this device, and how it asks the site.
   *   `library()`: this device's albums, to tell which of a friend's you have.
   *   `art(state)`: a small JPEG data: URL of what's playing, or '' (the host's own picture of it).
   */
  constructor({ account, sync, art }) {
    super();
    this.account = account;
    this.sync = sync;
    this.art = art;
    this.data = this.blank('');
    this.playing = new Map();   // friend id -> what they have on
    this.relay = null;          // what another of your devices has on, as the site said it
    this.offset = 0;            // the site's clock minus this device's
    this.arts = new Map();      // "account/device/key" -> data: URL ('' while it's fetched, or when there is none)
    this.visible = true;
    this.timer = null;
    this.asking = false;
    this.error = '';
    this.said = null;           // what was last said to be playing here
    this.sayTimer = null;
    this.pending = null;        // a friend link opened while signed out, or not looked at yet: { code, who }
    this.stamp = 1;             // goes up when who your friends are, or their albums, change (not for a song)
    this.owed = null;           // the picture the site asked for and this device didn't have yet: what to send with it
    try {
      const raw = JSON.parse(host.data.read(FILE) || 'null');
      if (raw && typeof raw === 'object' && raw.list && typeof raw.list === 'object') this.data = { ...this.blank(String(raw.owner || '')), ...raw };
    } catch (err) {
      console.error(`[eclipse] friends.json could not be read: ${err.message}`);
    }
  }

  blank(owner) { return { owner, link: '', share: true, list: {} }; }

  /** The signed-in account, when this device can ask the site as it. */
  get me() {
    const a = this.account.data.account;
    return a && !this.account.data.leaving && host.account && host.account.has() ? a : null;
  }

  save() {
    try { host.data.write(FILE, JSON.stringify(this.data)); } catch (err) { console.error('[eclipse] could not save friends.json:', err.message); }
  }

  // -------------------------------------------------------------------------
  // Asking
  // -------------------------------------------------------------------------

  /** Signed in or out, or the window came to the front: ask now, and keep asking while it makes sense. */
  refresh() {
    const me = this.me;
    if (!me) {
      clearTimeout(this.timer);
      this.timer = null;
      const had = this.playing.size || this.relay;
      this.playing.clear();
      this.relay = null;
      if (had) { this.emit('relay'); this.emit('change'); }
      return;
    }
    if (this.data.owner !== me.id) {
      // Somebody else's friends were kept here.
      this.data = this.blank(me.id);
      this.playing.clear();
      this.stamp++;
      this.save();
      this.emit('change');
    }
    this.poll();
  }

  /** Whether Eclipse's window is in front. Behind, a page stops asking and the Windows app asks rarely. */
  watch(visible) {
    const was = this.visible;
    this.visible = Boolean(visible);
    if (this.visible && !was) this.refresh(); else this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.me) return;
    const web = host.platform === 'web';
    if (!this.visible && web) return;
    const every = !this.visible ? 5 * 60_000 : this.relay && this.relay.playing && web ? 5000 : web ? 10_000 : 30_000;
    this.timer = setTimeout(() => this.poll(), this.error ? Math.max(every, 60_000) : every);
  }

  async poll() {
    if (this.asking || !this.me) return;
    this.asking = true;
    clearTimeout(this.timer);
    try {
      const sent = Date.now();
      const live = await this.sync.ask(`/api/live?device=${this.sync.state.device}`);
      if (!this.me) return;
      this.error = '';
      this.offset = live.now - Math.round((sent + Date.now()) / 2);
      let changed = this.take(live);
      for (const f of live.friends) {
        const mine = this.data.list[f.id];
        if (mine.cursor === f.rev && mine.lists) continue;
        if (await this.fetchAlbums(f.id)) changed = true;
      }
      if (changed) { this.save(); this.emit('change'); }
      this.pictures(live);
    } catch (err) {
      this.error = err.offline ? 'offline' : err.message;
      if (err.status === 401) return; // signed out: account.js hears of it from sync
    } finally {
      this.asking = false;
      this.schedule();
    }
  }

  /** The site's answer about who and what: true when what the window shows changed. */
  take(live) {
    let changed = false;
    const list = this.data.list;
    const ids = new Set(live.friends.map((f) => f.id));
    for (const id of Object.keys(list)) if (!ids.has(id)) { delete list[id]; changed = true; }
    const who = (l) => Object.entries(l).map(([id, f]) => id + f.name + f.picture).join();
    const whoWas = who(list);
    for (const f of live.friends) {
      const was = list[f.id];
      if (!was) { list[f.id] = { name: f.name, picture: f.picture, since: f.since, cursor: 0, albums: {} }; changed = true; continue; }
      if (was.name !== f.name || was.picture !== f.picture) { was.name = f.name; was.picture = f.picture; changed = true; }
    }
    if (changed || who(list) !== whoWas) this.stamp++;
    if (this.data.link !== live.link || this.data.share !== live.share) { this.data.link = live.link; this.data.share = live.share; changed = true; }

    const before = JSON.stringify([...this.playing]);
    this.playing.clear();
    for (const f of live.friends) if (f.playing) this.playing.set(f.id, f.playing);
    if (JSON.stringify([...this.playing]) !== before) changed = true;

    const relay = live.playing ? { ...live.playing, receivedAt: live.playing.at - this.offset } : null;
    const sig = (p) => blood.call('friends.relay', p);
    if (sig(relay) !== sig(this.relay)) { this.relay = relay; this.emit('relay'); }
    return changed;
  }

  /** What changed in a friend's albums since the last look. */
  async fetchAlbums(id) {
    const f = this.data.list[id];
    let any = false;
    for (let more = true, turns = 0; more && turns < 40; turns++) {
      const got = await this.sync.ask(`/api/friends/${id}/albums?after=${f.cursor}`);
      if (this.data.list[id] !== f) return any;
      for (const [album, part, , what] of got.items) {
        if (part === 'gone') { delete f.albums[album]; any = true; continue; }
        if (!PARTS.includes(part) || !what || typeof what !== 'object') continue;
        f.albums[album] = { ...(f.albums[album] || {}), ...what };
        any = true;
      }
      if (!got.more) {
        // Before the place in their changes is kept: if a list can't be fetched, all of this is asked for again.
        if (await this.fetchLists(id, f, got.lists || [])) any = true;
        if (this.data.list[id] !== f) return any;
      }
      if (got.rev !== f.cursor) any = true;
      f.cursor = got.rev;
      more = Boolean(got.more);
    }
    if (any) this.stamp++;
    return any;
  }

  /** The lists a friend shares now, [id, rev] each: fetch those that changed, and drop any they no longer share. */
  async fetchLists(id, f, now) {
    const had = f.lists || {};
    const lists = {};
    let any = Object.keys(had).some((l) => !now.some(([x]) => x === l));
    for (const [list, rev] of now) {
      if (had[list] && had[list].rev === rev) { lists[list] = had[list]; continue; }
      any = true;
      try {
        const got = await this.sync.ask(`/api/friends/${id}/lists/${encodeURIComponent(list)}`);
        lists[list] = { rev: got.rev, list: got.list };
      } catch (err) { if (err.status !== 404) throw err; } // they stopped sharing it just now
    }
    if (this.data.list[id] === f) f.lists = lists;
    return any;
  }

  /** One of the lists a friend shares, or null. */
  list(friend, id) {
    const f = this.me && this.data.list[friend];
    return (f && f.lists && f.lists[id] && f.lists[id].list) || null;
  }

  // -------------------------------------------------------------------------
  // Pictures of what's playing
  // -------------------------------------------------------------------------
  artOf(account, p) {
    if (!p) return '';
    if (p.image) return p.image;
    return p.artKey ? this.arts.get(`${account}/${p.device}/${p.artKey}`) || '' : '';
  }

  /** Fetch the pictures the answer names that aren't here yet. */
  pictures(live) {
    const wanted = [];
    if (live.playing && !live.playing.image && live.playing.artKey) wanted.push([this.me.id, live.playing, true]);
    for (const f of live.friends) if (f.playing && !f.playing.image && f.playing.artKey) wanted.push([f.id, f.playing, false]);
    for (const [account, p, own] of wanted) {
      const key = `${account}/${p.device}/${p.artKey}`;
      if (this.arts.has(key)) continue;
      this.arts.set(key, '');
      if (this.arts.size > ARTS_KEPT) this.arts.delete(this.arts.keys().next().value);
      this.sync.ask(`/api/live/art?of=${account}&device=${p.device}&key=${p.artKey}`, undefined, true)
        .then((res) => res.arrayBuffer())
        .then((buf) => {
          if (!this.arts.has(key)) return;
          this.arts.set(key, `data:image/jpeg;base64,${Buffer.from(buf).toString('base64')}`);
          this.emit(own ? 'relay-art' : 'change');
        })
        .catch(() => { this.arts.delete(key); /* not there, or offline: asked for again when the song is next named */ });
    }
  }

  // -------------------------------------------------------------------------
  // What the window shows
  // -------------------------------------------------------------------------

  /** Each friend as a profile, the way a saved profile is: their albums with ratings and genres, and the lists they share. */
  profiles() {
    if (!this.me) return [];
    const on = {};
    for (const [id, p] of this.playing) on[id] = { title: p.title, artist: p.artist, album: p.album, image: this.artOf(id, p) };
    const people = Object.fromEntries(Object.entries(this.data.list).map(([id, f]) => [id, { ...f, lists: undefined }]));
    return blood.call('friends.profiles', people, on)
      .map((p) => ({ ...p, lists: Object.values(this.data.list[p.friend].lists || {}).map((l) => l.list) }));
  }

  info() {
    const me = this.me;
    return {
      signedIn: Boolean(me),
      stamp: this.stamp,
      site: this.account.site,
      link: me ? this.data.link : '',
      share: this.data.share,
      profiles: this.profiles(),
      pending: this.pending,
      offline: this.error === 'offline',
    };
  }

  // -------------------------------------------------------------------------
  // Changing things
  // -------------------------------------------------------------------------
  async call(path, init) {
    try {
      const got = await this.sync.ask(path, init);
      return { ok: true, ...got };
    } catch (err) {
      return { ok: false, code: err.status || 0, error: err.offline ? 'Eclipse’s site couldn’t be reached. Try again when you’re online.' : err.message };
    }
  }

  json(method, b) { return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }; }

  /** A new friend link (the old one stops working), or none. */
  async setLink(on) {
    const res = await this.call('/api/friends/link', on ? this.json('POST') : { method: 'DELETE' });
    if (res.ok) { this.data.link = res.link || ''; this.save(); this.emit('change'); }
    return res;
  }

  async setShare(on) {
    const res = await this.call('/api/friends/share', this.json('POST', { on: Boolean(on) }));
    if (res.ok) { this.data.share = res.share; this.save(); this.emit('change'); }
    return res;
  }

  /** The code in a friend link, however it was pasted: the whole link, or just the code. */
  static codeOf(textOrLink) { return blood.call('friends.code', textOrLink); }

  /** Whose friend link this is, before saying yes to it. Signed out, it waits until you sign in. */
  async look(link) {
    const code = Friends.codeOf(link);
    if (!code) return { ok: false, error: 'That isn’t a friend link. It looks like the site’s address ending in ?friend= and some letters.' };
    if (!this.me) { this.pending = { code, who: null }; this.emit('change'); return { ok: false, signedOut: true, error: 'Sign in first, then open the friend link again.' }; }
    const res = await this.call(`/api/friends/link/${code}`);
    if (!res.ok) {
      // A link that no longer works is done with; one that couldn't be asked about (offline) waits.
      if (res.code === 404 || res.code === 400) { this.done(); if (this.pending && this.pending.code === code) { this.pending = null; this.emit('change'); } }
      return res;
    }
    this.pending = { code, who: { id: res.id, name: res.name, picture: res.picture, self: res.self, already: res.already } };
    this.emit('change');
    return { ok: true, ...this.pending };
  }

  /** The friend link this device arrived by has been dealt with. */
  done() { if (host.account && host.account.forgetFriend) host.account.forgetFriend(); }

  /** Say yes (or no) to the friend link that was looked at. */
  async answer(yes) {
    const p = this.pending;
    this.pending = null;
    this.done();
    if (!yes || !p) { this.emit('change'); return { ok: true }; }
    const res = await this.call('/api/friends', this.json('POST', { code: p.code }));
    this.emit('change');
    if (res.ok) await this.poll();
    return res;
  }

  async remove(id) {
    const res = await this.call(`/api/friends/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) { delete this.data.list[id]; this.playing.delete(id); this.stamp++; this.save(); this.emit('change'); }
    return res;
  }

  /** Signed out, or the library was removed from this device: nothing of anyone's friends stays. */
  forget() {
    clearTimeout(this.timer);
    clearTimeout(this.sayTimer);
    this.timer = null;
    this.data = this.blank('');
    this.playing.clear();
    this.relay = null;
    this.said = null;
    this.stamp++;
    this.arts.clear();
    try { host.data.remove(FILE); } catch { /* nothing kept */ }
    this.emit('relay');
    this.emit('change');
  }

  // -------------------------------------------------------------------------
  // Saying what this device is playing
  // -------------------------------------------------------------------------

  /**
   * What's playing here changed (or nothing is). Said to the site a moment
   * later, once; a song that is simply moving along isn't said again.
   * `state` is the player's state, with `image` when the library has a cover the web can show.
   */
  now(state) {
    this.current = state && state.status === 'active' && state.title ? state : null;
    clearTimeout(this.sayTimer);
    if (!this.me) { this.said = null; return; }
    this.sayTimer = setTimeout(() => this.say().catch(() => {}), SAY_AFTER_MS);
  }

  async say() {
    clearTimeout(this.sayTimer);
    if (!this.me) return;
    const s = this.current;
    const now = Date.now();
    // What to say, and what tells it from the last thing said: a jump in the song (a seek) is worth saying, a song moving along isn't.
    const { sig, artKey, playing } = blood.call('friends.said', s && { ...s, art: undefined }, now);
    const due = s && s.playing && this.said && now - this.said.at >= SAY_AGAIN_MS - 5000;
    if (this.said && this.said.sig === sig && !due) { if (s && s.playing) this.sayTimer = setTimeout(() => this.say().catch(() => {}), SAY_AGAIN_MS); return; }
    if (!s && !(this.said && this.said.sig)) { this.said = { sig: '', at: now }; return; } // nothing was playing, and nothing is
    const body = { device: this.sync.state.device, sent: now, artKey, playing };
    let res;
    try { res = await this.sync.ask('/api/live', this.json('POST', body)); } catch { this.sayTimer = setTimeout(() => this.say().catch(() => {}), 30_000); return; }
    this.said = { sig, at: now };
    if (s && s.playing) this.sayTimer = setTimeout(() => this.say().catch(() => {}), SAY_AGAIN_MS);
    // The site has no picture for this song yet, and none it can fetch by itself: send this device's.
    this.owed = res && res.wantArt && s && !body.playing.image && this.art ? { trackKey: s.trackKey, body } : null;
    await this.sendArt();
  }

  /** Send the picture the site is waiting for, if this device has it now. (A player often names a song before it shows its picture.) */
  async sendArt() {
    const owed = this.owed;
    if (!owed || !this.current || this.current.trackKey !== owed.trackKey) { this.owed = null; return; }
    const picture = await Promise.resolve(this.art(this.current)).catch(() => '');
    if (!picture || this.owed !== owed) return;
    this.owed = null;
    this.sync.ask('/api/live', this.json('POST', { ...owed.body, sent: Date.now(), art: picture })).catch(() => {});
  }

  /** Closing, or signing out: as far as the account goes, nothing is playing here any more. Settles once the site has been told (or couldn't be). */
  bye() {
    clearTimeout(this.timer);
    clearTimeout(this.sayTimer);
    if (!this.me || !(this.said && this.said.sig)) return Promise.resolve();
    this.said = { sig: '', at: Date.now() };
    return this.sync.ask('/api/live', { ...this.json('POST', { device: this.sync.state.device, playing: null }), keepalive: true }).catch(() => {});
  }
}

module.exports = { Friends };
