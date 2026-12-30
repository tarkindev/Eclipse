'use strict';

// The modules that talk to services, whole: old and new are asked the same
// things, the network gives both the same made-up answers, and what they
// asked it for is compared along with what they made of it.

const f = require('../fuzz');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

/** One answer from a service, about more or less what was asked. */
function maker(about) {
  const near = () => f.maybe(0.7, () => about.title + f.maybe(0.25, () => f.pick(f.TAILS)), f.title);
  const song = () => f.maybe(0.6, () => about.song + f.maybe(0.25, () => f.pick(f.TAILS)), f.title);
  const who = () => f.maybe(0.8, () => about.artist, f.artist);
  const opt = (p, v) => f.maybe(p, v, undefined);
  const day = () => f.pick(['2016-02-14', '1999', '', undefined, 'x', '0099', '2016-02', '2007-09-11']);
  const art = () => f.pick(['https://a.test/x/100x100bb.jpg', 'https://a.test/x/100x100bb.png', 'https://a.test/100xbb.jpg', 'https://a.test/x100x100bb.jpg', '', undefined]);
  const picture = () => f.pick(['https://a.test/1', 'http://a.test/2', '', undefined]);
  const id = () => f.pick(['aaaaaaaa-1111-2222-3333-444444444444', 'bbbbbbbb-1111-2222-3333-444444444444', 'cccccccc-1111-2222-3333-444444444444']);
  const tags = () => f.pick([undefined, null, [], f.many(f.int(9), () => ({ name: f.pick(['rap', 'Hip Hop', 'seen live', '80s', 'art pop ', 'us', 'IDM']), count: f.pick([0, 1, 5, 33]) }))]);
  const credit = () => f.pick([[{ name: who(), artist: opt(0.5, () => ({ genres: tags(), tags: tags() })) }], [{ name: who(), joinphrase: ' & ' }, { name: f.artist() }], undefined]);
  const rg = () => ({ id: id(), title: near(), 'primary-type': f.pick(['Album', 'Single', 'EP', undefined]), 'secondary-types': f.pick([undefined, [], ['Live'], ['Compilation']]), 'first-release-date': day(), score: f.pick([100, 95, 60, undefined]), count: f.int(9), 'artist-credit': credit(), genres: tags(), tags: tags(), releases: f.pick([undefined, f.many(f.int(3), () => ({ id: 'r' }))]) });
  const links = () => f.many(f.int(5), () => ({ url: { resource: f.pick(['https://open.spotify.com/album/4uLU6hMCjMI75M1A2tKUQC', 'https://music.apple.com/us/album/1', 'https://www.deezer.com/album/3', 'https://deezer.com/album/4', 'https://music.youtube.com/playlist?list=x', 'https://x.test/a', 'http://OPEN.spotify.com/album/zzzzzzzzzzzz', 'nonsense']) } }));
  const release = () => ({ id: `r${f.int(9)}`, title: near(), date: day(), status: f.pick(['Official', 'Bootleg', undefined]), country: f.pick(['US', 'XW', '', undefined]), disambiguation: f.pick([undefined, 'deluxe', '']), 'cover-art-archive': f.pick([undefined, { front: true }, { front: false }]), relations: f.maybe(0.8, links, undefined), 'release-group': f.maybe(0.8, rg, undefined),
    media: f.pick([undefined, f.many(1 + f.int(3), () => ({ format: f.pick(['CD', 'Vinyl', 'DVD-Video', undefined, 'Digital Media']), tracks: f.many(f.int(5), () => ({ title: song(), length: f.pick([null, 200000]), recording: f.pick([undefined, { title: song(), length: 5000 }]) })) }))]) });
  const recording = () => ({ id: id(), title: song(), length: f.pick([undefined, null, 200000]), score: 100, 'artist-credit': credit(), releases: f.many(f.int(5), release) });
  const apple = () => ({ wrapperType: f.pick(['track', 'collection']), artistName: opt(0.95, who), trackName: opt(0.95, song), collectionName: opt(0.95, () => near() + f.pick(['', '', ' - Single', ' - EP'])), artworkUrl100: art(), releaseDate: f.pick(['2016-02-14T08:00:00Z', undefined, 'x']), previewUrl: opt(0.9, () => `https://audio-ssl.itunes.apple.com/${f.int(99)}.m4a`), discNumber: f.pick([1, 1, 2, undefined]), trackNumber: f.pick([1, 2, 7, undefined]), trackViewUrl: f.pick(['https://music.apple.com/us/album/1?i=2', 'https://x.test', undefined]), collectionViewUrl: f.pick(['https://music.apple.com/us/album/1', 'http://music.apple.com/1', undefined]) });
  const deezer = () => ({ id: f.int(99), title: f.maybe(0.5, near, song), title_short: opt(0.4, song), link: f.pick(['https://www.deezer.com/album/1', 'https://www.deezer.com/track/1', 'https://evil.test', undefined]), artist: opt(0.95, () => ({ name: who() })), album: opt(0.9, () => ({ id: f.pick([0, 9]), title: near(), cover_xl: art() })), preview: opt(0.9, () => `https://cdns-preview-a.dzcdn.net/${f.int(99)}.mp3`), disk_number: f.pick([1, 2, undefined]), track_position: f.pick([1, 5, undefined]), md5_image: f.pick(['abc', '', 'abc']), cover_big: f.pick(['https://cdn-images.dzcdn.net/images/cover/a/500x500-000000-80-0-0.jpg', '', 'https://a.test/b']), cover_medium: f.pick(['https://a.test/m', undefined]), record_type: f.pick(['album', 'single', 'ep', undefined]), release_date: day() });
  const spotifyAlbum = () => ({ id: f.pick(['4uLU6hMCjMI75M1A2tKUQC', 'short', 'bad id here!', undefined]), name: near(), artists: f.pick([[{ name: who() }], [{ name: f.artist() }, { name: who() }], [], undefined]), images: f.pick([undefined, [], f.many(3, (i) => ({ url: picture(), width: [640, 300, 64][i] })), [{ url: picture() }], f.many(4, () => ({ url: `https://a.test/${f.int(9)}`, width: f.pick([64, 300, 320, 640, undefined, 300]) }))]), album_type: f.pick(['album', 'single', 'compilation']), release_date: day() });
  const spotifyTrack = () => ({ id: f.pick(['4uLU6hMCjMI75M1A2tKUQC', undefined, 'x_x']), uri: opt(0.5, 'spotify:track:x'), name: opt(0.95, song), duration_ms: f.pick([200000, 29000, 0, undefined, 1234.6]), artists: f.pick([[{ name: who() }], [{ name: who() }, null, { name: '' }, { name: f.artist() }], [], undefined]), album: opt(0.9, spotifyAlbum) });
  const some = (n, make) => f.pick([undefined, [], f.many(1 + f.int(n), make), f.many(1 + f.int(n), make), f.many(1 + f.int(n), make)]);
  return {
    song, near, who, spotifyTrack, spotifyAlbum, art, id,
    /** What the address asked for gets. */
    answer(url) {
      const u = new URL(url);
      const x = f.rnd();
      if (x < 0.02) return { status: 404 };
      if (x < 0.04) return { status: 500 };
      if (u.hostname === 'musicbrainz.org') {
        const p = u.pathname.replace('/ws/2/', '');
        if (p === 'release-group/') return { body: { 'release-groups': some(9, rg) } };
        if (p === 'recording/') return { body: { recordings: some(8, recording) } };
        if (p === 'artist/') return { body: { artists: some(4, () => ({ id: id(), name: who(), score: f.pick([100, 90, 50]), 'sort-name': 'x', aliases: f.pick([undefined, [{ name: who() }]]) })) } };
        if (p === 'release') return { body: { releases: some(6, release), 'release-count': 3 } };
        if (p === 'url') return { body: { relations: some(4, () => ({ [f.pick(['release_group', 'release', 'recording'])]: { id: id() } })) } };
        if (p.startsWith('release-group/')) return { body: rg() };
        if (p.startsWith('recording/')) return { body: { ...recording(), title: song() } };
        if (p.startsWith('artist/')) return { body: { id: id(), genres: tags(), tags: tags() } };
        if (p.startsWith('release/')) return { body: release() };
      }
      if (u.hostname === 'itunes.apple.com') return { body: f.maybe(0.95, () => ({ results: some(12, apple) }), null) };
      if (u.hostname === 'api.deezer.com') return x < 0.07 ? { body: { error: { code: f.pick([800, 4]), message: 'Quota limit exceeded' } } } : /search/.test(u.pathname) ? { body: { data: some(12, deezer) } } : { body: deezer() };
      if (u.hostname === 'coverartarchive.org') return { status: f.pick([200, 307, 404, 500]) };
      if (u.hostname === 'ws.audioscrobbler.com') return { body: f.pick([{ error: 6, message: 'x' }, { topalbums: { album: { name: 'One', artist: { name: 'X' }, playcount: '9' } } }, { topalbums: {} }, ...f.many(6, () => ({ topalbums: { album: f.many(f.int(9), () => ({ name: f.pick([near(), '', undefined]), artist: f.pick([{ name: who() }, { '#text': who() }, undefined]), playcount: f.pick(['1', '3', 12, '99', undefined, 'x']), image: f.pick([undefined, 'x', f.many(4, (i) => ({ size: ['small', 'medium', 'large', 'extralarge'][i], '#text': f.pick(['', 'https://l.test/a.png', 'https://l.test/2a96cbd8b46e442fc41c2b86b821562f.png']) }))]) })) } }))]) };
      if (u.hostname === 'open.spotify.com') return { text: `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: { name: f.maybe(0.5, near, song), title: near(), subtitle: who(), artists: [{ name: who() }], releaseDate: { isoString: '2016-02-14T00:00:00Z' }, trackList: f.many(f.int(4), () => 1), visualIdentity: { image: [{ url: 'https://a.test/1', maxWidth: 300 }] } } } } } } })}</script></html>` };
      if (u.pathname === '/oembed') return { body: { title: f.pick([`${about.song} by ${about.artist}`, `${about.artist} - ${about.song} (Official Video)`, song()]), author_name: f.pick([about.artist, `${about.artist} - Topic`]), thumbnail_url: picture() } };
      if (u.hostname === 'api.spotify.com') {
        if (/search/.test(u.pathname)) return { body: { [`${u.searchParams.get('type')}s`]: { items: some(8, () => f.maybe(0.95, u.searchParams.get('type') === 'track' ? spotifyTrack : spotifyAlbum, null)) } } };
        return { body: /albums/.test(u.pathname) ? spotifyAlbum() : spotifyTrack() };
      }
      if (/img\.youtube|i\.ytimg/.test(u.hostname)) return { status: f.pick([200, 404]) };
      return { status: 404 };
    },
  };
}

module.exports = async ({ same, old, now, outcome }) => {
  f.reseed(1107);
  const real = { fetch: globalThis.fetch, wait: globalThis.setTimeout, error: console.error, now: Date.now };
  const sides = [(m) => old(`src/core/${m}`), (m) => now(`src/core/${m}`)];
  for (const load of sides) Object.assign(load('host'), { files: { name: (p) => p.split('/').pop(), folder: (p) => p.split('/').slice(0, -1).join('/'), open: async () => { throw new Error('gone'); } } });
  let asked = []; let about = null; let salt = 0; let failing = false;
  // The same address in the same case gets the same answer, whoever asks.
  const reply = (url) => {
    const seed = crypto.createHash('sha256').update(`${salt}|${url}`).digest().readInt32LE();
    f.reseed(seed);
    return maker(about).answer(url);
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url); asked.push(`${init.method || 'GET'} ${u}`);
    const r = reply(u);
    if (r.status === 500 || r.status === 404) failing = true;
    return new Response(r.status === 307 || r.status === 404 || r.status === 500 ? null : r.text !== undefined ? r.text : JSON.stringify(r.body === undefined ? null : r.body), { status: r.status || 200 });
  };
  globalThis.setTimeout = (fn, ms, ...x) => real.wait(fn, ms > 100 ? 0 : ms, ...x);
  console.error = () => {};
  const T0 = Date.UTC(2026, 5, 1);
  // What each module is asked. The clock moves on for every case, so nothing remembered from the last one is used.
  const spotify = (on) => ({ connected: () => on, api: async (url) => { asked.push(url); const r = reply(url); if (r.status) throw new Error(`HTTP ${r.status}`); return r.body; } });
  const mbid = 'aaaaaaaa-1111-2222-3333-444444444444';
  const album = () => ({ title: about.title, artist: about.artist, mbid: f.maybe(0.6, mbid), type: 'Album' });
  const QUESTIONS = {
    'searching covers': () => { const a = f.maybe(0.95, album, () => ({ title: '', artist: '' })); const p = f.pick(['itunes', 'deezer', 'caa', 'itunes', 'deezer', 'x']); const q = f.maybe(0.3, f.word); return (load) => load('covers').search(p, a, q); },
    'automatic covers': () => { const a = album(); const p = f.pick(['itunes', 'deezer', 'caa', 'x']); return (load) => load('covers').autoCover(a, p); },
    'where music plays': () => { const a = album(); const p = f.pick(['spotify', 'spotify', 'apple', 'deezer', 'youtube']); const s = f.maybe(0.5, () => ({ title: about.song, artist: about.artist }), null); const on = f.rnd() < 0.7; return (load) => load('playback').target(p, a, s, { spotify: spotify(on) }); },
    previews: () => { const w = { artist: about.artist, album: about.title, track: f.maybe(0.6, about.song, undefined) }; return (load) => load('previews').search(w, true); },
    'Last.fm': () => (load) => load('lastfm').getTopAlbums('key', 'someone'),
    links: () => { const t = f.pick(['https://music.apple.com/us/album/1', 'https://music.apple.com/us/album/1?i=2', 'https://open.spotify.com/album/4uLU6hMCjMI75M1A2tKUQC', 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC', 'https://www.deezer.com/album/1', 'https://www.deezer.com/track/1', 'https://a.bandcamp.com/album/some-album', 'https://a.bandcamp.com/track/some-song', 'https://soundcloud.com/a/b', 'https://youtu.be/dQw4w9WgXcQ', `https://musicbrainz.org/release-group/${mbid}`, `https://musicbrainz.org/release/${mbid}`, `https://musicbrainz.org/recording/${mbid}`, 'nonsense', 'https://x.test/a']); const on = f.rnd() < 0.5; return (load) => load('links').resolve(t, { spotify: spotify(on) }); },
    'what a file is': () => { const kind = f.pick(['album', 'song', 'song']); const item = { kind, title: f.maybe(0.95, kind === 'album' ? about.title : about.song), artist: f.maybe(0.95, about.artist), album: f.maybe(0.6, about.title), year: 2016, tracks: f.many(1 + f.int(9), () => ({ title: 'x', ms: 1 })) }; return (load) => load('files').lookUp(item, load('musicbrainz')); },
    'a file without tags': () => { const n = `C:/m/${f.pick(['01 ', '1-03 ', ''])}${about.artist.replace(/\//g, '')} - ${about.song.replace(/\//g, '')}.mp3`; return (load) => load('files').describe(n); },
    'MusicBrainz songs': () => { const h = f.maybe(0.5, about.title); return (load) => load('musicbrainz').findSong(about.artist, about.song, h); },
    'MusicBrainz artists': () => { const n = f.pick([about.artist, `${about.artist} & ${f.artist()}`, `${about.artist} feat. X`, '', about.artist]); return (load) => load('musicbrainz').artistGenres(n); },
    'MusicBrainz the rest': () => { const k = f.pick(['recordingSong', 'releaseGroupOf', 'urlLinks', 'streamingLinks', 'releaseCovers', 'trackList', 'lookupAlbum']); return (load) => load('musicbrainz')[k](mbid); },
    'MusicBrainz searches': () => { const k = f.pick(['searchAlbums', 'searchSongs']); const q = f.pick([about.title, about.artist, `${about.song} ${about.artist}`, '', '  ']); const kind = f.pick(['album', 'single', 'all', undefined]); return (load) => load('musicbrainz')[k](q, k === 'searchAlbums' ? kind : undefined); },
    'what Spotify played': () => { const m = maker(about); const body = f.pick([null, {}, { items: 'x' }, ...f.many(9, () => ({ items: f.many(f.pick([3, 9, 50]), () => f.maybe(0.95, () => ({ track: f.maybe(0.95, m.spotifyTrack, null), played_at: f.maybe(0.95, () => new Date(T0 - f.int(9e8)).toISOString(), 'x') }), null)) }))]); return async (load) => load('spotifysync').playsFromRecent(body, T0); },
    'what Spotify is playing': () => { const m = maker(about); const body = f.pick([null, ...f.many(14, () => ({ item: f.maybe(0.95, m.spotifyTrack, null), currently_playing_type: f.pick(['track', 'track', 'track', 'episode']), is_playing: f.pick([true, false, undefined]), progress_ms: f.pick([0, 5000, 1e9, undefined, -4, 77.7]) }))]); return async (load) => { const keep = globalThis.fetch; globalThis.fetch = async () => new Response(JSON.stringify(body)); try { return await load('spotifysync').SpotifySync.prototype.nowPlaying.call({ accessToken: async () => 'x' }); } finally { globalThis.fetch = keep; } }; },
  };
  const count = {};
  try {
    for (const [name, make] of Object.entries(QUESTIONS)) {
      const list = []; const got = [new Map(), new Map()]; let found = 0;
      for (let i = 0; i < 700; i++) {
        f.reseed(700000 + i + name.length * 10000);
        about = { title: f.title(), artist: f.artist(), song: f.title() };
        salt = `${name}${i}`; Date.now = () => T0 + i * 40 * DAY;
        const ask = make(); const x = { i, about }; list.push(x);
        for (const s of [0, 1]) {
          asked = [];
          let r; try { r = { gave: await ask(sides[s]) }; } catch (err) { r = { threw: err.message }; }
          // When one of two requests fails, the other is still on its way.
          if (failing) { const mine = asked; asked = []; for (let n = -1; n !== asked.length;) { n = asked.length; await new Promise((go) => real.wait(go, 12)); } asked = mine; failing = false; }
          got[s].set(x, { ...r, asked: asked.sort() });
        }
        const g = got[0].get(x).gave; if (g && JSON.stringify(g).length > 60) found++;
      }
      same(name, list, (x) => { const r = got[0].get(x); if (/^Cannot read prop|not iterable/.test(r.threw)) throw new Error(r.threw); return r; }, (x) => got[1].get(x));
      count[name] = found;
    }
  } finally { globalThis.fetch = real.fetch; globalThis.setTimeout = real.wait; console.error = real.error; Date.now = real.now; }
  console.log('  with something found:', Object.entries(count).map(([k, n]) => `${k} ${n}`).join(', '));

  // The small ones.
  f.reseed(77);
  const covers = f.many(4000, () => f.pick([
    () => `https://coverartarchive.org/${f.pick(['release-group', 'release', 'RELEASE'])}/${f.pick(['aaaaaaaa-1111-2222-3333-444444444444', 'AAAAAAAA-1111-2222-3333-444444444444', 'x'])}/front${f.pick(['', '-250', '-500', '-', '-x', '/'])}`,
    () => `https://is1-ssl.mzstatic.com/image/thumb/${f.pick(['a', '1x1', '10x10bb.jpg'])}/${f.pick(['100x100bb.jpg', '600x600bb.jpg', '100x100bb.png', 'x100bb.jpg', '100x100bb.jpg?x', '100x100bbb.jpg', '3000x3000-999.jpg'])}`,
    () => `https://${f.pick(['cdn-images.dzcdn.net', 'e-cdns-images.dzcdn.net', 'api.deezer.com'])}/images/cover/${f.pick(['abc', '5x5-a', ''])}/${f.pick(['250x250-000000-80-0-0.jpg', '500x500-000000-80-0-0.png', '250x250.jpg', '250x-1.jpg', '1x1-.jpg'])}`,
    () => f.pick(['', 'https://i.scdn.co/image/x', 'eclipse-cover://local/x.jpg', 'http://coverartarchive.org/release/x/front', 'https://coverartarchive.org', 'https://lastfm.freetls.fastly.net/i/u/300x300/a.png']),
  ])());
  same('larger covers', covers, (u) => sides[0]('covers').largerVersions(u), (u) => sides[1]('covers').largerVersions(u));
  same('whose picture', covers, (u) => sides[0]('covers').providerOf(u), (u) => sides[1]('covers').providerOf(u));
  const texts = [...f.many(4000, f.word), ...f.many(200, f.odd), 'x'.repeat(300), 'a<b>:"/\\|?*\u0001c.', '...', 'CON', '👑'.repeat(90)];
  same('a card’s file name', texts, (t) => sides[0]('share').safeFileName(t), (t) => sides[1]('share').safeFileName(t));
  same('words for Spotify', texts, (t) => sides[0]('spotify').cleanQuery(t), (t) => sides[1]('spotify').cleanQuery(t));

  // What's playing elsewhere, one change after another.
  const people = sides.map((load) => {
    const { Elsewhere } = load('elsewhere');
    const friends = Object.assign(new EventEmitter(), { relay: null, artOf: (me, r) => (r ? `art of ${r.title}` : '') }); const sp = Object.assign(new EventEmitter(), { seesPlaying: () => false });
    const e = new Elsewhere({ spotify: sp, friends, me: () => 'me' });
    const said = []; for (const k of ['change', 'state', 'poll', 'art', 'update']) e.on(k, () => said.push(k));
    return { e, friends, said };
  });
  const songs = f.many(5, () => ({ title: f.title(), artist: f.artist(), album: f.title() }));
  const steps = f.many(6000, () => {
    const at = T0 + f.int(20000);
    const p = () => ({ ...f.pick(songs), playing: f.rnd() < 0.6, positionMs: f.int(9000), durationMs: f.pick([200000, 0]), receivedAt: at });
    return { relay: f.maybe(0.6, () => ({ ...p(), device: f.pick(['a', 'b']), app: f.pick(['Eclipse', 'Spotify', '', undefined, 'eclipse']), albumArtist: f.pick([undefined, 'X']) }), null), mine: f.maybe(0.6, () => ({ status: 'active', remote: 'spotify', trackKey: `s${f.int(4)}`, appName: 'Spotify', ...p() }), { status: 'empty' }) };
  });
  const told = people.map(({ e, friends, said }) => steps.map((x) => { friends.relay = x.relay; e.onSpotify = x.mine; said.length = 0; Date.now = () => T0; try { e.choose(); } finally { Date.now = real.now; } const { state, polledAt } = e; return JSON.parse(JSON.stringify({ state, polledAt, said })); }));
  const place = new Map(steps.map((x, i) => [x, i]));
  same('playing elsewhere', steps, (x) => told[0][place.get(x)], (x) => told[1][place.get(x)]);
};
const DAY = 86400000;
