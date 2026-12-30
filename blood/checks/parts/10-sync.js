'use strict';

// Sync: the same made-up weeks on two or three devices of one account, lived
// through once with the old code and once with the new, with everything each
// device and the account hold compared after every round.

const f = require('../fuzz');
const { library, history } = require('../world');
const { ACTIONS, raw } = require('./9-library');
const { isDeepStrictEqual, inspect } = require('node:util');
const crypto = require('node:crypto');

const DAY = 86400000;
const NAMES = Object.keys(ACTIONS).filter((k) => !['mergeOwn', 'unreleased', 'create', 'forget', 'merge', 'profileSynced', 'claimCreated', 'claimUnreleased', 'albumOfSingle', 'blend', 'synced'].includes(k));

/** The account, as cloud/data.mjs keeps it. */
function account(small) {
  const items = new Map();
  const pictures = new Map();
  let rev = 0;
  const keep = ([kind, id, part, t, v]) => {
    const key = JSON.stringify([kind, id, part]);
    const have = items.get(key);
    rev++;
    if (!have || t > have.t || (t === have.t && Buffer.compare(Buffer.from(v), Buffer.from(have.v)) > 0)) items.set(key, { kind, id, part, t, v, rev });
  };
  const json = (o) => new Response(JSON.stringify({ now: Date.now(), ...o }), { headers: { 'Content-Type': 'application/json' } });
  const answer = (path, init = {}) => {
    const u = new URL(path, 'https://site.test');
    const q = Object.fromEntries(u.searchParams);
    if (u.pathname === '/api/sync' && init.method === 'POST') { JSON.parse(init.body).items.forEach(keep); return json({ ok: true }); }
    if (u.pathname === '/api/sync' && q.kind) return json({ items: [...items.values()].filter((r) => r.kind === q.kind && r.id === q.id).map((r) => [r.kind, r.id, r.part, r.t, r.v]) });
    if (u.pathname === '/api/sync') {
      const rows = [...items.values()].filter((r) => r.rev > Number(q.since)).sort((a, b) => a.rev - b.rev);
      const page = rows.slice(0, 40);
      return json({ rev: page.length ? page[page.length - 1].rev : Number(q.since), more: rows.length > page.length, items: page.map((r) => (r.v.length > small ? [r.kind, r.id, r.part, r.t, null, r.v.length] : [r.kind, r.id, r.part, r.t, r.v])) });
    }
    if (u.pathname === '/api/item' && init.method === 'PUT') { keep([q.kind, q.id, q.part, Number(q.t), init.body]); return json({ ok: true }); }
    if (u.pathname === '/api/item') { const r = items.get(JSON.stringify([q.kind, q.id, q.part])); return r ? new Response(r.v, { headers: { 'x-eclipse-t': String(r.t) } }) : new Response('{}', { status: 404 }); }
    if (u.pathname === '/api/covers') return json({ names: [...pictures.keys()] });
    const name = u.pathname.split('/').pop();
    if (init.method === 'PUT') { pictures.set(name, init.body); return json({ ok: true }); }
    return pictures.has(name) ? new Response(pictures.get(name)) : new Response('{}', { status: 404 });
  };
  return { answer, items };
}

module.exports = async ({ same, OLD, NEW }) => {
  const path = require('node:path');
  const realNow = Date.now;
  const quiet = console.error;
  let clock = 0;
  let step = 0; // where in the story: made-up ids are the same in both tellings

  /** A device, with its own copy of the code and its data in memory. */
  function device(core, n, seed, site) {
    for (const k of Object.keys(require.cache)) if (k.startsWith(core) && path.basename(k) !== 'blood.js') delete require.cache[k];
    const load = (m) => require(core + m);
    const mem = new Map(Object.entries(seed));
    let made = 0; let at = -1;
    const net = { calls: 0, fail: -1, during: null };
    Object.assign(load('host'), {
      random: (len) => { if (at !== step) { at = step; made = 0; } return crypto.createHash('sha256').update(`${n}|${step}|${made++}`).digest().subarray(0, len); },
      data: { read: (k) => (mem.has(k) ? String(mem.get(k)) : null), write: (k, t) => mem.set(k, String(t)), append: (k, t) => mem.set(k, (mem.get(k) || '') + t), remove: (k) => mem.delete(k), readBytes: (k) => (mem.has(k) ? Buffer.from(mem.get(k)) : null), writeBytes: (k, b) => mem.set(k, Buffer.from(b)), has: (k) => mem.has(k), list: () => [], keepAside: (k) => k, where: () => '' },
      files: { clean: (p) => String(p || '') }, image: { jpeg: async () => null },
    });
    const { Store } = load('store'); const { Plays } = load('plays'); const { Prefs } = load('prefs'); const { Wrapped } = load('wrapped'); const { Sync } = load('sync'); const covers = load('covers');
    const store = new Store(); store.load(); store.changed = () => {};
    const prefs = new Prefs(); const plays = new Plays(); plays.load();
    const wrapped = new Wrapped({ store, plays, mb: {}, covers, provider: () => 'caa' });
    const sync = new Sync({ store, plays, wrapped, prefs, fetch: async (p, init) => {
      const k = net.calls++;
      if (net.during && k === net.during.at) { const go = net.during.go; net.during = null; go(); }
      if (k === net.fail) throw new TypeError('fetch failed');
      return site.answer(p, init);
    } });
    return { n, store, plays, prefs, wrapped, sync, net };
  }

  /** What someone does on a device between rounds. */
  function doing() {
    const at = f.int(1000);
    const place = (s, wanted) => { const all = Object.values(s.data.albums); const list = wanted && at % 5 ? all.filter(wanted) : all; return list[at % (list.length || 1)]; };
    const x = f.rnd();
    if (x < 0.6) { const act = ACTIONS[f.pick(NAMES)](place); return (d) => { try { act(d.store); } catch (err) { if (!/Cannot read|not iterable/.test(err.message)) throw err; } }; }
    if (x < 0.68) { const twin = { ...raw(), title: f.pick(['Graduation', 'IGOR', 'Blonde']), artist: f.pick(['Future', 'BTS']) }; return (d) => d.store.add(twin, 'search'); }
    if (x < 0.7) { const list = f.many(4, raw); return (d) => { const { id } = d.store.addProfile('Friend', 'file', list); if (at % 3 === 0) d.store.removeProfile(id); }; }
    if (x < 0.8) { const p = { t: 0, ms: 200000, track: f.title() || 'x', artist: f.artist(), album: f.title(), app: f.pick(['Spotify', 'foobar']) }; return (d) => { const play = { ...p, t: Date.now() - 300000 }; d.plays.live.push(play); d.plays.revs.live++; d.plays.touch(); }; }
    if (x < 0.84) { const rows = history([], 12, { days: 90, apps: [''] }).map(({ t, ms, track, artist, album }) => ({ t, ms, track, artist, album })); return (d) => d.plays.addSynced(rows, [rows.length ? rows[0].t : 1, Date.now()]); }
    if (x < 0.88) { const app = f.pick(['Spotify', 'Apple Music']); const rows = history([], 20, { days: 120, apps: [app] }); return (d) => { d.plays.imported = [...d.plays.imported, ...rows.map((p) => ({ t: p.t, ms: p.ms, track: p.track, artist: p.artist, album: p.album, app, imported: true, ...(app === 'Spotify' ? { exact: true } : {}) }))].sort((a, b) => a.t - b.t); d.plays.ranges[app] = [[rows.length ? rows[0].t : 1, 1.75e12]]; d.plays.revs.imported++; d.plays.touch(); }; }
    if (x < 0.9) { const app = f.pick(['Spotify', 'Apple Music', '']); return (d) => d.plays.clearImported(app); }
    if (x < 0.91) return (d) => d.plays.clearLive();
    if (x < 0.92) return (d) => d.plays.clearSynced();
    if (x < 0.96) { const y = f.pick([2024, 2025, 2026]); const how = f.int(3); return (d) => { const r = d.wrapped.rec(y); if (how === 0) r.seenAt = Date.now(); else if (how === 1) r.hidden = !r.hidden; else { r.builtAt = Date.now(); r.snapshot = { year: y, note: 'é👑'.repeat(at) }; } }; }
    const provider = f.pick(['caa', 'itunes', 'deezer']);
    return (d) => d.prefs.set('covers', { provider });
  }

  const RUNS = Number(process.env.RUNS) || 150;
  let bad = 0; let rounds = 0; let kept = 0; let merged = 0; let agree = 0; let told = 0;
  console.error = () => {};
  Date.now = () => clock;
  try {
    for (let run = 0; run < RUNS && bad < 3; run++) {
      f.reseed(50000 + run);
      const { trackKey, albumKey } = { ...require(path.join(OLD, 'src/core/listening')), ...require(path.join(OLD, 'src/core/store')) };
      const shelf = library(6, { trackKey });
      let doubles = false;
      const seeds = f.many(2 + f.int(2), () => {
        // Each device's library to begin with: some albums its own, some the same album under another id.
        const both = [...library(f.int(8), { trackKey }), ...f.shuffle(shelf).slice(0, f.int(6)).map((a) => ({ ...a, id: f.maybe(0.5, a.id, () => crypto.createHash('sha256').update(String(f.rnd())).digest('hex').slice(0, 12)), addedAt: f.maybe(0.3, a.addedAt, () => a.addedAt + f.int(9) - 4), rating: f.maybe(0.5, a.rating, 3), ratedAt: 1.7e12 + f.int(1000) }))];
        for (const a of both) a.key = albumKey(a.artist, a.title);
        // A library holds an album once. One in four here breaks that, which only an old or edited file can.
        const twice = f.rnd() < 0.25; doubles = doubles || twice;
        const mine = twice ? both : both.filter((a, i) => both.findIndex((b) => b.key === a.key || (a.mbid && b.mbid === a.mbid)) === i);
        for (const a of mine) { if (f.rnd() < 0.3) a.files = { x: 'C:\\x.mp3' }; if (f.rnd() < 0.1) a.customImage = 'eclipse-cover://local/0123456789abcdef01234567.jpg'; }
        return { 'library.json': JSON.stringify({ version: 1, albums: Object.fromEntries(mine.map((a) => [a.id, a])), profiles: {} }), ...(f.rnd() < 0.5 ? { 'covers/0123456789abcdef01234567.jpg': 'picture' } : {}) };
      });
      const small = f.pick([32768, 400]);
      // The story, told to both.
      const story = f.many(24, (i) => {
        const who = f.int(seeds.length);
        const does = f.many(f.int(5), doing);
        return { who, does, wait: f.pick([0, 0, 1000, 60000, DAY]), fail: f.maybe(0.15, () => f.int(6), -1), during: f.maybe(0.15, () => ({ at: f.int(4), does: doing() }), null), round: i < seeds.length || f.rnd() < 0.7 };
      });
      for (let i = 0; i < 3 * seeds.length; i++) story.push({ who: i % seeds.length, does: [], wait: 1000, fail: -1, during: null, round: true }); // and everything settles
      const live = async (core) => {
        clock = Date.UTC(2026, 5, 1); step = 0;
        const site = account(small);
        const all = seeds.map((s, n) => device(core, n, s, site));
        const seen = [];
        for (const e of story) {
          step++; clock += e.wait;
          const d = all[e.who];
          for (const go of e.does) { clock += 1; go(d); }
          if (e.round) {
            Object.assign(d.net, { calls: 0, fail: e.fail, during: e.during && { at: e.during.at, go: () => e.during.does(d) } });
            if (!d.sync.on_) d.sync.start('me'); else d.sync.run();
            clearInterval(d.sync.timer);
            while (d.sync.running) await new Promise((r) => setImmediate(r));
            clearTimeout(d.sync.retryTimer); clearTimeout(d.sync.soon);
          }
          const { plays, wrapped, prefs, store, sync } = d;
          seen.push(JSON.parse(JSON.stringify({ step, who: e.who, stamps: sync.state, status: sync.status(), store: store.data, plays: [plays.live, plays.imported, plays.ranges, plays.synced, plays.syncRanges, plays.others], wrapped: wrapped.data, prefs: prefs.data, site: Object.fromEntries(site.items) })));
        }
        return { seen, all };
      };
      const a = await live(path.join(OLD, 'src', 'core') + path.sep);
      const b = await live(path.join(NEW, 'src', 'core') + path.sep);
      rounds += story.filter((e) => e.round).length;
      const end = a.seen[a.seen.length - 1];
      kept += Object.keys(end.site).length; merged += Object.values(end.site).filter((r) => r.part === 'gone').length;
      const shape = (d) => JSON.stringify(Object.values(d.store.data.albums).map(({ id, rating, review }) => [id, rating, review]).sort());
      if (!doubles) told++; if (!doubles && b.all.every((d) => shape(d) === shape(b.all[0]))) agree++;
      for (let i = 0; i < a.seen.length; i++) {
        if (isDeepStrictEqual(a.seen[i], b.seen[i])) continue;
        bad++;
        const apart = (x, y, p = '') => { if (isDeepStrictEqual(x, y)) return ''; if (x && y && typeof x === 'object' && typeof y === 'object') for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = apart(x[k], y[k], `${p}.${k}`); if (d) return d; } return `${p}: was ${inspect(x, { depth: 3 }).slice(0, 500)}, now ${inspect(y, { depth: 3 }).slice(0, 500)}`; };
        const { stamps: x, site: sx } = a.seen[i]; const { stamps: y, site: sy } = b.seen[i];
        for (const k of Object.keys(x.stamps)) if (process.env.SHOW && x.stamps[k] && y.stamps[k] && x.stamps[k][1] !== y.stamps[k][1]) { const q = JSON.stringify(k.split('/')); console.log(k, '\n    was', (sx[q] || {}).v, '\n    now', (sy[q] || {}).v); }
        console.log(`  ✗ story ${run}, step ${i + 1}\n    ${apart(a.seen[i], b.seen[i])}`);
        break;
      }
    }
  } finally { Date.now = realNow; console.error = quiet; }
  same('sync, story by story', [0], () => 0, () => bad);
  console.log(`  ${RUNS} stories, ${rounds} rounds, ${kept} parts in the accounts (${merged} albums gone or merged); devices ended the same in ${agree} of ${told} without doubles to begin with`);
};
