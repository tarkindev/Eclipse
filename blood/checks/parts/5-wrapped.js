'use strict';

const f = require('../fuzz');
const w = require('../world');

module.exports = ({ same, old, blood }) => {
  f.reseed(47);
  const li = old('src/core/listening.js');
  const { compute } = old('src/core/wrapped.js');
  const cases = f.many(900, (i) => {
    const year = 2026;
    const from = new Date(...f.pick([[2025, 0], [2025, 11], [2026, 1]]), 20).getTime();
    const days = f.pick([120, 400, 400, 700]);
    const albums = w.library(f.int(i % 5 ? 40 : 4), { ...li, from, days });
    if (f.rnd() < 0.4) for (const a of albums.slice(0, 12)) if (a.rating) { a.ratedAt = new Date(2026, 4, 9, f.int(24)).getTime() + f.int(3600000); if (a.ratingLog && a.ratingLog.length) a.ratingLog[a.ratingLog.length - 1] = [a.ratedAt, a.rating]; }
    const plays = w.history(albums, f.pick([0, 20, 200, 900]), { from, days }).sort((a, b) => a.t - b.t);
    // Artists first heard this year, some on one day, and ratings soon (or long) after a first listen.
    if (f.rnd() < 0.5) {
      const t0 = new Date(2026, f.int(9), 5).getTime();
      for (let n = f.int(9); n > 0; n--) { const who = `New Act ${f.int(1000)}`; const at = t0 + f.pick([0, 1, 20]) * 86400000 + f.int(80000000); for (let k = 1 + f.int(5); k > 0; k--) plays.push({ t: at + k * 300000, ms: 200000, track: f.title() || 'x', artist: who, album: `Debut ${who}`, app: 'Spotify', imported: true, exact: true }); }
      plays.sort((a, b) => a.t - b.t);
    }
    if (f.rnd() < 0.5) for (const a of albums.slice(0, 8)) if (a.rating && a.title.trim() && a.artist.trim() && a.tracks.length) { const t = new Date(2026, 1 + f.int(8), 9).getTime(); a.ratedAt = t + f.pick([40000, 3000000, 90000000, 30 * 86400000]); delete a.ratingLog; for (let i = plays.length - 1; i >= 0; i--) if (plays[i].album.startsWith(a.title.slice(0, 4))) plays.splice(i, 1); plays.push({ t, ms: 100000, track: a.tracks[0].title || 'x', artist: a.artist, album: a.title }); plays.sort((x, y) => x.t - y.t); }
    const keys = new Set(); const r = new li.Resolver(albums, plays);
    for (const p of plays) { const h = r.resolve(p); if (!h.lib) keys.add(h.key); }
    const info = {}; const gaveUp = [];
    for (const k of keys) {
      const x = f.rnd();
      if (x < 0.1) gaveUp.push(k); else if (x < 0.6) info[k] = { looked: true, mbid: 'x', year: f.pick([0, 1999, 2026]), type: f.pick(['', 'Album', 'Single', 'EP']), tracks: f.many(f.int(8), () => ({ title: f.maybe(0.7, () => { const p = f.pick(plays); return p.track; }, f.title) })), image: f.maybe(0.5, 'https://x.test/a.jpg') };
      else if (x < 0.7) info[k] = { image: '', art: true };
    }
    return { year, albums, plays, info, gaveUp };
  });
  const names = (list) => list.map((e) => ({ lib: e.lib ? e.lib.id : null, key: e.key, title: e.title, artist: e.artist }));
  const seen = {};
  same('wrapped', cases, (x) => {
    const out = compute({ ...x, info: (k) => x.info[k], gaveUp: (k) => x.gaveUp.includes(k) });
    const count = (o, at) => { for (const [k, v] of Object.entries(o || {})) if (v && (!Array.isArray(v) || v.length)) seen[at + k] = (seen[at + k] || 0) + 1; };
    count(out.S, ''); count(out.S.L, 'L.'); count(out.S.R, 'R.'); count(out.S.V, 'V.'); count(out.S.cross, 'cross.'); count(out.S.songs, 'song.');
    if (out.S.persona) seen[out.S.persona.name] = (seen[out.S.persona.name] || 0) + 1;
    return { S: out.S, needs: names(out.needs), shown: names(out.shown) };
  }, (x) => {
    const h = blood.say('plays.hold', JSON.stringify({ imported: x.plays }));
    try { return blood.call('wrapped', h, { year: x.year, albums: x.albums, info: x.info, gaveUp: x.gaveUp }); } finally { blood.call('plays.drop', h); }
  });
  console.log('  covers', Object.entries(seen).map(([k, n]) => `${k} ${n}`).join(', '));
};
