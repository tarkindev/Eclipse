'use strict';

// Playing music. Eclipse plays a record one of three ways, by what it has for it:
//
//  - A file on this computer, in the window's own audio player. The window
//    asks for one by album and track (src/main/audio.js serves it); only files
//    the library remembers for a song are served, never a path the page names.
//  - The SoundCloud or YouTube page an unreleased single came from, in that
//    service's own embedded player, which sits in the window as a frame. The
//    page can't reach into a frame from another site, so the Windows app's
//    main process does (src/main/embeds.js): it finds the frame's media
//    element and plays, pauses and seeks it.
//  - Music that's out, in the service you chose (Spotify by default). Eclipse
//    opens the album or song there and follows it through Windows media
//    controls, as it does anything else that app plays.

const links = require('./links');
const covers = require('./covers');
const mb = require('./musicbrainz');
const { nameKey, trackKey, compatible } = require('./listening');

const PROVIDERS = { spotify: 'Spotify', apple: 'Apple Music', deezer: 'Deezer', youtube: 'YouTube Music' };

const query = (...parts) => parts.filter(Boolean).join(' ').replace(/[\r\n\t"]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
const sameName = (a, b) => compatible(nameKey(a), nameKey(b));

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

module.exports = { PROVIDERS, embedOf, target, trackKey };
