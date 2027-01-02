'use strict';

// Checks the flight's rules (this folder) as the window uses them.
//   node flight/checks.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Flight = require('../src/renderer/flight');

const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'flight.wasm'));
const sun = (name, x, y, more = {}) => ({ name, x, y, b: 1.8, R: 6, m: 0.7, friend: false, bare: false, rings: [3, 4.5, 6], ...more });
const galaxy = (many = 40) => ({
  suns: [sun('Ambient', 0, 0, { m: 1 }), sun('Jazz', 17, 4), sun('Rock', -16, 9), sun('Adrift', 3, -18, { b: 0, bare: true }), sun('A friend', 34, 16, { friend: true })],
  planets: Array.from({ length: many }, (_, i) => ({ name: `album ${i}`, sun: i % 5, r: 3 + (i % 3) * 1.5, th: i * 2.4, size: 0.8 + (i % 4) * 0.3, rating: i % 11 })),
});
const still = { dt: 1 / 60, calm: false, aspect: 1.6, steerX: 0, steerY: 0, more: 0, set: -1, boost: false, lookX: 0, lookY: 0, ahead: 0, side: 0, run: false, jump: false };
const songs = (n) => Array.from({ length: n }, (_, i) => ({ plays: i % 7, score: i % 11, seconds: 200 }));
const open = (many) => Flight.open(code, galaxy(many));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** Goes on until something happens, or for so many seconds. */
function until(f, done, seconds = 30, given = {}) {
  for (let i = 0; i < seconds * 60; i++) { const s = f.step({ ...still, ...given }); for (const [k, v] of Object.entries(s)) if ([].concat(v).some((x) => typeof x === 'number' && !Number.isFinite(x))) assert.fail(`${k} isn’t a number while ${s.phase}`); if (done(s)) return i / 60; }
  return -1;
}
/** Everything in the sky: albums and genres by what they are. */
const sky = (f, ...a) => { const n = f.show(...a); return Array.from({ length: n }, (_, i) => Array.from(f.sky.now.slice(i * 20, i * 20 + 20))); };

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('the same library makes the same galaxy', async () => {
  const [a, b] = [await open(), await open()];
  a.step(still); b.step(still);
  assert.deepEqual(sky(a, 3, 800, -1, -1, 0), sky(b, 3, 800, -1, -1, 0));
});
check('it begins outside, looking in', async () => {
  const f = await open(); const s = f.step(still);
  assert.equal(s.phase, 'flying');
  assert.ok(s.out > 0.9 && s.out < 1.3, String(s.out));
  const suns = sky(f, 0, 800, -1, -1, 0).filter((r) => r[0] === 1);
  assert.equal(suns.length, 4); // the one without a pull has no body
  for (const r of suns) assert.ok(r[2] * s.ahead[0] + r[3] * s.ahead[1] + r[4] * s.ahead[2] > 0, 'behind you');
});
check('what’s furthest is drawn first', async () => {
  const f = await open(); f.step(still);
  const far = sky(f, 0, 800, 2, -1, 0).map((r) => Math.hypot(r[2], r[3], r[4]));
  for (let i = 1; i < far.length; i++) assert.ok(far[i] <= far[i - 1] + 0.01);
  assert.ok(sky(f, 0, 800, 2, -1, 0).some((r) => r[0] === 2 && r[1] === 2), 'the album that’s on has a moon');
});
check('the throttle, and the boost', async () => {
  const f = await open();
  until(f, () => false, 2, { more: 1 }); const fast = f.now.speed;
  until(f, () => false, 1, { boost: true });
  assert.ok(fast > 100 && f.now.speed > fast * 1.5, `${fast} ${f.now.speed}`);
  until(f, () => false, 4, { more: -1 });
  assert.ok(f.now.speed < 2, String(f.now.speed));
});
check('flying through everything never ends up inside of it, nor too far out', async () => {
  const f = await open(120);
  for (let i = 0; i < 9000; i++) {
    const s = f.step({ ...still, boost: i % 400 < 300, steerX: Math.sin(i / 90), steerY: Math.sin(i / 37) * 0.6, set: 1 });
    assert.ok(s.out < 2.8, `out at ${s.out}`);
    if (i % 20) continue;
    for (const r of sky(f, 0, 800, -1, -1, 0)) assert.ok(Math.hypot(r[2] + s.cam[0] - s.ship[0], r[3] + s.cam[1] - s.ship[1], r[4] + s.cam[2] - s.ship[2]) > r[5] * 1.02, `inside ${r[0]} ${r[1]}`);
  }
});
check('flying by itself gets to every album and genre, past whatever is in the way, and faces it', async () => {
  const f = await open(60);
  for (let i = 0; i < 64; i++) {
    const to = i < 60 ? (i * 23) % 60 : Flight.SUN + i - 60;
    f.step(still); assert.ok(f.go(to, false));
    const took = until(f, (s) => {
      for (const r of sky(f, 0, 800, -1, -1, 0)) assert.ok(Math.hypot(r[2] + s.cam[0] - s.ship[0], r[3] + s.cam[1] - s.ship[1], r[4] + s.cam[2] - s.ship[2]) > r[5] * 0.98, `through ${r[0]} ${r[1]} on the way to ${to}`);
      return s.arrived === 'there';
    }, 12);
    assert.ok(took > 1 && took < 8, `${to}: ${took}`);
    until(f, () => false, 0.6);
    const s = f.now; const row = sky(f, 0, 800, -1, -1, 0).find((r) => r[0] === (to < Flight.SUN ? 0 : 1) && r[1] === to % Flight.SUN);
    if (to === Flight.SUN + 3) continue; // no body to face
    const d = Math.hypot(row[2], row[3], row[4]);
    assert.ok((row[2] * s.ahead[0] + row[3] * s.ahead[1] + row[4] * s.ahead[2]) / d > 0.97, `${to} isn’t ahead`);
    if (to < Flight.SUN) assert.equal(s.near, to);
  }
});
check('taking the stick stops it', async () => {
  const f = await open(); f.step(still); f.go(5, true); until(f, () => false, 1);
  assert.equal(f.now.phase, 'going'); assert.equal(f.now.going, 5);
  f.step({ ...still, steerX: 1 }); assert.equal(f.now.phase, 'flying'); assert.equal(f.now.going, -1);
  assert.equal(f.go(4000, false), false); assert.equal(f.go(-1, false), false);
});
check('down to an album, out on foot, and away again', async () => {
  const f = await open(); f.step(still); f.go(7, true);
  assert.ok(until(f, (s) => s.phase === 'nearing', 12) > 0); assert.equal(f.now.landed, 7);
  f.ground(songs(12));
  assert.ok(until(f, (s) => s.phase === 'landing', 6) > 0); assert.ok(f.now.veil > 0.9, 'the change is seen');
  assert.ok(until(f, (s) => s.arrived === 'down', 8) > 0);
  const s = f.step(still);
  assert.equal(s.phase, 'walking'); assert.equal(s.high, 0); assert.equal(s.veil, 0);
  assert.equal(f.go(3, false), false); assert.equal(f.land(), -1);
  assert.ok(f.lift()); assert.ok(until(f, (x) => x.phase === 'leaving', 6) > 0); assert.ok(f.now.veil > 0.9);
  assert.ok(until(f, (x) => x.arrived === 'away', 5) > 0);
  assert.equal(f.now.phase, 'flying'); assert.equal(f.now.landed, -1);
});
/** On the ground of an album with so many songs. */
async function ashore(n) { const f = await open(); f.step(still); f.go(7, true); until(f, (s) => s.phase === 'nearing', 12); f.ground(songs(n)); until(f, (s) => s.phase === 'walking', 20); return f; }
check('walking to every song, whether there are none or sixty', async () => {
  for (const n of [0, 1, 12, 30, 60]) {
    const f = await ashore(n);
    assert.equal(f.shape('stones').corners.length / 8, n * 28);
    for (let i = 0; i < n; i++) {
      assert.ok(f.walk(Flight.STONE + i)); until(f, () => false, 15);
      assert.equal(f.now.stone, i, `${i} of ${n}`);
    }
    for (let i = 0; i < n; i += 7) { // and in a tall, narrow window, where you stand further off
      assert.ok(f.walk(Flight.STONE + i)); for (let k = 0; k < 900; k++) f.step({ ...still, aspect: 0.48 }); assert.equal(f.now.stone, i, `${i} of ${n}, narrow`);
    }
    assert.equal(f.walk(Flight.STONE + n), false);
    assert.ok(f.walk(Flight.SHIP)); until(f, () => false, 14);
    assert.ok(Math.hypot(f.now.cam[0], f.now.cam[1]) < 9, 'not at the ship');
  }
});
check('nobody walks through the ship or off over the hills', async () => {
  const f = await ashore(20);
  for (let i = 0; i < 12000; i++) {
    const s = f.step({ ...still, ahead: 1, run: true, lookX: Math.sin(i / 200) * 0.02, jump: i % 90 === 0 }); const r = Math.hypot(s.cam[0], s.cam[1]);
    assert.ok(r > 2.6 && r < s.edge + 14.5, String(r));
  }
});
check('what’s pointed at', async () => {
  const f = await open(); f.step(still); f.go(9, false); until(f, (s) => s.arrived === 'there', 12); until(f, () => false, 1.5);
  assert.equal(f.pick(0, 0, 0.01), 9);
  const g = await ashore(10); g.walk(Flight.STONE + 4); until(g, () => false, 14);
  assert.equal(g.pick(0, 0, 0.01), Flight.STONE + 4);
  g.step({ ...still, lookY: -0.7 }); assert.equal(g.pick(0, -0.5, 0.01), Flight.GROUND);
});
check('pointing at things on the way doesn’t change where you’re walking', async () => {
  const f = await ashore(12); f.walk(Flight.STONE); for (let i = 0; i < 900; i++) { f.step(still); f.pick(0, -0.2, 0.01); }
  assert.equal(f.now.stone, 0);
  f.step({ ...still, lookY: -0.5 }); assert.equal(f.pick(0.5, -0.6, 0.01), Flight.GROUND); const from = [...f.now.cam]; assert.ok(f.walk(Flight.GROUND)); until(f, () => false, 3);
  assert.ok(Math.hypot(f.now.cam[0] - from[0], f.now.cam[1] - from[1]) > 0.5, 'the ground is somewhere to go');
});
check('names don’t lie over each other', async () => {
  const f = await open(120); f.step(still); f.go(Flight.SUN, false); until(f, (s) => s.arrived === 'there', 12);
  const n = f.name(1280, 800); assert.ok(n > 4, String(n));
  const rows = Array.from({ length: n }, (_, i) => f.names.now.slice(i * 6, i * 6 + 6));
  for (const a of rows) for (const b of rows) if (a !== b) assert.ok(Math.abs(a[1] - b[1]) >= 110 || Math.abs(a[2] - b[2]) >= 34);
});
check('the chart holds everything, and knows what’s where', async () => {
  const f = await open(); f.step(still);
  const n = f.map(900, 600); assert.equal(n, 5 + 40 + 1);
  const at = (i) => f.chart.now.slice(i * 4, i * 4 + 4);
  for (let i = 0; i < 5 + 40; i++) { const [x, y] = at(i); assert.ok(x > 0 && x < 900 && y > 0 && y < 600); }
  assert.equal(f.mapAt(at(0)[0], at(0)[1]), Flight.SUN);
  const [x, y] = at(5 + 12); assert.ok(f.mapAt(x, y) >= 0);
  assert.equal(f.mapAt(2, 2), -1);
});
check('a library that changes underway', async () => {
  const f = await ashore(5); f.change(galaxy(50), 7); f.step(still);
  assert.equal(f.now.phase, 'walking'); assert.equal(f.now.landed, 7);
  f.change(galaxy(3), -1); f.step(still); assert.equal(f.now.phase, 'flying'); assert.equal(f.now.landed, -1);
  f.change({ suns: [], planets: [] }, -1); until(f, () => false, 2, { boost: true }); assert.equal(f.show(0, 800, -1, -1, 0), 0);
});
check('shapes are whole', async () => {
  const f = await ashore(8);
  for (const which of ['ship', 'cockpit', 'ground', 'stones', 'orbits']) {
    const { corners, order } = f.shape(which); const many = corners.length / 8;
    assert.ok(many > 0 && order.length > 0, which);
    for (const i of order) assert.ok(i < many, which);
    for (let i = 0; i < many; i++) { const n = Math.hypot(corners[i * 8 + 3], corners[i * 8 + 4], corners[i * 8 + 5]); assert.ok(Math.abs(n - 1) < 0.01, `${which} ${i}: ${n}`); }
  }
  // Seen from outside, each side goes round the same way as it faces.
  for (const which of ['ship', 'ground', 'stones', 'cockpit']) {
    const { corners: c, order: o } = f.shape(which); let wrong = 0;
    for (let i = 0; i < o.length; i += 3) {
      const [a, b, d] = [o[i], o[i + 1], o[i + 2]].map((k) => c.slice(k * 8, k * 8 + 6));
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (n[0] * (a[3] + b[3] + d[3]) + n[1] * (a[4] + b[4] + d[4]) + n[2] * (a[5] + b[5] + d[5]) < -0.9 * Math.hypot(...n)) wrong++; // three normals: a ledge's are softened
    }
    assert.equal(wrong, 0, `${which}: ${wrong} of ${o.length / 3} the wrong way round`);
  }
});
check('a frame is quick', async () => {
  const f = await open(400); const from = performance.now();
  for (let i = 0; i < 1000; i++) { f.step({ ...still, set: 0.5 }); f.show(i / 60, 900, 3, -1, 0); f.name(1400, 900); }
  const each = (performance.now() - from) / 1000; assert.ok(each < 2, `${each.toFixed(2)} ms`);
  console.log(`   ${each.toFixed(3)} ms a frame with 400 albums`);
});
check('closing one and opening the next', async () => { for (let i = 0; i < 5; i++) { const f = await open(); f.step(still); f.close(); f.close(); } });

(async () => {
  let bad = 0;
  for (const [name, fn] of checks) { try { await fn(); console.log(`ok   ${name}`); } catch (err) { bad++; console.log(`FAIL ${name}\n     ${String(err.message || err).split('\n').slice(0, 6).join('\n     ')}`); } }
  console.log(bad ? `${bad} of ${checks.length} failed` : `All ${checks.length} passed`);
  process.exit(bad ? 1 : 0);
})();
