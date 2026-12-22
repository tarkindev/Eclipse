'use strict';

/* global eclipse, App, Drawer, Taste, Share, h, $, fill, starRow, cover, formatRating, PHONE */

// Taste map: your taste as gravity. Each genre you love is a black body that
// bends the space around it, and its albums are records in orbit: the higher
// you rated one, the closer it circles. The bent space is drawn as lit contour
// lines (Tanaka's method: bright where the slope faces the light, dark where
// it turns away) by the graphics card; records, bodies and names are drawn
// over it. A friend's or an imported profile's albums can join yours.
(() => {
  const view = $('view-map');
  const tooltip = $('tooltip');
  const MOTION_KEY = 'eclipse.map.motion';
  const TAU = Math.PI * 2;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOut = (t) => 1 - (1 - t) ** 4;
  const wrapAngle = (a) => { const b = (a + Math.PI) % TAU; return (b < 0 ? b + TAU : b) - Math.PI; };
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const listed = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0] || '');

  // ---- DOM -----------------------------------------------------------------
  const sheet = h('canvas', { class: 'map-canvas', 'aria-hidden': 'true' });
  const canvas = h('canvas', {
    class: 'map-canvas map-bodies', tabindex: '0', role: 'application',
    'aria-label': 'Map of your albums, orbiting the genres they belong to. Arrow keys move it, plus and minus zoom, Escape goes back to the whole map.',
  });
  let ctx = canvas.getContext('2d');
  const controls = h('div', { class: 'map-controls' });
  // Every genre as a button, reached with Tab, for anyone not using a pointer.
  const index = h('nav', { class: 'map-index', 'aria-label': 'Genres' });
  const caption = h('div', { class: 'map-caption', 'aria-live': 'polite' });
  const curve = (d) => h('path', { d, fill: 'none', stroke: 'currentColor' });
  const dot = (cx, cy, r, shade) => h('circle', { cx: String(cx), cy: String(cy), r: String(r), fill: shade });
  const legend = h('div', { class: 'map-legend' },
    h('svg', { viewBox: '0 0 190 58', width: '132', height: '40', 'aria-hidden': 'true' },
      curve('M0 5C52 7 66 12 77 50'), curve('M113 50C124 12 138 7 190 5'),
      h('circle', { cx: '95', cy: '46', r: '11', fill: '#000', stroke: '#fff' }),
      dot(75, 38, 5, '#fff'), dot(64, 17, 3.8, '#b5b5b5'), dot(30, 6.5, 2.6, '#777'), dot(115, 38, 5, '#fff'), dot(126, 17, 3.8, '#b5b5b5'), dot(160, 6.5, 2.6, '#777')),
    h('p', { text: 'The closer an album orbits, the higher you rated it. The deeper the well, the more you love the genre.' }));
  const empty = h('div', { class: 'map-empty', hidden: true });
  const zoomBtn = (label, content, fn) => h('button', { class: 'icon-button map-zoom-btn', 'aria-label': label, title: label, onclick: fn }, content);
  const zoom = h('div', { class: 'map-zoom', role: 'group', 'aria-label': 'Zoom' },
    zoomBtn('Zoom in', '+', () => zoomAt(middle(), 1.45)),
    zoomBtn('Zoom out', '−', () => zoomAt(middle(), 1 / 1.45)),
    zoomBtn('Show the whole map', h('svg', { viewBox: '0 0 16 16', width: '15', height: '15', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round', 'aria-hidden': 'true' },
      h('path', { d: 'M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5' })), () => { Drawer.close(); goal.az = 0; showAll(); }));
  const wrap = h('div', { class: 'map-wrap' }, sheet, canvas, controls, index, caption, legend, zoom, empty);
  view.append(wrap);

  // ---- State ---------------------------------------------------------------
  let wells = []; let records = []; let links = []; // genres, the albums circling them, and which genres share albums
  let mode = 'all'; let compareId = '';
  let focus = null; let hover = null; let hoverWell = null; let picked = null; let playing = null;
  let media = { status: 'empty' };
  let size = { w: 0, h: 0 }; let dpr = 1; let soft = false; // `soft`: a slow machine draws the sheet (not the records or words) at a lower resolution
  let card = false; // drawing a share card rather than the screen
  let clock = 40; let quality = 1; // the clock starts late so the dust is already well spread
  let motion = (() => { try { const v = localStorage.getItem(MOTION_KEY); return v ? v === 'on' : !still.matches; } catch { return !still.matches; } })();
  const narrow = () => PHONE.matches && !card;
  const friend = () => App.profiles.find((p) => p.id === compareId) || null;
  const visible = (a) => (a.owner === 'them' ? true : mode === 'rated' ? a.rating > 0 : mode === 'loved' ? a.rating >= 8 : true);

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
  const MOST = 12; // genres with their own gravity
  const SLOTS = MOST + 1; // and one flat spot for what has none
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

  let gathered = null;
  /** Your albums (and the compared profile's), which genre each belongs to, and how much you love each genre. Worked out again only when something in it changed. */
  function gather() {
    if (compareId && !friend()) compareId = '';
    const prof = friend(); const theirs = prof ? prof.albums : [];
    const line = (a) => [a.key, a.rating, a.genres.map((g) => [g.name, g.w])];
    const sig = JSON.stringify([compareId, App.albums.map((a) => [a.id, line(a)]), theirs.map(line)]);
    if (gathered && gathered.sig === sig) return gathered;
    const own = (a, owner) => ({ id: owner === 'me' ? a.id : `them:${a.key}`, key: a.key, rating: a.rating || 0, genres: cleanGenres(a.genres), owner });
    const mine = App.albums.map((a) => own(a, 'me')); const have = new Map(mine.map((a) => [a.key, a]));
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
    gathered = { sig, all, groups: groups.some((g) => !g.bare) ? groups : [], charted: mine.filter((a) => a.genres.length).length };
    return gathered;
  }

  /** Put one genre's albums on their orbits: best closest in, each leaning toward the other genres that pull on it. */
  function orbit(w, all, apart = true) {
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
      rec.want = Math.hypot(px, py) > 0.05 ? Math.atan2(py, px) + jitter * 0.8 : jitter;
      rec.goal = { r: ring.r, th: rec.want, size: wide };
    }
    w.R = r + 1.9;
    w.wide = Math.max(w.R, w.name.length * (1.75 + 1.1 * w.m) * (narrow() ? 0.42 : 0.29)); // its name can reach further to the sides than its orbits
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

  /** Lay the map out. Genres already on it start from where they are, so a change moves things rather than reshuffling them. */
  function build() {
    const { all, groups } = gather();
    const old = new Map(wells.map((w) => [w.name, w])); const oldRec = new Map(records.map((r) => [r.a.id, r]));
    const recs = [];
    const next = groups.map((g) => {
      const was = old.get(g.name);
      const w = { ...g, cur: was ? was.cur : null, spin: was ? was.spin : 0, dim: was ? was.dim : 0 };
      w.list = g.list.map((a) => { const p = oldRec.get(a.id); const rec = { a, w, was: p && p.w.name === g.name ? p : null }; rec.cur = rec.was && rec.was.cur; recs.push(rec); return rec; });
      return w;
    });
    // Wide on a wide screen, tall on a phone, square on a card.
    const aspect = narrow() ? 0.5 : card ? 0.72 : clamp((size.w / size.h) * 1.5, 0.6, 2.8);
    const most = Math.max(0.01, ...next.map((w) => w.love));
    next.forEach((w, i) => {
      w.m = Math.sqrt(w.love / most); w.b = w.bare ? 0 : 1.1 + 1.3 * w.m;
      const p = old.get(w.name);
      w.x = p ? p.x : i && Math.cos(i * 2.4) * (12 + i * 3) * aspect; w.y = p ? p.y : i && Math.sin(i * 2.4) * (9 + i * 2);
    });
    // A genre with the same albums and ratings as before keeps its orbits as they are.
    const changed = next.filter((w) => {
      w.holds = `${w.b.toFixed(2)} ${w.list.map((r) => `${r.a.key}:${r.a.rating}`).sort().join()}`;
      const p = old.get(w.name); if (!p || p.holds !== w.holds) return true;
      w.R = p.R; w.wide = p.wide; w.rings = p.rings; for (const r of w.list) r.goal = r.was.goal;
      return false;
    });
    for (const r of recs) r.was = null;
    for (const w of changed) orbit(w, next, false);

    // Genres that share albums pull together; none may overlap.
    const at = new Map(next.map((w, i) => [w.name, i])); const sim = next.map(() => next.map(() => 0));
    for (const a of all) { const gs = a.genres.filter((g) => at.has(g.name)); for (const p of gs) for (const q of gs) if (p !== q) sim[at.get(p.name)][at.get(q.name)] += Math.min(p.w, q.w); }
    next.forEach((w, i) => next.forEach((o, j) => { sim[i][j] /= Math.sqrt(w.list.length * o.list.length); }));
    const nameRoom = (w) => (2.6 + 1.4 * w.m) * (narrow() ? 1.5 : 1);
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
    for (const w of changed) orbit(w, next); // again, now that every genre has a direction
    settle(old.size ? 20 : 120);

    for (const w of next) {
      w.D = w.bare ? 0 : 2.4 + 6.4 * w.m; w.s = w.R * 0.62;
      if (!w.cur) w.cur = { x: w.x, y: w.y, D: 0, s: w.s, b: 0, R: w.R };
    }
    wells = next; records = recs;
    // Streams run from the lighter genre to the heavier one, between those that share the most.
    links = []; next.forEach((w, i) => next.forEach((o, j) => { if (j < i && sim[i][j] > 0.08) links.push({ from: i, to: j, s: sim[i][j] }); }));
    links.sort((p, q) => q.s - p.s); links.length = Math.min(links.length, 9);
    scatter();
    dress();
  }

  /** What the records say and show (titles, covers), which can change without moving anything. */
  function dress() {
    const prof = friend(); const theirs = new Map(prof ? prof.albums.map((a) => [a.key, a]) : []);
    for (const r of records) {
      const src = r.a.owner === 'me' ? App.byId.get(r.a.id) : theirs.get(r.a.key); if (!src) continue;
      if (r.a.title !== src.title) r.short = null;
      Object.assign(r.a, { src, title: src.title || '', artist: src.artist || '', image: src.image || '' });
      if (r.a.shared) r.a.shared.src = theirs.get(r.a.key);
    }
    const a = media.status === 'active' ? App.albumOf(media) : null;
    playing = (a && records.find((r) => r.a.id === a.id)) || null;
  }

  // ---- Camera --------------------------------------------------------------
  const TILT = 0.88; const ABOVE = 1.5;
  const lens = () => size.h * 1.9; // a long lens, so far records stay readable
  const cam = { x: 0, y: 0, dist: 100, az: 0, el: TILT };
  let goal = { ...cam, sx: 0, sy: 0 }; let flight = null; let shift = { x: 0, y: 0 };
  let whole = 100; // how far back the camera sits when the whole map fits
  let roaming = false; // you moved the map yourself, so it isn't framed for you
  let eye; let R; let U; let Fw;

  function aim() {
    const { x, y, dist, az, el } = cam; const ce = Math.cos(el);
    const o = [Math.sin(az) * ce, -Math.cos(az) * ce, Math.sin(el)];
    eye = [x + o[0] * dist, y + o[1] * dist, o[2] * dist];
    Fw = [-o[0], -o[1], -o[2]];
    R = [Math.cos(az), Math.sin(az), 0];
    U = [R[1] * Fw[2], -R[0] * Fw[2], R[0] * Fw[1] - R[1] * Fw[0]];
  }
  /** A point in space as [x, y, how far away, pixels per unit there]. */
  function project(x, y, z) {
    const a = x - eye[0]; const b = y - eye[1]; const c = z - eye[2];
    const depth = a * Fw[0] + b * Fw[1] + c * Fw[2]; const k = lens() / depth;
    return [size.w / 2 + shift.x + (a * R[0] + b * R[1]) * k, size.h / 2 + shift.y - (a * U[0] + b * U[1] + c * U[2]) * k, depth, k];
  }
  /** Where a point on the screen lands on the undisturbed plane. */
  function ground(sx, sy) {
    const a = (sx - size.w / 2 - shift.x) / lens(); const b = -(sy - size.h / 2 - shift.y) / lens();
    const d = [0, 1, 2].map((i) => Fw[i] + R[i] * a + U[i] * b); const t = -eye[2] / d[2];
    return [eye[0] + d[0] * t, eye[1] + d[1] * t];
  }

  // Ripples: waves that travel out over the sheet, from a record landing on a new orbit.
  const WAVES = 5; const SPEED = 9; let waves = [];
  const wave = (x, y, amp) => { if (!motion) return; waves.push({ x, y, amp, t: 0 }); if (waves.length > WAVES) waves.shift(); };
  /** How deep space is at a point (the shader's sheet() is the same thing). */
  function heightAt(x, y) {
    let z = 0;
    for (const w of wells) { const c = w.cur; const k = 1 + ((x - c.x) ** 2 + (y - c.y) ** 2) / (c.s * c.s); z -= c.D / Math.sqrt(k * Math.sqrt(k)); }
    for (const v of waves) { const d = Math.hypot(x - v.x, y - v.y); const p = d - v.t * SPEED; if (p > -7 && p < 7) z += (v.amp * Math.exp(-v.t * 0.55 - p * p * 0.11) * Math.cos(p * 1.25)) / (1 + d * 0.03); }
    return z;
  }

  /** The room what sits over the map leaves. The album panel covers one side on a wide screen, and everything on a phone. */
  function margins() {
    if (card) return { l: 24, r: 24, t: 22, b: 26 };
    const tall = focus || picked ? 0 : Math.max(0, caption.offsetHeight - 170); // a headline of more than two lines
    if (narrow()) return { l: 12, r: 12, t: 104, b: 116 + tall };
    return { l: 36, r: 36 + (Drawer.isOpen ? $('drawer').offsetWidth : 0), t: 62, b: 112 + tall };
  }
  /** The camera that fits these genres in that room. */
  function frameOn(list, el = goal.el, az = goal.az) {
    const pad = margins(); const w = size.w - pad.l - pad.r; const hgt = size.h - pad.t - pad.b;
    const saved = { ...cam }; const shiftWas = shift;
    shift = { x: 0, y: 0 };
    const bounds = () => {
      let l = 1e9; let r = -1e9; let t = 1e9; let b = -1e9;
      for (const o of list) for (let i = 0; i < 20; i++) {
        const a = (i / 20) * TAU; const front = Math.sin(a - az) < 0.1; const rad = o.R + (Math.sin(a - az) < -0.3 ? 3.4 : 0.3); // its name is out front, and can be wider than its orbits
        const side = Math.cos(a - az) * (front ? Math.max(rad, o.wide + 1) : rad); const deep = Math.sin(a - az) * rad;
        const p = project(o.x + Math.cos(az) * side - Math.sin(az) * deep, o.y + Math.sin(az) * side + Math.cos(az) * deep, -o.D * 0.3);
        l = Math.min(l, p[0]); r = Math.max(r, p[0]); t = Math.min(t, p[1]); b = Math.max(b, p[1]);
      }
      return { l, r, t, b };
    };
    Object.assign(cam, { el, az, dist: 600, x: list.reduce((s, o) => s + o.x, 0) / list.length, y: list.reduce((s, o) => s + o.y, 0) / list.length });
    for (let i = 0; i < 14; i++) {
      aim();
      const b = bounds(); [cam.x, cam.y] = ground((b.l + b.r) / 2, (b.t + b.b) / 2);
      cam.dist *= Math.max((b.r - b.l) / w, (b.b - b.t) / hgt);
    }
    const found = { ...cam };
    Object.assign(cam, saved); shift = shiftWas; aim();
    return { ...found, sx: (pad.l - pad.r) / 2, sy: (pad.t - pad.b) / 2 };
  }
  function fly(to, ms = 520) {
    goal = { ...goal, ...to }; roaming = false;
    flight = { from: { ...cam, sx: shift.x, sy: shift.y }, t0: performance.now(), ms: still.matches ? 0 : ms };
    renderControls(); wake();
  }
  function showAll(ms) {
    focus = null; if (!wells.length) return;
    renderCaption(); // the map makes room for a long one
    const f = frameOn(wells); whole = f.dist; fly(f, ms);
  }
  /** Frame whatever is being looked at again: the album, else the genre, else the whole map. */
  function reframe(ms) {
    if (!wells.length) return;
    if (picked) {
      const linked = narrow() ? [picked.w] : wells.filter((w) => w === picked.w || picked.a.genres.some((g) => g.name === w.name));
      fly(frameOn(linked), ms);
    } else if (focus) fly(frameOn([focus]), ms); else showAll(ms);
  }

  // ---- The sheet and the dust (WebGL) ---------------------------------------
  let gl = null; let started = false; let prog; let uni; let mesh; let meshCount = 0; let dust = { count: 0 };
  function startSheet() {
    if (started) return;
    started = true;
    gl = sheet.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) return; // no graphics card to draw it: every orbit is drawn as a plain ring instead (see render)
    // Shared by the sheet and the dust: how deep space is at a point.
    const SPACE = `uniform vec4 W[${SLOTS}]; uniform int N; uniform vec4 V[${WAVES}]; uniform int NV; uniform vec3 eye, R, U, Fw; uniform vec4 lens;
    float fall(float k){ float r = inversesqrt(k); return r*sqrt(r); }
    float ripple(int i, float d){ float p = d - V[i].w*${SPEED}.; return V[i].z*exp(-V[i].w*.55 - p*p*.11)*cos(p*1.25)/(1.+d*.03); }
    float sheet(vec2 q){ float z = 0.; for (int i=0;i<N;i++){ vec2 d=(q-W[i].xy)/W[i].w; z -= W[i].z*fall(1.+dot(d,d)); } for (int i=0;i<NV;i++) z += ripple(i, distance(q,V[i].xy)); return z; }`;
    const HEAD = '#version 300 es\n    precision highp float; precision highp int;';
    const VS = `${HEAD} in vec2 p; uniform vec4 box; out vec2 q;
    ${SPACE}
    void main(){ q = mix(box.xy, box.zw, p); float z = sheet(q);
      vec3 v = vec3(q,z)-eye; float c = dot(v,Fw);
      gl_Position = vec4(dot(v,R)*lens.x + c*lens.z, dot(v,U)*lens.y - c*lens.w, c*1.002-2., c); }`;
    const FS = `${HEAD} in vec2 q; out vec4 o; uniform float dim[${SLOTS}]; uniform float gap, dpr, level; uniform vec2 light;
    ${SPACE}
    float lines(float f, float w){ float g = fwidth(f); float d = abs(fract(f-.5)-.5)/g; return (1.-smoothstep(w-.6,w+.6,d)) * (1.-smoothstep(.28,.6,g)) + smoothstep(.28,.6,g)*.35; }
    void main(){ float z=0., lit=0., tot=0.; vec2 g=vec2(0.);
      for (int i=0;i<N;i++){ vec2 d=q-W[i].xy; float s=W[i].w; float k=1.+dot(d,d)/(s*s); float a=W[i].z*fall(k); z-=a; g+=d*a*1.5/(k*s*s); float p=a*a*a; lit+=p*dim[i]; tot+=p; }
      for (int i=0;i<NV;i++){ vec2 d=q-V[i].xy; float l=length(d)+1e-4; z+=ripple(i,l); g+=(d/l)*(ripple(i,l+.1)-ripple(i,l-.1))*5.; }
      lit = tot>0. ? lit/tot : 1.;
      float slope = length(g); vec2 dir = slope>1e-5 ? g/slope : vec2(0.);
      float face = dot(dir, -light);              // 1: this slope looks at the light, -1: away from it
      float depth = clamp(-z/9., 0., 1.);
      float lv = -z/gap; float lod = floor(level);
      float wide = mix(.38, 1.0, pow(abs(face),1.4)) * dpr;
      float ink = mix(lines(lv*exp2(lod), wide), lines(lv*exp2(lod+1.), wide), smoothstep(.2,.9,level-lod));
      float tone = mix(.16, .92, smoothstep(-.35, 1., face)) * mix(.4, 1., smoothstep(.04,.5,slope));
      vec3 base = mix(vec3(.051), vec3(0.), smoothstep(.25,1.,depth));
      base += .055*smoothstep(0.,1.,face)*smoothstep(.05,.5,slope);
      o = vec4(mix(base, vec3(1.), ink*tone*mix(.3,1.,lit)), 1.); }`;
    // Dust. Every speck's whole path is worked out here from the clock, so thousands cost next to nothing. Most spiral
    // into a genre, faster the closer they get (as orbits do). The rest stream between genres that share albums.
    const DUST_VS = `${HEAD} in vec4 a; in vec2 e; uniform vec4 B[${SLOTS}]; uniform float T, dpr, heads; uniform vec2 light; out float ink;
    ${SPACE}
    void main(){ int i = int(a.x); float rnd = a.w; float tail = e.y; vec2 q; float shine;
      if (e.x < 0.) {
        float b = B[i].x, ro = mix(b*1.7, B[i].y*1.45, rnd), lo = pow(ro,1.5), li = pow(b*.96,1.5);
        float L = 7. + ro*1.1; float t = fract(T/L + a.z); t = max(0., t - tail*.42/L);
        float k = mix(lo, li, t); float r = pow(k, .6667); float th = a.y + 5.2*L/(lo-li)*(log(lo)-log(k));
        vec2 n = vec2(cos(th), sin(th)); q = W[i].xy + n*r;
        float near = b/r; float beam = .62 + .55*dot(vec2(-n.y,n.x), light);   // brighter on the side turning toward the light
        shine = smoothstep(0.,.14,t) * mix(.1, .75, near*near) * beam * B[i].w;
      } else {
        int j = int(e.x); vec2 d = W[j].xy - W[i].xy; float l = length(d); d /= l; vec2 s = vec2(-d.y,d.x);
        float t = fract(T/(4.5+l*.16) + a.z); t = clamp(t - tail*.012, 0., 1.);
        float x = mix(B[i].y*.8, l - B[j].y*.45, t*t*(3.-2.*t)); float bow = sin(3.1416*t);
        q = W[i].xy + d*x + s*(bow*(l*.19 + (rnd-.5)*3.) + (rnd-.5)*1.4 + .35*sin(t*9.+a.y));
        shine = bow*(.25+.5*fract(rnd*5.1))*min(B[i].w, B[j].w)*max(B[i].z, B[j].z);
      }
      ink = shine * (1.-tail);
      vec3 v = vec3(q, sheet(q) + .1 + a.y*.045)-eye; float c = dot(v,Fw);
      gl_Position = vec4(dot(v,R)*lens.x + c*lens.z, dot(v,U)*lens.y - c*lens.w, c*1.002-2., c);
      gl_PointSize = (1.6 + 1.9*fract(rnd*7.3)) * dpr; if (heads > .5 && (tail > .5 || fract(rnd*13.7) > .34)) gl_Position = vec4(9.,9.,9.,1.); }`;
    const DUST_FS = `#version 300 es
    precision highp float; in float ink; out vec4 o; uniform mediump float glow;
    void main(){ float k = 1.; if (glow > .5) { float d = length(gl_PointCoord-.5)*2.; k = 1.-smoothstep(.25,1.,d); } o = vec4(vec3(ink*k), 1.); }`;
    const program = (vs, fs, uniforms) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { if (!gl.isContextLost()) console.error(`taste map: ${gl.getProgramInfoLog(p)}`); return null; }
      return { p, u: Object.fromEntries(['W', 'N', 'V', 'NV', 'eye', 'R', 'U', 'Fw', 'lens', 'dpr', 'light', ...uniforms].map((n) => [n, gl.getUniformLocation(p, n)])) };
    };
    const a = program(VS, FS, ['dim', 'box', 'gap', 'level']); const b = program(DUST_VS, DUST_FS, ['B', 'T', 'heads', 'glow']);
    if (!a || !b) { gl = null; return; }
    prog = a.p; uni = a.u; dust = { count: 0, prog: b.p, uni: b.u };

    const NX = 200; const NY = 150; const verts = new Float32Array(NX * NY * 2); const idx = new Uint32Array((NX - 1) * (NY - 1) * 6); meshCount = 0;
    for (let j = 0, i = 0; j < NY; j++) for (let x = 0; x < NX; x++) { verts[i++] = x / (NX - 1); verts[i++] = j / (NY - 1); }
    for (let j = 0; j < NY - 1; j++) for (let x = 0; x < NX - 1; x++) { const n = j * NX + x; idx.set([n, n + 1, n + NX, n + 1, n + NX + 1, n + NX], meshCount); meshCount += 6; }
    mesh = gl.createVertexArray(); gl.bindVertexArray(mesh);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    dust.vao = gl.createVertexArray(); dust.buf = gl.createBuffer(); gl.bindVertexArray(dust.vao); gl.bindBuffer(gl.ARRAY_BUFFER, dust.buf);
    for (const [name, n, from] of [['a', 4, 0], ['e', 2, 16]]) { const l = gl.getAttribLocation(dust.prog, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 24, from); }
    gl.bindVertexArray(null); gl.blendFunc(gl.ONE, gl.ONE); gl.enable(gl.DEPTH_TEST); gl.clearColor(0.051, 0.051, 0.051, 1);
  }
  // The graphics card can be taken away (a phone does it to pages in the background) and given back.
  sheet.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
  sheet.addEventListener('webglcontextrestored', () => { started = false; startSheet(); scatter(); wake(); });

  /** Hand out the dust: more to the genres you love more, and between genres by how many albums they share. */
  function scatter() {
    if (!gl || !wells.length) return;
    const rows = []; const rnd = Math.random; const total = wells.reduce((s, w) => s + w.m * w.R, 0) || 1;
    wells.forEach((w, i) => { for (let n = Math.round((2300 * w.m * w.R) / total); n > 0; n--) rows.push([i, rnd() * TAU, rnd(), rnd() ** 1.35, -1]); });
    const most = Math.max(0.01, ...links.map((l) => l.s));
    for (const l of links) for (let n = Math.round((260 * l.s) / most); n > 0; n--) rows.push([l.from, rnd() * TAU, rnd(), rnd(), l.to]);
    for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; } // shuffled, so drawing only the first part thins it evenly
    const data = new Float32Array(rows.length * 12);
    rows.forEach((p, i) => data.set([...p, 0, ...p, 1], i * 12));
    gl.bindBuffer(gl.ARRAY_BUFFER, dust.buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); dust.count = rows.length;
  }
  function space(u) {
    gl.uniform4fv(u.W, new Float32Array(wells.flatMap((w) => [w.cur.x, w.cur.y, w.cur.D, w.cur.s]))); gl.uniform1i(u.N, wells.length);
    if (waves.length) gl.uniform4fv(u.V, new Float32Array(waves.flatMap((v) => [v.x, v.y, v.amp, v.t])));
    gl.uniform1i(u.NV, waves.length);
    gl.uniform3fv(u.eye, eye); gl.uniform3fv(u.R, R); gl.uniform3fv(u.U, U); gl.uniform3fv(u.Fw, Fw);
    gl.uniform4f(u.lens, (lens() * 2) / size.w, (lens() * 2) / size.h, (shift.x * 2) / size.w, (shift.y * 2) / size.h);
    const la = cam.az + 2.36; gl.uniform2f(u.light, Math.cos(la), Math.sin(la)); // the light stays at the upper left of the screen
    gl.uniform1f(u.dpr, sheet.width / size.w);
  }
  function drawSheet() {
    if (!gl) return;
    gl.viewport(0, 0, sheet.width, sheet.height); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!wells.length) return;
    gl.useProgram(prog); gl.bindVertexArray(mesh);
    // The mesh covers what the camera sees, so it stays fine up close.
    const c = [[0, 0], [size.w, 0], [0, size.h], [size.w, size.h]].map(([x, y]) => ground(x, y));
    const xs = c.map((p) => p[0]); const ys = c.map((p) => p[1]); const m = 14;
    gl.uniform4f(uni.box, Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m);
    space(uni);
    gl.uniform1fv(uni.dim, new Float32Array(wells.map((w) => 1 - Math.max(w.dim, w.quiet || 0))));
    gl.uniform1f(uni.gap, 0.5); gl.uniform1f(uni.level, clamp(Math.log2(whole / cam.dist) * 0.9, 0, 3));
    gl.drawElements(gl.TRIANGLES, meshCount, gl.UNSIGNED_INT, 0);
    if (dust.count) {
      gl.useProgram(dust.prog); space(dust.uni);
      gl.uniform4fv(dust.uni.B, new Float32Array(wells.flatMap((w) => [Math.max(0.05, w.cur.b), w.cur.R, w.lit || 0, clamp(w.cur.D / (w.D || 1), 0, 1) * (1 - w.dim * 0.8)])));
      gl.uniform1f(dust.uni.T, clock); gl.enable(gl.BLEND); gl.depthMask(false); gl.bindVertexArray(dust.vao);
      const n = Math.round(dust.count * quality * (narrow() ? 0.4 : 1)) * 2;
      gl.uniform1f(dust.uni.heads, 0); gl.uniform1f(dust.uni.glow, 0); gl.drawArrays(gl.LINES, 0, n);
      gl.uniform1f(dust.uni.heads, 1); gl.uniform1f(dust.uni.glow, 1); gl.drawArrays(gl.POINTS, 0, n);
      gl.disable(gl.BLEND); gl.depthMask(true);
    }
    gl.bindVertexArray(null);
  }

  // ---- Records --------------------------------------------------------------
  const TEXT_FONT = '"Jost", "Segoe UI", sans-serif'; const NAME_FONT = `"Eclipse Display", ${TEXT_FONT}`;
  // Covers load a few at a time, your favorites first, and only once their record is big enough on screen to show one.
  const queue = []; let loading = 0;
  function load(s, tries = 0) { queue.push({ s, tries }); queue.sort((p, q) => p.tries - q.tries || q.s.first - p.s.first); setTimeout(pump); }
  function pump() {
    while (loading < 6 && queue.length) {
      const { s, tries } = queue.shift(); const img = new Image(); let over = false;
      const end = (ok) => {
        if (over) return;
        over = true; clearTimeout(timer); loading--;
        if (ok) { s.img = img; s.small = false; s.big = null; wake(); } else if (tries < 2) load(s, tries + 1);
        pump();
      };
      const timer = setTimeout(() => { end(false); img.src = ''; }, 25000);
      loading++; img.referrerPolicy = 'no-referrer'; img.onload = () => end(true); img.onerror = () => end(false); img.src = s.url;
    }
  }
  /** Draw a record with its cover as the label, S pixels wide. */
  function press(g, x, y, S, a, img) {
    g.save(); g.clearRect(x, y, S, S); g.translate(x, y); g.scale(S / 256, S / 256); g.imageSmoothingQuality = 'high';
    g.fillStyle = '#000'; g.beginPath(); g.arc(128, 128, 127, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.17)'; g.lineWidth = 1.6;
    for (const r of [108, 114, 120]) { g.beginPath(); g.arc(128, 128, r, 0, TAU); g.stroke(); }
    g.save(); g.beginPath(); g.arc(128, 128, 102, 0, TAU); g.clip();
    g.fillStyle = '#1b1b1b'; g.fillRect(0, 0, 256, 256);
    if (img) { const k = Math.max(204 / img.naturalWidth, 204 / img.naturalHeight); const w = img.naturalWidth * k; const hgt = img.naturalHeight * k; g.drawImage(img, 128 - w / 2, 128 - hgt / 2, w, hgt); } else {
      g.fillStyle = '#7d7d7d'; g.font = `110px ${NAME_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText((a.title || '?').trim().charAt(0).toUpperCase(), 128, 134);
    }
    g.restore();
    g.fillStyle = '#0d0d0d'; g.beginPath(); g.arc(128, 128, 6, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.42)'; g.lineWidth = 5; g.beginPath(); g.arc(128, 128, 123.5, 0, TAU); g.stroke();
    g.restore();
  }
  // Small records share a few big pictures, so the graphics card can draw hundreds in one go. Ones seen close up get their own.
  const CELL = 72; const ACROSS = 15; const STEP = CELL + 4;
  let shelves = { pages: [], used: 0 };
  function newCell() {
    const n = shelves.used++; const at = n % (ACROSS * ACROSS);
    if (!at) { const c = document.createElement('canvas'); c.width = ACROSS * STEP; c.height = ACROSS * STEP; shelves.pages.push(c.getContext('2d')); }
    return { g: shelves.pages[shelves.pages.length - 1], x: (at % ACROSS) * STEP, y: Math.floor(at / ACROSS) * STEP };
  }
  let pressed = new Map(); const bigs = new Set(); // album id -> its record: a small one, and (for the last few hundred seen close up) a big one
  function drawDisc(a, px) {
    let s = pressed.get(a.id);
    if (!s || s.url !== a.image) { s = { url: a.image, img: null, small: false, cell: s ? s.cell : null, big: null, asked: !a.image }; pressed.set(a.id, s); }
    if (!s.asked) { s.asked = true; s.first = a.rating; load(s); }
    if (px <= 45) {
      if (!s.cell) s.cell = newCell();
      if (!s.small) { press(s.cell.g, s.cell.x, s.cell.y, CELL, a, s.img); s.small = true; }
      ctx.drawImage(s.cell.g.canvas, s.cell.x, s.cell.y, CELL, CELL, -1, -1, 2, 2);
      return;
    }
    if (!s.big) { s.big = document.createElement('canvas'); s.big.width = 256; s.big.height = 256; press(s.big.getContext('2d'), 0, 0, 256, a, s.img); }
    bigs.delete(s); bigs.add(s);
    if (bigs.size > 320) { const [oldest] = bigs; bigs.delete(oldest); oldest.big = null; }
    ctx.drawImage(s.big, -1, -1, 2, 2);
  }

  // ---- Drawing --------------------------------------------------------------
  const flat = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  /** Set the canvas so one world unit at this spot, lying on the sheet, is one drawing unit. `lay` is how much it follows the slope. */
  function layOn(x, y, z, ax, ay, lay) {
    const e = 0.25; const bx = -ay; const by = ax; const here = lay ? heightAt(x, y) : 0;
    const [px, py] = project(x, y, z);
    const p = project(x + ax * e, y + ay * e, z + (lay && (heightAt(x + ax * e, y + ay * e) - here) * lay));
    const q = project(x + bx * e, y + by * e, z + (lay && (heightAt(x + bx * e, y + by * e) - here) * lay));
    ctx.setTransform((dpr * (p[0] - px)) / e, (dpr * (p[1] - py)) / e, (-dpr * (q[0] - px)) / e, (-dpr * (q[1] - py)) / e, dpr * px, dpr * py);
  }
  function trace(points, close) { ctx.beginPath(); points.forEach((p, i) => { const s = project(p[0], p[1], heightAt(p[0], p[1])); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); if (close) ctx.closePath(); }

  /** How tall a genre's name is, in world units: never too small to read. */
  const nameSize = (w, k) => Math.max(1.75 + 1.1 * w.m, (narrow() ? 12 : card ? 13 : 14.5) / k);
  /** A genre's name, lettered along the front of its outermost orbit. */
  function letter(w, alpha) {
    const c = w.cur; const text = genreName(w.name); const em = nameSize(w, project(c.x, c.y, heightAt(c.x, c.y))[3]);
    const rad = c.R + em * 0.62;
    ctx.font = `100px ${NAME_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const upTo = [...text].map((_, i) => ctx.measureText(text.slice(0, i + 1)).width);
    const widths = upTo.map((x, i) => x - (i ? upTo[i - 1] : 0) + 5);
    const total = widths.reduce((s, x) => s + x, 0); let at = -total / 2;
    const front = cam.az - Math.PI / 2;
    const arc = Math.max(rad, (total * em) / 100 / 1.5); // a long name on a small orbit follows a wider curve
    const ox = c.x + Math.cos(front) * (rad - arc); const oy = c.y + Math.sin(front) * (rad - arc);
    [...text].forEach((ch, i) => {
      const th = front + ((at + widths[i] / 2) * em) / 100 / arc; at += widths[i];
      const x = ox + Math.cos(th) * arc; const y = oy + Math.sin(th) * arc;
      layOn(x, y, heightAt(x, y) + 0.1, -Math.sin(th), Math.cos(th), 0.5);
      ctx.scale(em / 100, em / 100);
      ctx.lineJoin = 'round'; ctx.lineWidth = 26; ctx.strokeStyle = `rgba(13,13,13,${alpha})`; ctx.strokeText(ch, 0, 34);
      ctx.fillStyle = `rgba(255,255,255,${alpha * (w.bare ? 0.6 : 1)})`; ctx.fillText(ch, 0, 34);
    });
  }

  /** The sun's corona during totality: fine streamers, drawn once and turned slowly in two layers against each other. */
  const streamers = [0, 1].map((n) => {
    const S = 512; const c = document.createElement('canvas'); c.width = S; c.height = S; const g = c.getContext('2d'); const rnd = (i) => seedOf(`ray${n}-${i}`);
    g.translate(S / 2, S / 2); g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 150; i++) {
      const a = rnd(i) * TAU; const lobe = 0.45 + 0.55 * Math.abs(Math.cos(a * (n ? 1.5 : 1) + n)); const len = S * (0.27 + 0.22 * rnd(i + 500) * lobe); const wide = 0.012 + 0.05 * rnd(i + 900);
      const f = g.createRadialGradient(0, 0, S * 0.2, 0, 0, len); f.addColorStop(0, `rgba(255,255,255,${0.1 + 0.12 * rnd(i + 300)})`); f.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = f; g.beginPath(); g.moveTo(Math.cos(a - wide) * S * 0.2, Math.sin(a - wide) * S * 0.2); g.quadraticCurveTo(Math.cos(a) * len * 0.8, Math.sin(a) * len * 0.8, Math.cos(a + 0.05) * len, Math.sin(a + 0.05) * len); g.lineTo(Math.cos(a + wide) * S * 0.2, Math.sin(a + wide) * S * 0.2); g.fill();
    }
    return c;
  });
  function drawBody(w) {
    const c = w.cur; if (c.b < 0.05) return;
    const [x, y, , k] = project(c.x, c.y, heightAt(c.x, c.y) + c.b * 0.2); const r = c.b * k;
    flat();
    // The corona: brighter the better you rate the genre. It stays outside, so the body is truly black.
    const lit = clamp((w.mean - 4) / 5, 0.1, 1) * (1 - w.dim * 0.7); const reach = r * (1.5 + 0.5 * w.m);
    const g = ctx.createRadialGradient(x, y, r, x, y, reach); g.addColorStop(0, `rgba(255,255,255,${0.5 * lit})`); g.addColorStop(0.35, `rgba(255,255,255,${0.13 * lit})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, reach, 0, TAU); ctx.fill();
    // Streamers reach a little further on a genre you've just touched, then settle.
    const flare = w.flare || 0; const big = r * 5 * (1 + 0.2 * flare); const breath = 0.8 + 0.2 * Math.sin(clock * 0.9 + w.x);
    ctx.globalCompositeOperation = 'lighter';
    streamers.forEach((img, i) => { ctx.save(); ctx.translate(x, y); ctx.rotate(clock * (i ? -0.035 : 0.05) + w.y); ctx.globalAlpha = clamp(lit * (i ? 1 - breath * 0.5 : breath) * (0.75 + flare), 0, 1); ctx.drawImage(img, -big / 2, -big / 2, big, big); ctx.restore(); });
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.65 * lit})`; ctx.beginPath(); ctx.arc(x - r * 0.045, y - r * 0.045, r * 1.035, 0, TAU); ctx.fill();
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(x + r * 0.012, y + r * 0.012, r, 0, TAU); ctx.fill();
  }

  /** Where a record is now, in space (`at`) and on screen (`s`). */
  function place(rec) {
    const c = rec.cur; const th = c.th + rec.w.spin; const x = rec.w.cur.x + Math.cos(th) * c.r; const y = rec.w.cur.y + Math.sin(th) * c.r;
    rec.at = [x, y, heightAt(x, y) + 0.22]; rec.s = project(...rec.at);
    const m = c.size * rec.s[3] * 1.8; rec.seen = rec.s[0] > -m && rec.s[0] < size.w + m && rec.s[1] > -m && rec.s[1] < size.h + m;
  }
  /** A record from far away: a point of light, brighter the higher you rated it. */
  const star = (() => {
    const c = document.createElement('canvas'); c.width = 32; c.height = 32; const g = c.getContext('2d');
    const f = g.createRadialGradient(16, 16, 0, 16, 16, 16); f.addColorStop(0, '#fff'); f.addColorStop(0.3, 'rgba(255,255,255,.85)'); f.addColorStop(0.62, 'rgba(255,255,255,.16)'); f.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = f; g.fillRect(0, 0, 32, 32); return c;
  })();
  function drawRecord(rec) {
    const a = rec.a; const c = rec.cur; if (c.alpha < 0.01 || !rec.seen) return;
    const on = rec === hover || rec === picked;
    const quiet = on ? 1 : (picked ? 0.62 : 1) * (compareId && a.owner === 'me' && !a.shared ? 0.38 : 1); // comparing: only what you share stays lit
    const alpha = c.alpha * (visible(a) ? 1 : 0.1) * (1 - rec.w.dim * 0.72) * quiet;
    const r = c.size * (on ? 1.22 : 1); const px = r * rec.s[3] * dpr;
    if (px <= 10 && !card && !on && !a.shared && a.owner === 'me' && rec !== playing) { // too small to show a cover: a star
      const w = r * rec.s[3]; const t = w * Math.max(0.6, Math.sin(cam.el));
      flat(); ctx.globalAlpha = alpha * (a.rating ? 0.16 + 0.075 * a.rating : 0.16); ctx.drawImage(star, rec.s[0] - w, rec.s[1] - t, w * 2, t * 2); ctx.globalAlpha = 1;
      return;
    }
    layOn(...rec.at, Math.cos(cam.az), Math.sin(cam.az), px > 8 ? 0.6 : 0); ctx.scale(r, r);
    if (alpha > 0.5 && px > 16) { ctx.globalAlpha = 0.55 * alpha; ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(0.13, 0.17, 1.08, 0, TAU); ctx.fill(); }
    ctx.globalAlpha = alpha * (a.owner === 'them' ? 0.38 : a.rating ? 1 : 0.4);
    if (rec === playing) ctx.rotate(-turn);
    drawDisc(a, px);
    if (rec === playing) ctx.rotate(turn);
    ctx.globalAlpha = alpha;
    if (on || a.shared || a.owner === 'them') { ctx.strokeStyle = '#fff'; ctx.lineWidth = on ? 0.09 : 0.07; ctx.beginPath(); ctx.arc(0, 0, a.owner === 'them' && !on ? 0.99 : 1.17, 0, TAU); ctx.stroke(); }
    if (rec === playing) { // the moon from Home, on the album that's playing
      ctx.strokeStyle = 'rgba(255,255,255,.65)'; ctx.lineWidth = 0.05; ctx.beginPath(); ctx.arc(0, 0, 1.42, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(Math.cos(moon) * 1.42, Math.sin(moon) * 1.42, 0.19, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** What pulls on an album: a line over the sheet to each genre it's tagged with. */
  function drawPulls(rec) {
    const total = rec.a.genres.reduce((s, g) => s + g.w, 0) || 1;
    for (const g of rec.a.genres) {
      const w = wells.find((o) => o.name === g.name); if (!w) continue;
      const [x, y] = rec.at; const dx = w.cur.x - x; const dy = w.cur.y - y; const stop = 1 - w.cur.b / Math.hypot(dx, dy); const pts = [];
      for (let i = 0; i <= 40; i++) { const t = (i / 40) * stop; pts.push([x + dx * t, y + dy * t]); }
      flat(); trace(pts);
      ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 4 + (10 * g.w) / total; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1 + (6 * g.w) / total; ctx.stroke();
    }
  }

  /** A genre's orbits themselves. */
  function drawOrbits(w, alpha) {
    flat(); ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.lineWidth = 1;
    for (const ring of w.rings) { const pts = []; for (let i = 0; i < 90; i++) { const a = (i / 90) * TAU; pts.push([w.cur.x + Math.cos(a) * ring.r, w.cur.y + Math.sin(a) * ring.r]); } trace(pts, true); ctx.stroke(); }
  }
  let boxes = [];
  const clear = (x, y, w, hgt) => { const b = [x - w / 2 - 3, y, x + w / 2 + 3, y + hgt]; if (boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) return false; boxes.push(b); return true; };
  /** The score of each orbit, in the widest gap on it, so it never sits on a record. Picked once, then it rides the orbit round. */
  function drawScores(w) {
    const px = project(w.cur.x, w.cur.y, 0)[3]; if (px < 13) return;
    flat(); ctx.font = `500 13px ${TEXT_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 6; ctx.lineJoin = 'round';
    let last = null;
    for (const ring of w.rings) {
      const first = ring.rating !== last; last = ring.rating;
      if (!first || !ring.rating) continue;
      if (ring.spot === undefined) {
        ring.room = -1;
        for (let i = 0; i < 72; i++) {
          const g = (i / 72) * TAU; const x = Math.cos(g) * ring.r; const y = Math.sin(g) * ring.r;
          let d = 3; for (const o of w.list) d = Math.min(d, Math.hypot(Math.cos(o.goal.th) * o.goal.r - x, Math.sin(o.goal.th) * o.goal.r - y) - o.goal.size);
          if (d > ring.room) { ring.room = d; ring.spot = g; }
        }
      }
      if (ring.room * px < 9) continue;
      const th = ring.spot + w.spin; const x = w.cur.x + Math.cos(th) * ring.r; const y = w.cur.y + Math.sin(th) * ring.r; const s = project(x, y, heightAt(x, y));
      if (!clear(s[0], s[1] - 8, 26, 16)) continue;
      const t = `${ring.rating / 2}★`; ctx.strokeStyle = '#0d0d0d'; ctx.strokeText(t, s[0], s[1]); ctx.fillStyle = '#ebebeb'; ctx.fillText(t, s[0], s[1]);
    }
  }
  /** Album titles, up close, wherever they cover no other record and no other title. */
  function drawTitles(dt) {
    const near = records.filter((r) => r.seen); const wide = (r) => r.cur.size * r.s[3];
    const list = records.filter((r) => r.title || (r.seen && wide(r) > 42)); if (!list.length) return;
    flat(); ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = `500 13px ${TEXT_FONT}`; ctx.lineWidth = 5; ctx.lineJoin = 'round';
    for (const rec of list.sort((a, b) => (b.title || 0) - (a.title || 0) || b.a.rating - a.a.rating)) {
      const s = rec.s; const r = wide(rec); const step = Math.round(r / 12);
      if (!rec.short || rec.shortFor !== step) { let t = rec.a.title; while (t.length > 4 && ctx.measureText(t).width > r * 2.1) t = `${t.replace(/…$/, '').slice(0, -1).trimEnd()}…`; rec.short = t; rec.shortFor = step; }
      const ty = s[1] + r * Math.sin(cam.el) + 4;
      const ok = r > 42 && rec.seen && rec.w.dim < 0.3 && visible(rec.a)
        && !near.some((o) => o !== rec && Math.abs(o.s[0] - s[0]) < wide(o) + 22 && Math.abs(o.s[1] - ty - 8) < wide(o) * Math.sin(cam.el) + 5)
        && clear(s[0], ty, ctx.measureText(rec.short).width, 16);
      rec.title = clamp((rec.title || 0) + (ok ? dt : -dt) * 5, 0, 1); if (!rec.title) continue;
      ctx.globalAlpha = rec.title; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.strokeText(rec.short, s[0], ty); ctx.fillStyle = '#ebebeb'; ctx.fillText(rec.short, s[0], ty);
    }
    ctx.globalAlpha = 1;
  }

  // Sparks: a trail behind a record changing orbit, and a burst where it lands.
  let sparks = [];
  function spark(x, y, n, speed) {
    if (!motion) return;
    for (let i = 0; i < n && sparks.length < 500; i++) { const a = Math.random() * TAU; const v = speed * (0.25 + Math.random()); sparks.push({ x, y, z: 0.4, vx: Math.cos(a) * v, vy: Math.sin(a) * v, vz: (0.3 + Math.random()) * speed * 0.5, t: 0, life: 0.5 + Math.random() * 0.8 }); }
  }
  function drawSparks(dt) {
    if (!sparks.length) return;
    flat(); ctx.lineCap = 'round'; ctx.strokeStyle = '#fff';
    sparks = sparks.filter((p) => {
      p.t += dt; if (p.t > p.life) return false;
      const drag = Math.exp(-dt * 2.6); const ox = p.x; const oy = p.y; const oz = p.z;
      p.vx *= drag; p.vy *= drag; p.vz -= dt * 9; p.x += p.vx * dt; p.y += p.vy * dt; p.z = Math.max(0.1, p.z + p.vz * dt);
      const a = project(ox - p.vx * 0.03, oy - p.vy * 0.03, heightAt(ox, oy) + oz); const b = project(p.x, p.y, heightAt(p.x, p.y) + p.z);
      ctx.globalAlpha = (1 - p.t / p.life) ** 1.5; ctx.lineWidth = 1.8 * (1 - p.t / p.life) + 0.4; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0] + 0.1, b[1]); ctx.stroke(); return true;
    });
    ctx.globalAlpha = 1; ctx.lineCap = 'butt';
  }

  /** Draw everything as it is now. `shown`: how far the names have faded in. */
  function render(dt, shown) {
    aim(); drawSheet();
    if (card) { flat(); if (gl) ctx.drawImage(sheet, 0, 0, size.w, size.h); else { ctx.fillStyle = '#0d0d0d'; ctx.fillRect(0, 0, size.w, size.h); } } else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); }
    for (const r of records) place(r);
    const lead = hoverWell || focus;
    if (!gl) for (const w of wells) drawOrbits(w, 0.16 * (1 - w.dim));
    if (lead && !tween) drawOrbits(lead, 0.5);
    for (const w of wells) letter(w, (0.95 - w.dim * 0.65) * shown);
    const things = [...wells.map((w) => ({ w, d: project(w.cur.x, w.cur.y, 0)[2] })), ...records.filter((r) => r.seen).map((r) => ({ r, d: r.s[2] }))].sort((a, b) => b.d - a.d);
    const asked = picked || hover;
    if (asked) drawPulls(asked);
    for (const t of things) if (t.w) drawBody(t.w); else if (t.r !== asked) drawRecord(t.r);
    if (asked) drawRecord(asked);
    boxes = [];
    if (lead && !tween) drawScores(lead);
    if (!tween && !card) drawTitles(dt);
    drawSparks(dt);
  }

  // ---- The loop -------------------------------------------------------------
  let raf = 0; let lastT = 0; let moon = -1; let turn = 0; let slow = 0.016; let tween = null; let mover = null;
  function wake() { if (!raf && App.active === 'map') raf = requestAnimationFrame(frame); }

  /** Move everything from where it is to where the layout wants it. */
  function settleTo(ms, opening = false) {
    if (still.matches) { ms = 0; opening = false; }
    const order = [...records].sort((a, b) => a.a.rating - b.a.rating); const rank = new Map(order.map((r, i) => [r, i / order.length]));
    for (const w of wells) w.from = { ...w.cur };
    for (const r of records) {
      const g = r.goal;
      if (!r.cur) r.cur = { r: g.r + 13, th: g.th - 1.5, size: g.size, alpha: 0 };
      r.from = { ...r.cur }; r.turn = opening ? g.th - r.cur.th : wrapAngle(g.th - r.cur.th);
      r.delay = opening ? 250 + rank.get(r) * 850 : 0;
    }
    tween = { t0: performance.now(), ms, opening };
    if (!ms) step(performance.now());
    wake();
  }
  function step(now) {
    if (tween) {
      const { t0, ms } = tween; let done = true;
      const at = (delay) => { const t = ms ? clamp((now - t0 - delay) / ms, 0, 1) : 1; if (t < 1) done = false; return easeOut(t); };
      wells.forEach((w, i) => { const e = at(tween.opening ? i * 45 : 0); for (const k of ['x', 'y', 'D', 's', 'b', 'R']) w.cur[k] = lerp(w.from[k], w[k], e); });
      for (const r of records) { const e = at(r.delay); r.cur.r = lerp(r.from.r, r.goal.r, e); r.cur.th = r.from.th + r.turn * e; r.cur.size = lerp(r.from.size, r.goal.size, e); r.cur.alpha = lerp(r.from.alpha, 1, Math.min(1, e * 1.4)); }
      if (done) tween = null;
    }
    if (flight) {
      const t = flight.ms ? clamp((now - flight.t0) / flight.ms, 0, 1) : 1; const e = easeOut(t); const f = flight.from;
      for (const k of ['x', 'y', 'az', 'el']) cam[k] = lerp(f[k], goal[k], e);
      cam.dist = Math.exp(lerp(Math.log(f.dist), Math.log(goal.dist), e));
      shift = { x: lerp(f.sx, goal.sx, e), y: lerp(f.sy, goal.sy, e) };
      if (t >= 1) flight = null;
    }
  }
  function frame(now) {
    raf = 0;
    if (App.active !== 'map' || !size.w) return;
    const dt = Math.min(0.05, (now - lastT) / 1000 || 0); lastT = now;
    step(now);
    if (motion) {
      clock += dt * 0.5;
      if (playing && media.playing) { moon += dt * 0.5; turn += dt * 0.35; }
      // Every genre turns, lighter ones faster. The one under your pointer, or holding the album you've opened, waits for you.
      for (const w of wells) { const want = (hover && hover.w === w) || (picked && picked.w === w) ? 0 : 0.014 - 0.006 * w.m; w.rate = lerp(w.rate || 0, want, Math.min(1, dt * 6)); w.spin += w.rate * dt; }
      // On a slow machine, thin the dust until it keeps up, then draw the sheet a little softer.
      slow = lerp(slow, dt, 0.03);
      if (slow > 0.033) { slow = 0.016; if (quality > 0.2) quality *= 0.6; else if (!soft && dpr > 1) { soft = true; measure(); } }
    }
    waves = waves.filter((v) => { v.t += dt; return v.t < 6; });
    if (mover) {
      const [x, y] = mover.at || [0, 0];
      if (tween) spark(x, y, 1, 1.4); else { spark(x, y, 8 + 2 * mover.a.rating, 6); wave(x, y, 0.3); mover.w.flare = 1; mover = null; }
    }
    let fading = false; const lead = hoverWell || focus; const about = hover ? hover.w : lead;
    for (const w of wells) {
      w.flare = Math.max(0, (w.flare || 0) - dt * 0.9); if (w.flare) fading = true;
      w.lit = lerp(w.lit || 0, w === about && !picked ? 1 : 0, Math.min(1, dt * 4)); // the streams of the genre you're looking at
      w.quiet = w === lead && !tween ? 0.55 : 0; // its orbits are drawn, so its contours step back
      const want = lead && w !== lead && !picked ? 0.72 : 0; const d = want - w.dim;
      if (Math.abs(d) > 0.005) { w.dim += d * Math.min(1, dt * 12 + 0.02); fading = true; } else w.dim = want;
    }
    render(dt, tween && tween.opening ? clamp((now - tween.t0 - 500) / 700, 0, 1) : 1);
    if (records.some((r) => r.title > 0 && r.title < 1)) fading = true;
    if (!document.hidden && wells.length && (tween || flight || fading || motion || sparks.length || waves.length)) wake();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { slow = 0.016; wake(); } });

  // ---- Words ----------------------------------------------------------------
  /** Albums most alike in genre, by other artists. */
  function closest(rec) {
    const a = rec.a; const long = (b) => Math.hypot(...b.genres.map((g) => g.w)) || 1;
    const like = (b) => a.genres.reduce((s, g) => { const o = b.genres.find((x) => x.name === g.name); return o ? s + g.w * o.w : s; }, 0) / (long(a) * long(b));
    return records.filter((r) => r !== rec && r.a.artist !== a.artist && r.a.genres.length).map((r) => ({ r, s: like(r.a) })).filter((x) => x.s > 0.2)
      .sort((p, q) => q.s - p.s || q.r.a.rating - p.r.a.rating).slice(0, 5).map((x) => x.r);
  }
  function captionParts() {
    const w = hoverWell || focus; const say = (title, text, ...more) => [h('h2', { text: title }), h('p', { text }), ...more];
    if (picked) {
      const a = picked.a; const total = a.genres.reduce((s, g) => s + g.w, 0) || 1; const near = closest(picked);
      const pulls = [...a.genres].sort((p, q) => q.w - p.w).slice(0, 4).map((g) => `${genreName(g.name)} ${Math.round((g.w / total) * 100)}%`);
      return say(a.title, pulls.length ? `Pulled by ${listed(pulls)}.` : 'No genres yet, so nothing pulls on it. Add some in its panel.',
        near.length > 0 && h('div', { class: 'map-near' }, h('span', { text: 'Closest in genre' }),
          h('div', {}, near.map((r) => h('button', { 'aria-label': `${r.a.title} by ${r.a.artist}`, title: `${r.a.title}, ${r.a.artist}`, onclick: () => pick(r) }, cover(r.a, 'cover-sm'))))));
    }
    if (w && w.bare) {
      const none = w.list.filter((r) => !r.a.genres.length).length;
      return say(ELSE, none === w.list.length ? `${plural(none, 'album')} with no genres yet.` : `${plural(w.list.length, 'album')} that no genre here pulls on${none ? `, ${none.toLocaleString()} of them with no genres yet` : ''}.`);
    }
    if (w) {
      const top = w.list.filter((r) => r.a.owner === 'me' && r.a.rating).sort((a, b) => b.a.rating - a.a.rating).slice(0, 2).map((r) => r.a.title);
      return say(genreName(w.name), `${plural(w.count, 'album')}${w.mean ? `, ${(w.mean / 2).toFixed(1)}★ on average` : ''}.${top.length ? ` Closest in: ${listed(top)}.` : ''}`);
    }
    const named = wells.filter((o) => !o.bare).map((o) => genreName(o.name)); const prof = friend();
    if (prof) {
      const both = records.filter((r) => r.a.shared); const theirs = records.filter((r) => r.a.owner === 'them').length;
      const meet = wells.map((o) => ({ o, n: both.filter((r) => r.w === o).length })).sort((p, q) => q.n - p.n)[0];
      const match = Math.round(Taste.similarity(App.albums.filter((a) => a.genres.length), prof.albums.filter((a) => a.genres.length)) * 100);
      return say(both.length && !meet.o.bare ? `You and ${prof.name} meet in ${genreName(meet.o.name)}` : `You and ${prof.name} are a ${match}% match`,
        `${both.length && !meet.o.bare ? `${match}% genre match. ` : ''}${both.length ? `${plural(both.length, 'album')} in common, ringed in white.` : 'No albums in common yet.'}${theirs ? ` ${theirs.toLocaleString()} faint ${theirs === 1 ? 'one is' : 'ones are'} only in their library.` : ''}`);
    }
    const mine = records.filter((r) => r.a.owner === 'me').length;
    return say(`${named[0]} pulls you hardest`, `${named.length > 1 ? `Then ${listed(named.slice(1, 3))}. ` : ''}${plural(mine, 'album')} in orbit.`);
  }
  const renderCaption = () => { if (wells.length) fill(caption, ...captionParts()); else fill(caption); };

  function showTooltip(rec, sx, sy) {
    const a = rec.a; const mine = a.owner === 'me' ? a : null; const theirs = a.owner === 'them' ? a : a.shared;
    const score = (o, none) => (o.rating ? [starRow(o.rating, 'stars-sm'), h('span', { class: 'tip-score', text: formatRating(o.rating) })] : h('span', { class: 'muted', text: none }));
    fill(tooltip,
      h('div', { class: 'tip-head' }, cover(a, 'cover-sm'),
        h('div', { class: 'tip-text' }, h('strong', { text: a.title }), h('span', { text: [a.artist, a.src.year].filter(Boolean).join(', ') }))),
      mine && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: 'You' }), score(mine, 'Unrated')),
      theirs && friend() && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: friend().name }),
        score(theirs, theirs.src && theirs.src.plays ? `${theirs.src.plays.toLocaleString()} plays` : 'In their library')),
      h('div', { class: 'tip-genres', text: a.genres.length ? [...a.genres].sort((p, q) => q.w - p.w).slice(0, 3).map((g) => g.name).join(', ') : 'No genres yet' }));
    tooltip.hidden = false;
    const r = wrap.getBoundingClientRect(); const tw = tooltip.offsetWidth; const th = tooltip.offsetHeight;
    let x = r.left + sx + 16; let y = r.top + sy + 16;
    if (x + tw > window.innerWidth - 8) x = r.left + sx - tw - 16;
    if (y + th > window.innerHeight - 8) y = r.top + sy - th - 16;
    tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ---- Looking closer ---------------------------------------------------------
  let outside = null; // the record from someone else's library whose panel is open
  /** Open an album's panel; the map follows it (see follow). */
  function pick(rec) {
    tooltip.hidden = true; outside = rec;
    if (rec.a.owner === 'me') Drawer.open(rec.a.id); else Drawer.openExternal(rec.a.src, friend().name);
  }
  /** The album panel opened, closed or turned to another album: look at that one. */
  function follow() {
    if (App.active !== 'map') return;
    const open = Drawer.isOpen; const was = picked; const moved = open !== wrap.hasAttribute('data-panel');
    wrap.toggleAttribute('data-panel', open);
    picked = !open ? null : Drawer.openId ? records.find((r) => r.a.id === Drawer.openId) || null : records.includes(outside) ? outside : null;
    if (picked === was && !moved) return;
    hover = null; hoverWell = null;
    if (picked) focus = picked.w;
    renderCaption(); reframe();
  }
  document.addEventListener('eclipse:drawer', follow);
  function enter(w) { w.flare = 1; focus = w; hoverWell = null; if (Drawer.isOpen) Drawer.close(); reframe(); renderCaption(); }

  // ---- Pointer and keys -------------------------------------------------------
  let touching = false; // the last press on the map was a finger
  function hit(sx, sy) {
    let best = null; let nearest = Infinity; const flatten = Math.max(0.7, Math.sin(cam.el));
    for (const r of records) {
      if (!r.seen || !r.s || !visible(r.a)) continue;
      const d = Math.hypot(r.s[0] - sx, (r.s[1] - sy) / flatten); const rad = r.cur.size * r.s[3];
      const reach = Math.max(touching ? 20 : 8, rad); // a fingertip is less exact than a pointer
      const score = d <= rad ? r.s[2] - 1e6 : d; // on a record: the one in front. Beside some: the closest
      if (d < reach && score < nearest) { best = r; nearest = score; }
    }
    return best;
  }
  /** Over a black body, or over its name out front. */
  function hitWell(sx, sy) {
    for (const w of wells) {
      const c = w.cur; const s = project(c.x, c.y, heightAt(c.x, c.y)); if (Math.hypot(s[0] - sx, s[1] - sy) < c.b * s[3] * 1.15) return w;
      const [gx, gy] = ground(sx, sy); const p = project(gx, gy, heightAt(gx, gy)); const [x, y] = ground(sx, sy - (p[1] - sy));
      const d = Math.hypot(x - c.x, y - c.y); const off = Math.abs(wrapAngle(Math.atan2(y - c.y, x - c.x) - cam.az + Math.PI / 2)) * d;
      const em = nameSize(w, s[3]); if (d > c.R && d < c.R + em * 1.4 && off < w.name.length * em * 0.27) return w;
    }
    return null;
  }
  const local = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const middle = () => ({ x: size.w / 2 + shift.x, y: size.h / 2 + shift.y });
  const hold = () => { flight = null; roaming = true; goal = { ...cam, sx: shift.x, sy: shift.y }; };
  function slide(from, to) { aim(); const a = ground(from.x, from.y); const b = ground(to.x, to.y); cam.x += a[0] - b[0]; cam.y += a[1] - b[1]; hold(); aim(); nearestGenre(); wake(); }
  function zoomAt(p, f) {
    if (!wells.length) return;
    aim(); const a = ground(p.x, p.y); cam.dist = clamp(cam.dist / f, Math.min(whole * 0.09, 12), whole * 1.6);
    aim(); const b = ground(p.x, p.y); cam.x += a[0] - b[0]; cam.y += a[1] - b[1]; hold(); aim(); nearestGenre(); wake();
  }
  /** Zoomed in on one genre, the caption talks about that one; zoomed back out, about all of them. */
  function nearestGenre() {
    if (picked) return;
    let best = null; const m = middle();
    if (cam.dist < whole * 0.55) { const [x, y] = ground(m.x, m.y); let top = 0; for (const o of wells) { const d = Math.hypot(o.x - x, o.y - y) - o.R; if (d < top) { top = d; best = o; } } }
    if (best !== focus) { focus = best; renderCaption(); }
  }
  function unhover() { tooltip.hidden = true; hover = null; if (hoverWell) { hoverWell = null; renderCaption(); } }

  let drag = null; let pinch = null; const fingers = new Map(); // fingers on the map: one moves it, two pinch it bigger or smaller
  const spread = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    if (!wells.length) return;
    touching = e.pointerType === 'touch';
    if (e.isPrimary) { fingers.clear(); pinch = null; } // the first finger down: any other still counted was lost track of
    fingers.set(e.pointerId, local(e)); canvas.setPointerCapture(e.pointerId);
    if (fingers.size === 2) { pinch = spread(); drag = null; unhover(); return; }
    if (fingers.size > 2) return;
    drag = { ...local(e), last: local(e), turn: e.button === 2 || e.shiftKey, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!wells.length || !eye) return;
    const p = local(e); if (fingers.has(e.pointerId)) fingers.set(e.pointerId, p);
    if (pinch) { if (fingers.size === 2) { const n = spread(); slide(pinch, n); zoomAt(n, n.d / pinch.d); pinch = n; } return; }
    if (drag) {
      if (Math.hypot(p.x - drag.x, p.y - drag.y) > (touching ? 8 : 3)) drag.moved = true;
      if (!drag.moved) return;
      canvas.classList.add('is-moving'); unhover();
      if (drag.turn) { cam.az -= (p.x - drag.last.x) * 0.005; cam.el = clamp(cam.el + (p.y - drag.last.y) * 0.004, 0.62, ABOVE); hold(); renderControls(); wake(); } else slide(drag.last, p);
      drag.last = p;
      return;
    }
    if (e.pointerType === 'touch') return;
    touching = false;
    const r = hit(p.x, p.y); const w = r || picked ? null : hitWell(p.x, p.y);
    canvas.classList.toggle('is-over', Boolean(r || w));
    if (r !== hover) { hover = r; wake(); }
    if (w !== hoverWell) { hoverWell = w; renderCaption(); wake(); }
    if (r && r !== picked) showTooltip(r, p.x, p.y); else tooltip.hidden = true;
  });
  const up = (e) => {
    fingers.delete(e.pointerId);
    if (pinch) { if (!fingers.size) pinch = null; return; } // a pinch never opens a record
    const d = drag; drag = null; canvas.classList.remove('is-moving');
    if (!d || d.moved || d.turn || e.type !== 'pointerup') return;
    const p = local(e); const r = hit(p.x, p.y); if (r) { pick(r); return; }
    const w = hitWell(p.x, p.y); if (w) enter(w); else if (Drawer.isOpen) Drawer.close();
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('pointerleave', () => { if (!drag) { unhover(); wake(); } });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); tooltip.hidden = true; zoomAt(local(e), Math.exp(-e.deltaY * 0.0014)); }, { passive: false });
  canvas.addEventListener('dblclick', (e) => { const p = local(e); if (wells.length && !hit(p.x, p.y) && !hitWell(p.x, p.y)) zoomAt(p, 1.8); });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!Drawer.isOpen) showAll(); return; } // with the album panel open, Escape closes that
    if (e.target !== canvas || !wells.length || e.ctrlKey || e.metaKey || e.altKey) return;
    const d = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key]; const m = middle();
    if (d) { e.preventDefault(); slide(m, { x: m.x + d[0], y: m.y + d[1] }); } else if (e.key === '+' || e.key === '=') zoomAt(m, 1.3); else if (e.key === '-') zoomAt(m, 1 / 1.3);
  });

  // ---- Controls ---------------------------------------------------------------
  let controlsSig = '';
  function renderControls() {
    const above = goal.el > 1.35; const share = Boolean(gathered && gathered.charted);
    const sig = JSON.stringify([mode, compareId, above, motion, share, App.profiles.map((p) => [p.id, p.name])]);
    if (sig === controlsSig) return;
    controlsSig = sig;
    const held = controls.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    const seg = (name, label, cls, items, value, set) => h('div', { class: `seg ${cls}`, role: 'radiogroup', 'aria-label': label },
      items.map(([k, t]) => h('button', { class: 'seg-item', role: 'radio', 'data-fk': `${name}-${k}`, 'aria-checked': String(value === k), onclick: () => set(k) }, t)));
    const select = App.profiles.length > 0 && h('select', { class: 'select', 'aria-label': 'Compare with', 'data-fk': 'compare', onchange: () => { compareId = select.value; if (Drawer.isOpen) Drawer.close(); focus = null; roaming = false; update(); App.reportView(); } },
      h('option', { value: '', text: 'Compare with…' }), App.profiles.map((p) => h('option', { value: p.id, text: p.name })));
    if (select) select.value = compareId;
    fill(controls,
      h('h1', { class: 'sr-only', text: 'Taste map' }),
      seg('show', 'Show', 'map-show', [['all', 'All'], ['rated', 'Rated'], ['loved', '4★ and up']], mode, (k) => { mode = k; renderControls(); wake(); }),
      select,
      share && Share.button('map', {}),
      h('button', { class: 'button button-quiet map-motion', 'data-fk': 'motion', 'aria-label': motion ? 'Pause motion' : 'Play motion', onclick: () => {
        motion = !motion; if (!motion) { waves = []; sparks = []; }
        try { localStorage.setItem(MOTION_KEY, motion ? 'on' : 'off'); } catch { /* storage unavailable */ }
        renderControls(); wake();
      } }, motion ? 'Pause' : 'Play', h('span', { class: 'map-word', text: 'motion' })),
      seg('view', 'View', 'map-angle', [['tilt', 'Angled'], ['above', 'From above']], above ? 'above' : 'tilt', (k) => { goal.el = k === 'above' ? ABOVE : TILT; goal.az = 0; if (wells.length) reframe(); else renderControls(); }));
    if (held) { const el = controls.querySelector(`[data-fk="${held}"]`); if (el) el.focus(); }
  }
  let indexSig = '';
  function renderIndex() {
    const names = wells.map((w) => `${genreName(w.name)}, ${plural(w.list.length, 'album')}`); if (names.join() === indexSig) return;
    indexSig = names.join();
    index.replaceChildren(...wells.map((w, i) => h('button', { text: names[i], onclick: () => { const now = wells.find((o) => o.name === w.name); if (now) enter(now); } })));
  }

  // ---- Keeping up ---------------------------------------------------------------
  function measure() {
    const w = wrap.clientWidth; const hgt = wrap.clientHeight; if (!w || !hgt) return false;
    size = { w, h: hgt }; dpr = Math.min(2, window.devicePixelRatio || 1);
    for (const c of [sheet, canvas]) { const by = c === sheet && soft ? 1 : dpr; const cw = Math.round(w * by); const ch = Math.round(hgt * by); if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; } }
    return true;
  }
  let laidOut = ''; let shape = 0; let comparedWith = '';
  /** Lay the map out again if the albums, their ratings or genres, or who you're comparing with changed. */
  function relayout() {
    const { sig } = gather();
    if (sig === laidOut) { dress(); renderCaption(); return; }
    const opening = !laidOut; const switched = comparedWith !== compareId; laidOut = sig; comparedWith = compareId; shape = size.w / size.h;
    const was = new Map(records.map((r) => [r.a.id, r.a.rating])); const keep = { picked: picked && picked.a.id, focus: focus && focus.name, outside: outside && outside.a.id };
    build();
    const same = (id) => records.find((r) => r.a.id === id) || null;
    picked = same(keep.picked); outside = same(keep.outside); focus = wells.find((w) => w.name === keep.focus) || null; hover = null; hoverWell = null; tooltip.hidden = true;
    // One album rated: it trails sparks to its new orbit.
    const rerated = switched ? [] : records.filter((r) => was.has(r.a.id) && was.get(r.a.id) !== r.a.rating);
    mover = rerated.length === 1 ? rerated[0] : null;
    if (picked) focus = picked.w;
    renderIndex(); renderCaption();
    if (!wells.length) { wake(); return; }
    if (opening) { showAll(0); step(performance.now()); settleTo(1300, true); } else { settleTo(700); if (switched) showAll(700); else if (!roaming) reframe(700); }
  }
  function update() {
    if (!measure()) return;
    startSheet(); relayout(); renderControls(); follow();
    const { groups } = gather(); empty.hidden = groups.length > 0;
    if (!groups.length) {
      if (App.albums.length) fill(empty, h('h2', { text: 'Finding genres…' }), h('p', { text: 'Eclipse is looking up genres for your albums on MusicBrainz. They take their orbits as they’re tagged.' }));
      else fill(empty, h('h2', { text: 'Nothing in orbit yet' }), h('p', { text: 'Rate a few albums and your genres start to form here, each pulling its albums into orbit. The more you rate, the clearer your taste gets.' }), h('button', { class: 'button button-primary', onclick: () => App.show('library') }, 'Rate albums'));
    }
    wake();
  }
  new ResizeObserver(() => {
    if (App.active !== 'map' || !measure()) return;
    // A very different shape (a phone turned on its side) needs a different layout; otherwise the view is only framed again.
    if (laidOut && Math.abs(size.w / size.h / shape - 1) > 0.35) { wells = []; records = []; laidOut = ''; relayout(); tween = null; settleTo(0); }
    if (!roaming) reframe(0);
    wake();
  }).observe(wrap);

  const heard = (s) => { media = s || { status: 'empty' }; dress(); wake(); };
  eclipse.media.onState(heard);
  eclipse.media.get().then(({ state }) => heard(state));
  // Names and the letters on records without covers use the app's own fonts: draw them again once those have loaded.
  document.fonts.load(`40px ${NAME_FONT}`).then(() => { for (const s of pressed.values()) if (!s.img) { s.small = false; s.big = null; } wake(); });

  // ---- Share cards ----------------------------------------------------------------
  /**
   * The whole map without controls, drawn into a new square canvas `px` pixels
   * wide. Shows the comparison currently picked on the map, if any. `covers`:
   * cover address -> an image that may go on a card. Null when there is nothing
   * on the map yet. Doesn't need the map to be on screen, or ever opened.
   */
  function snapshot(px, covers) {
    if (!gather().groups.length) return null;
    const saved = { ctx, size, dpr, wells, records, links, goal, flight, shift, whole, roaming, waves, sparks, tween, focus, hover, hoverWell, picked, playing, mode, pressed, shelves, quality };
    const camWas = { ...cam }; const sheetWas = [sheet.width, sheet.height];
    const out = document.createElement('canvas'); out.width = px; out.height = px;
    try {
      card = true; startSheet();
      // A fixed logical size keeps records and names in the same proportion whatever size the card asks for.
      ctx = out.getContext('2d'); size = { w: 560, h: 560 }; dpr = px / 560; sheet.width = px; sheet.height = px;
      wells = []; records = []; waves = []; sparks = []; flight = null; focus = null; hover = null; hoverWell = null; picked = null; mode = 'all'; quality = 1;
      build(); playing = null; shelves = { pages: [], used: 0 };
      pressed = new Map(records.map((r) => [r.a.id, { url: r.a.image, img: covers.get(r.a.image) || null, small: false, cell: null, big: null, asked: true }]));
      for (const w of wells) { w.cur = { x: w.x, y: w.y, D: w.D, s: w.s, b: w.b, R: w.R }; w.dim = 0; }
      for (const r of records) r.cur = { ...r.goal, alpha: 1 };
      tween = null;
      const f = frameOn(wells, TILT, 0); Object.assign(cam, { x: f.x, y: f.y, dist: f.dist, el: TILT, az: 0 }); shift = { x: f.sx, y: f.sy }; whole = f.dist;
      render(0, 1);
    } finally {
      card = false; for (const s of pressed.values()) bigs.delete(s);
      ({ ctx, size, dpr, wells, records, links, goal, flight, shift, whole, roaming, waves, sparks, tween, focus, hover, hoverWell, picked, playing, mode, pressed, shelves, quality } = saved);
      Object.assign(cam, camWas); [sheet.width, sheet.height] = sheetWas; scatter(); if (size.h) aim(); wake();
    }
    return out;
  }

  App.register('map', {
    update,
    activate() { slow = 0.016; wake(); },
    snapshot,
    comparing: () => Boolean(friend()),
    /** For the map card: your genres (most loved first), how many albums are on it, the covers to have ready, and who it's compared with. */
    summary() {
      const { groups, charted, all } = gather(); const prof = friend();
      const rated = [...App.albums].sort((a, b) => (b.rating || 0) - (a.rating || 0));
      return {
        top: groups.filter((g) => !g.bare).map((g) => genreName(g.name)),
        charted,
        genres: new Set(all.filter((a) => a.owner === 'me').flatMap((a) => a.genres.map((g) => g.name))).size,
        covers: [...new Set(rated.map((a) => a.image).filter(Boolean))],
        compareName: prof ? prof.name : '',
      };
    },
  });
})();
