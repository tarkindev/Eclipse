'use strict';

// Song previews for Wrapped: the 30-second clips Apple Music and Deezer
// publish for every track. A slide asks for a song (or for any track of an
// album); the clip is found, checked to be that song by that artist,
// downloaded here and handed to the window as bytes, so the page itself never
// talks to the network.

const covers = require('./covers');
const blood = require('./blood');
const { trackKey } = require('./listening');

const MAX_BYTES = 6 * 1024 * 1024;
const FOUND_TTL = { itunes: 7 * 24 * 3600e3, deezer: 20 * 60e3 }; // Deezer's links expire
const MISS_TTL = 30 * 60e3;
const KEEP_AUDIO = 8;

const SERVICES = {
  itunes: (term) => `https://itunes.apple.com/search?${new URLSearchParams({ term, media: 'music', entity: 'song', limit: '50' })}`,
  deezer: (q) => `https://api.deezer.com/search?${new URLSearchParams({ q, limit: '50' })}`,
};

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
  const words = blood.call('preview.words', want);
  for (const [service, address] of Object.entries(SERVICES)) {
    let body;
    try {
      body = await covers.getJSON(service, address(words), priority);
    } catch (err) {
      failed = err; // this service is unreachable or asked to slow down: try the other
      continue;
    }
    const rows = blood.call('preview.found', service, body, want);
    if (rows.hits.length) return rows.hits;
    loose.push(...rows.loose);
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
    return u.protocol === 'https:' && blood.call('preview.host', u.hostname);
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
  const key = blood.call('preview.key', { artist, album, track });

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

module.exports = { get, search };
