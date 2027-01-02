'use strict';

// What a music file says about itself: the song, artist, album, track number,
// year, length and cover in its tags. Reads MP3 (ID3v2, ID3v1), FLAC, Ogg
// Vorbis and Opus, M4A/MP4, WAV and AIFF, straight from the bytes: only the
// parts of the file that hold tags are read, never the audio. A file whose
// tags can't be read (or a kind without any here, like WMA) gives empty
// fields, and its name is used instead.
//
// How each kind is laid out is a rule (blood/tags.blood). It asks for the
// pieces it needs, and this file reads them.

const host = require('./host');
const blood = require('./blood');

const EXTENSIONS = ['mp3', 'flac', 'm4a', 'm4b', 'mp4', 'aac', 'ogg', 'oga', 'opus', 'wav', 'aif', 'aiff', 'wma'];
const NOTHING = { title: '', artist: '', albumArtist: '', album: '', track: 0, disc: 0, year: null, ms: 0, art: null };

/**
 * Read a music file's tags.
 * @returns {Promise<{ title: string, artist: string, albumArtist: string, album: string,
 *   track: number, disc: number, year: number|null, ms: number, art: Buffer|boolean|null }>}
 *   Empty fields for whatever the file doesn't say. `art` is a JPEG or PNG
 *   (with `art: false`, only whether there is one). With `words: true`, also
 *   `words`: the song's lyrics as the file has them, '' when it has none.
 */
async function readTags(file, { art = true, words = false } = {}) {
  let fh;
  try { fh = await host.files.open(file); } catch { return { ...NOTHING }; } // unreadable: the file's name will have to do
  const at = blood.era();
  const reading = blood.call('tags.open', fh.size);
  blood.hold();
  try {
    for (;;) {
      const said = blood.call('tags.read', reading);
      if (said.len === undefined) return { ...said, ...(words ? { words: blood.call('tags.words', reading) } : {}), art: !art ? Boolean(said.art) : said.art ? Buffer.from(blood.call('tags.cover', reading), 'base64') : null };
      let bytes;
      try { bytes = await fh.read(said.from, said.len); } catch { bytes = Buffer.alloc(0); }
      if (blood.era() !== at) return { ...NOTHING };
      blood.say('tags.give', Buffer.concat([Buffer.from(`${reading}\u0001${said.from}\u0001${said.len}\u0001`), bytes]));
    }
  } finally {
    if (blood.era() === at) blood.call('tags.drop', reading);
    blood.letGo();
    await fh.close().catch(() => {});
  }
}

module.exports = { readTags, EXTENSIONS };
