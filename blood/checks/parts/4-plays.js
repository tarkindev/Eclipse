'use strict';

const path = require('node:path');
const f = require('../fuzz');
const w = require('../world');

module.exports = async ({ same, old, blood }) => {
  f.reseed(31);
  const files = require('./2-imports');
  const host = old('src/core/host.js');
  let disk = new Map();
  host.files = { size: () => 0, text: (p) => disk.get(p), name: (p) => path.basename(p) };
  host.data = { read: () => null, write() {}, append() {}, remove() {} };
  const { Plays } = old('src/core/plays.js');

  // The merged list, from every source and device.
  const DAY = 86400000;
  const range = () => { const a = w.T0 + f.int(300) * DAY / 4; return [a, a + (f.int(60) - 2) * DAY]; };
  const ranges = () => blood.call('plays.ranges', f.many(f.int(4), range));
  const some = f.many(500, () => {
    const lib = w.library(5, old('src/core/listening.js'));
    const make = (n, apps) => w.history(lib, f.int(n), { days: 120, apps });
    const live = make(80, ['Spotify', 'Apple Music', 'foobar2000', 'Other']);
    const log = {}; for (const d of f.many(f.int(3), w.id)) for (const day of f.many(f.int(3), f.int)) log[`2025-01-0${day}/${d}`] = f.rnd() < 0.5 ? live.slice(0, f.int(30)).map((p) => ({ ...p, t: p.t + f.int(100000) - 30000, track: f.maybe(0.5, p.track.toUpperCase(), p.track) })) : make(20, ['Spotify', 'Other']);
    const row = (p) => [p.t, p.ms, p.track, p.artist, p.album];
    const synced = make(50, ['Spotify']);
    const spotify = {}; if (f.rnd() < 0.5) spotify['2025-01-01/x'] = [...synced.slice(0, 10).map(row), ...make(20, ['']).map(row)];
    return { live, imported: make(80, ['Spotify', 'Apple Music']).map((p) => ({ ...p, app: p.app, imported: true })), synced: synced.map(row), ranges: f.maybe(0.8, () => ({ Spotify: ranges(), 'Apple Music': ranges(), Other: ranges() }), {}), syncRanges: ranges(), others: { log, spotify, ranges: f.maybe(0.5, () => ({ x: ranges() }), {}) } };
  });
  const make = (x) => { const p = new Plays(); Object.assign(p, structuredClone(x)); p.synced = x.synced.map((r) => p.fromSyncRow(r)); return p; };
  const hold = (x, ask) => {
    const p = make(x);
    const h = blood.say('plays.hold', JSON.stringify({ imported: p.imported, synced: p.synced, live: p.live, ranges: p.ranges, syncRanges: p.syncRanges, theirRanges: p.others.ranges, theirLog: p.others.log, theirSync: p.others.spotify }));
    try { return ask(h); } finally { blood.call('plays.drop', h); }
  };
  same('plays merged', some, (x) => make(x).all(), (x) => hold(x, (h) => blood.call('plays.all', h)));
  same('plays status', some, (x) => { const { log, imported, synced } = make(x).status(); return { log, imported, synced }; }, (x) => hold(x, (h) => blood.call('plays.status', h)));

  // Pieces from the account.
  const day = () => f.pick(['2025-01-01', '2025-01-02', '2025-02-28', '2024-02-29', '1970-01-01']);
  const inDay = (d) => Date.parse(`${d}T00:00:00Z`) + f.int(DAY * 1.2);
  const word = () => f.pick([f.title, f.mess, f.odd])();
  const logs = f.many(3000, () => { const d = day(); return { d, rows: f.pick([null, 'x', ...f.many(9, () => f.many(f.int(6), () => ({ t: f.maybe(0.95, () => inDay(d), 'x'), ms: f.pick([30000, 29999, '40000', 123456.7, null]), track: word(), artist: word(), album: word(), app: f.pick(['Spotify', '', undefined, f.mess()]), aa: f.maybe(0.3, word, undefined) })))]) }; });
  const stored = (r) => Array.isArray(r) && r.map((p) => f.maybe(0.95, () => [p.t, p.ms, p.track, p.artist, p.album, '', p.aa], null));
  same('plays from another device', logs, ({ d, rows }) => { const p = new Plays(); p.putLog(d, 'dev', rows, false); return p.others.log[`${d}/dev`] || []; }, ({ d, rows }) => blood.call('plays.log', d, rows));
  same('synced plays from another device', logs.map((x) => ({ d: x.d, rows: stored(x.rows) })), ({ d, rows }) => { const p = new Plays(); p.putSpotify(d, 'dev', rows, false); return p.others.spotify[`${d}/dev`] || []; }, ({ d, rows }) => blood.call('plays.spotify', d, rows));
  same('history from another device', logs.map((x) => ({ m: x.d.slice(0, 7), rows: stored(x.rows), app: f.pick(['Spotify', 'Apple Music']) })), ({ m, rows, app }) => { const p = new Plays(); p.putHistory(app, m, rows); return p.imported; }, ({ m, rows, app }) => blood.call('plays.history', app, m, rows).sort((a, b) => a.t - b.t));
  const times = f.many(20000, () => Math.floor((f.rnd() - 0.3) * 8e12));
  same('days', times, (t) => new Date(t).toISOString().slice(0, 10), (t) => blood.call('day', t));

  // Watching a player: long runs of looks, each run through both.
  const tracks = f.many(5, () => ({ title: f.title(), artist: f.artist(), album: f.title(), albumArtist: f.maybe(0.3, f.artist) }));
  const runs = f.many(1500, () => {
    let now = w.T0; let cur = f.pick(tracks); let at = 0;
    return f.many(60, () => {
      const gap = f.pick([1000, 5000, 5000, 9000, 15000, 60000]); now += gap; at += gap;
      if (f.rnd() < 0.05) { cur = f.pick(tracks); at = 0; } else if (f.rnd() < 0.05) at = f.int(200000);
      const state = f.rnd() < 0.03 ? f.pick([null, { status: 'empty' }]) : { status: 'active', ...cur, album: f.maybe(0.97, cur.album), trackKey: `k${tracks.indexOf(cur)}`, playing: f.rnd() < 0.93, positionMs: at, receivedAt: f.maybe(0.9, now - 200, undefined), durationMs: f.pick([0, 180000, 240000, undefined]), appName: f.pick(['Spotify', '', undefined]) };
      return { state, now, stale: f.rnd() < 0.02, claim: f.rnd() < 0.05 ? { track: 'Claimed', artist: 'Someone', album: 'Claimed' } : null };
    });
  });
  same('watching a player', runs, (run) => {
    const p = new Plays(); const seen = []; let claim = null; p.claim = () => claim;
    for (const x of run) { claim = x.claim; p.observe(x.state, x.now, x.stale); seen.push(p.cur && { ...p.cur }); }
    p.finish();
    return { seen, live: p.live };
  }, (run) => {
    let cur = null; const live = []; const seen = [];
    for (const x of run) {
      const on = Boolean(x.state && x.state.status === 'active' && x.state.title);
      const r = blood.call('plays.observe', cur, on, x.state, on ? x.claim : null, x.now, x.stale);
      cur = r.cur; if (r.play) live.push(r.play); seen.push(cur);
    }
    const p = blood.call('plays.finish', cur); if (p) live.push(p);
    return { seen, live };
  });

  // Importing history files, several at a time.
  const picks = f.many(1500, () => {
    const lib = files.appleLibrary();
    const songs = (Array.isArray(lib) ? lib : lib.songs).filter((s) => s && s.Artist && s.Album).map((s) => ({ title: s.Title || s['Track Name'] || s.name, artist: s.Artist, album: s.Album }));
    if (!songs.length) songs.push(files.song());
    const kinds = { spotify: () => JSON.stringify(files.spotify()), library: () => JSON.stringify(lib), activity: () => files.activity(songs), daily: () => files.daily(songs), old: () => JSON.stringify(files.oldSpotify()), junk: () => f.pick(['', '{}', '[1', 'a,b\n1,2', '"x"', '[]']) };
    const set = f.pick([['spotify'], ['spotify', 'spotify'], ['activity'], ['activity', 'library'], ['library', 'daily'], ['daily', 'activity', 'library'], ['spotify', 'library'], ['library'], ['old'], ['junk'], ['spotify', 'daily', 'library'], ['daily']]);
    return set.map((k, i) => [`${k}${i}.json`, kinds[k]()]);
  });
  const was = new Map();
  for (const list of picks) {
    disk = new Map(list);
    const p = new Plays();
    try { const first = await p.importFiles(list.map((x) => x[0])); const again = await p.importFiles(list.map((x) => x[0])); was.set(list, { first, added: again.added, plays: p.imported, ranges: p.ranges }); } catch (err) { was.set(list, err); }
  }
  same('importing history', picks, (l) => { const v = was.get(l); if (v instanceof Error) throw v; return v; }, (list) => {
    const kept = []; let ranges = {};
    const once = () => {
      const h = blood.call('history.open');
      for (const [name, text] of list) blood.say('history.add', `${h}\u0001${name}\u0001${text}`);
      const r = blood.call('history.done', h, kept.map((p) => [p.t, p.ms, p.track]), ranges);
      let added = 0;
      for (const s of r.sources) { kept.push(...s.plays); added += s.plays.length; ranges = { ...ranges, [s.source]: s.ranges }; }
      kept.sort((a, b) => a.t - b.t);
      return { added, found: r.found, files: list.length, sources: r.sources.map((s) => s.source), notes: r.note ? [r.note.replace('#', r.missing.toLocaleString())] : [] };
    };
    const first = once(); const again = once();
    return { first, added: again.added, plays: kept, ranges };
  });
  const kinds = {}; for (const v of was.values()) { const k = v instanceof Error ? v.message.slice(0, 50) : 'imported'; kinds[k] = (kinds[k] || 0) + 1; }
  console.log('  covers', kinds);
};
