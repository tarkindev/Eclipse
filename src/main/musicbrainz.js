'use strict';

// MusicBrainz client (https://musicbrainz.org/doc/MusicBrainz_API).
// No key needed. MusicBrainz asks for at most one request per second and a
// descriptive User-Agent, so every request goes through one paced queue.
// Interactive requests (search, rating what's playing) jump ahead of the
// background genre tagger.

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

// Free-form tags carry noise; curated genres don't, but fall back to tags.
const TAG_NOISE = /^(seen live|favou?rites?|albums? i own|owned|vinyl|cd|my |to listen|check out|awesome|good|best|beautiful|male vocalists?|female vocalists?|\d{2,4}s$|\d{4}$|british|american|english|uk|usa|us|canadian|australian|german|french|japanese|swedish|irish|scottish)/i;

function toGenres(list, scale = 1) {
  const items = (Array.isArray(list) ? list : [])
    .filter((t) => t && t.name && (t.count || 0) > 0 && !TAG_NOISE.test(t.name.trim()))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const max = items.length ? items[0].count : 1;
  return items.map((t) => ({ name: t.name.trim().toLowerCase(), w: Math.round((t.count / max) * scale * 100) / 100 }));
}

function artistName(credit) {
  return (Array.isArray(credit) ? credit : []).map((c) => (c.name || '') + (c.joinphrase || '')).join('').trim();
}

const coverUrl = (mbid) => `https://coverartarchive.org/release-group/${mbid}/front-250`;

function toAlbum(rg) {
  return {
    mbid: rg.id,
    title: rg.title || '',
    artist: artistName(rg['artist-credit']),
    year: parseInt(String(rg['first-release-date'] || '').slice(0, 4), 10) || null,
    type: [rg['primary-type'], ...(rg['secondary-types'] || [])].filter(Boolean).join(' · '),
    image: coverUrl(rg.id),
    genres: toGenres(rg.genres && rg.genres.length ? rg.genres : rg.tags),
  };
}

const quote = (s) => `"${String(s).replace(/["\\]/g, ' ').trim()}"`;

// What each search kind looks for. Albums includes EPs, as it always has.
const KINDS = {
  album: '(primarytype:album OR primarytype:ep)',
  single: 'primarytype:single',
  all: '(primarytype:album OR primarytype:ep OR primarytype:single)',
};

/**
 * Search albums and EPs, singles, or all three (`kind`). Re-ranked so the
 * canonical release beats bootlegs and namesakes. In "all", a single ranks a
 * little below an album that matches as well, so album searches stay on top.
 */
async function searchAlbums(query, kind = 'album') {
  const q = String(query || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  const escaped = q.replace(/([+\-!(){}[\]^"~*?:\\/]|&&|\|\|)/g, '\\$1');
  const body = await get('release-group/', {
    query: `(${escaped}) AND ${KINDS[kind] || KINDS.album}`,
    limit: '30',
  }, true);
  const groups = (body && body['release-groups']) || [];
  return groups
    .filter((rg) => {
      const releases = rg.releases || [];
      return !(releases.length && releases.every((r) => r.status === 'Bootleg'));
    })
    .map((rg) => ({
      rg,
      rank: (rg.score || 0) + 14 * Math.log10(1 + (rg.count || 0)) - (kind === 'all' && rg['primary-type'] === 'Single' ? 6 : 0),
    }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 12)
    .map(({ rg }) => toAlbum(rg));
}

/**
 * Search released songs by name ("song artist" works): [{ title, artist, ms,
 * album, year }]. A song has many recordings (live takes, remasters, every
 * compilation it's on), so they are folded into one row per song and artist:
 * the recording that matched best, with the earliest official album it's on.
 */
async function searchSongs(query) {
  const q = String(query || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  // Every word has to be in the song's title or its artist's name: a plain search only reads titles.
  const words = q.split(/\s+/).map((w) => w.replace(/([+\-!(){}[\]^"~*?:\\/]|&&|\|\|)/g, '\\$1')).filter(Boolean).slice(0, 12);
  // (One word alone is taken for a title: as an artist's name it would match everything they recorded.)
  const terms = words.length === 1 ? `recording:${words[0]}` : words.map((w) => `(recording:${w} OR artist:${w})`).join(' AND ');
  const body = await get('recording/', { query: terms, limit: '60' }, true);
  const want = normalize(q);
  const songs = new Map();
  for (const rec of (body && body.recordings) || []) {
    const artist = artistName(rec['artist-credit']);
    if (!rec.title || !artist || rec.video) continue;
    const official = (rec.releases || []).filter((r) => !r.status || r.status === 'Official');
    if ((rec.releases || []).length && !official.length) continue; // only on bootlegs
    const studio = official.filter((r) => { const rg = r['release-group'] || {}; return !(rg['secondary-types'] || []).length; });
    const first = (studio.length ? studio : official).slice().sort((a, b) => dateOf(a).localeCompare(dateOf(b)))[0] || null;
    const key = `${normalize(rec.title)}|${normalize(artist)}`;
    const row = {
      title: rec.title, artist, ms: Number(rec.length) || 0,
      album: first ? first.title || '' : '', year: first ? parseInt(String(first.date || '').slice(0, 4), 10) || null : null,
      score: (rec.score || 0) + (normalize(rec.title) === want ? 12 : 0), n: official.length, studio: studio.length > 0, date: first ? dateOf(first) : '9999',
    };
    const had = songs.get(key);
    if (!had) { songs.set(key, row); continue; }
    // One song: the earliest album it's on, the length of its most released recording, and all its releases.
    if (row.studio && (!had.studio || row.date < had.date)) Object.assign(had, { album: row.album, year: row.year, date: row.date, studio: true });
    if (row.ms && (!had.ms || row.n > had.top)) had.ms = row.ms;
    had.top = Math.max(had.top || had.n, row.n);
    had.score = Math.max(had.score, row.score);
    had.n += row.n;
  }
  // A song that came out on many releases is the one people mean, ahead of a namesake.
  const rank = (s) => s.score + 16 * Math.log10(1 + s.n) + (s.studio ? 4 : 0);
  return [...songs.values()].sort((a, b) => rank(b) - rank(a)).slice(0, 20).map(({ score, n, top, studio, date, ...song }) => song);
}

/** Full details for one release group, with curated genres (artist genres as a fallback). */
async function lookupAlbum(mbid, priority = false) {
  const rg = await get(`release-group/${encodeURIComponent(mbid)}`, { inc: 'genres tags artist-credits' }, priority);
  if (!rg) return null;
  const album = toAlbum(rg);
  if (!album.genres.length) {
    const artist = (rg['artist-credit'] || [])[0];
    const a = artist && artist.artist;
    if (a) album.genres = toGenres(a.genres && a.genres.length ? a.genres : a.tags, 0.6);
  }
  return album;
}

function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*[([].*?(deluxe|remaster|edition|expanded|anniversary|version|bonus).*?[)\]]/g, '')
    .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
}

// Store names often end in " - Single" or " - EP"; MusicBrainz titles don't.
const stripKind = (s) => String(s || '').replace(/\s+-\s+(single|ep)$/i, '');

/**
 * Find an album (or single, or EP) by artist and title. `kind` ('album',
 * 'single' or 'ep') says which to prefer when titles tie, such as a single
 * named after its album. Returns null when nothing matches confidently.
 */
async function findAlbum(artist, title, priority = false, kind = 'album') {
  if (!artist || !title) return null;
  const cleanTitle = stripKind(title).replace(/\s*[([].*?(deluxe|remaster|edition|expanded|anniversary|bonus).*?[)\]]/gi, '');
  const body = await get('release-group/', {
    query: `releasegroup:${quote(cleanTitle)} AND artist:${quote(artist)}`,
    limit: '8',
  }, priority);
  const groups = (body && body['release-groups']) || [];
  const wantTitle = normalize(cleanTitle);
  const wantArtist = normalize(artist);
  const wantType = { single: 'Single', ep: 'EP' }[kind] || 'Album';
  const scored = groups.map((rg) => {
    let s = rg.score || 0;
    if (normalize(rg.title) === wantTitle) s += 30;
    if (normalize(artistName(rg['artist-credit'])) === wantArtist) s += 20;
    if (rg['primary-type'] === wantType) s += 8;
    if ((rg['secondary-types'] || []).length) s -= 10;
    s += 6 * Math.log10(1 + (rg.count || 0));
    return { rg, s };
  }).sort((a, b) => b.s - a.s);
  const best = scored[0];
  if (!best || best.s < 110) return null;
  return lookupAlbum(best.rg.id, priority);
}

const dateOf = (r) => (r.date || '9999').padEnd(10, '~');

/**
 * The album a song is on, as a release group id, from MusicBrainz recordings
 * (each with its releases and their release groups), or ''. Only the
 * artist's own official studio albums and EPs count. The album most editions
 * of the song are on wins (the canonical one has many), then the earliest.
 */
function albumOf(recordings, song, artist) {
  const want = normalize(song);
  const wantArtist = normalize(artist);
  const groups = new Map(); // release group id -> { date, n }
  for (const rec of recordings) {
    if (normalize(rec.title) !== want) continue;
    for (const rel of rec.releases || []) {
      const rg = rel['release-group'];
      if (!rg || !rg.id || (rel.status && rel.status !== 'Official') || (rg['secondary-types'] || []).length) continue;
      if (rg['primary-type'] !== 'Album' && rg['primary-type'] !== 'EP') continue;
      if (normalize(artistName(rel['artist-credit'] || rec['artist-credit'])) !== wantArtist) continue;
      const g = groups.get(rg.id) || { id: rg.id, date: dateOf(rel), n: 0 };
      g.n += 1;
      if (dateOf(rel) < g.date) g.date = dateOf(rel);
      groups.set(rg.id, g);
    }
  }
  const best = [...groups.values()].sort((a, b) => b.n - a.n || a.date.localeCompare(b.date))[0];
  return best ? best.id : '';
}

/** A song's single: the artist's official Single named like it, the most released then the earliest. */
async function findSingle(artist, song, priority = true) {
  const body = await get('release-group/', {
    query: `releasegroup:${quote(song)} AND artist:${quote(artist)} AND primarytype:single`,
    limit: '25',
  }, priority);
  const want = normalize(song);
  const wantArtist = normalize(artist);
  const best = ((body && body['release-groups']) || [])
    .filter((rg) => rg['primary-type'] === 'Single' && !(rg['secondary-types'] || []).length
      && normalize(rg.title) === want && normalize(artistName(rg['artist-credit'])) === wantArtist
      && !(rg.releases || []).every((r) => r.status && r.status !== 'Official'))
    .sort((a, b) => (b.count || 0) - (a.count || 0) || dateOf({ date: a['first-release-date'] }).localeCompare(dateOf({ date: b['first-release-date'] })))[0];
  return best ? toAlbum(best) : null;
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
    const body = await get('recording/', {
      // status:official leaves out the many live bootlegs of a popular song. (Excluding
      // live or compilation releases here would drop the studio recording too: a
      // recording matches with all its releases.)
      query: `recording:${quote(song)} AND artist:${quote(artist)} AND (primarytype:album OR primarytype:ep) AND status:official`,
      limit: '50',
    }, priority);
    const id = albumOf((body && body.recordings) || [], song, artist);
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
  const artist = artistName(rec['artist-credit']);
  return { song: rec.title, artist, ...(await findSong(artist, rec.title, '', priority)) };
}

/**
 * An artist's genres, for a song MusicBrainz doesn't list (an unreleased
 * single). A credit of several acts ("A & B", "A feat. B") falls back to the
 * first. Returns [] when the artist isn't on MusicBrainz or has no genres.
 */
async function artistGenres(name, priority = false) {
  const full = String(name || '').trim();
  const lead = full.split(/\s+[([]?(?:feat\.?|ft\.?|featuring)\s+|\s*,\s+|\s+(?:&|x|×)\s+/i)[0].trim();
  for (const who of [...new Set([full, lead])].filter(Boolean)) {
    const body = await get('artist/', { query: `artist:${quote(who)}`, limit: '5' }, priority);
    const want = normalize(who);
    const hit = ((body && body.artists) || []).find((a) => (a.score || 0) >= 85 && normalize(a.name) === want);
    if (!hit) continue;
    const artist = await get(`artist/${encodeURIComponent(hit.id)}`, { inc: 'genres tags' }, priority);
    return artist ? toGenres(artist.genres && artist.genres.length ? artist.genres : artist.tags, 0.6) : [];
  }
  return [];
}

/**
 * What MusicBrainz links to a web page, such as a release's Bandcamp page:
 * { releaseGroup, release, recording } ids, each '' when none.
 */
async function urlLinks(url, priority = true) {
  const body = await get('url', { resource: url, inc: 'release-group-rels release-rels recording-rels' }, priority);
  const rels = (body && body.relations) || [];
  const first = (kind) => ((rels.find((r) => r[kind] && r[kind].id) || {})[kind] || {}).id || '';
  return { releaseGroup: first('release_group'), release: first('release'), recording: first('recording') };
}

/**
 * The pages MusicBrainz links an album's releases to: where it streams
 * (Spotify, Apple Music, Deezer, YouTube Music) and where it's sold. One
 * request for all the album's editions, the original first.
 */
async function streamingLinks(mbid, priority = true) {
  const body = await get('release', { 'release-group': mbid, inc: 'url-rels', limit: '50' }, priority);
  const releases = ((body && body.releases) || []).slice().sort((x, y) => String(x.date || '9999').localeCompare(String(y.date || '9999')));
  const out = [];
  for (const r of releases) for (const rel of r.relations || []) if (rel.url && rel.url.resource && !out.includes(rel.url.resource)) out.push(rel.url.resource);
  return out;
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
  const body = await get('release', { 'release-group': mbid, inc: 'media', limit: '100' }, priority);
  return ((body && body.releases) || [])
    .filter((r) => r['cover-art-archive'] && r['cover-art-archive'].front && !r['cover-art-archive'].darkened)
    .map((r) => ({
      id: r.id,
      title: r.title || '',
      date: r.date || '',
      country: r.country || '',
      disambiguation: r.disambiguation || '',
      formats: [...new Set((r.media || []).map((m) => m.format).filter(Boolean))],
    }))
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
}

const VIDEO_MEDIUM = /dvd|blu-?ray|vhs|video|laserdisc/i;

/**
 * The track list of an album's original edition: the earliest official
 * release of the release group. When several came out that day, the most
 * common track count wins (the standard edition, not the deluxe one).
 * Returns { release, date, tracks: [{ n, title, ms }] }, or null when
 * MusicBrainz lists no tracks.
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
  const editions = releases.map((r) => {
    const media = (r.media || []).filter((m) => (m.tracks || []).length);
    const audio = media.filter((m) => !VIDEO_MEDIUM.test(m.format || ''));
    const tracks = (audio.length ? audio : media).flatMap((m) => m.tracks).map((t, i) => ({
      n: i + 1,
      title: String(t.title || (t.recording && t.recording.title) || '').trim().slice(0, 300),
      ms: Number(t.length) || Number(t.recording && t.recording.length) || 0,
    })).filter((t) => t.title);
    return { release: r.id, date: r.date || '', tracks };
  }).filter((e) => e.tracks.length);
  if (!editions.length) return null;
  // "2018" sorts after "2018-08-03": a full date is the better evidence of what came first.
  const stamp = (e) => (e.date || '9999').padEnd(10, '~');
  const first = editions.reduce((a, b) => (stamp(b) < stamp(a) ? b : a));
  const sameDay = editions.filter((e) => stamp(e) === stamp(first));
  const counts = new Map();
  for (const e of sameDay) counts.set(e.tracks.length, (counts.get(e.tracks.length) || 0) + 1);
  const [length] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return sameDay.find((e) => e.tracks.length === length);
}

module.exports = { searchAlbums, searchSongs, lookupAlbum, findAlbum, findSong, findSingle, recordingSong, artistGenres, releaseGroupOf, urlLinks, streamingLinks, stripKind, releaseCovers, trackList, normalize, coverUrl, toGenres };
