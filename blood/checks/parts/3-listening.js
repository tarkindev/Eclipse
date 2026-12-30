'use strict';

const f = require('../fuzz');
const w = require('../world');

/** Home's numbers as src/core/app.js worked them out. */
function homeWas(Resolver, albums, all) {
  const resolver = new Resolver(albums, all);
  const lib = {}; const outside = new Map(); let last = null;
  for (const p of all) {
    const hit = resolver.resolve(p);
    if (hit.lib) { const e = lib[hit.lib.id] || (lib[hit.lib.id] = [0, 0]); e[0]++; e[1] = p.t; } else {
      const e = outside.get(hit.key) || { artist: hit.artist, title: hit.title, plays: 0, last: 0 };
      e.plays++; e.last = p.t; outside.set(hit.key, e);
    }
    for (const a of resolver.also(p, hit)) { const e = lib[a.id] || (lib[a.id] = [0, 0]); e[0]++; e[1] = p.t; }
    last = { track: p.track, artist: p.artist, album: p.album, t: p.t, id: hit.lib ? hit.lib.id : null };
  }
  const strangers = [...outside.values()].filter((e) => e.plays >= 2).sort((a, b) => b.last - a.last);
  return { lib, strangers: strangers.slice(0, 40), strangerCount: strangers.length, last };
}

module.exports = ({ same, old, blood }) => {
  f.reseed(23);
  const li = old('src/core/listening.js');
  const worlds = f.many(700, (i) => { const albums = w.library(f.int(i % 7 ? 30 : 5), li); return { albums, plays: w.history(albums, f.int(300)) }; });
  const held = (plays, ask) => { const h = blood.say('plays.hold', JSON.stringify({ imported: plays })); try { return ask(h); } finally { blood.call('plays.drop', h); } };
  same('listening.home', worlds, (x) => homeWas(li.Resolver, x.albums, x.plays), (x) => held(x.plays, (h) => blood.call('listening.home', h, x.albums)));
  same('listening.scores', worlds, (x) => Object.fromEntries(li.trackScores(x.albums)), (x) => blood.call('listening.scores', x.albums));
  const panels = worlds.filter((x) => x.albums.length).flatMap((x) => f.many(4, () => ({ ...x, a: f.pick(x.albums) })));
  same('listening.album', panels, (x) => li.albumPlays(x.a, x.plays, x.albums), (x) => held(x.plays, (h) => blood.call('listening.album', h, x.a.id, x.albums)));
  same('single', worlds.flatMap((x) => x.albums), li.isSingle, (a) => blood.call('single', a));
  let hits = 0; let also = 0; for (const x of worlds) { const h = homeWas(li.Resolver, x.albums, x.plays); hits += Object.keys(h.lib).length; also += h.strangerCount; }
  console.log(`  covers ${hits} albums played, ${also} outside the library, ${worlds.flatMap((x) => [...li.trackScores(x.albums).values()].flat()).filter((s) => s && s.single).length} shared scores`);
};
