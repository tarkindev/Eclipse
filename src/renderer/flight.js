'use strict';

// Flying through the galaxy, worked out. Where every album is, how the ship moves, the ground an album has
// and everything's shape are written in Blood (the flight folder) and run here, in the window, as WebAssembly:
// each frame asks. This carries the numbers over and back; voyage.js flies with it and cosmos.js draws it.

const Flight = (() => {
  const BIG = 1 << 20; // numbers a shape's corners may take, and joins
  const SUN = 100000; const STONE = 200000; const SHIP = 300000; const GROUND = 400000; // what `pick` finds, with an album's own number below them
  const PHASES = ['flying', 'going', 'nearing', 'landing', 'walking', 'lifting', 'leaving'];
  const utf8 = new TextEncoder();
  const lines = (names) => utf8.encode(names.map((s) => `${String(s).replace(/\n/g, ' ')}\n`).join(''));

  /** Start from flight.wasm's bytes and a galaxy: `suns` [{ name, x, y, b, R, m, friend, bare, rings }] and `planets` [{ name, sun, r, th, size, rating }], in the map's units. */
  async function open(code, galaxy) {
    const { instance } = await WebAssembly.instantiate(code, {});
    const rules = instance.exports; rules.__wasm_call_ctors();
    const room = (bytes) => { const p = rules.blood_alloc(bytes, 16) >>> 0; if (!p) throw new Error('No room to fly in.'); return p; };
    // Memory may grow, which makes every view of it empty: each is made again when it is.
    const view = (Kind, n) => { const at = room(n * Kind.BYTES_PER_ELEMENT); let v = null; return { at, n, get now() { if (!v || v.buffer !== rules.memory.buffer) v = new Kind(rules.memory.buffer, at, n); return v; } }; };
    const given = view(Float64Array, 18); const told = view(Float64Array, 48); const seen = view(Float32Array, 32);
    const sky = view(Float32Array, 20 * 900); const names = view(Float64Array, 6 * 24); const chart = view(Float32Array, 4 * 1200);
    const joins = view(Uint32Array, 1);

    /** Lend some numbers or text to a call. */
    const lend = (parts, call) => {
      const at = parts.map((v) => { const p = room(Math.max(16, v.byteLength)); new Uint8Array(rules.memory.buffer, p, v.byteLength).set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); return p; });
      try { return call(...parts.flatMap((v, i) => [at[i], v.length])); } finally { parts.forEach((v, i) => rules.blood_free(at[i], Math.max(16, v.byteLength))); }
    };
    const rows = ({ suns, planets }) => [
      Float64Array.from(suns.flatMap((s) => [s.x, s.y, s.b, s.R, s.m, s.friend ? 1 : 0, s.bare ? 1 : 0, s.rings.length, ...s.rings])), lines(suns.map((s) => s.name)),
      Float64Array.from(planets.flatMap((p) => [p.sun, p.r, p.th, p.size, p.rating || 0])), lines(planets.map((p) => p.name)),
    ];

    let h = lend(rows(galaxy), (...a) => rules.flight_open(...a));
    const now = { phase: 'flying' };
    return {
      now, sky, names, chart, seen,
      change(next, landed) { lend(rows(next), (...a) => rules.flight_change(h, ...a, landed)); },
      /** A frame: see `flight_step` in flight/window.blood. What's true after it is in `now`. */
      step(a) {
        given.now.set([a.dt, a.calm ? 1 : 0, a.aspect, a.steerX, a.steerY, a.more, a.set, a.boost ? 1 : 0, a.lookX, a.lookY, a.ahead, a.side, a.run ? 1 : 0, a.jump ? 1 : 0]);
        rules.flight_step(h, given.at, 18, told.at, 48, seen.at, 32);
        const t = told.now;
        now.phase = PHASES[t[0]]; now.onGround = t[0] >= 3 && t[0] <= 5;
        now.cam = [t[1], t[2], t[3]]; now.right = [t[4], t[5], t[6]]; now.ahead = [t[7], t[8], t[9]]; now.up = [t[10], t[11], t[12]]; now.fov = t[13];
        now.ship = [t[14], t[15], t[16]]; now.turn = [t[17], t[18], t[19], t[20], t[21], t[22], t[23], t[24], t[25]];
        now.speed = t[26]; now.throttle = t[27]; now.thrust = t[28]; now.veil = t[29]; now.swap = t[30];
        now.aimed = t[31]; now.near = t[32]; now.going = t[33]; now.landed = t[34]; now.stone = t[35];
        now.arrived = ['', 'there', 'down', 'away'][t[36]]; now.moved = [t[37], t[38], t[39]]; now.day = [t[40], t[41], t[42]];
        now.high = t[43]; now.edge = t[44]; now.from = t[45]; now.gap = t[46]; now.out = t[47];
        return now;
      },
      go: (n, land) => rules.flight_do(h, land ? 1 : 0, n) >= 0,
      land: () => rules.flight_do(h, 2, 0),
      lift: () => rules.flight_do(h, 3, 0) >= 0,
      walk: (n) => rules.flight_do(h, 4, n) >= 0,
      stop: () => { rules.flight_do(h, 5, 0); },
      behind: (on) => { rules.flight_do(h, 6, on ? 1 : 0); },
      /** The songs of the album being landed on: { plays, score, seconds } each. */
      ground(songs) { lend([Float64Array.from(songs.flatMap((s) => [s.plays || 0, s.score || 0, s.seconds || 0]))], (...a) => rules.flight_ground(h, ...a)); },
      /** What's in the sky, as rows of 20 in `sky`: returns how many. */
      show: (time, tall, playing, song, part) => rules.flight_show(h, time, tall, playing, song, part, sky.at, sky.n) >>> 0,
      /** The names there's room for, as rows of 6 in `names`: returns how many. */
      name: (wide, tall) => rules.flight_names(h, wide, tall, names.at, names.n) >>> 0,
      pick: (x, y, slack) => rules.flight_pick(h, x, y, slack),
      map: (wide, tall) => rules.flight_chart(h, wide, tall, chart.at, chart.n) >>> 0,
      mapAt: (x, y) => rules.flight_chart_at(h, chart.at, chart.n, x, y),
      /** A shape as { corners, order }, eight numbers a corner. */
      shape(which) {
        const at = ['ship', 'cockpit', 'ground', 'stones', 'stars', 'dust', 'orbits'].indexOf(which);
        const v = room(BIG * 4); const i = room(BIG * 4);
        try {
          const n = rules.flight_shape(h, at, v, BIG, i, BIG, joins.at) >>> 0; const m = joins.now[0];
          if (n > BIG || m > BIG) throw new Error(`The ${which} is too large to draw.`);
          return { corners: new Float32Array(rules.memory.buffer, v, n).slice(), order: new Uint32Array(rules.memory.buffer, i, m).slice() };
        } finally { rules.blood_free(v, BIG * 4); rules.blood_free(i, BIG * 4); }
      },
      close() { if (h === null) return; rules.flight_close(h); h = null; },
    };
  }
  return { open, SUN, STONE, SHIP, GROUND };
})();

if (typeof module !== 'undefined') module.exports = Flight; // for its checks (flight/checks.js)
