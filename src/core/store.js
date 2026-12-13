'use strict';

// The library: your albums, ratings and reviews, plus imported taste profiles
// kept for comparison. Stored as one JSON file in Electron's userData folder
// (%APPDATA%\eclipse\library.json), written atomically and debounced.

const host = require('./host');
const { EventEmitter } = require('./emitter');
const { normalize } = require('./musicbrainz');
const covers = require('./covers');
const { nameKey, trackKey, compatible, trackScores, isSingle } = require('./listening');

const MAX_REVIEW = 5000;
const MAX_GENRES = 10;

const albumKey = (artist, title) => `${normalize(artist)}|${normalize(title)}`;
const newId = () => host.random(6).toString('hex');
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
  if (!a.files || typeof a.files !== 'object' || Array.isArray(a.files)) a.files = {};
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
const isUnreleased = (a) => Boolean(a) && !a.custom && /^single\b.*\bunreleased\b/i.test(a.type || '');

// An album you created yourself (`custom`): an unreleased album, a deluxe
// edition, a compilation, anything MusicBrainz doesn't list the way you have
// it. Its title, artist, year, kind, cover and track list are yours, and
// nothing is looked up for it but its artist's genres. Its key is its own, so
// it sits beside the release it's an edition of instead of being taken for
// it. A track can name its own artist (a compilation), and every track counts
// its plays from any album the song is on. One marked Unreleased can later
// become the official release, like an unreleased single.
const isCustom = (a) => Boolean(a && a.custom);
const isUnreleasedAlbum = (a) => isCustom(a) && /\bunreleased\b/i.test(a.type || '');
const plain = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '')
  || `~${String(s || '').toLowerCase().trim()}`;
const customKey = (artist, title) => `custom:${plain(artist)}|${plain(title)}`;
const cleanYear = (y) => { const n = parseInt(y, 10); return n > 1000 && n < 3000 ? n : null; };
const oneSong = (title) => ({ tracks: [{ n: 1, title, ms: 0, own: true }], trackState: 'done', tracksEdited: true });
const MAX_HEARD = 12;
const low = (s) => String(s || '').trim().toLowerCase();

function cleanHeard(h) {
  const track = cleanText(h && h.track);
  return track ? { track, artist: cleanText(h.artist), album: cleanText(h.album) } : null;
}
const MAX_TRACKS = 400;

// Where an album's songs play from. `files` is { [trackKey]: path }: the music
// files on this computer that are its songs, remembered when you add files or
// attach them. An unreleased single also keeps `link`, the SoundCloud or
// YouTube page it came from, which Eclipse can play in its embedded player.
// Neither leaves this computer: the window gets only what kind of source each
// track has, and profile files carry none of it.
const cleanPath = (p) => host.files.clean(p);
const linkService = (url) => {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase().replace(/^(www|m|music)./, '');
    return host === 'youtube.com' || host === 'youtu.be' ? 'youtube' : host === 'soundcloud.com' ? 'soundcloud' : '';
  } catch { return ''; }
};
// Your ratings of an album's songs, 1–10, by trackKey (so they outlive a new
// track list): `trackRatings` is { [key]: { r, title, at } }.
// A track that names its own artist keeps it (`artist`).
function cleanTrack(t) {
  const out = { title: cleanText(t && t.title), ms: Math.min(6 * 3600_000, Math.max(0, Math.round(Number(t && t.ms) || 0))) };
  const artist = cleanText(t && t.artist);
  if (artist) out.artist = artist;
  return out;
}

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
  constructor() {
    super();
    this.name = 'library.json';
    this.data = { version: 1, albums: {}, profiles: {} };
    this.saveTimer = null;
    this.changeTimer = null;
  }

  load() {
    try {
      const text = host.data.read(this.name);
      if (text == null) return; // a new library
      const raw = JSON.parse(text);
      if (raw && typeof raw === 'object') {
        this.data.albums = raw.albums && typeof raw.albums === 'object' ? raw.albums : {};
        this.data.profiles = raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {};
        for (const a of Object.values(this.data.albums)) upgrade(a);
      }
    } catch (err) {
      // Keep the unreadable file instead of overwriting it.
      const aside = host.data.keepAside(this.name);
      console.error(`[eclipse] library.json could not be read (${err.message}); moved it to ${aside}`);
    }
  }

  /** The library for the window. Each album also carries `trackScores`: its tracks' ratings, yours or a single's. */
  snapshot() {
    const albums = Object.values(this.data.albums);
    const scores = trackScores(albums);
    const index = this.sourceIndex();
    return {
      albums: albums.map((a) => ({ ...a, files: undefined, trackScores: scores.get(a.id) || [], sources: a.tracks.map((t) => { const src = this.sourceOf(a, t, index); return src ? src.kind : ''; }) })),
      profiles: Object.values(this.data.profiles),
    };
  }

  /**
   * Every song in the library that has something to play from, by artist and
   * song: { files, links }. A song on one album plays from the file or link
   * another entry has for it (an unreleased single on an album you created).
   */
  sourceIndex() {
    const files = new Map();
    const links = new Map();
    for (const a of Object.values(this.data.albums)) {
      for (const [k, file] of Object.entries(a.files || {})) {
        const t = a.tracks.find((x) => trackKey(x.title) === k);
        const who = nameKey((t && t.artist) || a.artist);
        if (!files.has(`${who}|${k}`)) files.set(`${who}|${k}`, file);
      }
      if (isUnreleased(a) && a.link && linkService(a.link)) links.set(`${nameKey(a.artist)}|${trackKey(a.title)}`, a.link);
    }
    return { files, links };
  }

  /** What one of an album's tracks plays from: { kind: 'file', file } or { kind: 'youtube' | 'soundcloud', link }, or null. */
  sourceOf(a, t, index = this.sourceIndex()) {
    if (!a || !t) return null;
    const k = trackKey(t.title);
    const who = `${nameKey(t.artist || a.artist)}|${k}`;
    const file = (a.files && a.files[k]) || index.files.get(who);
    if (file) return { kind: 'file', file };
    // An unreleased single is its one song, whatever its track is called.
    const link = (isUnreleased(a) && a.link) || index.links.get(who);
    const service = link ? linkService(link) : '';
    return service ? { kind: service, link } : null;
  }

  /** Remember where songs' files are: [{ title, file }]. Returns how many were kept. */
  setFiles(id, pairs) {
    const a = this.data.albums[id];
    if (!a || !Array.isArray(pairs)) return 0;
    if (!a.files) a.files = {};
    let n = 0;
    for (const p of pairs) {
      const k = trackKey(cleanText(p && p.title));
      const file = cleanPath(p && p.file);
      if (!k || !file) continue;
      a.files[k] = file;
      n++;
    }
    if (n) this.changed();
    return n;
  }

  /** Forget an album's files (all of them, or one song's). The files themselves are left alone. */
  clearFiles(id, title = '') {
    const a = this.data.albums[id];
    if (!a || !a.files) return false;
    if (title) delete a.files[trackKey(cleanText(title))]; else a.files = {};
    this.changed();
    return true;
  }

  /** The SoundCloud or YouTube page an unreleased single plays from ('' for none). */
  setLink(id, url) {
    const a = this.data.albums[id];
    if (!a || !isUnreleased(a)) return false;
    let link = '';
    try { const u = new URL(String(url || '')); if (u.protocol === 'https:' && linkService(u.toString())) link = u.toString().slice(0, 500); } catch { /* no link */ }
    if (url && !link) return false;
    a.link = link;
    this.changed();
    return true;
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
      host.data.write(this.name, JSON.stringify(this.data));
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
      enrich: 'pending', heardAs: heard ? [heard] : [], link, files: {},
    };
    this.changed();
    return { id, existing: false };
  }

  /**
   * Create an album of your own: { title, artist, year, type, tracks: [{ title,
   * ms, artist }], genres }. Returns { id, existing } (the album you already
   * created under that name, when there is one) or { error }.
   */
  createAlbum(raw, source = 'created') {
    const r = raw && typeof raw === 'object' ? raw : {};
    const title = cleanText(r.title);
    const artist = cleanText(r.artist);
    if (!title || !artist) return { error: 'An album needs a title and an artist.' };
    const key = customKey(artist, title);
    const existing = Object.values(this.data.albums).find((a) => a.key === key);
    if (existing) return { id: existing.id, existing: true };
    const id = newId();
    const genres = cleanGenres(r.genres);
    const a = {
      id, key, mbid: '', title, artist, year: cleanYear(r.year), type: cleanText(r.type, 60) || 'Album',
      image: '', genres, rating: null, review: '', ratedAt: null, plays: 0,
      ...coverFields(''), tracks: [], trackState: 'none', tracksEdited: true, trackRatings: {},
      custom: true, source, addedAt: Date.now(), enrich: genres.length ? 'done' : 'pending',
    };
    this.data.albums[id] = a;
    this.putTracks(a, Array.isArray(r.tracks) ? r.tracks : []);
    this.changed();
    return { id, existing: false };
  }

  /** Change an album you created: its title, artist, year and kind, and its track list when `tracks` is given. */
  updateAlbum(id, raw) {
    const a = this.data.albums[id];
    const r = raw && typeof raw === 'object' ? raw : {};
    if (!isCustom(a)) return { error: 'That isn’t an album you created.' };
    const title = cleanText(r.title);
    const artist = cleanText(r.artist);
    if (!title || !artist) return { error: 'An album needs a title and an artist.' };
    const key = customKey(artist, title);
    if (Object.values(this.data.albums).some((x) => x.id !== id && x.key === key)) return { error: `You’ve already created an album called ${title} by ${artist}.` };
    const newArtist = low(a.artist) !== low(artist);
    Object.assign(a, { title, artist, key, year: cleanYear(r.year), type: cleanText(r.type, 60) || 'Album' });
    if (Array.isArray(r.tracks)) this.putTracks(a, r.tracks);
    // Its genres are its artist's, unless they came from somewhere better or you set them.
    if (newArtist && !a.genres.length) a.enrich = 'pending';
    this.changed();
    return { id };
  }

  /** The genres several library albums share, strongest first: what an album made of their songs starts with. */
  blendGenres(ids) {
    const sum = new Map();
    for (const id of new Set(Array.isArray(ids) ? ids.map(String) : [])) {
      const a = this.data.albums[id];
      for (const g of (a && a.genres) || []) sum.set(g.name, (sum.get(g.name) || 0) + g.w);
    }
    const top = [...sum].sort((x, y) => y[1] - x[1]).slice(0, 8);
    return top.map(([name, w]) => ({ name, w: Math.round((w / top[0][1]) * 100) / 100 }));
  }

  /**
   * The album you created that a playing track is on, or null: { album, track }
   * (`track` null when the album is named but doesn't list the song). A track
   * that names the album is on it; one that names no album (a video, a file
   * without tags) is matched by song and artist. A track that names another
   * album is left to the usual matching.
   */
  claimCreated(p) {
    if (!p || !p.track) return null;
    const list = Object.values(this.data.albums).filter(isCustom);
    if (!list.length) return null;
    const k = trackKey(p.track);
    const who = nameKey(p.artist);
    const said = low(p.album);
    const by = (a, t) => nameKey((t && t.artist) || a.artist);
    for (const a of list) {
      if (said && low(a.title) !== said) continue;
      const t = a.tracks.find((x) => trackKey(x.title) === k && Boolean(p.artist) && compatible(by(a, x), who)) || null;
      if (t) return { album: a, track: t };
      if (said && (compatible(by(a), who) || a.tracks.some((x) => compatible(by(a, x), who)))) return { album: a, track: null };
    }
    return null;
  }

  /**
   * The library album a single's song is on, or null: what a playing single
   * shows as. `songs` are the names to look for (the player's, the single's).
   * A released album comes before one you created.
   */
  albumOfSingle(single, songs) {
    const keys = new Set(songs.filter(Boolean).map(trackKey));
    const who = nameKey(single.artist);
    const on = Object.values(this.data.albums).filter((a) => a.id !== single.id && !isSingle(a) && !isUnreleased(a)
      && (a.tracks || []).some((t) => keys.has(trackKey(t.title)) && compatible(nameKey(t.artist || a.artist), who)));
    return on.find((a) => !isCustom(a)) || on[0] || null;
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
    if (isUnreleasedAlbum(a)) return this.releaseAlbum(a, found);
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

  /**
   * An unreleased album you created came out. With `found`, its release on
   * MusicBrainz, it stops being yours to define and becomes that release: its
   * name, year, genres and track list are looked up like any album's, and it
   * merges into the release if that is already in the library. Scores are
   * kept by song, so the songs that made the release keep theirs. A cover you
   * chose stays until you go back to the original. Without `found`, it just
   * stops being marked unreleased and stays an album you created.
   */
  releaseAlbum(a, found = null) {
    const f = found && cleanAlbum({ ...found, rating: null, review: '', plays: 0 });
    if (!f || !f.mbid) {
      a.type = String(a.type || '').split(/\s*·\s*/).filter((x) => x && !/^unreleased$/i.test(x)).join(' · ') || 'Album';
      this.changed();
      return a.id;
    }
    delete a.custom;
    Object.assign(a, { mbid: f.mbid, title: f.title, artist: f.artist, key: f.key, type: f.type || 'Album', enrich: 'pending', autoFor: '', ...noTracks() });
    if (f.year) a.year = f.year;
    if (f.image) Object.assign(a, { autoImage: f.image, autoBy: covers.providerOf(f.image) });
    syncImage(a);
    const dup = Object.values(this.data.albums).find((x) => x.id !== a.id && x.mbid === a.mbid);
    if (dup) { this.mergeInto(dup, a); this.changed(); return dup.id; }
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
    dup.files = { ...(a.files || {}), ...(dup.files || {}) }; // its songs still play from the files you had for them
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
    this.putTracks(a, tracks);
    this.changed();
    return true;
  }

  /** Give an album your track list. On an album you created every track is yours; a track's artist is kept only when it isn't the album's. */
  putTracks(a, tracks) {
    for (const t of tracks) {
      const from = t && t.from ? trackKey(cleanText(t.from)) : '';
      const to = trackKey(cleanText(t && t.title));
      if (from && from !== to && a.trackRatings[from] && !a.trackRatings[to]) {
        a.trackRatings[to] = { ...a.trackRatings[from], title: cleanText(t.title) };
        delete a.trackRatings[from];
      }
    }
    a.tracks = tracks.slice(0, MAX_TRACKS).map((t) => {
      const c = cleanTrack(t);
      if (c.artist && low(c.artist) === low(a.artist)) delete c.artist;
      return { ...c, own: isCustom(a) || Boolean(t && t.own) };
    }).filter((t) => t.title).map((t, i) => ({ n: i + 1, ...t }));
    a.tracksEdited = true;
    a.trackState = a.tracks.length ? 'done' : 'none';
  }

  /** Drop your track list and fetch MusicBrainz's again. */
  resetTracks(id) {
    const a = this.data.albums[id];
    if (!a) return false;
    // An album you created has no list but yours: clearing it leaves it empty.
    Object.assign(a, isCustom(a) ? { tracks: [], trackState: 'none', tracksEdited: true } : isUnreleased(a) ? oneSong(a.title) : noTracks());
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

  /** Next album whose automatic cover hasn't been looked up for this provider. Waits for genre tagging, which finds the MusicBrainz match. An unreleased single keeps the cover it came with, and an album you created the one you gave it. */
  nextCoverPending(provider) {
    return Object.values(this.data.albums).find((a) => !a.customImage && a.autoFor !== provider && a.enrich !== 'pending' && !isUnreleased(a) && !isCustom(a)) || null;
  }

  coverPendingCount(provider) {
    return Object.values(this.data.albums).filter((a) => !a.customImage && a.autoFor !== provider && a.enrich !== 'pending' && !isUnreleased(a) && !isCustom(a)).length;
  }

  /** The cover an album you created starts with: another album's (a link), when you didn't choose one. */
  setStartCover(id, url) {
    const a = this.data.albums[id];
    const image = cleanImage(url);
    if (!a || !image) return false;
    Object.assign(a, { autoImage: image, autoBy: covers.providerOf(image) });
    syncImage(a);
    this.changed();
    return true;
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

  // -------------------------------------------------------------------------
  // From your account (sync.js)
  // -------------------------------------------------------------------------
  /**
   * An album as another device has it: `fields` replace what this one has
   * (of `drop`, the fields that are gone there are removed). Makes the album
   * when it isn't here yet. Where its music files are stays this device's own.
   */
  putSynced(id, fields, drop = []) {
    let a = this.data.albums[id];
    if (!a) {
      a = this.data.albums[id] = {
        id, key: '', mbid: '', title: '', artist: '', year: null, type: '', genres: [], rating: null, review: '', ratedAt: null, plays: 0,
        ...coverFields(''), ...noTracks(), trackRatings: {}, source: 'sync', addedAt: Date.now(), enrich: 'pending', files: {},
      };
    }
    for (const k of drop) if (!(k in fields)) delete a[k];
    Object.assign(a, fields);
    a.id = id;
    a.title = cleanText(a.title);
    a.artist = cleanText(a.artist);
    a.rating = clampRating(a.rating);
    a.review = String(a.review || '').slice(0, MAX_REVIEW);
    a.genres = cleanGenres(a.genres);
    for (const k of ['autoImage', 'customImage']) a[k] = covers.isLocal(a[k]) ? a[k] : cleanImage(a[k]);
    if (!a.files || typeof a.files !== 'object') a.files = {};
    upgrade(a);
    this.changed();
    return a;
  }

  removeSynced(id) {
    if (!this.data.albums[id]) return;
    delete this.data.albums[id];
    this.changed();
  }

  /** A profile you imported, as another device has it (null: removed there). */
  putProfileSynced(id, profile) {
    if (profile && typeof profile === 'object' && Array.isArray(profile.albums)) {
      this.data.profiles[id] = { ...profile, id, name: cleanText(profile.name, 80) || 'Imported profile', albums: profile.albums.map((x) => ({ ...cleanAlbum(x), enrich: ['pending', 'none'].includes(x.enrich) ? x.enrich : 'done' })).filter((x) => x.key) };
    } else delete this.data.profiles[id];
    this.changed();
  }

  /** Empty the library on this device (signing out without keeping it). */
  forget() {
    this.data.albums = {};
    this.data.profiles = {};
    this.changed();
    this.flush();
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
      // An album its owner created comes in as one: with its own track list, and never matched to a release.
      if (raw && raw.custom) {
        const res = this.createAlbum({ ...raw, genres: a.genres }, source);
        if (res.error) continue;
        const mine = this.data.albums[res.id];
        if (!res.existing) {
          added++;
          if (a.image) Object.assign(mine, { autoImage: a.image, autoBy: covers.providerOf(a.image) });
          syncImage(mine);
        }
        if (a.rating && !mine.rating) { mine.rating = a.rating; mine.ratedAt = a.ratedAt || Date.now(); rated++; } else if (a.rating) kept++;
        if (a.review && !mine.review) mine.review = a.review;
        continue;
      }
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
        // An album you created isn't on MusicBrainz as you have it, so its track list goes along.
        ...(isCustom(a) ? { custom: true, tracks: a.tracks.map((t) => ({ title: t.title, ms: t.ms, ...(t.artist ? { artist: t.artist } : {}) })) } : {}),
      })),
    };
  }
}

module.exports = { Store, albumKey, cleanAlbum, isUnreleased, isCustom, isUnreleasedAlbum, UNRELEASED_TYPE };
