'use strict';

// Reads taste data exported by other services into a common album list:
//   - Eclipse profile (.json)            ratings + genres, shareable between friends
//   - RateYourMusic export (.csv)        ratings and reviews
//   - Album of the Year export (.csv)    0–100 ratings and reviews
//   - Any CSV with artist/album columns  ratings, scores or play counts
//   - Spotify "Your Library" (.json)     saved albums
//   - Spotify streaming history (.json)  play counts per album
//   - Apple Music Library Tracks (.json) albums in your library (see applemusic.js)
//   - Apple Music Play Activity (.csv)   play counts per album
// Last.fm top albums are fetched from the API instead (see lastfm.js).

const fs = require('node:fs');
const path = require('node:path');
const apple = require('./applemusic');

const MAX_BYTES = 80 * 1024 * 1024;
const MAX_ALBUMS = 5000;

/** RFC 4180 CSV parser (quoted fields, escaped quotes, newlines inside quotes). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const first = text.split('\n', 1)[0];
  const count = (re) => (first.match(re) || []).length;
  const delimiter = [[',', count(/,/g)], [';', count(/;/g)], ['\t', count(/\t/g)]].sort((a, b) => b[1] - a[1])[0][0];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

const decodeEntities = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

function findColumn(header, names) {
  for (const n of names) {
    const i = header.indexOf(n);
    if (i !== -1) return i;
  }
  return -1;
}

/** Map arbitrary numeric scores onto Eclipse's 1–10 (half-star) scale. */
function scaleRatings(values) {
  const nums = values.filter((v) => Number.isFinite(v) && v > 0);
  const max = nums.length ? Math.max(...nums) : 0;
  let factor = 1;
  if (max <= 5) factor = 2;          // stars, 0.5–5
  else if (max <= 10) factor = 1;    // 1–10
  else if (max <= 100) factor = 0.1; // percentages / 100-point scores
  else return values.map(() => null);
  return values.map((v) => (Number.isFinite(v) && v > 0 ? Math.min(10, Math.max(1, Math.round(v * factor))) : null));
}

function fromRym(rows) {
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n) => header.indexOf(n);
  const first = col('first name'); const last = col('last name');
  const title = col('title'); const rating = col('rating');
  const date = col('release_date'); const review = col('review');
  return rows.slice(1).map((r) => ({
    artist: decodeEntities(`${r[first] || ''} ${r[last] || ''}`.trim()),
    title: decodeEntities(r[title]),
    year: parseInt(r[date], 10) || null,
    // RYM stores 1–10 (half stars); 0 means "not rated".
    rating: Number(r[rating]) > 0 ? Number(r[rating]) : null,
    review: decodeEntities(r[review] || '').replace(/\[[^\]]*\]/g, '').trim(),
  }));
}

const normalizeHeader = (h) => String(h || '').replace(/^﻿/, '').trim().toLowerCase().replace(/[_\s]+/g, ' ');

/** First column whose header contains `want` and none of `avoid` (for headers we can't predict exactly). */
function findColumnLike(header, want, avoid = []) {
  return header.findIndex((h) => want.some((w) => h.includes(w)) && !avoid.some((a) => h.includes(a)));
}

// Columns that describe a site's average, not your own rating.
const NOT_MINE = ['critic', 'average', 'avg', 'user score', 'community', 'global', 'count'];

/**
 * Any CSV with artist and album columns. With `aoty`, scores are on Album of
 * the Year's 0–100 scale (where 0 is a real rating) and a plain "date" column
 * is when you rated it rather than the release date.
 */
function fromGenericCsv(rows, { aoty = false } = {}) {
  const header = rows[0].map(normalizeHeader);
  let artist = findColumn(header, ['artist', 'artist name', 'artist name(s)', 'artist(s)', 'album artist', 'artists', 'band']);
  if (artist === -1) artist = findColumnLike(header, ['artist']);
  let title = findColumn(header, ['album', 'album name', 'album title', 'release', 'release title', 'release name', 'record', 'title']);
  if (title === -1) title = findColumnLike(header, ['album', 'release'], ['date', 'year', 'type', 'artist']);
  const body = rows.slice(1);

  // Some exports put "Artist - Album" in one column.
  let combined = false;
  if (artist === -1 && title !== -1) {
    const filled = body.filter((r) => String(r[title] || '').trim());
    combined = filled.length > 0 && filled.filter((r) => / [-–—] /.test(r[title])).length / filled.length > 0.8;
  }
  if (title === -1 || (artist === -1 && !combined)) {
    const found = header.filter(Boolean).slice(0, 12).join(', ') || 'none';
    throw new Error(`This CSV needs an "artist" column and an "album" (or "title") column. Columns found: ${found}.`);
  }

  let rating = findColumn(header, ['rating', 'my rating', 'your rating', 'score', 'my score', 'your score', 'stars']);
  if (rating === -1) rating = findColumnLike(header, ['rating', 'score'], NOT_MINE);
  let year = findColumn(header, aoty
    ? ['year', 'release year', 'release date', 'album year']
    : ['year', 'release year', 'release date', 'date']);
  if (year === -1) year = findColumnLike(header, ['release'], ['title', 'name', 'type']);
  let rated = findColumn(header, aoty
    ? ['date', 'date rated', 'rating date', 'rated', 'rated on', 'date added', 'created']
    : ['date rated', 'rating date', 'rated on', 'date added']);
  if (rated === year) rated = -1;
  const plays = findColumn(header, ['plays', 'playcount', 'play count', 'scrobbles', 'streams', 'listens']);
  let review = findColumn(header, ['review', 'review text', 'notes', 'comment', 'comments']);
  if (review === -1) review = findColumnLike(header, ['review'], ['date', 'count', 'id', 'url', 'link']);

  const raw = body.map((r) => {
    const v = rating === -1 ? '' : String(r[rating] ?? '').trim();
    return v === '' ? NaN : parseFloat(v.replace(',', '.'));
  });
  const ratings = aoty
    // AOTY rates 0–100; 0 is a real (very low) rating, not "unrated".
    ? raw.map((v) => (Number.isFinite(v) && v >= 0 && v <= 100 ? Math.min(10, Math.max(1, Math.round(v / 10))) : null))
    : scaleRatings(raw);

  const split = (s) => {
    const m = String(s || '').match(/^(.*?)\s+[-–—]\s+(.*)$/);
    return m ? [m[1], m[2]] : ['', s];
  };
  const parseDate = (s) => {
    const t = Date.parse(String(s || '').trim());
    return Number.isFinite(t) && t > 0 ? t : null;
  };

  // One row per play (a scrobble or listening-history export): count plays per album.
  const track = findColumn(header, ['track', 'track name', 'song', 'song name']);
  if (track !== -1 && rating === -1 && plays === -1 && !combined) {
    const counts = new Map();
    for (const r of body) {
      if (!r[artist] || !r[title]) continue;
      const k = `${r[artist]}\u0001${r[title]}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => {
      const [a, t] = k.split('\u0001');
      return { artist: a, title: t, plays: n };
    });
  }

  return body.map((r, i) => {
    const [a, t] = combined ? split(r[title]) : [r[artist], r[title]];
    const yearMatch = year === -1 ? null : String(r[year] || '').match(/\b(1[89]\d\d|20\d\d)\b/);
    return {
      artist: decodeEntities(a), title: decodeEntities(t),
      year: yearMatch ? Number(yearMatch[1]) : null,
      rating: ratings[i],
      ratedAt: rated === -1 || !ratings[i] ? null : parseDate(r[rated]),
      plays: plays === -1 ? 0 : parseInt(r[plays], 10) || 0,
      review: review === -1 ? '' : decodeEntities(r[review]),
    };
  });
}

/** Album of the Year (albumoftheyear.org) ratings export, recognized by file name or headers. */
function looksLikeAoty(fileName, header) {
  return /aoty|album.?of.?the.?year/i.test(fileName) || header.some((h) => /aoty|album of the year/.test(h));
}

function fromSpotifyLibrary(json) {
  const albums = (json.albums || []).map((a) => ({ artist: a.artist, title: a.album }));
  // Saved songs also say something: count saved tracks per album.
  const counts = new Map();
  for (const t of json.tracks || []) {
    if (!t.artist || !t.album) continue;
    const k = `${t.artist}\u0001${t.album}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  for (const [k, n] of counts) {
    if (n < 3) continue; // a single liked song isn't an album taste signal
    const [artist, title] = k.split('\u0001');
    albums.push({ artist, title, plays: n });
  }
  return albums;
}

function fromStreamingHistory(list) {
  const counts = new Map();
  for (const s of list) {
    const artist = s.master_metadata_album_artist_name || s.artistName;
    const title = s.master_metadata_album_album_name;
    const ms = s.ms_played != null ? s.ms_played : s.msPlayed;
    if (!artist || !title || ms < 30_000) continue;
    const k = `${artist}\u0001${title}`;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).map(([k, plays]) => {
    const [artist, title] = k.split('\u0001');
    return { artist, title, plays };
  });
}

/**
 * Parse a file the user picked. `hint` names the source the user chose ('aoty'), when it matters.
 * @returns {{ format: string, name: string, albums: object[] }}
 */
function parseFile(filePath, hint = '') {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_BYTES) throw new Error('That file is too large to import (over 80 MB).');
  const text = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
  const base = path.basename(filePath).replace(/\.[^.]+$/, '');
  let format; let name = base; let albums;

  if (/^\s*[[{]/.test(text)) {
    let json;
    try { json = JSON.parse(text); } catch { throw new Error('This file looks like JSON but could not be read.'); }
    if (json && json.format === 'eclipse-profile' && Array.isArray(json.albums)) {
      format = 'Eclipse profile';
      name = String(json.name || base);
      albums = json.albums;
    } else if (json && (Array.isArray(json.albums) || Array.isArray(json.tracks))) {
      format = 'Spotify library';
      albums = fromSpotifyLibrary(json);
    } else if (Array.isArray(json) && json.some((s) => s && (s.master_metadata_album_album_name || s.msPlayed != null))) {
      format = 'Spotify streaming history';
      albums = fromStreamingHistory(json);
      if (!albums.length && json.some((s) => s && s.msPlayed != null)) {
        throw new Error('This Spotify history has no album names. Request "Extended streaming history" from Spotify instead.');
      }
    } else if (apple.isLibrary(json)) {
      format = 'Apple Music library';
      name = 'Apple Music library';
      albums = apple.libraryAlbums(apple.libraryTracks(json));
      if (!albums.length) throw new Error('No albums in this Apple Music library: an album counts when you have 3 or more of its songs, or loved it.');
    } else {
      throw new Error('Eclipse doesn’t recognize this JSON file.');
    }
  } else {
    const rows = parseCsv(text);
    if (rows.length < 2) throw new Error('This file has no rows to import.');
    const header = rows[0].map(normalizeHeader);
    const appleKind = apple.historyKind(rows[0]);
    if (appleKind === 'activity') {
      format = 'Apple Music play activity';
      name = 'Apple Music plays';
      const { plays, noArtist } = apple.playsFromActivity(rows);
      albums = apple.albumsFromPlays(plays);
      if (!albums.length && noArtist) {
        throw new Error('This Play Activity file has no artist names. Import Apple Music Library Tracks.json for your albums, or add both files under Listening history.');
      }
    } else if (appleKind === 'daily') {
      throw new Error('This Apple Music file has no album names. Choose Apple Music Library Tracks.json or Apple Music Play Activity.csv instead.');
    } else if (header.includes('rym album') || (header.includes('first name') && header.includes('last name') && header.includes('rating'))) {
      format = 'RateYourMusic';
      albums = fromRym(rows);
    } else if (hint === 'aoty' || looksLikeAoty(base, header)) {
      format = 'Album of the Year';
      if (name.toLowerCase() === 'ratings' || /^aoty|album.?of.?the.?year/i.test(name)) name = 'Album of the Year ratings';
      albums = fromGenericCsv(rows, { aoty: true });
    } else {
      format = 'CSV';
      albums = fromGenericCsv(rows);
    }
  }

  albums = albums.filter((a) => a && String(a.artist || '').trim() && String(a.title || '').trim()).slice(0, MAX_ALBUMS);
  if (!albums.length) throw new Error('No albums were found in this file.');
  return { format, name, albums };
}

module.exports = { parseFile, parseCsv, scaleRatings };
