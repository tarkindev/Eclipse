'use strict';

// Hands a search off to the Spotify desktop app. No Web API, no account
// connection and no key: the spotify: URI scheme works for Free accounts.
// Once the user starts the song in Spotify, the controller picks it up via SMTC.

const { shell } = require('electron');

function cleanQuery(query) {
  return String(query || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Open a Spotify search for `query`. Tries the desktop app first and falls back
 * to the web player when no app handles spotify: links.
 * @returns {Promise<{ ok: boolean, target?: 'app' | 'web', error?: string }>}
 */
async function openSearch(query) {
  const q = cleanQuery(query);
  if (!q) return { ok: false, error: 'Nothing to search for' };
  const encoded = encodeURIComponent(q);
  try {
    await shell.openExternal(`spotify:search:${encoded}`);
    return { ok: true, target: 'app' };
  } catch {
    try {
      await shell.openExternal(`https://open.spotify.com/search/${encoded}`);
      return { ok: true, target: 'web' };
    } catch (err) {
      return { ok: false, error: `Couldn’t open Spotify (${err.message})` };
    }
  }
}

module.exports = { openSearch, cleanQuery };
