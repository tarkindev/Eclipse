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

/** Who a track of a library album is by: the track's own artist when it names one (a compilation you made), else the album's. */
const trackArtist = (a, t) => nameKey((t && t.artist) || a.artist);
const NONE = [];

/** trackKey -> [{ album, artist }] for the tracks you added to library albums, whose plays count from any album. */
function ownTracks(albums) {
  const out = new Map();
  for (const a of albums) {
    if (!a.tracksEdited) continue;
    for (const t of a.tracks || []) {
      if (!t.own) continue;
      const k = trackKey(t.title);
      if (!out.has(k)) out.set(k, []);
      if (!out.get(k).some((x) => x.album === a)) out.get(k).push({ album: a, artist: trackArtist(a, t) });
    }
  }
  return out;
}

/** trackKey -> [{ album, artist }] for every track of the albums that pass `want`. */
function tracksBy(albums, want) {
  const out = new Map();
  for (const a of albums) {
    if (!want(a)) continue;
    for (const t of a.tracks || []) {
      const k = trackKey(t.title);
      if (!out.has(k)) out.set(k, []);
      if (!out.get(k).some((x) => x.album === a)) out.get(k).push({ album: a, artist: trackArtist(a, t) });
    }
  }
  return out;
}

/**
 * Sorts plays into albums. An album in the library is matched by title and a
 * compatible artist; then a track you added to a library album claims its
 * plays from albums outside the library (a single, a deluxe edition);
 * anything else becomes an album of its own, keyed by artist and title.
 *
 * An album you created shares its songs with the albums they came from, so
 * a play can count for more than one album: resolve() says which album the
 * play is filed under, also() which others get credit for it too.
 */
class Resolver {
  constructor(albums, plays) {
    this.artists = new Artists();
    this.byTitle = new Map();
    for (const a of albums) {
      const k = nameKey(a.title);
      if (!this.byTitle.has(k)) this.byTitle.set(k, []);
      // A compilation you made is by its songs' artists as much as by the name on its cover.
      const credits = [nameKey(a.artist)];
      if (a.custom) for (const t of a.tracks || []) { const c = trackArtist(a, t); if (!credits.includes(c)) credits.push(c); }
      this.byTitle.get(k).push({ album: a, artist: credits[0], credits });
      if (!a.custom || credits.length === 1) this.artists.know(a.artist);
    }
    for (const p of plays) {
      if (p.exact) this.artists.know(p.artist, true);
      else { this.artists.know(p.artist); if (p.aa) this.artists.know(p.aa); }
    }
    this.cache = new Map();
    this.own = ownTracks(albums);
    this.libHits = new Map(); // album id -> its resolve() result, for plays claimed by a track you added
    // Albums you created, by song, and (only needed when there are any) every other album's songs.
    this.created = tracksBy(albums, (a) => a.custom);
    this.listed = this.created.size ? tracksBy(albums, (a) => !a.custom) : new Map();
  }

  /** A library album as a play's album. `p` is the play, for a compilation whose songs are by different artists. */
  libHit(a, p = null) {
    if (p && !byArtist(nameKey(a.artist), p)) return { key: `lib:${a.id}`, lib: a, title: a.title, artist: this.artists.main(p.aa || p.artist) };
    let hit = this.libHits.get(a.id);
    if (!hit) { hit = { key: `lib:${a.id}`, lib: a, title: a.title, artist: this.artists.main(a.artist) }; this.libHits.set(a.id, hit); }
    return hit;
  }

  /**
   * The other library albums a play also counts for, besides the one
   * resolve() gave: albums you created that have the song, and, when the play
   * was of an album you created, the albums in your library the song is on.
   */
  also(p, hit) {
    const mine = hit.lib && hit.lib.custom;
    if (!this.created.size) return NONE;
    const k = trackKey(p.track);
    const made = this.created.get(k);
    const from = mine ? this.listed.get(k) : null;
    if (!made && !from) return NONE;
    const out = [];
    for (const c of made || NONE) if (c.album !== hit.lib && byArtist(c.artist, p)) out.push(c.album);
    for (const c of from || NONE) if (c.album !== hit.lib && byArtist(c.artist, p)) out.push(c.album);
    return out;
  }

  /** { key, lib (library album or null), title, artist } for a play. */
  resolve(p) {
    const ck = `${p.album}\u0001${p.aa || ''}\u0001${p.artist}\u0001${p.exact ? 1 : 0}`;
    let hit = this.cache.get(ck);
    if (hit && hit.lib) return hit;
    if (!hit) hit = this.byAlbum(p, ck);
    if (hit.lib || !this.own.size) return hit;
    const claim = (this.own.get(trackKey(p.track)) || []).find((c) => byArtist(c.artist, p));
    return claim ? this.libHit(claim.album, p) : hit;
  }

  byAlbum(p, ck) {
    let hit;
    const title = nameKey(p.album);
    const credits = [p.aa, p.artist].filter(Boolean).map(nameKey);
    const fits = (this.byTitle.get(title) || []).filter((c) => c.credits.some((ca) => credits.some((x) => compatible(ca, x))));
    // An edition you created shares its album's name ("Deluxe" and the like aside): the one
    // the play names exactly gets it, and failing that the release rather than your edition.
    const said = String(p.album || '').trim().toLowerCase();
    const match = fits.length > 1
      ? fits.find((c) => String(c.album.title).trim().toLowerCase() === said) || fits.find((c) => !c.album.custom) || fits[0]
      : fits[0];
    if (match) {
      const a = match.album;
      const whole = credits.some((x) => compatible(match.artist, x)); // by the album's own artist, not just one of its songs'
      // Spotify's history names the album's artist exactly; a player or Apple's history names the track's.
      hit = { key: `lib:${a.id}`, lib: a, title: a.title, artist: this.artists.main(p.exact ? p.artist : whole ? a.artist : p.aa || p.artist) };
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
function albumPlays(album, plays, albums = []) {
  const title = nameKey(album.title);
  const artist = nameKey(album.artist);
  const own = new Map(); // track key -> who it's by, for the tracks whose plays count from any album
  for (const t of album.tracksEdited ? album.tracks || [] : []) if (t.own) own.set(trackKey(t.title), trackArtist(album, t));
  // The songs this album shares with albums you created: a play of one there counts here too.
  const shared = new Map(); // a created album's title -> the track keys it shares with this album
  if (!album.custom) {
    const listed = new Set((album.tracks || []).map((t) => trackKey(t.title)));
    for (const c of albums) {
      if (!c.custom || c.id === album.id) continue;
      const keys = (c.tracks || []).map((t) => trackKey(t.title)).filter((k) => listed.has(k));
      if (keys.length) shared.set(nameKey(c.title), new Set([...(shared.get(nameKey(c.title)) || []), ...keys]));
    }
  }
  // An album and the edition of it you created share a name ("Graduation", "Graduation (Deluxe)"):
  // a play under that name of a song only the other one lists is the other one's.
  const mine = new Set((album.tracks || []).map((t) => trackKey(t.title)));
  const theirs = new Set();
  for (const c of albums) {
    if (c.id === album.id || (!c.custom && !album.custom) || nameKey(c.title) !== title) continue;
    for (const t of c.tracks || []) if (!mine.has(trackKey(t.title))) theirs.add(trackKey(t.title));
  }
  const counts = new Map(); // track key -> { title, plays }
  let total = 0; let ms = 0; let first = null; let last = null;
  for (const p of plays) {
    const k = trackKey(p.track);
    const by = own.get(k);
    if (!(by && byArtist(by, p))) {
      if (!byArtist(artist, p)) continue;
      const on = nameKey(p.album);
      if (on !== title && !(shared.size && shared.has(on) && shared.get(on).has(k))) continue;
      if (theirs.has(k)) continue;
    }
    total++; ms += p.ms;
    if (first === null) first = p.t;
    last = p.t;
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
 * An album you created shares scores the same way with the albums its songs
 * are on, in both directions: `single.album` is set when the score comes
 * from another album's track rather than from a single.
 */
function trackScores(albums) {
  const singles = new Map(); // trackKey of the single's title -> [{ album, artist }]
  for (const b of albums) {
    if (!b.rating || !isSingle(b)) continue;
    const k = trackKey(b.title);
    if (!singles.has(k)) singles.set(k, []);
    singles.get(k).push({ album: b, artist: nameKey(b.artist) });
  }
  // Song scores by song, when there are albums you created to share them with.
  const scored = new Map(); // trackKey -> [{ album, artist, r, at }]
  if (albums.some((a) => a.custom)) {
    for (const b of albums) {
      const entries = Object.entries(b.trackRatings || {});
      if (!entries.length) continue;
      const byKey = new Map((b.tracks || []).map((t) => [trackKey(t.title), t]));
      for (const [k, v] of entries) {
        if (!v || !v.r) continue;
        if (!scored.has(k)) scored.set(k, []);
        scored.get(k).push({ album: b, artist: trackArtist(b, byKey.get(k)), r: v.r, at: v.at || 0 });
      }
    }
  }
  const out = new Map();
  for (const a of albums) {
    const rated = a.trackRatings || {};
    out.set(a.id, (a.tracks || []).map((t) => {
      const k = trackKey(t.title);
      if (rated[k]) return { r: rated[k].r, single: null };
      const artist = trackArtist(a, t);
      // The same song scored on another album, when one of the two is an album you created.
      const o = (scored.get(k) || []).filter((x) => x.album.id !== a.id && (a.custom || x.album.custom) && compatible(artist, x.artist))
        .sort((x, y) => y.at - x.at)[0];
      if (o) return { r: o.r, single: { id: o.album.id, title: o.album.title, album: true } };
      // The newest-rated single, when the same song came out more than once.
      const s = (singles.get(k) || []).filter((x) => x.album.id !== a.id && compatible(artist, x.artist))
        .sort((x, y) => (y.album.ratedAt || 0) - (x.album.ratedAt || 0))[0];
      return s ? { r: s.album.rating, single: { id: s.album.id, title: s.album.title } } : null;
    }));
  }
  return out;
}

module.exports = { nameKey, trackKey, compatible, Artists, Resolver, albumPlays, trackScores, trackArtist, isSingle };
