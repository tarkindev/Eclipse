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
const blood = require('./blood');
const { trackKey } = require('./listening');

const PROVIDERS = { spotify: 'Spotify', apple: 'Apple Music', deezer: 'Deezer', youtube: 'YouTube Music' };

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
/** The album's page on a service, when MusicBrainz links one. */
async function linkedPage(provider, album) {
  if (!album.mbid) return '';
  try {
    return blood.call('play.page', provider, await mb.streamingLinks(album.mbid));
  } catch { return ''; }
}

async function spotifyTarget(album, song, { q, term }, spotify) {
  if (spotify && spotify.connected()) {
    try {
      const body = await spotify.api(`https://api.spotify.com/v1/search?${new URLSearchParams({ q, type: song ? 'track' : 'album', limit: '8' })}`);
      const url = blood.call('play.found', 'spotify', album, song, body);
      if (url) return { url, exact: true };
    } catch (err) {
      console.error(`[eclipse] finding it on Spotify: ${err.message}`);
    }
  }
  if (!song) {
    const page = links.parseLink(await linkedPage('spotify', album));
    if (page && page.kind === 'album') return { url: `spotify:album:${page.id}`, exact: true };
  }
  return { url: `spotify:search:${encodeURIComponent(term)}`, exact: false, web: `https://open.spotify.com/search/${encodeURIComponent(term)}` };
}

/** On Apple Music or Deezer: the album's page when MusicBrainz links one, else what a search of the service finds. */
async function storeTarget(provider, name, album, song, ask, search) {
  try {
    if (!song) { const page = await linkedPage(provider, album); if (page) return { url: page, exact: true }; }
    const url = blood.call('play.found', provider, album, song, await ask());
    if (url) return { url, exact: true };
  } catch (err) {
    console.error(`[eclipse] finding it on ${name}: ${err.message}`);
  }
  return { url: search, exact: false };
}

/**
 * Where an album, or one song of it ({ title, artist }), is on a service:
 * { url, exact, web? }. `exact` is false when only a search could be offered.
 */
async function target(provider, album, song, { spotify } = {}) {
  const words = blood.call('play.asks', provider, album, song);
  const { q, term } = words;
  if (provider === 'apple') {
    return storeTarget('apple', 'Apple Music', album, song,
      () => covers.getJSON('itunes', `https://itunes.apple.com/search?${new URLSearchParams({ term, media: 'music', entity: song ? 'song' : 'album', limit: '25' })}`, true),
      `https://music.apple.com/search?${new URLSearchParams({ term })}`);
  }
  if (provider === 'deezer') {
    return storeTarget('deezer', 'Deezer', album, song,
      () => covers.getJSON('deezer', `https://api.deezer.com/search/${song ? 'track' : 'album'}?${new URLSearchParams({ q, limit: '10' })}`, true),
      `https://www.deezer.com/search/${encodeURIComponent(term)}`);
  }
  if (provider === 'youtube') {
    const page = song ? '' : await linkedPage('youtube', album);
    return page ? { url: page, exact: true } : { url: `https://music.youtube.com/search?${new URLSearchParams({ q: term })}`, exact: false };
  }
  return spotifyTarget(album, song, words, spotify);
}

module.exports = { PROVIDERS, embedOf, target, trackKey };
