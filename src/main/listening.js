'use strict';

// Matching plays to albums, tracks and artists. Players and Spotify's history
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

/**
 * Sorts plays into albums. An album in the library is matched by title and a
 * compatible artist; anything else becomes an album of its own, keyed by
 * artist and title.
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
      if (p.imported) this.artists.know(p.artist, true);
      else { this.artists.know(p.artist); if (p.aa) this.artists.know(p.aa); }
    }
    this.cache = new Map();
  }

  /** { key, lib (library album or null), title, artist } for a play. */
  resolve(p) {
    const ck = `${p.album}\u0001${p.aa || ''}\u0001${p.artist}\u0001${p.imported ? 1 : 0}`;
    let hit = this.cache.get(ck);
    if (hit) return hit;
    const title = nameKey(p.album);
    const credits = [p.aa, p.artist].filter(Boolean).map(nameKey);
    const match = (this.byTitle.get(title) || []).find((c) => credits.some((x) => compatible(c.artist, x)));
    if (match) {
      const a = match.album;
      // Spotify's history names the album's artist exactly; a player names the track's.
      hit = { key: `lib:${a.id}`, lib: a, title: a.title, artist: this.artists.main(p.imported ? p.artist : a.artist) };
    } else {
      const artist = this.artists.main(p.aa || p.artist);
      hit = { key: `x:${nameKey(artist)}|${title}`, lib: null, title: p.album, artist };
    }
    this.cache.set(ck, hit);
    return hit;
  }
}

/** One library album's plays per track, for the album panel. */
function albumPlays(album, plays) {
  const title = nameKey(album.title);
  const artist = nameKey(album.artist);
  const counts = new Map(); // track key -> { title, plays }
  let total = 0; let ms = 0; let first = null; let last = null;
  for (const p of plays) {
    if (nameKey(p.album) !== title) continue;
    if (!compatible(artist, nameKey(p.artist)) && !(p.aa && compatible(artist, nameKey(p.aa)))) continue;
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
  const other = [...counts.values()].filter((e) => !e.listed).sort((a, b) => b.plays - a.plays);
  return { plays: total, minutes: Math.round(ms / 60000), first, last, tracks, heard: tracks.filter(Boolean).length, other };
}

module.exports = { nameKey, trackKey, compatible, Artists, Resolver, albumPlays };
