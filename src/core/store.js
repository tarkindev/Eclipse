'use strict';

// The library: your albums, ratings and reviews, plus imported taste profiles
// kept for comparison. Stored as one JSON file in Electron's userData folder
// (%APPDATA%\eclipse\library.json), written atomically and debounced.
//
// What an entry holds and how each change alters it are rules (blood/library.blood).
// This file keeps the entries, their ids and the file they're saved in.

const host = require('./host');
const blood = require('./blood');
const { EventEmitter } = require('./emitter');
const covers = require('./covers');
const { trackKey } = require('./listening');

/** What a rating is made of: the score, when you gave it, and every score before it. */
const RATED = ['rating', 'ratedAt', 'ratingLog'];

const newId = () => host.random(6).toString('hex');
const line = (s, max) => blood.call('lib.line', String(s || ''), max);

/** What a rule says about a text, remembered: the same few kinds come up for every album. */
const kept = (rule) => { const known = new Map(); return (t) => { if (!known.has(t)) known.set(t, blood.call(rule, t)); return known.get(t); }; };
const singleOut = kept('lib.isUnreleased');
const albumOut = kept('lib.saysUnreleased');

function httpsLink(url, max = Infinity) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'https:' ? u.toString().slice(0, max) : '';
  } catch { return ''; }
}

/** An album from outside, with only a cover link that is one. */
const safe = (a) => ({ ...a, image: httpsLink(a.image) });
const cleanAlbum = (a) => blood.call('lib.clean', safe(a));
const albumKey = (artist, title) => blood.call('lib.key', String(artist || ''), String(title || ''));

const UNRELEASED_TYPE = 'Single · Unreleased';
const isCustom = (a) => Boolean(a && a.custom);
const isUnreleased = (a) => Boolean(a) && !a.custom && singleOut(String(a.type || ''));
const isUnreleasedAlbum = (a) => isCustom(a) && albumOut(String(a.type || ''));

/** An entry's own cover links, each only if it is one (or a picture kept with Eclipse). */
function linksChecked(a) {
  const out = { ...a };
  for (const k of ['autoImage', 'customImage']) if (k in out && !covers.isLocal(out[k])) out[k] = httpsLink(out[k]);
  return out;
}

/** Change an entry in place to what a rule made of it: others hold on to the entry itself. */
function become(a, next) {
  for (const k of Object.keys(a)) if (!(k in next)) delete a[k];
  return Object.assign(a, next);
}
const change = (rule, a, ...more) => become(a, blood.call(rule, a, ...more));

/** An entry without what the rules about songs don't read: a large library goes over quicker. */
const brief = ({ id, title, artist, type, custom, tracks, tracksEdited, trackRatings, rating, ratedAt, files, link }) => ({ id, title, artist, type, custom, tracks, tracksEdited, trackRatings, rating, ratedAt, files, link });

class Store extends EventEmitter {
  constructor() {
    super();
    this.name = 'library.json';
    this.data = { version: 1, albums: {}, profiles: {}, lists: {} };
    this.saveTimer = null;
    this.changeTimer = null;
    this.unrated = null; // the last rating given, for undoRating: { id, was, now }
  }

  load() {
    try {
      const text = host.data.read(this.name);
      if (text == null) return; // a new library
      const raw = JSON.parse(text);
      if (raw && typeof raw === 'object') {
        this.data.albums = raw.albums && typeof raw.albums === 'object' ? raw.albums : {};
        this.data.profiles = raw.profiles && typeof raw.profiles === 'object' ? raw.profiles : {};
        this.data.lists = raw.lists && typeof raw.lists === 'object' ? raw.lists : {};
        const albums = this.albums();
        blood.call('lib.upgradeAll', albums).forEach((next, i) => become(albums[i], next));
      }
    } catch (err) {
      // Keep the unreadable file instead of overwriting it.
      const aside = host.data.keepAside(this.name);
      console.error(`[eclipse] library.json could not be read (${err.message}); moved it to ${aside}`);
    }
  }

  /** The library for the window. Each album also carries `trackScores`: its tracks' ratings, yours or a single's. */
  snapshot() {
    const albums = this.albums();
    const more = blood.call('lib.shown', albums.map(brief));
    return {
      albums: albums.map((a) => ({ ...a, files: undefined, trackScores: more[a.id].scores || [], sources: more[a.id].sources })),
      profiles: Object.values(this.data.profiles),
      lists: Object.values(this.data.lists),
    };
  }

  albums() { return Object.values(this.data.albums); }

  /**
   * What each track of each album plays from, by album id: { kind: 'file', file }
   * or { kind: 'youtube' | 'soundcloud', link }, or null. A song on one album
   * plays from the file or link another entry has for it.
   */
  sources() { return blood.call('lib.sources', this.albums().map(brief)); }

  /** What one of an album's tracks plays from. */
  sourceOf(a, t) {
    if (!a || !t) return null;
    // Asked for every piece of a song that plays: only entries with something to play are looked through.
    const list = this.albums().filter((x) => x.link || (x.files && Object.keys(x.files).length));
    if (!list.includes(a)) list.push(a);
    return blood.call('lib.source', list.map(brief), a.id, t);
  }

  /** Remember where songs' files are: [{ title, file }]. Returns how many were kept. */
  setFiles(id, pairs) {
    const a = this.data.albums[id];
    if (!a || !Array.isArray(pairs)) return 0;
    if (!a.files) a.files = {};
    let n = 0;
    for (const p of pairs) {
      const k = trackKey(line(p && p.title));
      const file = host.files.clean(p && p.file);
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
    if (title) delete a.files[trackKey(line(title))]; else a.files = {};
    this.changed();
    return true;
  }

  /** The SoundCloud or YouTube page an unreleased single plays from ('' for none). */
  setLink(id, url) {
    const a = this.data.albums[id];
    if (!a || !isUnreleased(a)) return false;
    const link = httpsLink(url, 500);
    if (url && !(link && blood.call('lib.service', link))) return false;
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
      change('lib.better', existing, a);
      this.changed();
      return existing.id;
    }
    const id = newId();
    this.data.albums[id] = blood.call('lib.new', a, id, source, Date.now(), Boolean(raw.enriched), false);
    this.changed();
    return id;
  }

  /**
   * Add an unreleased single ({ title, artist, year, image, link, heard }).
   * `heard` is how the player named it. Returns { id, existing }: when the
   * song is already in the library, that entry, which also learns the name.
   */
  addUnreleased(raw, source = 'link') {
    const id = newId();
    const a = blood.call('lib.unreleased', { ...safe(raw), link: httpsLink(raw.link, 500) }, id, source, Date.now());
    if (!a) return null;
    const existing = this.find(a);
    if (existing) {
      if (isUnreleased(existing) && raw.heard) this.rememberHeard(existing, raw.heard);
      return { id: existing.id, existing: true };
    }
    this.data.albums[id] = a;
    this.changed();
    return { id, existing: false };
  }

  /**
   * Create an album of your own: { title, artist, year, type, tracks: [{ title,
   * ms, artist }], genres }. Returns { id, existing } (the album you already
   * created under that name, when there is one) or { error }.
   */
  createAlbum(raw, source = 'created') {
    const id = newId();
    const a = blood.call('lib.created', raw && typeof raw === 'object' ? raw : {}, id, source, Date.now());
    if (a.error) return a;
    const existing = this.albums().find((x) => x.key === a.key);
    if (existing) return { id: existing.id, existing: true };
    this.data.albums[id] = a;
    this.changed();
    return { id, existing: false };
  }

  /** Change an album you created: its title, artist, year and kind, and its track list when `tracks` is given. */
  updateAlbum(id, raw) {
    const a = this.data.albums[id];
    if (!isCustom(a)) return { error: 'That isn’t an album you created.' };
    const next = blood.call('lib.updated', a, raw && typeof raw === 'object' ? raw : {});
    if (next.error) return next;
    if (this.albums().some((x) => x.id !== id && x.key === next.key)) return { error: `You’ve already created an album called ${next.title} by ${next.artist}.` };
    become(a, next);
    this.changed();
    return { id };
  }

  /** The genres several library albums share, strongest first: what an album made of their songs starts with. */
  blendGenres(ids) {
    return blood.call('lib.blend', [...new Set(Array.isArray(ids) ? ids.map(String) : [])].map((id) => this.data.albums[id]).filter(Boolean));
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
    const list = this.albums().filter(isCustom);
    const hit = list.length ? blood.call('lib.claimCreated', list, p) : null;
    if (!hit) return null;
    const album = this.data.albums[hit.id];
    return { album, track: hit.track == null ? null : album.tracks[hit.track] };
  }

  /**
   * The library album a single's song is on, or null: what a playing single
   * shows as. `songs` are the names to look for (the player's, the single's).
   * A released album comes before one you created.
   */
  albumOfSingle(single, songs) {
    return this.data.albums[blood.call('lib.albumOfSingle', this.albums(), single, songs)] || null;
  }

  /** The library album a playing track names ({ artist, albumArtist, album }), or null, however the player credits its artists. */
  albumPlaying(p) {
    if (!p || !p.album) return null;
    const list = this.albums().map(({ id, title, artist, custom }) => ({ id, title, artist, custom }));
    return this.data.albums[blood.call('lib.albumPlaying', list, { artist: p.artist, albumArtist: p.albumArtist, album: p.album })] || null;
  }

  rememberHeard(a, heard) {
    const next = blood.call('lib.heard', a, heard);
    if (!next) return;
    become(a, next);
    this.changed();
  }

  /**
   * The unreleased single a playing track is, or null. A name a player used
   * for it before matches exactly. Otherwise a track that names no album
   * matches by song title and artist; one that names its album is left to the
   * usual matching, so a released song of the same name isn't taken for it.
   */
  claimUnreleased(p) {
    if (!p || !p.track) return null;
    const list = this.albums().filter(isUnreleased);
    return (list.length && this.data.albums[blood.call('lib.claimUnreleased', list, p)]) || null;
  }

  /**
   * An unreleased single, or an unreleased album you created, came out. With
   * `found`, its release on MusicBrainz, it becomes that release, and merges
   * into it if that is already in the library. Without, it just stops being
   * marked unreleased. Your rating, review and scores stay. Returns the id it
   * has now.
   */
  release(id, found = null) {
    const a = this.data.albums[id];
    const next = a && blood.call('lib.released', a, found && safe(found));
    if (!next) return null;
    const matched = found && next.mbid && String(found.mbid || '').toLowerCase() === next.mbid;
    become(a, next);
    const now = matched ? this.meet(a) : a.id;
    this.changed();
    return now;
  }

  /** An entry that has just been matched may be a duplicate of one already here: they become one. Returns the id that stays. */
  meet(a) {
    const dup = this.albums().find((x) => x.id !== a.id && x.mbid === a.mbid);
    if (!dup) return a.id;
    change('lib.fold', dup, a);
    delete this.data.albums[a.id];
    for (const l of Object.values(this.data.lists)) for (const it of l.items) if (it.a && it.a.id === a.id) it.a.id = dup.id;
    return dup.id;
  }

  /** Record an unreleased single's genres, its artist's on MusicBrainz ([] when the artist isn't there). */
  applyArtistGenres(id, genres) {
    const a = this.data.albums[id];
    if (!a) return false;
    change('lib.artistGenres', a, genres);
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
    this.unrated = { id, was: Object.fromEntries(RATED.filter((k) => k in a).map((k) => [k, a[k]])), now: '' };
    change('lib.rate', a, rating, Date.now());
    this.unrated.now = JSON.stringify(RATED.map((k) => a[k]));
    this.changed();
    return true;
  }

  /** Take back the last rating, as if it had never been given: its time and its place in the log too. Only while nothing has changed it since. */
  undoRating(id) {
    const last = this.unrated;
    const a = this.data.albums[id];
    if (!a || !last || last.id !== id || JSON.stringify(RATED.map((k) => a[k])) !== last.now) return false;
    this.unrated = null;
    for (const k of RATED) if (k in last.was) a[k] = last.was[k]; else delete a[k];
    this.changed();
    return true;
  }

  review(id, text) {
    const a = this.data.albums[id];
    if (!a) return false;
    change('lib.review', a, String(text || ''), Date.now());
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
    change('lib.tracks', a, tracks);
    this.changed();
    return true;
  }

  /** Rate one of an album's songs 1–10, or clear its rating (null). */
  rateTrack(id, title, rating) {
    const a = this.data.albums[id];
    const name = line(title);
    if (!a || !name) return false;
    change('lib.rateTrack', a, name, rating, Date.now());
    this.changed();
    return true;
  }

  /** Use your own track list ([{ title, ms, own, from }]), in order. `from` is a renamed track's old title: its rating moves with it. */
  editTracks(id, tracks) {
    const a = this.data.albums[id];
    if (!a || !Array.isArray(tracks)) return false;
    change('lib.editTracks', a, tracks);
    this.changed();
    return true;
  }

  /** Drop your track list and fetch MusicBrainz's again. */
  resetTracks(id) {
    const a = this.data.albums[id];
    if (!a) return false;
    change('lib.resetTracks', a);
    this.changed();
    return true;
  }

  setGenres(id, names) {
    const a = this.data.albums[id];
    if (!a) return false;
    change('lib.genres', a, (names || []).map(String));
    this.changed();
    return true;
  }

  /** Use your own cover: an https link or an eclipse-cover: file. `fromPlayer` marks the picture a player showed for an unreleased single. */
  setCustomCover(id, url, fromPlayer = false) {
    const a = this.data.albums[id];
    if (!a) return false;
    change('lib.cover', a, String(url || ''), Boolean(fromPlayer));
    this.changed();
    return true;
  }

  /** Go back to the automatic cover. */
  resetCover(id) {
    const a = this.data.albums[id];
    if (!a) return false;
    const picture = a.playerCover;
    change('lib.cover', a, '', false);
    if (picture !== undefined) a.playerCover = picture;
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
    const image = httpsLink(url);
    if (!a || !image) return false;
    change('lib.startCover', a, image);
    this.changed();
    return true;
  }

  /** Record what the cover finder found ({ image, by }; image '' when nothing). */
  setAutoCover(id, found, provider) {
    const a = this.data.albums[id];
    if (!a) return false;
    change('lib.foundCover', a, found, provider);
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
    const was = this.data.albums[id];
    const next = blood.call('lib.synced', was ? linksChecked(was) : null, id, linksChecked(fields), drop, Date.now());
    const a = was ? become(was, next) : (this.data.albums[id] = next);
    this.changed();
    return a;
  }

  removeSynced(id) {
    if (!this.data.albums[id]) return;
    delete this.data.albums[id];
    this.changed();
  }

  /** An album as a round of sync left it (null: gone). */
  takeSynced(id, next) {
    if (!next) { this.removeSynced(id); return; }
    const a = this.data.albums[id] ? become(this.data.albums[id], next) : (this.data.albums[id] = next);
    const checked = linksChecked(a);
    if (checked.autoImage !== a.autoImage || checked.customImage !== a.customImage) this.putSynced(id, {});
    this.changed();
  }

  /** A profile you imported, as another device has it (null: removed there). */
  putProfileSynced(id, profile) {
    if (profile && typeof profile === 'object' && Array.isArray(profile.albums)) {
      this.data.profiles[id] = blood.call('lib.profileSynced', id, { ...profile, albums: profile.albums.map(safe) });
    } else delete this.data.profiles[id];
    this.changed();
  }

  // -------------------------------------------------------------------------
  // Lists: canvases of albums and songs (blood/lists.blood says what one holds)
  // -------------------------------------------------------------------------
  /** The library's entry for an album a list remembers, or null. */
  entryOf(a) { return this.data.albums[a.id] || this.find(a); }

  /**
   * Keep a list, whole: a new one (no id), a changed one, or one brought back
   * after it was deleted. An album in the library is remembered as it is now,
   * so the list can still show it if it leaves, and to friends. Returns the
   * list as it is kept.
   */
  putList(raw) {
    const now = Date.now();
    const id = /^[a-z0-9]{1,24}$/.test((raw && raw.id) || '') ? raw.id : newId();
    const items = (Array.isArray(raw && raw.items) ? raw.items : []).map((it) => {
      const a = it && it.a && typeof it.a === 'object' ? this.entryOf(it.a) : null;
      if (!a) return it;
      // A picture kept on this device can't be shown anywhere else; the one found for the album can.
      return { ...it, a: { id: a.id, key: a.key, mbid: a.mbid, title: a.title, artist: a.artist, year: a.year, image: httpsLink(a.image) || httpsLink(a.autoImage), genres: a.genres } };
    });
    const list = blood.call('lists.clean', { ...raw, items, createdAt: (raw && raw.createdAt) || now, updatedAt: now }, id);
    this.data.lists[id] = list;
    this.changed();
    return list;
  }

  /** Delete a list. Returns it, to be brought back with `putList`. */
  removeList(id) {
    const list = this.data.lists[id];
    if (!list) return null;
    delete this.data.lists[id];
    this.changed();
    return list;
  }

  /** A list as another device has it (null: deleted there). */
  putListSynced(id, list) {
    if (list && typeof list === 'object' && Array.isArray(list.items)) this.data.lists[id] = blood.call('lists.clean', list, id);
    else delete this.data.lists[id];
    this.changed();
  }

  /** Empty the library on this device (signing out without keeping it). */
  forget() {
    this.data.albums = {};
    this.data.profiles = {};
    this.data.lists = {};
    this.changed();
    this.flush();
  }

  /**
   * Merge imported albums into the library. Ratings you already gave are never overwritten.
   * @returns {{ added: number, rated: number, kept: number }}
   */
  merge(albums, source) {
    const count = { added: 0, rated: 0, kept: 0 };
    const now = Date.now();
    for (const raw of albums) {
      const a = cleanAlbum(raw);
      if (!a) continue;
      // An album its owner created comes in as one: with its own track list, and never matched to a release.
      const made = raw.custom ? this.createAlbum({ ...raw, genres: a.genres }, source) : null;
      if (made && made.error) continue;
      const mine = made ? this.data.albums[made.id] : this.find(a);
      if (!mine) {
        const id = newId();
        this.data.albums[id] = blood.call('lib.new', a, id, source, now, false, true);
        count.added++;
        if (a.rating) count.rated++;
        continue;
      }
      const met = blood.call('lib.join', mine, a, now, Boolean(made), Boolean(made && !made.existing));
      become(mine, met.album);
      if (made && !made.existing) count.added++;
      if (met.rated) count.rated++;
      if (met.kept) count.kept++;
    }
    this.changed();
    return count;
  }

  addProfile(name, source, albums) {
    const id = newId();
    const profile = blood.call('lib.profile', id, String(name || ''), source, Date.now(), albums.map(safe));
    this.data.profiles[id] = profile;
    this.changed();
    return { id, count: profile.albums.length };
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
    const own = target.kind === 'album';
    change('lib.lookedUp', a, own, found);
    if (own && a.mbid) this.meet(a);
    this.changed();
  }

  exportProfile(name) { return blood.call('lib.file', String(name || ''), this.albums(), new Date().toISOString()); }
}

module.exports = { Store, albumKey, cleanAlbum, isUnreleased, isCustom, isUnreleasedAlbum, UNRELEASED_TYPE };
