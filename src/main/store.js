'use strict';

// The library: your albums, ratings and reviews, plus imported taste profiles
// kept for comparison. Stored as one JSON file in Electron's userData folder
// (%APPDATA%\eclipse\library.json), written atomically and debounced.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { normalize } = require('./musicbrainz');
const covers = require('./covers');
const { nameKey, trackKey, compatible, trackScores } = require('./listening');

const MAX_REVIEW = 5000;
const MAX_GENRES = 10;

const albumKey = (artist, title) => `${normalize(artist)}|${normalize(title)}`;
const newId = () => crypto.randomBytes(6).toString('hex');
const clampRating = (r) => (r == null || r === '' ? null : Math.min(10, Math.max(1, Math.round(Number(r)))) || null);
const cleanText = (s, max = 300) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

function cleanGenres(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const g of list) {
    const name = cleanText(g && (g.name || g), 60).toLowerCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const w = Number(g && g.w);
    out.push({ name, w: Number.isFinite(w) && w > 0 ? Math.min(1, w) : 1 });
    if (out.length >= MAX_GENRES) break;
  }
  return out;
}

function cleanImage(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' ? u.toString() : '';
  } catch { return ''; }
}

// Library albums keep two covers: `autoImage`, found by the cover providers,
// and `customImage`, one you picked (a link, or an eclipse-cover: file).
// `image` is the one shown: yours when you've picked one. `autoFor` is the
// default provider the automatic cover was last looked up for.
function syncImage(a) {
  a.image = a.customImage || a.autoImage || '';
}

function coverFields(image) {
  return { customImage: '', autoImage: image || '', autoBy: covers.providerOf(image), autoFor: '' };
}

/** Bring an album saved by an older version up to date. */
function upgrade(a) {
  if (typeof a.autoImage !== 'string') Object.assign(a, coverFields(a.image));
  if (typeof a.customImage !== 'string') a.customImage = '';
  if (!Array.isArray(a.tracks)) a.tracks = [];
  if (typeof a.trackState !== 'string') a.trackState = 'pending';
  if (typeof a.tracksEdited !== 'boolean') a.tracksEdited = false;
  if (!a.trackRatings || typeof a.trackRatings !== 'object') a.trackRatings = {};
  syncImage(a);
}

// The track list of the album's original edition, from MusicBrainz, or your
// own when `tracksEdited` (MusicBrainz then never replaces it): `tracks` is
// [{ n, title, ms, own }], `trackState` is 'pending', 'done' or 'none'. `own`
// marks a track you added or renamed: its plays count from any album by the
// artist (a single, a deluxe edition), not only from this one.
const noTracks = () => ({ tracks: [], trackState: 'pending', tracksEdited: false });

// An unreleased single: a song that never came out officially (a leak, a
// loosie, a demo), added from what's playing or from a SoundCloud or YouTube
// link. MusicBrainz doesn't list it, so nothing is looked up for it but its
// artist's genres, and it keeps the cover it came with. Its track list is the
// song itself, marked as your own so its plays count whatever album a player
// names. `heardAs` is how players have named it ([{ track, artist, album }]):
// a video's title is rarely the song's.
const UNRELEASED_TYPE = 'Single · Unreleased';
const isUnreleased = (a) => /\bunreleased\b/i.test((a && a.type) || '');
const oneSong = (title) => ({ tracks: [{ n: 1, title, ms: 0, own: true }], trackState: 'done', tracksEdited: true });
const MAX_HEARD = 12;
const low = (s) => String(s || '').trim().toLowerCase();

function cleanHeard(h) {
  const track = cleanText(h && h.track);
  return track ? { track, artist: cleanText(h.artist), album: cleanText(h.album) } : null;
}
const MAX_TRACKS = 400;
// Your ratings of an album's songs, 1–10, by trackKey (so they outlive a new
// track list): `trackRatings` is { [key]: { r, title, at } }.
const cleanTrack = (t) => ({ title: cleanText(t && t.title), ms: Math.min(6 * 3600_000, Math.max(0, Math.round(Number(t && t.ms) || 0))) });

const MAX_RATING_LOG = 40;
const SETTLE_MS = 10 * 60 * 1000;

/** A sanitized album entry from any source (search result, importer, profile file). */
function cleanAlbum(a) {
  const title = cleanText(a.title);
  const artist = cleanText(a.artist);
  if (!title || !artist) return null;
  const year = parseInt(a.year, 10);
  const plays = parseInt(a.plays, 10);
  return {
    key: albumKey(artist, title),
    mbid: /^[0-9a-f-]{36}$/i.test(a.mbid || '') ? a.mbid.toLowerCase() : '',
    title,
    artist,
    year: year > 1000 && year < 3000 ? year : null,
    type: cleanText(a.type, 60), // MusicBrainz's release type: "Album", "Single", "EP", "Album · Live"…
    image: cleanImage(a.image),
    genres: cleanGenres(a.genres),
    rating: clampRating(a.rating),
    review: String(a.review || '').slice(0, MAX_REVIEW),
    ratedAt: Number(a.ratedAt) || null,
    plays: plays > 0 ? plays : 0,
  };
}

/** Fill in details a library album is missing from another copy of it. */
function fillIn(existing, a) {
  for (const field of ['mbid', 'year', 'type']) if (!existing[field] && a[field]) existing[field] = a[field];
  if (!existing.autoImage && a.image) {
    Object.assign(existing, { autoImage: a.image, autoBy: covers.providerOf(a.image) });
    syncImage(existing);
  }
}

class Store extends EventEmitter {
  constructor(dir) {
    super();
    this.file = path.join(dir, 'library.json');
    this.data = { version: 1, albums: {}, profiles: {} };
    this.saveTimer = null;
    this.changeTimer = null;
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data.albums = raw.albums && typeof raw.albums === 'object' ? raw.albums : {};
        this.data.profiles = raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {};
        for (const a of Object.values(this.data.albums)) upgrade(a);
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // Keep the unreadable file instead of overwriting it.
        const aside = `${this.file}.broken-${Date.now()}`;
        try { fs.renameSync(this.file, aside); } catch { /* ignore */ }
        console.error(`[eclipse] library.json could not be read (${err.message}); moved it to ${aside}`);
      }
    }
  }

  /** The library for the window. Each album also carries `trackScores`: its tracks' ratings, yours or a single's. */
  snapshot() {
    const albums = Object.values(this.data.albums);
    const scores = trackScores(albums);
    return { albums: albums.map((a) => ({ ...a, trackScores: scores.get(a.id) || [] })), profiles: Object.values(this.data.profiles) };
  }

  changed() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 400);
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => this.emit('change'), 60);
  }

  flush() {
    clearTimeout(this.saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error('[eclipse] could not save library:', err.message);
    }
  }

  find(info) {
    const albums = Object.values(this.data.albums);
    if (info.mbid) {
      const byMbid = albums.find((a) => a.mbid === info.mbid);
      if (byMbid) return byMbid;
    }
    const key = info.key || albumKey(info.artist, info.title);
    return albums.find((a) => a.key === key) || null;
  }

  /** Add an album or fill in missing details on the existing entry. Returns its id. */
  add(raw, source = 'search') {
    const a = cleanAlbum(raw);
    if (!a) return null;
    const existing = this.find(a);
    if (existing) {
      // The official release of a song you had as unreleased: it's out now.
      if (isUnreleased(existing) && a.mbid && !isUnreleased(a)) return this.release(existing.id, a);
      fillIn(existing, a);
      if (!existing.genres.length && a.genres.length) existing.genres = a.genres;
      if (a.plays > existing.plays) existing.plays = a.plays;
      this.changed();
      return existing.id;
    }
    const id = newId();
    this.data.albums[id] = {
      id, ...a, ...coverFields(a.image), ...(isUnreleased(a) ? oneSong(a.title) : noTracks()), trackRatings: {}, source, addedAt: Date.now(),
      enrich: a.mbid && a.genres.length && raw.enriched ? 'done' : 'pending',
    };
    this.changed();
    return id;
  }

  /**
   * Add an unreleased single ({ title, artist, year, image, link, heard }).
   * `heard` is how the player named it. Returns { id, existing }: when the
   * song is already in the library, that entry, which also learns the name.
   */
  addUnreleased(raw, source = 'link') {
    const a = cleanAlbum({ ...raw, type: UNRELEASED_TYPE, mbid: '', genres: [], rating: null, review: '', plays: 0 });
    if (!a) return null;
    const heard = cleanHeard(raw.heard);
    const existing = this.find(a);
    if (existing) {
      if (isUnreleased(existing) && heard) this.rememberHeard(existing, heard);
      return { id: existing.id, existing: true };
    }
    const id = newId();
    let link = '';
    try { const u = new URL(String(raw.link || '')); if (u.protocol === 'https:') link = u.toString().slice(0, 500); } catch { /* no link */ }
    this.data.albums[id] = {
      id, ...a, ...coverFields(a.image), ...oneSong(a.title), trackRatings: {}, source, addedAt: Date.now(),
      enrich: 'pending', heardAs: heard ? [heard] : [], link,
    };
    this.changed();
    return { id, existing: false };
  }

  rememberHeard(a, heard) {
    if (!Array.isArray(a.heardAs)) a.heardAs = [];
    const same = (h) => low(h.track) === low(heard.track) && low(h.artist) === low(heard.artist) && low(h.album) === low(heard.album);
    if (a.heardAs.some(same)) return;
    a.heardAs.push(heard);
    if (a.heardAs.length > MAX_HEARD) a.heardAs.shift();
    this.changed();
  }

  /**
   * The unreleased single a playing track is, or null. A name a player used
   * for it before matches exactly. Otherwise a track that names no album
   * matches by song title and artist; one that names its album is left to the
   * usual matching, so a released song of the same name isn't taken for it.
   */
  claimUnreleased(p) {
    const track = low(p && p.track);
    if (!track) return null;
    const list = Object.values(this.data.albums).filter(isUnreleased);
    if (!list.length) return null;
    const artist = low(p.artist);
    const album = low(p.album);
    const known = list.find((a) => (a.heardAs || []).some((h) => low(h.track) === track && low(h.artist) === artist && low(h.album) === album));
    if (known || album) return known || null;
    const k = trackKey(p.track);
    const who = nameKey(p.artist);
    return list.find((a) => trackKey(a.title) === k && compatible(nameKey(a.artist), who)) || null;
  }

  /**
   * An unreleased single came out. With `found`, its release on MusicBrainz,
   * it becomes that release: its year, track list, genres and cover are looked
   * up like any album's, and it merges into the release if that is already in
   * the library. Without, it just stops being marked unreleased. Your rating,
   * review and scores stay. Returns the id it has now.
   */
  release(id, found = null) {
    const a = this.data.albums[id];
    if (!a || !isUnreleased(a)) return null;
    const f = found && cleanAlbum({ ...found, rating: null, review: '', plays: 0 });
    a.type = f && f.type && !isUnreleased(f) ? f.type : 'Single';
    if (f && f.mbid) {
      const untouched = a.tracks.length === 1 && a.tracks[0].own && trackKey(a.tracks[0].title) === trackKey(a.title);
      Object.assign(a, { mbid: f.mbid, title: f.title, artist: f.artist, key: f.key, enrich: 'pending', autoFor: '' });
      if (f.year) a.year = f.year;
      if (f.image && !a.autoImage) Object.assign(a, { autoImage: f.image, autoBy: covers.providerOf(f.image) });
      // The player's picture stood in for a cover; the release has a real one.
      if (a.playerCover && a.customImage === a.playerCover) a.customImage = '';
      if (untouched) Object.assign(a, noTracks());
      syncImage(a);
      const dup = Object.values(this.data.albums).find((x) => x.id !== a.id && x.mbid === a.mbid);
      if (dup) { this.mergeInto(dup, a); this.changed(); return dup.id; }
    }
    delete a.playerCover;
    this.changed();
    return a.id;
  }

  /** Fold a duplicate entry into the one that stays: what you gave the duplicate fills what the other lacks. */
  mergeInto(dup, a) {
    if (!dup.rating && a.rating) { dup.rating = a.rating; dup.ratedAt = a.ratedAt; if (a.ratingLog) dup.ratingLog = a.ratingLog; }
    if (!dup.review && a.review) { dup.review = a.review; dup.reviewedAt = a.reviewedAt || null; }
    dup.plays = Math.max(dup.plays || 0, a.plays || 0);
    if (!dup.customImage && a.customImage) { dup.customImage = a.customImage; syncImage(dup); }
    dup.trackRatings = { ...(a.trackRatings || {}), ...(dup.trackRatings || {}) };
    if (!dup.tracksEdited && a.tracksEdited) Object.assign(dup, { tracks: a.tracks, trackState: a.trackState, tracksEdited: true });
    delete this.data.albums[a.id];
  }

  /** Record an unreleased single's genres, its artist's on MusicBrainz ([] when the artist isn't there). */
  applyArtistGenres(id, genres) {
    const a = this.data.albums[id];
    if (!a) return false;
    const list = cleanGenres(genres);
    if (!a.genresEdited && list.length) a.genres = list;
    a.enrich = list.length ? 'done' : 'none';
    this.changed();
    return true;
  }

  /**
   * Rate an album. `ratingLog` keeps each rating with its time ([time, rating],
   * 0 for cleared), so Wrapped can tell what you thought during a given year
   * even after you change your mind. Changes within ten minutes count as one.
   */
  rate(id, rating) {
    const a = this.data.albums[id];
    if (!a) return false;
    const next = clampRating(rating);
    const now = Date.now();
    if (!Array.isArray(a.ratingLog)) a.ratingLog = a.rating && a.ratedAt ? [[a.ratedAt, a.rating]] : [];
    const last = a.ratingLog[a.ratingLog.length - 1];
    if (last && now - last[0] < SETTLE_MS) last[1] = next || 0;
    else a.ratingLog.push([now, next || 0]);
    if (a.ratingLog.length > MAX_RATING_LOG) a.ratingLog.splice(1, a.ratingLog.length - MAX_RATING_LOG);
    a.rating = next;
    a.ratedAt = next ? now : null;
    this.changed();
    return true;
  }

  review(id, text) {
    const a = this.data.albums[id];
    if (!a) return false;
    const next = String(text || '').slice(0, MAX_REVIEW);
    // When the review was first written. Later edits keep the date; reviews
    // from before this was recorded have none.
    if (!String(a.review || '').trim() && next.trim()) a.reviewedAt = Date.now();
    else if (!next.trim()) a.reviewedAt = null;
    a.review = next;
    this.changed();
    return true;
  }

  /** Next album with a MusicBrainz match whose track list hasn't been looked up. */
  nextTracksPending() {
    return Object.values(this.data.albums).find((a) => a.mbid && a.trackState === 'pending' && a.enrich !== 'pending') || null;
  }

  tracksPendingCount() {
    return Object.values(this.data.albums).filter((a) => a.mbid && a.trackState === 'pending' && a.enrich !== 'pending').length;
  }

  /** Record MusicBrainz's track list ([{ n, title, ms }]), or that it has none (null). Your own list is kept. */
  setTracks(id, tracks) {
    const a = this.data.albums[id];
    if (!a || a.tracksEdited) return false;
    a.tracks = Array.isArray(tracks) ? tracks.slice(0, MAX_TRACKS).map(cleanTrack).filter((t) => t.title).map((t, i) => ({ n: i + 1, ...t })) : [];
    a.trackState = a.tracks.length ? 'done' : 'none';
    this.changed();
    return true;
  }

  /** Rate one of an album's songs 1–10, or clear its rating (null). */
  rateTrack(id, title, rating) {
    const a = this.data.albums[id];
    const name = cleanText(title);
    if (!a || !name) return false;
    const k = trackKey(name);
    const r = clampRating(rating);
    if (r) a.trackRatings[k] = { r, title: name, at: Date.now() };
    else delete a.trackRatings[k];
    this.changed();
    return true;
  }

  /** Use your own track list ([{ title, ms, own, from }]), in order. `from` is a renamed track's old title: its rating moves with it. */
  editTracks(id, tracks) {
    const a = this.data.albums[id];
    if (!a || !Array.isArray(tracks)) return false;
    for (const t of tracks) {
      const from = t && t.from ? trackKey(cleanText(t.from)) : '';
      const to = trackKey(cleanText(t && t.title));
      if (from && from !== to && a.trackRatings[from] && !a.trackRatings[to]) {
        a.trackRatings[to] = { ...a.trackRatings[from], title: cleanText(t.title) };
        delete a.trackRatings[from];
      }
    }
    a.tracks = tracks.slice(0, MAX_TRACKS).map((t) => ({ ...cleanTrack(t), own: Boolean(t && t.own) }))
      .filter((t) => t.title).map((t, i) => ({ n: i + 1, ...t }));
    a.tracksEdited = true;
    a.trackState = a.tracks.length ? 'done' : 'none';
    this.changed();
    return true;
  }

  /** Drop your track list and fetch MusicBrainz's again. */
  resetTracks(id) {
    const a = this.data.albums[id];
    if (!a) return false;
    Object.assign(a, isUnreleased(a) ? oneSong(a.title) : noTracks());
    this.changed();
    return true;
  }

  setGenres(id, names) {
    const a = this.data.albums[id];
    if (!a) return false;
    const old = new Map(a.genres.map((g) => [g.name, g.w]));
    a.genres = cleanGenres((names || []).map((n) => ({ name: n, w: old.get(String(n).toLowerCase()) || 1 })));
    a.genresEdited = true;
    this.changed();
    return true;
  }

  /** Use your own cover: an https link or an eclipse-cover: file. `fromPlayer` marks the picture a player showed for an unreleased single. */
  setCustomCover(id, url, fromPlayer = false) {
    const a = this.data.albums[id];
    if (!a) return false;
    a.customImage = String(url || '');
    if (fromPlayer) a.playerCover = a.customImage; else delete a.playerCover;
    syncImage(a);
    this.changed();
    return true;
  }

  /** Go back to the automatic cover. */
  resetCover(id) {
    const a = this.data.albums[id];
    if (!a) return false;
    a.customImage = '';
    syncImage(a);
    this.changed();
    return true;
  }

  /** Next album whose automatic cover hasn't been looked up for this provider. Waits for genre tagging, which finds the MusicBrainz match. An unreleased single keeps the cover it came with. */
  nextCoverPending(provider) {
    return Object.values(this.data.albums).find((a) => !a.customImage && a.autoFor !== provider && a.enrich !== 'pending' && !isUnreleased(a)) || null;
  }

  coverPendingCount(provider) {
    return Object.values(this.data.albums).filter((a) => !a.customImage && a.autoFor !== provider && a.enrich !== 'pending' && !isUnreleased(a)).length;
  }

  /** Record what the cover finder found ({ image, by }; image '' when nothing). */
  setAutoCover(id, found, provider) {
    const a = this.data.albums[id];
    if (!a) return false;
    if (found.image) {
      a.autoImage = found.image;
      a.autoBy = found.by;
    } else if (covers.providerOf(a.autoImage) === 'caa') {
      // The Cover Art Archive link was a guess, and the archive has nothing.
      a.autoImage = '';
      a.autoBy = '';
    }
    // Any other link (from an import, say) is kept when nobody has better.
    a.autoFor = provider;
    syncImage(a);
    this.changed();
    return true;
  }

  /** eclipse-cover: files some album still uses. */
  localCoversInUse() {
    return new Set(Object.values(this.data.albums).map((a) => a.customImage).filter(covers.isLocal));
  }

  remove(id) {
    if (!this.data.albums[id]) return false;
    delete this.data.albums[id];
    this.changed();
    return true;
  }

  /**
   * Merge imported albums into the library. Ratings you already gave are never overwritten.
   * @returns {{ added: number, rated: number, kept: number }}
   */
  merge(albums, source) {
    let added = 0; let rated = 0; let kept = 0;
    for (const raw of albums) {
      const a = cleanAlbum(raw);
      if (!a) continue;
      const existing = this.find(a);
      if (!existing) {
        const id = newId();
        this.data.albums[id] = {
          id, ...a, ...coverFields(a.image), ...(isUnreleased(a) ? oneSong(a.title) : noTracks()), trackRatings: {}, ratedAt: a.rating ? a.ratedAt || Date.now() : null,
          source, addedAt: Date.now(), enrich: a.genres.length && a.mbid ? 'done' : 'pending',
        };
        added++;
        if (a.rating) rated++;
        continue;
      }
      if (a.rating && !existing.rating) { existing.rating = a.rating; existing.ratedAt = a.ratedAt || Date.now(); rated++; } else if (a.rating) kept++;
      if (a.review && !existing.review) existing.review = a.review;
      fillIn(existing, a);
      if (!existing.genres.length && a.genres.length) existing.genres = a.genres;
      if (a.plays > existing.plays) existing.plays = a.plays;
    }
    this.changed();
    return { added, rated, kept };
  }

  addProfile(name, source, albums) {
    const seen = new Set();
    const list = [];
    for (const raw of albums) {
      const a = cleanAlbum(raw);
      if (!a || seen.has(a.key)) continue;
      seen.add(a.key);
      list.push({ ...a, enrich: a.genres.length ? 'done' : 'pending' });
    }
    const id = newId();
    this.data.profiles[id] = { id, name: cleanText(name, 80) || 'Imported profile', source, importedAt: Date.now(), albums: list };
    this.changed();
    return { id, count: list.length };
  }

  removeProfile(id) {
    if (!this.data.profiles[id]) return false;
    delete this.data.profiles[id];
    this.changed();
    return true;
  }

  /** Next album (library first, then profiles) still waiting for genre tagging. */
  nextPending() {
    const own = Object.values(this.data.albums).find((a) => a.enrich === 'pending');
    if (own) return { kind: 'album', id: own.id, album: own };
    for (const p of Object.values(this.data.profiles)) {
      const a = p.albums.find((x) => x.enrich === 'pending');
      if (a) return { kind: 'profile', id: p.id, album: a };
    }
    return null;
  }

  /** An already-tagged copy of the same album (in the library or any profile), to skip a lookup. */
  known(key) {
    const done = (a) => a.key === key && a.enrich === 'done' && a.genres.length;
    const own = Object.values(this.data.albums).find(done);
    if (own) return own;
    for (const p of Object.values(this.data.profiles)) {
      const hit = p.albums.find(done);
      if (hit) return hit;
    }
    return null;
  }

  pendingCount() {
    let n = Object.values(this.data.albums).filter((a) => a.enrich === 'pending').length;
    for (const p of Object.values(this.data.profiles)) n += p.albums.filter((a) => a.enrich === 'pending').length;
    return n;
  }

  /** Apply what MusicBrainz found (or `null` when nothing matched) without touching your edits. */
  applyEnrichment(target, found) {
    const a = target.album;
    if (found) {
      if (!a.mbid) {
        a.mbid = found.mbid;
        if (target.kind === 'album' && !a.tracksEdited) a.trackState = 'pending'; // a match means its track list can be looked up
      }
      if (!a.year && found.year) a.year = found.year;
      if (!a.type && found.type) a.type = cleanText(found.type, 60);
      const image = /^https:/.test(found.image || '') ? found.image : '';
      if (target.kind === 'album') {
        if (!a.autoImage && image) { a.autoImage = image; a.autoBy = covers.providerOf(image); syncImage(a); }
      } else if (!a.image && image) a.image = image;
      if (!a.genresEdited && found.genres.length) a.genres = cleanGenres(found.genres);
    }
    a.enrich = found ? 'done' : 'none';
    // A found mbid may reveal a duplicate of an album already in the library.
    if (target.kind === 'album' && a.mbid) {
      const dup = Object.values(this.data.albums).find((x) => x.id !== a.id && x.mbid === a.mbid);
      if (dup) this.mergeInto(dup, a);
    }
    this.changed();
  }

  exportProfile(name) {
    return {
      format: 'eclipse-profile',
      version: 1,
      name: cleanText(name, 80) || 'My taste',
      exportedAt: new Date().toISOString(),
      albums: Object.values(this.data.albums).map((a) => ({
        // Covers saved on this computer can't travel with the file.
        title: a.title, artist: a.artist, year: a.year, type: a.type || '', mbid: a.mbid, image: covers.isLocal(a.image) ? '' : a.image,
        genres: a.genres, rating: a.rating, plays: a.plays || 0,
      })),
    };
  }
}

module.exports = { Store, albumKey, cleanAlbum, isUnreleased, UNRELEASED_TYPE };
