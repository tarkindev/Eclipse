'use strict';

// What a music file says about itself: the song, artist, album, track number,
// year, length and cover in its tags. Reads MP3 (ID3v2, ID3v1), FLAC, Ogg
// Vorbis and Opus, M4A/MP4, WAV and AIFF, straight from the bytes: only the
// parts of the file that hold tags are read, never the audio. A file whose
// tags can't be read (or a kind without any here, like WMA) gives empty
// fields, and its name is used instead.

const fsp = require('node:fs/promises');

const EXTENSIONS = ['mp3', 'flac', 'm4a', 'm4b', 'mp4', 'aac', 'ogg', 'oga', 'opus', 'wav', 'aif', 'aiff', 'wma'];
const MAX_TAG_BYTES = 24 * 1024 * 1024; // a tag block with a large embedded cover
const MAX_ART_BYTES = 16 * 1024 * 1024;

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(Math.max(0, len));
  if (!buf.length) return buf;
  const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
  return bytesRead < buf.length ? buf.subarray(0, bytesRead) : buf;
}

const ascii = (buf, from, to) => buf.toString('latin1', from, to);
const isImage = (b) => Boolean(b) && b.length > 8 && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47));

/** Keep the front cover when there is one, else the first picture. `type` 3 is "front cover". */
function keepArt(out, data, type) {
  if (!isImage(data) || data.length > MAX_ART_BYTES) return;
  if (!out.art || (type === 3 && out.artType !== 3)) { out.art = Buffer.from(data); out.artType = type; }
}

// ---------------------------------------------------------------------------
// ID3v2 (MP3, and inside WAV and AIFF)
// ---------------------------------------------------------------------------
const synchsafe = (b, o) => ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);

/** The whole tag's length from its 10-byte header, or 0 when it isn't one. */
function id3Length(head) {
  if (head.length < 10 || ascii(head, 0, 3) !== 'ID3' || head[3] === 0xff || head[4] === 0xff) return 0;
  return 10 + synchsafe(head, 6) + (head[5] & 0x10 ? 10 : 0);
}

/** Undo "unsynchronisation": a zero byte written after every 0xFF. */
function unsync(buf) {
  const out = Buffer.alloc(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    out[n++] = buf[i];
    if (buf[i] === 0xff && buf[i + 1] === 0x00) i++;
  }
  return out.subarray(0, n);
}

function utf16(buf, bigEndian) {
  const even = buf.subarray(0, buf.length - (buf.length % 2));
  if (!bigEndian) return even.toString('utf16le');
  return Buffer.from(even).swap16().toString('utf16le');
}

/** Text in one of ID3's four encodings. Several values (separated by zero bytes) are joined with commas. */
function id3Text(buf, enc) {
  let s;
  if (enc === 1) {
    const be = buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff;
    const bom = buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || be);
    s = utf16(bom ? buf.subarray(2) : buf, be);
  } else if (enc === 2) s = utf16(buf, true);
  else if (enc === 3) s = buf.toString('utf8');
  else s = buf.toString('latin1');
  return s.replace(/﻿/g, '').split('\u0000').map((x) => x.trim()).filter(Boolean).join(', ');
}

/** Where a zero-terminated string in `enc` ends: [end of text, start of what follows]. */
function terminator(buf, from, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = from; i + 1 < buf.length; i += 2) if (buf[i] === 0 && buf[i + 1] === 0) return [i, i + 2];
    return [buf.length, buf.length];
  }
  const i = buf.indexOf(0, from);
  return i === -1 ? [buf.length, buf.length] : [i, i + 1];
}

const ID3_FIELDS = {
  TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TPE2: 'albumArtist', TP2: 'albumArtist',
  TALB: 'album', TAL: 'album', TRCK: 'track', TRK: 'track', TPOS: 'disc', TPA: 'disc',
  TDRC: 'year', TYER: 'year', TYE: 'year', TDOR: 'year', TORY: 'year', TDRL: 'year', TLEN: 'ms', TLE: 'ms',
};

function parseId3v2(buf, out = {}) {
  const total = id3Length(buf);
  const ver = buf[3];
  if (!total || ver < 2 || ver > 4) return out;
  const flags = buf[5];
  let body = buf.subarray(10, Math.min(buf.length, 10 + synchsafe(buf, 6)));
  if ((flags & 0x80) && ver < 4) body = unsync(body);
  let pos = 0;
  if ((flags & 0x40) && ver >= 3 && body.length >= 4) pos = ver === 4 ? synchsafe(body, 0) : body.readUInt32BE(0) + 4;
  const idLen = ver === 2 ? 3 : 4;
  const headLen = ver === 2 ? 6 : 10;
  while (pos + headLen <= body.length) {
    const id = ascii(body, pos, pos + idLen);
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    let size;
    if (ver === 2) size = body.readUIntBE(pos + 3, 3);
    // v2.4 sizes are synchsafe, but some taggers write them plain.
    else if (ver === 4 && !((body[pos + 4] | body[pos + 5] | body[pos + 6] | body[pos + 7]) & 0x80)) size = synchsafe(body, pos + 4);
    else size = body.readUInt32BE(pos + 4);
    const fflags = ver === 2 ? 0 : body.readUInt16BE(pos + 8);
    pos += headLen;
    if (size <= 0 || pos + size > body.length) break;
    let data = body.subarray(pos, pos + size);
    pos += size;
    if (ver === 4) {
      if (fflags & 0x0c) continue; // compressed or encrypted
      if (fflags & 0x01) data = data.subarray(4);
      if ((fflags & 0x02) || (flags & 0x80)) data = unsync(data);
    } else if (ver === 3 && (fflags & 0xc0)) continue;
    if (!data.length) continue;

    const field = ID3_FIELDS[id];
    if (field) {
      const text = id3Text(data.subarray(1), data[0]);
      if (text && !out[field]) out[field] = text;
    } else if (id === 'APIC' || id === 'PIC') {
      const enc = data[0];
      let p = 1;
      if (id === 'PIC') p += 3; else p = terminator(data, p, 0)[1];
      const type = data[p];
      p = terminator(data, p + 1, enc)[1];
      keepArt(out, data.subarray(p), type);
    }
  }
  return out;
}

function parseId3v1(buf, out) {
  if (buf.length < 128 || ascii(buf, 0, 3) !== 'TAG') return out;
  const field = (from, len) => ascii(buf, from, from + len).replace(/\u0000.*$/s, '').trim();
  out.title = out.title || field(3, 30);
  out.artist = out.artist || field(33, 30);
  out.album = out.album || field(63, 30);
  out.year = out.year || field(93, 4);
  if (!out.track && buf[125] === 0 && buf[126]) out.track = String(buf[126]);
  return out;
}

// ---------------------------------------------------------------------------
// MP3 length: the frame count in a Xing/Info or VBRI header, else bitrate × size.
// ---------------------------------------------------------------------------
const MP3_KBPS = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
const MP3_HZ = [44100, 48000, 32000];

/** A Layer III frame header at `i`, or null. */
function mp3Frame(b, i) {
  if (i + 4 > b.length || b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[i + 1] >> 3) & 3; // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
  const layer = (b[i + 1] >> 1) & 3;   // 1 = Layer III
  const bitrateIdx = b[i + 2] >> 4;
  const hzIdx = (b[i + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || hzIdx === 3) return null;
  const v1 = version === 3;
  const kbps = MP3_KBPS[v1 ? 1 : 2][bitrateIdx];
  const hz = MP3_HZ[hzIdx] / (v1 ? 1 : version === 2 ? 2 : 4);
  const mono = (b[i + 3] >> 6) === 3;
  const padding = (b[i + 2] >> 1) & 1;
  return { kbps, hz, samples: v1 ? 1152 : 576, side: v1 ? (mono ? 17 : 32) : (mono ? 9 : 17), length: Math.floor(((v1 ? 144 : 72) * kbps * 1000) / hz) + padding };
}

function mp3Ms(buf, audioBytes) {
  for (let i = 0; i + 4 < buf.length; i++) {
    const f = mp3Frame(buf, i);
    if (!f) continue;
    // A real frame is followed by another one.
    if (i + f.length + 4 <= buf.length && !mp3Frame(buf, i + f.length)) continue;
    const x = i + 4 + f.side;
    let frames = 0;
    if (x + 12 <= buf.length && /^(Xing|Info)$/.test(ascii(buf, x, x + 4)) && (buf.readUInt32BE(x + 4) & 1)) frames = buf.readUInt32BE(x + 8);
    else if (i + 36 + 18 <= buf.length && ascii(buf, i + 36, i + 40) === 'VBRI') frames = buf.readUInt32BE(i + 36 + 14);
    if (frames > 0) return Math.round((frames * f.samples * 1000) / f.hz);
    return Math.round(((audioBytes - i) * 8) / f.kbps);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Vorbis comments (FLAC, Ogg Vorbis, Opus) and FLAC pictures
// ---------------------------------------------------------------------------
const VORBIS_FIELDS = {
  TITLE: 'title', ARTIST: 'artist', ALBUMARTIST: 'albumArtist', 'ALBUM ARTIST': 'albumArtist', ALBUM_ARTIST: 'albumArtist',
  ALBUM: 'album', TRACKNUMBER: 'track', DISCNUMBER: 'disc', DATE: 'year', YEAR: 'year', ORIGINALDATE: 'year',
};

function flacPicture(buf, out) {
  try {
    const type = buf.readUInt32BE(0);
    let p = 4;
    p += 4 + buf.readUInt32BE(p); // MIME type
    p += 4 + buf.readUInt32BE(p); // description
    p += 16;                      // width, height, depth, colors
    const len = buf.readUInt32BE(p);
    keepArt(out, buf.subarray(p + 4, p + 4 + len), type);
  } catch { /* a truncated picture */ }
}

function parseVorbis(buf, pos, out) {
  try {
    pos += 4 + buf.readUInt32LE(pos); // vendor
    const count = buf.readUInt32LE(pos);
    pos += 4;
    for (let i = 0; i < count && pos + 4 <= buf.length; i++) {
      const len = buf.readUInt32LE(pos);
      pos += 4;
      if (pos + len > buf.length) break;
      const eq = buf.indexOf(0x3d, pos);
      if (eq > pos && eq < pos + len) {
        const key = ascii(buf, pos, eq).toUpperCase();
        const field = VORBIS_FIELDS[key];
        if (field) {
          const value = buf.toString('utf8', eq + 1, pos + len).trim();
          // Several ARTIST lines name several artists.
          if (value) out[field] = out[field] && field === 'artist' ? `${out[field]}, ${value}` : out[field] || value;
        } else if (key === 'METADATA_BLOCK_PICTURE') {
          flacPicture(Buffer.from(ascii(buf, eq + 1, pos + len), 'base64'), out);
        } else if (key === 'COVERART') {
          keepArt(out, Buffer.from(ascii(buf, eq + 1, pos + len), 'base64'), 0);
        }
      }
      pos += len;
    }
  } catch { /* truncated comments: keep what was read */ }
  return out;
}

async function readFlac(fh, start, out) {
  let pos = start + 4;
  for (let i = 0; i < 64; i++) {
    const head = await readAt(fh, pos, 4);
    if (head.length < 4) break;
    const type = head[0] & 0x7f;
    const len = head.readUIntBE(1, 3);
    if ((type === 0 || type === 4 || type === 6) && len <= MAX_TAG_BYTES) {
      const body = await readAt(fh, pos + 4, len);
      if (type === 0 && body.length >= 18) {
        const hz = (body[10] << 12) | (body[11] << 4) | (body[12] >> 4);
        const samples = (body[13] & 0x0f) * 2 ** 32 + body.readUInt32BE(14);
        if (hz && samples) out.ms = Math.round((samples * 1000) / hz);
      } else if (type === 4) parseVorbis(body, 0, out);
      else if (type === 6) flacPicture(body, out);
    }
    pos += 4 + len;
    if (head[0] & 0x80) break; // the last metadata block
  }
  return out;
}

async function readOgg(fh, size, out) {
  // The first two packets: the stream's header, then its comments.
  const packets = [];
  let parts = [];
  let pos = 0;
  let read = 0;
  while (packets.length < 2 && read < MAX_TAG_BYTES) {
    const head = await readAt(fh, pos, 27);
    if (head.length < 27 || ascii(head, 0, 4) !== 'OggS') break;
    const table = await readAt(fh, pos + 27, head[26]);
    const total = table.reduce((a, b) => a + b, 0);
    const data = await readAt(fh, pos + 27 + table.length, total);
    let o = 0;
    for (let i = 0; i < table.length && packets.length < 2; i++) {
      parts.push(data.subarray(o, o + table[i]));
      o += table[i];
      if (table[i] < 255) { packets.push(Buffer.concat(parts)); parts = []; }
    }
    pos += 27 + table.length + total;
    read += total;
  }
  const [ident, comments] = packets;
  if (!ident || !comments) return out;
  let hz = 0;
  let skip = 0;
  if (ident.length >= 16 && ascii(ident, 1, 7) === 'vorbis') { hz = ident.readUInt32LE(12); parseVorbis(comments, 7, out); }
  else if (ident.length >= 12 && ascii(ident, 0, 8) === 'OpusHead') { hz = 48000; skip = ident.readUInt16LE(10); parseVorbis(comments, 8, out); }
  // Length: the sample position stamped on the last page.
  if (hz) {
    const tailLen = Math.min(size, 65536);
    const tail = await readAt(fh, size - tailLen, tailLen);
    const last = tail.lastIndexOf('OggS', undefined, 'latin1');
    if (last !== -1 && last + 14 <= tail.length) {
      const granule = tail.readBigInt64LE(last + 6);
      if (granule > 0n) out.ms = Math.max(0, Math.round(((Number(granule) - skip) * 1000) / hz));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// MP4 / M4A: atoms under moov.udta.meta.ilst
// ---------------------------------------------------------------------------
function* atoms(buf, from, to) {
  let pos = from;
  while (pos + 8 <= to) {
    let len = buf.readUInt32BE(pos);
    let head = 8;
    if (len === 1 && pos + 16 <= to) { len = Number(buf.readBigUInt64BE(pos + 8)); head = 16; } else if (len === 0) len = to - pos;
    if (len < head || pos + len > to) return;
    yield { type: ascii(buf, pos + 4, pos + 8), from: pos + head, to: pos + len };
    pos += len;
  }
}

const child = (buf, parent, type) => { for (const a of atoms(buf, parent.from, parent.to)) if (a.type === type) return a; return null; };

const MP4_FIELDS = { '©nam': 'title', '©ART': 'artist', aART: 'albumArtist', '©alb': 'album', '©day': 'year' };

function parseMoov(moov, out) {
  const root = { from: 0, to: moov.length };
  const mvhd = child(moov, root, 'mvhd');
  if (mvhd && mvhd.to - mvhd.from >= 20) {
    const v1 = moov[mvhd.from] === 1;
    const scale = moov.readUInt32BE(mvhd.from + (v1 ? 20 : 12));
    const duration = v1 && mvhd.to - mvhd.from >= 32 ? Number(moov.readBigUInt64BE(mvhd.from + 24)) : moov.readUInt32BE(mvhd.from + 16);
    if (scale && duration && duration !== 0xffffffff) out.ms = Math.round((duration * 1000) / scale);
  }
  const udta = child(moov, root, 'udta');
  const meta = udta && child(moov, udta, 'meta');
  if (!meta) return out;
  // meta usually starts with a 4-byte version; QuickTime's doesn't.
  const inner = ascii(moov, meta.from + 4, meta.from + 8) === 'hdlr' ? meta : { from: meta.from + 4, to: meta.to };
  const ilst = child(moov, inner, 'ilst');
  if (!ilst) return out;
  for (const item of atoms(moov, ilst.from, ilst.to)) {
    for (const data of atoms(moov, item.from, item.to)) {
      if (data.type !== 'data' || data.to - data.from < 8) continue;
      const value = moov.subarray(data.from + 8, data.to);
      const field = MP4_FIELDS[item.type];
      if (field) { if (!out[field]) out[field] = value.toString('utf8').trim(); }
      else if ((item.type === 'trkn' || item.type === 'disk') && value.length >= 4) out[item.type === 'trkn' ? 'track' : 'disc'] = String(value.readUInt16BE(2) || '');
      else if (item.type === 'covr') keepArt(out, value, 3);
    }
  }
  return out;
}

async function readMp4(fh, size, out) {
  let pos = 0;
  for (let i = 0; i < 4096 && pos + 8 <= size; i++) {
    const head = await readAt(fh, pos, 16);
    if (head.length < 8) break;
    let len = head.readUInt32BE(0);
    let headLen = 8;
    if (len === 1 && head.length >= 16) { len = Number(head.readBigUInt64BE(8)); headLen = 16; } else if (len === 0) len = size - pos;
    if (len < headLen) break;
    if (ascii(head, 4, 8) === 'moov') {
      if (len - headLen <= MAX_TAG_BYTES) parseMoov(await readAt(fh, pos + headLen, len - headLen), out);
      break;
    }
    pos += len;
  }
  return out;
}

// ---------------------------------------------------------------------------
// WAV and AIFF: chunks, with tags in a LIST/INFO chunk or an ID3 chunk
// ---------------------------------------------------------------------------
const INFO_FIELDS = { INAM: 'title', IART: 'artist', IPRD: 'album', ICRD: 'year', ITRK: 'track', IPRT: 'track' };

async function readChunks(fh, size, out, bigEndian) {
  let pos = 12;
  let byteRate = 0;
  let dataBytes = 0;
  for (let i = 0; i < 1024 && pos + 8 <= size; i++) {
    const head = await readAt(fh, pos, 8);
    if (head.length < 8) break;
    const id = ascii(head, 0, 4);
    const len = bigEndian ? head.readUInt32BE(4) : head.readUInt32LE(4);
    if (id === 'fmt ' && len >= 12) byteRate = (await readAt(fh, pos + 8, 12)).readUInt32LE(8);
    else if (id === 'data') dataBytes = len;
    else if (/^id3 $/i.test(id) && len <= MAX_TAG_BYTES) parseId3v2(await readAt(fh, pos + 8, len), out);
    else if (id === 'LIST' && len <= MAX_TAG_BYTES) {
      const body = await readAt(fh, pos + 8, len);
      if (ascii(body, 0, 4) === 'INFO') {
        let p = 4;
        while (p + 8 <= body.length) {
          const n = body.readUInt32LE(p + 4);
          const field = INFO_FIELDS[ascii(body, p, p + 4)];
          const text = body.toString('utf8', p + 8, Math.min(body.length, p + 8 + n)).replace(/\u0000.*$/s, '').trim();
          if (field && text && !out[field]) out[field] = text;
          p += 8 + n + (n % 2);
        }
      }
    }
    pos += 8 + len + (len % 2);
  }
  if (byteRate && dataBytes) out.ms = Math.round((dataBytes * 1000) / byteRate);
  return out;
}

// ---------------------------------------------------------------------------
const clean = (s) => String(s || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 300);
const leadingInt = (s) => parseInt(String(s || ''), 10) || 0;

/**
 * Read a music file's tags.
 * @returns {Promise<{ title: string, artist: string, albumArtist: string, album: string,
 *   track: number, disc: number, year: number|null, ms: number, art: Buffer|null }>}
 *   Empty fields for whatever the file doesn't say. `art` is a JPEG or PNG.
 */
async function readTags(file) {
  const out = {};
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat();
    let head = await readAt(fh, 0, 12);
    let start = 0;
    const tagLen = id3Length(head);
    if (tagLen) {
      if (tagLen <= MAX_TAG_BYTES) parseId3v2(await readAt(fh, 0, tagLen), out);
      start = tagLen;
      head = await readAt(fh, start, 12);
    }
    const magic = ascii(head, 0, 4);
    if (magic === 'fLaC') await readFlac(fh, start, out);
    else if (magic === 'OggS') await readOgg(fh, size, out);
    else if (ascii(head, 4, 8) === 'ftyp') await readMp4(fh, size, out);
    else if (magic === 'RIFF' && ascii(head, 8, 12) === 'WAVE') await readChunks(fh, size, out, false);
    else if (magic === 'FORM' && /^AIF[FC]$/.test(ascii(head, 8, 12))) await readChunks(fh, size, out, true);
    else if (head.length >= 4 && head.readUInt32BE(0) === 0x3026b275) { /* WMA: no tags read */ }
    else {
      // MP3 (or AAC): ID3v1 at the very end, and the length from the first frames.
      let end = size;
      if (size >= 128) {
        const v1 = await readAt(fh, size - 128, 128);
        if (ascii(v1, 0, 3) === 'TAG') { parseId3v1(v1, out); end = size - 128; }
      }
      const tlen = leadingInt(out.ms);
      out.ms = tlen > 0 ? tlen : mp3Ms(await readAt(fh, start, 128 * 1024), end - start);
    }
  } catch { /* unreadable: the file's name will have to do */ } finally {
    if (fh) await fh.close().catch(() => {});
  }
  const year = /\b(1[5-9]\d\d|2[0-9]\d\d)\b/.exec(String(out.year || ''));
  const ms = Math.round(Number(out.ms) || 0);
  return {
    title: clean(out.title), artist: clean(out.artist), albumArtist: clean(out.albumArtist), album: clean(out.album),
    track: leadingInt(out.track), disc: leadingInt(out.disc), year: year ? Number(year[1]) : null,
    ms: ms > 0 && ms < 24 * 3600_000 ? ms : 0, art: out.art || null,
  };
}

module.exports = { readTags, parseId3v2, EXTENSIONS };
