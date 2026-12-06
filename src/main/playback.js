'use strict';

// Playing music. Eclipse plays a record one of three ways, by what it has for it:
//
//  - A file on this computer, in the window's own audio player. The window
//    asks for eclipse-audio://track/<album id>/<track index>; only files the
//    library remembers for a song are served, never a path the page names.
//  - The SoundCloud or YouTube page an unreleased single came from, in that
//    service's own embedded player, which sits in the window as a frame. The
//    page can't reach into a frame from another site, so the main process
//    does: it finds the frame's media element and plays, pauses and seeks it.
//  - Music that's out, in the service you chose (Spotify by default). Eclipse
//    opens the album or song there and follows it through Windows media
//    controls, as it does anything else that app plays.

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const links = require('./links');
const covers = require('./covers');
const mb = require('./musicbrainz');
const { nameKey, trackKey, compatible } = require('./listening');

const AUDIO_SCHEME = 'eclipse-audio';
const PROVIDERS = { spotify: 'Spotify', apple: 'Apple Music', deezer: 'Deezer', youtube: 'YouTube Music' };
const MIME = {
  mp3: 'audio/mpeg', flac: 'audio/flac', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', wma: 'audio/x-ms-wma',
};
const EMBED_HOSTS = /^(www\.youtube-nocookie\.com|w\.soundcloud\.com)$/i;
const POLL_MS = 500;

const query = (...parts) => parts.filter(Boolean).join(' ').replace(/[\r\n\t"]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
const sameName = (a, b) => compatible(nameKey(a), nameKey(b));

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// Embedded players
// ---------------------------------------------------------------------------
/** The embedded player's address for a SoundCloud or YouTube link, or null. */
function embedOf(link) {
  const p = links.parseLink(link);
  if (!p || p.short) return null;
  if (p.service === 'youtube') {
    return { service: 'youtube', src: `https://www.youtube-nocookie.com/embed/${p.id}?${new URLSearchParams({ autoplay: '1', rel: '0', playsinline: '1', iv_load_policy: '3' })}` };
  }
  if (p.service === 'soundcloud') {
    return { service: 'soundcloud', src: `https://w.soundcloud.com/player/?${new URLSearchParams({ url: p.id, auto_play: 'true', visual: 'true', hide_related: 'true', show_comments: 'false', show_teaser: 'false', show_reposts: 'false', show_user: 'true' })}` };
  }
  return null;
}

// Run inside the embedded player's frame. The first keeps hold of whatever
// media element the player starts (SoundCloud's is never put in the page);
// the second reports on it; the third acts on it.
const HOOK = `(() => {
  if (window.__eclipse) return;
  window.__eclipse = { el: null };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { window.__eclipse.el = this; return play.apply(this, arguments); };
})()`;
const READ = `(() => {
  const m = (window.__eclipse && window.__eclipse.el) || document.querySelector('video, audio');
  const failed = Boolean(document.querySelector('.ytp-error, .errorPage, .blockedTrack'));
  const ad = Boolean(document.querySelector('.ad-showing, .ad-interrupting'));
  if (!m) return { ready: false, failed };
  const d = Number.isFinite(m.duration) ? m.duration : 0;
  return { ready: true, paused: m.paused, t: m.currentTime || 0, d, ended: m.ended || (d > 0 && m.paused && m.currentTime >= d - 0.4), ad, failed: failed && !(m.currentTime > 0) };
})()`;
const act = (action, value) => `(() => {
  const m = (window.__eclipse && window.__eclipse.el) || document.querySelector('video, audio');
  if (!m) return false;
  const a = ${JSON.stringify(action)}; const v = ${Number(value) || 0};
  if (a === 'play') { const p = m.play(); if (p && p.catch) p.catch(() => {}); }
  else if (a === 'pause') m.pause();
  else if (a === 'seek') m.currentTime = Math.max(0, v);
  else if (a === 'volume') m.volume = Math.min(1, Math.max(0, v));
  return true;
})()`;

/**
 * Drives the embedded player in a window: `onState` gets what its media
 * element is doing, twice a second while one is loaded, as
 * { ready, paused, t, d, ended, ad, failed } (seconds).
 */
class Embeds {
  constructor(onState) {
    this.onState = onState;
    this.contents = null;
    this.timer = null;
    this.volume = 1;
  }

  attach(contents) {
    this.contents = contents;
    // YouTube refuses to play in a page that doesn't say where it's embedded, and a page opened from a file says nothing.
    contents.session.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/*', 'https://www.youtube.com/*'] }, (details, done) => {
      const headers = details.requestHeaders;
      if (!headers.Referer && !headers.referer) headers.Referer = 'https://eclipse.invalid/';
      done({ requestHeaders: headers });
    });
    contents.on('did-frame-navigate', (_e, url, _code, _text, isMainFrame) => {
      if (isMainFrame || !this.isEmbed(url)) return;
      const f = this.frame();
      if (f) f.executeJavaScript(HOOK).catch(() => {});
      this.watch();
    });
  }

  isEmbed(url) { try { return EMBED_HOSTS.test(new URL(url).hostname); } catch { return false; } }

  frame() {
    const c = this.contents;
    if (!c || c.isDestroyed()) return null;
    try { return c.mainFrame.framesInSubtree.find((f) => f !== c.mainFrame && this.isEmbed(f.url)) || null; } catch { return null; }
  }

  watch() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  async poll() {
    const f = this.frame();
    if (!f) { clearInterval(this.timer); this.timer = null; return; }
    try { this.onState(await f.executeJavaScript(READ)); } catch { /* the frame is between pages */ }
  }

  async command(action, value) {
    if (action === 'volume') this.volume = Number(value) || 0;
    const f = this.frame();
    if (!f) return false;
    try { return Boolean(await f.executeJavaScript(act(action, value))); } catch { return false; }
  }

  stop() { clearInterval(this.timer); this.timer = null; }
}

// ---------------------------------------------------------------------------
// Music that's out: where it is on the service you chose
// ---------------------------------------------------------------------------
const LINK_HOSTS = {
  spotify: /^open\.spotify\.com$/i,
  apple: /^music\.apple\.com$/i,
  deezer: /^(www\.)?deezer\.com$/i,
  youtube: /^music\.youtube\.com$/i,
};

/** The album's page on a service, when MusicBrainz links one. */
async function linkedPage(provider, album) {
  if (!album.mbid) return '';
  try {
    const urls = await mb.streamingLinks(album.mbid);
    return urls.find((u) => { try { return LINK_HOSTS[provider].test(new URL(u).hostname); } catch { return false; } }) || '';
  } catch { return ''; }
}

async function spotifyTarget(album, song, spotify) {
  if (spotify && spotify.connected()) {
    try {
      const type = song ? 'track' : 'album';
      const q = song ? `track:"${query(song.title)}" artist:"${query(song.artist)}"` : `album:"${query(album.title)}" artist:"${query(album.artist)}"`;
      const body = await spotify.api(`https://api.spotify.com/v1/search?${new URLSearchParams({ q, type, limit: '8' })}`);
      const items = (body && body[`${type}s`] && body[`${type}s`].items) || [];
      const want = song || album;
      const hit = items.find((it) => it && sameName(it.name, want.title) && (it.artists || []).some((x) => sameName(x.name, want.artist)));
      if (hit && /^[A-Za-z0-9]{10,40}$/.test(hit.id || '')) return { url: `spotify:${type}:${hit.id}`, exact: true };
    } catch (err) {
      console.error(`[eclipse] finding it on Spotify: ${err.message}`);
    }
  }
  if (!song) {
    const page = await linkedPage('spotify', album);
    const m = /\/album\/([A-Za-z0-9]{10,40})/.exec(page);
    if (m) return { url: `spotify:album:${m[1]}`, exact: true };
  }
  return { url: `spotify:search:${encodeURIComponent(query(song ? song.artist : album.artist, song ? song.title : album.title))}`, exact: false, web: `https://open.spotify.com/search/${encodeURIComponent(query(song ? song.artist : album.artist, song ? song.title : album.title))}` };
}

async function appleTarget(album, song) {
  const term = song ? query(song.artist, song.title) : query(album.artist, album.title);
  try {
    if (!song) { const page = await linkedPage('apple', album); if (page) return { url: page, exact: true }; }
    const body = await covers.getJSON('itunes', `https://itunes.apple.com/search?${new URLSearchParams({ term, media: 'music', entity: song ? 'song' : 'album', limit: '25' })}`, true);
    const want = song || album;
    const hit = ((body && body.results) || []).find((r) => sameName(mb.stripKind(song ? r.trackName : r.collectionName), want.title) && sameName(r.artistName, want.artist));
    const url = hit && (song ? hit.trackViewUrl : hit.collectionViewUrl);
    if (url && /^https:\/\/music\.apple\.com\//.test(url)) return { url, exact: true };
  } catch (err) {
    console.error(`[eclipse] finding it on Apple Music: ${err.message}`);
  }
  return { url: `https://music.apple.com/search?${new URLSearchParams({ term })}`, exact: false };
}

async function deezerTarget(album, song) {
  const term = song ? query(song.artist, song.title) : query(album.artist, album.title);
  try {
    if (!song) { const page = await linkedPage('deezer', album); if (page) return { url: page, exact: true }; }
    const q = song ? `artist:"${query(song.artist)}" track:"${query(song.title)}"` : `artist:"${query(album.artist)}" album:"${query(album.title)}"`;
    const body = await covers.getJSON('deezer', `https://api.deezer.com/search/${song ? 'track' : 'album'}?${new URLSearchParams({ q, limit: '10' })}`, true);
    const want = song || album;
    const hit = ((body && body.data) || []).find((d) => sameName(d.title, want.title) && sameName(d.artist && d.artist.name, want.artist));
    if (hit && /^https:\/\/www\.deezer\.com\//.test(hit.link || '')) return { url: hit.link, exact: true };
  } catch (err) {
    console.error(`[eclipse] finding it on Deezer: ${err.message}`);
  }
  return { url: `https://www.deezer.com/search/${encodeURIComponent(term)}`, exact: false };
}

async function youtubeTarget(album, song) {
  if (!song) { const page = await linkedPage('youtube', album); if (page) return { url: page, exact: true }; }
  return { url: `https://music.youtube.com/search?${new URLSearchParams({ q: song ? query(song.artist, song.title) : query(album.artist, album.title) })}`, exact: false };
}

/**
 * Where an album, or one song of it ({ title, artist }), is on a service:
 * { url, exact, web? }. `exact` is false when only a search could be offered.
 */
function target(provider, album, song, { spotify } = {}) {
  if (provider === 'apple') return appleTarget(album, song);
  if (provider === 'deezer') return deezerTarget(album, song);
  if (provider === 'youtube') return youtubeTarget(album, song);
  return spotifyTarget(album, song, spotify);
}

module.exports = { AUDIO_SCHEME, PROVIDERS, MIME, Embeds, embedOf, handleAudio, target, trackKey };
