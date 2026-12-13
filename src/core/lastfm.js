'use strict';

// Last.fm import: a user's most-played albums, via the official API
// (https://www.last.fm/api). Read-only; needs an API key and a public profile.

const API = 'https://ws.audioscrobbler.com/2.0/';
const USER_AGENT = 'Eclipse/0.2.0 (desktop music rating app)';

function pickImage(images) {
  if (!Array.isArray(images)) return '';
  for (const size of ['extralarge', 'large', 'medium']) {
    const img = images.find((i) => i.size === size && i['#text']);
    if (img) return img['#text'];
  }
  return '';
}

async function call(method, params, apiKey) {
  const qs = new URLSearchParams({ method, api_key: apiKey, format: 'json', ...params });
  const res = await fetch(`${API}?${qs}`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  if (body && body.error) {
    const err = new Error(body.message || `Last.fm error ${body.error}`);
    err.code = body.error;
    throw err;
  }
  if (!res.ok || !body) throw new Error(`Last.fm returned HTTP ${res.status}`);
  return body;
}

function explain(err) {
  switch (err.code) {
    case 10: return 'The Last.fm API key in config.local.json was rejected. Check that it is correct.';
    case 6: return 'Last.fm could not find that user.';
    case 17: return 'This Last.fm profile hides its listening history.';
    case 26: return 'This API key has been suspended by Last.fm.';
    case 29: return 'Last.fm rate limit reached. Try again in a minute.';
    case 33: return 'Last.fm only allows this for API keys owned by a Last.fm Pro member. Use a Pro member’s key, or import a scrobble CSV under Spreadsheet instead.';
    default:
      if (err.name === 'TimeoutError') return 'Last.fm did not respond in time.';
      return `Couldn’t reach Last.fm (${err.message}).`;
  }
}

// Last.fm's placeholder star image means "no artwork".
const PLACEHOLDER = /2a96cbd8b46e442fc41c2b86b821562f/;

/**
 * @param {string} apiKey
 * @param {string} username
 * @returns {Promise<{ albums: object[] }>}
 */
async function getTopAlbums(apiKey, username, limit = 300) {
  const user = String(username || '').trim().slice(0, 64);
  if (!apiKey) throw new Error('Add a Last.fm API key to config.local.json to import from Last.fm.');
  if (!user) throw new Error('Enter a Last.fm username.');
  try {
    const body = await call('user.gettopalbums', { user, period: 'overall', limit: String(limit) }, apiKey);
    const albums = [].concat((body.topalbums && body.topalbums.album) || [])
      .map((a) => {
        const image = pickImage(a.image);
        return {
          title: a.name || '',
          artist: (a.artist && (a.artist.name || a.artist['#text'])) || '',
          plays: Number(a.playcount) || 0,
          image: PLACEHOLDER.test(image) ? '' : image,
        };
      })
      .filter((a) => a.title && a.artist && a.plays >= 3);
    return { albums, username: user };
  } catch (err) {
    throw new Error(explain(err));
  }
}

module.exports = { getTopAlbums };
