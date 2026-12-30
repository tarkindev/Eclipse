'use strict';

const f = require('../fuzz');

/** A link taken apart, as src/core/links.js will hand it over. */
function apart(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return { href: u.toString(), web: /^https?:$/.test(u.protocol), host: u.hostname, parts: u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p)), i: u.searchParams.get('i'), v: u.searchParams.get('v') };
  } catch { return null; }
}

module.exports = async ({ same, old, blood }) => {
  f.reseed(83);
  const real = globalThis.fetch;
  const L = old('src/core/links.js');
  const F = old('src/core/files.js');
  const host = old('src/core/host.js');
  host.files = { name: (p) => p.split('/').pop(), folder: (p) => p.split('/').slice(0, -1).join('/') };

  const mbid = '3b1f9a50-1c6e-4b0e-9a53-0f2f3c1d2e4a';
  const hosts = ['music.apple.com', 'geo.music.apple.com', 'itunes.apple.com', 'open.spotify.com', 'play.spotify.com', 'www.deezer.com', 'deezer.com', 'artist-name.bandcamp.com', 'bandcamp.com', 'soundcloud.com', 'm.soundcloud.com', 'WWW.SoundCloud.com', 'youtu.be', 'www.youtube.com', 'music.youtube.com', 'm.youtube.com', 'musicbrainz.org', 'beta.musicbrainz.org', 'spotify.link', 'on.soundcloud.com', 'notdeezer.com', 'example.com', 'xmusic.apple.com'];
  const segs = ['us', 'gb', 'intl-de', 'en', 'album', 'track', 'song', 'watch', 'shorts', 'live', 'embed', 'playlist', 'sets', 'likes', 'Discover', 'release-group', 'release', 'recording', mbid, mbid.toUpperCase(), '1440650428', 'id1440650428', '4uLU6hMCjMI75M1A2tKUQC', 'dQw4w9WgXcQ', 's-AbC12', 's-', 'some-slug', 'some_slug--here', 'a%20b', '%E2%80%99s', 'b%2Fc', '%zz', 'ünï', '3', "it's(1)!*~"];
  const link = () => `${f.pick(['https://', 'https://', 'http://', 'ftp://', ' HTTPS://'])}${f.pick(hosts)}/${f.many(f.int(5), () => f.pick(segs)).join('/')}${f.pick(['', '', '/', '?i=1440650500', '?v=dQw4w9WgXcQ&t=3', '?v=short', '?i=abc', '?si=x#frag', '//'])}`;
  const good = () => f.pick([
    () => `https://music.apple.com/${f.pick(['us/', 'GB/', ''])}${f.pick(['album', 'song'])}/${f.pick(['slug/', ''])}${f.pick(['', 'id'])}14406504${f.int(90)}${f.pick(['', '?i=1440650500', '?i=x'])}`,
    () => `https://open.spotify.com/${f.pick(['', 'intl-de/'])}${f.pick(['album', 'track', 'playlist'])}/4uLU6hMCjMI75M1A2tKUQC?si=1`,
    () => `https://www.deezer.com/${f.pick(['', 'en/'])}${f.pick(['album', 'track'])}/3021${f.int(99)}`,
    () => `https://some-artist.bandcamp.com/${f.pick(['album', 'track'])}/${f.pick(segs)}`,
    () => `https://soundcloud.com/${f.pick(segs)}/${f.pick(segs)}${f.pick(['', '/s-AbC12', '/x'])}`,
    () => `https://${f.pick(['youtu.be/', 'www.youtube.com/watch?v=', 'music.youtube.com/watch?v=', 'youtube.com/shorts/', 'm.youtube.com/live/'])}${f.pick(['dQw4w9WgXcQ', 'dQw4w9WgXc', '-_4w9WgXcQ1'])}`,
    () => `https://musicbrainz.org/${f.pick(['release-group', 'release', 'recording', 'artist'])}/${f.pick([mbid, mbid.toUpperCase(), 'x'])}`,
  ])();
  const texts = [...f.many(30000, good), ...f.many(60000, link), ...f.many(3000, () => f.pick([f.mess, () => `spotify:${f.pick(['album', 'track', 'artist', 'Album'])}:${f.pick(['4uLU6hMCjMI75M1A2tKUQC', 'short', '4uLU6hMCjMI75M1A2tKUQC x', ''])}`, () => ' https://a b', () => 'http://'])())];
  same('looks like a link', texts, L.looksLikeLink, (t) => blood.call('link.looks', t));
  // (The old one threw on a badly escaped address, and pasting it did nothing.)
  same('link', texts, (t) => { try { return L.parseLink(t); } catch (err) { if (err instanceof URIError) return null; throw err; } }, (t) => blood.call('link.parse', t, apart(t)));
  const kinds = {}; for (const t of texts) { let l = null; try { l = L.parseLink(t); } catch { /* counted as none */ } const k = l ? l.service ? `${l.service} ${l.kind}` : 'short' : 'none'; kinds[k] = (kinds[k] || 0) + 1; }
  console.log('  covers', JSON.stringify(kinds));

  // A song's title as people write them.
  const T = () => f.pick([f.title, f.title, f.mess])();
  const quote = (t) => { const [a, b] = f.pick([['"', '"'], ['“', '”'], ["'", "'"], ['', ''], ['', '']]); return a + t + b; };
  const noise = () => f.pick([' (Official Video)', ' [Official Music Video]', ' (prod. X)', ' {HQ}', ' (Lyrics', ' (feat. Q)', ' [V2]', ' (OG)(leaked)', ' - Official Audio', ' | Lyrics', ' *unreleased*', '*Leaked* ', ' UNRELEASED', ' (Unreleased) [HD]', ' official music video', ' lyric', ' snippet', ' (4K Remaster)', ' - leak', ' – Official Video  ', '\u2028x', ' (freedom)']);
  const titles = f.many(40000, () => [f.pick([() => `${quote(f.artist())}${f.pick([' - ', ' – ', ' — ', '-', ' -', '  -  ', ' : '])}${quote(T())}`, () => `${f.artist()} ${quote(T())}`, T, () => f.pick([' - ', '" "', '- x', 'x -', '']), () => `${quote(f.artist())} - ${T()} - ${T()}`])() + f.many(f.pick([0, 1, 1, 2, 3]), noise).join(''), f.pick([f.artist(), `${f.artist()} - Topic`, `${f.artist()}VEVO`, `${f.artist()} Official`, 'VEVO', ' - Topic', 'x -Topic', '', f.mess(), 'A Official VEVO']), f.rnd() < 0.2]);
  same('guessing a song', titles, (x) => L.guessSong(...x), (x) => blood.call('link.guess', ...x));

  // Each service's answer, through the old module's own fetching. MusicBrainz finds nothing, so what the service said is what's offered.
  const img = () => f.pick(['https://a.test/x/100x100bb.jpg', 'https://a.test/x/100x100bb.png', 'https://a.test/100xbb.jpg', 'https://a.test/x100x100bb.jpg', '', undefined, 'http://a.test/i.jpg']);
  const day = () => f.pick(['2016-02-14', '1999', '', undefined, 'x']);
  const answers = f.many(4000, () => {
    const s = f.pick(['apple', 'deezer', 'deezer', 'spotify', 'embed', 'soundcloud']);
    const kind = f.pick(['album', 'song']);
    const name = () => f.pick([f.title(), f.title() + f.pick([' - Single', ' - EP', '']), '', undefined]);
    const id = kind === 'album' ? '1' : '2';
    if (s === 'apple') return { s, kind, text: `https://music.apple.com/us/${kind}/${id}1`, body: { results: f.pick([[], undefined, [{ wrapperType: f.pick(['track', 'collection']), artistName: f.maybe(0.9, f.artist, undefined), trackName: name(), collectionName: name(), artworkUrl100: img(), releaseDate: day() }]]) } };
    if (s === 'deezer') return { s, kind, text: `https://deezer.com/${kind === 'song' ? 'track' : 'album'}/1`, type: f.pick(['single', 'ep', 'album', 'compile', undefined]), body: kind === 'album' ? { id: 1, title: name(), artist: f.pick([{ name: f.artist() }, undefined]), release_date: day(), cover_xl: img(), record_type: f.pick(['single', 'ep', 'album', 'compile']) } : { id: 2, title: name(), title_short: f.pick([undefined, f.title()]), artist: { name: f.artist() }, release_date: day(), album: f.pick([{ id: 9, title: name(), cover_xl: img() }, undefined, { title: 'x' }]) } };
    if (s === 'spotify') return { s, kind, text: `https://open.spotify.com/${kind === 'song' ? 'track' : 'album'}/4uLU6hMCjMI75M1A2tKUQC`, body: kind === 'album' ? { name: name(), artists: f.pick([[{ name: f.artist() }], [], undefined]), images: f.pick([[{ url: img() }], [], undefined]), release_date: day(), album_type: f.pick(['single', 'album', 'compilation']) } : { name: name(), artists: [{ name: f.artist() }], album: f.pick([undefined, { name: name(), album_type: f.pick(['single', 'album', 'compilation']), release_date: day(), images: [{ url: img() }] }]) } };
    if (s === 'embed') { const e = f.maybe(0.95, () => ({ name: name(), title: f.title(), subtitle: f.artist(), artists: f.pick([[{ name: f.artist() }], [], undefined]), releaseDate: f.pick([{ isoString: '2016-02-14T00:00:00Z' }, null, undefined]), trackList: f.pick([undefined, [], [1], [1, 2, 3, 4]]), visualIdentity: f.pick([undefined, { image: f.many(f.int(4), () => ({ url: f.pick(['https://a.test/1', 'https://a.test/2', 'http://a', undefined]), maxWidth: f.pick([64, 300, 640, undefined]) })) }]) }), null); return { s, kind, text: `https://open.spotify.com/${kind === 'song' ? 'track' : 'album'}/4uLU6hMCjMI75M1A2tKUQC`, html: f.pick([`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity: e } } } } })}</script></html>`, `<script id="__NEXT_DATA__">${JSON.stringify({ props: { pageProps: { state: { data: { entity: e } } } } })}</script><script></script>`, '<script id="__NEXT_DATA__">{oops</script>', 'nothing']) }; }
    const by = f.artist(); return { s, kind: 'song', text: 'https://soundcloud.com/someone/song', body: { title: f.pick([`${T()} by ${by}`, `${by} - ${T()} by ${by}`, T(), '']), author_name: f.pick([by, undefined]), thumbnail_url: f.pick([img(), 'https://a.test/placeholder.png']) } };
  });
  const wait = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...x) => wait(fn, ms > 500 ? 0 : ms, ...x);
  const quiet = console.error; console.error = () => {};
  const was = new Map();
  try {
    for (const x of answers) {
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('musicbrainz.org')) return { status: 404, ok: false };
        if (x.type !== undefined && x.kind === 'song' && u.includes('/album/')) return { status: 200, ok: true, json: async () => ({ record_type: x.type }) };
        return { status: 200, ok: true, url: u, json: async () => structuredClone(x.body), text: async () => x.html };
      };
      was.set(x, await L.resolve(x.text, x.s === 'spotify' ? { spotify: { connected: () => true, api: async () => structuredClone(x.body) } } : {}));
    }
  } finally { globalThis.fetch = real; globalThis.setTimeout = wait; console.error = quiet; }
  const read = (x) => {
    if (x.s === 'apple') return blood.call('link.apple', x.body);
    if (x.s === 'deezer') return blood.call('link.deezer', x.kind, x.body, x.kind === 'song' && x.body.album && x.body.album.id ? x.type : '');
    if (x.s === 'spotify') return blood.call('link.spotify', x.kind, x.body);
    if (x.s === 'embed') return blood.call('link.embed', x.kind, x.html);
    return x.body.title ? blood.call('link.soundcloud', x.body, x.text) : null;
  };
  same('what a service says', answers, (x) => { const w = was.get(x); return w.ok ? w.results : 'none'; }, (x) => {
    const v = read(x);
    if (x.s === 'soundcloud') return !v || !v.song ? 'none' : [{ title: v.song, artist: v.artist, year: null, type: 'Single · Unreleased', image: v.image, genres: [], role: 'unreleased', link: v.url }];
    if (!v || !v.artist || !(v.kind === 'song' ? v.song : v.title)) return 'none';
    const give = (r) => ({ ...r, enriched: false });
    if (v.kind === 'album') return [blood.call('link.offer', v, 'album')];
    if (v.albumKind === 'single') return [give(blood.call('link.offer', { ...v, song: v.title || v.song }, 'single'))];
    return [give(blood.call('link.offer', v, v.title ? 'album' : 'single'))];
  });

  // Files: what their names say, and which make an album.
  const file = () => `${f.pick(['01 ', '1-03 ', '3. ', '21 ', '07', '7) ', '1.5 ', '003 ', '03_', '2 - ', '', '', ' 04 -  ', '11.', '01.-', '9 9 '])}${f.pick([T(), `${f.artist()} - ${T()}`, 'a_b__c', '', f.title().replace(/\s/g, '_')])}${f.pick(['.mp3', '.flac', '', '.', '.tar.ogg'])}`.replace(/\//g, '');
  same('a file’s name', f.many(40000, file), F.fromName, (n) => blood.call('file.name', n));
  const sets = f.many(6000, () => {
    const albums = f.many(2, () => [f.title(), f.artist()]);
    return f.many(f.int(12), (i) => { const [a, who] = f.pick(albums); const alone = f.rnd() < 0.2; return { file: `C:/${f.pick(['Music', 'music', 'B'])}/${f.pick(['1', '2', '10', 'x'])} ${i}.mp3`, title: f.title(), artist: f.pick([who, who, `${who} feat. ${f.artist()}`, `${who} (ft. Q)`, f.artist(), '']), albumArtist: f.maybe(0.3, who), album: alone ? '' : a + f.maybe(0.2, ' (Deluxe)'), track: f.int(5), disc: f.int(3), year: f.pick([null, 1997, 2016, 2016]), ms: 5, hasArt: f.rnd() < 0.3, heard: { track: 'h' } }; });
  });
  same('files that make an album', sets, F.group, (l) => blood.call('file.group', l.map((t) => ({ ...t, folder: host.files.folder(t.file) }))));
  same('an album as its files name it', sets.flatMap((l) => F.group(l)), F.asNamed, (i) => blood.call('file.named', i));
};
