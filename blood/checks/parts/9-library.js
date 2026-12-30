'use strict';

// The library: the same made-up actions on the old store and the new one,
// with everything they hold and every answer compared after each.

const f = require('../fuzz');
const { library, history } = require('../world');
const { isDeepStrictEqual, inspect } = require('node:util');

const TYPES = ['Album', 'EP', 'Single', 'Single · Unreleased', 'Album · Unreleased', 'Album · Live', '', 'Album · Compilation', 'unreleased', 'Mixtape'];
// (The old store didn't know music.youtube.com, by a slip in a pattern. The new one does.)
const LINKS = ['https://soundcloud.com/a/b', 'https://www.youtube.com/watch?v=abcdefghijk', 'https://youtu.be/abcdefghijk', 'https://m.youtube.com/watch?v=abcdefghijk', 'http://soundcloud.com/a/b', 'https://evil.test/x', '', 'nonsense', 'https://on.soundcloud.com/xyz', 'javascript:alert(1)'];
const PICTURES = ['https://x.test/a.jpg', 'https://coverartarchive.org/release-group/1/front-250', 'https://is1-ssl.mzstatic.com/image/thumb/a/100x100bb.jpg', 'https://cdn-images.dzcdn.net/images/cover/a/250x250-000000-80-0-0.jpg', 'http://x.test/a.jpg', '', 'eclipse-cover://local/0123456789abcdef01234567.jpg', 'data:image/png;base64,AA', null, undefined, 'https://i.ytimg.com/vi/a/hq.jpg', 'https://i.scdn.co/image/ab'];
const MBIDS = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222', 'ABCDEFAB-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333', '', '', '', undefined, 'nope'];

const every = (s) => Object.values(s.data.albums);
const rating = () => f.pick([1, 5, 7, 10, 11, 0, 7.5, 8.4, '8', '9/10', null, undefined, -2, 'x', 85, 100, NaN]);
const genre = () => f.pick(['Rap', 'art pop', 'Hip-Hop', ' idm ', 'rock', 'ROCK', '', 'r&b', { name: 'Pop', w: 0.5 }, { name: 'Jazz', count: 3 }, { name: '' }, { name: 'soul' }, null, 'x'.repeat(80), { name: 'rock', w: 2 }]);
const genres = () => f.maybe(0.9, () => f.many(f.int(6), genre), undefined);
const track = () => f.pick([
  () => ({ title: f.title(), ms: f.pick([0, 1000, 200000, '3000', -1, null, 1.6]) }), () => ({ title: f.title(), ms: 5, own: true, artist: f.artist() }),
  () => ({ title: '' }), () => ({ title: f.mess(), n: f.odd(), ms: f.odd() }), () => ({ title: 'x'.repeat(400), artist: '' }), () => f.pick([null, 'Song', 7]),
])();
const tracks = () => f.many(f.int(7), track);
const raw = () => {
  const o = {
    title: f.maybe(0.95, f.title, f.word), artist: f.maybe(0.95, f.artist, f.word), year: f.pick([1999, '2007', '2011-02-03', null, 0, 99999, 2026, 'x']), type: f.maybe(0.9, () => f.pick(TYPES), f.odd),
    mbid: f.pick(MBIDS), image: f.pick(PICTURES), genres: genres(), rating: f.maybe(0.5, rating, undefined), review: f.maybe(0.3, () => f.mess() + f.maybe(0.05, 'y'.repeat(12000)), undefined), plays: f.pick([undefined, 0, 12, '7', -4, 3.6]),
  };
  if (f.rnd() < 0.2) o.ratedAt = f.pick([5, 1.7e12, '2024-01-01', null, 'x']);
  if (f.rnd() < 0.2) o.enriched = true;
  if (f.rnd() < 0.2) o.custom = true;
  if (f.rnd() < 0.2) o.tracks = tracks();
  if (f.rnd() < 0.2) o.link = f.pick(LINKS);
  if (f.rnd() < 0.2) o.heard = heard();
  if (f.rnd() < 0.2) o.trackRatings = f.pick([{ a: { r: 5, title: 'A', at: 3 } }, [{ title: 'Runaway', rating: 9 }], null, [{ title: f.title(), rating: rating() }]]);
  return o;
};
const heard = () => ({ track: f.maybe(0.9, f.title, f.mess), artist: f.maybe(0.9, f.artist, f.mess), album: f.maybe(0.4, f.title) });
const tidy = (h) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v.replace(/[\s\u0000-\u001f]+/g, ' ').trim() || 'x'])); // names arrive cleaned
const playing = () => ({ ...heard(), ...(f.rnd() < 0.3 ? { albumArtist: f.artist() } : {}) });

/** What can be done to a library. Each takes what both sides share: which entry, by its place in the list. */
const ACTIONS = {
  add: () => { const r = raw(); return (s) => s.add(r, 'search'); },
  addAgain: (at) => { const more = raw(); return (s) => { const a = at(s); return a && s.add({ ...more, title: a.title, artist: a.artist }, 'search'); }; },
  unreleased: () => { const r = raw(); return (s) => s.addUnreleased(r, 'link'); },
  create: () => { const r = f.maybe(0.95, () => ({ ...raw(), tracks: tracks() }), f.odd); return (s) => s.createAlbum(r); },
  update: (at) => { const r = { ...raw(), ...(f.rnd() < 0.7 ? { tracks: tracks() } : { tracks: undefined }) }; const same = f.rnd() < 0.5; return (s) => { const a = at(s, (x) => x.custom); return s.updateAlbum(a ? a.id : 'none', same && a ? { ...r, title: a.title, artist: a.artist } : r); }; },
  blend: (at) => { const n = f.int(5); return (s) => s.blendGenres(every(s).slice(n, n + 4).map((a) => a.id)); },
  claimCreated: (at) => { const p = playing(); const k = f.int(9); const how = f.int(3); return (s) => { const a = at(s, (x) => x.custom); const t = a && a.tracks[k % (a.tracks.length || 1)]; const q = a && how ? { ...p, track: t ? t.title : p.track, artist: (t && t.artist) || a.artist, album: how === 1 ? a.title : '' } : p; const c = s.claimCreated(q); return c && [c.album.id, c.track]; }; },
  claimUnreleased: (at) => { const p = playing(); const how = f.int(4); return (s) => { const a = at(s, (x) => /unreleased/i.test(x.type)); const h = a && a.heardAs && a.heardAs[0]; const c = s.claimUnreleased(!a || !how ? p : how === 1 && h ? h : { track: a.title, artist: a.artist, album: how === 2 ? p.album : '' }); return c && c.id; }; },
  albumOfSingle: (at) => { const names = f.many(f.int(3), f.title); const k = f.int(9); return (s) => { const a = at(s); const t = a && a.tracks[k % (a.tracks.length || 1)]; if (!a) return null; const c = s.albumOfSingle(a, [...names, ...(t ? [t.title] : [a.title])]); return c && c.id; }; },
  heard: (at) => { const { track, artist, album } = tidy({ album: '', ...heard() }); const h = { track, artist, album }; return (s) => { const a = at(s, (x) => /unreleased/i.test(x.type)); return a && s.rememberHeard(a, h); }; },
  release: (at) => { const r = f.maybe(0.7, raw, null); const same = f.rnd() < 0.5; return (s) => { const a = at(s, (x) => /unreleased/i.test(x.type)); return a && s.release(a.id, r && same ? { ...r, title: a.title, artist: a.artist } : r); }; },
  artistGenres: (at) => { const g = genres() || []; return (s) => s.applyArtistGenres((at(s) || {}).id, g); },
  rate: (at) => { const r = rating(); return (s) => s.rate((at(s) || {}).id, r); },
  review: (at) => { const t = f.maybe(0.8, f.mess, f.odd); return (s) => s.review((at(s) || {}).id, t); },
  tracks: (at) => { const t = f.maybe(0.8, () => tracks().filter((x) => x && typeof x === 'object'), null); return (s) => s.setTracks((at(s) || {}).id, t); },
  rateTrack: (at) => { const k = f.int(9); const r = rating(); const t = f.maybe(0.2, f.word, null); return (s) => { const a = at(s); return a && s.rateTrack(a.id, t || (a.tracks[k % (a.tracks.length || 1)] || {}).title, r); }; },
  editTracks: (at) => { const more = tracks(); const k = f.int(5); return (s) => { const a = at(s); return a && s.editTracks(a.id, [...a.tracks.slice(k).map((t, i) => (i === 0 && t ? { ...t, title: 'Renamed', from: t.title } : { ...t })), ...more]); }; },
  resetTracks: (at) => (s) => s.resetTracks((at(s) || {}).id),
  genres: (at) => { const g = f.maybe(0.9, () => f.many(f.int(8), () => f.pick(['Rap', 'rap ', 'IDM', '', 'soul', 'a, b', 'x'.repeat(90)])), null); return (s) => s.setGenres((at(s) || {}).id, g); },
  cover: (at) => { const u = f.pick(PICTURES); const p = f.rnd() < 0.3; return (s) => s.setCustomCover((at(s) || {}).id, u, p); },
  resetCover: (at) => (s) => s.resetCover((at(s) || {}).id),
  startCover: (at) => { const u = f.pick(PICTURES); return (s) => s.setStartCover((at(s) || {}).id, u); },
  autoCover: (at) => { const g = { image: f.pick(PICTURES) || '', by: f.pick(['caa', 'itunes', 'deezer', '']) }; const p = f.pick(['caa', 'itunes', 'deezer']); return (s) => s.setAutoCover((at(s) || {}).id, g, p); },
  link: (at) => { const u = f.pick(LINKS); return (s) => s.setLink((at(s, (x) => /unreleased/i.test(x.type)) || {}).id, u); },
  files: (at) => { const k = f.int(4); const extra = f.many(f.int(3), () => ({ title: f.title(), file: f.pick(['C:\\m\\a.mp3', '', 'C:\\m\\b.flac']) })); return (s) => { const a = at(s); return a && s.setFiles(a.id, [...a.tracks.slice(k, k + 2).map((t, i) => ({ title: t.title, file: `C:\\music\\${i}.mp3` })), ...extra]); }; },
  clearFiles: (at) => { const t = f.maybe(0.5, f.title); return (s) => s.clearFiles((at(s) || {}).id, t); },
  remove: (at) => (s) => s.remove((at(s) || {}).id),
  found: (at) => { const r = f.maybe(0.8, raw, null); const g = f.many(f.int(5), () => ({ name: f.pick(['rap', 'pop', 'idm']), w: f.pick([1, 0.5]) })); const same = f.rnd() < 0.6; const own = f.rnd() < 0.8; return (s) => { const a = at(s, (x) => x.enrich === 'pending'); const hit = r && { ...r, genres: g, mbid: r.mbid || '', image: r.image || '', type: String(r.type || ''), year: Number(r.year) || null }; return a && s.applyEnrichment({ kind: own ? 'album' : 'profile', id: a.id, album: a }, hit && same ? { ...hit, title: a.title, artist: a.artist } : hit); }; },
  merge: () => { const list = f.many(f.int(8), raw); return (s) => s.merge(list, 'file'); },
  mergeOwn: () => { const list = f.many(3, raw); return (s) => s.merge([...JSON.parse(JSON.stringify(s.exportProfile('Me').albums)).slice(0, 6), ...list], 'eclipse'); },
  profile: () => { const list = f.many(f.int(8), raw); const name = f.maybe(0.8, 'Friend', f.odd); return (s) => s.addProfile(name, 'file', list).count; },
  profileSynced: () => { const p = f.maybe(0.8, () => ({ name: f.word(), source: 'x', importedAt: 5, albums: f.many(f.int(5), () => ({ ...raw(), enrich: f.pick(['pending', 'none', 'done', 'x', undefined]) })) }), f.odd); const id = f.pick(['p1', 'p2']); return (s) => s.putProfileSynced(id, p); },
  synced: (at) => { const r = raw(); const d = f.many(f.int(4), () => f.pick(['rating', 'review', 'genres', 'image', 'customImage', 'autoImage', 'tracks', 'heardAs', 'link', 'year', 'trackRatings', 'files'])); const fresh = f.rnd() < 0.3; if (Array.isArray(r.trackRatings)) delete r.trackRatings; r.type = String(r.type || ''); for (const k of Object.keys(r)) if (r[k] === undefined || f.rnd() < 0.5) delete r[k]; if (f.rnd() < 0.3) r.customImage = f.pick(PICTURES) || ''; if (f.rnd() < 0.3) r.files = f.odd(); return (s) => { const a = fresh ? null : at(s); s.putSynced(a ? a.id : 'synced1', JSON.parse(JSON.stringify(r)), d); }; },
  forget: () => { const go = f.rnd() < 0.05; return (s) => go && s.forget(); },
};

module.exports = ({ same, old, now }) => {
  // Both stores keep nothing on disk, share a clock and make their ids in order.
  const world = (load, dir, first) => {
    const host = load(`${dir}host`);
    const files = new Map();
    let n = 0;
    Object.assign(host, {
      random: () => Buffer.from((++n).toString(16).padStart(11, '0').padStart(12, first), 'hex'),
      data: { read: (k) => files.get(k) ?? null, write: (k, t) => files.set(k, t), keepAside: (k) => k, has: () => true },
      files: { clean: (p) => (/^[a-z]:\\/i.test(String(p || '')) ? String(p) : '') },
    });
    return { Store: load(`${dir}store`).Store, files };
  };
  const was = world(old, 'src/core/', 'a');
  const is = world(now, 'src/core/', 'b');
  const { trackKey } = old('src/core/listening');

  const realNow = Date.now;
  let clock = Date.UTC(2026, 5, 1);
  Date.now = () => clock;
  const quiet = console.error;
  const count = {}; let steps = 0; let bad = 0; let crashed = 0; const crashes = {};
  const RUNS = Number(process.env.RUNS) || 400;
  try {
    for (let run = 0; run < RUNS && bad < 4; run++) {
      f.reseed(9000 + run);
      const start = JSON.stringify({ version: 1, albums: Object.fromEntries((f.rnd() < 0.7 ? library(f.int(14), { trackKey }) : []).map((a) => {
        const old_ = f.rnd();
        // Entries from earlier versions of Eclipse lack fields that came later.
        if (old_ < 0.3) for (const k of ['autoImage', 'customImage', 'trackState', 'tracksEdited', 'trackRatings', 'files', 'tracks']) if (f.rnd() < 0.5) delete a[k];
        const key = f.rnd() < 0.9;
        if (key) a.key = old('src/core/store').albumKey(a.artist, a.title);
        if (a.type === 'Single · Unreleased' && f.rnd() < 0.5) { a.link = f.pick(LINKS); a.heardAs = f.many(f.int(3), heard); }
        return [a.id, a];
      })), profiles: {} });
      const sides = [was, is].map((w) => { w.files.clear(); w.files.set('library.json', start); const s = new w.Store(); s.load(); return s; });
      for (const s of sides) s.changed = () => {};
      // The two number their ids differently: a new one stands for the other's in the same place.
      const ids = new Map();
      const words = (v) => { let t = JSON.stringify(v === undefined ? null : v) || 'null'; for (const [mine, theirs] of ids) t = t.split(mine).join(theirs); return JSON.parse(t); };
      const pair = () => { for (const kind of ['albums', 'profiles']) { const a = Object.keys(sides[0].data[kind]); const b = Object.keys(sides[1].data[kind]); b.forEach((id, i) => { if (id !== a[i] && !ids.has(id) && a[i]) ids.set(id, a[i]); }); } };
      for (let step = 0; step < 30; step++) {
        const name = step ? f.pick(Object.keys(ACTIONS)) : 'load';
        const at = f.int(1000);
        const place = (s, wanted) => { const all = every(s); const list = wanted && at % 5 ? all.filter(wanted) : all; return list[at % (list.length || 1)]; };
        const act = step ? ACTIONS[name](place) : () => null;
        clock += f.pick([1000, 60000, 700000, 86400000]);
        const got = sides.map((s) => { try { return { gave: act(s) }; } catch (err) { return { threw: err.message, stack: err.stack }; } });
        steps++; count[name] = (count[name] || 0) + 1;
        if (got[0].threw && !(got[1].threw || '').startsWith('Eclipse’s')) { crashed++; crashes[name] = (crashes[name] || 0) + 1; break; } // the old store fell over on it: nothing to compare with
        pair();
        const tell = (s, g) => { const { stack, ...rest } = g; const t = words({ ...rest, data: s.data, shown: s.snapshot(), out: s.exportProfile('Me'), next: [s.nextPending(), s.pendingCount(), s.tracksPendingCount(), s.coverPendingCount('itunes')] }); delete t.out.exportedAt; return t; };
        let a; let b;
        try { a = tell(sides[0], got[0]); } catch (err) { crashed++; crashes[`${name}, shown`] = (crashes[`${name}, shown`] || 0) + 1; break; }
        try { b = tell(sides[1], got[1]); } catch (err) { b = { threw: err.stack }; }
        if (isDeepStrictEqual(a, b)) continue;
        bad++;
        const apart = (x, y, p = '') => { if (isDeepStrictEqual(x, y)) return ''; if (x && y && typeof x === 'object' && typeof y === 'object') for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = apart(x[k], y[k], `${p}.${k}`); if (d) return d; } return `${p}: was ${inspect(x, { depth: 3 }).slice(0, 500)}, now ${inspect(y, { depth: 3 }).slice(0, 900)}`; };
        if (process.env.SHOW) console.log(inspect(a.shown.albums, { depth: 4 }).slice(0, 6000));
        console.log(`  ✗ run ${run}, step ${step}: ${name}\n    ${apart(a, b)}${got[1].stack ? `\n    ${got[1].stack.slice(0, 500)}` : ''}`);
        break;
      }
    }
  } finally { Date.now = realNow; console.error = quiet; }
  same('library, action by action', [0], () => 0, () => bad);
  console.log(`${bad ? '✗' : '✓'} library: ${steps} actions, ${bad} differ${crashed ? `, ${crashed} the old code crashed on (${Object.entries(crashes).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}`);
  console.log('  covers', Object.entries(count).map(([k, n]) => `${k} ${n}`).join(', '));
};

Object.assign(module.exports, { ACTIONS, PICTURES, raw });
