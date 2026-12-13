'use strict';

// Music files the library remembers, played in the window's own audio player.
// The window asks for eclipse-audio://track/<album id>/<track index>; only
// files the library has for a song are served, never a path the page names.

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');

const AUDIO_SCHEME = 'eclipse-audio';
const MIME = {
  mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', wma: 'audio/x-ms-wma',
};

/** A music file as a response to the window's audio player, honoring Range so it can seek. */
function serveFile(file, request) {
  let size;
  try { const st = fs.statSync(file); if (!st.isFile()) throw new Error('not a file'); size = st.size; } catch { return new Response(null, { status: 404 }); }
  const type = MIME[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  let start = 0;
  let end = size - 1;
  let status = 200;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); } else start = Math.max(0, size - Number(range[2]));
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    status = 206;
  }
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(Math.max(0, end - start + 1)), 'Cache-Control': 'no-store' };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  const body = size ? Readable.toWeb(fs.createReadStream(file, { start, end })) : null;
  return new Response(body, { status, headers });
}

/** Answer eclipse-audio://track/<id>/<index> with the file the library has for that track. */
function handleAudio(store, request) {
  let u;
  try { u = new URL(request.url); } catch { return new Response(null, { status: 400 }); }
  const [id, index] = u.pathname.split('/').filter(Boolean);
  const a = u.hostname === 'track' ? store.data.albums[String(id)] : null;
  const t = a ? a.tracks[Number(index)] : null;
  const src = t ? store.sourceOf(a, t) : null;
  if (!src || src.kind !== 'file') return new Response(null, { status: 404 });
  return serveFile(src.file, request);
}

module.exports = { AUDIO_SCHEME, MIME, handleAudio };
