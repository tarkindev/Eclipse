'use strict';

// Apple Music, from the data Apple sends when you ask privacy.apple.com for a
// copy of your data ("Apple Media Services information" → Apple Music Activity).
// No account connection and no key: reading Apple Music live needs a paid
// Apple Developer membership. Three files in that export are read:
//   - Apple Music Library Tracks.json    every song in your library
//   - Apple Music Play Activity.csv      one row per playback event, with times
//   - Apple Music - Play History Daily Tracks.csv   plays per song per day
// Apple doesn't document these files and has renamed columns between exports,
// so columns and keys are matched loosely, and an error names what was found.

const SOURCE = 'Apple Music';
const MIN_PLAY_MS = 30_000;
const MAX_PLAY_MS = 6 * 3600_000;

const clean = (s, max = 300) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
/** A loose key for matching names across files: lowercase letters and digits only. */
const loose = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
const keyOf = (s) => String(s || '').replace(/^﻿/, '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// ---------------------------------------------------------------------------
// Library Tracks (JSON)
// ---------------------------------------------------------------------------
const LIB_KEYS = {
  title: ['title', 'name', 'songname', 'trackname'],
  artist: ['artist', 'artistname', 'trackartist'],
  albumArtist: ['albumartist', 'albumartistname'],
  album: ['album', 'albumname', 'albumtitle'],
  year: ['trackyear', 'year', 'releaseyear', 'releasedate', 'albumyear'],
  plays: ['trackplaycount', 'playcount', 'plays', 'numberofplays'],
  like: ['tracklikerating', 'likerating', 'trackrating', 'loved', 'islove', 'isloved', 'favorite', 'isfavorite'],
  albumLike: ['albumlikerating', 'albumloved', 'albumfavorite'],
  kind: ['contenttype', 'mediatype', 'mediakind', 'kind'],
};

/** The value of the first of `names` that `obj` has, matching keys loosely. */
function picker(obj) {
  const byKey = new Map(Object.keys(obj).map((k) => [keyOf(k), k]));
  return (names) => {
    for (const n of names) {
      const k = byKey.get(n);
      if (k !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
    }
    return undefined;
  };
}

/** LIKE / LOVE / true / 1 → 1, DISLIKE → -1, anything else → 0. */
function likeValue(v) {
  if (v === true || v === 1) return 1;
  const s = String(v ?? '').trim().toLowerCase();
  if (/^(dis|un)lik|^dislove|^false$|^-1$/.test(s)) return -1;
  if (/^(like|love|liked|loved|true|1|yes|favou?rite)/.test(s)) return 1;
  return 0;
}

/** The array of track objects in a parsed JSON file, or null if it isn't a Library Tracks file. */
function libraryRows(json) {
  let list = Array.isArray(json) ? json : null;
  if (!list && json && typeof json === 'object') list = Object.values(json).find((v) => Array.isArray(v) && v.some((x) => x && typeof x === 'object')) || null;
  if (!list) return null;
  const objs = list.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
  if (!objs.length) return null;
  // Spotify's files have their own shapes; don't claim them.
  if (objs.some((x) => x.master_metadata_album_album_name !== undefined || x.ts !== undefined || x.msPlayed !== undefined)) return null;
  const sample = objs.slice(0, 200);
  const looks = sample.filter((x) => {
    const pick = picker(x);
    return pick(LIB_KEYS.album) !== undefined && pick(LIB_KEYS.title) !== undefined;
  }).length;
  return looks / sample.length >= 0.5 ? objs : null;
}

const isLibrary = (json) => Boolean(libraryRows(json));

/** Songs in an Apple Music library: [{ title, artist, albumArtist, album, year, plays, like, albumLike }]. */
function libraryTracks(json) {
  const rows = libraryRows(json);
  if (!rows) throw new Error('This isn’t an Apple Music Library Tracks file.');
  const out = [];
  for (const r of rows) {
    const pick = picker(r);
    const kind = String(pick(LIB_KEYS.kind) || '');
    if (/video|podcast|book|movie|tv/i.test(kind)) continue;
    const title = clean(pick(LIB_KEYS.title));
    const album = clean(pick(LIB_KEYS.album));
    const artist = clean(pick(LIB_KEYS.artist));
    const albumArtist = clean(pick(LIB_KEYS.albumArtist));
    if (!title || !album || !(artist || albumArtist)) continue;
    const ym = String(pick(LIB_KEYS.year) ?? '').match(/\b(1[89]\d\d|20\d\d)\b/);
    out.push({
      title, album, artist: artist || albumArtist, albumArtist: albumArtist || artist,
      year: ym ? Number(ym[1]) : null,
      plays: Math.max(0, parseInt(pick(LIB_KEYS.plays), 10) || 0),
      like: likeValue(pick(LIB_KEYS.like)),
      albumLike: likeValue(pick(LIB_KEYS.albumLike)),
    });
  }
  return out;
}

/**
 * Library songs grouped into albums. An album counts when you have 3 or more
 * of its songs, or loved the album or 2 of its songs; a single saved song
 * isn't an album taste signal. Disliked albums are left out.
 */
function libraryAlbums(tracks) {
  const groups = new Map();
  for (const t of tracks) {
    const k = `${loose(t.albumArtist)}\u0001${loose(t.album)}`;
    let g = groups.get(k);
    if (!g) { g = { artist: t.albumArtist, title: t.album, year: null, plays: 0, songs: 0, liked: 0, albumLike: 0 }; groups.set(k, g); }
    g.songs++;
    g.plays += t.plays;
    if (t.like > 0) g.liked++;
    if (t.albumLike) g.albumLike = t.albumLike;
    if (t.year && (!g.year || t.year < g.year)) g.year = t.year;
  }
  return [...groups.values()]
    .filter((g) => g.albumLike >= 0 && (g.songs >= 3 || g.albumLike > 0 || g.liked >= 2))
    .sort((a, b) => (b.albumLike - a.albumLike) || (b.plays - a.plays) || (b.songs - a.songs))
    .map((g) => ({ artist: g.artist, title: g.title, year: g.year, plays: g.plays }));
}

/** Look up a song's album and artists from the library, for history files that leave them out. */
class Lookup {
  constructor(tracks = []) {
    this.byAlbum = new Map();  // song|album -> track
    this.byArtist = new Map(); // song|artist -> track
    for (const t of tracks) this.add(t);
  }

  add(t) {
    const song = loose(t.title);
    const set = (map, k) => { if (!map.has(k)) map.set(k, t); };
    set(this.byAlbum, `${song}|${loose(t.album)}`);
    for (const a of [t.artist, t.albumArtist]) set(this.byArtist, `${song}|${loose(a)}`);
  }

  get size() { return this.byAlbum.size; }
  inAlbum(song, album) { return this.byAlbum.get(`${loose(song)}|${loose(album)}`) || null; }
  byCredit(song, artist) { return this.byArtist.get(`${loose(song)}|${loose(artist)}`) || null; }
}

// ---------------------------------------------------------------------------
// History (CSV)
// ---------------------------------------------------------------------------
const normalizeHeader = (h) => String(h || '').replace(/^﻿/, '').trim().toLowerCase().replace(/[_\s]+/g, ' ');

function column(header, names) {
  for (const n of names) {
    const i = header.indexOf(n);
    if (i !== -1) return i;
  }
  return -1;
}

const ACT = {
  song: ['song name', 'content name', 'track name', 'title'],
  album: ['album name', 'container album name'],
  artist: ['artist name', 'artist'],
  containerArtist: ['container artist name'],
  ms: ['play duration milliseconds', 'play duration in milliseconds', 'play duration ms'],
  start: ['event start timestamp', 'event start time'],
  end: ['event end timestamp', 'event end time'],
  received: ['event received timestamp'],
  type: ['event type'],
  media: ['media type'],
  offset: ['utc offset in seconds'],
};

/** Which Apple Music history file a CSV is, from its header row: 'activity', 'daily' or ''. */
function historyKind(headerRow) {
  const header = headerRow.map(normalizeHeader);
  if (column(header, ACT.ms) !== -1 && column(header, ACT.song) !== -1 && (column(header, ACT.start) !== -1 || column(header, ACT.end) !== -1)) return 'activity';
  if (header.includes('track description') && header.includes('date played')) return 'daily';
  return '';
}

const time = (s) => {
  const v = String(s || '').trim();
  if (!v) return NaN;
  const t = Date.parse(v);
  return Number.isFinite(t) && t > 0 ? t : NaN;
};

const columnsFound = (header) => header.filter(Boolean).slice(0, 14).join(', ') || 'none';

/**
 * Plays from Apple Music Play Activity.csv rows. Songs with no artist column
 * are matched to your library (by song and album) when one is given.
 * @returns {{ plays: object[], range: number[] | null, noArtist: number }}
 */
function playsFromActivity(rows, lookup = new Lookup()) {
  const header = rows[0].map(normalizeHeader);
  const c = Object.fromEntries(Object.entries(ACT).map(([k, names]) => [k, column(header, names)]));
  if (c.song === -1 || c.album === -1) throw new Error(`This Play Activity file has no song or album column. Columns found: ${columnsFound(header)}.`);
  const body = rows.slice(1);
  // Some exports log a start and an end event for each play: count the ends only.
  const ends = c.type !== -1 && body.some((r) => String(r[c.type]).trim().toUpperCase() === 'PLAY_END');
  const plays = [];
  let from = Infinity; let to = -Infinity; let noArtist = 0;
  for (const r of body) {
    if (ends && String(r[c.type]).trim().toUpperCase() !== 'PLAY_END') continue;
    if (c.media !== -1 && /video/i.test(r[c.media] || '')) continue;
    const start = c.start === -1 ? NaN : time(r[c.start]);
    const end = c.end === -1 ? NaN : time(r[c.end]);
    let ms = Number(String(r[c.ms] ?? '').trim());
    if (!Number.isFinite(ms) || ms <= 0) ms = Number.isFinite(start) && Number.isFinite(end) ? end - start : 0;
    ms = Math.min(MAX_PLAY_MS, Math.max(0, Math.round(ms)));
    let t = Number.isFinite(start) ? start : Number.isFinite(end) ? end - ms : (c.received === -1 ? NaN : time(r[c.received]) - ms);
    if (!Number.isFinite(t)) continue;
    from = Math.min(from, t);
    to = Math.max(to, t + ms);
    const track = clean(r[c.song]);
    const album = clean(r[c.album]);
    if (!track || !album || ms < MIN_PLAY_MS) continue;
    const lib = lookup.inAlbum(track, album);
    let artist = c.artist === -1 ? '' : clean(r[c.artist]);
    if (!artist && lib) artist = lib.artist;
    if (!artist && c.containerArtist !== -1) artist = clean(r[c.containerArtist]);
    if (!artist) { noArtist++; continue; }
    const aa = lib && lib.albumArtist && loose(lib.albumArtist) !== loose(artist) ? lib.albumArtist : '';
    t = Math.round(t);
    plays.push({ t, ms, track, artist, album, ...(aa ? { aa } : {}) });
  }
  return { plays, range: from <= to ? [from, to] : null, noArtist };
}

/**
 * Plays from "Play History Daily Tracks.csv": a count per song per day, with
 * no album and no exact time. The album comes from your library; each play
 * is placed in the first hour Apple lists for that day.
 * @returns {{ plays: object[], ranges: number[][], noAlbum: number }}
 */
function playsFromDaily(rows, lookup = new Lookup()) {
  const header = rows[0].map(normalizeHeader);
  const desc = header.indexOf('track description');
  const date = header.indexOf('date played');
  const count = column(header, ['play count', 'plays']);
  const ms = column(header, ACT.ms);
  const hours = column(header, ['hours', 'hour']);
  const plays = [];
  const ranges = [];
  let noAlbum = 0;
  for (const r of rows.slice(1)) {
    const d = String(r[date] || '').trim().match(/^(\d{4})-?(\d{2})-?(\d{2})/);
    if (!d) continue;
    const dayStart = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3])).getTime();
    if (!Number.isFinite(dayStart)) continue;
    ranges.push([dayStart, dayStart + 86_400_000 - 1]);
    const n = Math.max(1, parseInt(r[count], 10) || 1);
    const total = ms === -1 ? 0 : Number(r[ms]) || 0;
    const each = Math.min(MAX_PLAY_MS, Math.round(total / n));
    if (each < MIN_PLAY_MS) continue;
    const m = String(r[desc] || '').match(/^(.*?)\s+-\s+(.*)$/);
    if (!m) continue;
    const artist = clean(m[1]);
    const track = clean(m[2]);
    const lib = lookup.byCredit(track, artist);
    if (!lib) { noAlbum += n; continue; }
    const hour = hours === -1 ? NaN : parseInt(String(r[hours] || '').split(/[,\s]+/).find(Boolean), 10);
    let t = dayStart + (hour >= 0 && hour < 24 ? hour : 12) * 3_600_000;
    for (let i = 0; i < n; i++, t += each) {
      const aa = lib.albumArtist && loose(lib.albumArtist) !== loose(artist) ? lib.albumArtist : '';
      plays.push({ t, ms: each, track, artist, album: lib.album, ...(aa ? { aa } : {}) });
    }
  }
  return { plays, ranges, noAlbum };
}

/** Play counts per album (5 or more plays), for the album importer. */
function albumsFromPlays(plays) {
  const counts = new Map();
  for (const p of plays) {
    const artist = p.aa || p.artist;
    const k = `${loose(artist)}\u0001${loose(p.album)}`;
    const c = counts.get(k) || { artist, title: p.album, plays: 0 };
    c.plays++;
    counts.set(k, c);
  }
  return [...counts.values()].filter((c) => c.plays >= 5).sort((a, b) => b.plays - a.plays);
}

module.exports = {
  SOURCE, isLibrary, libraryTracks, libraryAlbums, Lookup, historyKind, playsFromActivity, playsFromDaily, albumsFromPlays,
};
