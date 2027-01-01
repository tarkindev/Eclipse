'use strict';

// Keeping this device and your account the same.
//
// Everything that syncs is cut into parts, each named "kind/id/part": an
// album's rating is one ("album/3f9a…/rating"), its review another, a day of
// the play log another. sync.json remembers, for every part, when it last
// changed and a fingerprint of what it said then. Nothing else in Eclipse
// knows about sync: a look over the library (`diff`) finds what changed here
// since the last look and gives it the time, so however a part came to
// change, it is noticed.
//
// A round of sync asks the account for the parts changed since the last one,
// takes those that are newer than what's here, and sends the parts changed
// here. Of two changes to the same part the later wins, on every device and
// on the site alike, so they all end the same. Changes made offline wait and
// go with the next round.
//
//   album     info, rating, review, genres, tracks, songs (track ratings),
//             cover, and `gone` once it's removed. Removing wins over
//             anything but a rating or review given after it. Where an
//             album's music files are is each device's own and doesn't sync.
//   profile   a profile you imported, whole.
//   list      a list you made, whole: of two devices that changed the same
//             list, the later one's is kept.
//   wrapped   per year: seen, hidden, and its result once the season is over.
//   log       the play log: a day of one device's plays.
//   history   imported history: a month of one service's plays, and the
//             dates that service's imports cover.
//   spotify   Spotify's plays as one device synced them, by day, and the
//             time its sync covers.
//   pref      the one setting that must agree everywhere: where automatic
//             covers come from (devices that disagreed would keep replacing
//             each other's).
//
// Pictures you added as covers go to the account as files beside all this.

//
// What changed, which change wins and which albums are one are rules
// (blood/sync.blood). This file gathers what's here and talks to the site.

const host = require('./host');
const blood = require('./blood');
const { EventEmitter } = require('./emitter');
const covers = require('./covers');
const { dayOf, monthOf } = require('./plays');

const FILE = 'sync.json';
const EVERY_MS = 3 * 60_000;       // a look at the account, while nothing changes here
const SOON_MS = 2500;              // after a change here, once it has been quiet this long
const AT_MOST_MS = 20_000;         // …or this long after the first of a run of changes
const RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];
const SMALL = 32 * 1024;           // parts up to this size travel in lists; larger ones go one at a time
const LIST_BYTES = 200 * 1024;
const LIST_ITEMS = 400;
const TOO_LARGE = 1_700_000;       // what the site's database takes for one part
const MAX_COVER = 1_800_000;

const PART_NAMES = ['info', 'rating', 'review', 'genres', 'tracks', 'songs', 'cover'];
const AT_ONCE = 500;               // albums cut into parts in one go
const parse = (text) => { try { return JSON.parse(text); } catch { return undefined; } };

/** "kind/id/part" apart. An id never has a slash in it. */
function split(key) {
  const i = key.indexOf('/');
  const j = key.lastIndexOf('/');
  return [key.slice(0, i), key.slice(i + 1, j), key.slice(j + 1)];
}

function grouped(list, keyOf) {
  const out = new Map();
  for (const p of list) {
    const k = keyOf(p);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(p);
  }
  return out;
}

class Sync extends EventEmitter {
  /**
   * @param {{ store: object, plays: object, wrapped: object, prefs: object, fetch: (path: string, init?: object) => Promise<Response> }} deps
   *   `fetch` asks the site as this signed-in device.
   */
  constructor({ store, plays, wrapped, prefs, fetch }) {
    super();
    Object.assign(this, { store, plays, wrapped, prefs, fetch });
    this.state = this.blank('');
    this.on_ = false;       // syncing with an account
    this.running = false;
    this.again = false;     // something changed during a round: go round once more
    this.lists = false;     // the site has said it keeps lists
    this.fresh = false;     // this library is meeting the account for the first time
    this.local = new Map(); // what the last look found: key -> { v, m: its fingerprint, born }
    this.parts = new Map(); // album id -> { from: the text its parts were made of, parts }
    this.cache = {};
    this.nothing = new Map(); // what parts say once the thing they were about is gone
    this.results = new Map(); // year -> { builtAt, text }: a Wrapped result is long, and fixed
    this.status_ = { state: 'off', at: 0, waiting: 0, error: '' };
    this.soon = null;
    this.firstTouch = 0;
    this.timer = null;
    this.retry = 0;
    this.retryTimer = null;
    try {
      const raw = parse(host.data.read(FILE) || '');
      if (raw && typeof raw === 'object' && raw.stamps && typeof raw.stamps === 'object') this.state = { ...this.blank(''), ...raw };
      // An Eclipse without lists passed over the ones in the account. Everything is looked at once more, for those.
      if (this.state.version < 2) { this.state.version = 2; this.state.cursor = 0; }
    } catch (err) {
      console.error(`[eclipse] sync.json could not be read: ${err.message}`);
    }
    if (!this.state.device) this.state.device = host.random(4).toString('hex');
  }

  blank(owner) {
    return { version: 2, owner, device: (this.state && this.state.device) || '', cursor: 0, skew: 0, stamps: {}, covers: [], coversListed: false };
  }

  /** The account this device's library belongs to ('' when none). It stays after signing out with the library kept. */
  get owner() { return this.state.owner; }

  save() {
    try { host.data.write(FILE, JSON.stringify(this.state)); } catch (err) { console.error('[eclipse] could not save sync.json:', err.message); }
  }

  /** The time, by the site's clock: a device whose own clock is off would win or lose every tie. */
  now() { return Date.now() + this.state.skew; }

  status() { return { ...this.status_ }; }

  set(changes) {
    const next = { ...this.status_, ...changes };
    if (JSON.stringify(next) === JSON.stringify(this.status_)) return;
    this.status_ = next;
    this.emit('status');
  }

  // -------------------------------------------------------------------------
  // What's here
  // -------------------------------------------------------------------------
  /** A piece of `collect` that's only made again when what it's made from changed. */
  section(name, rev, build) {
    const c = this.cache[name];
    if (c && c.rev === rev) return c.entries;
    const entries = this.marked(build());
    this.cache[name] = { rev, entries };
    return entries;
  }

  /** Entries with the fingerprints of what they say. */
  marked(entries) {
    if (entries.length) blood.call('sync.marks', entries.map(([, e]) => e.v)).forEach((m, i) => { entries[i][1].m = m; });
    return entries;
  }

  /** Every album's parts. Only an album that changed since the last look is cut up again. */
  albumParts(out) {
    const st = this.state.stamps;
    const known = this.parts;
    const now = new Map();
    const again = [];
    for (const a of Object.values(this.store.data.albums)) {
      const had = PART_NAMES.filter((p) => st[`album/${a.id}/${p}`]);
      const from = `${had}\n${JSON.stringify(a)}`;
      let c = known.get(a.id);
      if (!c || c.from !== from) { c = { from, parts: null }; again.push([c, a, had]); }
      now.set(a.id, c);
    }
    for (let i = 0; i < again.length; i += AT_ONCE) {
      const some = again.slice(i, i + AT_ONCE);
      blood.call('sync.albums', some.map(([, a, had]) => [a, had])).forEach((parts, k) => { some[k][0].parts = parts; });
    }
    this.parts = now;
    for (const [id, c] of now) for (const [part, v, m, born] of c.parts) out.set(`album/${id}/${part}`, { v, m, born });
  }

  /** Everything here that syncs: key -> { v: its text, m: its fingerprint, born: when it says it last changed }. */
  collect() {
    const out = new Map();
    const st = this.state.stamps;
    const dev = this.state.device;
    const { plays, wrapped } = this;

    this.albumParts(out);
    for (const [k, e] of this.marked(Object.values(this.store.data.profiles).map((p) => [`profile/${p.id}/all`, { v: JSON.stringify(p), born: Number(p.importedAt) || 1 }]))) out.set(k, e);

    for (const [k, e] of this.marked(Object.values(this.store.data.lists).map((l) => [`list/${l.id}/all`, { v: JSON.stringify(l), born: l.updatedAt || 1 }]))) out.set(k, e);

    const lastOf = (list, at) => (list.length ? at(list[list.length - 1]) : 1);
    const add = (entries) => { for (const [k, e] of entries) out.set(k, e); };
    add(this.section('log', plays.revs.live, () => [...grouped(plays.live, (p) => dayOf(p.t))]
      .map(([day, list]) => [`log/${day}/${dev}`, { v: JSON.stringify(list), born: lastOf(list, (p) => p.t) }])));
    add(this.section('history', plays.revs.imported, () => [
      ...[...grouped(plays.imported, (p) => `${p.app}|${monthOf(p.t)}`)].map(([id, list]) => [`history/${id}/plays`, { v: JSON.stringify(list.map((p) => plays.toRow(p))), born: lastOf(list, (p) => p.t) }]),
      ...Object.entries(plays.ranges).map(([app, ranges]) => [`history/${app}/ranges`, { v: JSON.stringify(ranges), born: lastOf(ranges, (r) => r[1]) }]),
    ]));
    add(this.section('spotify', plays.revs.synced, () => [
      ...[...grouped(plays.synced, (p) => dayOf(p.t))].map(([day, list]) => [`spotify/${day}/${dev}`, { v: JSON.stringify(list.map((p) => [p.t, p.ms, p.track, p.artist, p.album])), born: lastOf(list, (p) => p.t) }]),
      ...(plays.syncRanges.length ? [[`spotify/ranges/${dev}`, { v: JSON.stringify(plays.syncRanges), born: lastOf(plays.syncRanges, (r) => r[1]) }]] : []),
    ]));
    add(this.section('others', plays.revs.others, () => [
      ...Object.entries(plays.others.log).map(([k, list]) => [`log/${k}`, { v: JSON.stringify(list), born: lastOf(list, (p) => p.t) }]),
      ...Object.entries(plays.others.spotify).map(([k, list]) => [`spotify/${k}`, { v: JSON.stringify(list), born: lastOf(list, (r) => r[0]) }]),
      ...Object.entries(plays.others.ranges).map(([d, ranges]) => [`spotify/ranges/${d}`, { v: JSON.stringify(ranges), born: lastOf(ranges, (r) => r[1]) }]),
    ]));

    const rest = [];
    for (const [year, rec] of Object.entries(wrapped.data.years)) {
      const base = `wrapped/${year}/`;
      if (rec.seenAt || st[`${base}seen`]) rest.push([`${base}seen`, { v: JSON.stringify(rec.seenAt || null), born: rec.seenAt || 1 }]);
      if (rec.hidden || st[`${base}hidden`]) rest.push([`${base}hidden`, { v: JSON.stringify(Boolean(rec.hidden)), born: 1 }]);
      // While its season runs a year's result is rebuilt on every device from the same library and history. After that it's fixed, and shared.
      if (rec.snapshot && !wrapped.inSeason(Number(year))) {
        let kept = this.results.get(year);
        if (!kept || kept.builtAt !== rec.builtAt) { kept = { builtAt: rec.builtAt, text: JSON.stringify({ builtAt: rec.builtAt, snapshot: rec.snapshot }) }; this.results.set(year, kept); }
        rest.push([`${base}result`, { v: kept.text, born: Number(rec.builtAt) || 1 }]);
      }
    }

    const provider = this.prefs.get('covers').provider;
    if (provider !== 'caa' || st['pref/covers/all']) rest.push(['pref/covers/all', { v: JSON.stringify({ provider }), born: 1 }]);
    add(this.marked(rest));
    return out;
  }

  /** What a part says now, and its fingerprint. */
  hereNow(key) {
    const e = this.local.get(key);
    if (e) return e;
    const [kind, , part] = split(key);
    const say = `${kind}/${part}`;
    if (!this.nothing.has(say)) this.nothing.set(say, this.marked([[key, { v: blood.call('sync.empty', kind, part) }]])[0][1]);
    return this.nothing.get(say);
  }

  /** Changes a rule made to the stamps: [key, stamp], or [key, null] for one that goes. */
  restamp(changes) {
    const st = this.state.stamps;
    for (const [key, stamp] of changes) if (stamp) st[key] = stamp; else delete st[key];
  }

  /** Look over everything: a part that changed since the last look gets the time, and waits to be sent. */
  diff() {
    const local = this.collect();
    const here = [...local].map(([key, { m, born }]) => [key, m, born]);
    this.restamp(blood.call('sync.look', here, this.state.stamps, Object.keys(this.store.data.albums), this.now(), this.fresh));
    this.fresh = false;
    this.local = local;
    this.waiting();
  }

  waiting() {
    let n = 0;
    for (const s of Object.values(this.state.stamps)) if (s[2]) n++;
    this.set({ waiting: n });
    return n;
  }

  // -------------------------------------------------------------------------
  // Talking to the site
  // -------------------------------------------------------------------------
  async ask(path, init, raw = false) {
    let res;
    try {
      res = await this.fetch(path, init);
    } catch (err) {
      throw Object.assign(new Error('The site couldn’t be reached.'), { offline: true });
    }
    if (res.status === 401) throw Object.assign(new Error('Signed out.'), { status: 401 });
    if (raw && res.ok) return res;
    let body = null;
    try { body = await res.json(); } catch { /* not JSON: an error page */ }
    if (!res.ok) throw Object.assign(new Error((body && body.error) || `The site answered ${res.status}.`), { status: res.status, offline: res.status >= 500 });
    if (body && Number.isFinite(body.now)) {
      const off = body.now - Date.now();
      this.state.skew = Math.abs(off) > 5000 ? off : 0;
    }
    return body;
  }

  /** What changed in the account since the last round. */
  async pull() {
    const st = this.state.stamps;
    const items = [];
    let since = this.state.cursor;
    for (;;) {
      const page = await this.ask(`/api/sync?since=${since}`);
      this.lists = Boolean(page.lists);
      for (const it of page.items) {
        if (it[4] == null) {
          // A large part comes by name. Not when it's the one this device sent.
          const key = `${it[0]}/${it[1]}/${it[2]}`;
          const s = st[key];
          if (s && (s[0] > it[3] || (s[0] === it[3] && this.hereNow(key).v.length === it[5]))) continue;
          const res = await this.ask(`/api/item?${new URLSearchParams({ kind: it[0], id: it[1], part: it[2] })}`, undefined, true);
          it[4] = await res.text();
          it[3] = Number(res.headers.get('x-eclipse-t')) || it[3];
        }
        items.push(it);
      }
      since = page.rev;
      if (!page.more) break;
    }
    return { items, cursor: since };
  }

  /** Every part of one album, as the account has it: [part, t, v]. */
  async wholeAlbum(id) {
    const page = await this.ask(`/api/sync?${new URLSearchParams({ kind: 'album', id })}`);
    return page.items.filter((it) => it[4] != null).map(([, , part, t, v]) => [part, t, v]);
  }

  /**
   * Albums in what was pulled that aren't here and can't be made from it
   * alone: one that came without its info, or one removed here that a later
   * rating brings back. Fetched whole before anything is applied.
   */
  async missing(items) {
    const wholes = {};
    const asked = blood.call('sync.missing', items.map((it) => it.slice(0, 4)), this.state.stamps, Object.keys(this.store.data.albums));
    for (const id of asked) wholes[id] = await this.wholeAlbum(id);
    return wholes;
  }

  // -------------------------------------------------------------------------
  // Taking what other devices changed
  // -------------------------------------------------------------------------
  /**
   * Apply what was pulled. Runs straight after `diff`, with nothing awaited
   * in between or inside, so every change made here already has its time.
   */
  apply(items, wholes) {
    const st = this.state.stamps;
    const { plays, wrapped } = this;
    const texts = {}; // what the parts say here that changed at the same time there
    for (const [kind, id, part, t] of items) {
      const key = `${kind}/${id}/${part}`;
      if (st[key] && st[key][0] === t) texts[key] = this.hereNow(key).v;
    }
    const got = blood.call('sync.take', { items, stamps: st, texts, albums: this.store.albums(), wholes, now: this.now(), clock: Date.now() });
    this.restamp(got.stamps);
    for (const [id, a] of Object.entries(got.albums)) this.store.takeSynced(id, a);
    const { done } = got; // [key, t, still to send?]: stamped once everything is in place

    let playsChanged = false;
    let wrappedChanged = false;
    for (const [kind, id, part, t, v] of got.others) {
      const w = { kind, id, part, t };
      const value = parse(v);
      if (value === undefined) continue;
      const mine = w.part === this.state.device;
      if (w.kind === 'profile') {
        this.store.putProfileSynced(w.id, value);
      } else if (w.kind === 'list') {
        this.store.putListSynced(w.id, value);
      } else if (w.kind === 'log') {
        plays.putLog(w.id, w.part, value, mine);
        playsChanged = true;
      } else if (w.kind === 'history') {
        if (w.part === 'ranges') plays.putHistoryRanges(w.id, value);
        else { const bar = w.id.lastIndexOf('|'); plays.putHistory(w.id.slice(0, bar), w.id.slice(bar + 1), value); }
        playsChanged = true;
      } else if (w.kind === 'spotify') {
        if (w.id === 'ranges') plays.putSpotifyRanges(w.part, value, mine); else plays.putSpotify(w.id, w.part, value, mine);
        playsChanged = true;
      } else if (w.kind === 'wrapped') {
        const year = Number(w.id);
        if (!Number.isInteger(year)) continue;
        const rec = wrapped.rec(year);
        if (w.part === 'seen') rec.seenAt = Number(value) || null;
        else if (w.part === 'hidden') rec.hidden = Boolean(value);
        else if (w.part === 'result' && value && value.snapshot && !wrapped.inSeason(year)) { rec.builtAt = value.builtAt || null; rec.snapshot = value.snapshot; } else continue;
        wrappedChanged = true;
      } else if (w.kind === 'pref') {
        if (w.id === 'covers' && value && covers.PROVIDER_IDS.includes(value.provider)) this.prefs.set('covers', { provider: value.provider });
      } else continue; // a kind a newer Eclipse syncs
      done.push([`${kind}/${id}/${part}`, t, 0]);
    }
    if (playsChanged) plays.taken();
    if (wrappedChanged) { wrapped.save(); wrapped.emit('change'); }

    // Stamp what was taken with the time it was changed at, and with what it says here now.
    for (const [key, t, send] of done) st[key] = [t, '', send];
    this.local = this.collect();
    for (const [key, t, send] of done) st[key] = [t, this.hereNow(key).m, send];
    this.waiting();
    return got.taken;
  }

  // -------------------------------------------------------------------------
  // Sending what changed here
  // -------------------------------------------------------------------------
  async push() {
    const st = this.state.stamps;
    const sent = (b) => { const s = st[b.key]; if (s && s[0] === b.t && s[1] === b.m) s[2] = 0; };
    let list = [];
    let bytes = 0;
    const flush = async () => {
      if (!list.length) return;
      await this.ask('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: list.map((b) => b.item) }) });
      list.forEach(sent);
      list = [];
      bytes = 0;
    };
    for (const key of Object.keys(st)) {
      const s = st[key];
      if (!s[2]) continue;
      const { v, m } = this.hereNow(key);
      if (m !== s[1]) continue; // changed again since the last look: the next round takes it
      const [kind, id, part] = split(key);
      if (kind === 'list' && !this.lists) continue; // a site that doesn't know lists yet would refuse everything sent with one: they wait
      const b = { key, t: s[0], m: s[1], item: [kind, id, part, s[0], v] };
      if (v.length > TOO_LARGE) {
        console.error(`[eclipse] ${key} is too large to sync (${v.length} characters); it stays on this device`);
        s[2] = 0;
      } else if (v.length > SMALL) {
        await this.ask(`/api/item?${new URLSearchParams({ kind, id, part, t: String(s[0]) })}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: v });
        sent(b);
      } else {
        list.push(b);
        bytes += v.length;
        if (list.length >= LIST_ITEMS || bytes >= LIST_BYTES) await flush();
      }
    }
    await flush();
    this.waiting();
  }

  /** Pictures added as covers: send the ones the account lacks, fetch the ones this device lacks. */
  async pictures() {
    const used = this.store.localCoversInUse();
    if (!used.size) return;
    if (!this.state.coversListed) {
      this.state.covers = (await this.ask('/api/covers')).names;
      this.state.coversListed = true;
    }
    const there = new Set(this.state.covers);
    let fetched = false;
    for (const url of used) {
      const file = covers.localName(url);
      if (!file) continue;
      const name = file.slice(file.lastIndexOf('/') + 1);
      if (host.data.has(file)) {
        if (there.has(name)) continue;
        let bytes = host.data.readBytes(file);
        // The site's database takes pictures up to a size; a larger one is sent smaller.
        for (const side of [1600, 1000]) if (bytes && bytes.length > MAX_COVER) bytes = await host.image.jpeg(bytes, side, 0.86);
        if (!bytes || bytes.length > MAX_COVER) continue;
        await this.ask(`/api/covers/${name}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes });
        there.add(name);
      } else {
        let res;
        try { res = await this.ask(`/api/covers/${name}`, undefined, true); } catch (err) { if (err.status === 404) continue; throw err; } // the device that has it hasn't sent it yet
        host.data.writeBytes(file, Buffer.from(await res.arrayBuffer()));
        there.add(name);
        fetched = true;
      }
    }
    this.state.covers = [...there];
    if (fetched) this.emit('pictures');
  }

  // -------------------------------------------------------------------------
  // Rounds
  // -------------------------------------------------------------------------
  /** One round: pull, apply, push. Asked for while one is running, it goes round once more. */
  async run() {
    if (!this.on_) return;
    if (this.running) { this.again = true; return; }
    this.running = true;
    clearTimeout(this.soon);
    clearTimeout(this.retryTimer);
    this.soon = null;
    this.firstTouch = 0;
    this.set({ state: 'syncing' });
    try {
      do {
        this.again = false;
        this.diff();
        const { items, cursor } = await this.pull();
        const wholes = await this.missing(items);
        if (!this.on_) return;
        this.diff();
        this.apply(items, wholes);
        this.state.cursor = cursor;
        await this.push();
        await this.pictures();
        this.save();
      } while (this.again && this.on_);
      this.retry = 0;
      this.set({ state: 'idle', at: Date.now(), error: '' });
    } catch (err) {
      this.save();
      if (err.status === 401) { this.set({ state: 'idle' }); this.emit('signed-out'); return; }
      this.set(err.offline ? { state: 'offline', error: '' } : { state: 'error', error: err.message });
      if (!err.offline) console.error('[eclipse] sync:', err.message);
      if (this.on_) {
        this.retryTimer = setTimeout(() => this.run(), RETRY_MS[Math.min(this.retry++, RETRY_MS.length - 1)]);
        if (this.retryTimer.unref) this.retryTimer.unref();
      }
    } finally {
      this.running = false;
    }
  }

  /** Something here changed (or may have): sync shortly. */
  touch() {
    if (!this.on_) return;
    if (this.running) { this.again = true; return; }
    const now = Date.now();
    if (!this.firstTouch) this.firstTouch = now;
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this.run(), Math.max(0, Math.min(SOON_MS, this.firstTouch + AT_MOST_MS - now)));
    if (this.soon.unref) this.soon.unref();
  }

  /**
   * Sync this library with `owner`'s account. A library that hasn't been
   * that account's starts over: everything here is given the time it says it
   * was last changed, and meets what the account has part by part.
   */
  start(owner) {
    if (this.state.owner !== owner) {
      this.state = this.blank(owner);
      this.cache = {};
      this.fresh = true;
      this.save();
    }
    if (this.on_) return;
    this.on_ = true;
    this.timer = setInterval(() => this.run(), EVERY_MS);
    if (this.timer.unref) this.timer.unref();
    this.run();
  }

  stop() {
    this.on_ = false;
    clearInterval(this.timer);
    clearTimeout(this.soon);
    clearTimeout(this.retryTimer);
    this.soon = null;
    this.set({ state: 'off' });
  }

  /** One last send before signing out, if the site answers in time. Returns what is still waiting. */
  async finish(ms = 8000) {
    if (!this.on_) return 0;
    const round = (async () => { while (this.running) await new Promise((r) => setTimeout(r, 100)); await this.run(); })();
    await Promise.race([round, new Promise((r) => setTimeout(r, ms))]);
    return this.waiting();
  }

  /** This library is no account's any more (it was removed from the device, or the account was deleted). */
  forget() {
    this.stop();
    this.state = this.blank('');
    this.cache = {};
    this.local = new Map();
    this.save();
    this.set({ waiting: 0, at: 0, error: '' });
  }
}

module.exports = { Sync };
