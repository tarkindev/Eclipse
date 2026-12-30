'use strict';

// Wrapped: your year in albums, from January 1 to November 30, out on
// December 1. Every number comes from what Eclipse really holds: ratings and
// reviews in the library, the play log, and imported Spotify and Apple Music history. A slide
// whose data isn't there is left out; nothing is estimated or filled in.
// Each slide also gets a song from the music it's about.
//
// The arithmetic is a rule (blood/wrapped.blood). The Wrapped class keeps one
// result per year (wrapped.json), looks up albums that aren't in the library so
// the top-album rule can be applied to them, and remembers which years you've
// opened.

const host = require('./host');
const { EventEmitter } = require('./emitter');

const FIRST_YEAR = 2026;
const LOOKUP_BUDGET = 40;   // albums outside the library looked up per build
const COVER_BUDGET = 40;

const releasedAt = (year) => new Date(year, 11, 1).getTime();
const seasonEnd = (year) => new Date(year + 1, 1, 1).getTime();

// ---------------------------------------------------------------------------
// Years, results and what you've opened
// ---------------------------------------------------------------------------
class Wrapped extends EventEmitter {
  /**
   * @param {{ store: object, plays: object, mb: object, covers: object, provider: () => string }} deps
   */
  constructor({ store, plays, mb, covers, provider }) {
    super();
    Object.assign(this, { store, plays, mb, covers, provider });
    this.name = 'wrapped.json';
    this.data = { years: {}, albums: {} };
    try {
      const text = host.data.read(this.name);
      const raw = text == null ? null : JSON.parse(text);
      if (raw && typeof raw === 'object') {
        if (raw.years && typeof raw.years === 'object') this.data.years = raw.years;
        if (raw.albums && typeof raw.albums === 'object') this.data.albums = raw.albums;
      }
    } catch (err) {
      console.error(`[eclipse] wrapped.json could not be read: ${err.message}`);
    }
    this.rev = 0;            // bumped when the library or the listening history changes
    this.built = new Map();  // year -> rev its result was built from
    this.jobs = new Map();   // year -> the build in progress
    this.progress = null;
    this.timer = null;
  }

  save() {
    try {
      host.data.write(this.name, JSON.stringify(this.data));
    } catch (err) {
      console.error('[eclipse] could not save Wrapped:', err.message);
    }
  }

  rec(year) {
    const k = String(year);
    if (!this.data.years[k]) this.data.years[k] = { seenAt: null, hidden: false, builtAt: null, snapshot: null };
    return this.data.years[k];
  }

  /** Years whose Wrapped is out, newest first. */
  years(now = Date.now()) {
    const out = [];
    for (let y = new Date(now).getFullYear(); y >= FIRST_YEAR; y--) if (now >= releasedAt(y)) out.push(y);
    return out;
  }

  inSeason(year, now = Date.now()) {
    return now >= releasedAt(year) && now < seasonEnd(year);
  }

  /** The library or the listening history changed: results in season are rebuilt shortly. */
  touch() {
    this.rev++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.warm(), 4000);
  }

  /** Build what's out and stale in the background, so it's ready when opened. */
  warm() {
    for (const year of this.years()) {
      const rec = this.rec(year);
      if (this.inSeason(year) ? this.built.get(year) !== this.rev : !rec.snapshot) this.get(year).catch((err) => console.error('[eclipse] Wrapped build failed:', err.message));
    }
  }

  /** A year's result. Fixed once its season (December and January) is over. */
  get(year, now = Date.now()) {
    if (!Number.isInteger(year) || year < FIRST_YEAR || now < releasedAt(year)) return Promise.resolve(null);
    const rec = this.rec(year);
    if (rec.snapshot && (!this.inSeason(year, now) || this.built.get(year) === this.rev)) return Promise.resolve(rec.snapshot);
    if (!this.jobs.has(year)) {
      const job = this.build(year).finally(() => { this.jobs.delete(year); this.progress = null; this.emit('change'); });
      this.jobs.set(year, job);
      this.emit('change');
    }
    return this.jobs.get(year);
  }

  async build(year) {
    const failed = new Set(); // couldn't be asked this time (offline): not remembered
    const tried = new Set();
    const run = () => this.plays.ask('wrapped', { year, albums: Object.values(this.store.data.albums), info: this.data.albums, gaveUp: [...failed] });
    const step = (done, total) => { this.progress = { year, done, total }; this.emit('progress', this.progress); };

    // Track lists that decide the top albums. Each answer can move the ranking
    // and raise a new question, so repeat until none is left.
    let out = run();
    let lookups = 0;
    for (;;) {
      const todo = out.needs.filter((e) => !tried.has(e.key));
      if (!todo.length || lookups >= LOOKUP_BUDGET) break;
      for (const e of todo) {
        if (lookups >= LOOKUP_BUDGET) break;
        tried.add(e.key);
        step(lookups, lookups + todo.length);
        lookups++;
        try { await this.lookup(e); } catch (err) { failed.add(e.key); console.error(`[eclipse] Wrapped couldn’t look up ${e.title}: ${err.message}`); }
      }
      out = run();
    }
    // Anything still unknown (offline, or past the budget) is ranked by the three-track rule.

    // Artwork for albums on the slides that aren't in the library.
    const bare = out.shown.filter((e) => { const i = this.data.albums[e.key]; return !(i && i.art); }).slice(0, COVER_BUDGET);
    for (let n = 0; n < bare.length; n++) {
      const e = bare[n];
      step(n, bare.length);
      const i = this.data.albums[e.key] || {};
      try {
        const found = await this.covers.autoCover({ artist: e.artist, title: e.title, mbid: i.mbid || '' }, i.mbid ? this.provider() : 'deezer');
        this.data.albums[e.key] = { ...i, image: found.image, art: true, at: Date.now() };
      } catch (err) {
        console.error(`[eclipse] Wrapped couldn’t find art for ${e.title}: ${err.message}`);
      }
    }

    const { S } = run();
    const rec = this.rec(year);
    rec.snapshot = S;
    rec.builtAt = Date.now();
    this.built.set(year, this.rev);
    this.save();
    return S;
  }

  /** Find an album on MusicBrainz and fetch its track list. */
  async lookup(e) {
    if (e.lib) {
      const a = this.store.data.albums[e.lib];
      if (!a) return;
      const list = await this.mb.trackList(a.mbid, true);
      this.store.setTracks(a.id, list ? list.tracks : null);
      return;
    }
    const found = await this.mb.findAlbum(e.artist, e.title, true);
    const kept = this.data.albums[e.key] || {};
    if (!found) { this.data.albums[e.key] = { ...kept, looked: true, at: Date.now() }; return; }
    const list = await this.mb.trackList(found.mbid, true);
    this.data.albums[e.key] = { ...kept, looked: true, mbid: found.mbid, year: found.year || 0, type: found.type || '', tracks: list ? list.tracks : [], at: Date.now() };
  }

  /** The song each slide of a year plays, by slide: { artist, album, track } (track '' means any track of the album). */
  songs(year) {
    const rec = this.data.years[String(year)];
    return (rec && rec.snapshot && rec.snapshot.songs) || {};
  }

  /** Forget every year on this device (signing out without keeping it). */
  forget() {
    this.data = { years: {}, albums: {} };
    this.built.clear();
    this.rev++;
    this.save();
    this.emit('change');
  }

  setSeen(year) {
    const rec = this.rec(year);
    if (!rec.seenAt) { rec.seenAt = Date.now(); this.save(); this.emit('change'); }
  }

  setHidden(year, hidden) {
    this.rec(year).hidden = Boolean(hidden);
    this.save();
    this.emit('change');
  }

  /** What the window needs to offer Wrapped: the years out, the one in season, and tags from years you've opened. */
  status(now = Date.now()) {
    const years = this.years(now).map((year) => {
      const rec = this.rec(year);
      const s = rec.snapshot;
      return {
        year, inSeason: this.inSeason(year, now), seen: Boolean(rec.seenAt), hidden: Boolean(rec.hidden),
        state: this.jobs.has(year) && !s ? 'building' : !s ? 'pending' : s.thin ? 'thin' : 'ready',
        counts: s ? s.counts : null,
      };
    });
    const tags = {};
    for (const y of years) {
      const rec = this.rec(y.year);
      if (!y.seen || !rec.snapshot) continue;
      for (const t of rec.snapshot.tags || []) (tags[t.id] = tags[t.id] || []).push({ year: y.year, kind: t.kind, label: t.label, short: t.short, rank: t.rank });
    }
    for (const list of Object.values(tags)) list.sort((a, b) => b.year - a.year || a.rank - b.rank);
    const y = new Date(now).getFullYear();
    const next = now >= releasedAt(y) ? y + 1 : y;
    return { years, tags, next: Math.max(next, FIRST_YEAR), progress: this.progress };
  }
}

module.exports = { Wrapped };
