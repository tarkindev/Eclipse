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

const host = require('./host');
const blood = require('./blood');
const mb = require('./musicbrainz');

const USER_AGENT = 'Eclipse/0.2.0 (desktop music rating app)';

const PROVIDERS = { caa: 'Cover Art Archive', itunes: 'Apple Music', deezer: 'Deezer' };
const PROVIDER_IDS = Object.keys(PROVIDERS);

const LOCAL_SCHEME = 'eclipse-cover';
const LOCAL_PREFIX = `${LOCAL_SCHEME}://local/`;
const LOCAL_DIR = 'covers'; // where they're kept in Eclipse's data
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
/** Which provider an image link comes from, or '' for anything else. */
const providerOf = (url) => blood.call('lib.provider', String(url || ''));

const ASK = {
  itunes: (term) => `https://itunes.apple.com/search?${new URLSearchParams({ term, entity: 'album', limit: '24' })}`,
  deezer: (q) => `https://api.deezer.com/search/album?${new URLSearchParams({ q, limit: '24' })}`,
};

/** Albums with artwork on Apple Music or Deezer. A search that finds nothing is followed by a looser one, when there is one. */
async function searchStore(provider, album, query, priority) {
  let body = null;
  for (const q of blood.call('cover.asks', provider, album, query)) {
    body = await getJSON(provider, ASK[provider](q), priority);
    if (body && ((body.results || body.data || []).length)) break;
  }
  return blood.call('cover.found', provider, body);
}

/** Every edition of the album with artwork on the Cover Art Archive. */
async function searchCaa(album, priority) {
  if (!album.mbid) return [];
  return blood.call('cover.found', 'caa', await mb.releaseCovers(album.mbid, priority), album);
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
  if (ASK[provider]) return { results: await searchStore(provider, a, q, true) };
  throw new Error('Unknown cover provider');
}

// ---------------------------------------------------------------------------
// Automatic covers
// ---------------------------------------------------------------------------
/** The cover of the album found that is this one, or ''. */
const inStore = async (provider, album) => blood.call('cover.of', await searchStore(provider, album, '', false), album);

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
  itunes: (album) => inStore('itunes', album),
  deezer: (album) => inStore('deezer', album),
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
const largerVersions = (url) => blood.call('cover.larger', url);

// ---------------------------------------------------------------------------
// Covers you add yourself
// ---------------------------------------------------------------------------
const isLocal = (url) => String(url || '').startsWith(LOCAL_PREFIX);

/** The saved file behind an eclipse-cover: link (its name in Eclipse's data), or null when it isn't one of ours. */
function localName(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return null; }
  if (u.protocol !== `${LOCAL_SCHEME}:` || u.hostname !== 'local') return null;
  const name = decodeURIComponent(u.pathname.replace(/^\//, ''));
  return LOCAL_NAME.test(name) ? `${LOCAL_DIR}/${name}` : null;
}

function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return '';
}

/** Save an image (a data: URL from the window) with the covers. Returns its eclipse-cover: link. */
function saveLocal(dataUrl) {
  const m = /^data:image\/(?:jpeg|png|webp);base64,/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Expected a JPEG, PNG or WebP image');
  const buf = Buffer.from(dataUrl.slice(m[0].length), 'base64');
  if (!buf.length) throw new Error('The image is empty');
  if (buf.length > MAX_LOCAL_BYTES) throw new Error('The image is too large');
  const ext = sniff(buf);
  if (!ext) throw new Error('Expected a JPEG, PNG or WebP image');
  const name = `${host.sha256(buf).toString('hex').slice(0, 24)}.${ext}`;
  const file = `${LOCAL_DIR}/${name}`;
  if (!host.data.has(file)) host.data.writeBytes(file, buf);
  return `${LOCAL_PREFIX}${name}`;
}

/** A saved cover as { type, data }, or null. */
function readLocal(url) {
  const file = localName(url);
  if (!file) return null;
  try {
    const data = host.data.readBytes(file);
    return data ? { type: LOCAL_TYPES[file.slice(file.lastIndexOf('.') + 1)], data } : null;
  } catch {
    return null;
  }
}

/** Delete saved covers no album uses any more. */
function sweep(inUse) {
  for (const name of host.data.list(LOCAL_DIR)) {
    if (!LOCAL_NAME.test(name) || inUse.has(`${LOCAL_PREFIX}${name}`)) continue;
    try { host.data.remove(`${LOCAL_DIR}/${name}`); } catch { /* in use or gone */ }
  }
}

module.exports = {
  PROVIDERS, PROVIDER_IDS, LOCAL_SCHEME, LOCAL_TYPES,
  providerOf, search, autoCover, largerVersions, getJSON,
  isLocal, localName, saveLocal, readLocal, sweep,
};
