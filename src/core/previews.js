'use strict';

// Song previews for Wrapped: the 30-second clips Apple Music and Deezer
// publish for every track. A slide asks for a song (or for any track of an
// album); the clip is found, checked to be that song by that artist,
// downloaded here and handed to the window as bytes, so the page itself never
// talks to the network.

const covers = require('./covers');
const { nameKey, trackKey, compatible } = require('./listening');

const MAX_BYTES = 6 * 1024 * 1024;
const FOUND_TTL = { itunes: 7 * 24 * 3600e3, deezer: 20 * 60e3 }; // Deezer's links expire
const MISS_TTL = 30 * 60e3;
const KEEP_AUDIO = 8;

const HOSTS = [/^audio-ssl\.itunes\.apple\.com$/i, /^[a-z0-9-]+\.dzcdn\.net$/i];
const stripKind = (s) => String(s || '').replace(/\s+-\s+(single|ep)$/i, '');
const term = (...parts) => parts.filter(Boolean).join(' ').replace(/[\r\n\t"]+/g, ' ').trim().slice(0, 200);

/** The same album, give or take "(Deluxe)" and the like. */
function sameAlbum(a, b) {
  const x = nameKey(stripKind(a)); const y = nameKey(stripKind(b));
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)));
}

const sameArtist = (a, b) => compatible(nameKey(a), nameKey(b));

/** Rows from either service in one shape. */
async function itunesSongs(q, priority) {
  const body = await covers.getJSON('itunes', `https://itunes.apple.com/search?${new URLSearchParams({ term: q, media: 'music', entity: 'song', limit: '50' })}`, priority);
  return ((body && body.results) || []).filter((r) => r.previewUrl && r.trackName).map((r) => ({
    source: 'itunes', url: r.previewUrl, title: r.trackName, artist: r.artistName || '', album: stripKind(r.collectionName),
    disc: r.discNumber || 1, n: r.trackNumber || 0,
  }));
}

async function deezerSongs(q, priority) {
  const body = await covers.getJSON('deezer', `https://api.deezer.com/search?${new URLSearchParams({ q, limit: '50' })}`, priority);
  return ((body && body.data) || []).filter((d) => d.preview && d.title).map((d) => ({
    source: 'deezer', url: d.preview, title: d.title, artist: (d.artist && d.artist.name) || '', album: (d.album && d.album.title) || '',
    disc: d.disk_number || 1, n: d.track_position || 0,
  }));
}

const SERVICES = [itunesSongs, deezerSongs];

/**
 * The previews that match one song, best first. `want` is { artist, album,
 * track }; with no track, any track of the album will do, the earliest on it
 * first. A song has to be by the same artist. Failing that, one with the same
 * title on an album of the same name is taken, which covers an album the
 * services file under another of the artist's names.
 */
async function search(want, priority) {
  let failed = null;
  const loose = [];
  for (const songs of SERVICES) {
    let rows;
    try {
      rows = await songs(term(want.artist, want.track || want.album), priority);
    } catch (err) {
      failed = err; // this service is unreachable or asked to slow down: try the other
      continue;
    }
    const byArtist = rows.filter((r) => sameArtist(want.artist, r.artist));
    if (want.track) {
      const key = trackKey(want.track);
      const hits = byArtist.filter((r) => trackKey(r.title) === key);
      // The album's own version first, then any other release of the same song.
      hits.sort((a, b) => Number(sameAlbum(b.album, want.album)) - Number(sameAlbum(a.album, want.album)));
      if (hits.length) return hits;
      loose.push(...rows.filter((r) => trackKey(r.title) === key && nameKey(r.album) && nameKey(r.album) === nameKey(want.album)));
    } else {
      // A full song before an intro, interlude or skit.
      const aside = (r) => Number(/\b(intro|interlude|outro|skit)\b/i.test(r.title));
      const hits = byArtist.filter((r) => sameAlbum(r.album, want.album)).sort((a, b) => aside(a) - aside(b) || a.disc - b.disc || a.n - b.n);
      if (hits.length) return hits;
    }
  }
  if (loose.length) return loose;
  if (failed) throw failed;
  return [];
}

const found = new Map();  // what was asked -> { at, rows }
const asking = new Map(); // what was asked -> the search in progress
const audio = new Map();  // preview link -> its bytes, most recent last

function allowed(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

async function download(url) {
  if (audio.has(url)) { const bytes = audio.get(url); audio.delete(url); audio.set(url, bytes); return bytes; }
  if (!allowed(url)) throw new Error('That preview isn’t from Apple Music or Deezer.');
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`The preview returned HTTP ${res.status}`);
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error('The preview is too large.');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('The preview is empty or too large.');
  audio.set(url, bytes);
  while (audio.size > KEEP_AUDIO) audio.delete(audio.keys().next().value);
  return bytes;
}

/**
 * Find a song's preview and fetch it. `warm` looks it up ahead of time, behind
 * anything that's wanted now; `findOnly` stops once it's found, without
 * downloading. `avoid` holds songs (as trackKey) to pass over when any track
 * of the album will do.
 * @returns {Promise<{ title: string, artist: string, album: string, source: string, data: Uint8Array | null } | null>}
 */
async function get(want, { warm = false, findOnly = false, avoid = null } = {}) {
  const artist = String((want && want.artist) || '').trim();
  const album = String((want && want.album) || '').trim();
  const track = String((want && want.track) || '').trim();
  if (!artist || !(album || track)) return null;
  const key = `${nameKey(artist)}|${nameKey(album)}|${track ? trackKey(track) : ''}`;

  let entry = found.get(key);
  if (entry && Date.now() - entry.at > (entry.rows.length ? FOUND_TTL[entry.rows[0].source] : MISS_TTL)) entry = null;
  if (!entry) {
    if (!asking.has(key)) {
      asking.set(key, search({ artist, album, track }, !warm)
        .then((rows) => { found.set(key, { at: Date.now(), rows }); return rows; })
        .finally(() => asking.delete(key)));
    }
    entry = { rows: await asking.get(key) };
  }
  const hit = entry.rows.find((r) => track || !avoid || !avoid.has(trackKey(r.title)));
  if (!hit) return null;
  let data = null;
  if (!findOnly) try {
    data = await download(hit.url);
  } catch (err) {
    found.delete(key); // a link that stopped working is looked up afresh next time
    throw err;
  }
  return { title: hit.title, artist: hit.artist, album: hit.album, source: hit.source, data };
}

module.exports = { get, search, sameAlbum };
