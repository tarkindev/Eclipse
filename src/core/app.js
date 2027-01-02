'use strict';

// Eclipse itself: the library, the play log, Wrapped, imports, covers, what's
// playing, and everything the window asks for (each a handler named by its
// channel). The same code runs in the Windows app and in the browser; what
// differs between them is asked of the host (see host.js). The Windows app
// adds what only it can do (Discord, global shortcuts, updates, the embedded
// players' frames) in src/main/main.js.

const host = require('./host');
const blood = require('./blood');
const { Store, isUnreleased, isCustom, isUnreleasedAlbum } = require('./store');
const mb = require('./musicbrainz');
const { getTopAlbums } = require('./lastfm');
const { parseFile } = require('./importers');
const { openSearch } = require('./spotify');
const share = require('./share');
const covers = require('./covers');
const { Prefs } = require('./prefs');
const { Plays } = require('./plays');
const { SpotifySync, CLIENT_ID_PATTERN: SPOTIFY_ID_PATTERN } = require('./spotifysync');
const { isSingle, nameKey, trackKey } = require('./listening');
const links = require('./links');
const musicFiles = require('./files');
const { readTags } = require('./tags');
const { Wrapped } = require('./wrapped');
const { Sync } = require('./sync');
const { Account } = require('./account');
const { Friends } = require('./friends');
const { DiscordShare } = require('./discordshare');
const { Elsewhere } = require('./elsewhere');
const { statsOf } = require('./lists');
const previews = require('./previews');
const playback = require('./playback');
const { Lyrics } = require('./lyrics');

let pausedApp = ''; // the app whose playback the Wrapped story paused, to start again afterwards

let media = null; // host.media: what other players are playing
let store = null;
let prefs = null;
let plays = null;
let spotifySync = null;
let wrapped = null;
let sync = null;
let friends = null;
let discordShare = null;
let account = null;
let lyrics = null;

const send = (channel, payload) => host.send(channel, payload);
const loadConfig = () => host.config();

// What the window asks for, by channel. The host carries each call here
// (`invoke`) and the answer back; a handler that throws answers { ok: false, error }.
const handlers = new Map();
function handle(channel, fn) {
  handlers.set(channel, fn);
}
async function invoke(channel, ...args) {
  try {
    return await handlers.get(channel)(...args);
  } catch (err) {
    console.error(`[eclipse] ${channel}: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

// What the host wants to hear about: `presence` runs whenever what a status
// elsewhere would show (what's playing, the library) may have changed.
const hooks = { presence: null, wiped: null }; // wiped: the library was removed from this device
function updatePresence() {
  if (hooks.presence) hooks.presence();
}

// ---------------------------------------------------------------------------
// Unreleased singles: a playing track that is one in the library. The window
// gets its id with the player's state (`singleId`), and the play log files the
// play under the library's names for the song.
// ---------------------------------------------------------------------------
function playingSingle(s) {
  return s && s.status === 'active' && s.title ? store.claimUnreleased({ track: s.title, artist: s.artist, album: s.album }) : null;
}

// A playing track that is on an album you created: { album, track }. A video's
// title is read the way an unreleased single's is, since it rarely is just the song's.
function playingCreated(s) {
  if (!s || s.status !== 'active' || !s.title) return null;
  const hit = store.claimCreated({ track: s.title, artist: s.artist, album: s.album });
  if (hit || s.album) return hit;
  const guess = links.guessSong(String(s.title).slice(0, 500), String(s.artist || '').slice(0, 300), false);
  return guess && guess.song ? store.claimCreated({ track: guess.song, artist: guess.artist || s.artist, album: '' }) : null;
}

// A playing single (one you added, or the release the player names) whose song
// is on an album in the library: that album, which it shows as instead.
function playingSingleOnAlbum(s, claimed) {
  if (!s || s.status !== 'active' || !s.title) return null;
  const named = (artist) => (artist && s.album ? store.find({ artist, title: s.album }) : null);
  const single = claimed || named(s.artist) || named(s.albumArtist);
  return single && isSingle(single) ? store.albumOfSingle(single, [s.title, single.title]) : null;
}

// What a playing track is in the library when only the main process can tell:
// an album its single's song is on, an unreleased single, or an album you created.
function playingClaim(s) {
  const single = playingSingle(s);
  const album = playingSingleOnAlbum(s, single);
  // An unreleased single known by a name the player gives it (a video's title) plays under the single's own names.
  const names = single ? { title: single.title, artist: single.artist } : null;
  if (album) return { key: `a:${album.id}`, albumId: album.id, entry: album, names };
  if (single) return { key: `s:${single.id}`, singleId: single.id, entry: single, names };
  const created = playingCreated(s);
  return created ? { key: `a:${created.album.id}`, albumId: created.album.id, entry: created.album } : null;
}

// ---------------------------------------------------------------------------
// What Eclipse plays itself: a music file, or an unreleased single's page in
// its embedded player. The window does the playing and reports it here
// (`playback:report`); while it has something loaded, that is what's playing,
// to the window, the play log and Discord alike, in the same shape as what
// Windows media controls report. Controls go back to the window.
// ---------------------------------------------------------------------------
const EMPTY_MEDIA = Object.freeze({ status: 'empty' });
let internal = null;
let internalAt = 0;        // when Eclipse's own playback last started something
let lastOutside = EMPTY_MEDIA;
const INTERNAL_PAUSED = 'eclipse:own'; // what the Wrapped story remembers pausing, when it was Eclipse itself

/**
 * Whether a Windows media session is Eclipse's own audio. Windows names it
 * after the app; failing that, it is the one carrying the song Eclipse has on,
 * and the name it went by is remembered from then on.
 */
let ownAppId = '';
function isOwnSession(s) {
  if (!s || !s.appId || s.remote) return false; // what another device plays is never this one's audio
  if (s.appId === ownAppId || /eclipse|electron/i.test(s.appId)) return true;
  const same = (x, y) => Boolean(x) && String(x).trim().toLowerCase() === String(y || '').trim().toLowerCase();
  if (internal && same(internal.title, s.title) && same(internal.artist, s.artist)) { ownAppId = s.appId; return true; }
  return false;
}

/** What's playing: Eclipse's own playback when it has some, otherwise what Windows media controls report from other apps. */
function nowState() {
  if (internal) return internal;
  const s = media.state;
  return s.status === 'active' && isOwnSession(s) ? EMPTY_MEDIA : s;
}

/** The window's report of its own playback, checked against the library: { id, track, turn, source, playing, positionMs, durationMs, canNext, ad }. */
function cleanInternal(raw) {
  const r = raw && typeof raw === 'object' ? raw : null;
  const a = r ? store.data.albums[String(r.id)] : null;
  const i = r ? Number(r.track) : -1;
  const t = a ? a.tracks[i] : null;
  if (!a || !t) return null;
  const single = isUnreleased(a);
  const artist = t.artist || a.artist;
  const durationMs = Math.max(0, Math.round(Number(r.durationMs) || 0));
  const positionMs = Math.max(0, Math.round(Number(r.positionMs) || 0));
  return {
    status: 'active', internal: true, source: ['file', 'youtube', 'soundcloud'].includes(r.source) ? r.source : 'file',
    trackKey: ['eclipse', a.id, i, String(r.turn || '').slice(0, 20)].join('\u0001'),
    appId: 'eclipse', appName: 'Eclipse',
    title: single ? a.title : t.title, artist, albumArtist: a.artist, album: single ? '' : a.title,
    playing: Boolean(r.playing), positionMs: durationMs ? Math.min(durationMs, positionMs) : positionMs, durationMs, receivedAt: Date.now(),
    canPlayPause: true, canNext: Boolean(r.canNext), canPrevious: true, canSeek: durationMs > 0, ad: Boolean(r.ad),
    ...(single ? { singleId: a.id } : { albumId: a.id }), trackIndex: i,
    // The play log files it under the library's own names.
    log: { track: single ? a.title : t.title, artist, album: a.title },
  };
}

/** Pause another app's music when Eclipse starts its own. */
function quietOthers() {
  const s = media.state;
  internalAt = Date.now();
  if (s.status === 'active' && s.playing && s.appId && !isOwnSession(s)) media.setPlaying(s.appId, false);
}

/** What the play log may count: not music another device is playing (that device logs it) or Spotify's word for the account (Spotify sync brings those plays). */
const heard = (s) => (s && s.remote ? EMPTY_MEDIA : s);

/** Send what's playing to the window, Discord, the play log, and (signed in) your other devices and friends. */
function pushNow() {
  const s = nowState();
  send('media:state', mediaForWindow(s));
  updatePresence();
  plays.observe(heard(s));
  sayNow();
}

/** Tell the account what this device is playing: for your other devices, and your friends while you share it. */
function sayNow() {
  if (!friends) return;
  const s = nowState();
  // What another of your devices plays is that device's to say; an advert is nobody's.
  if (s.status !== 'active' || s.remote === 'device' || s.ad) { friends.now(null); return; }
  const c = s.internal ? null : playingClaim(s);
  const entry = s.internal ? store.data.albums[s.albumId || s.singleId] : c && c.entry;
  // A cover any device can load by itself goes as its address; otherwise this device's picture is sent, small.
  const image = entry && /^https:\/\//.test(entry.image || '') ? entry.image : s.remote === 'spotify' ? s.image || '' : '';
  // Friends are shown music only: what Eclipse or Spotify plays, what names an album, what the library has. Not a video in a browser.
  const music = Boolean(s.internal || s.remote === 'spotify' || s.album || c);
  friends.now({ ...s, ...(c && c.names), image, music });
}

/** A small picture of what this device is playing, for the devices that can't see it: '' when there's none. */
async function nowArt(s) {
  let buf = null;
  if (s.internal) {
    const a = store.data.albums[s.albumId || s.singleId];
    const file = a ? covers.readLocal(a.image) : null;
    buf = file ? file.data : null;
  } else {
    const m = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/i.exec(media.artwork && media.artwork.trackKey === s.trackKey ? media.artwork.dataUrl || '' : '');
    buf = m ? Buffer.from(m[1], 'base64') : null;
  }
  const small = buf ? await host.image.jpeg(buf, 300, 72) : null;
  return small ? `data:image/jpeg;base64,${Buffer.from(small).toString('base64')}` : '';
}

/** Play/pause, next and previous go to Eclipse's own playback when that's what's on, otherwise to the app Windows names. */
async function mediaCommand(action) {
  if (internal) { send('playback:command', { action }); return { ok: true }; }
  return media.command(action);
}

const playerPrefs = () => {
  const p = prefs.get('player');
  return { provider: playback.PROVIDERS[p.provider] ? p.provider : 'spotify', volume: Math.min(1, Math.max(0, p.volume)) };
};

// The files behind the tracks last read for an album you're creating, by song,
// so the album can play them once it's made: the window only ever sees names.
const recentFileTracks = new Map();
function rememberFileTracks(tracks) {
  for (const t of tracks) if (t && t.title && t.file) recentFileTracks.set(trackKey(t.title), t.file);
  while (recentFileTracks.size > 2000) recentFileTracks.delete(recentFileTracks.keys().next().value);
}
function attachRecentFiles(id) {
  const a = store.data.albums[id];
  if (!a || !recentFileTracks.size) return;
  const from = store.sources()[id];
  store.setFiles(id, a.tracks.filter((t, i) => recentFileTracks.has(trackKey(t.title)) && !from[i]).map((t) => ({ title: t.title, file: recentFileTracks.get(trackKey(t.title)) })));
}

/**
 * Remember music files as an album's songs. A one-song entry takes the first
 * file whatever it's called; an album's files are matched to its tracks by
 * title, then by track number. An album with no track list takes the files as
 * its list. Returns { ok, matched, total, files }.
 */
async function attachFiles(a, paths) {
  const { files: found } = await musicFiles.collect((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).slice(0, 2000));
  if (!found.length) return { ok: false, error: 'There are no music files there.' };
  if (a.tracks.length === 1) {
    store.setFiles(a.id, [{ title: a.tracks[0].title, file: found[0] }]);
    return { ok: true, matched: 1, total: 1, files: found.length };
  }
  const list = found.slice(0, 400);
  const described = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < list.length) { const i = next++; described[i] = await musicFiles.describe(list[i]); }
  }));
  if (!a.tracks.length) {
    const sorted = [...described].sort((x, y) => (x.disc || 1) - (y.disc || 1) || (x.track || 1e6) - (y.track || 1e6) || x.file.localeCompare(y.file, undefined, { numeric: true }));
    store.editTracks(a.id, sorted.map((t) => ({ title: t.title, ms: t.ms || 0, own: true })));
    const n = store.setFiles(a.id, sorted.map((t) => ({ title: t.title, file: t.file })));
    return { ok: true, matched: n, total: store.data.albums[a.id].tracks.length, files: found.length };
  }
  const pairs = new Map(); // track index -> file
  const left = [];
  for (const d of described) {
    const k = trackKey(d.title);
    let i = a.tracks.findIndex((t, j) => !pairs.has(j) && trackKey(t.title) === k);
    if (i === -1) i = a.tracks.findIndex((t, j) => !pairs.has(j) && k.length > 3 && (trackKey(t.title).startsWith(k) || k.startsWith(trackKey(t.title))) && trackKey(t.title).length > 3);
    if (i === -1) left.push(d); else pairs.set(i, d.file);
  }
  // What the titles didn't place goes by track number, when the album has that many tracks.
  for (const d of left) if (d.track > 0 && a.tracks[d.track - 1] && !pairs.has(d.track - 1)) pairs.set(d.track - 1, d.file);
  if (!pairs.size) return { ok: false, error: `None of those files are songs on ${a.title}. Eclipse matches them by the titles in their tags.` };
  store.setFiles(a.id, [...pairs].map(([i, file]) => ({ title: a.tracks[i].title, file })));
  return { ok: true, matched: pairs.size, total: a.tracks.length, files: found.length };
}

// The window gets the claimed entry's id with the player's state: `singleId`, or `albumId`.
let sentClaim = '';
function mediaForWindow(s) {
  if (s && s.internal) { sentClaim = ''; return s; } // Eclipse's own playback already says what it is
  const c = playingClaim(s);
  sentClaim = c ? c.key : '';
  return c ? { ...s, ...c.names, ...(c.singleId ? { singleId: c.singleId } : { albumId: c.albumId }) } : s;
}
const claimOf = (s) => { if (s && s.internal) return ''; const c = playingClaim(s); return c ? c.key : ''; };

// ---------------------------------------------------------------------------
// Music files: the files you chose or dropped, read and grouped into albums
// and songs, wait here while the window shows what each would be added as.
// Covers show up and lookups finish one by one (`files:item`); nothing is
// added until you say so. Only the latest set is kept.
// ---------------------------------------------------------------------------
let fileBatch = null; // { id, cancelled, failures, items: Map<id, item> }
let fileBatchSeq = 0;
const FILE_COVER_SIDE = 1200;
const FILE_THUMB_SIDE = 96;
const fileText = (s) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);

/** The cover inside a music file as a JPEG data: URL at most `side` pixels wide or tall, or ''. */
async function fileArt(file, side, quality) {
  if (!file) return '';
  try {
    const { art } = await readTags(file);
    const jpeg = art ? await host.image.jpeg(art, side, quality) : null;
    return jpeg ? `data:image/jpeg;base64,${jpeg.toString('base64')}` : '';
  } catch {
    return '';
  }
}

/** An item as the window shows it: no file paths beyond a name, and which choices are already in the library. */
function fileItemForWindow(it) {
  return {
    id: it.id, kind: it.kind, title: it.title, artist: it.artist, count: it.files.length, file: host.files.name(it.files[0]),
    thumb: it.thumb, status: it.status, failed: it.failed,
    choices: it.choices.map((c) => {
      const mine = c.title && c.artist ? store.find(c) : null;
      return { role: c.role, title: c.title, artist: c.artist, year: c.year || null, type: c.type || '', image: /^https:/.test(c.image || '') ? c.image : '', mine: mine ? mine.id : '' };
    }),
  };
}

const sendFileItem = (batch, it) => { if (!batch.cancelled) send('files:item', { batch: batch.id, item: fileItemForWindow(it) }); };

async function lookUpFileItem(batch, it) {
  const turn = ++it.turn;
  it.status = 'looking';
  let choices;
  let failed = false;
  try {
    if (batch.failures >= 2) throw new Error('MusicBrainz isn’t answering');
    try {
      choices = await musicFiles.lookUp(it, mb);
    } catch {
      // A slow moment at MusicBrainz is common: one more try before giving up on it.
      await new Promise((r) => setTimeout(r, 2500));
      choices = await musicFiles.lookUp(it, mb);
    }
    batch.failures = 0;
  } catch (err) {
    console.error(`[eclipse] music files: couldn’t look up “${it.title}” (${err.message})`);
    batch.failures++;
    choices = [musicFiles.asNamed(it)];
    failed = true;
  }
  if (turn !== it.turn) return; // renamed meanwhile: that lookup answers instead
  // A song whose release is already in the library isn't offered again as unreleased.
  choices = choices.filter((c) => {
    if (c.role !== 'unreleased' || choices.length === 1) return true;
    const mine = store.find(c);
    return !mine || isUnreleased(mine);
  });
  Object.assign(it, { choices, failed, status: 'done' });
  sendFileItem(batch, it);
}

async function runFileBatch(batch) {
  // Covers first: they're quick, and the list looks right while the lookups go on.
  for (const it of batch.items.values()) {
    if (batch.cancelled) return;
    if (!it.artFile) continue;
    it.thumb = await fileArt(it.artFile, FILE_THUMB_SIDE, 82);
    if (it.thumb) sendFileItem(batch, it);
  }
  for (const it of batch.items.values()) {
    if (batch.cancelled) return;
    if (!it.turn) await lookUpFileItem(batch, it);
  }
}

async function openFiles(paths) {
  const chosen = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).slice(0, 2000);
  const { files: found, capped, other } = await musicFiles.collect(chosen);
  if (!found.length) {
    return { ok: false, error: other ? 'Those aren’t music files. Eclipse reads MP3, FLAC, M4A, Ogg, Opus, WAV, AIFF and WMA.' : 'There are no music files there.' };
  }
  const tracks = new Array(found.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < found.length) { const i = next++; tracks[i] = await musicFiles.describe(found[i]); }
  }));
  if (fileBatch) fileBatch.cancelled = true;
  const batch = { id: `b${++fileBatchSeq}`, cancelled: false, failures: 0, items: new Map() };
  musicFiles.group(tracks).forEach((it, i) => batch.items.set(`f${i}`, { ...it, id: `f${i}`, status: 'looking', choices: [], thumb: '', failed: false, turn: 0 }));
  fileBatch = batch;
  runFileBatch(batch).catch((err) => console.error(`[eclipse] music files: ${err.message}`));
  return { ok: true, batch: batch.id, files: found.length, capped, items: [...batch.items.values()].map(fileItemForWindow) };
}

/** Add one item as the chosen thing. Returns { id, existing } or null. */
async function addFileItem(it, c) {
  const cover = async () => {
    const art = await fileArt(it.artFile, FILE_COVER_SIDE, 90);
    try { return art ? covers.saveLocal(art) : ''; } catch { return ''; }
  };
  // Never out: an unreleased single, known by the names a player will read from the file.
  if (c.role === 'unreleased') {
    const res = store.addUnreleased({ title: c.title, artist: c.artist, heard: it.heard }, 'files');
    if (res && !res.existing) { const url = await cover(); if (url) store.setCustomCover(res.id, url, true); }
    // The file is where the single plays from.
    const single = res && store.data.albums[res.id];
    if (single && single.tracks[0] && !store.sourceOf(single, single.tracks[0])) store.setFiles(res.id, [{ title: single.tracks[0].title, file: it.files[0] }]);
    return res;
  }
  // An album MusicBrainz doesn't list: as the files name it, with them as its track list.
  if (c.role === 'files') {
    const before = store.find({ artist: c.artist, title: c.title });
    const id = store.add({ title: c.title, artist: c.artist, year: c.year, type: c.type }, 'files');
    if (id && !before) {
      store.editTracks(id, it.tracks);
      const url = await cover();
      if (url) store.setCustomCover(id, url);
    }
    if (id) store.setFiles(id, it.tracks.map((t, i) => ({ title: t.title, file: it.files[i] })));
    return id ? { id, existing: Boolean(before) } : null;
  }
  const before = store.find(c);
  const id = store.add(c, 'files');
  // The release's track list comes from MusicBrainz; the files are remembered by the songs their tags name.
  if (id) store.setFiles(id, it.tracks.map((t, i) => ({ title: t.title, file: it.files[i] })));
  return id ? { id, existing: Boolean(before) } : null;
}

// ---------------------------------------------------------------------------
// Genre tagging: albums without genres are matched on MusicBrainz in the
// background, one request per second.
// ---------------------------------------------------------------------------
let enrichRunning = false;
let enrichRetry = null;

function enrichStatus() {
  return { pending: store.pendingCount(), running: enrichRunning, covers: store.coverPendingCount(coverProvider()), tracks: store.tracksPendingCount() };
}

function sendEnrich() {
  send('enrich:status', enrichStatus());
}

async function runEnrichment() {
  if (enrichRunning) return;
  enrichRunning = true;
  clearTimeout(enrichRetry);
  try {
    for (;;) {
      const target = store.nextPending();
      if (!target) break;
      sendEnrich();
      // An unreleased single isn't on MusicBrainz, but its artist usually is.
      if (target.kind === 'album' && (isUnreleased(target.album) || isCustom(target.album))) {
        try {
          // An album you created is never matched to a release: it would be taken for the album it's an edition of.
          const various = /^various(\s+artists)?$/i.test(target.album.artist.trim());
          store.applyArtistGenres(target.id, various ? [] : await mb.artistGenres(target.album.artist));
        } catch (err) {
          console.error(`[eclipse] genre tagging paused: ${err.message}`);
          enrichRetry = setTimeout(runEnrichment, 60_000);
          break;
        }
        continue;
      }
      const known = store.known(target.album.key);
      if (known) {
        const image = typeof known.autoImage === 'string' ? known.autoImage : known.image;
        store.applyEnrichment(target, { mbid: known.mbid, year: known.year, image, genres: known.genres });
        continue;
      }
      let found;
      try {
        found = target.album.mbid
          ? await mb.lookupAlbum(target.album.mbid)
          : await mb.findAlbum(target.album.artist, target.album.title);
      } catch (err) {
        console.error(`[eclipse] genre tagging paused: ${err.message}`);
        enrichRetry = setTimeout(runEnrichment, 60_000);
        break;
      }
      // An album from your files that MusicBrainz doesn't list: its artist's genres, as for an unreleased single.
      if (!found && target.kind === 'album' && target.album.source === 'files') {
        let genres = [];
        try { genres = await mb.artistGenres(target.album.artist); } catch { /* it goes without genres */ }
        store.applyArtistGenres(target.id, genres);
        continue;
      }
      store.applyEnrichment(target, found);
    }
  } finally {
    enrichRunning = false;
    sendEnrich();
  }
}

// ---------------------------------------------------------------------------
// Automatic covers: each album's cover is looked up on the default provider
// (then the others) in the background. Covers you picked are left alone.
// ---------------------------------------------------------------------------
let coverRunning = false;
let coverRetry = null;

const coverProvider = () => prefs.get('covers').provider;

async function runCovers() {
  if (coverRunning) return;
  coverRunning = true;
  clearTimeout(coverRetry);
  coverRetry = null;
  try {
    for (;;) {
      const provider = coverProvider();
      const album = store.nextCoverPending(provider);
      if (!album) break;
      sendEnrich();
      let found;
      try {
        found = await covers.autoCover(album, provider);
      } catch (err) {
        console.error(`[eclipse] cover lookup paused: ${err.message}`);
        coverRetry = setTimeout(runCovers, 60_000);
        break;
      }
      store.setAutoCover(album.id, found, provider);
    }
  } finally {
    coverRunning = false;
    sendEnrich();
  }
}

// ---------------------------------------------------------------------------
// Track lists: each matched album's original edition is fetched from
// MusicBrainz in the background, after its genres.
// ---------------------------------------------------------------------------
let tracksRunning = false;
let tracksRetry = null;
const tracksAsked = new Set(); // albums whose list is being fetched ahead of the queue

async function runTracks() {
  if (tracksRunning) return;
  tracksRunning = true;
  clearTimeout(tracksRetry);
  tracksRetry = null;
  try {
    for (;;) {
      const album = store.nextTracksPending();
      if (!album) break;
      sendEnrich();
      let list;
      try {
        list = await mb.trackList(album.mbid);
      } catch (err) {
        console.error(`[eclipse] track lists paused: ${err.message}`);
        tracksRetry = setTimeout(runTracks, 60_000);
        break;
      }
      store.setTracks(album.id, list ? list.tracks : null);
    }
  } finally {
    tracksRunning = false;
    sendEnrich();
  }
}

/** Fetch one album's track list now (its panel is open), ahead of the background queue. */
async function fetchTracksNow(album) {
  if (!album.mbid || album.trackState !== 'pending' || album.enrich === 'pending' || tracksAsked.has(album.id)) return;
  tracksAsked.add(album.id);
  try {
    const list = await mb.trackList(album.mbid, true);
    if (store.data.albums[album.id] && album.trackState === 'pending') store.setTracks(album.id, list ? list.tracks : null);
  } catch (err) {
    console.error(`[eclipse] couldn’t fetch the track list of ${album.title}: ${err.message}`);
  } finally {
    tracksAsked.delete(album.id);
  }
}

// ---------------------------------------------------------------------------
// Listening history (the play log and imported Spotify and Apple Music history) and Wrapped.
// ---------------------------------------------------------------------------
function listeningInfo() {
  return { ...plays.status(), dir: host.data.where(''), spotify: spotifySync.info(), remind: prefs.get('listening').remind, reminder: reminderInfo() };
}

let listeningTimer = null;
function sendListening() {
  clearTimeout(listeningTimer);
  listeningTimer = setTimeout(() => send('listening:changed', listeningInfo()), 400);
}
function listeningChanged() {
  wrapped.touch();
  sendListening();
}

// Spotify sync: your own Spotify app's Client ID, saved in the app, then config.local.json.
function spotifyClientId() {
  return (prefs && prefs.get('spotify').clientId) || loadConfig().config.spotify.clientId;
}

// The November reminder: Wrapped comes out on December 1, and the Spotify and
// Apple Music exports take days to arrive, so ask for them in November. Only
// services you seem to use are named (both when there's no sign of either),
// and one whose import already reaches November is left out.
const REMIND_SERVICES = ['Spotify', 'Apple Music'];
function reminderInfo(now = new Date()) {
  const p = prefs.get('listening');
  const year = now.getFullYear();
  if (now.getMonth() !== 10 || !p.remind || p.reminderHidden === year) return null;
  const used = plays.apps();
  let services = REMIND_SERVICES.filter((s) => used.has(s));
  if (!services.length) services = REMIND_SERVICES.slice();
  const november = new Date(year, 10, 1).getTime();
  services = services.filter((s) => !(plays.ranges[s] || []).some(([, to]) => to >= november));
  return services.length ? { year, services } : null;
}

// Saved cover files no album uses any more are deleted a moment after a change.
let sweepTimer = null;
function sweepCovers() {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => covers.sweep(store.localCoversInUse()), 2000);
}

// ---------------------------------------------------------------------------
// Imports are parsed first and previewed; nothing changes until committed.
// ---------------------------------------------------------------------------
const pendingImports = new Map();
let importSeq = 0;

function preview(parsed) {
  const token = `imp${++importSeq}`;
  pendingImports.set(token, parsed);
  const { albums } = parsed;
  return {
    ok: true,
    token,
    format: parsed.format,
    name: parsed.name,
    total: albums.length,
    rated: albums.filter((a) => Number(a.rating) > 0).length,
    withPlays: albums.filter((a) => Number(a.plays) > 0).length,
    sample: albums.slice(0, 6).map((a) => ({ title: String(a.title), artist: String(a.artist), rating: a.rating || null, plays: a.plays || 0 })),
  };
}

function registerHandlers() {
  const MUSIC_FILTERS = [{ name: 'Music files', extensions: musicFiles.EXTENSIONS }, { name: 'All files', extensions: ['*'] }];

  let shown = null; // the library as the window last got it
  handle('library:get', () => (shown = store.snapshot()));
  store.on('change', () => {
    shown = store.snapshot();
    send('library:changed', shown);
    // A song added (or removed) while it plays changes what the player's state means.
    // Something Eclipse was playing itself may be gone from the library.
    if (internal && !store.data.albums[internal.albumId || internal.singleId]) { internal = null; send('playback:command', { action: 'stop' }); pushNow(); }
    if (!internal && claimOf(nowState()) !== sentClaim) { const s = nowState(); send('media:state', mediaForWindow(s)); plays.observe(heard(s)); }
    updatePresence();
    if (!enrichRunning && store.pendingCount()) runEnrichment();
    if (!coverRunning && !coverRetry && store.coverPendingCount(coverProvider())) runCovers();
    if (!tracksRunning && !tracksRetry && store.tracksPendingCount()) runTracks();
    wrapped.touch();
  });

  handle('albums:search', async (query, kind) => {
    try {
      return { ok: true, results: await mb.searchAlbums(query, ['album', 'single', 'all'].includes(kind) ? kind : 'album') };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  handle('albums:from-link', (text) => links.resolve(String(text || '').slice(0, 2000), { spotify: spotifySync }));
  handle('albums:add', (album) => ({ ok: true, id: store.add(album || {}, 'search') }));
  // An unreleased single, from what's playing or a SoundCloud or YouTube link:
  // { title, artist, image, link, heard (the player's names for it), art (the
  // player's picture, a data: URL) }.
  handle('albums:add-unreleased', (raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const res = store.addUnreleased(r, r.heard ? 'now-playing' : 'link');
    if (!res) return { ok: false, error: 'An unreleased single needs an artist and a title.' };
    if (!res.existing && typeof r.art === 'string' && r.art && !store.data.albums[res.id].image) {
      try { store.setCustomCover(res.id, covers.saveLocal(r.art), true); } catch { /* it goes without a cover */ }
    }
    return { ok: true, ...res };
  });
  // The artist and song a player's or a page's title most likely names.
  handle('albums:guess-song', (title, artist, tagged) => links.guessSong(String(title || '').slice(0, 500), String(artist || '').slice(0, 300), Boolean(tagged)));
  // An unreleased single that came out: its single and the album it's on, as MusicBrainz lists them now.
  handle('albums:find-release', async (id) => {
    const a = store.data.albums[String(id)];
    if (isUnreleasedAlbum(a)) {
      try {
        const n = a.tracks.length;
        const kind = /^ep\b/i.test(a.type) ? 'ep' : n && n <= 3 ? 'single' : 'album';
        return { ok: true, single: null, album: await mb.findAlbum(a.artist, a.title, true, kind) };
      } catch (err) {
        return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
      }
    }
    if (!a || !isUnreleased(a)) return { ok: false, error: 'That isn’t an unreleased single.' };
    try {
      const found = await mb.findSong(a.artist, a.title);
      return { ok: true, single: found.single, album: found.album };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  // Make it that release, or with none just stop marking it unreleased.
  handle('albums:release', (id, found) => {
    const now = store.release(String(id), found && typeof found === 'object' ? found : null);
    sweepCovers();
    return now ? { ok: true, id: now } : { ok: false, error: 'That isn’t marked unreleased.' };
  });
  // Music files: choose them (or a folder) in a dialog, or hand over dropped paths.
  handle('files:choose', async (kind) => {
    const picked = await host.pick(kind === 'folder'
      ? { title: 'Add a folder of music', folder: true, multiple: true }
      : { title: 'Add music files', multiple: true, filters: MUSIC_FILTERS });
    if (!picked) return { ok: false, cancelled: true };
    return openFiles(picked);
  });
  handle('files:open', (paths) => openFiles(paths));
  // New names for an item ({ title, artist }): looked up again under them.
  handle('files:rename', async (batchId, itemId, names) => {
    const it = fileBatch && fileBatch.id === String(batchId) ? fileBatch.items.get(String(itemId)) : null;
    if (!it) return { ok: false, error: 'Those files are no longer open. Choose them again.' };
    it.title = fileText(names && names.title);
    it.artist = fileText(names && names.artist);
    if (it.kind === 'song') it.tracks = [{ title: it.title, ms: it.tracks[0].ms }];
    fileBatch.failures = 0;
    await lookUpFileItem(fileBatch, it);
    return { ok: true, item: fileItemForWindow(it) };
  });
  // Add the chosen items: [{ id, pick }], `pick` an index into the item's choices.
  handle('files:add', async (batchId, picks) => {
    const batch = fileBatch && fileBatch.id === String(batchId) ? fileBatch : null;
    if (!batch) return { ok: false, error: 'Those files are no longer open. Choose them again.' };
    const ids = [];
    let added = 0;
    for (const p of Array.isArray(picks) ? picks : []) {
      const it = batch.items.get(String(p && p.id));
      const c = it && it.status === 'done' ? it.choices[Number(p.pick) || 0] : null;
      if (!c || !c.title || !c.artist) continue;
      const res = await addFileItem(it, c);
      if (!res || !res.id) continue;
      if (!ids.includes(res.id)) ids.push(res.id);
      if (!res.existing) added++;
    }
    batch.cancelled = true;
    fileBatch = null;
    return { ok: true, ids, added };
  });
  handle('files:close', (batchId) => {
    if (fileBatch && fileBatch.id === String(batchId)) { fileBatch.cancelled = true; fileBatch = null; }
    return { ok: true };
  });
  // Albums you create yourself. `cover` is { dataUrl } (an image from this
  // computer), { url } (an https link) or { from } (a library album whose cover to start with).
  const setCreatedCover = async (id, cover) => {
    const c = cover && typeof cover === 'object' ? cover : {};
    if (typeof c.dataUrl === 'string' && c.dataUrl) { store.setCustomCover(id, covers.saveLocal(c.dataUrl)); return; }
    const from = c.from ? store.data.albums[String(c.from)] : null;
    const url = typeof c.url === 'string' && c.url ? c.url : from ? from.image : '';
    if (!url) return;
    // A cover saved on this computer is shared as it is; a link is the album's starting cover.
    if (covers.isLocal(url)) { if (from) store.setCustomCover(id, url); return; }
    if (from) { store.setStartCover(id, url); return; }
    const res = await share.fetchImage(url);
    if (res.ok) store.setCustomCover(id, new URL(String(url)).toString());
  };
  const createdTracks = (list) => (Array.isArray(list) ? list : []).slice(0, 400).map((t) => ({
    title: fileText(t && t.title), ms: Number(t && t.ms) || 0, artist: fileText(t && t.artist), from: fileText(t && t.from),
  }));
  handle('created:create', async (raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const blended = store.blendGenres(r.sources);
    const res = store.createAlbum({ title: r.title, artist: r.artist, year: r.year, type: r.type, tracks: createdTracks(r.tracks), genres: blended.length ? blended : r.genres });
    if (res.error) return { ok: false, error: res.error };
    if (!res.existing) { try { await setCreatedCover(res.id, r.cover); } catch { /* it goes without a cover */ } }
    attachRecentFiles(res.id);
    return { ok: true, ...res };
  });
  handle('created:update', async (id, raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const res = store.updateAlbum(String(id), { title: r.title, artist: r.artist, year: r.year, type: r.type, tracks: Array.isArray(r.tracks) ? createdTracks(r.tracks) : null });
    if (res.error) return { ok: false, error: res.error };
    attachRecentFiles(res.id);
    if (r.cover) { try { await setCreatedCover(res.id, r.cover); sweepCovers(); } catch (err) { return { ok: true, id: res.id, note: `The cover couldn’t be saved (${err.message}).` }; } }
    return { ok: true, id: res.id };
  });
  // Released songs by name, to put on an album you're creating.
  handle('created:songs', async (query) => {
    try {
      return { ok: true, results: await mb.searchSongs(String(query || '').slice(0, 200)) };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  // An album's details and track list, to start from: one in the library ({ id }) or on MusicBrainz ({ mbid }).
  handle('created:album', async (ref) => {
    const r = ref && typeof ref === 'object' ? ref : {};
    const mine = r.id ? store.data.albums[String(r.id)] : null;
    const mbid = mine ? mine.mbid : /^[0-9a-f-]{36}$/i.test(r.mbid || '') ? String(r.mbid) : '';
    if (!mine && !mbid) return { ok: false, error: 'That album can’t be read.' };
    let tracks = mine && mine.tracks.length ? mine.tracks : null;
    if (!tracks && mbid) {
      try {
        const list = await mb.trackList(mbid, true);
        tracks = list ? list.tracks : [];
        if (mine && mine.trackState === 'pending' && store.data.albums[mine.id]) store.setTracks(mine.id, tracks.length ? tracks : null);
      } catch (err) {
        return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t fetch its track list (${err.message}).` };
      }
    }
    return { ok: true, id: mine ? mine.id : '', tracks: (tracks || []).map((t) => ({ title: t.title, ms: t.ms || 0, artist: t.artist || '' })) };
  });
  // Music files as tracks: their tags in album order, and the first cover among them.
  const filesAsTracks = async (paths) => {
    const chosen = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).slice(0, 2000);
    const { files: found, other } = await musicFiles.collect(chosen);
    if (!found.length) return { ok: false, error: other ? 'Those aren’t music files. Eclipse reads MP3, FLAC, M4A, Ogg, Opus, WAV, AIFF and WMA.' : 'There are no music files there.' };
    const list = found.slice(0, 400);
    const tracks = new Array(list.length);
    let next = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < list.length) { const i = next++; tracks[i] = await musicFiles.describe(list[i]); }
    }));
    // In album order when the files say so; otherwise as they were found (by name).
    const numbered = tracks.every((t) => t.track > 0);
    const sorted = numbered ? [...tracks].sort((a, b) => (a.disc || 1) - (b.disc || 1) || a.track - b.track) : tracks;
    const most = (key) => { const n = new Map(); for (const t of sorted) if (t[key]) n.set(t[key], (n.get(t[key]) || 0) + 1); return ([...n].sort((a, b) => b[1] - a[1])[0] || [''])[0]; };
    const withArt = sorted.find((t) => t.hasArt);
    rememberFileTracks(sorted);
    return {
      ok: true, capped: found.length > list.length,
      album: most('album'), artist: most('albumArtist') || most('artist'), year: most('year') || null,
      art: withArt ? await fileArt(withArt.file, FILE_COVER_SIDE, 90) : '',
      tracks: sorted.map((t) => ({ title: t.title, artist: t.artist || '', ms: t.ms || 0 })),
    };
  };
  handle('created:files', async (kind) => {
    const picked = await host.pick(kind === 'folder'
      ? { title: 'Add a folder’s songs', folder: true }
      : { title: 'Add songs from music files', multiple: true, filters: MUSIC_FILTERS });
    if (!picked) return { ok: false, cancelled: true };
    return filesAsTracks(picked);
  });
  handle('created:files-open', (paths) => filesAsTracks(paths));
  handle('albums:rate', (id, rating) => ({ ok: store.rate(String(id), rating) }));
  handle('albums:undo-rating', (id) => ({ ok: store.undoRating(String(id)) }));
  // The map over time, and a way through it (blood/journeys.blood). The map says which genres it counts, and their families.
  handle('albums:past', (by) => ({ ok: true, ...blood.call('past.line', store.albums().map(({ id, year, rating, ratedAt, ratingLog, addedAt }) => ({ id, year, rating, ratedAt, ratingLog, addedAt })), by === 'released' ? 'released' : 'rated', Date.now()) }));
  handle('albums:route', (albums, from, to, without) => ({ ok: true, stops: blood.call('route.find', Array.isArray(albums) ? albums : [], String(from), String(to), Array.isArray(without) ? without.map(String) : []) }));
  handle('albums:review', (id, text) => ({ ok: store.review(String(id), text) }));
  handle('albums:genres', (id, names) => ({ ok: store.setGenres(String(id), Array.isArray(names) ? names : []) }));
  handle('albums:tracks', (id, tracks) => ({ ok: store.editTracks(String(id), tracks) }));
  handle('albums:rate-track', (id, title, rating) => ({ ok: store.rateTrack(String(id), String(title || ''), rating) }));
  handle('albums:reset-tracks', (id) => ({ ok: store.resetTracks(String(id)) }));
  handle('albums:remove', (id) => {
    const ok = store.remove(String(id));
    sweepCovers();
    return { ok };
  });
  handle('albums:retag', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    a.enrich = 'pending';
    if (!a.tracksEdited) a.trackState = 'pending'; // fetch the track list again too, unless it's your own
    a.genresEdited = false;
    a.autoFor = ''; // look the automatic cover up again once matched
    store.changed();
    return { ok: true };
  });
  handle('albums:from-playing', async (track) => {
    const artist = String((track && track.artist) || '').trim();
    const title = String((track && track.album) || '').trim();
    if (!artist || !title) return { ok: false, error: 'The current track has no album name.' };
    const created = store.claimCreated({ track: String((track && track.track) || title), artist, album: title });
    if (created) return { ok: true, id: created.album.id };
    const existing = store.find({ artist, title });
    if (existing) return { ok: true, id: existing.id };
    const found = await mb.findAlbum(artist, title, true);
    return { ok: true, id: store.add(found ? { ...found, enriched: true } : { artist, title }, 'now-playing') };
  });

  // Lists: keep one whole (and bring back one just deleted), delete one, and count one up. `of` is the friend whose it is, or ''.
  handle('lists:save', (list) => ({ ok: true, list: store.putList(list && typeof list === 'object' ? list : {}) }));
  handle('lists:remove', (id) => { const list = store.removeList(String(id)); return { ok: Boolean(list), list }; });
  handle('lists:stats', (id, of) => {
    const list = of ? friends.list(String(of), String(id)) : store.data.lists[String(id)];
    if (!list) return { ok: false };
    const stats = statsOf(list, { shown: (shown || (shown = store.snapshot())).albums, entry: (a) => store.entryOf(a), plays: (...q) => plays.ask(...q), theirs: of ? friends.data.list[String(of)].albums : null });
    return { ok: true, stats };
  });

  // What Home is built from besides the library: how often each album has been
  // played, the albums you've played that aren't in the library, and the last play.
  handle('listening:home', () => ({ ok: true, ...plays.ask('listening.home', Object.values(store.data.albums)) }));

  // An album's plays per track, for its panel. Also hurries its track list along.
  handle('albums:listening', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    fetchTracksNow(a);
    return { ok: true, ...plays.ask('listening.album', a.id, Object.values(store.data.albums)) };
  });

  handle('covers:search', async (provider, album, query) => {
    if (!covers.PROVIDERS[provider]) return { ok: false, error: 'Unknown cover source' };
    const a = album && typeof album === 'object' ? album : {};
    const info = { artist: String(a.artist || ''), title: String(a.title || ''), mbid: /^[0-9a-f-]{36}$/i.test(a.mbid || '') ? String(a.mbid) : '' };
    try {
      return { ok: true, ...(await covers.search(provider, info, String(query || ''))) };
    } catch (err) {
      const name = covers.PROVIDERS[provider];
      return { ok: false, error: err.name === 'TimeoutError' ? `${name} didn’t respond in time.` : `Couldn’t search ${name} (${err.message}).` };
    }
  });
  handle('covers:set-url', async (id, url) => {
    if (!store.data.albums[String(id)]) return { ok: false, error: 'That album isn’t in your library' };
    // Check it really is an image Eclipse can show before using it.
    const res = await share.fetchImage(url);
    if (!res.ok) return { ok: false, error: `That link didn’t give an image (${res.error}).` };
    const clean = new URL(String(url)).toString();
    store.setCustomCover(String(id), clean);
    sweepCovers();
    return { ok: true, image: clean };
  });
  handle('covers:set-file', (id, dataUrl) => {
    if (!store.data.albums[String(id)]) return { ok: false, error: 'That album isn’t in your library' };
    const url = covers.saveLocal(dataUrl);
    store.setCustomCover(String(id), url);
    sweepCovers();
    return { ok: true, image: url };
  });
  handle('covers:reset', (id) => {
    const ok = store.resetCover(String(id));
    sweepCovers();
    return { ok };
  });
  handle('covers:prefs', () => ({ provider: coverProvider(), providers: covers.PROVIDERS }));
  handle('covers:provider', (provider) => {
    if (!covers.PROVIDERS[provider]) return { ok: false, error: 'Unknown cover source' };
    prefs.set('covers', { provider });
    runCovers();
    sendEnrich();
    return { ok: true, provider, providers: covers.PROVIDERS };
  });

  handle('import:file', async (hint) => {
    const picked = await host.pick({
      title: hint === 'apple' ? 'Import Apple Music library or play activity' : 'Import taste profile',
      filters: [
        { name: 'Taste data', extensions: ['json', 'csv', 'txt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (!picked) return { ok: false, canceled: true };
    return preview(await parseFile(picked[0], hint === 'aoty' ? 'aoty' : ''));
  });
  handle('import:lastfm', async (username) => {
    const { config, error } = loadConfig();
    if (error) return { ok: false, error };
    const { albums, username: user } = await getTopAlbums(config.lastfm.apiKey, username);
    if (!albums.length) return { ok: false, error: `${user} has no albums with 3 or more plays yet.` };
    return preview({ format: 'Last.fm', name: user, albums });
  });
  handle('import:commit', (token, mode, name) => {
    const parsed = pendingImports.get(String(token));
    if (!parsed) return { ok: false, error: 'This import expired. Choose the file again.' };
    pendingImports.delete(String(token));
    if (mode === 'profile') {
      const { id, count } = store.addProfile(name || parsed.name, parsed.format, parsed.albums);
      return { ok: true, mode, id, count };
    }
    return { ok: true, mode, ...store.merge(parsed.albums, parsed.format) };
  });
  handle('import:cancel', (token) => { pendingImports.delete(String(token)); return { ok: true }; });
  handle('profiles:remove', (id) => ({ ok: store.removeProfile(String(id)) }));
  handle('export:profile', (name) => host.save({
    title: 'Export taste profile',
    name: `${String(name || 'my-taste').replace(/[^\w\- ]+/g, '').trim() || 'my-taste'}.eclipse.json`,
    filters: [{ name: 'Eclipse profile', extensions: ['json'] }],
    data: () => JSON.stringify(store.exportProfile(name), null, 2),
  }));
  handle('settings:get', () => {
    const { config } = loadConfig();
    return { lastfmReady: Boolean(config.lastfm.apiKey), lastfmUser: config.lastfm.username, dataFile: host.data.where(store.name), ...host.info() };
  });
  handle('enrich:get', () => enrichStatus());

  handle('listening:get', () => listeningInfo());
  handle('listening:log', (on) => {
    const p = prefs.set('listening', { log: Boolean(on) });
    if (!p.log) plays.finish(); // keep the play in progress up to now
    plays.setEnabled(p.log);
    return listeningInfo();
  });
  handle('listening:clear-log', () => { plays.clearLive(); return listeningInfo(); });
  handle('listening:clear-import', (source) => { plays.clearImported(String(source || '')); return listeningInfo(); });
  handle('listening:import', async (source) => {
    const isApple = source === 'apple';
    const picked = await host.pick({
      title: isApple ? 'Import Apple Music play activity' : 'Import Spotify extended streaming history',
      multiple: true,
      filters: isApple
        ? [{ name: 'Apple Music history and library', extensions: ['csv', 'json'] }]
        : [{ name: 'Spotify streaming history', extensions: ['json'] }],
    });
    if (!picked) return { ok: false, canceled: true };
    return { ok: true, ...(await plays.importFiles(picked)), info: listeningInfo() };
  });
  plays.on('change', listeningChanged);
  handle('listening:remind', (on) => { prefs.set('listening', { remind: Boolean(on) }); sendListening(); return listeningInfo(); });
  handle('listening:hide-reminder', () => { prefs.set('listening', { reminderHidden: new Date().getFullYear() }); sendListening(); return listeningInfo(); });

  // Spotify sync
  handle('spotify:client-id', (value) => {
    const id = String(value || '').replace(/\s+/g, '');
    if (id && !SPOTIFY_ID_PATTERN.test(id)) {
      return { ok: false, error: 'That isn’t a Client ID. It’s the 32 letters and numbers under Basic Information in your Spotify app’s settings.' };
    }
    const before = spotifyClientId();
    prefs.set('spotify', { clientId: id });
    // A different app can't use the old app's sign-in.
    if (spotifyClientId() !== before && spotifySync.connected()) spotifySync.disconnect();
    return { ok: true, info: listeningInfo() };
  });
  handle('spotify:connect', async () => {
    await spotifySync.connect();
    return { ok: true, info: listeningInfo() };
  });
  handle('spotify:disconnect', (removePlays) => {
    spotifySync.disconnect({ removePlays: Boolean(removePlays) });
    return { ok: true, info: listeningInfo() };
  });
  handle('spotify:sync', async () => {
    const res = await spotifySync.syncNow();
    return { ok: true, added: res.added, info: listeningInfo() };
  });
  spotifySync.on('status', sendListening);

  handle('wrapped:status', () => wrapped.status());
  handle('wrapped:get', async (year) => {
    const data = await wrapped.get(Number(year));
    return data ? { ok: true, data } : { ok: false, error: 'That Wrapped isn’t out yet.' };
  });
  handle('wrapped:seen', (year) => { wrapped.setSeen(Number(year)); return wrapped.status(); });
  handle('wrapped:hide', (year, hidden) => { wrapped.setHidden(Number(year), hidden); return wrapped.status(); });
  // Rate an album from a slide. One that isn't in the library yet is added first.
  handle('wrapped:rate', async (album, stars) => {
    const a = album && typeof album === 'object' ? album : {};
    const rating = Math.min(5, Math.max(1, Math.round(Number(stars) || 0))) * 2;
    let id = store.data.albums[String(a.id)] ? String(a.id) : null;
    if (!id) {
      const artist = String(a.artist || '').trim();
      const title = String(a.title || '').trim();
      if (!artist || !title) return { ok: false, error: 'That album can’t be added.' };
      const existing = store.find({ artist, title });
      if (existing) id = existing.id;
      else {
        let found = null;
        try { found = await mb.findAlbum(artist, title, true); } catch { /* offline: add it as it is */ }
        id = store.add(found ? { ...found, enriched: true } : { artist, title }, 'wrapped');
      }
    }
    return { ok: Boolean(id) && store.rate(id, rating), id };
  });
  // The song a slide plays, as a 30-second preview. `ahead` gets one ready
  // before its slide: 'find' looks it up, 'fetch' downloads it too. A track
  // that neither service has falls back to another track of the same album,
  // one no other slide plays.
  handle('wrapped:song', async (year, scene, ahead) => {
    const all = wrapped.songs(Number(year));
    const want = all[String(scene || '')];
    if (!want) return { ok: false };
    const how = { warm: Boolean(ahead), findOnly: ahead === 'find' };
    let hit = await previews.get(want, how);
    if (!hit && want.track && !want.exact) {
      const taken = new Set(Object.values(all).filter((s) => s.track && nameKey(s.artist) === nameKey(want.artist)).map((s) => trackKey(s.track)));
      hit = await previews.get({ artist: want.artist, album: want.album }, { ...how, avoid: taken });
    }
    if (!hit) return { ok: false };
    return {
      ok: true, title: hit.title, artist: hit.artist, album: hit.album, source: hit.source,
      data: ahead ? null : hit.data,
      quiet: host.capture, // the development check plays too softly to hear
    };
  });
  // While the story plays its songs, whatever was playing waits. Only an app
  // that Eclipse paused is started again, and only if it is still paused.
  handle('wrapped:player', async (pause) => {
    if (host.capture) return false; // the development check leaves the player alone
    if (pause) {
      if (!pausedApp && internal && internal.playing) { send('playback:command', { action: 'pause' }); pausedApp = INTERNAL_PAUSED; return true; }
      const s = media.state;
      if (pausedApp || s.status !== 'active' || !s.playing || !s.appId) return Boolean(pausedApp);
      if (await media.setPlaying(s.appId, false)) pausedApp = s.appId;
      return Boolean(pausedApp);
    }
    const app = pausedApp;
    pausedApp = '';
    if (!app) return false;
    const s = nowState();
    if (s.status === 'active' && s.playing) return false; // something is playing again already
    if (app === INTERNAL_PAUSED) { if (internal) send('playback:command', { action: 'play' }); return Boolean(internal); }
    return media.setPlaying(app, true);
  });
  wrapped.on('change', () => send('wrapped:changed', wrapped.status()));

  // Your account, and keeping this device the same as it (account.js, sync.js).
  handle('account:get', () => account.info());
  handle('account:sign-in', (way) => account.signIn(String(way || '')));
  handle('account:add-sign-in', (way) => account.addSignIn(String(way || '')));
  handle('account:decide', (choice) => account.decide(String(choice || '')));
  // The song this device has on stops showing on the account's other devices and to friends before the sign-in goes.
  handle('account:sign-out', async (keep) => { await Promise.race([Promise.all([friends.bye(), discordShare.bye()]), new Promise((r) => setTimeout(r, 3000))]); return account.signOut(Boolean(keep)); });
  handle('account:delete', () => account.remove());
  handle('account:rename', (name) => account.rename(String(name || '').slice(0, 200)));
  handle('account:invite', () => account.invite());
  handle('account:uninvite', (code) => account.uninvite(String(code || '').slice(0, 100)));
  handle('account:invites', () => (account.data.account && account.data.account.owner ? account.listInvites() : { ok: false }));
  handle('account:again', () => account.again());
  handle('account:dismiss', () => account.dismiss());
  account.on('change', () => send('account:changed', account.info()));
  account.on('wiped', () => { friends.forget(); lyrics.forget(); if (hooks.wiped) hooks.wiped(); });

  // Friends, and what's playing on your other devices (friends.js).
  handle('friends:get', () => friends.info());
  handle('friends:link', (on) => friends.setLink(Boolean(on)));
  handle('friends:share', (on) => friends.setShare(Boolean(on)));
  handle('friends:look', (link) => friends.look(String(link || '').slice(0, 600)));
  handle('friends:answer', (yes) => friends.answer(Boolean(yes)));
  handle('friends:remove', (id) => friends.remove(String(id || '').slice(0, 60)));
  friends.on('change', () => send('friends:changed', friends.info()));
  // Signed in, signed out, or somebody else signed in: look again.
  let friendsOf = friends.me ? friends.me.id : '';
  account.on('change', () => {
    const now = friends.me ? friends.me.id : '';
    if (now === friendsOf) return;
    friendsOf = now;
    friends.refresh();
    send('friends:changed', friends.info());
    if (now) { sayNow(); if (friends.pending && !friends.pending.who) friends.look(friends.pending.code).catch(() => {}); }
    discordShare.refresh().catch(() => {});
  });

  // Eclipse in Discord: the /eclipse command's cards are drawn by the window (discordshare.js).
  handle('discord-share:get', () => { discordShare.look(); return discordShare.info(); });
  handle('discord-share:draw', (on) => discordShare.setDraw(Boolean(on)));
  handle('discord-share:added', () => discordShare.added());
  handle('discord-share:setup', () => discordShare.setup());
  handle('discord-share:answer', (id, bytes, type) => discordShare.answer(String(id || '').slice(0, 60), bytes, String(type || '')));
  handle('discord-share:fail', (id) => discordShare.fail(String(id || '').slice(0, 60)));
  discordShare.on('change', () => send('discord-share:changed', discordShare.info()));
  discordShare.on('ask', (ask) => send('discord-share:ask', ask));
  store.on('change', () => sync.touch());
  plays.on('change', () => sync.touch());
  wrapped.on('change', () => sync.touch());
  // A cover picture that just arrived from the account: the window draws it now.
  sync.on('pictures', () => send('library:changed', store.snapshot()));
  wrapped.on('progress', () => send('wrapped:changed', wrapped.status()));

  handle('media:get', () => ({
    state: internal || (media.hasPolled ? mediaForWindow(nowState()) : null),
    artwork: internal ? { trackKey: internal.trackKey, dataUrl: '' } : media.artwork,
  }));
  handle('media:command', (action) => mediaCommand(action));

  // Playing music from Eclipse. How a record plays, track by track: a file, an embedded page, or nothing Eclipse can play itself.
  handle('playback:resolve', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false, error: 'That isn’t in your library any more.' };
    const from = store.sources()[a.id];
    const tracks = a.tracks.map((t, i) => {
      const base = { i, n: t.n, title: t.title, artist: t.artist || a.artist, ms: t.ms || 0, kind: '' };
      const src = from[i];
      if (!src) return base;
      if (src.kind === 'file') return { ...base, kind: 'file', url: host.audioUrl(a.id, i) };
      const e = playback.embedOf(src.link);
      return e ? { ...base, kind: e.service, src: e.src, link: src.link } : base;
    });
    return {
      ok: true, id: a.id, title: a.title, artist: a.artist, tracks,
      released: !(isUnreleased(a) || isUnreleasedAlbum(a)),
      provider: playback.PROVIDERS[playerPrefs().provider],
    };
  });
  // Music that's out opens in the service you chose: the album, or one song of it.
  handle('playback:open', async (id, track) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false, error: 'That isn’t in your library any more.' };
    const t = Number.isInteger(track) ? a.tracks[track] : null;
    const provider = playerPrefs().provider;
    const name = playback.PROVIDERS[provider];
    const found = await playback.target(provider, a, t ? { title: t.title, artist: t.artist || a.artist } : null, { spotify: spotifySync });
    // The development check finds the record but leaves the other app alone.
    if (host.capture) { console.log(`[eclipse] would open ${found.url} (${found.exact ? 'exact' : 'a search'})`); return { ok: true, provider: name, exact: found.exact }; }
    try {
      await host.openExternal(found.url);
    } catch (err) {
      if (!found.web) return { ok: false, error: `Couldn’t open ${name} (${err.message})` };
      await host.openExternal(found.web);
    }
    return { ok: true, provider: name, exact: found.exact };
  });
  handle('playback:report', (raw) => {
    const was = internal;
    internal = cleanInternal(raw);
    const changed = Boolean(internal) && (!was || was.trackKey !== internal.trackKey);
    if (changed) internalAt = Date.now();
    if (internal && internal.playing && !(was && was.playing)) quietOthers();
    pushNow();
    if (changed) send('media:artwork', { trackKey: internal.trackKey, dataUrl: '' });
    if (!internal && was) send('media:artwork', media.artwork);
    return { ok: true };
  });
  const playbackInfo = () => ({ ok: true, ...playerPrefs(), providers: playback.PROVIDERS });
  handle('playback:prefs', () => playbackInfo());
  handle('playback:set-prefs', (changes) => {
    const c = changes && typeof changes === 'object' ? changes : {};
    const next = {};
    if (typeof c.provider === 'string' && playback.PROVIDERS[c.provider]) next.provider = c.provider;
    if (typeof c.volume === 'number' && Number.isFinite(c.volume)) next.volume = Math.min(1, Math.max(0, c.volume));
    prefs.set('player', next);
    return playbackInfo();
  });
  // Where a record plays from: music files for its songs, or a SoundCloud or YouTube page for an unreleased single.
  handle('playback:attach-files', async (id, kind) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false, error: 'That isn’t in your library any more.' };
    const one = a.tracks.length === 1;
    const folder = kind === 'folder' && !one;
    const picked = await host.pick({
      title: one ? `The file for ${a.title}` : `The files for ${a.title}`,
      folder, multiple: !folder && !one, filters: folder ? undefined : MUSIC_FILTERS,
    });
    if (!picked) return { ok: false, cancelled: true };
    return attachFiles(a, picked);
  });
  handle('playback:attach-link', async (id, text) => {
    const a = store.data.albums[String(id)];
    if (!a || !isUnreleased(a)) return { ok: false, error: 'Only an unreleased single plays from a link.' };
    let link = links.parseLink(String(text || '').trim().slice(0, 2000));
    if (link && link.short) {
      try { link = links.parseLink((await fetch(link.short, { redirect: 'follow', signal: AbortSignal.timeout(15_000) })).url); } catch { link = null; }
    }
    const url = link && link.service === 'youtube' ? `https://www.youtube.com/watch?v=${link.id}` : link && link.service === 'soundcloud' ? link.id : '';
    if (!url || !store.setLink(a.id, url)) return { ok: false, error: 'Paste a link to the song on SoundCloud or YouTube.' };
    return { ok: true };
  });
  handle('playback:detach', (id, what) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    return { ok: what === 'link' ? store.setLink(a.id, '') : store.clearFiles(a.id) };
  });
  // A song's lyrics (lyrics.js). `song`: { title, artist, album, ms, id and track (its place in the library) }.
  // A video names no album, and its title is rarely just the song's: it's read the way an unreleased single's is.
  const songOf = (song) => {
    const r = song && typeof song === 'object' ? song : {};
    const guess = r.album || r.id ? null : links.guessSong(String(r.title || '').slice(0, 500), String(r.artist || '').slice(0, 300), false);
    return guess && guess.song ? { ...r, title: guess.song, artist: guess.artist || r.artist } : r;
  };
  handle('lyrics:get', (song, again) => lyrics.get(songOf(song), Boolean(again)));
  handle('lyrics:all', (song) => lyrics.all(songOf(song)));
  handle('lyrics:choose', (song, id) => lyrics.choose(songOf(song), String(id || '')));
  handle('lyrics:put', (song, given) => lyrics.put(songOf(song), given));
  handle('lyrics:nudge', (song, ms) => lyrics.nudge(songOf(song), ms));
  handle('lyrics:open', () => lyrics.open());
  handle('lyrics:text', (lines) => ({ ok: true, text: lyrics.text(lines) }));
  handle('spotify:open-search', (query) => openSearch(query));
  handle('share:image', (url) => {
    if (!covers.isLocal(url)) return share.fetchImage(url);
    const file = covers.readLocal(url);
    return file ? { ok: true, dataUrl: `data:${file.type};base64,${file.data.toString('base64')}` } : { ok: false, error: 'Cover file missing' };
  });
  handle('share:save', (dataUrl, name) => share.savePng(dataUrl, name));
  handle('app:open-external', (url) => {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'https:') return false;
      host.openExternal(u.toString());
      return true;
    } catch {
      return false;
    }
  });
  media.on('state', (s) => {
    const was = lastOutside;
    lastOutside = s;
    if (internal) {
      // Another app started playing while Eclipse had something on: Eclipse gives way to it.
      // (Music on another device doesn't interrupt what this one plays.)
      const started = s.status === 'active' && s.playing && !s.remote && !isOwnSession(s) && (!(was.status === 'active' && was.playing) || was.trackKey !== s.trackKey);
      if (started && Date.now() - internalAt > 4000) send('playback:command', { action: 'yield' });
      return;
    }
    pushNow();
  });
  // Between changes, look again every few seconds so listening time adds up.
  // If the player couldn't be read lately, the time isn't counted.
  setInterval(() => {
    const fresh = Boolean(media.polledAt) && Date.now() - media.polledAt < 15_000;
    plays.observe(heard(nowState()), Date.now(), internal ? false : !fresh);
  }, 5000);
  media.on('artwork', (a) => { if (!internal) send('media:artwork', a); friends.sendArt().catch(() => {}); });
}

/** Open the library and everything kept with it, and register every handler. The host must be filled in first. */
function init() {
  media = host.media;
  store = new Store();
  store.load();
  prefs = new Prefs();
  plays = new Plays();
  plays.load();
  plays.setEnabled(prefs.get('listening').log);
  plays.claim = (state) => {
    if (state && state.internal) return state.log; // what Eclipse plays itself is already named by the library
    const a = playingSingle(state);
    if (a) return { track: a.title, artist: a.artist, album: a.title };
    // A song of an album you created, playing somewhere that names no album: logged as that album's track.
    const c = state && !state.album ? playingCreated(state) : null;
    return c && c.track ? { track: c.track.title, artist: c.track.artist || c.album.artist, album: c.album.title } : null;
  };
  spotifySync = new SpotifySync({ prefs, plays, clientId: spotifyClientId });
  wrapped = new Wrapped({ store, plays, mb, covers, provider: coverProvider });
  lyrics = new Lyrics({
    fileOf(id, track) {
      const a = store.data.albums[id]; const t = a && a.tracks[track];
      const src = t ? store.sourceOf(a, t) : null;
      return src && src.kind === 'file' ? src.file : '';
    },
  });
  covers.sweep(store.localCoversInUse());
  sync = new Sync({ store, plays, wrapped, prefs, fetch: (path, init) => host.account.fetch(path, init) });
  account = new Account({ sync, store, plays, wrapped });
  friends = new Friends({ account, sync, art: nowArt });
  discordShare = new DiscordShare({ account, sync, prefs });
  // A page can't see what other apps play: there, "another player" is the Spotify account and your other devices.
  if (host.platform === 'web') media = new Elsewhere({ spotify: spotifySync, friends, me: () => (friends.me ? friends.me.id : '') });
  registerHandlers();
}

/** Start the background work: genres, covers, track lists, Wrapped and Spotify sync. */
function start() {
  runEnrichment();
  runCovers();
  runTracks();
  wrapped.warm();
  spotifySync.start();
  if (media.start) media.start();
  account.start()
    .then(() => {
      friends.refresh();
      discordShare.refresh().catch(() => {});
      // Arrived by a friend link: see whose it is (or keep it until signed in).
      if (host.account && host.account.friend) return friends.look(host.account.friend);
      return null;
    })
    .catch((err) => console.error('[eclipse] account:', err.message));
}

/** Whether Eclipse's window is in front: behind, it asks about friends and other devices rarely or not at all. */
function watch(visible) {
  if (friends) friends.watch(visible);
  if (media && media.watch) media.watch(visible);
}

/** Before closing: keep the play in progress and save the library. */
function stop() {
  if (spotifySync) spotifySync.stop();
  if (plays) plays.finish();
  if (store) store.flush();
  if (sync && sync.owner) sync.save();
  if (friends) friends.bye();
  if (discordShare) discordShare.bye();
}

module.exports = {
  init, start, stop, watch, handle, invoke, hooks,
  channels: () => [...handlers.keys()],
  get store() { return store; },
  get prefs() { return prefs; },
  get plays() { return plays; },
  get wrapped() { return wrapped; },
  get spotifySync() { return spotifySync; },
  get sync() { return sync; },
  get account() { return account; },
  get friends() { return friends; },
  get discordShare() { return discordShare; },
  /** What Eclipse is playing itself, or null. */
  get internal() { return internal; },
  /** The app the Wrapped story paused ('' for none); taking it forgets it. */
  takePaused() { const was = pausedApp; pausedApp = ''; return was; },
  nowState, playingClaim, mediaCommand, isOwnSession, updatePresence,
};
