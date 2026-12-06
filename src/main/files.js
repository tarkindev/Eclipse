'use strict';

// Music files from your computer, as things to add to the library. Each
// file's tags are read (its name stands in for missing ones), files that
// share an album become one album, and everything is looked up on
// MusicBrainz: music that's out is added as its real release, a song that
// isn't becomes an unreleased single, and an album that isn't goes in as the
// files name it, with them as its track list. Only names and the cover are
// taken: the files stay where they are and Eclipse keeps no link to them.

const fsp = require('node:fs/promises');
const path = require('node:path');
const { readTags, EXTENSIONS } = require('./tags');
const { normalize, stripKind } = require('./musicbrainz');
const { nameKey } = require('./listening');
const { guessSong } = require('./links');

const MAX_FILES = 1000;
const MAX_DEPTH = 6;
const AUDIO = new RegExp(`\\.(${EXTENSIONS.join('|')})$`, 'i');
const UNRELEASED_TYPE = 'Single · Unreleased';
const VARIOUS = 'Various Artists';
const FEAT_TAIL = /\s*[([]?\s*\b(?:feat\.?|ft\.?|featuring)\s+.*$/i;

/**
 * The music files among `paths`, looking inside folders. Returns
 * { files, capped, other }: `capped` when there were more than MAX_FILES,
 * `other` the number of chosen files that aren't music.
 */
async function collect(paths) {
  const files = [];
  const seen = new Set();
  let capped = false;
  let other = 0;
  const visit = async (p, depth) => {
    if (files.length >= MAX_FILES) { capped = true; return; }
    let st;
    try { st = await fsp.stat(p); } catch { return; }
    if (st.isDirectory()) {
      if (depth >= MAX_DEPTH) return;
      let names = [];
      try { names = await fsp.readdir(p); } catch { return; }
      names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const n of names) await visit(path.join(p, n), depth + 1);
    } else if (st.isFile()) {
      if (!AUDIO.test(p)) { if (depth === 0) other++; return; }
      const key = p.toLowerCase();
      if (!seen.has(key)) { seen.add(key); files.push(p); }
    }
  };
  for (const p of paths) await visit(path.resolve(String(p)), 0);
  return { files, capped, other };
}

/** What a file's name says: "03 - Artist - Song.mp3" gives a track number, an artist and a song. */
function fromName(file) {
  let base = path.basename(file).replace(/\.[^.]+$/, '');
  if (!/\s/.test(base)) base = base.replace(/_+/g, ' ');
  // A leading track number: "03 Song", "3. Song", "1-03 Song". Not "21 Questions".
  const m = /^\s*(?:\d[-.])?(0\d|\d{1,2}(?=\s*[-._)]))\s*[-._)]*\s*(?=\S)/.exec(base);
  const rest = (m ? base.slice(m[0].length) : base).trim();
  const guess = guessSong(rest, '', false);
  return { track: m ? parseInt(m[1], 10) : 0, title: guess.song || rest, artist: guess.artist, base };
}

/**
 * One file as a track: its tags, with its name filling in what they lack.
 * The cover itself isn't kept (a thousand files' covers don't fit in memory):
 * `hasArt` says the file has one, to be read again when it's needed.
 */
async function describe(file) {
  const t = await readTags(file);
  const name = fromName(file);
  return {
    file,
    title: t.title || name.title,
    artist: t.artist || t.albumArtist || name.artist,
    albumArtist: t.albumArtist,
    album: t.album,
    track: t.track || name.track,
    disc: t.disc,
    year: t.year,
    ms: t.ms,
    hasArt: Boolean(t.art),
    // What a player calls the file when it plays: its tags, or its name without them.
    heard: { track: t.title || name.base, artist: t.artist, album: t.album },
  };
}

/** The value most of `list` share. */
function common(list) {
  const counts = new Map();
  for (const v of list) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  let best = null;
  for (const [v, n] of counts) if (!best || n > best.n) best = { v, n };
  return best;
}

/** Singles hold up to three songs and EPs up to six, as stores count them. */
const typeFor = (n) => (n <= 3 ? 'Single' : n <= 6 ? 'EP' : 'Album');

/**
 * Tracks as things to add: files that share an album (and its artist, or
 * failing that a folder) are one album, every other file is a song.
 */
function group(tracks) {
  const groups = new Map();
  for (const t of tracks) {
    const who = t.albumArtist ? `a:${nameKey(t.albumArtist)}` : `d:${path.dirname(t.file).toLowerCase()}`;
    const key = t.album ? `${nameKey(t.album)}|${who}` : `f:${t.file}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const items = [];
  for (const list of groups.values()) {
    if (list.length < 2) {
      const t = list[0];
      items.push({ kind: 'song', title: t.title, artist: t.artist, album: t.album, year: t.year, tracks: [{ title: t.title, ms: t.ms }], files: [t.file], artFile: t.hasArt ? t.file : '', heard: t.heard });
      continue;
    }
    const sorted = [...list].sort((a, b) => (a.disc || 1) - (b.disc || 1) || (a.track || 1e6) - (b.track || 1e6) || a.file.localeCompare(b.file, undefined, { numeric: true }));
    const albumArtist = (sorted.find((t) => t.albumArtist) || {}).albumArtist;
    const lead = common(sorted.map((t) => t.artist.replace(FEAT_TAIL, '').trim()));
    const artist = albumArtist || (lead && lead.n * 2 >= sorted.length ? lead.v : lead ? VARIOUS : '');
    const year = common(sorted.map((t) => t.year));
    const withArt = sorted.find((t) => t.hasArt);
    items.push({
      kind: 'album', title: sorted[0].album, artist, album: '', year: year ? year.v : null,
      tracks: sorted.map((t) => ({ title: t.title, ms: t.ms })), files: sorted.map((t) => t.file), artFile: withArt ? withArt.file : '', heard: null,
    });
  }
  return items;
}

/** A MusicBrainz match as a choice: already looked up in full, so nothing to tag later. */
const choice = (album, role) => album && { ...album, enriched: Boolean(album.mbid), role };

/** The item as its files name it: a song as an unreleased single, an album with the files as its tracks. */
function asNamed(item) {
  return item.kind === 'album'
    ? { role: 'files', title: item.title, artist: item.artist, year: item.year, type: typeFor(item.tracks.length), image: '', genres: [] }
    : { role: 'unreleased', title: item.title, artist: item.artist, year: null, type: UNRELEASED_TYPE, image: '', genres: [] };
}

/**
 * What an item can be added as, the likeliest first: its release on
 * MusicBrainz when it's out (for a song, its single and the album it's on;
 * the album comes first when the file itself names it), then as its files
 * name it. Throws when MusicBrainz can't be reached.
 */
async function lookUp(item, mb) {
  const own = asNamed(item);
  if (!item.title || !item.artist) return [own];
  if (item.kind === 'album') {
    const n = item.tracks.length;
    const found = await mb.findAlbum(item.artist, item.title, true, n <= 3 ? 'single' : n <= 6 ? 'ep' : 'album');
    return [choice(found, 'album'), own].filter(Boolean);
  }
  const hint = item.album && normalize(stripKind(item.album)) !== normalize(item.title) ? item.album : '';
  const found = await mb.findSong(item.artist, item.title, hint);
  const named = Boolean(hint && found.album && normalize(found.album.title) === normalize(stripKind(hint)));
  const releases = named ? [choice(found.album, 'album'), choice(found.single, 'single')] : [choice(found.single, 'single'), choice(found.album, 'album')];
  return [...releases, own].filter(Boolean);
}

module.exports = { collect, describe, group, lookUp, asNamed, fromName, typeFor, EXTENSIONS, MAX_FILES };
