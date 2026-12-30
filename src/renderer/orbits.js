'use strict';

/* global Taste */
/* exported Orbits */

// Orbits: which genre each album circles, how much each genre weighs, and where
// everything sits because of it. Only numbers: nothing here is drawn or on the
// page. The space (space.js) draws what this works out.
const Orbits = (() => {
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const wrapAngle = (a) => { const b = (a + Math.PI) % TAU; return (b < 0 ? b + TAU : b) - Math.PI; };

  // ---- Genres --------------------------------------------------------------
  // Tags include charts and review sites. They aren't genres, so they get no gravity.
  const JUNK = /charts?\b|wochen|\.(de|com|net|org)\b|^\d|seen live|favou?rite/i;
  const SAME = { 'hip-hop': 'hip hop', rap: 'hip hop', 'expiremental hip hop': 'experimental hip hop', 'concious hip hop': 'conscious hip hop' };
  function cleanGenres(list) {
    const m = new Map();
    for (const g of list || []) {
      const name = SAME[g.name] || g.name;
      if (!JUNK.test(name)) m.set(name, Math.max(m.get(name) || 0, g.w || 0.1));
    }
    return [...m].map(([name, w]) => ({ name, w }));
  }
  const genreName = (g) => (g === 'r&b' ? 'R&B' : g.charAt(0).toUpperCase() + g.slice(1).replace(/r&b/g, 'R&B'));

  // ---- Layout --------------------------------------------------------------
  const MOST = 12; // genres with their own gravity; what has none shares one flat spot
  const ELSE = 'Adrift';
  // World units: a record grows with its rating.
  const recordSize = (r) => (r ? 0.5 + 0.14 * r : 0.7);
  /** 0 to 1 from a name, so the map doesn't reshuffle each time. */
  const seedOf = (s) => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return (x >>> 0) / 4294967296; };

  /** Each album circles its most telling genre: a heavy tag, but not one that's on everything. */
  function assign(list) {
    const least = list.length < 12 ? 1 : list.length < 40 ? 2 : 4; // albums a genre needs to have its own gravity
    const df = new Map();
    for (const a of list) for (const g of a.genres) df.set(g.name, (df.get(g.name) || 0) + 1);
    const rare = new Map([...df].map(([g, n]) => [g, Math.log(1 + list.length / n)]));
    const bestOf = (a, allowed) => {
      let best = null; let top = 0;
      for (const g of a.genres) { const v = g.w * rare.get(g.name); if (allowed.has(g.name) && v > top) { best = g.name; top = v; } }
      return best;
    };
    const allowed = new Set([...df].filter(([, n]) => n >= least).map(([g]) => g));
    const count = () => { const c = new Map([...allowed].map((g) => [g, 0])); for (const a of list) { const b = bestOf(a, allowed); if (b) c.set(b, c.get(b) + 1); } return [...c].sort((p, q) => p[1] - q[1] || (p[0] < q[0] ? -1 : 1)); };
    // Drop the smallest genre until every one left can hold its own albums.
    for (let c = count(); c.length > 1 && (c[0][1] < least || c.length > MOST); c = count()) allowed.delete(c[0][0]);

    const home = new Map();
    // How often each kept genre is tagged beside every other one.
    const beside = new Map([...allowed].map((g) => [g, new Map()]));
    for (const a of list) {
      const b = bestOf(a, allowed); if (b) home.set(a, b);
      for (const g of a.genres) { const m = beside.get(g.name); if (m) for (const x of a.genres) m.set(x.name, (m.get(x.name) || 0) + 1); }
    }
    // An album whose genres are all too small joins the kept genre it's most like. One that's like none of them, or has no genres yet, stays apart.
    for (const a of list) {
      if (home.has(a)) continue;
      const fams = new Set(a.genres.map((g) => Taste.familyOf(g.name)).filter((f) => f !== 'Other'));
      let near = ELSE; let top = 0;
      for (const [g, m] of beside) { const s = a.genres.reduce((n, x) => n + (m.get(x.name) || 0), 0) + (fams.has(Taste.familyOf(g)) ? 2 : 0); if (s > top) { near = g; top = s; } }
      home.set(a, near);
    }
    return { names: [...allowed], home };
  }

  /**
   * Your albums (and, when comparing, those only in the other person's library),
   * which genre each belongs to, and how much you love each genre.
   */
  function gather(albums, theirs = []) {
    const own = (a, owner) => ({ id: owner === 'me' ? a.id : `them:${a.key}`, key: a.key, rating: a.rating || 0, genres: cleanGenres(a.genres), owner });
    const mine = albums.map((a) => own(a, 'me')); const have = new Map(mine.map((a) => [a.key, a]));
    const only = new Map();
    for (const t of theirs) { const o = own(t, 'them'); const m = have.get(t.key); if (m) m.shared = o; else only.set(o.id, o); }
    const all = [...mine, ...only.values()];
    const { names, home } = assign(all);
    const byName = new Map(names.map((name) => [name, { name, list: [] }]));
    for (const a of all) { const g = home.get(a); if (!byName.has(g)) byName.set(g, { name: g, list: [], bare: true }); byName.get(g).list.push(a); }
    const groups = [...byName.values()].filter((g) => g.list.length);
    for (const g of groups) {
      const rated = g.list.filter((a) => a.owner === 'me' && a.rating);
      g.count = g.list.filter((a) => a.owner === 'me').length;
      g.mean = rated.length ? rated.reduce((s, a) => s + a.rating, 0) / rated.length : 0;
      // Love, not count: a pile of 2-star albums weighs little.
      g.love = g.bare ? 0 : g.list.reduce((s, a) => s + (a.rating ? (a.rating / 10) ** 2 : 0.1), 0);
    }
    groups.sort((a, b) => b.love - a.love || (a.name < b.name ? -1 : 1));
    return { all, groups: groups.some((g) => !g.bare) ? groups : [], charted: mine.filter((a) => a.genres.length).length };
  }

  /** Put one genre's albums on their orbits: best closest in, each leaning toward the other genres that pull on it, or where `toward(rec)` says. */
  function orbit(w, all, { apart = true, narrow = false, toward = null } = {}) {
    const list = [...w.list].sort((a, b) => b.a.rating - a.a.rating || (a.a.key < b.a.key ? -1 : 1));
    const others = new Map(all.filter((o) => o !== w).map((o) => [o.name, o]));
    let r = w.b + recordSize(list[0].a.rating) + 0.4; let ring = null; w.rings = [];
    for (const rec of list) {
      const wide = recordSize(rec.a.rating);
      const crowded = ring && ring.used + wide * 2 + 0.45 > TAU * ring.r;
      if (!ring || ring.rating !== rec.a.rating || crowded) {
        const sparse = ring && ring.used < TAU * ring.r * 0.4;
        if (ring) r += crowded ? 2.9 : sparse ? 1.1 : 2.2;
        ring = { rating: rec.a.rating, r, used: 0 };
        w.rings.push(ring);
      }
      ring.used += wide * 2 + 0.45;
      let px = 0; let py = 0;
      for (const g of rec.a.genres) { const o = others.get(g.name); if (o) { const d = Math.hypot(o.x - w.x, o.y - w.y) || 1; px += (g.w * (o.x - w.x)) / d; py += (g.w * (o.y - w.y)) / d; } }
      const jitter = (seedOf(rec.a.key) - 0.5) * TAU;
      rec.want = toward ? toward(rec) + jitter * 0.16 : Math.hypot(px, py) > 0.05 ? Math.atan2(py, px) + jitter * 0.8 : jitter;
      rec.goal = { r: ring.r, th: rec.want, size: wide };
    }
    w.R = r + 1.9;
    w.wide = Math.max(w.R, w.name.length * (1.75 + 1.1 * w.m) * (narrow ? 0.42 : 0.29)); // its name can reach further to the sides than its orbits
    if (!apart) return;
    // Nudge apart the ones that touch. Only neighboring orbits can, and a very big genre gets fewer rounds.
    const pairs = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length && list[j].goal.r - list[i].goal.r <= 4.2; j++) pairs.push(list[i].goal, list[j].goal);
    const rounds = clamp(Math.round(9e5 / (pairs.length + 1)), 12, 260);
    for (let it = 0; it < rounds; it++) {
      if (it < rounds * 0.46) for (const rec of list) rec.goal.th += wrapAngle(rec.want - rec.goal.th) * 0.006;
      for (let i = 0; i < pairs.length; i += 2) {
        const p = pairs[i]; const q = pairs[i + 1];
        const min = p.size + q.size + 0.22; const dt = wrapAngle(p.th - q.th) || 0.001;
        if (Math.abs(dt) * p.r > min * 1.6) continue; // nowhere near each other
        const d = Math.sqrt(p.r * p.r + q.r * q.r - 2 * p.r * q.r * Math.cos(dt));
        if (d < min) { const push = (Math.sign(dt) * (min - d) * 0.3) / ((p.r + q.r) / 2); p.th += push; q.th -= push; }
      }
    }
  }

  /**
   * Lay the map out: every genre in its place and every album on its orbit.
   * Genres already on it (`before`, an earlier layout) start from where they
   * are, so a change moves things rather than reshuffling them. `aspect`: how
   * wide it may spread for its height. `narrow`: names need more room, as on a phone.
   */
  function layout({ all, groups }, before, { aspect, narrow = false }) {
    const old = new Map(before.wells.map((w) => [w.name, w])); const oldRec = new Map(before.records.map((r) => [r.a.id, r]));
    const recs = [];
    const next = groups.map((g) => {
      const was = old.get(g.name);
      const w = { ...g, cur: was ? was.cur : null, spin: was ? was.spin : 0, dim: was ? was.dim : 0 };
      w.list = g.list.map((a) => { const p = oldRec.get(a.id); const rec = { a, w, was: p && p.w.name === g.name ? p : null }; rec.cur = rec.was && rec.was.cur; recs.push(rec); return rec; });
      return w;
    });
    const most = Math.max(0.01, ...next.map((w) => w.love));
    next.forEach((w, i) => {
      w.m = Math.sqrt(w.love / most); w.b = w.bare ? 0 : 1.1 + 1.3 * w.m;
      const p = old.get(w.name);
      w.x = p ? p.x : i && Math.cos(i * 2.4) * (12 + i * 3) * aspect; w.y = p ? p.y : i && Math.sin(i * 2.4) * (9 + i * 2);
    });
    // A genre with the same albums and ratings as before keeps its orbits as they are.
    const changed = next.filter((w) => {
      w.holds = `${w.b.toFixed(2)} ${w.list.map((r) => `${r.a.id} ${r.a.key}:${r.a.rating}`).sort().join()}`; // by id too: sync can put the same album back under another
      const p = old.get(w.name); if (!p || p.holds !== w.holds) return true;
      w.R = p.R; w.wide = p.wide; w.rings = p.rings; for (const r of w.list) r.goal = r.was.goal;
      return false;
    });
    for (const r of recs) r.was = null;
    for (const w of changed) orbit(w, next, { apart: false, narrow });

    // Genres that share albums pull together; none may overlap.
    const at = new Map(next.map((w, i) => [w.name, i])); const sim = next.map(() => next.map(() => 0));
    for (const a of all) { const gs = a.genres.filter((g) => at.has(g.name)); for (const p of gs) for (const q of gs) if (p !== q) sim[at.get(p.name)][at.get(q.name)] += Math.min(p.w, q.w); }
    next.forEach((w, i) => next.forEach((o, j) => { sim[i][j] /= Math.sqrt(w.list.length * o.list.length); }));
    const nameRoom = (w) => (2.6 + 1.4 * w.m) * (narrow ? 1.5 : 1);
    const settle = (n) => {
      for (let it = 0; it < n; it++) {
        const cool = 1 - it / n;
        next.forEach((w, i) => {
          const inward = cool * (0.35 + 2.2 * w.m * w.m);
          w.x -= (w.x / aspect) * 0.012 * inward; w.y -= w.y * aspect * 0.03 * inward;
          next.forEach((o, j) => { if (i !== j) { const pull = Math.min(1, sim[i][j]) * 0.012 * cool; w.x += (o.x - w.x) * pull; w.y += (o.y - w.y) * pull; } });
        });
        for (let k = 0; k < 3; k++) for (let i = 0; i < next.length; i++) for (let j = i + 1; j < next.length; j++) {
          const p = next[i]; const q = next[j];
          const dx = q.x - p.x || 0.01; const dy = q.y - p.y; const d = Math.hypot(dx, dy); const ny = dy / d;
          const min = lerp(p.R + q.R, p.wide + q.wide, Math.abs(dx) / d) + 0.6 + (ny < 0 ? -ny * nameRoom(p) : ny * nameRoom(q));
          if (d < min) { const s = ((min - d) / d) * 0.5; const f = q.R / (p.R + q.R); p.x -= dx * s * 2 * f; p.y -= dy * s * 2 * f; q.x += dx * s * 2 * (1 - f); q.y += dy * s * 2 * (1 - f); }
        }
      }
    };
    settle(old.size ? 60 : 900);
    for (const w of changed) orbit(w, next, { narrow }); // again, now that every genre has a direction
    settle(old.size ? 20 : 120);

    for (const w of next) {
      w.D = w.bare ? 0 : 2.4 + 6.4 * w.m; w.s = w.R * 0.62;
      if (!w.cur) w.cur = { x: w.x, y: w.y, D: 0, s: w.s, b: 0, R: w.R };
    }
    // Streams run from the lighter genre to the heavier one, between those that share the most.
    const links = []; next.forEach((w, i) => next.forEach((o, j) => { if (j < i && sim[i][j] > 0.08) links.push({ from: i, to: j, s: sim[i][j] }); }));
    links.sort((p, q) => q.s - p.s); links.length = Math.min(links.length, 9);
    return { wells: next, records: recs, links };
  }

  // ---- Other people ---------------------------------------------------------------
  const SHOWN = 48; const SMALL = 0.6; // the most albums a person's system shows, and its size beside your own genres
  /**
   * Each person as a small system around your map: them in the middle, their
   * albums circling, best closest in, on the side of the genre each belongs to.
   * The better your genres match, the closer they sit to yours. `people`:
   * { id, name, albums, match (0 to 1, or null) }; `wells`: your genres, laid
   * out. The same people always come out in the same places.
   */
  function around(people, wells, { narrow = false } = {}) {
    if (!wells.length) return [];
    const list = people.map((p) => {
      const own = p.albums.map((a) => ({ id: `${p.id}:${a.key}`, key: a.key, rating: a.rating || 0, genres: cleanGenres(a.genres), owner: 'them', src: a }));
      const { home } = assign(own); const love = new Map();
      for (const a of own) if (home.get(a) !== ELSE) love.set(home.get(a), (love.get(home.get(a)) || 0) + (a.rating ? (a.rating / 10) ** 2 : 0.1));
      const names = [...love].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 4).map(([name]) => name);
      // Their genres fan out behind them; their name takes the front.
      const top = names.map((name, i) => ({ name, th: names.length > 1 ? lerp(Math.PI * 1.12, -Math.PI * 0.12, i / (names.length - 1)) : Math.PI / 2 }));
      const rated = own.filter((a) => a.rating); const m = 0.35 + Math.min(0.5, own.length / 160);
      const w = { friend: true, id: p.id, name: p.name, match: p.match, count: own.length, top, m, b: 1.5 + 0.9 * m, mean: rated.length ? rated.reduce((s, a) => s + a.rating, 0) / rated.length : 0, spin: 0, dim: 0, amt: 0 };
      w.list = [...own].sort((a, b) => b.rating - a.rating || (b.src.ratedAt || 0) - (a.src.ratedAt || 0) || (a.key < b.key ? -1 : 1)).slice(0, SHOWN).map((a) => ({ a, w }));
      if (w.list.length) orbit(w, [], { narrow, toward: ({ a }) => { const g = top.find((t) => t.name === home.get(a)); return g ? g.th : -Math.PI / 2; } }); else Object.assign(w, { R: w.b + 3, rings: [] });
      w.rings = w.rings.map((r) => ({ ...r, r: r.r * SMALL })); for (const r of w.list) r.goal = { r: r.goal.r * SMALL, th: r.goal.th, size: r.goal.size * SMALL };
      w.b *= SMALL; w.R *= SMALL; w.wide = Math.max(w.R, w.name.length * (narrow ? 0.9 : 0.7)); w.D = (2.4 + 4 * m) * SMALL; w.s = w.R * 0.7;
      return w;
    });
    // They stand behind your map and to its sides: in front is where the words are.
    const l = Math.min(...wells.map((w) => w.x - w.R)); const r = Math.max(...wells.map((w) => w.x + w.R)); const n = Math.min(...wells.map((w) => w.y - w.R)); const f = Math.max(...wells.map((w) => w.y + w.R));
    const cx = (l + r) / 2; const cy = (n + f) / 2; const A = (r - l) / 2; const B = (f - n) / 2; const span = Math.min(Math.PI * 1.1, list.length * 0.62);
    list.forEach((w, i) => { w.at = Math.PI / 2 + (list.length > 1 ? (0.5 - i / (list.length - 1)) * span : 0); w.out = 0; });
    const put = (w) => {
      const x = Math.cos(w.at) * A; const y = Math.sin(w.at) * B; const long = Math.hypot(x, y); const gap = lerp(30, 4, clamp(((w.match || 0) - 0.4) / 0.6, 0, 1) ** 1.6) + w.out;
      let d = long * 0.5; const near = () => wells.some((o) => Math.hypot(cx + (x / long) * d - o.x, cy + (y / long) * d - o.y) < o.R + w.R + (o.bare ? 1 : gap)); while (near()) d += 0.5;
      w.x = cx + (x / long) * d; w.y = cy + (y / long) * d;
    };
    for (let it = 0; it < 90; it++) { // side by side; when there's no room left for that, further out
      let moved = false; list.forEach(put);
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const p = list[i]; const q = list[j]; const dx = Math.abs(p.x - q.x); const dy = Math.abs(p.y - q.y);
        if (Math.hypot(dx, dy) >= p.R + q.R + 2 && !(dy < p.R + q.R + 5 && dx < Math.min(p.wide + q.wide, p.R + q.R + 8))) continue;
        moved = true; if (it < 50) { p.at = Math.min(p.at + 0.03, Math.PI * 1.12); q.at = Math.max(q.at - 0.03, -Math.PI * 0.12); } else ((p.match || 0) < (q.match || 0) ? p : q).out += 2;
      }
      if (!moved) break;
    }
    for (const w of list) w.cur = { x: w.x, y: w.y, D: 0, s: w.s, b: w.b, R: w.R };
    return list;
  }

  // ---- An album's songs ---------------------------------------------------------
  /** A song title without what editions add to it, for matching a player's name for it to the track list. */
  const songKey = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/\s+-\s+.*$/, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  /** One orbit per song, spaced by how much of the album each takes up: t is 0 on the nearest orbit, 1 on the farthest. `counts`: plays per song. */
  function songs(a, counts = []) {
    const tracks = (a && a.tracks) || []; const scores = (a && a.trackScores) || []; const max = Math.max(1, ...counts);
    const timed = tracks.length > 0 && tracks.every((t) => t.ms > 0); const total = timed ? tracks.reduce((s, t) => s + t.ms, 0) : tracks.length;
    let before = 0;
    return tracks.map((t, i) => {
      const share = timed ? t.ms : 1; const mid = (before + share / 2) / total; before += share;
      return { title: t.title, n: t.n || i + 1, ms: t.ms || 0, t: tracks.length === 1 ? 0.5 : mid, plays: counts[i] || 0, heat: (counts[i] || 0) / max, score: scores[i] || null };
    });
  }
  /** Which of an album's songs is the one playing (a media state), or -1 when it isn't among them. */
  function songAt(orbits, a, media) {
    if (media.internal && a && a.id === media.albumId && orbits[media.trackIndex]) return media.trackIndex;
    const want = songKey(media.title); let at = orbits.findIndex((o) => songKey(o.title) === want);
    if (at === -1 && want) at = orbits.findIndex((o) => { const k = songKey(o.title); return k.length > 3 && (k.startsWith(want) || want.startsWith(k)); });
    if (at === -1 && a && a.id === media.singleId && orbits.length === 1) at = 0; // an unreleased single is its one song, whatever the player calls it
    return at;
  }

  return { songs, songAt, TAU, clamp, lerp, wrapAngle, seedOf, genreName, ELSE, recordSize, gather, layout, around };
})();
