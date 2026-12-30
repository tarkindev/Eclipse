'use strict';

const f = require('../fuzz');

module.exports = async ({ same, old, blood }) => {
  f.reseed(61);
  const mb = old('src/core/musicbrainz.js');
  const word = () => f.pick([f.title, f.title, f.title, f.mess])();
  const credit = (who) => f.pick([[{ name: who }], [{ name: who, joinphrase: ' & ' }, { name: f.artist() }], undefined, [{ name: who, joinphrase: '' }]]);
  const tags = () => f.pick([undefined, null, [], f.many(f.int(12), () => ({ name: f.pick(['rap', 'Hip Hop', 'seen live', '80s', '1997', '1997s', '19971', 'favorite albums', 'Favourites', 'My Music', 'mystic', 'us', 'usbm', 'cd', 'art pop ', ' Vinyl', 'best of 2010', '', 'ÉLECTRO', 'albums i own', 'female vocalists']), count: f.pick([0, 1, 2, 5, 9, 33, undefined, -1]) }))]);
  const date = () => f.pick(['', undefined, '1999', '2016-02-14', '2016-02', '2007-09-11', '1973-03-01']);
  const names = f.many(8, () => [f.title(), f.artist()]);
  const rg = () => { const [t, a] = f.pick(names); return { id: `rg${f.int(12)}`, title: f.maybe(0.9, () => t + f.maybe(0.3, () => f.pick(f.TAILS)), undefined), 'artist-credit': credit(a), 'first-release-date': date(), 'primary-type': f.pick(['Album', 'EP', 'Single', 'Single', undefined, null, 'Other']), 'secondary-types': f.pick([undefined, [], [], ['Live'], ['Compilation', 'Live']]), genres: tags(), tags: tags(), score: f.pick([100, 100, 98, 60, undefined]), count: f.pick([0, 1, 1, 7, 60, undefined]), releases: f.pick([undefined, [], f.many(f.int(3), () => ({ status: f.pick(['Official', 'Bootleg', undefined]) }))]) }; };
  const recording = () => { const [t, a] = f.pick(names); return { id: 'r', title: f.maybe(0.95, t, undefined), length: f.pick([undefined, null, 1000 * f.int(400), 1000 * f.int(400)]), video: f.rnd() < 0.05, score: f.pick([100, 95, 80, undefined]), 'artist-credit': credit(a), releases: f.pick([undefined, ...f.many(5, () => f.many(f.int(7), () => ({ title: f.title(), status: f.pick(['Official', 'Official', 'Bootleg', undefined]), date: date(), 'artist-credit': f.maybe(0.3, () => credit(a), undefined), 'release-group': f.maybe(0.95, rg, undefined) })))]) }; };
  const release = () => ({ id: `r${f.int(9)}`, title: f.maybe(0.9, f.title, undefined), date: date(), country: f.pick(['US', '', undefined]), disambiguation: f.pick([undefined, 'deluxe']), 'cover-art-archive': f.pick([undefined, { front: true }, { front: true }, { front: true, darkened: true }, { front: false }]), relations: f.pick([undefined, f.many(f.int(4), () => ({ url: f.pick([undefined, {}, { resource: `https://x.test/${f.int(6)}` }]) }))]), media: f.pick([undefined, ...f.many(6, () => f.many(1 + f.int(2), () => ({ format: f.pick(['CD', 'Vinyl', 'DVD-Video', 'Blu-ray', undefined, 'Digital Media']), tracks: f.pick([undefined, ...f.many(5, () => f.many(f.int(5), () => ({ title: f.pick([f.title(), '', undefined, ' x ']), length: f.pick([null, 1000 * f.int(300)]), recording: f.pick([undefined, { title: f.title(), length: f.pick([null, 5000]) }]) })))]) })))]) });

  // The old functions do their own fetching: they're given these answers, and what they asked is compared too.
  const real = globalThis.fetch;
  const wait = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...x) => wait(fn, ms > 500 ? 0 : ms, ...x);
  let asked = []; let answers = [];
  globalThis.fetch = async (url) => { const u = new URL(url); asked.push(u.searchParams.get('query')); return { status: 200, ok: true, json: async () => answers.shift() ?? {} }; };
  const was = new Map();
  const before = async (list, answersFor, ask) => { for (const x of list) { asked = []; answers = answersFor(x).map((a) => structuredClone(a)); try { was.set(x, { v: await ask(x) }); } catch (err) { was.set(x, { threw: err }); } was.get(x).asked = asked; } };
  const got = (x) => { const w = was.get(x); if (w.threw) throw w.threw; return w; };
  try {
    const typed = () => f.pick([word, () => `${f.pick(names)[0]} ${f.artist()}`, () => f.pick(names)[0], () => 'AC/DC "back" && (black) || a+b', () => ` ${'long '.repeat(60)}`])();
    const searches = f.many(1500, () => ({ q: typed(), kind: f.pick(['album', 'single', 'all', undefined]), body: f.pick([{}, null, ...f.many(9, () => ({ 'release-groups': f.many(f.int(18), rg) }))]) }));
    await before(searches, (x) => [x.body], async (x) => mb.searchAlbums(x.q, x.kind));
    same('album search', searches, (x) => { const w = got(x); return { asked: w.asked[0] || '', v: w.v }; }, (x) => { const asks = blood.call('mb.searchFor', x.q, x.kind); return { asked: asks, v: asks ? blood.call('mb.search', x.body, x.kind) : [] }; });

    const songs = f.many(1500, () => ({ q: typed(), body: { recordings: f.many(f.int(25), recording) } }));
    await before(songs, (x) => [x.body], async (x) => mb.searchSongs(x.q));
    same('song search', songs, (x) => { const w = got(x); return { asked: w.asked[0] || '', v: w.v }; }, (x) => { const asks = blood.call('mb.songsFor', x.q); return { asked: asks, v: asks ? blood.call('mb.songs', x.body, x.q) : [] }; });

    const finds = f.many(2500, () => { const [t, a] = f.pick(names); return { artist: a, title: t + f.maybe(0.3, () => f.pick([' - Single', ' - EP', ' (Deluxe Edition)', ' [Version]'])), kind: f.pick(['album', 'single', 'ep']), body: { 'release-groups': f.many(f.int(9), rg) }, full: { ...rg(), genres: f.pick([[], tags()]), 'artist-credit': [{ name: a, artist: f.pick([undefined, { genres: tags(), tags: tags() }]) }] } }; });
    await before(finds, (x) => [x.body, x.full], async (x) => mb.findAlbum(x.artist, x.title, true, x.kind));
    same('finding an album', finds, (x) => { const w = got(x); return { asked: w.asked[0], v: w.v }; }, (x) => ({ asked: blood.call('mb.findFor', x.artist, x.title), v: blood.call('mb.find', x.body, x.artist, x.title, x.kind) ? blood.call('mb.album', x.full) : null }));

    const singles = f.many(2500, () => { const [t, a] = f.pick(names); return { artist: a, song: t, body: { 'release-groups': f.many(f.int(25), rg) } }; });
    await before(singles, (x) => [x.body], async (x) => mb.findSingle(x.artist, x.song));
    same('finding a single', singles, (x) => { const w = got(x); return { asked: w.asked[0], v: w.v }; }, (x) => ({ asked: blood.call('mb.singleFor', x.artist, x.song), v: blood.call('mb.single', x.body, x.artist, x.song) }));

    // findSong asks for the single and, with no album named, the recordings; then the album they're on.
    const on = f.many(2500, () => { const [t, a] = f.pick(names); return { artist: a, song: t, body: { recordings: f.many(f.int(12), recording) } }; });
    for (const x of on) { let id = ''; const q = []; globalThis.fetch = async (url) => { const u = new URL(url); const p = u.pathname; const m = /release-group\/(.+)$/.exec(p); q.push(u.searchParams.get('query')); if (m && m[1]) { id = m[1]; return { status: 404 }; } return { status: 200, ok: true, json: async () => (p.endsWith('/recording/') ? structuredClone(x.body) : {}) }; }; try { await mb.findSong(x.artist, x.song); was.set(x, { v: id, asked: q }); } catch (err) { was.set(x, { threw: err }); } }
    same('the album a song is on', on, (x) => { const w = got(x); return { asked: w.asked.find((q) => q && q.startsWith('recording:')), v: w.v }; }, (x) => ({ asked: blood.call('mb.recordingFor', x.artist, x.song), v: blood.call('mb.albumOf', x.body, x.song, x.artist) }));

    const pages = f.many(1500, () => ({ relations: f.many(f.int(5), () => ({ [f.pick(['release_group', 'release', 'recording', 'work'])]: f.pick([{ id: `x${f.int(9)}` }, {}, null]) })) }));
    globalThis.fetch = async () => ({ status: 200, ok: true, json: async () => answers.shift() });
    await before(pages, (x) => [x], async () => mb.urlLinks('https://x.test'));
    same('what a page is linked to', pages, (x) => got(x).v, (x) => blood.call('mb.page', x));
    const editions = f.many(2000, () => ({ releases: f.many(f.int(9), release) }));
    await before(editions, (x) => [x], async () => mb.streamingLinks('x'));
    same('streaming links', editions, (x) => got(x).v, (x) => blood.call('mb.streaming', x));
    await before(editions, (x) => [x], async () => mb.releaseCovers('x'));
    same('covers of editions', editions, (x) => got(x).v, (x) => blood.call('mb.covers', x));
    await before(editions, (x) => [x], async () => mb.trackList('x'));
    same('track list', editions, (x) => got(x).v, (x) => blood.call('mb.tracks', x.releases));
    console.log(`  covers ${finds.filter((x) => was.get(x).v).length} albums found, ${singles.filter((x) => was.get(x).v).length} singles, ${on.filter((x) => was.get(x).v).length} songs' albums, ${editions.filter((x) => was.get(x).v).length} track lists`);
  } finally { globalThis.fetch = real; globalThis.setTimeout = wait; }
};
