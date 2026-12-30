'use strict';

// Friends, on the person's own device: old and new hear the same answers from
// the site and play the same songs, and show, keep and say the same.

const f = require('../fuzz');

const CODES = ['abcDEF_-1234', 'x'.repeat(40), 'x'.repeat(60), 'short', 'é'.repeat(12)];
const words = () => f.pick([f.title(), f.title(), f.artist(), f.mess(), '', undefined, null, '👑'.repeat(170), 'x'.repeat(400)]);
const picture = () => f.pick(['https://a.test/1.jpg', 'data:image/png;base64,x', 'http://a.test/2', '', undefined]);
const song = (at) => ({ title: f.title(), artist: f.artist(), album: f.pick([f.title(), '']), image: f.pick(['', '', 'https://a.test/1.jpg']), device: f.pick(['aaaaaaaa', 'bbbbbbbb']), artKey: f.pick(['', 'abc', 'zz9']), playing: f.rnd() < 0.8, positionMs: f.int(90_000), durationMs: f.pick([0, 200_000]), at: at - f.int(9000) });
const shownAlbum = () => f.pick([['info', { title: f.pick([f.title(), f.mess()]), artist: f.pick([f.artist(), '']), year: f.pick([null, 2016]), type: f.pick(['', 'Album']), mbid: f.pick(['', 'x-1']) }], ['rating', { rating: f.pick([null, 7, 10]), ratedAt: f.pick([null, 5]) }], ['genres', { genres: f.pick([[], [{ name: 'rap', w: 1 }], undefined]) }], ['cover', { image: f.pick(['', 'https://a.test/1']) }], ['gone', {}], ['odd', { x: 1 }], ['info', null]]);

module.exports = async ({ same, old, now }) => {
  f.reseed(1401);
  const sides = [(m) => old(`src/core/${m}`), (m) => now(`src/core/${m}`)];
  const { Friends: Was } = sides[0]('friends');
  const { Friends: Is } = sides[1]('friends');
  const links = f.many(4000, () => f.pick([(c) => c, (c) => ` ${c}\n`, (c) => `https://x.test/?friend=${c}`, (c) => `https://x.test/?a=1&friend=${c}&b=2`, (c) => `friend=${c}`, (c) => `?friend=a&friend=${c}`, (c) => `??friend=${c}é`])(f.pick([...CODES, f.mess()])));
  same('the code in a friend link', [...links, null, undefined, 5, {}], (x) => Was.codeOf(x), (x) => Is.codeOf(x));

  const real = { now: Date.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  let clock = 0;
  Date.now = () => clock;
  globalThis.setTimeout = () => 1; // nothing here waits: what a timer would do is done by hand
  globalThis.clearTimeout = () => {};
  const pairs = [];
  try {
    for (let run = 0; run < (Number(process.env.RUNS) || 250); run++) {
      clock = 1_760_000_000_000 + run * 1e6;
      const ids = f.many(5, (i) => `friend-${i}${f.pick(['', 'é', 'Z'])}`).concat('12', '7');
      const answers = { live: null, albums: null, say: null };
      const heard = [[], []];
      const kept = [new Map(), new Map()];
      const both = sides.map((load, i) => {
        Object.assign(load('host'), { platform: 'web', data: { read: (k) => kept[i].get(k) ?? null, write: (k, t) => kept[i].set(k, t), remove: (k) => kept[i].delete(k) }, account: { has: () => true, forgetFriend() {} } });
        const sync = { state: { device: 'cccccccc' }, async ask(to, init, raw) {
          heard[i].push([to, init]);
          if (raw) return { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
          if (to.startsWith('/api/live?')) return structuredClone(answers.live);
          if (to === '/api/live') return structuredClone(answers.say);
          return structuredClone(answers.albums[to.split('/')[3]] || { rev: 1, items: [], more: false });
        } };
        const one = new (load('friends').Friends)({ account: { data: { account: { id: 'me' } }, site: 'https://x.test' }, sync, art: async () => 'data:image/jpeg;base64,AA==' });
        for (const name of ['relay', 'change', 'relay-art']) one.on(name, () => heard[i].push(name));
        one.data = one.blank('me');
        return one;
      });
      const since = Object.fromEntries(ids.map((id) => [id, 1000 + f.int(3)]));
      const settle = async () => { for (let k = 0; k < 12; k++) await new Promise((r) => setImmediate(r)); };
      let playing = null;
      for (let step = 0; step < 14; step++) {
        clock += f.pick([500, 3000, 9000, 240_000]);
        if (f.rnd() < 0.6) {
          const there = ids.filter(() => f.rnd() < 0.7);
          answers.live = { now: clock + 700, share: f.rnd() < 0.8, link: 'l', playing: f.maybe(0.6, () => song(clock), null), friends: there.map((id) => ({ id, name: f.pick(['Ann', 'Bo']), picture: '', since: since[id], rev: f.int(4), playing: f.maybe(0.5, () => song(clock), null) })) };
          if (f.rnd() < 0.3 && both[0].relay) answers.live.playing = { ...both[0].relay, receivedAt: undefined, at: clock, positionMs: both[0].relay.positionMs + f.pick([0, 9000]) };
          answers.albums = Object.fromEntries(there.map((id) => [encodeURI(id), { rev: 1, more: false, items: f.many(f.int(12), () => { const [part, what] = shownAlbum(); return [f.pick(['a1', 'b2', '10', '9']), part, 5, what]; }) }]));
          answers.albums = { ...answers.albums, ...Object.fromEntries(there.map((id) => [id, answers.albums[encodeURI(id)]])) };
          for (const one of both) await one.poll();
        } else {
          answers.say = f.pick([{ ok: true, wantArt: true }, { ok: true, wantArt: false }]);
          playing = f.pick([null, playing, playing && { ...playing, positionMs: (playing.positionMs || 0) + 9000 }, playing && { ...playing, receivedAt: clock }, { status: 'active', trackKey: f.pick([words(), `a\u0001${f.title()}`]), title: f.title(), artist: words(), album: words(), albumArtist: words(), appName: words(), image: picture(), music: f.pick([true, false, undefined, 'x']), playing: f.pick([true, true, false, undefined]), positionMs: f.pick([0, 1234.5, undefined, 90_000]), durationMs: f.pick([undefined, 200_000.4, 0]), receivedAt: f.pick([clock, undefined, clock - 3000]) }]);
          for (const one of both) { one.now(playing); await one.say(); }
        }
        await settle();
        const seen = both.map((one, i) => ({ info: one.info(), relay: one.relay, said: one.said, heard: heard[i].splice(0), kept: [...kept[i]] }));
        const half = (x) => JSON.parse(JSON.stringify(x).replace(/\\+u[dD][89a-fA-F][0-9a-fA-F]{2}|\ufffd/g, ''));
        pairs.push(seen.map(half));
      }
    }
  } finally { Object.assign(Date, { now: real.now }); Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout }); }
  same('friends: shown, kept and said', pairs, (p) => p[0], (p) => p[1]);
  if (process.env.SHOW) console.log(`    ${pairs.filter((p) => p[1].info.profiles.some((x) => x.albums.length)).length} with friends’ albums, ${pairs.reduce((n, p) => n + p[1].heard.filter((h) => h[0] === '/api/live').length, 0)} said`);
};
