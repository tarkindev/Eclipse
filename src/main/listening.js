'use strict';

// Matching plays to albums, tracks and artists. Players and imported histories
// spell things differently from MusicBrainz ("Runaway (feat. Pusha T)",
// "Future, Metro Boomin"), so names are compared in a normalized form.

const { normalize } = require('./musicbrainz');

/** normalize(), with a fallback for names it empties (non-Latin scripts). */
const nameKey = (s) => normalize(s) || `~${String(s || '').toLowerCase().trim()}`;

/** A track title without what editions add to it: featured guests, "Remastered 2011", "Explicit". */
function trackKey(title) {
  const s = String(title || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\s*[([][^)\]]*\b(feat|ft|featuring|with|remaster(ed)?|version|edit|mix|bonus|explicit|clean|mono|stereo)\b[^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+[^-]*\b(remaster(ed)?|version|edit|mix|bonus|mono|stereo)\b.*$/, '')
    .replace(/\s+(feat|ft|featuring)\.?\s+.*$/, '')
    .replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  return s || `~${String(title || '').toLowerCase().trim()}`;
}

/** Two artist credits that name the same act, or one inside the other ("Future" in "Future & Metro Boomin"). */
function compatible(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 3 && long.includes(short);
}

const FEAT = /\s+[([]?(?:feat\.?|ft\.?|featuring)\s+/i;
const JOIN = /\s*,\s+|\s+(?:&|x|×)\s+/gi;

/**
 * Which act a credit belongs to. "Drake, 21 Savage" is Drake when Drake is an
 * artist known on his own; "Tyler, The Creator" and "Earth, Wind & Fire" stay
 * whole because no shorter part of them is.
 */
class Artists {
  constructor() {
    this.known = new Map(); // key -> the spelling first seen
  }

  /** A name that stands for one act: an album artist from Spotify, or any credit with no separator in it. */
  know(name, whole = false) {
    const n = String(name || '').trim();
    if (!n || (!whole && (FEAT.test(n) || n.search(JOIN) !== -1))) return;
    const k = nameKey(n);
    if (!this.known.has(k)) this.known.set(k, n);
  }

  main(name) {
    const full = String(name || '').trim();
    if (!full) return '';
    const hit = this.known.get(nameKey(full));
    if (hit) return hit;
    const lead = full.split(FEAT)[0].trim() || full;
    const leadHit = this.known.get(nameKey(lead));
    if (leadHit) return leadHit;
    // The longest opening part that is a known act.
    const cuts = [...lead.matchAll(JOIN)].map((m) => m.index).reverse();
    for (const at of cuts) {
      const part = this.known.get(nameKey(lead.slice(0, at)));
      if (part) return part;
    }
    return lead;
  }
}

/** A play by the album's artist (in either credit). */
const byArtist = (artist, p) => compatible(artist, nameKey(p.artist)) || Boolean(p.aa && compatible(artist, nameKey(p.aa)));

/** trackKey -> [{ album, artist }] for the tracks you added to library albums, whose plays count from any album. */
function ownTracks(albums) {
  const out = new Map();
  for (const a of albums) {
    if (!a.tracksEdited) continue;
    const artist = nameKey(a.artist);
    for (const t of a.tracks || []) {
      if (!t.own) continue;
      const k = trackKey(t.title);
      if (!out.has(k)) out.set(k, []);
      if (!out.get(k).some((x) => x.album === a)) out.get(k).push({ album: a, artist });
    }
  }
  return out;
}

/**
 * Sorts plays into albums. An album in the library is matched by title and a
 * compatible artist; then a track you added to a library album claims its
 * plays from albums outside the library (a single, a deluxe edition);
 * anything else becomes an album of its own, keyed by artist and title.
 */
class Resolver {
  constructor(albums, plays) {
    this.artists = new Artists();
    this.byTitle = new Map();
    for (const a of albums) {
      const k = nameKey(a.title);
      if (!this.byTitle.has(k)) this.byTitle.set(k, []);
      this.byTitle.get(k).push({ album: a, artist: nameKey(a.artist) });
      this.artists.know(a.artist);
    }
    for (const p of plays) {
      if (p.exact) this.artists.know(p.artist, true);
      else { this.artists.know(p.artist); if (p.aa) this.artists.know(p.aa); }
    }
    this.cache = new Map();
    this.own = ownTracks(albums);
    this.libHits = new Map(); // album id -> its resolve() result, for plays claimed by a track you added
  }

  libHit(a) {
    let hit = this.libHits.get(a.id);
    if (!hit) { hit = { key: `lib:${a.id}`, lib: a, title: a.title, artist: this.artists.main(a.artist) }; this.libHits.set(a.id, hit); }
    return hit;
  }

  /** { key, lib (library album or null), title, artist } for a play. */
  resolve(p) {
    const ck = `${p.album}\u0001${p.aa || ''}\u0001${p.artist}\u0001${p.exact ? 1 : 0}`;
    let hit = this.cache.get(ck);
    if (hit && hit.lib) return hit;
    if (!hit) hit = this.byAlbum(p, ck);
    if (hit.lib || !this.own.size) return hit;
    const claim = (this.own.get(trackKey(p.track)) || []).find((c) => byArtist(c.artist, p));
    return claim ? this.libHit(claim.album) : hit;
  }

  byAlbum(p, ck) {
    let hit;
    const title = nameKey(p.album);
    const credits = [p.aa, p.artist].filter(Boolean).map(nameKey);
    const match = (this.byTitle.get(title) || []).find((c) => credits.some((x) => compatible(c.artist, x)));
    if (match) {
      const a = match.album;
      // Spotify's history names the album's artist exactly; a player or Apple's history names the track's.
      hit = { key: `lib:${a.id}`, lib: a, title: a.title, artist: this.artists.main(p.exact ? p.artist : a.artist) };
    } else {
      const artist = this.artists.main(p.aa || p.artist);
      hit = { key: `x:${nameKey(artist)}|${title}`, lib: null, title: p.album, artist };
    }
    this.cache.set(ck, hit);
    return hit;
  }
}

/**
 * One library album's plays per track, for the album panel. A track you added
 * also counts its plays from other albums by the artist.
 */
function albumPlays(album, plays) {
  const title = nameKey(album.title);
  const artist = nameKey(album.artist);
  const own = new Set((album.tracksEdited ? album.tracks || [] : []).filter((t) => t.own).map((t) => trackKey(t.title)));
  const counts = new Map(); // track key -> { title, plays }
  let total = 0; let ms = 0; let first = null; let last = null;
  for (const p of plays) {
    if (!byArtist(artist, p)) continue;
    if (nameKey(p.album) !== title && !(own.size && own.has(trackKey(p.track)))) continue;
    total++; ms += p.ms;
    if (first === null) first = p.t;
    last = p.t;
    const k = trackKey(p.track);
    const e = counts.get(k) || { title: p.track, plays: 0 };
    e.plays++;
    counts.set(k, e);
  }
  const tracks = (album.tracks || []).map((t) => {
    const e = counts.get(trackKey(t.title));
    if (e) e.listed = true;
    return e ? e.plays : 0;
  });
  const rated = album.trackRatings || {};
  const other = [...counts.entries()].filter(([, e]) => !e.listed).map(([k, e]) => ({ title: e.title, plays: e.plays, r: rated[k] ? rated[k].r : 0 }))
    .sort((a, b) => b.plays - a.plays);
  return { plays: total, minutes: Math.round(ms / 60000), first, last, tracks, heard: tracks.filter(Boolean).length, other };
}

// A single is a library entry MusicBrainz calls one or, when its type isn't
// known, one of at most this many tracks (a song, maybe an instrumental or B-side).
const SINGLE_MAX_TRACKS = 3;
const isSingle = (b) => (b.type ? /^single/i.test(b.type) : (b.tracks || []).length <= SINGLE_MAX_TRACKS);

/**
 * Each library album's track ratings, aligned with its tracks: null, or
 * { r, single } where `single` ({ id, title }) is set when the rating is a
 * rated single's of the same song, shown until you rate the track yourself.
 */
function trackScores(albums) {
  const singles = new Map(); // trackKey of the single's title -> [{ album, artist }]
  for (const b of albums) {
    if (!b.rating || !isSingle(b)) continue;
    const k = trackKey(b.title);
    if (!singles.has(k)) singles.set(k, []);
    singles.get(k).push({ album: b, artist: nameKey(b.artist) });
  }
  const out = new Map();
  for (const a of albums) {
    const artist = nameKey(a.artist);
    const rated = a.trackRatings || {};
    out.set(a.id, (a.tracks || []).map((t) => {
      const k = trackKey(t.title);
      if (rated[k]) return { r: rated[k].r, single: null };
      // The newest-rated single, when the same song came out more than once.
      const s = (singles.get(k) || []).filter((x) => x.album.id !== a.id && compatible(artist, x.artist))
        .sort((x, y) => (y.album.ratedAt || 0) - (x.album.ratedAt || 0))[0];
      return s ? { r: s.album.rating, single: { id: s.album.id, title: s.album.title } } : null;
    }));
  }
  return out;
}

module.exports = { nameKey, trackKey, compatible, Artists, Resolver, albumPlays, trackScores };
