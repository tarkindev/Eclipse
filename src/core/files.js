'use strict';

// Music files from your computer, as things to add to the library. Each
// file's tags are read (its name stands in for missing ones), files that
// share an album become one album, and everything is looked up on
// MusicBrainz: music that's out is added as its real release, a song that
// isn't becomes an unreleased single, and an album that isn't goes in as the
// files name it, with them as its track list. Only names and the cover are
// taken: the files stay where they are and Eclipse keeps no link to them.

const host = require('./host');
const blood = require('./blood');
const { readTags, EXTENSIONS } = require('./tags');
const { normalize, stripKind } = require('./musicbrainz');

const MAX_FILES = 1000;
const MAX_DEPTH = 6;
const AUDIO = new RegExp(`\\.(${EXTENSIONS.join('|')})$`, 'i');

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
    const kind = await host.files.kind(p);
    if (kind === 'folder') {
      if (depth >= MAX_DEPTH) return;
      let names = [];
      try { names = await host.files.list(p); } catch { return; }
      names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const n of names) await visit(host.files.join(p, n), depth + 1);
    } else if (kind === 'file') {
      if (!AUDIO.test(p)) { if (depth === 0) other++; return; }
      const key = p.toLowerCase();
      if (!seen.has(key)) { seen.add(key); files.push(p); }
    }
  };
  for (const p of paths) await visit(host.files.resolve(String(p)), 0);
  return { files, capped, other };
}

/**
 * One file as a track: its tags, with its name filling in what they lack.
 * The cover itself isn't kept (a thousand files' covers don't fit in memory):
 * `hasArt` says the file has one, to be read again when it's needed.
 */
const describe = async (file) => ({ file, ...blood.call('file.track', await readTags(file, { art: false }), host.files.name(file)) });

/**
 * Tracks as things to add: files that share an album (and its artist, or
 * failing that a folder) are one album, every other file is a song.
 */
const group = (tracks) => blood.call('file.group', tracks.map((t) => ({ ...t, folder: host.files.folder(t.file) })));

/** A MusicBrainz match as a choice: already looked up in full, so nothing to tag later. */
const choice = (album, role) => album && { ...album, enriched: Boolean(album.mbid), role };

/** The item as its files name it: a song as an unreleased single, an album with the files as its tracks. */
const asNamed = (item) => blood.call('file.named', item);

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
  const hint = blood.call('file.hint', item);
  const found = await mb.findSong(item.artist, item.title, hint);
  const named = Boolean(hint && found.album && normalize(found.album.title) === normalize(stripKind(hint)));
  const releases = named ? [choice(found.album, 'album'), choice(found.single, 'single')] : [choice(found.single, 'single'), choice(found.album, 'album')];
  return [...releases, own].filter(Boolean);
}

module.exports = { collect, describe, group, lookUp, asNamed, EXTENSIONS };
