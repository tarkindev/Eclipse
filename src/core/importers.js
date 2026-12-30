'use strict';

// Reads taste data exported by other services into a common album list:
//   - Eclipse profile (.json)            ratings + genres, shareable between friends
//   - RateYourMusic export (.csv)        ratings and reviews
//   - Album of the Year export (.csv)    0–100 ratings and reviews
//   - Any CSV with artist/album columns  ratings, scores or play counts
//   - Spotify "Your Library" (.json)     saved albums
//   - Spotify streaming history (.json)  play counts per album
//   - Apple Music Library Tracks (.json) albums in your library (blood/apple.blood)
//   - Apple Music Play Activity (.csv)   play counts per album
// What each kind of file means is a rule (blood/imports.blood).
// Last.fm top albums are fetched from the API instead (see lastfm.js).

const host = require('./host');
const blood = require('./blood');

const MAX_BYTES = 80 * 1024 * 1024;

/**
 * Parse a file the user picked. `hint` names the source the user chose ('aoty'), when it matters.
 * @returns {Promise<{ format: string, name: string, albums: object[] }>}
 */
async function parseFile(filePath, hint = '') {
  if (await host.files.size(filePath) > MAX_BYTES) throw new Error('That file is too large to import (over 80 MB).');
  const text = await host.files.text(filePath);
  try {
    return blood.say('import.file', `${hint}\u0001${host.files.name(filePath)}\u0001${text}`);
  } finally { blood.tidy(); }
}

module.exports = { parseFile };
