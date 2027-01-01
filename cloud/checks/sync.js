'use strict';

// Checks of sync: two or three pretend devices on one account, syncing
// through the site on this computer (npm run cloud), each with Eclipse's own
// shared code and its data kept in memory.
//
//   node cloud/checks/sync.js <owner> <data folder>
//
// <owner> is the name cloud/checks/server.js printed (the invites are the
// owner's to make). <data folder> is a copy of an Eclipse data folder with a
// library in it, for the first device to start from.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const SITE = process.env.ECLIPSE_SITE || 'http://127.0.0.1:8787';
const CORE = path.join(__dirname, '..', '..', 'src', 'core') + path.sep;
const SEED = process.argv[3] || '';
const OWNER = process.argv[2] || '';
if (!OWNER || !SEED || !fs.existsSync(path.join(SEED, 'library.json'))) { console.error('Usage: node cloud/checks/sync.js <owner> <data folder with a library>'); process.exit(2); }
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (buf) => buf.toString('base64url');

async function signIn(name, invite = '') {
  const verifier = b64(crypto.randomBytes(32));
  const challenge = b64(crypto.createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({ provider: 'dev', name, app: 'http://127.0.0.1:43827/callback', challenge, state: 's' });
  if (invite) q.set('invite', invite);
  const a = await fetch(`${SITE}/api/auth/start?${q}`, { redirect: 'manual' });
  const b = await fetch(a.headers.get('location'), { redirect: 'manual', headers: { Cookie: a.headers.get('set-cookie').split(';')[0] } });
  const back = new URL(b.headers.get('location'));
  if (back.searchParams.get('error')) throw new Error(`sign-in: ${back.searchParams.get('error')}`);
  return (await (await fetch(`${SITE}/api/auth/token`, { method: 'POST', body: JSON.stringify({ code: back.searchParams.get('code'), verifier }) })).json()).token;
}

require(CORE + 'blood').start(new WebAssembly.Module(fs.readFileSync(CORE + 'eclipse.wasm'))); // Eclipse's rules: every device here shares them

function device(name, token, seed = false) {
  for (const k of Object.keys(require.cache)) if (k.replace(/\\/g, '/').includes('/src/core/') && !k.endsWith('blood.js')) delete require.cache[k];
  const host = require(CORE + 'host');
  const mem = new Map();
  const net = { down: false, calls: 0 };
  Object.assign(host, {
    platform: 'desktop', capture: false,
    data: {
      read: (n) => (mem.has(n) ? mem.get(n).toString() : null),
      write: (n, t) => mem.set(n, String(t)),
      append: (n, t) => mem.set(n, (mem.has(n) ? mem.get(n).toString() : '') + t),
      remove: (n) => mem.delete(n),
      readBytes: (n) => (mem.has(n) ? Buffer.from(mem.get(n)) : null),
      writeBytes: (n, b) => mem.set(n, Buffer.from(b)),
      has: (n) => mem.has(n),
      list: (f) => [...mem.keys()].filter((k) => k.startsWith(`${f}/`)).map((k) => k.slice(f.length + 1)),
      keepAside: (n) => n, where: () => '',
    },
    files: { clean: (p) => String(p || '') },
    random: (n) => crypto.randomBytes(n),
    sha256: (c) => crypto.createHash('sha256').update(c).digest(),
    image: { jpeg: async () => null },
    account: { site: SITE, has: () => true, end() {}, fetch: (p, init = {}) => { net.calls++; if (net.down) return Promise.reject(new TypeError('fetch failed')); return fetch(SITE + p, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } }); } },
  });
  if (seed) for (const f of ['library.json', 'plays.jsonl', 'wrapped.json']) if (fs.existsSync(path.join(SEED, f))) mem.set(f, fs.readFileSync(path.join(SEED, f), 'utf8'));
  const { Store } = require(CORE + 'store');
  const { Plays } = require(CORE + 'plays');
  const { Prefs } = require(CORE + 'prefs');
  const { Wrapped } = require(CORE + 'wrapped');
  const { Sync } = require(CORE + 'sync');
  const covers = require(CORE + 'covers');
  const store = new Store(); store.load();
  const prefs = new Prefs();
  const plays = new Plays(); plays.load();
  const wrapped = new Wrapped({ store, plays, mb: {}, covers, provider: () => prefs.get('covers').provider });
  const sync = new Sync({ store, plays, wrapped, prefs, fetch: (p, init) => host.account.fetch(p, init) });
  return { name, store, plays, prefs, wrapped, sync, mem, net, covers };
}

/** Let a device finish syncing: until a round ends with nothing waiting to go round again. */
async function round(d) {
  while (d.sync.running) await sleep(15);
  await d.sync.run();
  while (d.sync.running) await sleep(15);
}
const both = async (...ds) => { for (let i = 0; i < 2; i++) for (const d of ds) await round(d); };
const heard = (d) => d.plays.ask('plays.all');
const albums = (d) => Object.values(d.store.data.albums);
const byTitle = (d, title) => albums(d).find((a) => a.title === title);
const shape = (d) => JSON.stringify(albums(d).map((a) => [a.id, a.title, a.artist, a.rating, a.review, a.genres, a.image, Object.keys(a.trackRatings || {}).length, (a.tracks || []).length]).sort());

(async () => {
  const run = crypto.randomBytes(3).toString('hex');
  const ownerToken = await signIn(OWNER);
  const invite = async () => (await (await fetch(`${SITE}/api/invites`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } })).json()).invites[0].code;
  const who = `Sync-${run}`;
  const tokenA = await signIn(who, await invite());
  const id = (await (await fetch(`${SITE}/api/account`, { headers: { Authorization: `Bearer ${tokenA}` } })).json()).account.id;
  const tokenB = await signIn(who);

  // 1. A library goes up from one device and comes down on another
  const A = device('A', tokenA, true);
  const B = device('B', tokenB);
  const n = albums(A).length;
  const livePlays = A.plays.live.length;
  A.sync.start(id); await round(A);
  check('first sync leaves nothing waiting', A.sync.status().waiting === 0 && A.sync.status().state === 'idle', JSON.stringify(A.sync.status()));
  B.sync.start(id); await round(B);
  check(`the second device gets all ${n} albums`, albums(B).length === n, albums(B).length);
  check('with the same ratings, reviews, genres, covers and tracks', shape(A) === shape(B));
  check(`and the play log (${livePlays} plays)`, heard(B).length === heard(A).length && B.plays.live.length === 0, `${heard(B).length} vs ${heard(A).length}`);
  check('and Wrapped years seen', JSON.stringify(Object.entries(B.wrapped.data.years).map(([y, r]) => [y, r.seenAt])) === JSON.stringify(Object.entries(A.wrapped.data.years).filter(([, r]) => r.seenAt).map(([y, r]) => [y, r.seenAt])), JSON.stringify(Object.entries(B.wrapped.data.years).map(([y, r]) => [y, r.seenAt])));
  // What a list comes to, against what the library and its albums' own pages say.
  const { statsOf } = require(CORE + 'lists');
  const all = albums(A); const albumPlays = (a) => A.plays.ask('listening.album', a.id, all); const top = [...all].map((a) => [a, albumPlays(a)]).sort((p, q) => q[1].plays - p[1].plays).slice(0, 3);
  const song = top[0][0].tracks.findIndex((t, i) => top[0][1].tracks[i] > 0); const thing = (a, id, title = '') => ({ id, kind: title ? 'song' : 'album', s: 180, a, ...(title ? { song: { title, artist: a.artist } } : {}) });
  const counted = A.store.putList({ title: 'Counted', items: [...top.map(([a], n) => thing(a, `t${n}`)), ...(song >= 0 ? [thing(top[0][0], 'song', top[0][0].tracks[song].title)] : []), thing({ title: 'Not in the library', artist: 'Nobody', year: 1901 }, 'out')] });
  const stats = statsOf(counted, { shown: A.store.snapshot().albums, entry: (a) => A.store.entryOf(a), plays: (...q) => A.plays.ask(...q) });
  const rated = top.map(([a]) => a.rating).filter(Boolean);
  check('a list counts its albums and songs, and which are yours', stats.albums === 4 && stats.songs === (song >= 0 ? 1 : 0) && stats.mine === counted.items.length - 1 && stats.from === 1901, JSON.stringify([stats.albums, stats.songs, stats.mine, stats.from]));
  check('its plays are its albums’ own', stats.plays === top.reduce((n, [, l]) => n + l.plays, 0) + (song >= 0 ? top[0][1].tracks[song] : 0) && (!stats.plays || stats.most[0] === 't0'), `${stats.plays}, ${JSON.stringify(stats.most)}`);
  check('and so are its ratings', stats.yours.rated >= rated.length && stats.theirs.rated === 0 && stats.best.length === stats.yours.rated, JSON.stringify(stats.yours));
  A.store.removeList(counted.id); await both(A, B);
  const callsBefore = A.net.calls; await both(A, B);
  const quiet = async (d) => { const before = (await (await d.sync.fetch('/api/account')).json()).rev; await both(A, B); return (await (await d.sync.fetch('/api/account')).json()).rev === before; };
  check('once both agree, nothing more is sent', await quiet(A) && A.sync.status().waiting === 0 && B.sync.status().waiting === 0, `${A.net.calls - callsBefore} asks`);

  // 2. Different parts of one album, changed on different devices
  const x = albums(A).find((a) => a.rating && !a.review);
  A.store.rate(x.id, 9); B.store.review(x.id, 'written on the other device');
  await both(A, B);
  check('a rating here and a review there both stay', A.store.data.albums[x.id].rating === 9 && A.store.data.albums[x.id].review === 'written on the other device' && B.store.data.albums[x.id].rating === 9 && B.store.data.albums[x.id].review === 'written on the other device');

  // 3. The same part changed on both: the later one wins
  A.net.down = true;
  A.store.rate(x.id, 3); A.sync.diff();
  await sleep(30);
  B.store.rate(x.id, 6); await round(B);
  await round(A);
  check('offline, the device says so and keeps the change waiting', A.sync.status().state === 'offline' && A.sync.status().waiting > 0, JSON.stringify(A.sync.status()));
  A.net.down = false; await both(A, B);
  check('of two ratings the later wins on both', A.store.data.albums[x.id].rating === 6 && B.store.data.albums[x.id].rating === 6, `${A.store.data.albums[x.id].rating}/${B.store.data.albums[x.id].rating}`);
  B.net.down = true; B.store.rate(x.id, 2); B.sync.diff(); await sleep(30);
  A.store.rate(x.id, 10); await round(A); await sleep(30);
  B.net.down = false; await both(B, A);
  check('and the earlier one loses even when it syncs last', A.store.data.albums[x.id].rating === 10 && B.store.data.albums[x.id].rating === 10, `${A.store.data.albums[x.id].rating}/${B.store.data.albums[x.id].rating}`);
  check('the rating history keeps to the winner', JSON.stringify(A.store.data.albums[x.id].ratingLog) === JSON.stringify(B.store.data.albums[x.id].ratingLog));

  // 4. Removing
  const y = albums(A)[5];
  A.store.remove(y.id); await both(A, B);
  check('an album removed on one device goes from the other', !B.store.data.albums[y.id] && albums(B).length === n - 1);
  const z = albums(A)[7];
  B.net.down = true;
  A.store.remove(z.id); await round(A); await sleep(30);
  B.store.rate(z.id, 7); B.sync.diff();
  B.net.down = false; await both(B, A);
  check('removed here but rated there afterwards: it stays, on both', Boolean(A.store.data.albums[z.id]) && A.store.data.albums[z.id].rating === 7 && Boolean(B.store.data.albums[z.id]) && A.store.data.albums[z.id].title === z.title, `${Boolean(A.store.data.albums[z.id])}/${Boolean(B.store.data.albums[z.id])}`);
  const w = albums(A)[9];
  A.net.down = true; A.store.rate(w.id, 1); A.sync.diff(); await sleep(30);
  B.store.remove(w.id); await round(B);
  A.net.down = false; await both(A, B);
  check('rated here, then removed there: it goes, on both', !A.store.data.albums[w.id] && !B.store.data.albums[w.id]);
  const idA = A.store.add({ title: w.title, artist: w.artist, mbid: w.mbid, year: w.year }); await both(A, B);
  check('added again after being removed: a new album, on both', idA !== w.id && Boolean(B.store.data.albums[idA]) && albums(A).filter((a) => a.title === w.title && a.artist === w.artist).length === 1 && albums(B).filter((a) => a.title === w.title && a.artist === w.artist).length === 1);

  // 5. The same album added on two devices while apart
  A.net.down = true; B.net.down = true;
  const a1 = A.store.add({ title: 'Twin Album', artist: 'Twin Artist' }); A.store.rate(a1, 8); A.sync.diff(); await sleep(20);
  const b1 = B.store.add({ title: 'Twin Album', artist: 'Twin Artist' }); B.store.review(b1, 'reviewed on B'); B.sync.diff();
  A.net.down = false; B.net.down = false; await both(A, B); await both(A, B);
  const ta = albums(A).filter((a) => a.title === 'Twin Album'); const tb = albums(B).filter((a) => a.title === 'Twin Album');
  check('becomes one album with one id', ta.length === 1 && tb.length === 1 && ta[0].id === tb[0].id && ta[0].id === a1, `${ta.map((a) => a.id)} / ${tb.map((a) => a.id)} (a1 ${a1}, b1 ${b1})`);
  check('that has the rating from one and the review from the other', ta[0] && tb[0] && ta[0].rating === 8 && ta[0].review === 'reviewed on B' && tb[0].rating === 8 && tb[0].review === 'reviewed on B', ta[0] && `${ta[0].rating} ${ta[0].review} / ${tb[0] && tb[0].rating} ${tb[0] && tb[0].review}`);
  check('libraries still the same', shape(A) === shape(B) && await quiet(A));

  // 6. The play log
  const play = (t, track) => ({ t, ms: 200000, track, artist: 'Log Artist', album: 'Log Album', app: 'Spotify' });
  const now = Date.now();
  const log = (d, p) => { d.plays.live.push(p); d.plays.revs.live++; d.plays.touch(); };
  const beforeAll = heard(A).length;
  log(A, play(now - 3600e3, 'Heard on A')); log(B, play(now - 1800e3, 'Heard on B')); log(B, play(now - 3600e3 + 5000, 'Heard on A'));
  await both(A, B);
  check('plays from each device reach the other', heard(A).some((p) => p.track === 'Heard on B') && heard(B).some((p) => p.track === 'Heard on A'));
  check('a play both devices heard counts once', heard(A).length === beforeAll + 2 && heard(B).length === beforeAll + 2, `${heard(A).length - beforeAll} and ${heard(B).length - beforeAll} more`);
  B.plays.clearLive(); await both(B, A);
  check('clearing the play log clears it everywhere', heard(A).length === 0 && heard(B).length === 0 && A.plays.live.length === 0, `${heard(A).length}/${heard(B).length}`);

  // 7. Imported history
  const rows = []; for (let i = 0; i < 900; i++) rows.push({ t: Date.UTC(2023, 2, 1) + i * 3600e3, ms: 180000, track: `Song ${i}`, artist: 'Hist Artist', album: 'Hist Album', app: 'Spotify', imported: true, exact: true });
  A.plays.imported = rows; A.plays.ranges = { Spotify: [[Date.UTC(2023, 2, 1), Date.UTC(2023, 3, 20)]] }; A.plays.revs.imported++; A.plays.saveImported(); A.plays.touch();
  await both(A, B);
  check('imported history reaches the other device', B.plays.imported.length === 900 && JSON.stringify(B.plays.ranges) === JSON.stringify(A.plays.ranges) && heard(B).length === 900, `${B.plays.imported.length}`);
  B.plays.clearImported('Spotify'); await both(B, A);
  check('removing it removes it everywhere', A.plays.imported.length === 0 && !A.plays.ranges.Spotify);

  // 8. A picture added as a cover
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(40000)]);
  const url = A.covers.saveLocal(`data:image/jpeg;base64,${jpg.toString('base64')}`);
  A.store.setCustomCover(x.id, url); await both(A, B);
  const fileB = B.covers.readLocal(url);
  check('a cover picture arrives on the other device', B.store.data.albums[x.id].image === url && fileB && fileB.data.equals(jpg));

  // 9. Imported profiles, Wrapped, the cover setting
  const prof = A.store.addProfile('A friend', 'file', [{ title: 'Their Album', artist: 'Their Artist', rating: 8, genres: ['rock'] }]);
  A.wrapped.setHidden(2025, true); A.prefs.set('covers', { provider: 'itunes' }); A.sync.touch();
  await both(A, B);
  check('a profile you imported', Boolean(B.store.data.profiles[prof.id]) && B.store.data.profiles[prof.id].albums.length === 1);
  check('a hidden Wrapped', B.wrapped.rec(2025).hidden === true);
  check('where covers come from', B.prefs.get('covers').provider === 'itunes');
  B.store.removeProfile(prof.id); await both(B, A);
  check('a profile removed', !A.store.data.profiles[prof.id]);

  // Lists
  const onList = (a) => ({ id: 'i1', kind: 'album', x: 0, y: 0, s: 180, a: { id: a.id, title: a.title, artist: a.artist } });
  const list = A.store.putList({ title: 'Favourites', items: [onList(albums(A)[0]), { id: 'i2', kind: 'text', x: 5, y: 5, s: 30, text: 'hello' }] });
  await both(A, B);
  check('a list arrives whole', JSON.stringify(B.store.data.lists[list.id]) === JSON.stringify(list) && list.items[0].a.key === albums(A)[0].key);
  B.store.putList({ ...list, title: 'Renamed on B', shared: true }); await both(B, A);
  check('and its changes come back', A.store.data.lists[list.id].title === 'Renamed on B' && A.store.data.lists[list.id].shared === true && await quiet(A));
  A.net.down = true;
  A.store.putList({ ...list, title: 'Earlier, offline' }); A.sync.diff(); await sleep(30);
  B.store.putList({ ...list, title: 'Later' }); await round(B);
  A.net.down = false; await both(A, B);
  check('of two changes the later one is kept', A.store.data.lists[list.id].title === 'Later' && B.store.data.lists[list.id].title === 'Later', `${A.store.data.lists[list.id].title} / ${B.store.data.lists[list.id].title}`);
  const gone = A.store.removeList(list.id); await both(A, B);
  check('a list deleted goes everywhere', !B.store.data.lists[list.id]);
  A.store.putList(gone); await both(A, B);
  check('and comes back when that is undone', B.store.data.lists[list.id] && B.store.data.lists[list.id].title === 'Later' && await quiet(A));
  // A device that ran an Eclipse without lists passed over them; a site that doesn't know them is sent none.
  B.sync.state.version = 1; delete B.sync.state.stamps[`list/${list.id}/all`]; delete B.store.data.lists[list.id]; B.sync.save();
  const { Sync: Again } = require(CORE + 'sync');
  const asked = B.sync.fetch; B.sync.stop();
  B.sync = new Again({ store: B.store, plays: B.plays, wrapped: B.wrapped, prefs: B.prefs, fetch: asked });
  B.sync.start(id); await round(B);
  check('a device updated from before lists finds the ones in the account', Boolean(B.store.data.lists[list.id]) && B.sync.state.version === 2);
  const real = A.sync.fetch;
  A.sync.fetch = async (p, init) => { const res = await real(p, init); if (!p.startsWith('/api/sync?since')) return res; const { lists, ...rest } = await res.json(); return new Response(JSON.stringify(rest)); };
  const kept = A.store.putList({ title: 'Waiting', items: [] }); A.store.rate(x.id, 10); await round(A);
  check('with a site from before lists, they wait and the rest still syncs', A.sync.status().state === 'idle' && A.sync.status().waiting === 1, JSON.stringify(A.sync.status()));
  A.sync.fetch = real; await both(A, B);
  check('until the site knows them', Boolean(B.store.data.lists[kept.id]) && A.sync.status().waiting === 0);

  // 10. A device with its own library joins: the two are combined
  const C = device('C', await signIn(who), false);
  C.store.add({ title: 'Only On C', artist: 'C Artist' }); const dupe = C.store.add({ title: x.title, artist: x.artist, mbid: x.mbid }); C.store.review(dupe, '');
  C.store.data.albums[dupe].addedAt = 5; // long before A added it
  C.store.rate(dupe, 4); C.store.data.albums[dupe].ratedAt = 10; C.store.data.albums[dupe].ratingLog = [[10, 4]];
  C.sync.start(id); await both(C, A, B); await both(C, A, B);
  check('its albums join the account', Boolean(byTitle(A, 'Only On C')) && Boolean(byTitle(B, 'Only On C')));
  const xs = [A, B, C].map((d) => albums(d).filter((a) => a.title === x.title && a.artist === x.artist));
  check('an album both had is one album, under the id of whoever added it first', xs.every((l) => l.length === 1 && l[0].id === dupe), xs.map((l) => l.map((a) => a.id).join('+')).join(' / '));
  check('keeping the newer rating, not the old one from the joining device', xs.every((l) => l[0] && l[0].rating === 10 && l[0].image === url), xs.map((l) => l[0] && l[0].rating).join('/'));
  check('all three end the same', shape(A) === shape(B) && shape(B) === shape(C), `${albums(A).length}/${albums(B).length}/${albums(C).length}`);
  check('and go quiet', await quiet(A) && [A, B, C].every((d) => d.sync.status().waiting === 0));

  // 11. Restarting a device picks up where it left off
  A.store.flush(); // it saves a moment after a change; the restart comes after that
  const saved = new Map(A.mem);
  const A2 = device('A2', tokenA); for (const [k, v] of saved) A2.mem.set(k, v);
  // (a restart reads its files again)
  const A3 = (() => { const d = device('A3', tokenA); for (const [k, v] of saved) d.mem.set(k, v); d.store.load(); d.plays.load(); return d; })();
  const { Sync } = require(CORE + 'sync');
  A3.sync = new Sync({ store: A3.store, plays: A3.plays, wrapped: A3.wrapped, prefs: A3.prefs, fetch: A3.sync.fetch });
  A3.sync.start(id); await round(A3);
  check('a restarted device has nothing to send and asks only for what is new', A3.sync.status().waiting === 0 && A3.sync.state.cursor > 0 && shape(A3) === shape(A));

  // 12. Signing out, and the account being deleted
  for (const d of [A, B, C, A3]) d.sync.stop();
  await fetch(`${SITE}/api/account`, { method: 'DELETE', headers: { Authorization: `Bearer ${tokenA}` } });
  B.sync.on_ = true; let dropped = false; B.sync.on('signed-out', () => { dropped = true; }); await B.sync.run();
  check('a device of a deleted account is told it is signed out', dropped);
  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
