'use strict';

// A song's lyrics. They're looked for in turn:
//
//   own     words you pasted or timed yourself
//   file    the lyrics in the tags of your music file for the song
//   beside  an .lrc file next to it, with the same name
//   lrclib  LRCLIB (https://lrclib.net), free and open to any app, most of it timed
//   ovh     lyrics.ovh, plain words only
//
// Yours always win. Of the rest, the first that's timed to this recording is
// shown, or else the first with any words. Nothing is asked of a site until
// you open a song's lyrics, and then only for its title, artist, album and
// length. What's found is remembered while Eclipse is open and never saved;
// only your own words, and which version you chose, are kept (lyrics.json, on
// this device). Which answer is the song, and what its text says is sung when,
// are rules (blood/lyrics.blood).

const host = require('./host');
const blood = require('./blood');
const { readTags } = require('./tags');

const AGENT = 'Eclipse/1.5 (music rating app)';
const NAME = 'lyrics.json';
const SOURCES = { own: 'Your words', file: 'Your music file', beside: 'The .lrc file beside your music', lrclib: 'LRCLIB', ovh: 'lyrics.ovh' };
const GAP_MS = 250;            // LRCLIB asks for a pause between requests
const MISS_TTL = 10 * 60e3;    // a song nobody had is looked for again after this
const MOST_KEPT = 200;         // songs remembered while Eclipse is open
const MOST_VERSIONS = 8;
const MAX_TEXT = 200_000;
const MAX_FILE = 2 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const words = (s, max = 300) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------------------
// The two sites
// ---------------------------------------------------------------------------
let last = Promise.resolve();
let quietUntil = 0; // LRCLIB asked Eclipse to wait

/** Ask LRCLIB, one request at a time. null when it doesn't have it. */
function lrclib(path, params) {
  const job = last.then(async () => {
    if (Date.now() < quietUntil) throw new Error('LRCLIB asked Eclipse to slow down');
    const res = await fetch(`https://lrclib.net/api/${path}${params ? `?${new URLSearchParams(params)}` : ''}`, {
      // A page can't set its User-Agent, so LRCLIB takes the app's name this way too.
      headers: { 'User-Agent': AGENT, 'Lrclib-Client': AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    });
    if (res.status === 404) return null;
    if (res.status === 429 || res.status === 503) {
      quietUntil = Date.now() + Math.min(300, Math.max(10, Number(res.headers.get('retry-after')) || 30)) * 1000;
      throw new Error('LRCLIB asked Eclipse to slow down');
    }
    if (!res.ok) throw new Error(`LRCLIB returned HTTP ${res.status}`);
    return res.json();
  });
  last = job.then(() => sleep(GAP_MS), () => sleep(GAP_MS));
  return job;
}

async function ovh(title, artist) {
  const res = await fetch(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(title)}`, {
    headers: { 'User-Agent': AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 404) return '';
  if (!res.ok) throw new Error(`lyrics.ovh returned HTTP ${res.status}`);
  const body = await res.json();
  // Some of its answers start with a line naming the song, in French.
  return String((body && body.lyrics) || '').slice(0, MAX_TEXT).replace(/^\s*Paroles de la chanson [^\n]*\n/i, '');
}

// ---------------------------------------------------------------------------
// Versions: one source's words for a song
// ---------------------------------------------------------------------------
/** A version as the window shows it, or null when there are no words in it. `fits`: timed to this recording. */
function version(source, id, read, { album = '', ms = 0, fits = true } = {}) {
  if (!read.lines.length) return null;
  return { source, id, name: SOURCES[source], album, ms, fits, timed: read.timed, worded: read.worded, lines: read.lines };
}

/** One of LRCLIB's records. */
function fromRecord(r, fits) {
  const album = words(r.albumName);
  const about = { album: /^(null|undefined|<?unknown( album)?>?)$/i.test(album) ? '' : album, ms: Math.round((Number(r.duration) || 0) * 1000), fits };
  const id = `lrclib:${Number(r.id) || 0}`;
  const worded = r.hasWordSync && r.lyricsfile ? version('lrclib', id, blood.call('lyrics.file', String(r.lyricsfile)), about) : null;
  return worded || version('lrclib', id, blood.call('lyrics.read', String(r.syncedLyrics || r.plainLyrics || '')), about);
}

/** What the rules need to know of LRCLIB's records to tell which are the song. */
const rowOf = (r) => ({
  title: r.trackName, artist: r.artistName, ms: (Number(r.duration) || 0) * 1000,
  timed: Boolean(r.syncedLyrics), text: Boolean(r.syncedLyrics || r.plainLyrics), instrumental: Boolean(r.instrumental),
});

/** LRCLIB's records of a song, best first: { versions, instrumental }. `all`: search even when it has the very recording. */
async function askLrclib(want, all) {
  const asks = blood.call('lyrics.asks', want);
  const versions = [];
  let instrumental = false;
  const add = (r, fits) => {
    const v = r.instrumental ? null : fromRecord(r, fits);
    if (r.instrumental && fits) instrumental = true;
    if (v && !versions.some((o) => o.id === v.id || (o.timed === v.timed && JSON.stringify(o.lines) === JSON.stringify(v.lines)))) versions.push(v);
  };
  const seconds = Math.round(want.ms / 1000);
  // Its own match first: the same title and artist, within two seconds of this length.
  if (asks.length && seconds >= 1 && seconds <= 3600) {
    const r = await lrclib('get', { track_name: want.title, artist_name: want.artist, ...(want.album ? { album_name: want.album } : {}), duration: String(seconds) });
    if (r) add(r, true);
  }
  for (const ask of asks) {
    if (!all && versions.some((v) => v.timed && v.fits)) break;
    const rows = await lrclib('search', { track_name: ask.title, artist_name: ask.artist });
    const list = Array.isArray(rows) ? rows : [];
    for (const p of blood.call('lyrics.pick', list.map(rowOf), want)) if (versions.length < MOST_VERSIONS) add(list[p.i], p.fits);
  }
  return { versions, instrumental: instrumental && !versions.length };
}

/** Text in whichever encoding a lyrics file is in. */
function decode(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('windows-1252').decode(buf); }
}

async function textOf(file) {
  const fh = await host.files.open(file);
  try {
    if (fh.size > MAX_FILE) throw new Error('That file is too large to be lyrics.');
    return decode(await fh.read(0, fh.size)).slice(0, MAX_TEXT);
  } finally { await fh.close(); }
}

// ---------------------------------------------------------------------------
class Lyrics {
  /** `fileOf(id, track)`: the music file the library has for a song, or ''. */
  constructor({ fileOf }) {
    this.fileOf = fileOf;
    this.found = new Map();  // song -> { at, online, versions, instrumental, failed }, most recent last
    this.asking = new Map(); // song -> the lookup in progress
    this.songs = {};         // what you've kept, by song: { title, artist, text, pick, shift, at }
    try {
      const raw = JSON.parse(host.data.read(NAME) || '{}');
      if (raw && raw.songs && typeof raw.songs === 'object') this.songs = raw.songs;
    } catch (err) {
      console.error(`[eclipse] lyrics.json could not be read: ${err.message}`);
      if (host.data.has(NAME)) host.data.keepAside(NAME);
    }
  }

  save() { host.data.write(NAME, JSON.stringify({ songs: this.songs }, null, 2)); }

  /** Forget everything kept, when the library is removed from this device. */
  forget() { this.songs = {}; this.found.clear(); host.data.remove(NAME); }

  /** What the window asks about, checked. null when it names no song. */
  want(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const title = words(r.title); const artist = words(r.artist);
    if (!title) return null;
    const ms = Number(r.ms);
    const want = { title, artist, album: words(r.album), ms: ms > 0 && ms < 86400000 ? Math.round(ms) : 0 };
    return { ...want, file: this.fileOf(String(r.id || ''), Number(r.track)) || '', key: blood.call('lyrics.key', artist, title) };
  }

  /** Change what's kept for a song; an entry with nothing in it goes. */
  keep(want, changes) {
    const next = { title: want.title, artist: want.artist, text: '', pick: '', shift: 0, ...this.songs[want.key], ...changes, at: Date.now() };
    if (next.text || next.pick || next.shift) this.songs[want.key] = next; else delete this.songs[want.key];
    this.save();
  }

  /** What's on this device for a song: the tags of its file, then the .lrc beside it. */
  async here(want) {
    if (!want.file) return [];
    const out = [];
    try {
      const { words: text } = await readTags(want.file, { art: false, words: true });
      if (text) out.push(version('file', 'file', blood.call('lyrics.read', text)));
    } catch (err) { console.error(`[eclipse] lyrics in a music file: ${err.message}`); }
    try {
      const beside = host.files.join(host.files.folder(want.file), host.files.name(want.file).replace(/\.[^.]+$/, '.lrc'));
      if (await host.files.kind(beside) === 'file') out.push(version('beside', 'beside', blood.call('lyrics.read', await textOf(beside))));
    } catch (err) { console.error(`[eclipse] lyrics beside a music file: ${err.message}`); }
    return out.filter(Boolean);
  }

  /** Every version looked up so far for a song, looking further when it's needed. `all`: ask every source. */
  async lookUp(want, all) {
    const id = `${want.key}|${want.album}|${Math.round(want.ms / 1000)}|${want.file}`;
    const had = this.found.get(id);
    const good = had && (had.versions.length || Date.now() - had.at < MISS_TTL) && !had.failed && (had.all || !all);
    if (good) return had;
    const turn = `${id}|${Boolean(all)}`;
    if (!this.asking.has(turn)) {
      this.asking.set(turn, this.ask(want, all).then((res) => {
        this.found.delete(id);
        this.found.set(id, { ...res, at: Date.now(), all });
        while (this.found.size > MOST_KEPT) this.found.delete(this.found.keys().next().value);
        return this.found.get(id);
      }).finally(() => this.asking.delete(turn)));
    }
    return this.asking.get(turn);
  }

  async ask(want, all) {
    const versions = await this.here(want);
    let instrumental = false;
    const failed = [];
    if (want.artist && (all || !versions.some((v) => v.timed))) {
      try {
        const res = await askLrclib(want, all);
        versions.push(...res.versions);
        instrumental = res.instrumental;
      } catch (err) { console.error(`[eclipse] lyrics: ${err.message}`); failed.push(SOURCES.lrclib); }
      if (all || (!versions.length && !instrumental)) {
        try {
          for (const ask of blood.call('lyrics.asks', want)) {
            const v = version('ovh', 'ovh', blood.call('lyrics.read', await ovh(ask.title, ask.artist)));
            if (v) { versions.push(v); break; }
          }
        } catch (err) { console.error(`[eclipse] lyrics: ${err.message}`); failed.push(SOURCES.ovh); }
      }
    }
    return { versions, instrumental, failed: failed.length ? failed : null };
  }

  /** Your own words for a song, as a version. */
  own(want) {
    const mine = this.songs[want.key];
    return mine && mine.text ? version('own', 'own', blood.call('lyrics.read', mine.text)) : null;
  }

  answer(want, shown, { instrumental = false, failed = null } = {}) {
    const mine = this.songs[want.key];
    return { ok: true, key: want.key, title: want.title, artist: want.artist, shown, instrumental: instrumental && !shown, failed: shown ? null : failed, shift: (mine && Number(mine.shift)) || 0, mine: Boolean(mine && mine.text) };
  }

  /** A song's lyrics: { shown (a version, or null), instrumental, failed (the sites that didn't answer), shift, mine }. */
  async get(raw, again = false) {
    const want = this.want(raw);
    if (!want) return { ok: false, error: 'There’s no song to look for.' };
    if (again) this.found.clear(); // a file's tags may have changed too
    const mine = this.songs[want.key] || {};
    const own = this.own(want);
    if (own && (!mine.pick || mine.pick === 'own')) return this.answer(want, own);
    if (mine.pick) {
      const chosen = await this.chosen(want, mine.pick);
      if (chosen || own) return this.answer(want, chosen || own);
    }
    const res = await this.lookUp(want, false);
    // The first that can be followed, then the first there is.
    return this.answer(want, res.versions.find((v) => v.timed && v.fits) || res.versions[0] || null, res);
  }

  /** The version you chose for a song, wherever it is now. */
  async chosen(want, pick) {
    for (const res of this.found.values()) { const v = pick.startsWith('lrclib:') && res.versions.find((o) => o.id === pick); if (v) return { ...v, fits: true }; }
    try {
      if (pick.startsWith('lrclib:')) { const r = await lrclib(`get/${Number(pick.slice(7)) || 0}`); return r ? fromRecord(r, true) : null; }
      return (await this.lookUp(want, pick === 'ovh')).versions.find((v) => v.id === pick) || null;
    } catch (err) { console.error(`[eclipse] lyrics: ${err.message}`); return null; }
  }

  /** Every version there is of a song's lyrics, yours first. */
  async all(raw) {
    const want = this.want(raw);
    if (!want) return { ok: false, error: 'There’s no song to look for.' };
    const res = await this.lookUp(want, true);
    return { ok: true, key: want.key, versions: [this.own(want), ...res.versions].filter(Boolean), failed: res.failed };
  }

  /** Show this version of a song's lyrics from now on. A nudge was made for the one before, so it goes. */
  async choose(raw, id) {
    const want = this.want(raw);
    const pick = /^(own|file|beside|ovh|lrclib:\d{1,15})$/.test(id) ? id : '';
    if (!want || !pick) return { ok: false, error: 'That version isn’t there any more.' };
    this.keep(want, { pick, shift: 0 });
    return this.get(raw);
  }

  /** Keep your own words for a song: text, or lines with the times you gave them. Empty ones are let go. */
  put(raw, given) {
    const want = this.want(raw);
    if (!want) return { ok: false, error: 'There’s no song to keep these for.' };
    const text = (Array.isArray(given) ? blood.call('lyrics.write', given.slice(0, 3000)) : String(given || '')).slice(0, MAX_TEXT).trim();
    if (text && !blood.call('lyrics.read', text).lines.length) return { ok: false, error: 'There are no words in that.' };
    this.keep(want, { text, pick: '', shift: 0 });
    return this.get(raw);
  }

  /** Show timed lines earlier or later than they say, by so many milliseconds. */
  nudge(raw, ms) {
    const want = this.want(raw);
    if (!want) return { ok: false };
    const shift = Math.max(-60000, Math.min(60000, Math.round(Number(ms) || 0)));
    this.keep(want, { shift });
    return { ok: true, shift };
  }

  /** The text of a lyrics file you choose. */
  async open() {
    const picked = await host.pick({ title: 'Open lyrics', filters: [{ name: 'Lyrics', extensions: ['lrc', 'txt'] }] });
    if (!picked) return { ok: false, cancelled: true };
    return { ok: true, text: await textOf(picked[0]) };
  }

  /** Lines as text to edit. */
  text(lines) { return blood.call('lyrics.write', Array.isArray(lines) ? lines.slice(0, 3000) : []); }
}

module.exports = { Lyrics, SOURCES };
