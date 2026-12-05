'use strict';

// Add to the library from a link: paste an Apple Music, Spotify, Deezer,
// Bandcamp or MusicBrainz link to an album, single or song into the search box.
//
// Each service's link is read for its artist, title and (for a song) the
// album it's on, then matched on MusicBrainz so it gets genres, a track list
// and a cover like anything added from search. A song link offers both its
// single and its album. When MusicBrainz has no match, the service's own
// details are offered instead.
//
// Apple (iTunes lookup) and Deezer have public APIs. Spotify's Web API is used
// when Spotify sync is connected; otherwise its public page is read. Bandcamp
// pages carry their details as JSON-LD.

const mb = require('./musicbrainz');

const PAGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Short links that redirect to a full one.
const SHORT_HOSTS = /^(spotify\.link|link\.deezer\.com|deezer\.page\.link)$/i;

const yearOf = (d) => parseInt(String(d || '').slice(0, 4), 10) || null;
const TYPE_NAMES = { single: 'Single', ep: 'EP', album: 'Album', compilation: 'Album · Compilation' };
const kindOfName = (name) => { const m = /\s+-\s+(single|ep)$/i.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };

/** Whether text looks like a link this module might handle. */
function looksLikeLink(text) {
  return /^(https?:\/\/\S+|spotify:(album|track):\w+)$/i.test(String(text || '').trim());
}

/**
 * What a link points at, without fetching anything:
 * { service, kind: 'album' | 'song' | 'release' | 'recording', id, country? },
 * { short: url } for a short link to follow, or null.
 */
function parseLink(text) {
  const raw = String(text || '').trim();
  const uri = /^spotify:(album|track):([A-Za-z0-9]{10,40})$/.exec(raw);
  if (uri) return { service: 'spotify', kind: uri[1] === 'track' ? 'song' : 'album', id: uri[2] };
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const parts = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));

  if (SHORT_HOSTS.test(host)) return { short: u.toString() };

  if (/(^|\.)music\.apple\.com$/.test(host) || host === 'itunes.apple.com') {
    // /{country}/album/{slug}/{id}?i={song}, /{country}/song/{slug}/{id}; the slug is optional.
    const country = /^[a-z]{2}$/i.test(parts[0] || '') ? parts[0].toLowerCase() : 'us';
    const at = parts.findIndex((p) => p === 'album' || p === 'song');
    if (at < 0) return null;
    const id = [...parts.slice(at + 1)].reverse().map((p) => p.replace(/^id/, '')).find((p) => /^\d+$/.test(p));
    if (!id) return null;
    const songId = u.searchParams.get('i');
    if (parts[at] === 'song') return { service: 'apple', kind: 'song', id, country };
    if (songId && /^\d+$/.test(songId)) return { service: 'apple', kind: 'song', id: songId, country };
    return { service: 'apple', kind: 'album', id, country };
  }

  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    const at = parts.findIndex((p) => p === 'album' || p === 'track');
    const id = at >= 0 && parts[at + 1];
    if (!id || !/^[A-Za-z0-9]{10,40}$/.test(id)) return null;
    return { service: 'spotify', kind: parts[at] === 'track' ? 'song' : 'album', id };
  }

  if (host === 'deezer.com' || /\.deezer\.com$/.test(host)) {
    const at = parts.findIndex((p) => p === 'album' || p === 'track');
    const id = at >= 0 && parts[at + 1];
    if (!id || !/^\d+$/.test(id)) return null;
    return { service: 'deezer', kind: parts[at] === 'track' ? 'song' : 'album', id };
  }

  if (/\.bandcamp\.com$/.test(host)) {
    if (parts[0] !== 'album' && parts[0] !== 'track') return null;
    return { service: 'bandcamp', kind: parts[0] === 'track' ? 'song' : 'album', id: `https://${host}/${parts[0]}/${encodeURIComponent(parts[1] || '')}` };
  }

  if (host === 'musicbrainz.org' || /\.musicbrainz\.org$/.test(host)) {
    const kinds = { 'release-group': 'album', release: 'release', recording: 'recording' };
    const kind = kinds[parts[0]];
    if (!kind || !MBID.test(parts[1] || '')) return null;
    return { service: 'musicbrainz', kind, id: parts[1].toLowerCase() };
  }
  return null;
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
  const body = await getJSON(`https://itunes.apple.com/lookup?${new URLSearchParams({ id: link.id, country: link.country })}`);
  const r = body && (body.results || [])[0];
  if (!r) return null;
  const image = r.artworkUrl100 ? String(r.artworkUrl100).replace(/\/\d+x\d+bb\.(jpg|png)$/, '/600x600bb.jpg') : '';
  const base = { artist: r.artistName || '', year: yearOf(r.releaseDate), image };
  if (r.wrapperType === 'track') {
    return { ...base, kind: 'song', song: r.trackName || '', title: mb.stripKind(r.collectionName), albumKind: kindOfName(r.collectionName) || 'album' };
  }
  return { ...base, kind: 'album', title: mb.stripKind(r.collectionName), type: kindOfName(r.collectionName) || 'album' };
}

async function fromDeezer(link) {
  const check = (b) => { if (b && b.error) { if (b.error.code === 800) return null; throw new Error(b.error.message || 'Deezer error'); } return b; };
  if (link.kind === 'album') {
    const a = check(await getJSON(`https://api.deezer.com/album/${link.id}`));
    if (!a) return null;
    return { kind: 'album', artist: (a.artist && a.artist.name) || '', title: a.title || '', year: yearOf(a.release_date), image: a.cover_xl || '', type: a.record_type || '' };
  }
  const t = check(await getJSON(`https://api.deezer.com/track/${link.id}`));
  if (!t) return null;
  let albumKind = '';
  if (t.album && t.album.id) {
    try { const a = check(await getJSON(`https://api.deezer.com/album/${t.album.id}`)); albumKind = (a && a.record_type) || ''; } catch { /* the song alone is enough */ }
  }
  return {
    kind: 'song', artist: (t.artist && t.artist.name) || '', song: t.title_short || t.title || '', title: (t.album && t.album.title) || '',
    year: yearOf(t.release_date), image: (t.album && t.album.cover_xl) || '', albumKind,
  };
}

async function fromSpotifyApi(link, spotify) {
  if (link.kind === 'album') {
    const a = await spotify.api(`https://api.spotify.com/v1/albums/${link.id}`);
    return {
      kind: 'album', artist: ((a.artists || [])[0] || {}).name || '', title: a.name || '', year: yearOf(a.release_date),
      image: ((a.images || [])[0] || {}).url || '', type: a.album_type || '',
    };
  }
  const t = await spotify.api(`https://api.spotify.com/v1/tracks/${link.id}`);
  const al = t.album || {};
  return {
    kind: 'song', artist: ((t.artists || [])[0] || {}).name || '', song: t.name || '', title: al.name || '', year: yearOf(al.release_date),
    image: ((al.images || [])[0] || {}).url || '', albumKind: al.album_type || '',
  };
}

/**
 * Spotify's embed page, the one its web player shows inside other sites. The
 * full page is an empty app shell, but the embed carries the details as JSON:
 * a track's name, artists and release date (not its album), an album's name,
 * artist (`subtitle`) and track list.
 */
async function fromSpotifyPage(link) {
  const page = await getPage(`https://open.spotify.com/embed/${link.kind === 'song' ? 'track' : 'album'}/${link.id}`);
  if (!page) return null;
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(page.html);
  let e = null;
  try { e = JSON.parse(data[1]).props.pageProps.state.data.entity; } catch { return null; }
  if (!e) return null;
  const images = ((e.visualIdentity && e.visualIdentity.image) || []).filter((i) => i && /^https:/.test(i.url || ''));
  const image = (images.sort((x, y) => (y.maxWidth || 0) - (x.maxWidth || 0))[0] || {}).url || '';
  const artist = ((e.artists || [])[0] || {}).name || e.subtitle || '';
  const year = yearOf(e.releaseDate && e.releaseDate.isoString);
  const name = e.name || e.title || '';
  if (link.kind === 'album') {
    // Spotify calls a release of up to three songs a single.
    const count = Array.isArray(e.trackList) ? e.trackList.length : 0;
    return { kind: 'album', artist, title: name, year, image, type: count && count <= 3 ? 'single' : '' };
  }
  return { kind: 'song', artist, song: name, title: '', year, image, albumKind: '' };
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
function bandcampGuess(link) {
  const u = new URL(link.id);
  const words = (s) => decodeURIComponent(s || '').replace(/[-_]+/g, ' ').trim();
  const artist = words(u.hostname.split('.')[0]);
  const title = words(u.pathname.split('/')[2]);
  return link.kind === 'album'
    ? { kind: 'album', artist, title, year: null, image: '', type: '' }
    : { kind: 'song', artist, song: title, title: '', year: null, image: '', albumKind: '' };
}

// ---------------------------------------------------------------------------

/** A MusicBrainz match as a choice: already looked up in full, so nothing to tag later. */
const choice = (album, role) => album && { ...album, enriched: Boolean(album.mbid), role };

/** A choice for the window: an album as search gives it, with what it is (`role`). */
function fromService(info, role) {
  const title = role === 'single' ? info.song : info.title;
  const kind = role === 'single' ? 'single' : info.kind === 'album' ? (info.type || 'album') : (info.albumKind || 'album');
  return { title, artist: info.artist, year: info.year, type: TYPE_NAMES[kind] || 'Album', image: info.image, genres: [], role };
}

/**
 * Resolve a link to the albums it could add.
 * @returns {Promise<{ ok: true, kind: 'album' | 'song', song?: string, service: string, results: object[] } | { ok: false, error: string }>}
 *   results carry `role`: 'album' for an album link, else 'single' or 'album'.
 */
async function resolve(text, { spotify } = {}) {
  let link = parseLink(text);
  if (link && link.short) {
    try {
      const res = await fetch(link.short, { headers: { 'User-Agent': PAGE_UA }, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
      link = parseLink(res.url) || parseLink((/https:\/\/open\.spotify\.com\/[^"'\s<>]+/.exec(await res.text()) || [])[0]);
    } catch { link = null; }
  }
  if (!link) return { ok: false, error: 'Eclipse can’t read that link. Paste a link to an album, single or song on Apple Music, Spotify, Deezer, Bandcamp or MusicBrainz.' };
  const service = { apple: 'Apple Music', spotify: 'Spotify', deezer: 'Deezer', bandcamp: 'Bandcamp', musicbrainz: 'MusicBrainz' }[link.service];

  try {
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

module.exports = { looksLikeLink, parseLink, resolve };
