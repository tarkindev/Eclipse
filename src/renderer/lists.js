'use strict';

/* global eclipse, App, Drawer, Friends, Orbits, Scene, Share, Taste, h, $, fill, toast, cover, disc, debounce, formatRating, PHONE, TOUCH */
/* exported Lists */

// Lists: free canvases of albums and songs. Put a record anywhere, make it
// bigger, tilt it, lay it over another, and write or draw between them. The
// overview shows every list as it's arranged, yours and the ones your friends
// share; an open one can be moved about like the map, and its stats light up
// the records they're about.
//
// A list opens to look at. Arrange picks it up: then records move, and the
// tools along the bottom add to it. What you change is kept a moment later,
// whole (Store.putList). What a list may hold and how its stats are counted
// are rules (blood/lists.blood).
const Lists = (() => {
  const view = $('view-lists');
  const tooltip = $('tooltip');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const stars = (r10) => `${(r10 / 2).toFixed(1)}★`;
  const isArt = (it) => it.kind === 'album' || it.kind === 'song';
  const nameOf = (list) => list.title || 'Untitled list';
  const newId = () => Math.random().toString(36).slice(2, 10);
  const copy = (x) => JSON.parse(JSON.stringify(x));
  const MOST = 300; // things on one list (blood/lists.blood)

  // ---- The albums on a list ---------------------------------------------------
  let index = { of: null, mbid: new Map(), key: new Map() };
  /** Your library's entry for an album a list remembers, or null. */
  function entry(a) {
    if (index.of !== App.albums) index = { of: App.albums, mbid: new Map(App.albums.filter((x) => x.mbid).map((x) => [x.mbid, x])), key: new Map(App.albums.map((x) => [x.key, x])) };
    return App.byId.get(a.id) || (a.mbid && index.mbid.get(a.mbid)) || index.key.get(a.key) || null;
  }
  const person = (of) => App.friends.find((p) => p.friend === of) || null;
  /** An album as its list shows it: yours as it is in your library now, a friend's as they have it. */
  function shownAs(a, of) {
    const mine = entry(a); if (!of) return mine || a;
    const p = person(of); const theirs = p && p.albums.find((x) => x.id === a.id);
    return { ...a, image: (theirs && theirs.image) || a.image || (mine && mine.image) || '' };
  }
  const genresOf = (it, of) => { const p = of && person(of); return [entry(it.a), p && p.albums.find((x) => x.id === it.a.id), it.a].map((x) => (x && x.genres) || []).find((g) => g.length) || []; };
  const yearOf = (it) => (entry(it.a) || it.a).year || 0;
  /** What a list keeps of an album. */
  const remember = (a) => ({ id: a.id || '', key: a.key || '', mbid: a.mbid || '', title: a.title, artist: a.artist, year: a.year || null, image: a.image || '', genres: a.genres || [] });
  const sameAlbum = (x, y) => { const a = entry(x); const b = entry(y); return a || b ? a === b : x.key && y.key ? x.key === y.key : x.title === y.title && x.artist === y.artist; };

  /** "14 albums, 3 songs". */
  function countText(list) {
    const albums = list.items.filter((it) => it.kind === 'album').length; const songs = list.items.filter((it) => it.kind === 'song').length;
    return [albums && plural(albums, 'album'), songs && plural(songs, 'song')].filter(Boolean).join(', ') || 'Nothing on it yet';
  }

  // ---- Drawing what's on one ----------------------------------------------------
  /** A line through its points: straight between two, smooth through more. */
  function pathOf(pts) {
    const p = pts.map(([x, y]) => `${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`); if (pts.length === 2) return `M${p[0]}L${p[1]}`;
    let d = `M${p[0]}`; for (let i = 1; i < pts.length - 1; i++) d += `Q${p[i]} ${(pts[i][0] + pts[i + 1][0]) / 2} ${(pts[i][1] + pts[i + 1][1]) / 2}`;
    return `${d}L${p[p.length - 1]}`;
  }
  const ink = (it, wide) => ({ fill: 'none', stroke: it.soft ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.86)', 'stroke-width': String(wide), 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-dasharray': it.dash ? `${wide * 3} ${wide * 4}` : null });
  const label = (it) => (it.kind === 'album' ? `${it.a.title}, by ${it.a.artist}` : it.kind === 'song' ? `${it.song.title}, a song by ${it.song.artist || it.a.artist}` : it.kind === 'text' ? `Words: ${it.text}` : it.kind === 'ring' ? 'A ring' : 'A line');

  /** One thing on a canvas, in its own place. Its middle is where its `x` and `y` are. */
  function draw(it, of) {
    const el = h('div', { class: `it it-${it.kind}`, 'data-id': it.id }); pose(el, it);
    if (isArt(it)) {
      const a = shownAs(it.a, of); const record = it.look === 'record';
      el.append(h('div', { class: `it-art${record ? ' is-record' : ''}` }, (record || it.kind === 'song') && disc(), cover(a)));
      if (it.named) el.append(h('div', { class: 'it-name' }, h('strong', { text: it.kind === 'song' ? it.song.title : a.title }), h('span', { text: it.kind === 'song' ? it.song.artist || a.artist : a.artist })));
    } else if (it.kind === 'text') el.append(h('div', { class: `it-text is-${it.face}${it.soft ? ' is-soft' : ''}`, text: it.text }));
    else if (it.kind === 'line') el.append(h('svg', { class: 'it-ink', width: '1', height: '1', 'aria-hidden': 'true' }, h('path', { class: 'it-hit', d: pathOf(it.pts), fill: 'none', 'stroke-width': String(Math.max(18, it.s * 2)) }), h('path', { d: pathOf(it.pts), ...ink(it, it.s) })));
    else el.append(h('svg', { class: 'it-ink', width: '1', height: '1', 'aria-hidden': 'true' }, h('circle', { class: 'it-hit', r: String(it.s / 2), fill: 'none', 'stroke-width': '18' }), h('circle', { r: String(it.s / 2), ...ink(it, 1.5) })));
    return el;
  }
  function pose(el, it) { el.style.transform = `translate(${it.x}px, ${it.y}px) rotate(${it.r}deg)`; el.style.setProperty('--s', `${it.s}px`); }

  const measure = document.createElement('canvas').getContext('2d');
  /** Half the width and height of something before it's tilted, and how far its middle is below its `y`. */
  function half(it) {
    if (isArt(it)) { const song = it.kind === 'song' && it.look !== 'record'; return { w: (it.s / 2) * (song ? 1.18 : 1), h: it.s / 2 + (it.named ? it.s * 0.13 + 6 : 0), dy: it.named ? it.s * 0.13 + 6 : 0 }; }
    if (it.kind === 'ring') return { w: it.s / 2, h: it.s / 2, dy: 0 };
    if (it.kind === 'line') return { w: Math.max(6, ...it.pts.map((p) => Math.abs(p[0]))), h: Math.max(6, ...it.pts.map((p) => Math.abs(p[1]))), dy: 0 };
    measure.font = `400 100px ${it.face === 'plain' ? 'Jost' : '"Eclipse Display", Jost'}, sans-serif`;
    let lines = 0; let wide = 0.3; const most = 20; // em, as in the styles
    for (const l of it.text.split('\n')) { const w = measure.measureText(l).width / 100; wide = Math.max(wide, Math.min(most, w)); lines += Math.max(1, Math.ceil(w / most)); }
    return { w: (wide * it.s) / 2, h: (lines * 1.2 * it.s) / 2, dy: 0 };
  }
  /** The corners of something where they are on the canvas. */
  function corners(it) {
    const b = half(it); const t = (it.r * Math.PI) / 180; const c = Math.cos(t); const n = Math.sin(t);
    return [[-b.w, b.dy - b.h], [b.w, b.dy - b.h], [b.w, b.dy + b.h], [-b.w, b.dy + b.h]].map(([x, y]) => [it.x + x * c - y * n, it.y + x * n + y * c]);
  }
  /** The box some things take up together: { x, y (its middle), w, h }, or null for none. */
  function bounds(items) {
    const pts = items.flatMap(corners); if (!pts.length) return null;
    const x = pts.map((p) => p[0]); const y = pts.map((p) => p[1]); const l = Math.min(...x); const r = Math.max(...x); const t = Math.min(...y); const b = Math.max(...y);
    return { x: (l + r) / 2, y: (t + b) / 2, w: r - l, h: b - t };
  }

  /** The sky of a list: its backdrop and its tint. `cam` is where it's being looked at from, for the ones that move with it. */
  function paintSky(el, list, cam) {
    el.dataset.sky = list.backdrop; el.style.setProperty('--tint', list.tint || 'transparent'); el.toggleAttribute('data-tint', Boolean(list.tint));
    const step = 48 * cam.z * (cam.z < 0.35 ? 4 : 1); const far = list.backdrop === 'stars' ? 0.35 : 1;
    el.style.backgroundSize = list.backdrop === 'grid' ? `${step}px ${step}px` : '';
    el.style.backgroundPosition = list.backdrop === 'plain' || list.backdrop === 'orbits' ? '' : `${cam.ox * far}px ${cam.oy * far}px`;
  }
  /** Rings about the middle of the canvas, for the "orbits" backdrop. */
  const ORBITS = [180, 380, 640, 980, 1420, 1980, 2680, 3560];
  const orbits = () => h('svg', { class: 'list-orbits', width: '1', height: '1', 'aria-hidden': 'true' }, ORBITS.map((r) => h('circle', { r: String(r), fill: 'none', stroke: 'rgba(255,255,255,0.1)', 'stroke-width': '1', 'vector-effect': 'non-scaling-stroke' })));

  // ---------------------------------------------------------------------------
  // On a canvas, for share cards: the same things in the same places as draw()
  // and the styles put them (see "What's on one" in styles.css)
  // ---------------------------------------------------------------------------
  const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();
  /** Stars as in the styles: x, y, how bright and how big, on a tile of 397. */
  const STARS = [[42, 61, 0.55, 1], [211, 24, 0.28, 0.9], [318, 143, 0.42, 1], [128, 196, 0.24, 0.9], [73, 307, 0.36, 0.9], [262, 281, 0.6, 1.2], [367, 338, 0.22, 0.9], [181, 366, 0.3, 0.9]];

  /** The sky, filling a picture `w` by `t`. `k` is how much bigger than the screen the picture is drawn. */
  function inkSky(ctx, list, w, t, at, k) {
    const bg = token('bg'); ctx.fillStyle = bg; ctx.fillRect(0, 0, w, t);
    const dot = (x, y, r, a) => { ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); };
    if (list.backdrop === 'stars') { const d = 397 * k; for (let y = 0; y < t; y += d) for (let x = 0; x < w; x += d) for (const [sx, sy, a, r] of STARS) dot(x + sx * k, y + sy * k, r * k, a); }
    if (list.backdrop === 'grid') { let d = 48 * at.z; while (d < 16 * k) d *= 2; for (let y = at.y % d; y < t; y += d) for (let x = at.x % d; x < w; x += d) dot(x, y, k, 0.24); }
    if (list.backdrop === 'orbits') { ctx.strokeStyle = 'rgba(255,255,255,0.1)'; ctx.lineWidth = k; for (const r of ORBITS) { ctx.beginPath(); ctx.arc(at.x, at.y, r * at.z, 0, Math.PI * 2); ctx.stroke(); } }
    if (!list.tint) return;
    ctx.save(); ctx.globalCompositeOperation = 'lighten'; ctx.translate(w / 2, t * 0.45); ctx.scale(w * 0.9, t * 0.85);
    const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1); light.addColorStop(0, `color-mix(in oklab, ${list.tint} 46%, ${bg})`); light.addColorStop(0.75, `color-mix(in oklab, ${list.tint} 15%, ${bg})`);
    ctx.fillStyle = light; ctx.fillRect(-1, -1, 2, 2); ctx.restore();
  }

  /** Lines of text about the middle, the first one's top at `y`, sitting in their lines as the page sets them. */
  function inkLines(ctx, lines, y, high) {
    const m = ctx.measureText('x'); const base = (high - m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2 + m.fontBoundingBoxAscent;
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; lines.forEach((l, i) => ctx.fillText(l, 0, y + i * high + base));
  }

  /** An album or a song, about its middle. `cast(on)` turns the shadow under it on and off. */
  function inkArt(ctx, it, a, img, cast) {
    const { s } = it; const record = it.look === 'record';
    const round = (x, r) => { ctx.beginPath(); ctx.arc(x, 0, r, 0, Math.PI * 2); };
    const vinyl = (x, r, shade) => {
      const grooves = ctx.createRadialGradient(x, 0, 0, x, 0, r); const step = (s * 0.012) / r; for (let i = 0; i * step <= 1; i++) grooves.addColorStop(i * step, `rgba(255,255,255,${i % 2 ? 0.11 : 0})`);
      cast(shade); round(x, r); ctx.fillStyle = token('umbra'); ctx.fill(); cast(false); ctx.fillStyle = grooves; ctx.fill();
      round(x, r - 0.5); ctx.strokeStyle = 'rgba(255,255,255,0.3)'; ctx.lineWidth = 1; ctx.stroke();
    };
    if (record) vinyl(0, s / 2, true); else if (it.kind === 'song') vinyl(s * 0.15, s * 0.48, false);
    const side = record ? s * 0.72 : s; const edge = (inset) => { if (record) round(0, side / 2 - inset); else { ctx.beginPath(); ctx.roundRect(inset - side / 2, inset - side / 2, side - inset * 2, side - inset * 2, 2); } };
    cast(!record); edge(0); ctx.fillStyle = token('raised'); ctx.fill(); cast(false);
    ctx.save(); edge(0); ctx.clip();
    if (img) { const k = Math.max(side / img.naturalWidth, side / img.naturalHeight); const w = img.naturalWidth * k; const t = img.naturalHeight * k; ctx.drawImage(img, -w / 2, -t / 2, w, t); } else {
      ctx.fillStyle = token('text-tertiary'); ctx.font = `400 ${s * 0.24}px ${Share.DISPLAY}`; inkLines(ctx, [(a.title || '?').trim().charAt(0).toUpperCase()], -s * 0.15, s * 0.3);
    }
    ctx.restore(); edge(0.5); ctx.strokeStyle = token('separator'); ctx.lineWidth = 1; ctx.stroke();
    if (record) { round(0, s * 0.015); ctx.fillStyle = token('bg'); ctx.fill(); }
    if (!it.named) return;
    const size = s * 0.085; const high = size * 1.25; const wide = s * 1.1; let y = s / 2 + 6; const name = it.kind === 'song' ? it.song.title : a.title;
    ctx.font = `500 ${size}px ${Share.TEXT}`; let lines = Share.wrapLines(ctx, name, wide, 2);
    if (lines.length === 2 && !lines[1].endsWith('…')) for (let w = wide * 0.95; w > wide / 2; w *= 0.95) { const even = Share.wrapLines(ctx, name, w, 3); if (even.length > 2) break; lines = even; } // two lines of about the same length
    ctx.fillStyle = token('text'); inkLines(ctx, lines, y, high); y += lines.length * high;
    ctx.font = `400 ${size}px ${Share.TEXT}`; ctx.fillStyle = 'rgba(255,255,255,0.62)'; inkLines(ctx, Share.wrapLines(ctx, (it.kind === 'song' && it.song.artist) || a.artist, wide, 1), y, high);
  }

  /** Paint one of your lists, whole, into a picture `w` by `t`. `covers` are its pictures by address. */
  function paint(ctx, list, w, t, covers) {
    const k = w / 560; const b = bounds(list.items) || { x: 0, y: 0, w: 400, h: 300 }; const z = Math.min((w - 56 * k) / b.w, (t - 56 * k) / b.h, 1.5 * k); const at = { z, x: w / 2 - b.x * z, y: t / 2 - b.y * z };
    ctx.save(); inkSky(ctx, list, w, t, at, k); ctx.translate(at.x, at.y); ctx.scale(z, z); const scale = Math.hypot(ctx.getTransform().a, ctx.getTransform().b); // shadows are measured in the picture's own pixels, whatever is scaled
    for (const it of list.items) {
      const turn = (it.r * Math.PI) / 180; ctx.save(); ctx.translate(it.x, it.y); ctx.rotate(turn);
      const cast = (on) => { const d = it.s * 0.03 * scale; ctx.shadowColor = on ? 'rgba(0,0,0,0.5)' : 'transparent'; ctx.shadowBlur = it.s * 0.12 * scale; ctx.shadowOffsetX = -Math.sin(turn) * d; ctx.shadowOffsetY = Math.cos(turn) * d; };
      if (isArt(it)) { const a = shownAs(it.a, ''); inkArt(ctx, it, a, covers.get(a.image), cast); } else if (it.kind === 'text') {
        ctx.font = `400 ${it.s}px ${it.face === 'plain' ? Share.TEXT : Share.DISPLAY}`; ctx.fillStyle = it.soft ? 'rgba(255,255,255,0.5)' : token('text');
        const lines = it.text.split('\n').flatMap((l) => { const some = Share.wrapLines(ctx, l, it.s * 20, 200); return some.length ? some : ['']; }); inkLines(ctx, lines, -lines.length * it.s * 0.6, it.s * 1.2);
      } else {
        const pen = ink(it, it.kind === 'line' ? it.s : 1.5); ctx.strokeStyle = pen.stroke; ctx.lineWidth = Number(pen['stroke-width']); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; if (pen['stroke-dasharray']) ctx.setLineDash(pen['stroke-dasharray'].split(' ').map(Number));
        if (it.kind === 'line') ctx.stroke(new Path2D(pathOf(it.pts))); else { ctx.beginPath(); ctx.arc(0, 0, it.s / 2, 0, Math.PI * 2); ctx.stroke(); }
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** What a share card needs of one of your lists, as it is this moment, or null when it's gone. */
  function forCard(id) {
    const list = doc && !open.of && open.id === id ? doc : App.lists.find((l) => l.id === id); if (!list) return null;
    const b = bounds(list.items); const urls = [...list.items].filter(isArt).sort((x, y) => y.s - x.s).map((it) => shownAs(it.a, '').image).filter(Boolean); // the biggest first, in case some are slow
    return { title: list.title, note: list.note || '', count: countText(list), empty: !list.items.length, shape: b ? b.w / b.h : 1, covers: [...new Set(urls)], paint: (ctx, w, t, covers) => paint(ctx, list, w, t, covers) };
  }

  // ---------------------------------------------------------------------------
  // The overview
  // ---------------------------------------------------------------------------
  let open = null;      // what's open: { id, of ('' or the friend whose it is) }
  let doc = null;       // the open list, as it is here now
  const overview = h('div', { class: 'lists' });
  const pictures = new WeakMap(); // the small canvas in a card -> its list

  /** A list as a picture of itself: everything on it where it is, made small. */
  function miniature(list, of) {
    const world = h('div', { class: 'list-world', inert: true }, list.backdrop === 'orbits' && orbits(), list.items.slice(0, 140).map((it) => draw(it, of)));
    const el = h('div', { class: 'list-mini' }, world); pictures.set(el, { list, world });
    return el;
  }
  function fitMiniature(el) {
    const m = pictures.get(el); const w = el.clientWidth; const t = el.clientHeight; if (!m || !w) return;
    const b = bounds(m.list.items) || { x: 0, y: 0, w: 400, h: 300 }; const z = Math.min((w - 28) / b.w, (t - 28) / b.h, 0.6);
    const cam = { z, ox: w / 2 - b.x * z, oy: t / 2 - b.y * z };
    m.world.style.transform = `translate(${cam.ox}px, ${cam.oy}px) scale(${z})`; paintSky(el, m.list, { ...cam, z: Math.max(0.35, z) });
  }
  const sized = new ResizeObserver((all) => { for (const e of all) fitMiniature(e.target); });

  const average = (list) => { const r = list.items.filter(isArt).map((it) => (it.kind === 'song' ? scoreOf(it) : (entry(it.a) || {}).rating)).filter(Boolean); return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0; };
  function card(list, p = null) {
    const of = p ? p.friend : ''; const mean = average(list); const picture = miniature(list, of); sized.observe(picture);
    return h('li', {}, h('button', { class: 'list-card', 'data-list': `${of}/${list.id}`, onclick: () => show(list.id, of) }, picture,
      h('strong', { text: nameOf(list) }),
      h('span', { text: [countText(list), mean && `${stars(mean)} ${p ? 'from you' : 'average'}`, !p && list.shared && 'Shared'].filter(Boolean).join(' · ') })));
  }
  const byNewest = (lists) => [...lists].sort((a, b) => b.updatedAt - a.updatedAt);
  let laid = '';
  function drawOverview() {
    const sharing = App.friends.filter((p) => (p.lists || []).length);
    // Redrawn only when something on it would look different: covers that are up stay up.
    const sig = JSON.stringify([App.lists, sharing.map((p) => [p.id, p.name, p.lists]), App.albums.map((a) => [a.id, a.image, a.rating])]);
    if (sig === laid && overview.isConnected) return;
    laid = sig; sized.disconnect(); const at = document.activeElement && document.activeElement.dataset.list;
    const mine = byNewest(App.lists);
    fill(overview,
      h('div', { class: 'library-head' }, h('div', {}, h('h1', { class: 'view-title', text: 'Lists' }), h('p', { class: 'view-subtitle', text: mine.length ? `${plural(mine.length, 'list')}${mine.some((l) => l.shared) ? `, ${mine.filter((l) => l.shared).length} shared with friends` : ''}` : '' })),
        mine.length > 0 && h('div', { class: 'toolbar' }, h('button', { class: 'button button-primary', onclick: create }, 'New list'))),
      mine.length ? h('ul', { class: 'list-cards' }, mine.map((l) => card(l)))
        : h('div', { class: 'empty-state' }, h('div', { class: 'empty-orbit', 'aria-hidden': 'true' }), h('h2', { text: 'Lay your records out' }),
          h('p', { text: 'A list is an open space. Put albums and songs anywhere on it, at any size, and write or draw between them.' }), h('button', { class: 'button button-primary', onclick: create }, 'New list')),
      sharing.flatMap((p) => [h('h2', { class: 'section-title list-from' }, h('span', {}, Friends.face(p, 'friend-face'), `${p.name}’s lists`), h('span', { text: plural(p.lists.length, 'list') })), h('ul', { class: 'list-cards' }, byNewest(p.lists).map((l) => card(l, p)))]));
    if (at) { const again = overview.querySelector(`[data-list="${CSS.escape(at)}"]`); if (again) again.focus({ preventScroll: true }); }
  }

  // ---------------------------------------------------------------------------
  // An open list: looking at it
  // ---------------------------------------------------------------------------
  const icon = (d, size = 18) => h('svg', { viewBox: '0 0 24 24', width: String(size), height: String(size), fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, [].concat(d).map((p) => h('path', { d: p })));
  const ICON = {
    back: 'M14.5 5.5 8 12l6.5 6.5', close: 'M6 6l12 12M18 6 6 18', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
    undo: ['M8 5 4 9l4 4', 'M4 9h10a5.5 5.5 0 0 1 0 11h-3'], redo: ['m16 5 4 4-4 4', 'M20 9H10a5.5 5.5 0 0 0 0 11h3'],
    music: ['M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z', 'M12 10.500a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z'], text: 'M5 7V5h14v2M12 5v14M9.5 19h5', draw: 'M4 17c3-8 6-10 7-7s-3 8 0 8 4-7 9-9', line: 'M5 19 19 5', ring: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16Z',
    look: ['M12 4a8 8 0 1 0 0 16Z', 'M12 4a8 8 0 0 1 0 16'], tidy: ['M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'],
  };

  const world = h('div', { class: 'list-world' });
  const frame = h('div', { class: 'list-frame', hidden: true }, ['nw', 'ne', 'se', 'sw'].map((c) => h('i', { class: `grip grip-${c}`, 'data-grip': 'size' })), h('i', { class: 'grip grip-turn', 'data-grip': 'turn' }));
  const lasso = h('div', { class: 'list-lasso', hidden: true });
  const stage = h('div', { class: 'list-stage', role: 'group', tabindex: '-1' }, world, frame, lasso);
  const said = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const say = (t) => { said.textContent = t; };

  const title = h('input', { class: 'list-title', maxlength: '120', placeholder: 'Name this list', 'aria-label': 'The list’s name', autocomplete: 'off', spellcheck: 'false' });
  const sub = h('p', { class: 'list-sub' });
  const actions = h('div', { class: 'list-actions' });
  const top = h('header', { class: 'list-top' }, h('button', { class: 'icon-button list-back', 'aria-label': 'All lists', title: 'All lists', onclick: () => leave() }, icon(ICON.back)), h('div', { class: 'list-words' }, title, sub), actions);
  const tools = h('div', { class: 'list-tools', role: 'toolbar', 'aria-label': 'Arrange' });
  const picked = h('div', { class: 'list-tools list-picked', role: 'toolbar', 'aria-label': 'What’s selected', hidden: true });
  const low = h('div', { class: 'list-low' }, picked, tools);
  const zoom = h('div', { class: 'list-zoom' },
    h('button', { class: 'icon-button', 'aria-label': 'Show the whole list', title: 'Show the whole list', onclick: () => fit() }, icon(ICON.fit)),
    h('button', { class: 'icon-button', 'aria-label': 'Closer', title: 'Closer', onclick: () => zoomAt(middle(), 1.3, true) }, icon(ICON.plus)),
    h('button', { class: 'icon-button', 'aria-label': 'Farther', title: 'Farther', onclick: () => zoomAt(middle(), 1 / 1.3, true) }, icon(ICON.minus)));
  const empty = h('p', { class: 'list-none', hidden: true });
  const panel = h('aside', { class: 'list-panel', hidden: true });
  const room = h('div', { class: 'list-room', hidden: true }, stage, empty, top, zoom, low, panel, said);
  view.append(overview, room);

  const cam = { x: 0, y: 0, z: 1 }; // the point of the canvas in the middle of the window, and how close
  let trip = 0;
  let els = new Map();   // the things on it, by id, as they're drawn
  let arranging = false;
  let chosen = new Set(); // ids of what's selected
  let side = '';         // the panel that's open: 'stats', 'add', 'look' or ''
  let tool = '';         // what the next drag draws: 'draw', 'line' or ''
  let lit = null;        // what the stats are pointing at: { name, ids }
  const middle = () => ({ x: stage.clientWidth / 2, y: stage.clientHeight / 2 });
  const toCanvas = (p) => { const m = middle(); return { x: cam.x + (p.x - m.x) / cam.z, y: cam.y + (p.y - m.y) / cam.z }; };
  const local = (e) => { const b = stage.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const find = (id) => doc.items.find((it) => it.id === id);

  function look() {
    const m = middle(); const ox = m.x - cam.x * cam.z; const oy = m.y - cam.y * cam.z;
    world.style.transform = `translate(${ox}px, ${oy}px) scale(${cam.z})`; paintSky(stage, doc, { z: cam.z, ox, oy }); drawFrame();
  }
  /** Go to a place on the canvas, calmly. */
  function fly(to, ms = 420) {
    cancelAnimationFrame(trip); const from = { ...cam }; const t0 = performance.now(); if (still.matches || !ms) { Object.assign(cam, to); look(); return; }
    const step = (t) => { const k = clamp((t - t0) / ms, 0, 1); const e = 1 - (1 - k) ** 3; cam.z = from.z * (to.z / from.z) ** e; cam.x = from.x + (to.x - from.x) * e; cam.y = from.y + (to.y - from.y) * e; if (!doc) return; look(); if (k < 1) trip = requestAnimationFrame(step); };
    trip = requestAnimationFrame(step);
  }
  /** The room there is to see it in: under the header, over the tools and beside the panel. */
  function clear() { const w = stage.clientWidth; const t = stage.clientHeight; const beside = side && !PHONE.matches ? panel.offsetWidth : 0; const over = side && PHONE.matches ? panel.offsetHeight : 0; return { x: 24, y: top.offsetHeight + 8, w: w - 48 - beside, h: t - top.offsetHeight - 16 - Math.max(over, arranging ? low.offsetHeight + 24 : 24) }; }
  function frameOn(b, most = 1.25) { const c = clear(); const m = middle(); const z = clamp(Math.min(c.w / b.w, c.h / b.h) * 0.94, 0.04, most); return { z, x: b.x - (c.x + c.w / 2 - m.x) / z, y: b.y - (c.y + c.h / 2 - m.y) / z }; }
  function fit(ms = 420) { fly(frameOn(bounds(doc.items) || { x: 0, y: 0, w: 700, h: 500 }), ms); }
  function zoomAt(p, by, calmly = false) { const z = clamp(cam.z * by, 0.04, 6); const at = toCanvas(p); const m = middle(); const to = { z, x: at.x - (p.x - m.x) / z, y: at.y - (p.y - m.y) / z }; if (calmly) fly(to, 200); else { cancelAnimationFrame(trip); Object.assign(cam, to); look(); } }

  /** Draw again what's on it that changed, in its order. */
  function redraw(all = false) {
    const now = new Map(); const want = [];
    for (const it of doc.items) {
      const { x, y, s, r, ...rest } = it; const sig = JSON.stringify([rest, isArt(it) ? shownAs(it.a, open.of).image : s]); const had = els.get(it.id);
      const one = had && had.sig === sig && !all ? had : { sig, el: dress(draw(it, open.of), it) };
      if (one === had && !had.held) pose(one.el, it); now.set(it.id, one); want.push(one.el);
    }
    for (const [id, one] of els) if (!now.has(id) || now.get(id) !== one) one.el.remove();
    els = now; if (world.firstChild && world.firstChild.classList.contains('list-orbits') !== (doc.backdrop === 'orbits')) world.replaceChildren();
    if (doc.backdrop === 'orbits' && !world.querySelector('.list-orbits')) world.prepend(orbits());
    // Only what's out of order moves in the page: taking an element out and putting it back would lose its focus.
    let at = world.querySelector('.list-orbits'); for (const el of want) { const next = at ? at.nextSibling : world.firstChild; if (next !== el) world.insertBefore(el, next); at = el; }
    marks();
  }
  function dress(el, it) { el.tabIndex = 0; el.setAttribute('role', 'button'); el.setAttribute('aria-label', label(it)); return el; }
  /** Say on each element whether it's selected, or what the stats are pointing at. */
  function marks() {
    world.toggleAttribute('data-lit', Boolean(lit));
    for (const [id, { el }] of els) { el.classList.toggle('is-lit', Boolean(lit && lit.ids.has(id))); if (arranging) el.setAttribute('aria-pressed', String(chosen.has(id))); else el.removeAttribute('aria-pressed'); el.classList.toggle('is-chosen', chosen.has(id)); const n = find(id); el.tabIndex = arranging || (n && isArt(n)) ? 0 : -1; }
    empty.hidden = doc.items.length > 0; empty.textContent = open.of ? 'Nothing on it yet.' : arranging ? 'Add music, or write something.' : 'Nothing on it yet. Arrange it to begin.'; drawFrame();
  }

  function drawTop() {
    const p = open.of ? person(open.of) : null; if (document.activeElement !== title) title.value = open.of ? nameOf(doc) : doc.title; title.readOnly = Boolean(open.of);
    sub.textContent = [p && `By ${p.name}`, countText(doc)].filter(Boolean).join(' · ');
    const toggle = (name, text) => h('button', { class: 'button', 'data-fk': name, 'aria-pressed': String(side === name), onclick: () => openSide(side === name ? '' : name) }, text);
    keepFocus(actions, () => fill(actions,
      !open.of && h('button', { class: 'button list-share', role: 'switch', 'data-fk': 'share', 'aria-checked': String(doc.shared), title: doc.shared ? 'Friends see this list. Click to make it private.' : 'Only you see this list. Click to share it with your friends.', onclick: share }, h('i', { 'aria-hidden': 'true' }), doc.shared ? 'Shared' : 'Private'),
      toggle('stats', 'Stats'),
      !open.of && h('button', { class: 'button', 'data-fk': 'card', title: 'Make a picture of this list to share', onclick: () => { endText(); if (waiting) keep.flush(); Share.open('list', { id: open.id }); } }, Share.icon(), 'Card'),
      open.of ? h('button', { class: 'button', 'data-fk': 'copy', onclick: keepCopy }, 'Save a copy')
        : h('button', { class: `button ${arranging ? 'button-primary' : ''}`, 'data-fk': 'arrange', onclick: () => arrange(!arranging) }, arranging ? 'Done' : 'Arrange')));
  }
  function keepFocus(el, work) { const at = el.contains(document.activeElement) && document.activeElement.dataset.fk; work(); if (at) { const again = el.querySelector(`[data-fk="${CSS.escape(at)}"]`); if (again) again.focus({ preventScroll: true }); } }

  async function share() {
    doc.shared = !doc.shared; drawTop(); keep.flush();
    if (!doc.shared) { toast('Only you see this list now'); return; }
    const f = await eclipse.friends.get().catch(() => null); // what sharing comes to depends on whether anyone can see it
    toast(!f || !f.signedIn ? 'It’ll be shared with your friends once you sign in, in Settings' : f.profiles.length ? 'Your friends can see this list now' : 'Friends you add will see this list');
  }
  async function keepCopy() { const res = await eclipse.lists.save({ ...copy(doc), id: '', shared: false, createdAt: 0, title: nameOf(doc) }); if (res && res.ok) toast(`Saved ${nameOf(doc)} to your lists`, 'Open', () => show(res.list.id)); }

  // ---- Keeping what changed ------------------------------------------------------
  let waiting = false; // something here isn't kept yet
  const keep = debounce(async () => {
    if (!doc || open.of || !waiting) return;
    const sent = doc; const text = JSON.stringify(doc); const res = await eclipse.lists.save(copy(doc));
    if (!res || !res.ok) { toast('Couldn’t keep that change'); return; }
    sent.updatedAt = res.list.updatedAt; if (sent === doc && JSON.stringify({ ...doc, updatedAt: 0 }) === JSON.stringify({ ...JSON.parse(text), updatedAt: 0 })) waiting = false;
    if (sent === doc) count();
  }, 500);
  const soon = () => { waiting = true; keep(); };
  const flush = keep.flush; keep.flush = () => { waiting = true; flush(); };
  let past = []; let ahead = []; let before = ''; // arrangements to go back and forth to, and the one that's kept
  /** The arrangement changed: keep it, and what it was to go back to. */
  function commit(words = '') {
    const now = JSON.stringify(doc.items); if (now === before) { redraw(); return; }
    past.push(before); if (past.length > 120) past.shift(); ahead = []; before = now; redraw(); drawTools(); drawPicked(); drawTop(); soon(); if (words) say(words);
  }
  function step(from, to, words) { if (!from.length) return; to.push(before); before = from.pop(); doc.items = JSON.parse(before); chosen = new Set([...chosen].filter(find)); redraw(); drawTools(); drawPicked(); drawTop(); soon(); say(words); }
  const undo = () => step(past, ahead, 'Undone'); const redo = () => step(ahead, past, 'Redone');

  // ---- Opening and leaving ---------------------------------------------------------
  const listOf = (id, of) => (of ? (person(of) || { lists: [] }).lists || [] : App.lists).find((l) => l.id === id) || null;
  /** Open a list, yours or a friend's. */
  function show(id, of = '', { edit = false } = {}) {
    settle(); const list = listOf(id, of); if (!list) return;
    open = { id, of }; adopt(list); overview.hidden = true; room.hidden = false; arranging = false; chosen = new Set(); tool = ''; lit = null; stats = null; side = ''; panel.hidden = true; panel.replaceChildren(); room.removeAttribute('data-panel');
    if (App.active !== 'lists') App.show('lists');
    drawTop(); arrange(edit); if (!edit) openSide(PHONE.matches ? '' : 'stats', false); requestAnimationFrame(() => { if (doc) fit(0); });
    if (edit) { title.focus(); } else stage.focus({ preventScroll: true });
  }
  function adopt(list) { doc = copy(list); before = JSON.stringify(doc.items); past = []; ahead = []; waiting = false; chosen = new Set([...chosen].filter(find)); stage.setAttribute('aria-label', nameOf(doc)); redraw(); }
  async function create() { const res = await eclipse.lists.save({ title: '', items: [], backdrop: 'stars' }); if (!res || !res.ok) { toast('Couldn’t make a list'); return; } App.lists = [...App.lists.filter((l) => l.id !== res.list.id), res.list]; show(res.list.id, '', { edit: true }); openSide(PHONE.matches ? '' : 'add'); title.focus(); }
  /** Keep what's being done. A list made and left with nothing on it wasn't one. */
  function settle() {
    endText(); if (!doc || open.of) return; if (waiting) keep.flush();
    if (!doc.items.length && !doc.title && !doc.note) { eclipse.lists.remove(doc.id); App.lists = App.lists.filter((l) => l.id !== doc.id); }
  }
  function leave() { const was = open; settle(); open = null; doc = null; arranging = false; side = ''; cancelAnimationFrame(trip); tooltip.hidden = true; room.hidden = true; overview.hidden = false; laid = ''; drawOverview(); const at = was && overview.querySelector(`[data-list="${CSS.escape(`${was.of}/${was.id}`)}"]`); if (at) at.focus({ preventScroll: true }); }
  async function remove() {
    const { id } = open; const name = nameOf(doc); waiting = false; keep.cancel(); const list = copy(doc); await eclipse.lists.remove(id); App.lists = App.lists.filter((l) => l.id !== id); doc = null; open = { id, of: '' }; leave();
    toast(`Deleted ${name}`, 'Undo', async () => { const res = await eclipse.lists.save(list); if (res && res.ok) toast(`${name} is back`); });
  }

  function update() {
    if (!open) { drawOverview(); return; }
    const list = listOf(open.id, open.of);
    if (!list) { if (waiting) return; const name = nameOf(doc); const { of } = open; doc = null; leave(); toast(`${name} isn’t ${of ? 'shared' : 'there'} any more`); return; }
    // Changed on another device, or by its owner. Not while something here is still on its way, or in hand.
    if (list.updatedAt !== doc.updatedAt && !waiting && !grab && !typing) adopt(list); else redraw();
    drawTop(); count(); if (side === 'add') drawFound();
  }

  // ---------------------------------------------------------------------------
  // Arranging
  // ---------------------------------------------------------------------------
  function arrange(on) {
    arranging = on && !open.of; if (!arranging) { endText(); chosen = new Set(); tool = ''; if (side === 'add' || side === 'look') openSide(PHONE.matches ? '' : 'stats'); }
    room.toggleAttribute('data-arranging', arranging); if (arranging) { light(null); if (side === 'stats') openSide(''); } low.hidden = !arranging; drawTop(); drawTools(); drawPicked(); marks(); tooltip.hidden = true;
  }
  function drawTools() {
    if (!arranging) return; const big = !PHONE.matches;
    const btn = (key, text, icons, fn, more = {}) => h('button', { class: 'list-tool', 'data-fk': key, 'aria-label': text, title: text, onclick: fn, ...more }, icon(icons), big && more['data-say'] !== undefined && h('span', { text }));
    const holds = (name) => ({ 'aria-pressed': String(tool === name), 'data-say': '' }); const sheet = (name) => ({ 'aria-pressed': String(side === name), 'data-say': '' });
    keepFocus(tools, () => fill(tools,
      btn('add', 'Music', ICON.music, () => openSide(side === 'add' ? '' : 'add'), sheet('add')), btn('text', 'Words', ICON.text, addText, { 'data-say': '' }),
      btn('draw', 'Draw', ICON.draw, () => hold('draw'), holds('draw')), btn('line', 'Line', ICON.line, () => hold('line'), holds('line')), btn('ring', 'Ring', ICON.ring, addRing, { 'data-say': '' }), h('i', { class: 'list-gap' }),
      btn('look', 'Look', ICON.look, () => openSide(side === 'look' ? '' : 'look'), sheet('look')),
      btn('tidy', chosen.size > 1 ? 'Line up what’s selected' : 'Line everything up', ICON.tidy, tidy, { disabled: doc.items.filter(isArt).length < 2 }),
      btn('undo', 'Undo', ICON.undo, undo, { disabled: !past.length }), btn('redo', 'Redo', ICON.redo, redo, { disabled: !ahead.length })));
    stage.dataset.tool = tool;
  }
  function hold(name) { tool = tool === name ? '' : name; choose([]); drawTools(); say(tool ? 'Drag on the canvas to draw' : ''); }
  const these = () => doc.items.filter((it) => chosen.has(it.id));
  function choose(ids, add = false) { if (!add) chosen = new Set(ids); else for (const id of ids) { if (chosen.has(id)) chosen.delete(id); else chosen.add(id); } marks(); drawPicked(); }

  /** The tools for what's selected, by what it is. */
  function drawPicked() {
    const list = arranging ? these() : []; picked.hidden = !list.length; if (!list.length) return;
    const all = (test) => list.every(test); const set = (changes) => () => { for (const it of list) for (const [k, v] of Object.entries(changes)) if (k in it) it[k] = v; commit(); };
    const pair = (name, options, value) => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': name }, options.map(([v, text]) => h('button', { class: 'seg-item', role: 'radio', 'data-fk': `${name}-${v}`, 'aria-checked': String(value(v)), onclick: set({ [name === 'Shown as' ? 'look' : name === 'Face' ? 'face' : name === 'Shade' ? 'soft' : name === 'Stroke' ? 'dash' : 's']: v }) }, text)));
    const btn = (key, text, fn) => h('button', { class: 'button button-sm', 'data-fk': key, onclick: fn }, text); const inks = all((it) => it.kind === 'line' || it.kind === 'ring');
    keepFocus(picked, () => fill(picked,
      list.length > 1 && h('span', { class: 'muted', text: `${list.length} selected` }),
      all(isArt) && pair('Shown as', [['sleeve', 'Sleeve'], ['record', 'Record']], (v) => all((it) => it.look === v)),
      all(isArt) && h('button', { class: 'button button-sm', 'data-fk': 'named', 'aria-pressed': String(all((it) => it.named)), onclick: set({ named: !all((it) => it.named) }) }, 'Name'),
      all((it) => it.kind === 'text') && list.length === 1 && btn('edit', 'Edit', () => editText(list[0])),
      all((it) => it.kind === 'text') && pair('Face', [['display', 'Display'], ['plain', 'Plain']], (v) => all((it) => it.face === v)),
      all((it) => !isArt(it)) && pair('Shade', [[false, 'White'], [true, 'Gray']], (v) => all((it) => it.soft === v)),
      inks && pair('Stroke', [[false, 'Solid'], [true, 'Dashed']], (v) => all((it) => it.dash === v)),
      all((it) => it.kind === 'line') && pair('Thickness', [[1.5, 'Thin'], [4, 'Thick']], (v) => all((it) => it.s === v)),
      btn('front', 'To front', () => { doc.items = [...doc.items.filter((it) => !chosen.has(it.id)), ...these()]; commit('Brought to the front'); }),
      btn('back', 'To back', () => { doc.items = [...these(), ...doc.items.filter((it) => !chosen.has(it.id))]; commit('Sent to the back'); }),
      btn('twice', 'Duplicate', duplicate), btn('remove', 'Remove', removeChosen)));
  }
  const full = (n = 1) => { if (doc.items.length + n <= MOST) return false; toast(`A list holds up to ${MOST} things`); return true; };
  function duplicate() { const made = these().map((it) => ({ ...copy(it), id: newId(), x: it.x + 24, y: it.y + 24 })); if (!made.length || full(made.length)) return; doc.items.push(...made); chosen = new Set(made.map((it) => it.id)); commit('Duplicated'); }
  function removeChosen() { const n = chosen.size; if (!n) return; doc.items = doc.items.filter((it) => !chosen.has(it.id)); chosen = new Set(); commit(`Removed ${n}`); stage.focus({ preventScroll: true }); }

  /** The frame round what's selected. One thing's is tilted with it; several share a straight one. */
  function drawFrame() {
    const list = arranging && !typing ? these() : []; frame.hidden = !list.length; if (!list.length) return;
    let b; let r = 0; if (list.length === 1) { const [it] = list; const e = half(it); const t = (it.r * Math.PI) / 180; r = it.r; b = { x: it.x - Math.sin(t) * e.dy, y: it.y + Math.cos(t) * e.dy, w: e.w * 2, h: e.h * 2 }; } else b = bounds(list);
    const m = middle(); const w = b.w * cam.z + 12; const t = b.h * cam.z + 12; frame.style.width = `${w}px`; frame.style.height = `${t}px`;
    frame.style.transform = `translate(${m.x + (b.x - cam.x) * cam.z - w / 2}px, ${m.y + (b.y - cam.y) * cam.z - t / 2}px) rotate(${r}deg)`;
  }

  // ---- With a mouse or fingers ---------------------------------------------------------
  let grab = null; // what's being dragged: { kind: 'pan' | 'move' | 'size' | 'turn' | 'lasso' | 'draw' | 'line', from, … }
  let pinch = null; const fingers = new Map();
  const spread = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) }; };
  const posed = (list) => { for (const it of list) { const one = els.get(it.id); if (one) pose(one.el, it); } drawFrame(); };

  stage.addEventListener('pointerdown', (e) => {
    if (!doc || (e.button && e.button !== 1)) return; if (typing && typing.el.contains(e.target)) return; endText(); const p = local(e); tooltip.hidden = true; cancelAnimationFrame(trip);
    if (e.isPrimary) fingers.clear(); fingers.set(e.pointerId, p); stage.setPointerCapture(e.pointerId);
    if (fingers.size === 2) { letGo(true); pinch = spread(); return; }
    const at = toCanvas(p); const grip = e.target.dataset.grip; const on = e.target.closest('.it'); const id = on && on.dataset.id; e.preventDefault(); (on || stage).focus({ preventScroll: true });
    if (!arranging || e.button === 1) { grab = { kind: 'pan', p, cam: { ...cam }, id }; return; }
    if (tool) { grab = { kind: tool, pts: [[at.x, at.y]], el: world.appendChild(h('svg', { class: 'it-ink list-drawing', width: '1', height: '1' }, h('path', ink({}, 1.5)))) }; return; }
    if (grip) { const list = these(); const c = list.length === 1 ? { x: list[0].x, y: list[0].y } : bounds(list); grab = { kind: grip, c, was: copy(list), d: Math.max(4, Math.hypot(at.x - c.x, at.y - c.y)), a: Math.atan2(at.y - c.y, at.x - c.x) }; return; }
    if (id) { const had = chosen.has(id); if (e.shiftKey) choose([id], true); else if (!had) choose([id]); grab = { kind: 'move', id, at, p, had: had && !e.shiftKey, was: copy(these()) }; return; }
    grab = e.shiftKey ? { kind: 'lasso', p, had: [...chosen] } : { kind: 'pan', p, cam: { ...cam } };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!doc) return; const p = local(e); if (fingers.has(e.pointerId)) fingers.set(e.pointerId, p);
    if (pinch) { if (fingers.size === 2) { const n = spread(); cam.x -= (n.x - pinch.x) / cam.z; cam.y -= (n.y - pinch.y) / cam.z; zoomAt(n, n.d / pinch.d); pinch = n; } return; }
    if (!grab) { hover(e); return; } const at = toCanvas(p);
    if (!grab.far && grab.p && Math.hypot(p.x - grab.p.x, p.y - grab.p.y) < (e.pointerType === 'touch' ? 9 : 4)) return; grab.far = true;
    if (grab.kind === 'pan') { stage.dataset.moving = ''; cam.x = grab.cam.x - (p.x - grab.p.x) / cam.z; cam.y = grab.cam.y - (p.y - grab.p.y) / cam.z; look(); return; }
    if (grab.kind === 'lasso') { const [l, t, r, b] = [Math.min(p.x, grab.p.x), Math.min(p.y, grab.p.y), Math.max(p.x, grab.p.x), Math.max(p.y, grab.p.y)]; lasso.hidden = false; Object.assign(lasso.style, { transform: `translate(${l}px, ${t}px)`, width: `${r - l}px`, height: `${b - t}px` }); const a = toCanvas({ x: l, y: t }); const z = toCanvas({ x: r, y: b }); chosen = new Set([...grab.had, ...doc.items.filter((it) => it.x > a.x && it.x < z.x && it.y > a.y && it.y < z.y).map((it) => it.id)]); marks(); return; }
    if (grab.pts) { if (grab.kind === 'line') grab.pts[1] = e.shiftKey ? straight(grab.pts[0], [at.x, at.y]) : [at.x, at.y]; else { const last = grab.pts[grab.pts.length - 1]; if (Math.hypot(at.x - last[0], at.y - last[1]) * cam.z > 3) grab.pts.push([at.x, at.y]); } if (grab.pts.length > 1) grab.el.firstChild.setAttribute('d', pathOf(grab.pts)); return; }
    if (grab.kind === 'move') { let dx = at.x - grab.at.x; let dy = at.y - grab.at.y; if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; } for (const o of grab.was) Object.assign(find(o.id), { x: o.x + dx, y: o.y + dy }); posed(these()); return; }
    const k = grab.kind === 'size' ? clamp(Math.hypot(at.x - grab.c.x, at.y - grab.c.y) / grab.d, 0.05, 20) : 1; let turn = grab.kind === 'turn' ? ((Math.atan2(at.y - grab.c.y, at.x - grab.c.x) - grab.a) * 180) / Math.PI : 0;
    if (turn) { const now = grab.was.length === 1 ? grab.was[0].r + turn : turn; const near = Math.round(now / 15) * 15; if (e.shiftKey || (near % 90 === 0 && Math.abs(now - near) < 3)) turn += near - now; } // straight is easy to find; Shift turns by fifteens
    resize(grab.was, grab.c, k, turn); redrawSized(); posed(these());
  });
  const straight = (a, b) => { const t = Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) / (Math.PI / 12)) * (Math.PI / 12); const d = Math.hypot(b[0] - a[0], b[1] - a[1]); return [a[0] + Math.cos(t) * d, a[1] + Math.sin(t) * d]; };
  const turned = (r) => ((((r + 180) % 360) + 360) % 360) - 180;
  /** Make things `k` times as big and turn them, all about one point, from how they were. */
  function resize(was, c, k, turn) {
    const t = (turn * Math.PI) / 180; const limit = { album: [48, 1200], song: [48, 1200], text: [8, 400], ring: [24, 8000] };
    for (const o of was) { const it = find(o.id); const x = (o.x - c.x) * k; const y = (o.y - c.y) * k; it.x = c.x + x * Math.cos(t) - y * Math.sin(t); it.y = c.y + x * Math.sin(t) + y * Math.cos(t); it.r = turned(o.r + turn); if (it.kind === 'line') it.pts = o.pts.map(([a, b]) => [a * k, b * k]); else it.s = clamp(o.s * k, ...limit[it.kind]); }
  }
  /** Lines and rings are drawn at their size, so a new size is a new drawing. */
  function redrawSized() { if (these().some((it) => !isArt(it))) redraw(); }
  function letGo(cancel = false) {
    const g = grab; grab = null; delete stage.dataset.moving; lasso.hidden = true; if (!g) return; if (g.el) g.el.remove();
    if (cancel) { if (g.was) { for (const o of g.was) Object.assign(find(o.id), o); redraw(); } return; }
    if (g.pts) { addLine(g.pts); return; }
    if (g.was && g.far) commit(); else if (g.kind === 'lasso') drawPicked();
  }
  const up = (e) => {
    fingers.delete(e.pointerId); if (pinch) { if (!fingers.size) pinch = null; return; } const g = grab; if (!g || !doc) return; letGo(e.type === 'pointercancel'); if (e.type === 'pointercancel' || g.far) return;
    if (g.kind === 'pan') { if (g.id && !arranging) openItem(find(g.id)); else if (arranging) choose([]); } else if (g.kind === 'move' && g.had && chosen.size > 1) choose([g.id]); // one of several, clicked: just it
  };
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  stage.addEventListener('dblclick', (e) => { const at = document.elementFromPoint(e.clientX, e.clientY); const on = doc && at && at.closest('.it'); /* the canvas holds the pointer, so the event itself names only it */ const it = on && find(on.dataset.id); if (arranging && it && it.kind === 'text') editText(it); else if (!on && !tool) zoomAt(local(e), 1.8, true); });
  // A screen reader presses things without a pointer.
  stage.addEventListener('click', (e) => { const on = doc && !e.detail && e.target.closest('.it'); if (!on || typing) return; if (arranging) choose([on.dataset.id], true); else openItem(find(on.dataset.id)); });
  stage.addEventListener('wheel', (e) => { if (!doc || (typing && typing.el.contains(e.target))) return; e.preventDefault(); tooltip.hidden = true; if (e.shiftKey) { cancelAnimationFrame(trip); cam.x += (e.deltaX || e.deltaY) / cam.z; look(); } else zoomAt(local(e), Math.exp(-e.deltaY * (e.ctrlKey ? 0.008 : 0.0014))); }, { passive: false });
  stage.addEventListener('pointerleave', () => { tooltip.hidden = true; });
  // Tab can land on something out of sight: the canvas goes to it, rather than the browser scrolling the page to it.
  stage.addEventListener('focusin', (e) => { stage.scrollTop = 0; stage.scrollLeft = 0; const it = doc && e.target.dataset.id && find(e.target.dataset.id); if (!it || grab || !e.target.matches(':focus-visible')) return; const c = clear(); const m = middle(); const x = m.x + (it.x - cam.x) * cam.z; const y = m.y + (it.y - cam.y) * cam.z; if (x < c.x || x > c.x + c.w || y < c.y || y > c.y + c.h) fly({ ...cam, x: it.x, y: it.y }); });
  new ResizeObserver(() => { if (doc && !room.hidden) look(); }).observe(stage);

  function hover(e) {
    if (TOUCH.matches || arranging) return; const on = e.target.closest && e.target.closest('.it'); const it = on && find(on.dataset.id); stage.toggleAttribute('data-over', Boolean(it && isArt(it))); if (!it || !isArt(it)) { tooltip.hidden = true; return; }
    const mine = entry(it.a); const a = shownAs(it.a, open.of); const p = open.of && person(open.of); const theirs = p && it.kind === 'album' && (p.albums.find((x) => x.id === it.a.id) || {}).rating; const own = it.kind === 'song' ? scoreOf(it) : (mine && mine.rating) || 0;
    tooltip.replaceChildren(h('strong', { text: it.kind === 'song' ? it.song.title : a.title }), h('div', { class: 'tip-line', text: it.kind === 'song' ? `${it.song.artist || a.artist}, on ${a.title}` : [a.artist, a.year].filter(Boolean).join(', ') }), ...[theirs && `${p.name}: ${formatRating(theirs)}★`, own && (it.kind === 'song' ? `You: ${own} out of 10` : `You: ${formatRating(own)}★`)].filter(Boolean).map((text) => h('div', { class: 'tip-line', text })));
    tooltip.hidden = false; const x = clamp(e.clientX + 14, 8, innerWidth - tooltip.offsetWidth - 8); const y = clamp(e.clientY + 18, 8, innerHeight - tooltip.offsetHeight - 8); tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  const plain = (t) => String(t).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
  const scoreOf = (it) => { const a = entry(it.a); const i = a ? a.tracks.findIndex((t) => plain(t.title) === plain(it.song.title)) : -1; const sc = i >= 0 && (a.trackScores || [])[i]; return (sc && sc.r) || 0; };
  function openItem(it) { if (!it || !isArt(it)) return; tooltip.hidden = true; const mine = entry(it.a); if (mine) { Drawer.open(mine.id); return; } const p = open.of && person(open.of); const theirs = p && p.albums.find((x) => x.id === it.a.id); Drawer.openExternal({ ...it.a, type: 'Album', rating: null, plays: 0, ...theirs }, p ? p.name : ''); }

  // ---- With the keyboard ------------------------------------------------------------------
  stage.addEventListener('keydown', (e) => {
    if (!doc || typing) return; const id = e.target.dataset.id; const mod = e.ctrlKey || e.metaKey; const key = e.key.toLowerCase();
    const go = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key]; const done = () => { e.preventDefault(); e.stopPropagation(); };
    if ((key === 'enter' || key === ' ') && id) { done(); const it = find(id); if (!arranging) openItem(it); else if (key === 'enter' && it.kind === 'text' && chosen.has(id)) editText(it); else choose([id], e.shiftKey || chosen.has(id)); return; }
    if (arranging && mod && key === 'a') { done(); choose(doc.items.map((it) => it.id)); return; }
    if (arranging && mod && key === 'd') { done(); duplicate(); return; }
    if (arranging && (key === 'delete' || key === 'backspace') && chosen.size) { done(); removeChosen(); return; }
    if (go && arranging && chosen.size) { done(); const n = e.shiftKey ? 10 : 1; for (const it of these()) { it.x += go[0] * n; it.y += go[1] * n; } posed(these()); nudged(); return; }
    if (go) { done(); fly({ ...cam, x: cam.x + (go[0] * 80) / cam.z, y: cam.y + (go[1] * 80) / cam.z }, 160); return; }
    if (!mod && (key === '+' || key === '=')) zoomAt(middle(), 1.3, true); else if (!mod && key === '-') zoomAt(middle(), 1 / 1.3, true); else if (!mod && key === '0') fit();
  });
  const nudged = debounce(() => { if (doc) commit(); }, 400); // a run of arrow keys is one change
  document.addEventListener('keydown', (e) => {
    if (App.active !== 'lists' || !doc || document.querySelector('dialog[open], .wrapped-overlay')) return; const field = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && arranging && !field && /^[zy]$/i.test(e.key)) { e.preventDefault(); if (e.key.toLowerCase() === 'y' || e.shiftKey) redo(); else undo(); return; }
    if (e.key !== 'Escape' || Drawer.isOpen || field) return;
    if (grab) letGo(true); else if (tool) hold(tool); else if (chosen.size) choose([]); else if (lit) light(null); else if (side && side !== 'stats') openSide(''); else if (arranging) arrange(false); else leave();
  }, true);

  // ---- Putting things on it ------------------------------------------------------------------
  /** Somewhere near the middle of what you see with room for something this big. */
  function spot(items, size, at) {
    const near = items.filter((it) => it.kind !== 'line' && it.kind !== 'ring').map((it) => { const b = half(it); return { x: it.x, y: it.y, w: b.w, h: b.h }; }); const gap = 16;
    const clearAt = (x, y) => near.every((o) => Math.abs(o.x - x) >= o.w + size / 2 + gap || Math.abs(o.y - y) >= o.h + size / 2 + gap);
    for (let ring = 0; ring < 60; ring++) { const n = ring ? ring * 8 : 1; for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; const x = at.x + Math.cos(t) * ring * size * 0.4; const y = at.y + Math.sin(t) * ring * size * 0.4; if (clearAt(x, y)) return { x: Math.round(x), y: Math.round(y) }; } }
    return at;
  }
  const usual = (items) => { const s = items.filter(isArt).map((it) => it.s).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 180; };
  const center = () => { const c = clear(); return toCanvas({ x: c.x + c.w / 2, y: c.y + c.h / 2 }); };
  function artItem(items, a, song, at) { const s = usual(items); return { id: newId(), kind: song ? 'song' : 'album', ...spot(items, s, at), r: 0, s, a: remember(a), ...(song ? { song: { title: song.title, artist: song.artist || '', ms: song.ms || 0 } } : {}), look: 'sleeve', named: Boolean(song) }; }
  const onIt = (items, a, song) => items.find((it) => it.kind === (song ? 'song' : 'album') && sameAlbum(it.a, a) && (!song || plain(it.song.title) === plain(song.title)));
  function add(a, song = null) {
    const had = onIt(doc.items, a, song); if (had) { doc.items = doc.items.filter((it) => it !== had); chosen.delete(had.id); commit(`Took ${song ? song.title : a.title} off`); drawFound(); return; }
    if (full()) return; const it = artItem(doc.items, a, song, center()); doc.items.push(it); commit(`Added ${song ? song.title : a.title}`); drawFound();
    const c = clear(); const m = middle(); const x = m.x + (it.x - cam.x) * cam.z; const y = m.y + (it.y - cam.y) * cam.z; const r = (it.s / 2) * cam.z; if (x - r < c.x || x + r > c.x + c.w || y - r < c.y || y + r > c.y + c.h) fit();
    if (!entry(a) && !a.image) picture(it);
  }
  /** A song from outside your library comes without its album's cover, year or genres: look the album up. */
  async function picture(it) {
    const list = doc; const res = await eclipse.albums.search(`${it.a.title} ${it.a.artist}`, 'all').catch(() => null); const found = res && res.ok && res.results.find((x) => plain(x.title) === plain(it.a.title) && plain(x.artist) === plain(it.a.artist)); if (!found || doc !== list) return;
    const now = find(it.id); if (now) { now.a = { ...now.a, ...remember(found) }; before = JSON.stringify(doc.items); redraw(); soon(); }
  }
  function addText() { if (full()) return; tool = ''; const at = center(); const it = { id: newId(), kind: 'text', ...at, r: 0, s: 40, text: 'Your words', face: 'display', soft: false }; doc.items.push(it); choose([it.id]); redraw(); editText(it, true); }
  function addRing() { if (full()) return; tool = ''; const b = bounds(these()); const at = b || center(); const it = { id: newId(), kind: 'ring', x: at.x, y: at.y, r: 0, s: b ? clamp(Math.hypot(b.w, b.h) * 1.08, 24, 8000) : 320, dash: false, soft: false }; if (b) doc.items.unshift(it); else doc.items.push(it); chosen = new Set([it.id]); commit(b ? 'A ring round what was selected' : 'Added a ring'); }
  /** Fewer points for the same line: those a straight stretch doesn't need go. */
  function thin(pts, off) { if (pts.length < 3) return pts; const [ax, ay] = pts[0]; const [bx, by] = pts[pts.length - 1]; const l = Math.hypot(bx - ax, by - ay) || 1; let far = 0; let at = 0; pts.forEach(([x, y], i) => { const d = l === 1 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / l; if (d > far) { far = d; at = i; } }); return far > off ? [...thin(pts.slice(0, at + 1), off).slice(0, -1), ...thin(pts.slice(at), off)] : [pts[0], pts[pts.length - 1]]; }
  function addLine(pts) {
    const long = pts.length > 1 && Math.max(...pts.map((p) => Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]))); if (!long || long * cam.z < 6 || full()) return;
    let off = 0.8 / cam.z; let few = thin(pts, off); while (few.length > 240) { off *= 1.6; few = thin(pts, off); }
    const xs = few.map((p) => p[0]); const ys = few.map((p) => p[1]); const x = (Math.min(...xs) + Math.max(...xs)) / 2; const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    doc.items.push({ id: newId(), kind: 'line', x, y, r: 0, s: clamp(1.5 / Math.min(1, cam.z), 1.5, 4), pts: few.map((p) => [p[0] - x, p[1] - y]), dash: false, soft: false }); commit('Added a line');
  }
  let typing = null; // words being written: { it, el }
  function editText(it, all = false) {
    endText(); const el = els.get(it.id).el.querySelector('.it-text'); typing = { it, el, was: it.text }; el.contentEditable = 'plaintext-only'; if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'; el.setAttribute('role', 'textbox'); el.setAttribute('aria-label', 'Your words'); drawFrame();
    el.focus({ preventScroll: true }); const range = document.createRange(); range.selectNodeContents(el); if (!all) range.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    el.addEventListener('blur', endText, { once: true }); el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); endText(); stage.focus({ preventScroll: true }); } });
  }
  function endText() {
    if (!typing) return; const { it, el } = typing; typing = null; const text = el.innerText.replace(/\u00a0/g, ' ').replace(/\n$/, '').slice(0, 600).trim(); const one = els.get(it.id); if (one) one.sig = ''; // drawn afresh: the browser may have left its own elements in it
    if (text) it.text = text; else { doc.items = doc.items.filter((x) => x !== it); chosen.delete(it.id); } commit(); drawPicked();
  }
  /** Line the records up in rows, straight and in the order they're in now. All of them, or the ones selected. */
  function tidy() {
    const some = these().filter(isArt); const list = some.length > 1 ? some : doc.items.filter(isArt); if (list.length < 2) return; const b = bounds(list); const size = Math.max(...list.map((it) => it.s)); const named = list.some((it) => it.named); const song = list.some((it) => it.kind === 'song' && it.look !== 'record');
    const wide = size * (song ? 1.3 : 1.12); const tall = size * (named ? 1.42 : 1.12); const across = Math.max(1, Math.round(Math.sqrt((list.length * tall * 1.4) / wide))); const down = Math.ceil(list.length / across);
    const rows = [...list].sort((p, q) => p.y - q.y); const order = []; for (let i = 0; i < rows.length; i += across) order.push(...rows.slice(i, i + across).sort((p, q) => p.x - q.x));
    order.forEach((it, i) => { const row = Math.floor(i / across); const n = row === down - 1 ? list.length - row * across : across; it.x = Math.round(b.x + ((i % across) - (n - 1) / 2) * wide); it.y = Math.round(b.y + (row - (down - 1) / 2) * tall); it.r = 0; });
    world.dataset.easing = ''; commit('Lined up'); setTimeout(() => { delete world.dataset.easing; }, 420); fit();
  }

  // ---------------------------------------------------------------------------
  // The panel: stats, music to add, or how it looks
  // ---------------------------------------------------------------------------
  function openSide(name, move = true) {
    const changed = Boolean(side) !== Boolean(name); side = name; tool = ''; panel.hidden = !name; room.toggleAttribute('data-panel', Boolean(name)); if (name !== 'stats') light(null); panel.replaceChildren(); panel.scrollTop = 0; drawTop(); drawTools(); if (name === 'stats') { drawStats(); count(); } else if (name === 'add') drawAdd(); else if (name === 'look') drawLook();
    if (name) panel.setAttribute('aria-label', { stats: 'Stats', add: 'Add music', look: 'How it looks' }[name]); if (move && changed && doc.items.length) fit(); // there's more room, or less
  }
  const panelHead = (text) => h('div', { class: 'list-panel-head' }, h('h2', { text }), h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => openSide('') }, icon(ICON.close)));

  // ---- Stats ----
  let stats = null; let asked = 0;
  const count = debounce(async () => {
    if (!doc || side !== 'stats') return; const n = ++asked; const list = doc; const res = await eclipse.lists.stats(open.id, open.of).catch(() => null); if (n !== asked || doc !== list || !res || !res.ok) return;
    stats = res.stats; if (!(panel.contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA')) drawStats();
  }, 120);
  eclipse.listening.onChange(() => { if (App.active === 'lists') count(); });
  /** Light up some of what's on the list, and dim the rest. Again, or none, lets it go. */
  function light(name, test) { lit = !name || (lit && lit.name === name) ? null : { name, ids: new Set(doc.items.filter((it) => isArt(it) && test(it)).map((it) => it.id)) }; if (!doc) return; marks(); for (const b of panel.querySelectorAll('[data-light]')) b.setAttribute('aria-pressed', String(Boolean(lit && lit.name === b.dataset.light))); }
  /** Go to one thing on the list, and light it. */
  function goTo(id) { const it = find(id); if (!it) return; lit = null; light(`one:${id}`, (x) => x.id === id); fly(frameOn({ ...bounds([it]), w: it.s * 2.6, h: it.s * 2.6 })); if (PHONE.matches) openSide(''); }
  const hours = (min) => (min >= 60 ? `${Math.floor(min / 60).toLocaleString()} h ${min % 60} min` : `${min} min`);

  function spreadOf(s, who) {
    const most = Math.max(1, ...s.spread);
    return h('div', { class: 'list-spread', role: 'img', 'aria-label': `${who}: ${s.spread.map((n, i) => n && `${n} at ${formatRating(i + 1)}`).filter(Boolean).join(', ')}` }, s.spread.map((n, i) => h('span', { title: `${n.toLocaleString()} at ${formatRating(i + 1)}` }, h('i', { style: { height: `${(n / most) * 100}%` } }), h('small', { text: i % 2 ? formatRating(i + 1) : '' }))));
  }
  function rows(list, of, name, test) {
    const most = Math.max(1, ...list.map((r) => r[1]));
    return h('ol', { class: 'bars' }, list.map(([key, n]) => h('li', {}, h('button', { class: 'bar-row', 'data-light': `${of}:${key}`, 'aria-pressed': String(Boolean(lit && lit.name === `${of}:${key}`)), title: 'Show which', onclick: () => light(`${of}:${key}`, (it) => test(it, key)) },
      h('span', { class: 'bar-name', text: name(key) }), h('span', { class: 'bar-track' }, h('span', { class: 'bar-fill', style: { width: `${(n / most) * 100}%` } })), h('span', { class: 'bar-value', text: n.toLocaleString() })))));
  }
  const fact = (name, value, more = '') => h('div', { class: 'fact' }, h('dt', { text: name }), h('dd', {}, h('strong', { text: value }), more && h('span', { text: more })));
  function drawStats() {
    if (side !== 'stats' || !doc) return; const p = open.of ? person(open.of) : null; const s = stats; const at = panel.scrollTop; const focus = document.activeElement && panel.contains(document.activeElement) ? document.activeElement.dataset.light || document.activeElement.dataset.go : '';
    const note = open.of ? doc.note && h('p', { class: 'list-note', text: doc.note }) : h('textarea', { class: 'review list-note', rows: '2', maxlength: '2000', placeholder: 'What’s this list about?', 'aria-label': 'About this list', oninput: (e) => { doc.note = e.target.value; soon(); } }); if (note && !open.of) note.value = doc.note;
    const total = s ? s.albums + s.songs : 0; const go = (id) => { const it = find(id); return it && h('button', { title: label(it), 'aria-label': label(it), 'data-go': id, onclick: () => goTo(id) }, cover(shownAs(it.a, open.of))); }; const name = (id) => { const it = find(id); return it ? (it.kind === 'song' ? it.song.title : shownAs(it.a, open.of).title) : ''; };
    const ratedText = (v, who) => `${who} rated ${v.rated === total ? (total === 1 ? 'it' : `all ${total}`) : `${v.rated} of ${total}`}`;
    const scores = (v, head, who) => v.rated > 0 && h('section', {}, h('h3', { class: 'label', text: head }), h('p', { class: 'list-mean' }, h('strong', { text: stars(v.average) }), h('span', { text: ratedText(v, who) })), spreadOf(v, head));
    const mine = App.albums.filter((a) => a.genres.length); const tagged = doc.items.filter(isArt).map((it) => ({ rating: (entry(it.a) || {}).rating || null, genres: genresOf(it, open.of) })).filter((a) => a.genres.length); const like = mine.length >= 3 && tagged.length >= 3 ? Math.round(Taste.similarity(mine, tagged) * 100) : null;
    const left = s ? total - s.played : 0;
    fill(panel, panelHead('Stats'), note, !s ? null : !total ? h('p', { class: 'muted', text: 'Put some music on it and its stats show here.' }) : [
      p && scores(s.theirs, `${p.name}’s ratings`, p.name), scores(s.yours, p ? 'Your ratings' : 'Ratings', 'You'), !s.yours.rated && !(p && s.theirs.rated) && h('p', { class: 'muted', text: 'Nothing on it is rated yet.' }),
      s.best.length > 0 && h('section', {}, h('h3', { class: 'label', text: 'Highest rated' }), h('div', { class: 'list-best' }, s.best.map(go))),
      h('dl', { class: 'facts list-facts' },
        fact('On it', [s.albums && plural(s.albums, 'album'), s.songs && plural(s.songs, 'song')].filter(Boolean).join(', '), `${plural(s.artists, 'artist')}${s.artist[1] > 1 ? `, most by ${s.artist[0]}` : ''}`),
        s.from && fact('From', s.from === s.to ? String(s.from) : `${s.from} to ${s.to}`),
        s.ms > 0 && fact('Runs', hours(Math.round(s.ms / 60000)), s.timed < total ? `the ${s.timed} with known lengths` : ''),
        fact(s.mine === total ? 'In your library' : 'You have', s.mine === total ? 'All of it' : `${s.mine} of ${total}`),
        fact('You’ve played it', s.plays ? plural(s.plays, 'time') : 'Not yet', [s.minutes && hours(s.minutes), s.plays && left > 0 && `${left} not played yet`].filter(Boolean).join(', ')),
        s.most && fact('Most played', name(s.most[0]), plural(s.most[1], 'play')),
        like !== null && fact('Like your library', `${like}%`, 'by genre')),
      s.genres.length > 0 && h('section', {}, h('h3', { class: 'label' }, 'Genres', s.tagged < total && h('span', { class: 'label-note', text: `${s.tagged} of ${total} have any` })), rows(s.genres, 'genre', (g) => Orbits.genreName(g), (it, g) => genresOf(it, open.of).some((x) => x.name === g))),
      s.decades.length > 1 && h('section', {}, h('h3', { class: 'label', text: 'Decades' }), rows(s.decades, 'decade', (d) => `${d}s`, (it, d) => Math.floor(yearOf(it) / 10) * 10 === d)),
    ]);
    panel.scrollTop = at; if (focus) { const again = panel.querySelector(`[data-light="${CSS.escape(focus)}"], [data-go="${CSS.escape(focus)}"]`); if (again) again.focus({ preventScroll: true }); }
  }

  // ---- Music to add ----
  let kind = 'album'; let query = ''; let remote = { q: '', kind: '', state: '', results: [], error: '' }; let unfolded = null; // an album whose songs are showing: { key, tracks, error }
  const results = h('div', { class: 'list-found' });
  const searchBox = h('input', { class: 'text-input', type: 'search', autocomplete: 'off', spellcheck: 'false' });
  const ask = debounce(async () => {
    const q = query; const k = kind; if (q.length < 2) return; remote = { q, kind: k, state: 'loading', results: [], error: '' }; drawFound();
    const res = await (k === 'song' ? eclipse.created.songs(q) : eclipse.albums.search(q, 'all')).catch((err) => ({ ok: false, error: err.message })); if (q !== query || k !== kind) return;
    remote = { q, kind: k, state: res.ok ? 'done' : 'error', results: res.ok ? res.results : [], error: res.error || '' }; drawFound();
  }, 450);
  searchBox.addEventListener('input', () => { query = searchBox.value.trim(); unfolded = null; drawFound(); ask(); });
  function drawAdd() {
    searchBox.placeholder = kind === 'song' ? 'Find a song' : 'Find an album'; searchBox.setAttribute('aria-label', searchBox.placeholder);
    fill(panel, panelHead('Add music'), h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'What to add' }, [['album', 'Albums'], ['song', 'Songs']].map(([k, text]) => h('button', { class: 'seg-item', role: 'radio', 'aria-checked': String(kind === k), onclick: () => { kind = k; unfolded = null; drawAdd(); ask(); } }, text))), searchBox, results);
    drawFound(); if (!TOUCH.matches) searchBox.focus({ preventScroll: true });
  }
  const hit = (text) => text.toLowerCase().includes(query.toLowerCase());
  const line = (a, song, more) => { const on = Boolean(onIt(doc.items, a, song)); return h('li', { class: 'list-row' }, h('button', { class: 'mini-album', 'aria-pressed': String(on), 'aria-label': `${on ? 'Take off' : 'Add'} ${song ? song.title : a.title}`, onclick: () => add(a, song) }, cover(a, 'cover-sm'), h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: song ? song.title : a.title }), h('span', { class: 'result-sub', text: song ? [song.artist || a.artist, a.title].join(', ') : [a.artist, a.year].filter(Boolean).join(', ') })), h('span', { class: 'result-add', 'aria-hidden': 'true', text: on ? '✓' : '+' })), more); };
  async function unfold(a) {
    const key = `${a.id || ''}${a.mbid || ''}`; if (unfolded && unfolded.key === key) { unfolded = null; drawFound(); return; } unfolded = { key, tracks: null, error: '' }; drawFound();
    const res = await eclipse.created.album(entry(a) ? { id: entry(a).id } : { mbid: a.mbid }).catch(() => null); if (!unfolded || unfolded.key !== key) return; unfolded = { key, tracks: (res && res.ok && res.tracks) || [], error: (res && res.error) || 'No track list for it.' }; drawFound();
  }
  const songsOf = (a) => h('button', { class: 'button button-quiet button-sm', 'aria-expanded': String(Boolean(unfolded && unfolded.key === `${a.id || ''}${a.mbid || ''}`)), 'aria-label': `Songs on ${a.title}`, onclick: () => unfold(a) }, 'Songs');
  const withSongs = (a) => { const own = unfolded && unfolded.key === `${a.id || ''}${a.mbid || ''}`; return [line(a, null, (a.mbid || entry(a)) && songsOf(a)), own && h('li', { class: 'list-songs' }, !unfolded.tracks ? h('p', { class: 'muted', text: 'Getting its songs…' }) : !unfolded.tracks.length ? h('p', { class: 'muted', text: unfolded.error }) : h('ul', {}, unfolded.tracks.map((t) => { const on = Boolean(onIt(doc.items, a, t)); return h('li', {}, h('button', { 'aria-pressed': String(on), onclick: () => add(a, t) }, h('span', { text: t.title }), h('i', { 'aria-hidden': 'true', text: on ? '✓' : '+' }))); })))]; };
  function drawFound() {
    if (side !== 'add' || !doc) return; const at = panel.scrollTop; const index_ = results.contains(document.activeElement) ? [...results.querySelectorAll('button')].indexOf(document.activeElement) : -1; const recent = [...App.albums].sort((a, b) => (b.ratedAt || b.addedAt || 0) - (a.ratedAt || a.addedAt || 0));
    const part = (head, list, note = '') => (list.length || note) && h('section', {}, h('h3', { class: 'label', text: head }), list.length > 0 && h('ul', {}, list), note && h('p', { class: 'muted', text: note }));
    let here; let there = []; const far = remote.q === query && remote.kind === kind ? remote : { state: query.length > 1 ? 'loading' : '', results: [], error: '' };
    if (kind === 'album') { here = (query ? recent.filter((a) => hit(a.title) || hit(a.artist)) : recent).slice(0, query ? 12 : 40).flatMap(withSongs); there = far.results.filter((a) => !entry({ ...a, key: '' }) && !App.findByKey(a.artist, a.title)).slice(0, 12).flatMap(withSongs); } else {
      const all = []; for (const a of recent) { for (const [i, t] of a.tracks.entries()) if (query ? hit(t.title) || hit(`${t.title} ${t.artist || a.artist}`) : (a.trackScores || [])[i]) all.push([a, t, ((a.trackScores || [])[i] || {}).r || 0]); } here = (query ? all : all.sort((x, y) => y[2] - x[2])).slice(0, query ? 20 : 40).map(([a, t]) => line(a, t));
      there = far.results.filter((t) => t.album && !App.findByKey(t.artist, t.album)).slice(0, 15).map((t) => line({ title: t.album, artist: t.artist, year: t.year }, { title: t.title, ms: t.ms, artist: t.artist }));
    }
    fill(results, part(query ? 'In your library' : kind === 'song' ? 'Songs you scored highest' : 'Your library, latest first', here, query ? (here.length ? '' : 'Nothing that matches.') : here.length ? '' : kind === 'song' ? 'Search for a song to add.' : 'Search for an album to add.'), query.length > 1 && part('Everywhere else', there, far.state === 'loading' ? 'Searching…' : far.state === 'error' ? far.error : there.length ? '' : 'Nothing else found.'));
    panel.scrollTop = at; if (index_ >= 0) { const b = results.querySelectorAll('button')[index_]; if (b) b.focus({ preventScroll: true }); }
  }

  // ---- How it looks ----
  const colors = new Map(); // a cover's address -> its color, '' when it has none, or a promise of it
  /** The color a cover is most of, leaving out what's nearly gray. */
  async function colorOf(url) {
    const res = await eclipse.share.image(url).catch(() => null); if (!res || !res.ok) return '';
    const img = new Image(); img.src = res.dataUrl; try { await img.decode(); } catch { return ''; } const c = document.createElement('canvas'); c.width = 32; c.height = 32; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 32, 32); const px = g.getImageData(0, 0, 32, 32).data; const bins = new Map();
    for (let i = 0; i < px.length; i += 4) { const [r, n, b] = [px[i], px[i + 1], px[i + 2]]; const hi = Math.max(r, n, b); const lo = Math.min(r, n, b); const d = hi - lo; if (d < 28 || hi < 40) continue; const hue = (hi === r ? ((n - b) / d + 6) % 6 : hi === n ? (b - r) / d + 2 : (r - n) / d + 4) * 60; const k = Math.round(hue / 24) % 15; const w = (d / hi) * (hi / 255); const o = bins.get(k) || [0, 0, 0, 0]; o[0] += r * w; o[1] += n * w; o[2] += b * w; o[3] += w; bins.set(k, o); }
    const best = [...bins.values()].sort((x, y) => y[3] - x[3])[0]; return best && best[3] > 8 ? `#${best.slice(0, 3).map((v) => Math.round(v / best[3]).toString(16).padStart(2, '0')).join('')}` : '';
  }
  const apart = (a, b) => { const v = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); const x = v(a); const y = v(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
  function drawLook() {
    const urls = [...new Set(doc.items.filter(isArt).map((it) => shownAs(it.a, '').image).filter(Boolean))].slice(0, 24); const found = []; for (const u of urls) { const c = colors.get(u); if (typeof c === 'string' && c && found.every((x) => apart(x, c) > 44)) found.push(c); } const waits = urls.some((u) => typeof colors.get(u) !== 'string'); const list = found.slice(0, 11); if (doc.tint && !list.includes(doc.tint)) list.unshift(doc.tint);
    const set = (changes) => { Object.assign(doc, changes); redraw(); look(); drawLook(); soon(); }; const swatch = (c, text) => h('button', { class: 'swatch', role: 'radio', 'data-fk': `tint-${c}`, 'aria-checked': String(doc.tint === c), 'aria-label': text, title: text, style: c ? { '--swatch': c } : null, onclick: () => set({ tint: c }) });
    keepFocus(panel, () => fill(panel, panelHead('Look'),
      h('section', {}, h('h3', { class: 'label', text: 'Behind it' }), h('div', { class: 'sky-picks', role: 'radiogroup', 'aria-label': 'Behind it' }, [['stars', 'Stars'], ['orbits', 'Orbits'], ['grid', 'Dots'], ['plain', 'Nothing']].map(([k, text]) => h('button', { role: 'radio', 'data-fk': `sky-${k}`, 'aria-checked': String(doc.backdrop === k), onclick: () => set({ backdrop: k }) }, h('i', { 'data-sky': k, 'aria-hidden': 'true' }), text)))),
      h('section', {}, h('h3', { class: 'label', text: 'Tint, from its covers' }), h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Tint' }, swatch('', 'No tint'), list.map((c, i) => swatch(c, `Color ${i + 1}`))), (waits || !list.length) && h('p', { class: 'muted', role: 'status', text: waits ? 'Looking at its covers…' : urls.length ? 'No colors in these covers.' : 'Add some covers first.' })),
      h('section', { class: 'list-danger' }, h('button', { class: 'button', 'data-fk': 'another', onclick: async () => { const res = await eclipse.lists.save({ ...copy(doc), id: '', shared: false, createdAt: 0, title: `${nameOf(doc)}, again` }); if (res && res.ok) toast('Made a copy of it', 'Open', () => show(res.list.id)); } }, 'Make a copy'), h('button', { class: 'button button-quiet', 'data-fk': 'delete', onclick: remove }, 'Delete list'))));
    for (const u of urls) if (!colors.has(u)) colors.set(u, colorOf(u).then((c) => { colors.set(u, c); if (side === 'look' && doc) drawLook(); }));
  }

  title.addEventListener('input', () => { doc.title = title.value; soon(); }); title.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stage.focus({ preventScroll: true }); } }); title.addEventListener('blur', () => { if (doc && waiting) keep.flush(); });
  window.addEventListener('pagehide', () => { if (doc && waiting) keep.flush(); });
  PHONE.addEventListener('change', () => { if (doc) { drawTools(); look(); } });

  // ---------------------------------------------------------------------------
  // In the album panel: the lists an album is on, and putting it on one
  // ---------------------------------------------------------------------------
  const holding = (a) => App.lists.filter((l) => l.items.some((it) => isArt(it) && sameAlbum(it.a, a)));
  const sig = (a) => holding(a).map((l) => l.id + l.title).join() + App.lists.map((l) => l.id + l.title).join();
  /** Put an album on one of your lists, somewhere with room beside what's there. */
  async function addTo(id, a) {
    if (doc && !open.of && waiting) keep.flush(); const list = id ? copy(doc && open.id === id && !open.of ? doc : listOf(id, '')) : { title: '', items: [], backdrop: 'stars' }; if (list.items.length >= MOST) { toast(`A list holds up to ${MOST} things`); return; }
    const b = bounds(list.items.filter(isArt)); list.items.push(artItem(list.items, a, null, b ? { x: b.x, y: b.y } : { x: 0, y: 0 })); if (!id) list.title = 'New list'; const res = await eclipse.lists.save(list);
    if (!res || !res.ok) { toast('Couldn’t add it'); return; } App.lists = [...App.lists.filter((l) => l.id !== res.list.id), res.list]; toast(`${a.title} is on ${nameOf(res.list)}`, 'Open', () => { Drawer.close(); show(res.list.id, '', { edit: !id }); });
  }
  function section(a) {
    const on = holding(a); const off = byNewest(App.lists.filter((l) => !on.includes(l)));
    const pick = h('select', { class: 'select', 'aria-label': 'Add it to a list' }, h('option', { value: '', text: 'Add to a list…' }), off.map((l) => h('option', { value: l.id, text: nameOf(l) })), h('option', { value: '+', text: 'A new list' })); pick.addEventListener('change', () => { const v = pick.value; pick.value = ''; if (v) addTo(v === '+' ? '' : v, a); });
    return h('div', { class: 'drawer-section' }, h('h3', { class: 'label', text: 'Lists' }), on.length > 0 && h('div', { class: 'chips' }, on.map((l) => h('button', { class: 'chip', title: 'Open this list', onclick: () => { Drawer.close(); show(l.id); } }, nameOf(l)))), h('div', {}, pick));
  }

  App.register('lists', { update, activate() { if (doc) requestAnimationFrame(() => doc && look()); } });
  return { show, section, sig, card, forCard };
})();
