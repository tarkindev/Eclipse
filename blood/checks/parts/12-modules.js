'use strict';

// Plays, Wrapped, imports and tags as whole modules, old and new side by
// side: what they keep, save, answer and say.

const f = require('../fuzz');
const w = require('../world');
const files = require('./2-imports');
const { KINDS, damaged } = require('./7-tags');

const DAY = 86400000;

module.exports = async ({ same, old, now }) => {
  f.reseed(1201);
  const sides = [(m) => old(`src/core/${m}`), (m) => now(`src/core/${m}`)];
  const disk = new Map(); // the user's files
  const kept = sides.map(() => new Map()); // each side's own data
  sides.forEach((load, i) => {
    const mem = kept[i];
    Object.assign(load('host'), {
      files: {
        name: (p) => p.split('/').pop(), size: async (p) => disk.get(p).length, text: async (p) => String(disk.get(p)), folder: () => '',
        open: async (p) => { const d = disk.get(p); if (!d) throw new Error('gone'); return { size: d.length, read: async (at, len) => d.subarray(at, at + Math.max(0, len)), close: async () => {} }; },
      },
      data: { read: (k) => mem.get(k) ?? null, write: (k, t) => mem.set(k, t), append: (k, t) => mem.set(k, (mem.get(k) || '') + t), remove: (k) => mem.delete(k), has: (k) => mem.has(k) },
      random: (n) => Buffer.alloc(n, 7),
    });
  });
  const outcome = async (go) => { try { return { gave: await go() }; } catch (err) { return { threw: err.message }; } };
  const both = async (name, list, ask) => {
    const got = [new Map(), new Map()];
    for (const x of list) for (const s of [0, 1]) got[s].set(x, structuredClone(await outcome(() => ask(sides[s], x, s))));
    same(name, list, (x) => { const r = got[0].get(x); if (/^Cannot read prop|not iterable/.test(r.threw)) throw new Error(r.threw); return r; }, (x) => got[1].get(x));
    return got[0];
  };

  // Files with tags, and lists to import.
  const songs = f.many(3500, (i) => { const kind = Object.keys(KINDS)[i % 7]; const d = KINDS[kind](); disk.set(`t${i}`, i % 3 === 2 ? damaged(d) : d); return { file: `t${i}`, art: f.rnd() < 0.7 }; });
  await both('tags of a file', [...songs, { file: 'missing' }], async (load, x) => {
    const t = await load('tags').readTags(x.file, { art: x.art });
    return { ...t, ...Object.fromEntries(['title', 'artist', 'albumArtist', 'album'].map((k) => [k, t[k].toWellFormed()])), art: x.art && t.art ? t.art.toString('base64') : Boolean(t.art) };
  });
  const lists = f.many(1500, (i) => { const lib = files.appleLibrary(); const p = `m/${f.pick(['My ratings', 'ratings.v2', 'x', 'RYM export'])}${i}.${f.pick(['csv', 'json', 'txt', 'CSV'])}`; disk.set(p, f.pick([() => JSON.stringify(files.spotify()), () => JSON.stringify(lib), () => files.daily([{ title: 'a', artist: 'b', album: 'c' }]), () => JSON.stringify(files.oldSpotify()), () => 'Artist,Album,Rating\nBjörk,"Homogenic, again",9\nFuture,DS2,4.5', () => '', () => '{"x":', () => '\ufeffartist;title\na;b'])()); return { p, hint: f.maybe(0.2, 'aoty') }; });
  await both('importing a file', lists, (load, x) => load('importers').parseFile(x.p, x.hint));

  // Weeks of listening: the player, history files, Spotify, other devices.
  const real = { now: Date.now, error: console.error, wait: globalThis.setTimeout };
  let clock = 0;
  const weeks = f.many(250, () => {
    const lib = w.library(5, sides[0]('listening'));
    const tracks = f.many(4, () => { const a = f.pick(lib); const t = f.pick(a.tracks.length ? a.tracks : [{ title: f.title() }]); return { title: t.title, artist: a.artist, album: a.title }; });
    const step = () => f.pick([
      () => { const looks = f.many(12, () => ({ gap: f.pick([5000, 9000, 60000]), state: { status: 'active', ...f.pick(tracks), trackKey: `k${f.int(2)}`, playing: f.rnd() < 0.95, positionMs: f.int(9e4), durationMs: 180000, appName: f.pick(['Spotify', 'foobar']) } })); return (p) => { for (const x of looks) { clock += x.gap; p.observe(x.state, clock, false); } p.finish(); }; },
      () => { const set = f.many(1 + f.int(3), () => { const name = `h/${f.int(1e9)}.json`; disk.set(name, f.pick([() => JSON.stringify(files.spotify()), () => JSON.stringify(files.spotify()), () => files.activity(tracks), () => JSON.stringify(files.appleLibrary()), () => '{}'])()); return name; }); return (p) => outcome(() => p.importFiles(set)); },
      () => { const rows = w.history(lib, 10, { days: 60, apps: [''] }).map(({ t, ms, track, artist, album }) => ({ t, ms, track, artist, album })); return (p) => p.addSynced(rows, rows.length ? [rows[0].t, clock] : null); },
      () => { const rows = w.history(lib, 10, { days: 60, apps: ['Spotify', 'Other'] }); const d = f.pick(['2025-01-02', '2025-01-20', '2025-02-01']); const mine = f.rnd() < 0.3; const app = f.pick(['Spotify', 'Apple Music']); const how = f.int(5); const raw = rows.map((r) => [r.t, r.ms, r.track, r.artist, r.album]); return (p) => { if (how === 0) p.putLog(d, 'dev', rows, mine); else if (how === 1) p.putHistory(app, d.slice(0, 7), raw); else if (how === 2) p.putSpotify(d, 'dev', raw, mine); else if (how === 3) p.putHistoryRanges(app, [[w.T0, w.T0 + 9 * DAY], [w.T0 + 5 * DAY, w.T0 + 20 * DAY]]); else p.putSpotifyRanges('dev', [[w.T0, w.T0 + DAY]], mine); p.taken(); }; },
      () => { const app = f.pick(['Spotify', 'Apple Music', '']); return (p) => p.clearImported(app); },
      () => { const k = f.pick(['clearLive', 'clearSynced']); return (p) => p[k](); },
      () => { const on = f.rnd() < 0.7; return (p) => p.setEnabled(on); },
    ])();
    return { lib, steps: f.many(8, step) };
  });
  console.error = () => {}; Date.now = () => clock;
  try {
    await both('weeks of listening', weeks, async (load, x, s) => {
      kept[s].clear(); clock = w.T0 + 90 * DAY;
      const { Plays } = load('plays');
      const open = () => { const p = new Plays(); p.load(); p.setEnabled(true); return p; };
      let p = open();
      const seen = [];
      for (const [i, go] of x.steps.entries()) {
        let said = 0; const count = () => { said++; }; p.on('change', count);
        const gave = await go(p);
        p.off('change', count);
        if (i === 5) p = open(); // Eclipse is opened again
        const all = s ? p.ask('plays.all') : p.all();
        const a = x.lib[0];
        const album = s ? p.ask('listening.album', a.id, x.lib) : load('listening').albumPlays(a, all, x.lib);
        const last = s ? p.ask('listening.home', x.lib).last : all.length ? all[all.length - 1] : null;
        seen.push({ gave, said, status: p.status(), all, album, last: last && last.t, saved: Object.fromEntries([...kept[s]].sort()) });
      }
      return seen;
    });

    // Wrapped, with its lookups.
    globalThis.setTimeout = (fn, ms, ...x) => real.wait(fn, ms > 100 ? 0 : ms, ...x);
    const years = f.many(120, () => {
      const from = Date.UTC(2026, 0, 2);
      const albums = w.library(6 + f.int(20), { ...sides[0]('listening'), from, days: 320 });
      return { albums, plays: w.history(albums, 100 + f.int(700), { from, days: 320 }), salt: f.int(1e9) };
    });
    const done = await both('building Wrapped', years, async (load, x, s) => {
      kept[s].clear(); clock = Date.UTC(2026, 11, 20);
      const mem = kept[s];
      const data = structuredClone(x.albums); for (const a of data) { a.key = a.id; if (!a.files) a.files = {}; }
      mem.set('library.json', JSON.stringify({ version: 1, albums: Object.fromEntries(data.map((a) => [a.id, a])), profiles: {} }));
      const { Store } = load('store'); const { Plays } = load('plays'); const { Wrapped } = load('wrapped');
      const store = new Store(); store.load(); store.changed = () => {};
      const plays = new Plays(); plays.load(); plays.imported = structuredClone(x.plays); plays.touch();
      const asked = [];
      // Each question's answer is made of the question, so both get the same.
      const odds = (t) => { f.reseed([...`${x.salt}${t}`].reduce((n, c) => (Math.imul(n, 31) + c.charCodeAt(0)) | 0, 7)); return f.rnd(); };
      const mb = {
        findAlbum: async (artist, title) => { asked.push(`find ${artist}|${title}`); const r = odds(`${artist}${title}`); if (r < 0.1) throw new Error('offline'); return r < 0.3 ? null : { mbid: `m${title}`, year: 2026, type: f.pick(['Album', 'Single']) }; },
        trackList: async (id) => { asked.push(`tracks ${id}`); return odds(id) < 0.2 ? null : { tracks: f.many(1 + f.int(6), (n) => ({ n: n + 1, title: f.maybe(0.6, () => f.pick(x.plays).track, f.title), ms: 1000 })) }; },
      };
      const covers = { autoCover: async (a, by) => { asked.push(`cover ${a.title}|${a.mbid}|${by}`); if (odds(a.title) < 0.1) throw new Error('offline'); return { image: `https://x.test/${f.int(99)}`, by }; } };
      const wr = new Wrapped({ store, plays, mb, covers, provider: () => 'itunes' });
      const S = await wr.get(2026); clearTimeout(wr.timer);
      wr.setSeen(2026);
      return JSON.parse(JSON.stringify({ S, asked, status: wr.status(), songs: wr.songs(2026), data: wr.data, saved: JSON.parse(mem.get('wrapped.json')), albums: store.data.albums }));
    });
    const gave = [...done.values()].map((r) => r.gave).filter(Boolean);
    console.log(`  covers ${gave.filter((r) => r.S && !r.S.thin).length} full Wrappeds, ${gave.reduce((n, r) => n + r.asked.length, 0)} lookups`);
  } finally { Date.now = real.now; console.error = real.error; globalThis.setTimeout = real.wait; }
};
