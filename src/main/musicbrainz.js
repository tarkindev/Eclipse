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

/** Search albums and EPs. Re-ranked so the canonical release beats bootlegs and namesakes. */
async function searchAlbums(query) {
  const q = String(query || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  const escaped = q.replace(/([+\-!(){}[\]^"~*?:\\/]|&&|\|\|)/g, '\\$1');
  const body = await get('release-group/', {
    query: `(${escaped}) AND (primarytype:album OR primarytype:ep)`,
    limit: '30',
  }, true);
  const groups = (body && body['release-groups']) || [];
  return groups
    .filter((rg) => {
      const releases = rg.releases || [];
      return !(releases.length && releases.every((r) => r.status === 'Bootleg'));
    })
    .map((rg) => ({ rg, rank: (rg.score || 0) + 14 * Math.log10(1 + (rg.count || 0)) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 12)
    .map(({ rg }) => toAlbum(rg));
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

/** Find an album by artist and title. Returns null when nothing matches confidently. */
async function findAlbum(artist, title, priority = false) {
  if (!artist || !title) return null;
  const cleanTitle = String(title).replace(/\s*[([].*?(deluxe|remaster|edition|expanded|anniversary|bonus).*?[)\]]/gi, '');
  const body = await get('release-group/', {
    query: `releasegroup:${quote(cleanTitle)} AND artist:${quote(artist)}`,
    limit: '8',
  }, priority);
  const groups = (body && body['release-groups']) || [];
  const wantTitle = normalize(cleanTitle);
  const wantArtist = normalize(artist);
  const scored = groups.map((rg) => {
    let s = rg.score || 0;
    if (normalize(rg.title) === wantTitle) s += 30;
    if (normalize(artistName(rg['artist-credit'])) === wantArtist) s += 20;
    if (rg['primary-type'] === 'Album') s += 8;
    if ((rg['secondary-types'] || []).length) s -= 10;
    s += 6 * Math.log10(1 + (rg.count || 0));
    return { rg, s };
  }).sort((a, b) => b.s - a.s);
  const best = scored[0];
  if (!best || best.s < 110) return null;
  return lookupAlbum(best.rg.id, priority);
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

module.exports = { searchAlbums, lookupAlbum, findAlbum, releaseCovers, normalize, coverUrl, toGenres };
