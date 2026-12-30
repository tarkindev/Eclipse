'use strict';

// MusicBrainz client (https://musicbrainz.org/doc/MusicBrainz_API).
// No key needed. MusicBrainz asks for at most one request per second and a
// descriptive User-Agent, so every request goes through one paced queue.
// Interactive requests (search, rating what's playing) jump ahead of the
// background genre tagger. What each request asks for and what its answer says
// are rules (blood/catalog.blood).

const blood = require('./blood');

const API = 'https://musicbrainz.org/ws/2/';
const USER_AGENT = 'Eclipse/0.2.0 (desktop music rating app)';
const GAP_MS = 1100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const queue = [];
let running = false;
let lastAt = 0;

function schedule(fn, priority) {
  return new Promise((resolve, reject) => {
    const job = { fn, resolve, reject };
    if (priority) queue.unshift(job);
    else queue.push(job);
    pump();
  });
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length) {
    const job = queue.shift();
    const wait = lastAt + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt = Date.now();
    try { job.resolve(await job.fn()); } catch (err) { job.reject(err); }
  }
  running = false;
}

async function get(path, params, priority = false) {
  const url = `${API}${path}?${new URLSearchParams({ ...params, fmt: 'json' })}`;
  for (let attempt = 0; ; attempt++) {
    const res = await schedule(() => fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    }), priority);
    // 503 means "slow down / busy"; back off and try again a few times.
    if (res.status === 503 && attempt < 4) { await sleep(1500 * (attempt + 1)); continue; }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`MusicBrainz returned HTTP ${res.status}`);
    return res.json();
  }
}

const coverUrl = (mbid) => `https://coverartarchive.org/release-group/${mbid}/front-250`;

/**
 * Search albums and EPs, singles, or all three (`kind`). Re-ranked so the
 * canonical release beats bootlegs and namesakes. In "all", a single ranks a
 * little below an album that matches as well, so album searches stay on top.
 */
async function searchAlbums(query, kind = 'album') {
  const ask = blood.call('mb.searchFor', query, kind);
  return ask ? blood.call('mb.search', await get('release-group/', { query: ask, limit: '30' }, true), kind) : [];
}

/**
 * Search released songs by name ("song artist" works): [{ title, artist, ms,
 * album, year }], one row per song and artist, with the earliest official
 * album it's on.
 */
async function searchSongs(query) {
  const ask = blood.call('mb.songsFor', query);
  return ask ? blood.call('mb.songs', await get('recording/', { query: ask, limit: '60' }, true), query) : [];
}

/** Full details for one release group, with curated genres (artist genres as a fallback). */
async function lookupAlbum(mbid, priority = false) {
  const rg = await get(`release-group/${encodeURIComponent(mbid)}`, { inc: 'genres tags artist-credits' }, priority);
  return rg ? blood.call('mb.album', rg) : null;
}

/** An album's title or an artist's name as the library keys it. */
const normalize = (s) => blood.say('normalize', s || '');
// Store names often end in " - Single" or " - EP"; MusicBrainz titles don't.
const stripKind = (s) => blood.say('stripKind', s || '');

/**
 * Find an album (or single, or EP) by artist and title. `kind` ('album',
 * 'single' or 'ep') says which to prefer when titles tie, such as a single
 * named after its album. Returns null when nothing matches confidently.
 */
async function findAlbum(artist, title, priority = false, kind = 'album') {
  if (!artist || !title) return null;
  const body = await get('release-group/', { query: blood.call('mb.findFor', artist, title), limit: '8' }, priority);
  const id = blood.call('mb.find', body, artist, title, kind);
  return id ? lookupAlbum(id, priority) : null;
}

/** A song's single: the artist's official Single named like it, the most released then the earliest. */
async function findSingle(artist, song, priority = true) {
  const body = await get('release-group/', { query: blood.call('mb.singleFor', artist, song), limit: '25' }, priority);
  return blood.call('mb.single', body, artist, song);
}

/**
 * A song's single and the album it's on, by artist and song title, or null
 * for either. `albumHint`, the album a streaming service says the song is
 * from, is matched by name; without it, the album most of the song's
 * editions are on.
 */
async function findSong(artist, song, albumHint = '', priority = true) {
  if (!artist || !song) return { single: null, album: null };
  const findTheAlbum = async () => {
    if (albumHint) {
      const byName = await findAlbum(artist, albumHint, priority);
      if (byName) return byName;
    }
    const body = await get('recording/', { query: blood.call('mb.recordingFor', artist, song), limit: '50' }, priority);
    const id = blood.call('mb.albumOf', body, song, artist);
    return id ? lookupAlbum(id, priority) : null;
  };
  const [single, album] = await Promise.all([findSingle(artist, song, priority), findTheAlbum()]);
  // A single named after its album, found twice.
  return { single, album: album && single && album.mbid === single.mbid ? null : album };
}

/** A song's single and album from a MusicBrainz recording id: { song, artist, single, album }. */
async function recordingSong(mbid, priority = true) {
  const rec = await get(`recording/${encodeURIComponent(mbid)}`, { inc: 'artist-credits' }, priority);
  if (!rec) return null;
  // The same song is usually a separate recording on its single and its album, so search by name.
  const artist = blood.call('mb.artistName', rec['artist-credit']);
  return { song: rec.title, artist, ...(await findSong(artist, rec.title, '', priority)) };
}

/**
 * An artist's genres, for a song MusicBrainz doesn't list (an unreleased
 * single). A credit of several acts ("A & B", "A feat. B") falls back to the
 * first. Returns [] when the artist isn't on MusicBrainz or has no genres.
 */
async function artistGenres(name, priority = false) {
  for (const who of blood.call('mb.artistNames', String(name || ''))) {
    const id = blood.call('mb.artist', await get('artist/', { query: blood.call('mb.artistFor', who), limit: '5' }, priority), who);
    if (!id) continue;
    const artist = await get(`artist/${encodeURIComponent(id)}`, { inc: 'genres tags' }, priority);
    return artist ? blood.call('mb.genres', artist.genres && artist.genres.length ? artist.genres : artist.tags, 0.6) : [];
  }
  return [];
}

/**
 * What MusicBrainz links to a web page, such as a release's Bandcamp page:
 * { releaseGroup, release, recording } ids, each '' when none.
 */
async function urlLinks(url, priority = true) {
  return blood.call('mb.page', await get('url', { resource: url, inc: 'release-group-rels release-rels recording-rels' }, priority));
}

/**
 * The pages MusicBrainz links an album's releases to: where it streams
 * (Spotify, Apple Music, Deezer, YouTube Music) and where it's sold. One
 * request for all the album's editions, the original first.
 */
async function streamingLinks(mbid, priority = true) {
  return blood.call('mb.streaming', await get('release', { 'release-group': mbid, inc: 'url-rels', limit: '50' }, priority));
}

/** The release group of a MusicBrainz release id. */
async function releaseGroupOf(mbid, priority = true) {
  const rel = await get(`release/${encodeURIComponent(mbid)}`, { inc: 'release-groups' }, priority);
  return (rel && rel['release-group'] && rel['release-group'].id) || null;
}

/**
 * The releases (editions) of a release group that have front artwork on the
 * Cover Art Archive, oldest first. Used by the cover picker.
 */
async function releaseCovers(mbid, priority = true) {
  return blood.call('mb.covers', await get('release', { 'release-group': mbid, inc: 'media', limit: '100' }, priority));
}

/**
 * The track list of an album's original edition: the earliest official
 * release of the release group. Returns { release, date, tracks: [{ n, title,
 * ms }] }, or null when MusicBrainz lists no tracks.
 */
async function trackList(mbid, priority = false) {
  const fetchAll = async (status) => {
    const out = [];
    for (let offset = 0; offset < 100; offset += 25) {
      const params = { 'release-group': mbid, inc: 'recordings media', limit: '25', offset: String(offset) };
      if (status) params.status = status;
      const body = await get('release', params, priority);
      out.push(...((body && body.releases) || []));
      if (!body || offset + 25 >= (Number(body['release-count']) || 0)) break;
    }
    return out;
  };
  let releases = await fetchAll('official');
  if (!releases.length) releases = await fetchAll('');
  return blood.call('mb.tracks', releases);
}

module.exports = { searchAlbums, searchSongs, lookupAlbum, findAlbum, findSong, findSingle, recordingSong, artistGenres, releaseGroupOf, urlLinks, streamingLinks, stripKind, releaseCovers, trackList, normalize, coverUrl };
