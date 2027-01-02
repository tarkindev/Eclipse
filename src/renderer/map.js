'use strict';

/* global eclipse, App, Drawer, Drag, Friends, Playback, Rewind, Routes, Voyage, Taste, Share, Orbits, Space, h, $, fill, starRow, cover, formatRating, PHONE */

/* exported Scene */

// Your records in one space, and the Taste map.
//
// Your taste is gravity here. Each genre you love is a black body that bends
// the space around it, and its albums are records in orbit: the higher you
// rated one, the closer it circles. Where everything sits is worked out in
// orbits.js; the bent space itself is drawn by space.js. Records, bodies and
// names are drawn over it here.
//
// Friends, and profiles you've imported, are systems of their own around your
// map, closer the better your genres match. You see them once you zoom out past
// it. Bringing one closer puts their albums among yours, to compare.
//
// Every section is an arrangement of these same records. On the map they circle
// their genres. On Home the one that's playing is up close, on the stage, with
// the map on the horizon behind it. In the Library they lie flat and settle
// into their covers, which from then on are ordinary parts of the page. Scene
// moves them (and the camera) from one arrangement to the next.
//
// The map can also show an earlier date (Rewind) or a way from one album to
// another (Routes). journeys.js decides both; this only draws them.
//
// An album you open on the map or on Home comes up on that same stage, beside its
// panel, with a ring for each of its songs.
const Scene = (() => {
  const view = $('view-map'); const layer = $('space');
  const tooltip = $('tooltip');
  const MOTION_KEY = 'eclipse.map.motion';
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const { TAU, clamp, lerp, wrapAngle, seedOf, genreName, ELSE } = Orbits;
  const { TILT, ABOVE, size, cam, aim, project, ground, heightAt } = Space;
  const easeOut = (t) => 1 - (1 - t) ** 4; const inOut = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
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
  const index = h('nav', { class: 'map-index', 'aria-label': 'Genres and friends' });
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
      h('path', { d: 'M2 5.5V2h3.5M10.5 2H14v3.5M14 10.5V14h-3.5M5.5 14H2v-3.5' })), () => { Drawer.close(); tilt.az = 0; showAll(); }));
  sheet.addEventListener('back', () => wake()); // the graphics card was taken away for a while
  const wrap = h('div', { class: 'map-wrap' }, controls, index, caption, legend, zoom, empty);
  view.append(wrap); layer.append(sheet, canvas);

  // ---- State ---------------------------------------------------------------
  let wells = []; let records = []; let links = []; // genres, the albums circling them, and which genres share albums
  let systems = []; let crowd = []; let more = []; // the people around your map, the albums circling them, and the people there's no room for
  let out = false; let invited = ''; // zoomed out to where they are; and who was asked over from `more`
  let mode = 'all'; let compareId = '';
  let focus = null; let hover = null; let hoverWell = null; let picked = null; let playing = null;
  let media = { status: 'empty' };
  let soft = false; // `soft`: a slow machine draws the sheet (not the records or words) at a lower resolution
  let card = false; // drawing a share card rather than the screen
  let here = ''; // the section showing
  const at = () => (card ? 'map' : here);
  let clock = 40; let quality = 1; // the clock starts late so the dust is already well spread
  let motion = (() => { try { const v = localStorage.getItem(MOTION_KEY); return v ? v === 'on' : !still.matches; } catch { return !still.matches; } })();
  const narrow = () => PHONE.matches && !card;
  const friend = () => App.profiles.find((p) => p.id === compareId) || null;
  let past = null; // the map at an earlier date: the ratings your albums had, by id. One that isn't in it wasn't there yet
  let way = null;  // a route: { ids (its stops in order, once it's found), on (the same, as a Set), jumps (which of them are a leap from the one before), from (where it starts, while you pick the end), t0 }
  /** An album's rating: what you give it now, or what you did at the date the map is showing. */
  const scoreOf = (rec) => (past ? rec.then || 0 : rec.a.rating);
  const label = (w) => (w.friend ? w.name : genreName(w.name));
  const visible = (rec) => (rec.a.owner === 'them' ? true : mode === 'rated' ? scoreOf(rec) > 0 : mode === 'loved' ? scoreOf(rec) >= 8 : true);

  // ---- Layout --------------------------------------------------------------
  let gathered = null;
  /** Your albums (and the compared profile's), which genre each belongs to, and how much you love each genre. Worked out again only when something in it changed. */
  function gather() {
    if (compareId && !friend()) compareId = '';
    const prof = friend(); const theirs = prof ? prof.albums : [];
    const line = (a) => [a.key, a.rating, a.genres.map((g) => [g.name, g.w])];
    const sig = JSON.stringify([compareId, App.albums.map((a) => [a.id, line(a)]), theirs.map(line)]);
    if (gathered && gathered.sig === sig) return gathered;
    gathered = { sig, ...Orbits.gather(App.albums, theirs) };
    return gathered;
  }

  /** Lay the map out. */
  function build() {
    // Wide on a wide screen, tall on a phone, square on a card.
    const aspect = narrow() ? 0.5 : card ? 0.72 : clamp((size.w / (size.h - ($('player').offsetHeight ? 0 : 52))) * 1.5, 0.6, 2.8); // the same on every section: Home has no strip at the bottom
    const before = new Map(records.map((r) => [r.a.id, r]));
    ({ wells, records, links } = Orbits.layout(gather(), { wells, records }, { aspect, narrow: narrow() }));
    for (const r of records) { const o = before.get(r.a.id); if (o && o !== r) Object.assign(r, { pose: o.pose, left: o.left, wait: o.wait, vis: o.vis }); } // one that's on its way keeps going
    if (compareId && !card) { const there = new Map(crowd.filter((r) => r.w.id === compareId && r.w.amt > 0.5).map((r) => [r.a.key, r])); for (const r of records) { const o = r.a.owner === 'them' && !before.has(r.a.id) && there.get(r.a.key); if (o) Object.assign(r, { pose: { ...o.pose }, left: o.left && { ...o.left }, wait: o.wait }); } } // and one of theirs sets off from their system
    Space.bodies = card ? wells : [...wells, stage]; Space.scatter(wells, links);
    dress(); if (past) turnBack();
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
  let goal = { ...cam }; let flight = null;
  let tilt = { el: TILT, az: 0 }; // how the map is looked at: at an angle or from above, and from which side
  let whole = 100; // how far back the camera sits when the whole map fits
  let roaming = false; // you moved the map yourself, so it isn't framed for you

  /** The room what sits over the map leaves. The album panel covers one side on a wide screen, and everything on a phone. */
  function margins() {
    if (card) return { l: 24, r: 24, t: 22, b: 26 };
    const bar = past ? Rewind.height : 0; // Rewind's time line lies along the bottom
    const stops = way && way.ids; // a route's list of stops stands to the left, or on a phone along the bottom
    const tall = focus || picked || stops ? 0 : Math.max(0, caption.offsetHeight - 170); // a headline of more than two lines
    if (narrow()) return { l: 12, r: 12, t: 104, b: (stops ? caption.offsetHeight + 28 : 116 + tall) + bar };
    if (size.h < 400) return { l: caption.offsetWidth + 56, r: 60 + (Drawer.isOpen ? $('drawer').offsetWidth : 0), t: 54, b: 20 + bar }; // a phone on its side: the words stand beside the map
    return { l: stops && size.w > 760 ? caption.offsetWidth + 64 : 36, r: 36 + (Drawer.isOpen ? $('drawer').offsetWidth : 0), t: 62, b: (stops ? 48 : 112 + tall) + bar };
  }
  /** The camera that fits these genres in that room. */
  function frameOn(list, el = tilt.el, az = tilt.az, pad = margins()) {
    const w = size.w - pad.l - pad.r; const hgt = size.h - pad.t - pad.b;
    const saved = { ...cam };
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
    Object.assign(cam, { el, az, dist: 600, sx: 0, sy: 0, f: 1.9, bend: 1, ink: 1, near: 1, x: list.reduce((s, o) => s + o.x, 0) / list.length, y: list.reduce((s, o) => s + o.y, 0) / list.length });
    for (let i = 0; i < 14; i++) {
      aim();
      const b = bounds(); [cam.x, cam.y] = ground((b.l + b.r) / 2, (b.t + b.b) / 2);
      cam.dist *= Math.max((b.r - b.l) / w, (b.b - b.t) / hgt);
    }
    const found = { ...cam };
    Object.assign(cam, saved); aim();
    return { ...found, sx: (pad.l - pad.r) / 2, sy: (pad.t - pad.b) / 2 };
  }
  function fly(to, ms = 520, ease = easeOut) {
    goal = { ...goal, ...to }; roaming = false;
    flight = { from: { ...cam }, t0: performance.now(), ms: still.matches ? 0 : ms, ease };
    if (here === 'map') renderControls();
    wake();
  }
  function showAll(ms) {
    focus = null; out = false; if (!wells.length) return;
    renderCaption(); // the map makes room for a long one
    const f = frameOn(wells); whole = f.dist; fly(f, ms);
  }
  /** Everything there is to see from here: your map, and the people around it once you're out there. */
  const whole0 = () => (out && systems.length ? [...wells, ...systems] : wells);
  /** Zoom out to the people around you. */
  function lookOut(ms) { if (Drawer.isOpen) Drawer.close(); out = true; focus = null; hoverWell = null; roaming = false; renderCaption(); reframe(ms); }
  /** The genres a route goes through. */
  const alongWay = () => wells.filter((w) => w.list.some((r) => way.on.has(r.a.id)));
  /** Frame whatever is being looked at again: the album, else the route, the genre, or the whole map. */
  function reframe(ms, ease) {
    if (opened || here === 'home') { fly(stageCam(), ms, ease); return; }
    // The Library lies flat under its covers, and Taste behind its stacks. Settings is a page of its own: the space goes dark behind it.
    if (here !== 'map') { fly({ ...(wells.length ? frameOn(wells, ABOVE, 0, { l: 0, r: 0, t: 40, b: 40 }) : cam), bend: 0.2, ink: here === 'library' ? 0.26 : here === 'taste' ? 0.12 : 0 }, ms, ease); return; }
    if (!wells.length) return;
    if (ease) { fly(kept || frameOn(way && way.ids ? alongWay() : focus && !picked ? [focus] : whole0()), ms, ease); if (kept) { kept = null; roaming = true; } if (picked) reframe(ms); return; } // arriving from another section
    if (picked) {
      const linked = narrow() ? [picked.w] : wells.filter((w) => w === picked.w || picked.a.genres.some((g) => g.name === w.name));
      fly(frameOn(linked), ms);
    } else if (way && way.ids) fly(frameOn(alongWay()), ms); else if (focus) fly(frameOn([focus]), ms); else if (out && systems.length) fly(frameOn(whole0()), ms); else showAll(ms);
  }

  // ---- Records --------------------------------------------------------------
  const TEXT_FONT = '"Jost", "Segoe UI", sans-serif'; const NAME_FONT = `"Eclipse Display", ${TEXT_FONT}`;
  let prints = Space.pressing(() => wake()); // the records' own pictures

  // ---- Drawing --------------------------------------------------------------
  const flat = () => ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
  const layOn = (...where) => Space.layOn(ctx, ...where);
  function trace(points, close) { ctx.beginPath(); points.forEach((p, i) => { const s = project(p[0], p[1], heightAt(p[0], p[1])); if (i) ctx.lineTo(s[0], s[1]); else ctx.moveTo(s[0], s[1]); }); if (close) ctx.closePath(); }

  /** How tall a genre's name is, in world units: never too small to read. */
  const nameSize = (w, k) => Math.max((1.75 + 1.1 * w.m) * (w.friend ? 0.5 : 1), (narrow() ? 12 : card ? 13 : 14.5) / k);
  /** A genre's name, lettered along the front of its outermost orbit. */
  function letter(w, alpha) {
    const c = w.cur; const text = label(w); const em = nameSize(w, project(c.x, c.y, heightAt(c.x, c.y))[3]);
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

  /** Seen from low down (on Home's horizon), a name is plain words under its genre. */
  function letterLow(w, alpha) {
    if (alpha < 0.01 || w.bare || narrow()) return;
    const c = w.cur; const text = genreName(w.name); const s = project(c.x, c.y, heightAt(c.x, c.y) + c.b * 0.2); const y = s[1] + c.b * s[3] + 6;
    flat(); ctx.font = `500 13px ${TEXT_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; if (!clear(s[0], y, ctx.measureText(text).width, 15)) return;
    ctx.lineWidth = 5; ctx.lineJoin = 'round'; ctx.strokeStyle = `rgba(0,0,0,${alpha * 0.8})`; ctx.strokeText(text, s[0], y); ctx.fillStyle = `rgba(235,235,235,${alpha})`; ctx.fillText(text, s[0], y);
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
  function drawBody(w, amt) {
    const c = w.cur; if (c.b < 0.05 || amt < 0.01) return;
    const [x, y, , k] = project(c.x, c.y, heightAt(c.x, c.y) + c.b * 0.2); const r = c.b * k;
    flat(); ctx.globalAlpha = amt;
    // The corona: brighter the better you rate the genre. It stays outside, so the body is truly black.
    const lit = clamp(((w.bright || w.mean) - 4) / 5, 0.1, 1) * (1 - w.dim * 0.7); const reach = r * (1.5 + 0.5 * w.m);
    const g = ctx.createRadialGradient(x, y, r, x, y, reach); g.addColorStop(0, `rgba(255,255,255,${0.5 * lit})`); g.addColorStop(0.35, `rgba(255,255,255,${0.13 * lit})`); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, reach, 0, TAU); ctx.fill();
    // Streamers reach a little further on a genre you've just touched, then settle.
    const flare = w.flare || 0; const big = r * 5 * (1 + 0.2 * flare); const breath = 0.8 + 0.2 * Math.sin(clock * 0.9 + w.x);
    ctx.globalCompositeOperation = 'lighter';
    streamers.forEach((img, i) => { ctx.save(); ctx.translate(x, y); ctx.rotate(clock * (i ? -0.035 : 0.05) + w.y); ctx.globalAlpha = clamp(lit * (i ? 1 - breath * 0.5 : breath) * (0.75 + flare), 0, 1) * amt; ctx.drawImage(img, -big / 2, -big / 2, big, big); ctx.restore(); });
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = amt;
    ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.65 * lit})`; ctx.beginPath(); ctx.arc(x - r * 0.045, y - r * 0.045, r * 1.035, 0, TAU);
    ctx.moveTo(x + r * 1.002, y + r * 0.012); ctx.arc(x + r * 0.012, y + r * 0.012, r * 0.99, 0, TAU); ctx.fill('evenodd'); // only the edge, so nothing shines through while it fades
    ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(x + r * 0.012, y + r * 0.012, r, 0, TAU); ctx.fill(); ctx.globalAlpha = 1;
  }

  /** Someone has a song on: a moon goes round them. */
  function drawMoon(w, amt) {
    const [x, y, , k] = project(w.cur.x, w.cur.y, heightAt(w.cur.x, w.cur.y) + w.cur.b * 0.2); const r = Math.max(w.cur.b * k * 1.75, 9); const th = Math.PI / 4 - clock * 0.9;
    flat(); ctx.globalAlpha = amt; ctx.strokeStyle = 'rgba(255,255,255,.65)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x + Math.cos(th) * r, y - Math.sin(th) * r, Math.max(2.4, r * 0.13), 0, TAU); ctx.fill(); ctx.globalAlpha = 1;
  }
  /** Someone's genres, named outside the side of their system each has. */
  function drawTop(w, amt) {
    flat(); ctx.font = `500 14px ${TEXT_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 6; ctx.lineJoin = 'round'; ctx.globalAlpha = amt;
    for (const g of w.top) {
      const th = g.th + w.spin; const x = w.cur.x + Math.cos(th) * (w.cur.R + 0.4); const y = w.cur.y + Math.sin(th) * (w.cur.R + 0.4); const s = project(x, y, heightAt(x, y)); const text = genreName(g.name); const wide = ctx.measureText(text).width;
      const side = Math.cos(th - cam.az); let mid = s[0] + (Math.abs(side) > 0.35 ? Math.sign(side) * (wide / 2) : 0);
      if (mid > 0 && mid < size.w) mid = clamp(mid, wide / 2 + 10, size.w - wide / 2 - 10); if (!clear(mid, s[1] - 9, wide, 18)) continue;
      ctx.strokeStyle = '#0d0d0d'; ctx.strokeText(text, mid, s[1]); ctx.fillStyle = '#c9c9c9'; ctx.fillText(text, mid, s[1]);
    }
    ctx.globalAlpha = 1;
  }

  // Where each record is on screen is its pose: x, y; how a disc of radius 1 is laid there (a, b, c, d);
  // k, about how wide half of it is; `sq`, 0 for a record and 1 for the square sleeve it is in a list; alpha; depth.
  const POSE = ['x', 'y', 'a', 'b', 'c', 'd', 'k', 'sq', 'alpha'];
  const blank = () => ({ x: 0, y: 0, a: 1, b: 0, c: 0, d: 1, k: 1, sq: 0, alpha: 0, depth: 0 });
  /** Where a record is in space (`at`, and on screen `s`), circling its genre. */
  function place(rec) {
    const c = rec.cur; const w = rec.w; let th = c.th + w.spin; let { r } = c;
    if (w.open > 0.001 && rec.out !== undefined && rec.a.rating) { r = lerp(r, ringOf(w, rec.a.rating), w.open); th += wrapAngle(rec.out - th) * w.open; } // held out for a throw: on the ring of its score
    const x = w.cur.x + Math.cos(th) * r; const y = w.cur.y + Math.sin(th) * r;
    rec.at = [x, y, heightAt(x, y) + 0.22]; rec.s = project(...rec.at);
    const m = c.size * rec.s[3] * 1.8; rec.seen = rec.s[0] > -m && rec.s[0] < size.w + m && rec.s[1] > -m && rec.s[1] < size.h + m;
  }
  const lit = (rec) => (rec === opened ? false : at() === 'map' ? rec === hover || rec === picked || Boolean(way && !way.ids && way.from === rec.a.id) : at() === 'taste' && (rec === hover || rec.a.id === Drawer.openId));
  function orbitPose(rec, p) {
    place(rec); const a = rec.a; const c = rec.cur; const s = rec.s; const k = c.size * s[3]; const on = lit(rec); const px = k * (on ? 1.22 : 1) * size.dpr;
    Object.assign(p, { x: s[0], y: s[1], k, sq: 0, depth: s[2], a: k, b: 0, c: 0, d: k * Math.max(0.6, Math.sin(cam.el)) });
    if (cam.el < 0.6) p.d = k * 0.66; else if (rec.seen) { const m = Space.lay(...rec.at, Math.cos(cam.az), Math.sin(cam.az), px > 8 ? 0.6 : 0); p.a = m[0] * c.size; p.b = m[1] * c.size; p.c = m[2] * c.size; p.d = m[3] * c.size; }
    p.alpha = c.alpha * (1 - rec.w.dim * 0.72) * (rec.vis ?? 1);
    if (rec.w.friend) p.alpha *= at() === 'map' ? rec.w.amt : 0;
    if (at() === 'home') p.alpha *= a.owner === 'them' ? 0 : 0.85;
    else if (at() !== 'map') p.alpha = 0;
    else p.alpha *= (visible(rec) ? 1 : 0.1) * (on ? 1 : (opened ? 0.85 : picked ? 0.62 : 1) * (compareId && a.owner === 'me' && !a.shared ? 0.38 : 1)); // comparing: only what you share stays lit
    if (at() === 'map') { if (held && held.w) p.alpha *= held.w !== rec.w ? 0.4 : held.beside.includes(rec) ? 1 : 0.3; else if (found && !opened) p.alpha *= found.has(a.id) ? 1 : 0.14; else if (way && way.ids && !opened && !picked) p.alpha *= way.on.has(a.id) ? 1 : 0.28; }
    return p;
  }
  // ---- An earlier date ------------------------------------------------------------
  let shifting = false; // records and wells are on their way to where that date has them
  /** Where a record circles now: on its own orbit, or at an earlier date on the nearest one with the rating it had. */
  const orbitOf = (rec) => rec.aim || rec.goal;
  const depthOf = (w) => w.D * (w.deep ?? 1);
  /** Work out what the date changes. Genres stay where they are: only how deep they are changes. */
  function turnBack() {
    for (const w of wells) w.loved = 0;
    for (const r of records) {
      const was = past ? past.get(r.a.id) : undefined; r.gone = Boolean(past) && was === undefined; r.then = was || 0; r.aim = null; if (!past || r.gone) continue;
      r.w.loved += was ? (was / 10) ** 2 : 0.1;
      if (was !== r.a.rating) { const ring = r.w.rings.reduce((best, o) => (Math.abs(o.rating - was) < Math.abs(best.rating - was) ? o : best)); r.aim = { ...r.goal, r: ring.r + 0.8, size: Orbits.recordSize(was) }; } // just beside it, clear of what's there
    }
    for (const w of wells) w.deep = past ? (w.love ? Math.sqrt(w.loved / w.love) : 1) : undefined;
    if (hover && hover.gone) { hover = null; tooltip.hidden = true; }
    shifting = true;
  }
  /** Show the map as it was: `ratings` by album id, or null for today. */
  function goBack(ratings) {
    const first = Boolean(past) !== Boolean(ratings); past = ratings; turnBack();
    if (first) { tooltip.hidden = true; hover = null; caption.setAttribute('aria-live', past ? 'off' : 'polite'); renderControls(); if (here === 'map') { renderCaption(); if (!roaming) reframe(); } } // the time line itself says the date
    wake();
  }
  /** The genre that pulled hardest then, or null. */
  function strongest() { const w = wells.filter((o) => !o.bare && o.loved > 0).sort((p, q) => q.loved - p.loved)[0]; return w ? genreName(w.name) : null; }

  // ---- A route ----------------------------------------------------------------------
  const STEP = 260; // ms the line takes from one stop to the next
  const drawn = (now) => (still.matches ? 1 : clamp((now - way.t0) / (STEP * way.ids.length), 0, 1));
  /** Show a route, or null for none. See `way`. */
  function follows(next) {
    const had = Boolean(way && way.ids); way = next && { ...next, on: new Set(next.ids || []), t0: performance.now() };
    if (way && way.ids) { focus = null; hoverWell = null; } hover = null; tooltip.hidden = true;
    renderControls(); if (here === 'map') { renderCaption(); if ((way && way.ids) || had || !way) reframe(); } wake();
  }
  /** The route's line, over the sheet from stop to stop. A jump is dashed. */
  function drawWay() {
    const pts = way.ids.map((id) => records.find((r) => r.a.id === id)).filter(Boolean).map((r) => r.at); if (pts.length < way.ids.length) return;
    const reach = drawn(performance.now()) * (pts.length - 1); flat(); ctx.lineCap = 'round';
    for (let i = 0; i < pts.length - 1 && i < reach; i++) {
      const p = pts[i]; const q = pts[i + 1]; const before = pts[i - 1] || p; const after = pts[i + 2] || q; const upTo = Math.min(1, reach - i);
      // It leaves and arrives in the direction of the stops on either side, so it bends rather than turns.
      const line = Array.from({ length: 37 }, (_, n) => { const u = (n / 36) * upTo; const u2 = u * u; const u3 = u2 * u; return [0, 1].map((k) => (2 * u3 - 3 * u2 + 1) * p[k] + (u3 - 2 * u2 + u) * (q[k] - before[k]) * 0.35 + (3 * u2 - 2 * u3) * q[k] + (u3 - u2) * (after[k] - p[k]) * 0.35); });
      trace(line); ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 8; ctx.stroke();
      ctx.setLineDash(way.jumps[i + 1] ? [2, 9] : []); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.4; ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.lineCap = 'butt';
  }

  // ---- Throwing a record at a score ---------------------------------------------
  // Pick a record up on the map and its genre opens into ten rings, one for each
  // score, with what you've given that score on them. drag.js carries the record.
  const GAP = 2.7; const ringOf = (w, score) => w.b + 1.9 + (10 - score) * GAP; // how far out each score's ring is
  let held = null; // { rec, w (the genre that's open, on the map), over (the score under it), beside (albums that have it), at: where it is on screen, back: where the map was }
  /** A record was picked up. Answers whether there are rings to throw it at. */
  function hold(id) {
    const rec = records.find((r) => r.a.id === id && r.a.owner === 'me'); held = null; if (!rec || !(here === 'map' || here === 'taste' || opened)) return false; // elsewhere the page draws it
    hover = null; tooltip.hidden = true; const rings0 = here === 'map' && !Drawer.isOpen; // with a panel over the map, the rail takes it (drag.js)
    held = { rec, w: rings0 ? rec.w : null, over: 0, beside: [], at: null, back: null };
    if (!rings0) { wake(); return false; }
    unhover(); held.back = { view: roaming ? { ...goal } : null };
    for (const score of new Set(rec.w.list.map((r) => r.a.rating))) { // spread them out along their rings, in the order they stand in now
      const on = rec.w.list.filter((r) => r.a.rating === score).map((r) => ({ r, th: wrapAngle(r.cur.th + rec.w.spin) })).sort((p, q) => p.th - q.th); const from = on[0].th;
      on.forEach(({ r }, i) => { r.out = from + (i / on.length) * TAU; });
    }
    document.body.dataset.throwing = ''; const out = { ...rec.w, R: ringOf(rec.w, 1) * 0.95, wide: 0 };
    // From above and past the sides on a phone, so there's room for a thumb between the rings.
    fly(narrow() ? frameOn([out], 1.42, 0, { l: -110, r: -110, t: 20, b: 20 }) : frameOn([out], tilt.el, tilt.az, { l: 36, r: 36, t: 24, b: 72 }), 420); return true;
  }
  /** The score of the ring at this point of the window, or 0. Notes where the record is, too. */
  function ringAtPoint(cx, cy) {
    if (!held || !held.w) return 0;
    const [x, y] = toLayer(cx, cy); const c = held.w.cur; aim(); let [gx, gy] = ground(x, y);
    for (let i = 0; i < 3; i++) { const p = project(gx, gy, heightAt(gx, gy)); const [nx, ny] = ground(x, y - (p[1] - y)); gx = nx; gy = ny; } // where on the slope that is
    const d = Math.hypot(gx - c.x, gy - c.y); const score = Math.round(10 - (d - ringOf(held.w, 10)) / GAP); return score >= 1 && d < ringOf(held.w, 1) + GAP * 0.6 ? clamp(score, 1, 10) : 0;
  }
  /** What it's over changed: light that ring, and up to three albums you've given that score. */
  function aimAt(score) {
    if (!held || held.over === score) return;
    held.over = score; held.beside = score && held.w ? held.w.list.filter((r) => r !== held.rec && r.a.owner === 'me' && r.a.rating === score).sort((p, q) => (q.a.src.ratedAt || 0) - (p.a.src.ratedAt || 0)).slice(0, 3) : []; wake();
  }
  /** It was let go at this point of the window. `rated`: it was thrown at a new score, so it waits there until your library says so. */
  function release(cx, cy, rated) {
    if (!held) return;
    const h0 = held; h0.over = 0; h0.beside = []; delete document.body.dataset.throwing; const [x, y] = toLayer(cx, cy); h0.at = { ...blank(), x, y, a: 28, d: 28, k: 28, alpha: 1, depth: -1 };
    if (h0.w) { if (h0.back.view) { fly(h0.back.view, 560); roaming = true; } else reframe(560); }
    if (rated) { h0.rated = true; setTimeout(() => { if (held === h0) putBack(); }, 500); } else putBack();
    wake();
  }
  /** From the hand to where it belongs. */
  function putBack() { const { rec, at: from } = held; held = null; if (here === 'map' || here === 'taste' || opened) rearrange(() => { const r = records.find((o) => o.a.id === rec.a.id); if (r && r.left) r.left = from; }, 480); wake(); }
  function drawThrow(w) {
    if (!(w.open > 0.02)) return;
    flat(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; const front = cam.az - Math.PI / 2; const c = w.cur; const over = held && held.w === w ? held.over : 0;
    for (let s = 10; s >= 1; s--) {
      const r = ringOf(w, s) * lerp(0.7, 1, w.open); const on = over === s; const pts = Array.from({ length: 90 }, (_, i) => { const a = (i / 90) * TAU; return [c.x + Math.cos(a) * r, c.y + Math.sin(a) * r]; });
      trace(pts, true); ctx.strokeStyle = `rgba(255,255,255,${(on ? 1 : 0.24) * w.open})`; ctx.lineWidth = on ? 2.2 : 1; ctx.stroke();
      const x = c.x + Math.cos(front) * r; const y = c.y + Math.sin(front) * r; const p = project(x, y, heightAt(x, y)); const text = formatRating(s);
      ctx.font = `500 ${on ? 17 : 13}px ${TEXT_FONT}`; ctx.lineWidth = 6; ctx.strokeStyle = `rgba(13,13,13,${w.open})`; ctx.strokeText(text, p[0], p[1]); ctx.fillStyle = `rgba(255,255,255,${(on ? 1 : 0.7) * w.open})`; ctx.fillText(text, p[0], p[1]);
    }
    if (held) for (const r of held.beside) drawTitle(r, 1);
  }
  /** An album's title under its record, where there's room for it. */
  function drawTitle(rec, alpha) {
    const p = rec.pose; if (!p || p.alpha < 0.3) return;
    flat(); ctx.font = `500 13px ${TEXT_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; let t = rec.a.title; while (t.length > 4 && ctx.measureText(t).width > 150) t = `${t.replace(/…$/, '').slice(0, -1).trimEnd()}…`;
    const y = p.y + p.k * Math.max(0.6, Math.sin(cam.el)) * (bigger(rec) || 1) + 5; if (!clear(p.x, y, ctx.measureText(t).width, 15)) return;
    ctx.globalAlpha = alpha; ctx.lineWidth = 5; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.strokeText(t, p.x, y); ctx.fillStyle = '#ebebeb'; ctx.fillText(t, p.x, y); ctx.globalAlpha = 1;
  }

  /** Where a record belongs in the section that's showing. */
  function poseOf(rec, p = blank()) {
    if (held && held.rec === rec && held.at) return Object.assign(p, held.at);
    if (!card && rec === staged()) return stagePose(p);
    if (at() === 'taste' && rec !== guest) { const s = spotOf(rec); return s ? Object.assign(p, { x: pile.x + s.x, y: pile.y + s.y, a: s.r, b: 0, c: 0, d: s.r, k: s.r, sq: 0, alpha: 1, depth: lit(rec) ? -1 : 0 }) : orbitPose(rec, p); }
    const el = !card && slots.get(rec.a.id);
    if (el) {
      let r = rects.get(rec.a.id); if (!r) { const b = el.getBoundingClientRect(); r = [b.left - corner.x + b.width / 2, b.top - corner.y + b.height / 2, b.width / 2]; rects.set(rec.a.id, r); }
      if (r[2]) return Object.assign(p, { x: r[0], y: clamp(r[1], -size.h * 0.35, size.h * 1.35), a: r[2], b: 0, c: 0, d: r[2], k: r[2], sq: 1, alpha: 1, depth: 0 }); // far down a long list isn't worth flying to exactly
    }
    if (rec === guest) return Object.assign(stagePose(p), { alpha: 0 }); // it isn't in your library, so it has nowhere else to be
    return orbitPose(rec, p);
  }

  /** The few albums worth telling apart: matches for a search, or the stops of a route. */
  const few = () => (card || opened || held || trip || at() !== 'map' ? null : found ? (found.size <= 14 ? found : null) : way && way.ids && !picked ? way.on : null);
  /** Those are drawn big enough to make out. */
  const bigger = (rec) => { const some = few(); return some && some.has(rec.a.id) ? Math.max(1.22, 19 / rec.pose.k) : 0; };
  /** How a record is drawn now: how much bigger than it is (`up`), half its width in the picture (`px`), and whether that's too small to show a cover. Null when it's out of sight. */
  function looks(rec) {
    const a = rec.a; const p = rec.pose; if (p.alpha < 0.01 || (held && held.rec === rec && !held.at)) return null; // one that's held is in your hand: drag.js draws it
    const m = p.k * 1.8; if (p.x < -m || p.x > size.w + m || p.y < -m || p.y > size.h + m) return null;
    const on = lit(rec); const piled = at() === 'taste'; const up = piled && on ? Math.max(1.22, 14 / p.k) : bigger(rec) || (on ? 1.22 : 1); const px = p.k * up * size.dpr;
    return { on, piled, up, px, star: px <= 10 && p.sq < 0.02 && !card && !piled && !on && rec !== playing };
  }
  function drawRecord(rec) {
    const l = looks(rec); if (!l) return;
    const a = rec.a; const p = rec.pose; const { on, piled, up, px } = l; const d = size.dpr; const joined = a.owner === 'them' && !(rec.w && rec.w.friend); const score = scoreOf(rec); const close = !card && rec === staged();
    if (l.star || (px <= 45 && p.sq <= 0.02 && prints.waits(a))) { // too small to show a cover: a star
      const w = p.k * up; const t = w * Math.max(0.6, Math.sin(cam.el));
      flat(); ctx.globalAlpha = p.alpha * (score ? 0.16 + 0.075 * score : 0.16) * (joined ? 0.55 : 1); ctx.drawImage(Space.star, p.x - w, p.y - t, w * 2, t * 2);
      if (a.shared && l.star) { ctx.globalAlpha = p.alpha; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.ellipse(p.x, p.y, w * 1.17, t * 1.17, 0, 0, TAU); ctx.stroke(); }
      ctx.globalAlpha = 1;
      return;
    }
    ctx.setTransform(p.a * up * d, p.b * up * d, p.c * up * d, p.d * up * d, p.x * d, p.y * d);
    if (p.sq > 0.02) { ctx.globalAlpha = p.alpha * lerp(score ? 1 : 0.4, 1, p.sq); prints.drawSleeve(ctx, a, p.sq); ctx.globalAlpha = 1; return; }
    if (p.alpha > 0.5 && px > 16) { ctx.globalAlpha = 0.55 * p.alpha; ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(0.13, 0.17, 1.08, 0, TAU); ctx.fill(); }
    ctx.globalAlpha = p.alpha * (close ? 1 : joined ? 0.38 : score ? 1 : 0.4);
    const spin = close ? (rec === opened && rec !== playing ? 0 : turn) : rec === playing ? -turn : 0;
    if (spin) ctx.rotate(spin);
    prints.draw(ctx, a, px, close);
    if (spin) ctx.rotate(-spin);
    ctx.globalAlpha = p.alpha;
    if (close) { // light from the upper left, so it sits in space like a body and not a button
      const g = ctx.createRadialGradient(-0.42, -0.5, 0.5, 0, 0, 1.3); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.72)'); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 0.99, 0, TAU); ctx.fill();
      ctx.globalAlpha = 1; return;
    }
    if (on || (a.shared && !piled) || joined || (rec.mine && rec.w === focus)) { ctx.strokeStyle = '#fff'; ctx.lineWidth = on ? 0.09 : 0.07; ctx.beginPath(); ctx.arc(0, 0, joined && !on ? 0.99 : 1.17, 0, TAU); ctx.stroke(); }
    if (rec === playing && at() === 'map') { // the moon from Home, on the album that's playing
      ctx.strokeStyle = 'rgba(255,255,255,.65)'; ctx.lineWidth = 0.05; ctx.beginPath(); ctx.arc(0, 0, 1.42, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(Math.cos(moon) * 1.42, Math.sin(moon) * 1.42, 0.19, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /** What pulls on an album: a line over the sheet to each genre it's tagged with. */
  function drawPulls(rec, amt = 1) {
    const total = rec.a.genres.reduce((s, g) => s + g.w, 0) || 1; const near = rec === opened;
    for (const g of rec.a.genres) {
      const w = wells.find((o) => o.name === g.name); if (!w) continue;
      const [x, y] = near ? [stage.cur.x, stage.cur.y] : rec.at; const dx = w.cur.x - x; const dy = w.cur.y - y; const far = Math.hypot(dx, dy); const stop = 1 - w.cur.b / far; const pts = [];
      const start = near ? (SR * RIM) / far : 0; // from the edge of its songs, when it's up close
      for (let i = 0; i <= 40; i++) { const t = lerp(start, stop, i / 40); pts.push([x + dx * t, y + dy * t]); }
      flat(); ctx.globalAlpha = amt; trace(pts);
      ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 4 + (10 * g.w) / total; ctx.stroke();
      ctx.strokeStyle = near ? 'rgba(255,255,255,.7)' : '#fff'; ctx.lineWidth = 1 + ((near ? 3 : 6) * g.w) / total; ctx.stroke(); ctx.globalAlpha = 1;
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
    const all = drawnOnes(); const near = all.filter((r) => r.seen); const wide = (r) => r.cur.size * r.s[3];
    const list = all.filter((r) => r.title || (r.seen && wide(r) > 42)); if (!list.length) return;
    flat(); ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.font = `500 13px ${TEXT_FONT}`; ctx.lineWidth = 5; ctx.lineJoin = 'round';
    for (const rec of list.sort((a, b) => (b.title || 0) - (a.title || 0) || b.a.rating - a.a.rating)) {
      const s = rec.s; const r = wide(rec); const step = Math.round(r / 12);
      if (!rec.short || rec.shortFor !== step) { let t = rec.a.title; while (t.length > 4 && ctx.measureText(t).width > r * 2.1) t = `${t.replace(/…$/, '').slice(0, -1).trimEnd()}…`; rec.short = t; rec.shortFor = step; }
      const ty = s[1] + r * Math.sin(cam.el) + 4;
      const ok = r > 42 && rec.seen && rec.w.dim < 0.3 && visible(rec) && !rec.gone
        && !near.some((o) => o !== rec && !o.gone && Math.abs(o.s[0] - s[0]) < wide(o) + 22 && Math.abs(o.s[1] - ty - 8) < wide(o) * Math.sin(cam.el) + 5)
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

  /** Whether a record is where the route starts or ends: those get their titles first. */
  const ends = (rec) => Number(Boolean(way && way.ids) && (rec.a.id === way.ids[0] || rec.a.id === way.ids[way.ids.length - 1]));
  /**
   * Draw everything but the stage as it is now. `shown`: how far the names have
   * faded in. `amt`: how much of the map there is to see (none behind a list).
   */
  function render(dt, shown, amt = 1) {
    const people = card ? [] : systems.filter((w) => w.amt > 0.01); const round = people.length ? [...wells, ...people] : wells;
    aim(); Space.draw({ clock, whole, share: quality * (narrow() ? 0.4 : 1), shine: amt });
    if (card) { flat(); if (Space.drawn) ctx.drawImage(sheet, 0, 0, size.w, size.h); else { ctx.fillStyle = '#0d0d0d'; ctx.fillRect(0, 0, size.w, size.h); } } else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); }
    if (amt < 0.01 && floorAmt < 0.01 && !trip) return;
    posture(performance.now()); if (!card) drawFloor(floorAmt);
    const map = at() === 'map'; const low = clamp((0.8 - cam.el) / 0.2, 0, 1) * (map ? stageAmt : 1); const lead = map && !opened && !held ? hoverWell || focus : null;
    if (!Space.drawn) for (const w of wells) drawOrbits(w, 0.16 * (1 - w.dim) * amt);
    if (lead && !tween && !trip) drawOrbits(lead, 0.5);
    if (low < 1 && amt > 0.01) for (const w of wells) letter(w, (0.95 - w.dim * 0.65) * shown * amt * (1 - low) * (held && held.w ? 0.5 * (1 - (w.open || 0)) : 1));
    for (const w of people) letter(w, (0.95 - w.dim * 0.65) * w.amt * amt);
    const near = staged();
    const things = [...round.map((w) => ({ w, d: project(w.cur.x, w.cur.y, 0)[2] })), ...(card ? records : drawnOnes()).filter((r) => (at() === 'taste' ? r.pose.alpha > 0.01 : r.seen || trip) && r !== near && !(slots.has(r.a.id) && !trip)).map((r) => ({ r, d: r.pose.depth }))].sort((a, b) => b.d - a.d);
    const asked = map && !trip && !opened && !held ? picked || hover : null; if (opened) drawPulls(opened, stageAmt * amt);
    if (asked && !asked.w.friend) drawPulls(asked); if (map && !card && !trip && !opened && !held && !picked && way && way.ids) drawWay();
    const small = []; for (const t of things) { const l = t.r && t.r.pose.sq <= 0.02 && looks(t.r); if (l && !l.star) small.push([t.r.a, l.px]); }
    if (prints.ahead(small, card ? Infinity : 6)) setTimeout(wake);
    for (const t of things) if (t.w) { drawBody(t.w, amt * (t.w.friend ? t.w.amt : 1)); if (t.w.live) drawMoon(t.w, amt * t.w.amt); } else if (t.r !== asked) drawRecord(t.r);
    if (guest && guest !== near && trip) drawRecord(guest);
    if (asked) drawRecord(asked);
    // Names on the horizon keep clear of Home's words.
    boxes = low ? [...(opened ? [caption] : $('view-home').querySelectorAll('.now-col, .home-side'))].map((el) => { const b = el.getBoundingClientRect(); return [b.left - corner.x - 24, b.top - corner.y, b.right - corner.x + 24, b.bottom - corner.y]; }) : [];
    if (low) for (const w of wells) letterLow(w, (hoverWell === w ? 1 : 0.62) * amt * low);
    if (map && !card) for (const w of wells) drawThrow(w);
    if (lead && !tween && !trip) { if (lead.friend) drawTop(lead, lead.amt); drawScores(lead); }
    const some = few();
    if (some) for (const r of records.filter((o) => some.has(o.a.id)).sort((p, q) => (found ? 0 : ends(q) - ends(p)) || q.a.rating - p.a.rating)) drawTitle(r, 1);
    else if (map && !tween && !card && !trip && !opened && !held && !found && !(way && way.ids)) drawTitles(dt);
    drawSparks(dt);
  }

  // ---- The stage: a record up close, with its songs around it -----------------
  // It stands in front of the map, and bends space like anything else with weight.
  const SR = 6; const FIRST = 1.52; const LAST = 2.9; const RIM = 3.24; // its radius in space, and how far out its songs circle, in records
  const stage = { name: '', x: 0, y: -36, D: 6.5, s: SR * 2, b: SR * 0.9, R: SR * 2.6, m: 0.5, dim: 0, lit: 0, quiet: 0, cur: { x: 0, y: -36, D: 0, s: SR * 2, b: SR * 0.9, R: SR * 2.6 } };
  let show = null;  // what's on it: see onStage
  let homely = null; // what Home put on it, kept while an opened album has its place
  let opened = null; // the album whose panel is open, when it's up close beside it
  let guest = null; // the record on it, when it isn't one of yours
  let place0 = null; // the part of the page it fills
  let stageAmt = 0;
  /** The record on the stage now. */
  const staged = () => (card ? null : opened || (here === 'home' && show && show.album ? records.find((r) => r.a.id === show.album.id) || guest : null));
  /** The room there is for it: what the album panel leaves, or what Home does. */
  function stageRoom() {
    if (opened) { const w = size.w - $('drawer').offsetWidth; return { cx: w / 2, cy: size.h * 0.6, w: Math.min(w * 0.86, size.h * 1.12) }; }
    const b = place0 && place0.getBoundingClientRect(); const o = layer.getBoundingClientRect(); return b && b.width ? { cx: b.left - o.left + b.width / 2, cy: b.top - o.top + b.height / 2, w: b.width } : { cx: size.w / 2, cy: size.h / 2, w: Math.min(size.w, size.h) * 0.8 };
  }
  /** How far down its first orbit lies once it has bent the space around it. The record sits level with that. */
  function stageDepth(r = SR * FIRST) { let z = 0; const x = stage.x + r; for (const w of [...wells, stage]) { const k = 1 + ((x - w.x) ** 2 + (stage.y - w.y) ** 2) / (w.s * w.s); z -= w.D / Math.sqrt(k * Math.sqrt(k)); } return z; }
  let room = '';
  function stageCam() {
    const s = stageRoom(); const f = 1.3; const el = 0.48; const dist = (f * size.h * SR * RIM) / (s.w / 2); const k = (f * size.h) / dist; room = JSON.stringify(s);
    // The record sits off to one side; the map behind it stays more or less in the middle of the page.
    const behind = dist * Math.cos(el) - stage.y;
    stage.x = ((opened ? 0.35 : size.w > 1000 ? 0.8 : 0.1) * (s.cx - size.w / 2) * Math.hypot(behind, dist * Math.sin(el))) / (f * size.h);
    return { x: stage.x, y: stage.y, az: 0, el, f, dist, sx: s.cx - size.w / 2, sy: s.cy - size.h / 2 + stageDepth() * Math.cos(el) * k, bend: 1, ink: 1, near: 0.2 };
  }
  function stagePose(p) {
    const s = project(stage.cur.x, stage.cur.y, heightAt(stage.cur.x + SR * FIRST, stage.cur.y)); const k = SR * s[3];
    return Object.assign(p, { x: s[0], y: s[1], a: k, b: 0, c: 0, d: k * 0.95, k, sq: 0, alpha: show && show.lit ? 1 : 0.45, depth: s[2] });
  }
  const N = 144; let rings = []; const START = Math.PI / 2; // a song starts behind the record and comes round
  const ringAt = (t) => SR * lerp(FIRST, LAST, t);
  function ringPoints(r) { const z = heightAt(stage.cur.x + r, stage.cur.y); return Array.from({ length: N + 1 }, (_, n) => { const a = START - (n / N) * TAU; return project(stage.cur.x + Math.cos(a) * r, stage.cur.y + Math.sin(a) * r, z); }); }
  const alongRing = (pts, p) => { const n = clamp(p, 0, 1) * N; const i = Math.min(N - 1, Math.floor(n)); return [0, 1].map((k) => lerp(pts[i][k], pts[i + 1][k], n - i)); };
  /** The songs' orbits: the far half goes behind the record, the near half in front of it. */
  function drawRings(front) {
    if (stageAmt < 0.02 || !show) return;
    flat(); const from = front ? N / 4 : (-N / 4); const amt = stageAmt * (show.held ? 0.3 : 1);
    const run = (pts, n0, n1) => { ctx.beginPath(); for (let n = n0; n <= n1; n++) { const p = pts[((n % N) + N) % N]; if (n === n0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); } };
    const line = (pts, alpha, wide, dash) => { ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.lineWidth = wide; ctx.setLineDash(dash ? [2, 6] : []); run(pts, from, from + N / 2); ctx.stroke(); ctx.setLineDash([]); };
    show.rings.forEach((o, i) => {
      const on = i === show.shown && i !== show.at; const dim = show.lit ? 1 : 0.6;
      line(rings[i], (on ? 0.85 : i === show.at ? 0.34 : 0.16 + o.heat * 0.36) * amt * dim, on ? 1.5 : 1, !o.scored);
    });
    if (show.at !== null) {
      const pts = rings[show.at]; if (show.at === -1) line(pts, 0.34 * amt, 1, false);
      const p = clamp(show.progress(), 0, 1); const end = p * N; ctx.strokeStyle = `rgba(255,255,255,${amt})`; ctx.lineWidth = 1.7;
      for (const [n0, n1] of front ? [[N / 4, Math.min(end, (3 * N) / 4)]] : [[0, Math.min(end, N / 4)], [(3 * N) / 4, end]]) if (n1 > n0) { const m = alongRing(pts, n1 / N); run(pts, n0, Math.floor(n1)); ctx.lineTo(m[0], m[1]); ctx.stroke(); }
      if ((end >= N / 4 && end <= (3 * N) / 4) === front) { const m = alongRing(pts, p); ctx.fillStyle = `rgba(255,255,255,${amt})`; ctx.beginPath(); ctx.arc(m[0], m[1], show.grabbed ? 7.5 : 5.5, 0, TAU); ctx.fill(); }
    }
    // Where a record you're holding can go: on the record to play it now, out to the rim to play it next.
    const rim = show.over === 'next' ? 1 : show.held ? 0.45 : show.queued ? 0.16 : 0; if (rim) line(rings.rim, rim * stageAmt, show.over === 'next' ? 1.7 : 1, show.over !== 'next');
    if (show.held && (show.over === 'now' || !show.album)) line(rings.well, (show.over === 'now' ? 1 : 0.45) * stageAmt, 1.6, show.over !== 'now');
  }
  function drawStage() {
    if (stageAmt < 0.02 || !show) return;
    rings = show.rings.map((o) => ringPoints(ringAt(o.t))); rings[-1] = ringPoints(SR * 1.3); rings.rim = ringPoints(SR * RIM); rings.well = ringPoints(SR * 1.24);
    if (!show.album && !show.rings.length) for (const t of [-0.25, 0.4, 1]) { const o = { t }; const pts = ringPoints(ringAt(o.t)); flat(); ctx.strokeStyle = `rgba(255,255,255,${0.34 * stageAmt})`; ctx.lineWidth = 1; ctx.setLineDash([2, 6]); ctx.beginPath(); pts.forEach((p, n) => (n ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); ctx.setLineDash([]); }
    const rec = staged(); drawRings(false); if (rec && rec.pose) drawRecord(rec); drawRings(true);
  }

  // ---- Taste: the same records, stacked ------------------------------------------
  // Taste says which records go together (taste.js); this finds each its place. The
  // stacks stand on the space seen edge on, which sags under them.
  const FLOOR = 118; const DIP = 30; const STEPS = 160; // the room under the floor, for its lines and the names; how deep the heaviest stack sinks; how finely the floor is drawn
  let pile = null; // { el, x, y (its corner), w, h, spots: album id -> { x, y, r }, floor, dips, line, them }
  let floorAmt = 0; const sag = new Float32Array(STEPS + 1); // how much of the floor there is to see, and how it lies now
  const spotOf = (rec) => (pile && rec.a.owner === 'me' ? pile.spots.get(rec.a.id) : null);
  function findPile() { const b = pile && pile.el.getBoundingClientRect(); if (b && b.width) { pile.x = b.left - corner.x; pile.y = b.top - corner.y; } }
  /** Stack albums in columns: `columns` is a list of ids each, lowest first. Answers where each column is ({ x, wide }, from the corner of `el`) and the floor's height. `atLeast`: leave room for a stack this tall. */
  function stack(el, columns, atLeast = 0) {
    const w = el.clientWidth; const hgt = el.clientHeight; const n = columns.length || 1; const wide = Math.min(w / n, 150); const left = (w - wide * n) / 2;
    const most = Math.max(1, atLeast, ...columns.map((c) => c.length)); const floor = hgt - FLOOR; const spots = new Map(); let t = 0; let across = 1;
    for (let m = 1; m <= 16; m++) { const v = Math.min((wide * 0.9) / m, (floor - 4) / Math.ceil(most / m), 72); if (v > t) { t = v; across = m; } } // records as big as will fit
    const cols = columns.map((ids, i) => {
      const x = left + (i + 0.5) * wide; const dip = ids.length ? DIP * (ids.length / most) ** 0.8 : 0;
      ids.forEach((id, j) => { const row = Math.floor(j / across); const beside = Math.min(across, ids.length - row * across); spots.set(id, { x: x + ((j % across) - (beside - 1) / 2) * t, y: floor + dip - (row + 0.5) * t, r: t * 0.47 }); });
      return { x, wide, dip };
    });
    const dips = Float32Array.from({ length: STEPS + 1 }, (_, i) => cols.reduce((s, c) => s + c.dip * Math.exp(-((((i / STEPS) * w - c.x) / (wide * 0.46)) ** 2)), 0));
    pile = { x: 0, y: 0, el, w, h: hgt, spots, floor, dips, cols, line: null, them: null }; wake();
    return { floor, cols };
  }
  /** Your scores across against someone else's going up. `cells`: { mine, theirs, ids }; `them`: { name, of: album id -> their album }. Answers the plane's corner and the size of one score. */
  function plane(el, cells, them) {
    const w = el.clientWidth; const hgt = el.clientHeight; const side = Math.min(w, hgt); const cell = side / 11; const x0 = (w - side) / 2 + cell; const y0 = hgt - (hgt - side) / 2 - cell; const spots = new Map();
    for (const { mine, theirs, ids } of cells) {
      const per = Math.ceil(Math.sqrt(ids.length)); const rows = Math.ceil(ids.length / per); const r = Math.min(cell * 0.44, (cell * 0.94) / per / 2);
      ids.forEach((id, i) => spots.set(id, { x: x0 + (mine - 0.5) * cell + ((i % per) - (per - 1) / 2) * r * 2, y: y0 - (theirs - 0.5) * cell + (Math.floor(i / per) - (rows - 1) / 2) * r * 2, r: r * 0.94 }));
    }
    pile = { x: 0, y: 0, el, w, h: hgt, spots, floor: 0, dips: null, line: [x0, y0, x0 + cell * 10, y0 - cell * 10], them }; wake();
    return { x0, y0, cell };
  }
  function drawFloor(amt) {
    if (amt < 0.01 || !pile) return;
    flat(); const { x, y, w } = pile;
    if (pile.line) { const [x0, y0, x1, y1] = pile.line; ctx.strokeStyle = `rgba(255,255,255,${0.34 * amt})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x + x0, y + y0); ctx.lineTo(x + x1, y + y1); ctx.stroke(); return; }
    for (let j = 0; j < 7; j++) {
      ctx.beginPath(); for (let i = 0; i <= STEPS; i++) { const px = x + (i / STEPS) * w; const py = y + pile.floor + sag[i] * (1 - j * 0.1) + 1 + j * 7 + j * j * 0.5; if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
      const g = ctx.createLinearGradient(x, 0, x + w, 0); const o = amt * (j ? 0.34 - j * 0.045 : 0.85);
      g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.06, `rgba(255,255,255,${o})`); g.addColorStop(0.94, `rgba(255,255,255,${o})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.strokeStyle = g; ctx.lineWidth = j ? 1 : 1.4; ctx.stroke();
    }
  }
  /** Which stack this is over, counted from the left. */
  function columnAt(cx) { const x = toLayer(cx, 0)[0] - pile.x; return pile.cols ? pile.cols.findIndex((c) => Math.abs(c.x - x) <= c.wide / 2) : -1; }
  /** The album stacked at this point of the window, by id. */
  function pileAt(cx, cy) {
    if (here !== 'taste' || !pile) return null;
    const [x, y] = toLayer(cx, cy); let best = null; let near = Infinity;
    for (const r of records) { const s = spotOf(r); if (!s) continue; const d = Math.hypot(pile.x + s.x - x, pile.y + s.y - y); if (d < Math.max(s.r, 9) && d < near) { near = d; best = r; } }
    return best && best.a.id;
  }
  /** The album next to this one in the stacks, going this way (one of dx, dy is 1 or -1). */
  function pileBeside(id, dx, dy) {
    const from = pile && pile.spots.get(id); if (!from) return null;
    let best = null; let near = Infinity;
    for (const [other, s] of pile.spots) { const x = s.x - from.x; const y = s.y - from.y; const along = x * dx + y * dy; if (other === id || along < from.r * 0.7) continue; const d = along + 2.5 * Math.abs(x * dy + y * dx); if (d < near) { near = d; best = other; } }
    return best;
  }
  /** Bring one stacked album forward and say what it is, or none. */
  function look(id) {
    const rec = id ? records.find((r) => r.a.id === id && spotOf(r)) || null : null; const s = rec && spotOf(rec);
    if (rec !== hover) { hover = rec; wake(); }
    if (s) { findPile(); showTooltip(rec, pile.x + s.x + s.r * 0.6, pile.y + s.y + s.r * 0.6); } else tooltip.hidden = true;
  }

  // ---- From one section to the next -------------------------------------------
  let trip = null; // records on their way from the pose they had (`left`) to the one they should have: { t0, ms, tail }
  let slots = new Map(); let rects = new Map(); let corner = { x: 0, y: 0 }; // the covers on the page that records land in, by album; and where they are
  let kept = null; // where you'd moved the map to when you left it
  let lift = 0; // how far the space is scrolled up with Home or Taste
  /** Every record there is to draw. */
  const everyone = () => (guest ? [...drawnOnes(), guest] : drawnOnes());
  /** Yours, and those circling anyone in sight (or up close). */
  const drawnOnes = () => { const more0 = crowd.filter((r) => r.w.amt > 0.01 || r === opened); return more0.length ? [...records, ...more0] : records; };
  function findSlots() {
    slots = new Map(); rects = new Map(); if (opened || (here !== 'home' && here !== 'library')) return;
    for (const el of $(`view-${here}`).querySelectorAll('[data-slot]')) if (!slots.has(el.dataset.slot)) slots.set(el.dataset.slot, el);
    // These covers stay out of sight until their records have landed on them.
    const near = staged(); const known = new Set(records.filter((r) => r !== near).map((r) => r.a.id)); for (const [id, el] of slots) el.toggleAttribute('data-coming', known.has(id));
  }
  /** Work out where every record is now. */
  function posture(now) {
    rects.clear(); const b = layer.getBoundingClientRect(); corner = { x: b.left, y: b.top }; findPile();
    if (trip && slots.size && ![...slots.values()][0].isConnected) findSlots(); // the page redrew its covers meanwhile
    let flying = false;
    for (const r of everyone()) {
      if (!trip || !r.left) { r.pose = poseOf(r, r.pose || blank()); continue; }
      const t = trip.ms ? clamp((now - trip.t0 - r.wait) / (trip.ms - trip.tail), 0, 1) : 1; const e = 1 - (1 - t) ** 3.4; if (t < 1) flying = true;
      const to = poseOf(r); const p = r.pose; for (const k of POSE) p[k] = lerp(r.left[k], to[k], e); p.depth = to.depth;
    }
    if (trip && !flying) trip.done = true;
  }
  /** Note where every record is, let the page change, and send each record from there to its new place. `spread`: how long after the first the last one sets off. */
  let changing = false;
  function rearrange(change, ms = 620, spread = 150) {
    if (changing) { change(); return; } // part of a bigger change
    const move = here && size.w && records.length && !still.matches && !document.hidden;
    if (move) { aim(); if (!trip) findSlots(); posture(performance.now()); for (const r of everyone()) r.left = { ...r.pose }; }
    const was = lift; changing = true; try { change(); } finally { changing = false; } setLift();
    if (!move) { land(); return; }
    // The space scrolls with Home and Taste, and starts from the top everywhere else: what was drawn stays put on the screen.
    cam.sy += was - lift; if (pile) pile.y += was - lift; for (const r of everyone()) if (r.left) r.left.y += was - lift;
    findSlots(); const tail = Math.min(spread, ms * 0.24); const n = records.length + crowd.length;
    [...records, ...crowd].forEach((r, i) => { r.wait = r === staged() ? 0 : (0.55 * (i / n) + 0.45 * seedOf(r.a.key)) * tail; }); if (guest) guest.wait = 0;
    trip = { t0: performance.now(), ms, tail }; document.body.dataset.flying = ''; wake();
  }
  /** The records are where they belong: the page's own covers take over from here. */
  function land() { trip = null; delete document.body.dataset.flying; for (const r of [...records, ...crowd]) r.left = null; if (guest) guest.left = null; }
  /** Home's and Taste's pages scroll, and the space with them. */
  function setLift() { const to = (here === 'home' && !opened) || here === 'taste' ? $(`view-${here}`).scrollTop : 0; if (to === lift) return; lift = to; layer.style.transform = to ? `translateY(${-to}px)` : ''; }
  /** Show another section: `swap` changes the page. */
  function go(name, swap) {
    if (name === here) { swap(); return; }
    touched = performance.now();
    if (here === 'map') { kept = opened ? back && back.view : roaming ? { ...goal } : null; unhover(); }
    const first = !here;
    rearrange(() => {
      here = name; hover = null; hoverWell = null; canvas.tabIndex = name === 'map' ? 0 : -1; canvas.setAttribute('aria-hidden', String(name !== 'map'));
      if (name !== 'map') { picked = null; tooltip.hidden = true; canvas.blur(); } back = null;
      lower(); if (name === 'home' && homely) show = homely;
      swap(); measure(); follow();
    });
    reframe(first ? 0 : 640, inOut); if (first) { flight = null; Object.assign(cam, goal); stage.cur.x = stage.x; stage.cur.y = stage.y; }
    wake();
  }
  /**
   * What Home has up close. album: { id, title, image } or null. lit: whether
   * it's on, rather than waiting there. turning: whether it's playing. rings:
   * a song each, { t (0 the nearest orbit, 1 the farthest), heat, scored }. at:
   * the ring playing (-1: a song that isn't on the album, null: none). shown:
   * the ring being looked at. progress(): how far through the song, 0 to 1.
   * queued, held, over, grabbed: what's waiting on the rim, and what the pointer is doing.
   */
  function onStage(next, el) {
    place0 = el; const id = next.album && next.album.id; const changed = here === 'home' && !opened && show && id !== (show.album && show.album.id);
    const set = () => {
      homely = next; if (!opened && (here === 'home' || stageAmt < 0.02)) show = next; const mine = !next.album || records.some((r) => r.a.id === id);
      if (mine) { if (!trip) guest = null; } else guest = { ...(guest && guest.a.id === id ? guest : { left: null, pose: blank(), wait: 0 }), a: { ...next.album, key: id, owner: 'me', rating: next.album.rating || 0, genres: [], src: next.album } };
    };
    if (changed) rearrange(set); else set();
    wake();
  }

  // ---- The loop -------------------------------------------------------------
  let raf = 0; let lastT = 0; let moon = -1; let turn = 0; let slow = 0.016; let tween = null; let mover = null;
  let bodyAmt = 0; // how much of the map there is to see: all of it on the map and on Home's horizon, none behind the other sections
  let stale = true; // something behind the stage changed, so it all has to be drawn again
  const behind = document.createElement('canvas'); // what's behind the stage, kept while only the record turns
  const again = () => { if (!raf) raf = requestAnimationFrame(frame); };
  function wake() { stale = true; again(); }
  // On a phone or a tablet the space rests: it slows to a stop a moment after you last touched it, and draws nothing until you do again or something changes.
  let touched = 0; let drift = 1; // when that was, and how much of its own motion it has left
  const fingersOnly = window.matchMedia('(hover: none)'); const mobile = () => narrow() || fingersOnly.matches;
  const rests = () => mobile() && performance.now() - touched > 1200;
  const touch = () => { touched = performance.now(); again(); };
  for (const type of ['pointerdown', 'pointermove']) document.addEventListener(type, () => { if (mobile()) touch(); }, { passive: true });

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
      wells.forEach((w, i) => { const e = at(tween.opening ? i * 45 : 0); for (const k of ['x', 'y', 'D', 's', 'b', 'R']) w.cur[k] = lerp(w.from[k], k === 'D' ? depthOf(w) : w[k], e); });
      for (const r of records) { const e = at(r.delay); const o = orbitOf(r); r.cur.r = lerp(r.from.r, o.r, e); r.cur.th = r.from.th + r.turn * e; r.cur.size = lerp(r.from.size, o.size, e); r.cur.alpha = lerp(r.from.alpha, 1, Math.min(1, e * 1.4)); }
      if (done) tween = null;
    }
    if (flight) {
      const t = flight.ms ? clamp((now - flight.t0) / flight.ms, 0, 1) : 1; const e = flight.ease(t); const f = flight.from;
      for (const k of ['x', 'y', 'az', 'el', 'sx', 'sy', 'f', 'bend', 'ink', 'near']) cam[k] = lerp(f[k], goal[k], e);
      cam.dist = Math.exp(lerp(Math.log(f.dist), Math.log(goal.dist), e));
      if (t >= 1) { flight = null; if (held) Drag.recheck(); } // the rings moved under the record you're holding
    }
  }
  function frame(now) {
    raf = 0;
    if (!here || !size.w) return;
    const dt = Math.min(0.05, (now - lastT) / 1000 || 0); lastT = now; const map = here === 'map'; const home = here === 'home'; const near = home || Boolean(opened); // something's up close
    step(now);
    let fading = false;
    /** Move a number toward where it should be. */
    const ease = (v, to, rate) => { if (v === to) return v; if (still.matches || Math.abs(to - v) < 0.003) return to; fading = true; return v + (to - v) * (1 - Math.exp(-dt * rate)); };
    if (shifting && !tween) { // to an earlier date, or back to today
      const busy = fading; fading = false;
      for (const w of wells) w.cur.D = ease(w.cur.D, depthOf(w), 7);
      for (const r of records) { const o = orbitOf(r); r.vis = ease(r.vis ?? 1, r.gone ? 0 : 1, 7); r.cur.r = ease(r.cur.r, o.r, 7); r.cur.size = ease(r.cur.size, o.size, 7); }
      stale = true; shifting = fading; fading = busy || fading;
    }
    if (way && way.ids && map && drawn(now) < 1) fading = true;
    bodyAmt = ease(bodyAmt, map || home ? 1 : 0, 8); stageAmt = ease(stageAmt, near ? 1 : 0, near ? 5.5 : 10);
    floorAmt = ease(floorAmt, here === 'taste' && pile ? 1 : 0, 7); if (pile && pile.dips) for (let i = 0; i <= STEPS; i++) sag[i] = ease(sag[i], pile.dips[i], 8);
    const up = near && Boolean(show && (show.album || show.rings.length)); stage.cur.D = ease(stage.cur.D, near ? (up ? stage.D : stage.D * 0.6) : 0, 6);
    if (near) { stage.cur.x = ease(stage.cur.x, stage.x, 9); stage.cur.y = ease(stage.cur.y, stage.y, 9); }
    const own = !still.matches && ((motion && map && !opened && !held && wells.length > 0) || (near && Boolean(show && show.turning))); // it has something that keeps moving by itself
    if (!mobile()) drift = 1; else if (own) drift = ease(drift, rests() ? 0 : 1, 3);
    if (motion && map && !opened && !held) {
      clock += dt * 0.5 * drift;
      if (playing && media.playing) { moon += dt * 0.5 * drift; turn += dt * 0.35 * drift; }
      // Every genre turns, lighter ones faster. The one under your pointer, or holding the album you've opened, waits for you.
      for (const w of systems) w.spin = 0.07 * Math.sin(clock * 0.16 + w.x); // people only sway: their genres keep their sides
      for (const w of wells) { const want = (hover && hover.w === w) || (picked && picked.w === w) ? 0 : 0.014 - 0.006 * w.m; w.rate = lerp(w.rate || 0, want, Math.min(1, dt * 6)); w.spin += w.rate * dt * drift; }
      // On a slow machine, thin the dust until it keeps up, then draw the sheet a little softer.
      slow = lerp(slow, dt, 0.03);
      if (slow > 0.033) { slow = 0.016; if (quality > 0.2) quality *= 0.6; else if (!soft && size.dpr > 1) { soft = true; measure(); } }
    }
    const turning = near && Boolean(show && show.turning) && !still.matches && drift > 0; if (turning) turn += dt * 0.6 * drift;
    Space.passWaves(dt);
    if (!map && !home) mover = null; // its orbit isn't in sight
    if (mover && mover === opened) { if (motion) Space.wave(stage.cur.x, stage.cur.y, 0.35); mover = null; } // it stays up close: space ripples around it
    if (mover) {
      const [x, y] = mover.at || [0, 0];
      if (tween) { if (!trip) spark(x, y, 1, 1.4); } else { spark(x, y, 8 + 2 * mover.a.rating, 6); if (motion) Space.wave(x, y, 0.3); mover.w.flare = 1; mover = null; }
    }
    const lead = map && !opened && !held ? hoverWell || focus : null; const about = hover ? hover.w : lead;
    for (const w of systems) { // they're there once you're out where they are
      w.amt = ease(w.amt, map && out && !opened && !held && !past && !way && w.id !== compareId ? 1 : 0, w.id === compareId ? 14 : 6);
      w.cur.x = ease(w.cur.x, w.x, 7); w.cur.y = ease(w.cur.y, w.y, 7); w.cur.D = w.D * w.amt;
    }
    if (systems.length) Space.bodies = [...wells, ...systems.filter((w) => w.amt > 0.01), stage];
    for (const w of [...wells, ...systems]) {
      w.flare = Math.max(0, (w.flare || 0) - dt * 0.9); if (w.flare) fading = true;
      w.lit = lerp(w.lit || 0, w === about && !picked ? 1 : 0, Math.min(1, dt * 4)); // the streams of the genre you're looking at
      w.quiet = held && held.w === w ? 0.8 : w === lead && !tween ? 0.55 : 0; // its orbits are drawn, so its contours step back
      w.open = ease(w.open || 0, held && held.w === w && !held.at ? 1 : 0, 9);
      const want = (lead && w !== lead && !picked) || (held && held.w && held.w !== w) || (found && !opened && map && !w.list.some((r) => found.has(r.a.id))) || (past && !w.loved) || (way && way.ids && map && !opened && !picked && !found && !w.list.some((r) => way.on.has(r.a.id))) ? (w === lead ? 0 : 0.72) : 0; const d = want - w.dim;
      if (Math.abs(d) > 0.005) { w.dim += d * Math.min(1, dt * 12 + 0.02); fading = true; } else w.dim = want;
    }
    const moving = Boolean(trip || tween || flight || fading || sparks.length || Space.rippling);
    if (stale || moving || !near) {
      stale = false; render(dt, tween && tween.opening ? clamp((now - tween.t0 - 500) / 700, 0, 1) : 1, bodyAmt);
      if (near && !moving && turning) { behind.width = canvas.width; behind.height = canvas.height; behind.getContext('2d').drawImage(canvas, 0, 0); }
      else behind.width = 0;
    } else if (!behind.width) { render(dt, 1, bodyAmt); behind.width = canvas.width; behind.height = canvas.height; behind.getContext('2d').drawImage(canvas, 0, 0); } else { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height); ctx.drawImage(behind, 0, 0); } // only the record turned
    drawStage();
    if (trip && trip.done) { land(); findSlots(); if (show && show.album && records.some((r) => r.a.id === show.album.id)) guest = null; wake(); }
    if (records.some((r) => r.title > 0 && r.title < 1) || crowd.some((r) => r.title > 0 && r.title < 1 && r.w.amt > 0.01)) fading = true;
    if (document.hidden || 'lyrics' in document.body.dataset || 'voyage' in document.body.dataset) return; // or the lyrics or a flight are over it
    if (moving || fading || trip || turning || (map && motion && drift > 0 && !opened && !held && wells.length)) again();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { slow = 0.016; wake(); } });
  for (const over of ['eclipse:lyrics', 'eclipse:voyage']) document.addEventListener(over, () => { slow = 0.016; wake(); });

  // ---- Words ----------------------------------------------------------------
  /** Albums most alike in genre, by other artists. */
  function closest(rec) {
    const a = rec.a; const long = (b) => Math.hypot(...b.genres.map((g) => g.w)) || 1;
    const like = (b) => a.genres.reduce((s, g) => { const o = b.genres.find((x) => x.name === g.name); return o ? s + g.w * o.w : s; }, 0) / (long(a) * long(b));
    return records.filter((r) => r !== rec && r.a.artist !== a.artist && r.a.genres.length).map((r) => ({ r, s: like(r.a) })).filter((x) => x.s > 0.2)
      .sort((p, q) => q.s - p.s || q.r.a.rating - p.r.a.rating).slice(0, 5).map((x) => x.r);
  }
  function captionParts() {
    const w = hoverWell || focus; const say = (title, text, ...more) => [title && h('h2', { text: title }), h('p', { text }), ...more];
    if (picked) {
      const a = picked.a; const total = a.genres.reduce((s, g) => s + g.w, 0) || 1; const near = closest(picked);
      const pulls = [...a.genres].sort((p, q) => q.w - p.w).slice(0, 4).map((g) => `${genreName(g.name)} ${Math.round((g.w / total) * 100)}%`);
      return say(null, pulls.length ? `Pulled by ${listed(pulls)}.` : 'No genres yet, so nothing pulls on it. Add some in its panel.',
        near.length > 0 && h('div', { class: 'map-near' }, h('span', { text: 'Closest in genre' }),
          h('div', {}, near.map((r) => h('button', { 'aria-label': `${r.a.title} by ${r.a.artist}`, title: `${r.a.title}, ${r.a.artist}`, onclick: () => pick(r) }, cover(r.a, 'cover-sm'))))));
    }
    const told = Routes.words() || Rewind.words(); if (told) return told;
    if (found && !hoverWell) {
      const best = records.filter((r) => found.has(r.a.id)).map((r) => r.w); const n = best.length; // one that was found may have left your library since
      const top = [...new Set(best)].map((o) => ({ o, n: best.filter((x) => x === o).length })).sort((p, q) => q.n - p.n);
      return say(n ? `${plural(n, 'album')} for “${asking}”` : `Nothing of yours matches “${asking}”`,
        n ? `${top[0].o.bare || top[0].n * 2 <= n ? '' : `${n === 1 ? 'It’s' : n === top[0].n ? `${n === 2 ? 'Both' : 'All'} are` : 'Most are'} in ${genreName(top[0].o.name)}. `}Press Enter to see ${n === 1 ? 'it' : 'them'} in the Library, with albums you don’t have yet.` : 'Press Enter to look for it on MusicBrainz.',
        h('div', { class: 'map-find' }, h('button', { class: 'button', onclick: () => App.show('library') }, n ? 'Show in Library' : 'Look it up')));
    }
    if (w && w.friend) return wordsOn(w, say);
    if (out && !w && systems.length) return wordsOut(say);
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
      const match = Friends.match(prof);
      return say(both.length && !meet.o.bare ? `You and ${prof.name} meet in ${genreName(meet.o.name)}` : `You and ${prof.name}`,
        `${match === null ? '' : `${match}% genre match. `}${both.length ? `${plural(both.length, 'album')} in common, ringed in white.` : 'No albums in common yet.'}${theirs ? ` ${theirs.toLocaleString()} faint ${theirs === 1 ? 'one is' : 'ones are'} only in their library.` : ''}`,
        h('div', { class: 'map-row' },
          both.some((r) => r.a.rating && r.a.shared.rating) && h('button', { class: 'button', 'data-fk': 'scores', onclick: () => { App.compareWith = prof.id; App.show('taste'); } }, 'Compare scores'),
          h('button', { class: 'button', 'data-fk': 'back-out', onclick: () => sendBack() }, 'Send back out')));
    }
    const mine = records.filter((r) => r.a.owner === 'me').length;
    return say(`${named[0]} pulls you hardest`, `${named.length > 1 ? `Then ${listed(named.slice(1, 3))}. ` : ''}${plural(mine, 'album')} in orbit.`);
  }
  /** What the map says about one person: hovered, or flown to. */
  function wordsOn(w, say) {
    const p = App.profiles.find((o) => o.id === w.id); if (!p) return []; const names = w.top.slice(0, 3).map((g) => genreName(g.name)); const both = w.shared;
    const facts = [w.match === null ? '' : `${Math.round(w.match * 100)}% genre match.`, w.count ? `${plural(w.count, 'album')}${names.length ? `, mostly ${listed(names)}` : ''}.` : 'No albums yet.', w.count ? (both ? `${plural(both, 'album')} in common${w === focus ? ', ringed in white' : ''}.` : 'Nothing in common yet.') : ''].filter(Boolean).join(' ');
    return say(w.name, facts, Friends.playingLine(p), w === focus && w.count > 0 && h('div', { class: 'map-row' },
      h('button', { class: 'button button-primary', 'data-fk': 'bring', onclick: () => bring(w.id) }, 'Bring closer'),
      h('button', { class: 'button', 'data-fk': 'albums', onclick: () => Friends.browse(w.id) }, w.count > w.list.length ? `All ${w.count.toLocaleString()} albums` : 'List of albums')));
  }
  /** What it says out where everyone is, with a way to each of them. */
  function wordsOut(say) {
    const chip = (p, match, go0) => h('button', { class: 'map-person', 'data-fk': `person-${p.id}`, onclick: go0 }, Friends.face(p, 'friend-face-sm'), h('span', { text: p.name }), p.playing && h('i', { class: 'friend-live', role: 'img', 'aria-label': 'Playing now' }), match !== null && h('span', { class: 'muted', text: `${match}%` }));
    const of = (id) => App.profiles.find((o) => o.id === id); const near = [...systems].sort((a, b) => (b.match || 0) - (a.match || 0)); const pct = (m) => (m === null ? null : Math.round(m * 100));
    return say(systems.length === 1 ? `${systems[0].name} is out here with you` : 'Everyone around you', systems.length === 1 ? 'The better your genres match, the closer they sit.' : 'The closer someone sits, the better your genres match.',
      h('div', { class: 'map-people' }, near.map((w) => of(w.id) && chip(of(w.id), pct(w.match), () => { const now = systems.find((o) => o.id === w.id); if (now) enter(now); })), more.map((o) => of(o.id) && chip(of(o.id), pct(o.match), () => meet(o.id)))));
  }
  const renderCaption = () => {
    const held0 = caption.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    if (wells.length) fill(caption, ...captionParts()); else fill(caption);
    if (held0) { const el = caption.querySelector(`[data-fk="${held0}"]`) || caption.querySelector('.map-row button, .map-people button'); if (el) el.focus({ preventScroll: true }); }
  };

  function showTooltip(rec, sx, sy) {
    const a = rec.a; const mine = a.owner === 'me' ? a : rec.mine || null; const them = rec.w && rec.w.friend ? rec.w : here === 'taste' ? pile.them : friend(); const theirs = here === 'taste' ? them && them.of.get(a.id) : a.owner === 'them' ? a : a.shared;
    const score = (o, none) => (o.rating ? [starRow(o.rating, 'stars-sm'), h('span', { class: 'tip-score', text: formatRating(o.rating) })] : h('span', { class: 'muted', text: none }));
    fill(tooltip,
      h('div', { class: 'tip-head' }, cover(a, 'cover-sm'),
        h('div', { class: 'tip-text' }, h('strong', { text: a.title }), h('span', { text: [a.artist, a.src.year].filter(Boolean).join(', ') }))),
      mine && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: past ? 'Then' : 'You' }), score({ rating: rec.mine ? mine.rating : scoreOf(rec) }, 'Unrated')),
      mine && past && rec.then !== a.rating && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: 'Now' }), score(mine, 'Unrated')),
      theirs && them && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: them.name }),
        score(theirs, theirs.src && theirs.src.plays ? `${theirs.src.plays.toLocaleString()} plays` : 'In their library')),
      h('div', { class: 'tip-genres', text: a.genres.length ? [...a.genres].sort((p, q) => q.w - p.w).slice(0, 3).map((g) => g.name).join(', ') : 'No genres yet' }));
    placeTooltip(sx, sy);
  }
  /** Show the note beside this point of the space. */
  function placeTooltip(sx, sy) {
    tooltip.hidden = false;
    const r = canvas.getBoundingClientRect(); const tw = tooltip.offsetWidth; const th = tooltip.offsetHeight;
    let x = r.left + sx + 16; let y = r.top + sy + 16;
    if (x + tw > window.innerWidth - 8) x = r.left + sx - tw - 16;
    if (y + th > window.innerHeight - 8) y = r.top + sy - th - 16;
    tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // ---- Searching ----------------------------------------------------------------
  let found = null; let asking = ''; let before = null; // the albums that match what's typed in the search box, by id; and how the map was before
  /** Light the albums `ids` and dim the rest, or with no text, put the map back as it was. */
  function find(text, ids) {
    if (!text === !asking) { if (text === asking) return; } else if (text) { before = { view: roaming ? { ...goal } : null, focus, out }; if (!opened && here === 'map') showAll(); }
    const was = before; asking = text; found = text ? new Set(ids) : null;
    if (!text) { before = null; if (was && !opened && here === 'map') { focus = standing(was.focus); out = was.out; if (was.view) { fly(was.view); roaming = true; } else reframe(); } }
    if (here === 'map') renderCaption(); wake();
  }

  // ---- Looking closer ---------------------------------------------------------
  let outside = null; // the record from someone else's library whose panel is open
  /** Open an album's panel; the map follows it (see follow). */
  function pick(rec) {
    if (Routes.picking) { if (rec.a.owner === 'me') Routes.take(rec.a.id); return; }
    if (past) { Rewind.ask(rec.a.id); return; }
    tooltip.hidden = true; outside = rec;
    if (rec.a.owner === 'me') Drawer.open(rec.a.id); else Drawer.openExternal(rec.a.src, rec.w.friend ? rec.w.name : friend().name);
  }
  /** That genre or person, if it's still on the map. */
  const standing = (w) => (wells.includes(w) || systems.includes(w) ? w : null);
  let back = null; // how the map was before an album came up close: { view (where you'd moved it to), focus }
  /** Put what's known of the open album's songs on its rings. */
  function ringUp() {
    const a = opened.a.src; const orbits = Orbits.songs(a, Drawer.plays); const on = opened === playing;
    show = {
      album: { id: opened.a.id }, lit: true, turning: on && Boolean(media.playing), queued: false, grabbed: false, held: false, over: '',
      rings: orbits.map((o) => ({ t: o.t, heat: o.heat, scored: Boolean(o.score) })), at: on ? Orbits.songAt(orbits, a, media) : null, shown: null,
      progress: () => (media.durationMs ? ((media.positionMs || 0) + (media.playing ? Date.now() - (media.receivedAt || Date.now()) : 0)) / media.durationMs : 0),
    };
    show.shown = Drawer.shown; wake();
  }
  /** Nothing's up close any more. */
  function lower() { opened = null; document.body.removeAttribute('data-staged'); $('view-home').inert = false; }
  /** The album panel opened, closed or turned to another album: look at that one. On the map and on Home it comes up close, if the panel leaves it room. */
  function follow() {
    const map = here === 'map'; const open = Drawer.isOpen; if (!map && here !== 'home') return;
    const rec = !open ? null : Drawer.openId ? records.find((r) => r.a.id === Drawer.openId) || null : map && (records.includes(outside) || crowd.includes(outside)) ? outside : null;
    const up = rec && !narrow() && (map || Playback.embedEl.hidden) ? rec : null; // a video playing on Home stays where you can see it
    const left = !opened && 'staged' in document.body.dataset; // what was up close has gone from the library: the section behind it comes back
    if (up === opened && !left && (!map || (rec === picked && open === wrap.hasAttribute('data-panel')))) return;
    const was = opened;
    const turn = () => {
      if (up && !was) back = map ? { view: roaming ? { ...goal } : null, focus } : null;
      if (up) { opened = up; document.body.dataset.staged = ''; $('view-home').inert = !map; ringUp(); } else lower();
      hover = null; hoverWell = null; tooltip.hidden = true;
      if (!map) { if (!up && homely) show = homely; return; }
      wrap.toggleAttribute('data-panel', open); picked = rec; if (picked && !up) focus = picked.w;
      if (was && !up && back) focus = standing(back.focus);
      renderCaption();
    };
    if (up === was) turn(); else rearrange(turn);
    if (was && !up && back && back.view) { fly(back.view, 640, inOut); roaming = true; } else reframe(640, up || was ? inOut : undefined);
    if (up && stageAmt < 0.1) { stage.cur.x = stage.x; stage.cur.y = stage.y; }
    if (!up) back = null;
  }
  document.addEventListener('eclipse:drawer', () => { follow(); if (here === 'taste') wake(); });
  function enter(w) { w.flare = 1; if (Drawer.isOpen) Drawer.close(); focus = w; out = Boolean(w.friend); hoverWell = null; roaming = false; reframe(); renderCaption(); }

  // ---- Other people -----------------------------------------------------------
  const ROOM = 8; let company = ''; let outer = 0; // the most who fit around your map; what they were laid out from; how far back all of them fit
  /** Put your friends and imported profiles around your map: the best matches, when there are more than fit. */
  function surround() {
    const sig = JSON.stringify([laidOut, invited, App.profiles.map((p) => [p.id, p.name, p.albums.map((a) => [a.key, a.rating, a.genres.map((g) => [g.name, g.w])])])]);
    if (sig === company) { listen(); return; }
    company = sig; const mine = new Map(App.albums.map((a) => [a.key, a]));
    const all = App.profiles.map((p) => { const m = Friends.match(p); return { id: p.id, name: p.name, albums: p.albums, match: m === null ? null : m / 100, live: Boolean(p.friend) }; })
      .sort((a, b) => Number(b.id === invited) - Number(a.id === invited) || Number(b.live) - Number(a.live) || (b.match || 0) - (a.match || 0));
    more = all.slice(ROOM); const keep = { focus: focus && focus.friend ? focus.id : null, outside: outside && outside.a.id, opened: opened && opened.a.id, picked: picked && picked.a.id };
    const were = new Map(systems.map((w) => [w.id, w])); const old = new Map(crowd.map((r) => [r.a.id, r]));
    systems = Orbits.around(all.slice(0, ROOM).sort((a, b) => (a.id < b.id ? -1 : 1)), wells, { narrow: narrow() }); crowd = systems.flatMap((w) => w.list);
    for (const w of systems) { const o = were.get(w.id); if (o) Object.assign(w, { amt: o.amt, dim: o.dim, spin: o.spin, cur: { ...w.cur, x: o.cur.x, y: o.cur.y } }); w.shared = App.profiles.find((p) => p.id === w.id).albums.filter((a) => mine.has(a.key)).length; }
    for (const r of crowd) {
      const m = mine.get(r.a.key); const o = old.get(r.a.id); r.mine = m || null; r.cur = { ...r.goal, alpha: 1 }; r.pose = o ? o.pose : blank(); r.left = o ? o.left : null; r.wait = o ? o.wait : 0;
      Object.assign(r.a, { title: r.a.src.title || '', artist: r.a.src.artist || '', image: (m && m.image) || r.a.src.image || '' });
    }
    const same = (id) => crowd.find((r) => r.a.id === id); if (keep.focus) focus = systems.find((w) => w.id === keep.focus) || null;
    outside = same(keep.outside) || outside; opened = same(keep.opened) || opened; picked = same(keep.picked) || picked; dropGone(); if (hover && hover.w.friend) { hover = null; tooltip.hidden = true; }
    if (!systems.length) out = false; outer = systems.length && size.w ? frameOn([...wells, ...systems], TILT, 0).dist : 0;
    listen(); renderIndex();
  }
  /** Let go of an album that was in someone's system and isn't any more. */
  function dropGone() { const gone = (r) => Boolean(r && r.w && r.w.friend && !crowd.includes(r)); if (gone(outside)) outside = null; if (gone(opened)) opened = null; if (gone(picked)) picked = null; }
  /** Who has a song on, which can change without anything else about them changing. */
  function listen() { for (const w of systems) { const p = App.profiles.find((o) => o.id === w.id); w.live = Boolean(p && p.playing); w.bright = w.live ? 9.5 : 5; } }
  /** Put someone's albums among yours: they fly over from their own system. */
  function bring(id) {
    if (Drawer.isOpen) Drawer.close();
    rearrange(() => { compareId = id; focus = null; out = false; roaming = false; update(); }, 700, 170); App.reportView(); renderControls();
  }
  /** Send them back to it, and go and see. */
  function sendBack() {
    const id = compareId; const w = systems.find((o) => o.id === id); if (Drawer.isOpen) Drawer.close();
    rearrange(() => {
      const from = new Map(records.map((r) => [r.a.key, r.pose])); compareId = ''; focus = w || null; out = Boolean(w); roaming = false; update();
      if (w) for (const r of crowd) if (r.w.id === id && from.has(r.a.key)) r.left = { ...from.get(r.a.key) };
    }, 700, 170);
    App.reportView(); if (w) reframe(700); renderCaption(); renderControls();
  }
  /** Go to someone on the map, from any section. */
  function meet(id) {
    if (Drawer.isOpen) Drawer.close(); if (App.active !== 'map') App.show('map'); Rewind.stop(); Routes.stop(); if (compareId === id) return;
    if (!systems.some((w) => w.id === id)) { invited = id; surround(); } const w = systems.find((o) => o.id === id); if (w) enter(w);
  }

  // ---- Pointer and keys -------------------------------------------------------
  let touching = false; // the last press on the map was a finger
  function hit(sx, sy) {
    let best = null; let nearest = Infinity; const flatten = Math.max(0.7, Math.sin(cam.el));
    for (const r of drawnOnes()) {
      if (!r.seen || !r.s || r.gone || !visible(r) || (r.w.friend && r.w.amt < 0.5)) continue;
      const d = Math.hypot(r.s[0] - sx, (r.s[1] - sy) / flatten); const rad = r.cur.size * r.s[3];
      const reach = Math.max(touching ? 20 : 8, rad); // a fingertip is less exact than a pointer
      const score = d <= rad ? r.s[2] - 1e6 : d; // on a record: the one in front. Beside some: the closest
      if (d < reach && score < nearest) { best = r; nearest = score; }
    }
    return best;
  }
  /** Over a black body, or over its name out front. */
  function hitWell(sx, sy) {
    for (const w of [...wells, ...systems]) {
      if (w.friend && w.amt < 0.5) continue;
      const c = w.cur; const s = project(c.x, c.y, heightAt(c.x, c.y)); if (Math.hypot(s[0] - sx, s[1] - sy) < c.b * s[3] * 1.15) return w;
      const [gx, gy] = ground(sx, sy); const p = project(gx, gy, heightAt(gx, gy)); const [x, y] = ground(sx, sy - (p[1] - sy));
      const d = Math.hypot(x - c.x, y - c.y); const off = Math.abs(wrapAngle(Math.atan2(y - c.y, x - c.x) - cam.az + Math.PI / 2)) * d;
      const em = nameSize(w, s[3]); if (d > c.R && d < c.R + em * 1.4 && off < w.name.length * em * 0.27) return w;
    }
    return null;
  }
  const local = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const middle = () => ({ x: size.w / 2 + cam.sx, y: size.h / 2 + cam.sy });
  const moved = () => { flight = null; roaming = true; goal = { ...cam }; tilt = { el: cam.el, az: cam.az }; };
  function slide(from, to) { aim(); const a = ground(from.x, from.y); const b = ground(to.x, to.y); cam.x += a[0] - b[0]; cam.y += a[1] - b[1]; moved(); aim(); nearestGenre(); wake(); }
  function zoomAt(p, f) {
    if (!wells.length) return;
    aim(); const a = ground(p.x, p.y); cam.dist = clamp(cam.dist / f, Math.min(whole * 0.09, 12), Math.max(whole * 1.6, outer * 1.15));
    aim(); const b = ground(p.x, p.y); cam.x += a[0] - b[0]; cam.y += a[1] - b[1]; moved(); aim(); nearestGenre(); wake();
  }
  /** Zoomed in on one genre, the caption talks about that one; zoomed back out, about all of them. Past the edge of your map are the people around it. */
  function nearestGenre() {
    if (picked) return;
    let best = null; const m = middle(); const was = out; const [x, y] = ground(m.x, m.y); const far = (o) => Math.hypot(o.x - x, o.y - y) - o.R;
    if (systems.length && !past && !way) {
      if (cam.dist > whole * 1.18) out = true;
      else if (cam.dist < whole) out = Math.min(...systems.filter((o) => o.id !== compareId).map(far), Infinity) < Math.min(...wells.map(far));
    }
    if (cam.dist < whole * 0.55) { let top = 0; for (const o of out ? whole0() : wells) { if (o.id && o.id === compareId) continue; const d = Math.hypot(o.x - x, o.y - y) - o.R; if (d < top) { top = d; best = o; } } }
    if (best !== focus || out !== was) { focus = best; renderCaption(); if (out !== was) renderControls(); }
  }
  /** Go to a genre on the map, from wherever it was in sight. */
  function visit(w) { const { name } = w; if (Drawer.isOpen) Drawer.close(); App.show('map'); const now = wells.find((o) => o.name === name); if (now) enter(now); }
  function unhover() { Drawer.point(null); tooltip.hidden = true; hover = null; if (hoverWell) { hoverWell = null; renderCaption(); } }

  let drag = null; let pinch = null; const fingers = new Map(); // fingers on the map: one moves it, two pinch it bigger or smaller
  const spread = () => { const [a, b] = [...fingers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    if (!wells.length) return;
    touching = e.pointerType === 'touch';
    if (e.isPrimary) { fingers.clear(); pinch = null; } // the first finger down: any other still counted was lost track of
    fingers.set(e.pointerId, local(e)); canvas.setPointerCapture(e.pointerId);
    if (fingers.size === 2) { pinch = spread(); drag = null; Drag.letGo(); unhover(); return; }
    if (fingers.size > 2) return;
    drag = { ...local(e), last: local(e), turn: e.button === 2 || e.shiftKey, moved: false };
    // One of your records: dragging it (or, under a finger, resting on it) picks it up. Dragging empty space moves the map.
    const p = local(e); const on = opened && stageAt(e.clientX, e.clientY); const r = drag.turn ? null : opened ? (on && on.record ? opened : null) : hit(p.x, p.y);
    if (r && r.a.owner === 'me' && !past && !Routes.picking) { drag = touching ? drag : { ...drag, rec: r }; Drag.press({ id: r.a.id }, e); }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!wells.length || !Space.aimed) return;
    if (Drag.active) { drag = null; pinch = null; return; }
    const p = local(e); if (fingers.has(e.pointerId)) fingers.set(e.pointerId, p);
    if (pinch) { if (fingers.size === 2) { const n = spread(); slide(pinch, n); zoomAt(n, n.d / pinch.d); pinch = n; } return; }
    if (drag) {
      if (Math.hypot(p.x - drag.x, p.y - drag.y) > (touching ? 8 : 3)) drag.moved = true;
      if (!drag.moved || opened || drag.rec) return;
      canvas.classList.add('is-moving'); unhover();
      if (drag.turn) { cam.az -= (p.x - drag.last.x) * 0.005; cam.el = clamp(cam.el + (p.y - drag.last.y) * 0.004, 0.62, ABOVE); moved(); renderControls(); wake(); } else slide(drag.last, p);
      drag.last = p;
      return;
    }
    if (e.pointerType === 'touch') return;
    touching = false;
    if (opened) { pointClose(e); return; }
    const r = hit(p.x, p.y); const w = r || picked ? null : hitWell(p.x, p.y);
    canvas.classList.toggle('is-over', Boolean(r || w));
    if (r !== hover) { hover = r; wake(); }
    if (w !== hoverWell) { hoverWell = w; renderCaption(); wake(); }
    if (r && r !== picked) showTooltip(r, p.x, p.y); else tooltip.hidden = true;
  });
  /** An album is up close: point at a ring to see which song it is, or at a genre on the horizon to go there. */
  function pointClose(e) {
    const on = stageAt(e.clientX, e.clientY); const ring = on && on.ring >= 0 ? on.ring : null; const w = on ? null : horizonAt(e.clientX, e.clientY);
    canvas.classList.toggle('is-over', ring !== null || Boolean(w)); canvas.classList.toggle('is-record', Boolean(on && on.record));
    if (w !== hoverWell) { hoverWell = w; wake(); }
    Drawer.point(ring);
    const t = ring !== null && opened.a.src.tracks[ring]; if (!t) { tooltip.hidden = true; return; }
    const sc = (opened.a.src.trackScores || [])[ring]; const [x, y] = toLayer(e.clientX, e.clientY);
    fill(tooltip, h('div', { class: 'tip-text' }, h('strong', { text: t.title }), h('span', { text: `Song ${t.n || ring + 1}, ${sc ? `${sc.r} out of 10` : 'not scored yet'}` }))); placeTooltip(x, y);
  }
  const up = (e) => {
    fingers.delete(e.pointerId);
    if (pinch) { if (!fingers.size) pinch = null; return; } // a pinch never opens a record
    const d = drag; drag = null; canvas.classList.remove('is-moving');
    if (!d || d.moved || d.turn || e.type !== 'pointerup') return;
    const p = local(e);
    if (opened) { // a ring to score its song, a genre to go there, anywhere else to put the album back
      const on = stageAt(e.clientX, e.clientY, 16); if (on) { if (on.ring >= 0) Drawer.choose(on.ring); return; }
      const w = horizonAt(e.clientX, e.clientY); if (w) visit(w); else Drawer.close(); return;
    }
    const r = hit(p.x, p.y); if (r) { pick(r); return; }
    const w = hitWell(p.x, p.y); if (w) enter(w); else if (Drawer.isOpen) Drawer.close();
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  Drag.zone(canvas, (x, y) => { const n = ringAtPoint(x, y); return n ? `r${n}` : ''; }, { name: 'rings', when: () => Boolean(held && held.w), over: aimAt });
  canvas.addEventListener('pointerleave', () => { if (!drag) { unhover(); wake(); } });
  let hush = 0; // one turn of the wheel shouldn't both close an album and move the map
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); tooltip.hidden = true; if (opened) { if (e.deltaY > 0) { hush = performance.now() + 700; Drawer.close(); } return; } if (performance.now() < hush) return; zoomAt(local(e), Math.exp(-e.deltaY * 0.0014)); }, { passive: false });
  canvas.addEventListener('dblclick', (e) => { const p = local(e); if (wells.length && !opened && !hit(p.x, p.y) && !hitWell(p.x, p.y)) zoomAt(p, 1.8); });
  // The outline round the whole space is for whoever gets here with Tab, not after a click and Escape.
  document.addEventListener('keydown', (e) => { if (e.key === 'Tab') canvas.dataset.keys = ''; }, true);
  document.addEventListener('pointerdown', () => { delete canvas.dataset.keys; }, true);
  const onKey = (e) => {
    if (here !== 'map') return;
    if (e.key === 'Escape') { if (!Drawer.isOpen && !past && !way) { if (focus && focus.friend) lookOut(); else showAll(); } return; } // with the album panel open, Escape closes that; with a route or an earlier date, it leaves that (journeys.js)
    if (e.target !== canvas || !wells.length || e.ctrlKey || e.metaKey || e.altKey) return;
    const d = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key]; const m = middle();
    if (opened) return;
    if (d) { e.preventDefault(); slide(m, { x: m.x + d[0], y: m.y + d[1] }); } else if (e.key === '+' || e.key === '=') zoomAt(m, 1.3); else if (e.key === '-') zoomAt(m, 1 / 1.3);
  };
  wrap.addEventListener('keydown', onKey); canvas.addEventListener('keydown', onKey);
  // Nothing has the focus once a button you clicked is gone, and Escape still steps back. First in line, so it sees an open album before Escape closes that.
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.activeElement === document.body && !held && !document.querySelector('dialog[open]')) onKey(e); }, true);

  // ---- Controls ---------------------------------------------------------------
  let controlsSig = ''; let menu = false; // the View menu is open
  const closeMenu = (back) => { if (!menu) return; menu = false; renderControls(); if (back) controls.querySelector('[data-fk="menu"]').focus({ preventScroll: true }); };
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.map-menu')) closeMenu(); });
  controls.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu) { e.stopPropagation(); closeMenu(true); } });
  function renderControls() {
    const above = tilt.el > 1.35; const share = Boolean(gathered && gathered.charted);
    const sig = JSON.stringify([mode, compareId, above, motion, share, menu, Boolean(past), Boolean(way), wells.length > 0, out, App.profiles.length > 0]);
    if (sig === controlsSig) return;
    controlsSig = sig;
    const held = controls.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    const seg = (name, label, cls, items, value, set) => h('div', { class: `seg ${cls}`, role: 'radiogroup', 'aria-label': label },
      items.map(([k, t]) => h('button', { class: 'seg-item', role: 'radio', 'data-fk': `${name}-${k}`, 'aria-checked': String(value === k), onclick: () => set(k) }, t)));
    const tick = (name, label, on, set) => h('button', { class: 'map-tick', role: 'switch', 'data-fk': name, 'aria-checked': String(on), onclick: set }, h('span', { text: label }), h('i', { 'aria-hidden': 'true' }));
    fill(controls,
      h('h1', { class: 'sr-only', text: 'Taste map' }),
      seg('show', 'Show', 'map-show', [['all', 'All'], ['rated', 'Rated'], ['loved', '4★ and up']], mode, (k) => { mode = k; renderControls(); wake(); }),
      wells.length > 0 && h('button', { class: 'button map-go', 'data-fk': 'rewind', 'aria-pressed': String(Boolean(past)), title: 'See your map at an earlier date', onclick: () => Rewind.toggle() }, 'Rewind'),
      wells.length > 0 && h('button', { class: 'button map-go', 'data-fk': 'route', 'aria-pressed': String(Boolean(way)), title: 'Find a way from one album to another', onclick: () => Routes.toggle() }, 'Route'),
      wells.length > 0 && App.profiles.length > 0 && h('button', { class: 'button map-go', 'data-fk': 'friends', 'aria-pressed': String(out), title: 'See the people around your map', onclick: () => { if (out) { showAll(); return; } Rewind.stop(); Routes.stop(); lookOut(); } }, 'Friends'),
      wells.length > 0 && Voyage.works() && h('button', { class: 'button map-go', 'data-fk': 'fly', title: 'Fly through your map in a rocket', onclick: () => Voyage.show() }, 'Fly'),
      h('div', { class: 'map-menu' },
        h('button', { class: 'button', 'data-fk': 'menu', 'aria-haspopup': 'true', 'aria-expanded': String(menu), onclick: () => { menu = !menu; renderControls(); if (menu) controls.querySelector('.map-menu-list button').focus({ preventScroll: true }); } }, 'View'),
        menu && h('div', { class: 'map-menu-list', role: 'group', 'aria-label': 'View' },
          tick('above', 'Look from above', above, () => { tilt = { el: above ? TILT : ABOVE, az: 0 }; if (wells.length) reframe(); else renderControls(); }),
          tick('motion', 'Motion', motion, () => {
            motion = !motion; if (!motion) { Space.calm(); sparks = []; }
            try { localStorage.setItem(MOTION_KEY, motion ? 'on' : 'off'); } catch { /* storage unavailable */ }
            renderControls(); wake();
          }),
          share && !past && !way && Share.button('map', {}, 'Share the map'))));
    if (held) { const el = controls.querySelector(`[data-fk="${held}"]`); if (el) el.focus(); }
  }
  let indexSig = '';
  function renderIndex() {
    const all = [...wells, ...systems]; const names = all.map((w) => `${label(w)}, ${plural(w.friend ? w.count : w.list.length, 'album')}`); if (names.join() === indexSig) return;
    indexSig = names.join();
    index.replaceChildren(...all.map((w, i) => h('button', { text: names[i], onclick: () => { if (w.friend) { meet(w.id); return; } const now = wells.find((o) => o.name === w.name); if (now) enter(now); } })));
  }

  // ---- Keeping up ---------------------------------------------------------------
  function measure() {
    const w = layer.clientWidth; const hgt = layer.clientHeight; if (!w || !hgt) return false;
    Object.assign(size, { w, h: hgt, dpr: Math.min(2, window.devicePixelRatio || 1) });
    for (const c of [sheet, canvas]) { const by = c === sheet && soft ? 1 : size.dpr; const cw = Math.round(w * by); const ch = Math.round(hgt * by); if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; } }
    wake(); return true;
  }
  let laidOut = ''; let shape = 0; let comparedWith = '';
  /** Lay the map out again if the albums, their ratings or genres, or who you're comparing with changed. */
  function relayout() {
    const { sig } = gather();
    if (sig === laidOut) { dress(); surround(); renderCaption(); return; }
    const opening = !laidOut; const switched = comparedWith !== compareId; laidOut = sig; comparedWith = compareId; shape = size.w / size.h;
    const was = new Map(records.map((r) => [r.a.id, r.a.rating])); const keep = { picked: picked && picked.a.id, focus: focus && focus.name, person: Boolean(focus && focus.friend), outside: outside && outside.a.id, opened: opened && opened.a.id };
    build();
    const same = (id) => records.find((r) => r.a.id === id) || null;
    const still = (id, rec) => same(id) || (rec && rec.w && rec.w.friend ? rec : null); // someone else's isn't among yours: surround() looks for it
    picked = still(keep.picked, picked); outside = still(keep.outside, outside); opened = still(keep.opened, opened); if (held) { held.rec = same(held.rec.a.id) || held.rec; if (held.w) held.w = wells.find((w) => w.name === held.w.name) || null; } focus = (keep.focus && !keep.person && wells.find((w) => w.name === keep.focus)) || (keep.person && focus) || null; hover = null; hoverWell = null; tooltip.hidden = true;
    if (held && held.rated) putBack();
    // One album rated: it trails sparks to its new orbit.
    const rerated = switched ? [] : records.filter((r) => was.has(r.a.id) && was.get(r.a.id) !== r.a.rating);
    mover = rerated.length === 1 ? rerated[0] : null;
    if (picked) focus = picked.w;
    if (wells.length) surround(); else { systems = []; crowd = []; more = []; company = ''; out = false; dropGone(); }
    renderIndex(); renderCaption();
    if (wells.length) { stage.y = Math.min(...wells.map((w) => w.y - w.R)) - (narrow() ? 60 : 36); whole = frameOn(wells, TILT, 0).dist; }
    if (!here) { settleTo(0); return; } // before the first section shows
    if (!wells.length) { reframe(0); return; }
    if (opening) { reframe(0); step(performance.now()); settleTo(1300, true); } else { settleTo(700); if (switched && !out) showAll(700); else if (!roaming) reframe(700); }
  }
  /** Your albums changed: lay them out again, whichever section is showing. */
  function sync() { if (measure()) { Space.start(sheet); relayout(); if (opened) ringUp(); } }
  function update() {
    sync(); renderControls(); follow();
    const { groups } = gather(); empty.hidden = groups.length > 0;
    if (!groups.length) {
      if (App.albums.length) fill(empty, h('h2', { text: 'Finding genres…' }), h('p', { text: 'Eclipse is looking up genres for your albums on MusicBrainz. They take their orbits as they’re tagged.' }));
      else fill(empty, h('h2', { text: 'Nothing in orbit yet' }), h('p', { text: 'Rate a few albums and your genres start to form here, each pulling its albums into orbit. The more you rate, the clearer your taste gets.' }), h('button', { class: 'button button-primary', onclick: () => App.show('library') }, 'Rate albums'));
    }
    wake();
  }
  let measured = '';
  new ResizeObserver(() => {
    const now = `${layer.clientWidth} ${layer.clientHeight}`; if (!here || now === measured || !measure()) return;
    measured = now;
    // A very different shape (a phone turned on its side) needs a different layout; otherwise the view is only framed again.
    if (laidOut && Math.abs(size.w / size.h / shape - 1) > 0.35) { wells = []; records = []; laidOut = ''; company = ''; relayout(); tween = null; settleTo(0); }
    if (here !== 'map' || !roaming) { if (flight) { const left = flight.t0 + flight.ms - performance.now(); reframe(Math.max(0, left)); } else reframe(0); }
    document.dispatchEvent(new CustomEvent('eclipse:space'));
  }).observe(layer);
  for (const name of ['home', 'taste']) $(`view-${name}`).addEventListener('scroll', () => { if (here === name) setLift(); }, { passive: true });

  const heard = (s) => { media = s || { status: 'empty' }; dress(); if (opened) ringUp(); wake(); };
  eclipse.media.onState(heard);
  setInterval(() => { if (opened && (still.matches || rests()) && show.at !== null) wake(); }, 1000); // with movement turned off, or a phone's space at rest, the moon steps on once a second
  eclipse.media.get().then(({ state }) => heard(state));
  // Names and the letters on records without covers use the app's own fonts: draw them again once those have loaded.
  document.fonts.load(`40px ${NAME_FONT}`).then(() => { prints.reletter(); wake(); });

  // ---- Share cards ----------------------------------------------------------------
  /**
   * The whole map without controls, drawn into a new square canvas `px` pixels
   * wide. Shows the comparison currently picked on the map, if any. `covers`:
   * cover address -> an image that may go on a card. Null when there is nothing
   * on the map yet. Doesn't need the map to be on screen, or ever opened.
   */
  /** Work something out as if you weren't comparing with anyone. */
  function justYou(on, work) { const was = compareId; if (on) compareId = ''; try { return work(); } finally { compareId = was; } }
  function snapshot(px, covers) {
    if (!gather().groups.length) return null;
    const saved = { ctx, wells, records, links, goal, flight, whole, roaming, sparks, tween, focus, hover, hoverWell, picked, playing, mode, prints, quality, trip, opened, held, found, past, way, out };
    const paper = document.createElement('canvas'); paper.width = px; paper.height = px;
    Space.start(sheet);
    try {
      card = true;
      // A fixed logical size keeps records and names in the same proportion whatever size the card asks for.
      Space.aside(px, 560, () => {
        ctx = paper.getContext('2d'); out = false;
        wells = []; records = []; sparks = []; flight = null; focus = null; hover = null; hoverWell = null; picked = null; mode = 'all'; quality = 1; trip = null; opened = null; held = null; found = null; past = null; way = null;
        build(); playing = null; prints = Space.pressing(() => {}, covers);
        for (const w of wells) { w.cur = { x: w.x, y: w.y, D: w.D, s: w.s, b: w.b, R: w.R }; w.dim = 0; }
        for (const r of records) r.cur = { ...r.goal, alpha: 1 };
        tween = null;
        const f = frameOn(wells, TILT, 0); Object.assign(cam, f); whole = f.dist;
        render(0, 1);
      });
    } finally {
      card = false;
      ({ ctx, wells, records, links, goal, flight, whole, roaming, sparks, tween, focus, hover, hoverWell, picked, playing, mode, prints, quality, trip, opened, held, found, past, way, out } = saved);
      wake();
    }
    return paper;
  }

  App.register('map', {
    update,
    activate() { slow = 0.016; wake(); },
    /** The map as a picture for a card. `alone`: without whoever you've brought closer. */
    snapshot: (px, covers, alone) => justYou(alone, () => snapshot(px, covers)),
    comparing: () => Boolean(friend()),
    /** For the map card: your genres (most loved first), how many albums are on it, the covers to have ready, and who it's compared with. */
    summary(alone) {
      const { groups, charted, all } = justYou(alone, gather); const prof = alone ? null : friend();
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

  // ---- What Home asks about the space ------------------------------------------
  const toLayer = (x, y) => { const b = layer.getBoundingClientRect(); return [x - b.left, y - b.top]; };
  /** What on the stage is at this point of the window: { moon }, { record }, { ring (which song), p (how far round) } or null. */
  function stageAt(cx, cy, reach = 7) {
    if (!show || !(opened || here === 'home')) return null;
    const [x, y] = toLayer(cx, cy); const rec = staged();
    if (show.at !== null && rings[show.at]) { const m = alongRing(rings[show.at], show.progress()); if (Math.hypot(m[0] - x, m[1] - y) < reach + 7) return { moon: true, ring: show.at }; }
    if (rec && rec.pose && Math.hypot(rec.pose.x - x, rec.pose.y - y) < rec.pose.k) return { record: true };
    let best = null; let near = reach;
    show.rings.forEach((_, i) => { if (rings[i]) for (let n = 0; n < N; n++) { // to the line between two of its points, which are far apart on a big ring
      const [ax, ay] = rings[i][n]; const [bx, by] = rings[i][(n + 1) % N]; const l = (bx - ax) ** 2 + (by - ay) ** 2; const t = l ? clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l, 0, 1) : 0;
      const d = Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y); if (d < near) { near = d; best = { ring: i, p: ((n + t) / N) % 1 }; }
    } });
    return best;
  }
  /** How far round the playing song's orbit this point is, 0 to 1. */
  function turnAt(cx, cy) {
    const pts = rings[show.at]; const [x, y] = toLayer(cx, cy); let best = 0; let near = 1e9;
    for (let n = 0; n < N; n++) { const d = Math.hypot(pts[n][0] - x, pts[n][1] - y); if (d < near) { near = d; best = n / N; } }
    return best;
  }
  /** What letting go of a record here does: on the one in the middle it plays now, out to the rim it plays next. */
  function dropAt(cx, cy) {
    if (here !== 'home' || opened || !rings.rim) return '';
    const [x, y] = toLayer(cx, cy); const s = stagePose(blank()); const d = Math.hypot(x - s.x, y - s.y); if (d < s.k * 1.25) return 'now';
    const l = Math.min(...rings.rim.map((p) => p[0])); const r = Math.max(...rings.rim.map((p) => p[0])); const t = Math.min(...rings.rim.map((p) => p[1])); const b = Math.max(...rings.rim.map((p) => p[1]));
    return Math.hypot((x - (l + r) / 2) / ((r - l) / 2), (y - (t + b) / 2) / ((b - t) / 2)) < 1.12 ? 'next' : '';
  }
  /** Points on the rim, `fractions` of the way round it, within the room the stage has: [x, y] from its corner. */
  function rimSpots(fractions) {
    if (!size.w || !place0) return [];
    const was = { ...cam }; Object.assign(cam, stageCam()); aim(); const o = stageRoom(); const b = place0.getBoundingClientRect(); const z = stageDepth(SR * RIM);
    const out = fractions.map((n) => { const a = START - n * TAU; const p = project(stage.x + Math.cos(a) * SR * RIM, stage.y + Math.sin(a) * SR * RIM, z); return [p[0] - o.cx + b.width / 2, p[1] - o.cy + b.height / 2]; });
    Object.assign(cam, was); aim(); return out;
  }
  /** The genre at this point of Home's horizon: its body, its name or one of its records. */
  function horizonAt(cx, cy) {
    const [x, y] = toLayer(cx, cy); if (!(opened || here === 'home') || y < 0) return null;
    const r = hit(x, y); if (r && r.a.owner === 'me' && r !== staged()) return r.w;
    return wells.find((w) => { const c = w.cur; const s = project(c.x, c.y, heightAt(c.x, c.y)); const b = c.b * s[3]; return Math.hypot(s[0] - x, s[1] - y) < b * 1.25 || (!narrow() && !w.bare && Math.abs(s[0] - x) < w.name.length * 3.6 && y > s[1] + b && y < s[1] + b + 22); }) || null;
  }

  return {
    goBack, strongest, route: follows, say: () => { if (here === 'map') renderCaption(); },
    /** What's being searched for on the map. */
    get asking() { return asking; },
    /** An earlier date is showing: nothing can be rated or picked up. */
    get rewound() { return Boolean(past); },
    /** Your albums as the map has them: the genres it counts, with their families. What a route is found through. */
    charted: () => records.filter((r) => r.a.owner === 'me').map(({ a }) => ({ id: a.id, artist: a.artist, year: a.src.year || 0, rating: a.rating, genres: a.genres.map((g) => ({ name: g.name, w: g.w, family: Taste.familyOf(g.name) })) })),
    /** Where everything on the map is, for flying through it: your genres and the people around them, with their albums. */
    chart: () => ({ wells, systems }),
    /** The genre an album circles, by name. */
    homeOf: (id) => { const r = records.find((o) => o.a.id === id); return r ? r.w.name : ''; },
    /** Stop comparing with someone: a route and an earlier date are about you alone. */
    alone() { if (out) { focus = focus && focus.friend ? null : focus; if (here === 'map') showAll(); else out = false; renderControls(); } if (compareId) { compareId = ''; focus = null; roaming = false; if (here === 'map') update(); else sync(); App.reportView(); } },
    go, sync, rearrange, hold, release, find, onStage, stageAt, turnAt, dropAt, rimSpots, horizonAt, wake, stack, plane, columnAt, pileAt, pileBeside, look,
    /** Whether this album stands in the stacks; and one to start from. */
    stacked: (id) => Boolean(pile && pile.spots.has(id)), firstPiled: () => (pile ? [...pile.spots.keys()].pop() : null) || null,
    /** Your genres, heaviest first, and the albums that circle each. */
    genres: () => wells.map((w) => ({ name: w.name, label: genreName(w.name), bare: w.bare, ids: w.list.filter((r) => r.a.owner === 'me').map((r) => r.a.id) })),
    /** Home's own layout moved: the stage follows it. */
    settle() { if (here === 'home' && !opened && JSON.stringify(stageRoom()) !== room) fly(stageCam(), 320); },
    /** The songs of the album that's up close changed, or which of them you're looking at. */
    songsChanged() { if (opened) ringUp(); },
    /** Which of the open album's songs is playing, or null. */
    songOn: () => (opened && opened === playing && show && show.at !== null && show.at >= 0 ? show.at : null),
    /** Light a genre on the horizon, or none. */
    point(w) { if (w !== hoverWell) { hoverWell = w; wake(); } },
    /** Go to a genre, or to someone, on the map. */
    visit, meet,
    /** Friends started or stopped playing something. */
    company() { listen(); if (here === 'map') { if (out && !opened) renderCaption(); wake(); } },
    /** Whether the space is at rest, on a phone or a tablet. */
    get rests() { return rests(); },
    /** Whether this person's system is what the map is looking at. */
    at: (id) => here === 'map' && Boolean(focus && focus.id === id),
  };
})();
