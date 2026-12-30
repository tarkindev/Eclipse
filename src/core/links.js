'use strict';

// Add to the library from a link: paste an Apple Music, Spotify, Deezer,
// Bandcamp or MusicBrainz link to an album, single or song into the search box.
// A SoundCloud or YouTube link adds a song: its release when it has one, or
// an unreleased single (a leak, a loosie, a demo) when it never came out.
//
// Each service's link is read for its artist, title and (for a song) the
// album it's on, then matched on MusicBrainz so it gets genres, a track list
// and a cover like anything added from search. A song link offers both its
// single and its album. When MusicBrainz has no match, the service's own
// details are offered instead.
//
// SoundCloud and YouTube describe a page through oEmbed, with no key: a title,
// the uploader and a picture. Those titles are a person's, not a catalog's
// ("Artist - Song (Unreleased) [prod. X]"), so the artist and song are a
// guess, and the window asks before adding an unreleased single.
//
// Apple (iTunes lookup) and Deezer have public APIs. Spotify's Web API is used
// when Spotify sync is connected; otherwise its public page is read. Bandcamp
// pages carry their details as JSON-LD.
//
// What a link points at and what each service's answer says are rules
// (blood/links.blood). This file does the asking.

const mb = require('./musicbrainz');
const blood = require('./blood');

const PAGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const UNRELEASED_TYPE = 'Single · Unreleased';

/** Whether text looks like a link this module might handle. */
const looksLikeLink = (text) => blood.call('link.looks', String(text || ''));

/** An address taken apart, or null when it isn't one. */
function apart(raw) {
  try {
    const u = new URL(raw);
    return {
      href: u.toString(), web: /^https?:$/.test(u.protocol), host: u.hostname,
      parts: u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p)),
      i: u.searchParams.get('i'), v: u.searchParams.get('v'),
    };
  } catch { return null; }
}

/**
 * What a link points at, without fetching anything:
 * { service, kind: 'album' | 'song' | 'release' | 'recording', id, country? },
 * { short: url } for a short link to follow, or null.
 */
function parseLink(text) {
  const raw = String(text || '').trim();
  return blood.call('link.parse', raw, apart(raw));
}

async function getJSON(url, headers = {}) {
  const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function getPage(url) {
  const res = await fetch(url, { headers: { 'User-Agent': PAGE_UA, Accept: 'text/html', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { url: res.url, html: (await res.text()).slice(0, 3_000_000) };
}

// ---------------------------------------------------------------------------
// Each service gives: { kind: 'album' | 'song', artist, title, song?, year,
// image, type ('single' | 'ep' | 'album' | ''), albumKind? }. For a song,
// `title` is the album (or single) it's on and `albumKind` that one's type.
// ---------------------------------------------------------------------------

async function fromApple(link) {
  return blood.call('link.apple', await getJSON(`https://itunes.apple.com/lookup?${new URLSearchParams({ id: link.id, country: link.country })}`));
}

async function fromDeezer(link) {
  const check = (b) => { if (b && b.error) { if (b.error.code === 800) return null; throw new Error(b.error.message || 'Deezer error'); } return b; };
  const a = check(await getJSON(`https://api.deezer.com/${link.kind === 'album' ? 'album' : 'track'}/${link.id}`));
  if (!a) return null;
  let albumKind = '';
  if (link.kind === 'song' && a.album && a.album.id) {
    try { const on = check(await getJSON(`https://api.deezer.com/album/${a.album.id}`)); albumKind = (on && on.record_type) || ''; } catch { /* the song alone is enough */ }
  }
  return blood.call('link.deezer', link.kind, a, albumKind);
}

async function fromSpotifyApi(link, spotify) {
  return blood.call('link.spotify', link.kind, await spotify.api(`https://api.spotify.com/v1/${link.kind === 'album' ? 'albums' : 'tracks'}/${link.id}`));
}

/**
 * Spotify's embed page, the one its web player shows inside other sites. The
 * full page is an empty app shell, but the embed carries the details as JSON:
 * a track's name, artists and release date (not its album), an album's name,
 * artist (`subtitle`) and track list.
 */
async function fromSpotifyPage(link) {
  const page = await getPage(`https://open.spotify.com/embed/${link.kind === 'song' ? 'track' : 'album'}/${link.id}`);
  return page && blood.call('link.embed', link.kind, page.html);
}

async function fromSpotify(link, spotify) {
  if (spotify && spotify.connected()) {
    try { return await fromSpotifyApi(link, spotify); } catch (err) { console.error(`[eclipse] Spotify link via the Web API: ${err.message}`); }
  }
  return fromSpotifyPage(link);
}

/**
 * Bandcamp turns apps away from its pages, so a Bandcamp link is looked up on
 * MusicBrainz, which lists the Bandcamp pages of many releases. Failing that,
 * the link itself is a guess: the artist's subdomain and the title's slug.
 */
const bandcampGuess = (link) => blood.call('link.bandcamp', link);

// ---------------------------------------------------------------------------
// SoundCloud and YouTube
// ---------------------------------------------------------------------------

/**
 * The artist and song a title most likely names: { artist, song }. `uploader`
 * is the account or channel, used when the title names no artist. `tagged`
 * says the names come from a file's or a service's own tags, so the artist is
 * the artist and a dash in the title is part of it.
 */
const guessSong = (title, uploader = '', tagged = false) => blood.call('link.guess', String(title || ''), String(uploader || ''), tagged);

/** The best picture YouTube has of a video that crops to a square without bars. */
async function youtubeImage(id) {
  const base = `https://i.ytimg.com/vi/${id}/`;
  try {
    const res = await fetch(`${base}maxresdefault.jpg`, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    if (res.ok) return `${base}maxresdefault.jpg`;
  } catch { /* the small one always exists */ }
  return `${base}mqdefault.jpg`;
}

async function fromYoutube(link) {
  const url = `https://www.youtube.com/watch?v=${link.id}`;
  const e = await getJSON(`https://www.youtube.com/oembed?${new URLSearchParams({ format: 'json', url })}`);
  if (!e || !e.title) return null;
  return { ...guessSong(e.title, e.author_name), image: await youtubeImage(link.id), url, kind: 'song' };
}

async function fromSoundcloud(link) {
  const e = await getJSON(`https://soundcloud.com/oembed?${new URLSearchParams({ format: 'json', url: link.id })}`);
  if (!e || !e.title) return null;
  return blood.call('link.soundcloud', e, link.id);
}

// ---------------------------------------------------------------------------

/** A MusicBrainz match as a choice: already looked up in full, so nothing to tag later. */
const choice = (album, role) => album && { ...album, enriched: Boolean(album.mbid), role };

/** A choice for the window: an album as search gives it, with what it is (`role`). */
const fromService = (info, role) => blood.call('link.offer', info, role);

/**
 * Resolve a link to the albums it could add.
 * @returns {Promise<{ ok: true, kind: 'album' | 'song', song?: string, service: string, results: object[] } | { ok: false, error: string }>}
 *   results carry `role`: 'album' for an album link, else 'single' or 'album'; a
 *   SoundCloud or YouTube link also offers the song as an 'unreleased' single.
 */
async function resolve(text, { spotify } = {}) {
  let link = parseLink(text);
  if (link && link.short) {
    try {
      const res = await fetch(link.short, { headers: { 'User-Agent': PAGE_UA }, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
      link = parseLink(res.url) || parseLink((/https:\/\/open\.spotify\.com\/[^"'\s<>]+/.exec(await res.text()) || [])[0]);
    } catch { link = null; }
  }
  if (!link) return { ok: false, error: 'Eclipse can’t read that link. Paste a link to an album, single or song on Apple Music, Spotify, Deezer, Bandcamp or MusicBrainz, or to a song on SoundCloud or YouTube.' };
  const service = { apple: 'Apple Music', spotify: 'Spotify', deezer: 'Deezer', bandcamp: 'Bandcamp', musicbrainz: 'MusicBrainz', soundcloud: 'SoundCloud', youtube: 'YouTube' }[link.service];

  try {
    if (link.service === 'soundcloud' || link.service === 'youtube') {
      const info = await (link.service === 'youtube' ? fromYoutube : fromSoundcloud)(link);
      if (!info || !info.song) return { ok: false, error: `Couldn’t find that on ${service}. Check the link is to a song, and that it isn’t private.` };
      // It may be out after all: offer its release first, then the song as it is.
      let found = { single: null, album: null };
      if (info.artist) { try { found = await mb.findSong(info.artist, info.song); } catch { /* offer it as unreleased */ } }
      const unreleased = { title: info.song, artist: info.artist, year: null, type: UNRELEASED_TYPE, image: info.image, genres: [], role: 'unreleased', link: info.url };
      return { ok: true, kind: 'song', song: info.song, service, results: [choice(found.single, 'single'), choice(found.album, 'album'), unreleased].filter(Boolean) };
    }

    if (link.service === 'musicbrainz') {
      if (link.kind === 'recording') {
        const found = await mb.recordingSong(link.id);
        if (!found) return { ok: false, error: 'MusicBrainz doesn’t know that recording.' };
        const results = [choice(found.single, 'single'), choice(found.album, 'album')].filter(Boolean);
        if (!results.length) return { ok: false, error: `MusicBrainz lists no single or album for “${found.song}”.` };
        return { ok: true, kind: 'song', song: found.song, service, results };
      }
      const rg = link.kind === 'release' ? await mb.releaseGroupOf(link.id) : link.id;
      const album = rg && await mb.lookupAlbum(rg, true);
      if (!album) return { ok: false, error: 'MusicBrainz doesn’t know that release.' };
      return { ok: true, kind: 'album', service, results: [choice(album, 'album')] };
    }

    if (link.service === 'bandcamp') {
      const ids = await mb.urlLinks(link.id);
      if (link.kind === 'album' && (ids.releaseGroup || ids.release)) {
        const rg = ids.releaseGroup || await mb.releaseGroupOf(ids.release);
        const album = rg && await mb.lookupAlbum(rg, true);
        if (album) return { ok: true, kind: 'album', service, results: [choice(album, 'album')] };
      }
      if (link.kind === 'song' && ids.recording) {
        const found = await mb.recordingSong(ids.recording);
        const results = found ? [choice(found.single, 'single'), choice(found.album, 'album')].filter(Boolean) : [];
        if (results.length) return { ok: true, kind: 'song', song: found.song, service, results };
      }
    }

    const read = { apple: fromApple, spotify: fromSpotify, deezer: fromDeezer, bandcamp: bandcampGuess }[link.service];
    const info = await read(link, spotify);
    if (!info || !info.artist || !(info.kind === 'song' ? info.song : info.title)) {
      return { ok: false, error: `Couldn’t find that on ${service}. Check the link is to an album, single or song.` };
    }

    // A Bandcamp guess is only worth offering when MusicBrainz recognizes it.
    const guessed = link.service === 'bandcamp';
    const notListed = { ok: false, error: 'Bandcamp doesn’t let apps read its pages, and MusicBrainz doesn’t list this one. Search for it by name instead.' };

    if (info.kind === 'album') {
      const kind = info.type === 'single' || info.type === 'ep' ? info.type : 'album';
      let found = null;
      try { found = await mb.findAlbum(info.artist, info.title, true, kind); } catch { /* offer the service's details */ }
      if (!found && guessed) return notListed;
      return { ok: true, kind: 'album', service, results: [found ? choice(found, 'album') : fromService(info, 'album')] };
    }

    // A song: offer its single and the album it's on.
    let found = { single: null, album: null };
    try { found = await mb.findSong(info.artist, info.song, info.albumKind === 'single' ? '' : info.title); } catch { /* offer the service's details */ }
    if (!found.single && !found.album && guessed) return notListed;
    let single = found.single;
    let album = found.album;
    // The service knows which release the link is from: fill in whichever MusicBrainz missed.
    if (!single && info.albumKind === 'single') single = fromService({ ...info, song: info.title || info.song }, 'single');
    if (!album && info.title && info.albumKind !== 'single') {
      let byName = null;
      try { byName = await mb.findAlbum(info.artist, info.title, true, info.albumKind === 'ep' ? 'ep' : 'album'); } catch { /* use the service's */ }
      album = byName || fromService(info, 'album');
    }
    // Neither: the song as a single is still something to rate.
    if (!single && !album) single = fromService(info, 'single');
    const results = [choice(single, 'single'), choice(album, 'album')].filter(Boolean);
    return { ok: true, kind: 'song', song: info.song, service, results };
  } catch (err) {
    const name = link.service === 'musicbrainz' ? 'MusicBrainz' : service;
    return { ok: false, error: err.name === 'TimeoutError' ? `${name} didn’t respond in time.` : `Couldn’t read that link from ${name} (${err.message}).` };
  }
}

module.exports = { looksLikeLink, parseLink, resolve, guessSong };
