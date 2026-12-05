'use strict';

// Album covers.
//   - Automatic covers come from a provider you choose (Cover Art Archive,
//     Apple Music or Deezer). When it has none, the others are tried in turn.
//   - The cover picker searches any provider, or takes a cover you add
//     yourself: an image link, or an image file you choose, paste or drop.
// Image files are copied into a `covers` folder next to the library and
// served to the window on the eclipse-cover: scheme. They're named by their
// content hash, so two albums may share one file and an unused file is swept
// away rather than deleted when a cover changes.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mb = require('./musicbrainz');

const USER_AGENT = 'Eclipse/0.2.0 (desktop music rating app)';

const PROVIDERS = { caa: 'Cover Art Archive', itunes: 'Apple Music', deezer: 'Deezer' };
const PROVIDER_IDS = Object.keys(PROVIDERS);

const LOCAL_SCHEME = 'eclipse-cover';
const LOCAL_PREFIX = `${LOCAL_SCHEME}://local/`;
const LOCAL_NAME = /^[0-9a-f]{24}\.(jpg|png|webp)$/;
const LOCAL_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX_LOCAL_BYTES = 12 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Polite pacing: one queue per provider. The picker's searches jump ahead of
// the background cover finder. Apple allows roughly 20 searches a minute.
// ---------------------------------------------------------------------------
const GAP_MS = { caa: 1000, itunes: 3200, deezer: 250 };
const queues = Object.fromEntries(PROVIDER_IDS.map((p) => [p, { jobs: [], running: false, lastAt: 0 }]));

function paced(provider, fn, priority) {
  const q = queues[provider];
  return new Promise((resolve, reject) => {
    const job = { fn, resolve, reject };
    if (priority) q.jobs.unshift(job); else q.jobs.push(job);
    pump(provider);
  });
}

async function pump(provider) {
  const q = queues[provider];
  if (q.running) return;
  q.running = true;
  while (q.jobs.length) {
    const job = q.jobs.shift();
    const wait = q.lastAt + GAP_MS[provider] - Date.now();
    if (wait > 0) await sleep(wait);
    q.lastAt = Date.now();
    try { job.resolve(await job.fn()); } catch (err) { job.reject(err); }
  }
  q.running = false;
}

async function getJSON(provider, url, priority) {
  const res = await paced(provider, () => fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  }), priority);
  if (res.status === 403 || res.status === 429) throw new Error(`${PROVIDERS[provider]} asked Eclipse to slow down`);
  if (!res.ok) throw new Error(`${PROVIDERS[provider]} returned HTTP ${res.status}`);
  const body = await res.json();
  // Deezer reports errors (including its quota) inside a 200 response.
  if (body && body.error) throw new Error(`${PROVIDERS[provider]}: ${body.error.message || 'error'}`);
  return body;
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------
const year = (s) => parseInt(String(s || '').slice(0, 4), 10) || null;
const itunesSize = (url, px) => String(url).replace(/\/\d+x\d+bb\.(jpg|png)$/, `/${px}x${px}bb.jpg`);
const stripKind = (s) => String(s || '').replace(/\s+-\s+(single|ep)$/i, '');
const plainQuery = (album) => `${album.artist || ''} ${album.title || ''}`.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);

/** Which provider an image link comes from, or '' for anything else. */
function providerOf(url) {
  const s = String(url || '');
  if (/^https:\/\/coverartarchive\.org\//i.test(s)) return 'caa';
  if (/^https:\/\/[a-z0-9-]+\.mzstatic\.com\//i.test(s)) return 'itunes';
  if (/^https:\/\/[a-z0-9-]+\.dzcdn\.net\//i.test(s)) return 'deezer';
  return '';
}

async function searchItunes(album, query, priority) {
  const term = (query || plainQuery(album)).slice(0, 200);
  if (!term) return [];
  const body = await getJSON('itunes', `https://itunes.apple.com/search?${new URLSearchParams({ term, entity: 'album', limit: '24' })}`, priority);
  return ((body && body.results) || [])
    .filter((r) => r.artworkUrl100)
    .map((r) => ({
      provider: 'itunes',
      title: stripKind(r.collectionName),
      artist: r.artistName || '',
      label: stripKind(r.collectionName),
      sub: [r.artistName, year(r.releaseDate)].filter(Boolean).join(' · '),
      image: itunesSize(r.artworkUrl100, 600),
      thumb: itunesSize(r.artworkUrl100, 250),
    }));
}

async function searchDeezer(album, query, priority) {
  const url = (q) => `https://api.deezer.com/search/album?${new URLSearchParams({ q, limit: '24' })}`;
  const quoted = (s) => `"${String(s || '').replace(/"/g, ' ').trim()}"`;
  let body = null;
  if (!query && album.artist && album.title) body = await getJSON('deezer', url(`artist:${quoted(album.artist)} album:${quoted(album.title)}`), priority);
  if (!body || !(body.data || []).length) {
    const q = query || plainQuery(album);
    if (!q) return [];
    body = await getJSON('deezer', url(q), priority);
  }
  return ((body && body.data) || [])
    // Albums without artwork have an empty md5_image and a placeholder link.
    .filter((d) => d.md5_image && d.cover_big)
    .map((d) => ({
      provider: 'deezer',
      title: d.title || '',
      artist: (d.artist && d.artist.name) || '',
      label: d.title || '',
      sub: [d.artist && d.artist.name, d.record_type && d.record_type !== 'album' ? d.record_type.toUpperCase() : ''].filter(Boolean).join(' · '),
      image: d.cover_big,
      thumb: d.cover_medium || d.cover_big,
    }));
}

/** Every edition of the album with artwork on the Cover Art Archive. */
async function searchCaa(album, priority) {
  if (!album.mbid) return [];
  const releases = await mb.releaseCovers(album.mbid, priority);
  return releases.slice(0, 100).map((r) => ({
    provider: 'caa',
    title: r.title,
    artist: album.artist || '',
    label: [year(r.date), r.country && r.country !== 'XW' ? r.country : 'Worldwide'].filter(Boolean).join(' · '),
    sub: [r.formats.join(' + '), r.disambiguation].filter(Boolean).join(' · ') || r.title,
    image: `https://coverartarchive.org/release/${r.id}/front-500`,
    thumb: `https://coverartarchive.org/release/${r.id}/front-250`,
  }));
}

/**
 * Covers for the picker. `query` replaces the artist-and-title search on
 * Apple Music and Deezer; the Cover Art Archive lists the album's editions.
 */
async function search(provider, album, query = '') {
  const a = album || {};
  const q = String(query || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (provider === 'caa') {
    if (!a.mbid) return { results: [], note: 'This album isn’t matched on MusicBrainz, so its editions can’t be listed. Try Apple Music or Deezer, or Re-tag the album first.' };
    return { results: await searchCaa(a, true) };
  }
  if (provider === 'itunes') return { results: await searchItunes(a, q, true) };
  if (provider === 'deezer') return { results: await searchDeezer(a, q, true) };
  throw new Error('Unknown cover provider');
}

// ---------------------------------------------------------------------------
// Automatic covers
// ---------------------------------------------------------------------------
const same = (x, y) => mb.normalize(x) && mb.normalize(x) === mb.normalize(y);
const matches = (album) => (r) => same(album.title, r.title) && same(album.artist, r.artist);

const AUTO = {
  async caa(album) {
    if (!album.mbid) return '';
    const url = mb.coverUrl(album.mbid);
    // The archive redirects to the image when there is one and answers 404 when not.
    const res = await paced('caa', () => fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(15_000),
    }));
    if (res.status === 404) return '';
    if (res.status >= 200 && res.status < 400) return url;
    throw new Error(`Cover Art Archive returned HTTP ${res.status}`);
  },
  async itunes(album) {
    const hit = (await searchItunes(album, '', false)).find(matches(album));
    return hit ? hit.image : '';
  },
  async deezer(album) {
    const hit = (await searchDeezer(album, '', false)).find(matches(album));
    return hit ? hit.image : '';
  },
};

/**
 * The automatic cover for an album: the preferred provider first, then the
 * others. Returns { image, by } (empty when no provider has one). Throws when
 * a provider couldn't be asked, so the album is tried again later instead of
 * settling for a fallback.
 */
async function autoCover(album, preferred) {
  const first = PROVIDERS[preferred] ? preferred : 'caa';
  for (const p of [first, ...PROVIDER_IDS.filter((x) => x !== first)]) {
    const image = await AUTO[p](album);
    if (image) return { image, by: p };
  }
  return { image: '', by: '' };
}

/** Larger versions of a cover for share cards, best first, ending with the link itself. */
function largerVersions(url) {
  const caa = /^(https:\/\/coverartarchive\.org\/(?:release-group|release)\/[0-9a-f-]{36}\/front)(?:-\d+)?$/i.exec(url);
  if (caa) return [`${caa[1]}-1200`, `${caa[1]}-500`, url];
  if (providerOf(url) === 'itunes' && /\/\d+x\d+bb\.jpg$/.test(url)) return [itunesSize(url, 1200), url];
  if (providerOf(url) === 'deezer' && /\/\d+x\d+-[^/]+\.jpg$/.test(url)) return [url.replace(/\/\d+x\d+-/, '/1000x1000-'), url];
  return [url];
}

// ---------------------------------------------------------------------------
// Covers you add yourself
// ---------------------------------------------------------------------------
const isLocal = (url) => String(url || '').startsWith(LOCAL_PREFIX);

/** The file behind an eclipse-cover: link, or null when it isn't one of ours. */
function localPath(dir, url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return null; }
  if (u.protocol !== `${LOCAL_SCHEME}:` || u.hostname !== 'local') return null;
  const name = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return LOCAL_NAME.test(name) ? path.join(dir, name) : null;
}

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}

/** Save an image (a data: URL from the window) into the covers folder. Returns its eclipse-cover: link. */
function saveLocal(dir, dataUrl) {
  const m = /^data:image\/(?:jpeg|png|webp);base64,/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Expected a JPEG, PNG or WebP image');
  const buf = Buffer.from(dataUrl.slice(m[0].length), 'base64');
  if (!buf.length) throw new Error('The image is empty');
  if (buf.length > MAX_LOCAL_BYTES) throw new Error('The image is too large');
  const ext = sniff(buf);
  if (!ext) throw new Error('Expected a JPEG, PNG or WebP image');
  const name = `${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24)}.${ext}`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  }
  return `${LOCAL_PREFIX}${name}`;
}

/** A saved cover as { type, data }, or null. */
function readLocal(dir, url) {
  const file = localPath(dir, url);
  if (!file) return null;
  try {
    return { type: LOCAL_TYPES[path.extname(file).slice(1)], data: fs.readFileSync(file) };
  } catch {
    return null;
  }
}

/** Delete saved covers no album uses any more. */
function sweep(dir, inUse) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (!LOCAL_NAME.test(name) || inUse.has(`${LOCAL_PREFIX}${name}`)) continue;
    try { fs.unlinkSync(path.join(dir, name)); } catch { /* in use or gone */ }
  }
}

module.exports = {
  PROVIDERS, PROVIDER_IDS, LOCAL_SCHEME, LOCAL_TYPES,
  providerOf, search, autoCover, largerVersions, getJSON,
  isLocal, localPath, saveLocal, readLocal, sweep,
};
