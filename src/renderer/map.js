'use strict';

/* global App, Drawer, Taste, Share, h, $, starRow, cover, formatRating, PHONE */

// Taste map: every album is a star. Genres pull albums toward them, genre
// families sit around the rim in musically sensible order, and crossover
// albums drift toward the middle. Size and brightness show your rating; the
// glow shows where your highest ratings cluster; the eclipse marks your
// taste's center of gravity. An imported profile can be overlaid as rings.
(() => {
  const view = $('view-map');
  const tooltip = $('tooltip');
  const MAX_GENRES = 36;

  let mode = 'all';
  let compareId = '';
  let layout = null;
  let layoutSig = '';
  let glow = null;
  let cam = { x: 0, y: 0, k: 1 };
  let size = { w: 0, h: 0, dpr: 1 };
  let hover = null;
  let dirty = false;
  // Room kept clear for the controls along the top and the legend along the bottom.
  // `bg` is painted behind a snapshot; on screen the canvas is clear and the page shows through.
  // Room left around the map for what sits over it. On a phone that's above and below, not beside.
  const framing = () => (PHONE.matches ? { padX: 36, padY: 250, offY: -24, star: 1, text: 1, bg: '' } : { padX: 120, padY: 170, offY: 18, star: 1, text: 1, bg: '' });
  let frame = framing();
  let touching = false; // the last press on the map was a finger
  const TEXT_FONT = '"Jost", "Segoe UI Variable Text", "Segoe UI", sans-serif';
  const NAME_FONT = '"Eclipse Display", ' + TEXT_FONT;

  // ---- DOM -----------------------------------------------------------------
  const canvas = h('canvas', { class: 'map-canvas', role: 'img', 'aria-label': 'Map of your rated albums by genre' });
  let ctx = canvas.getContext('2d');
  const wrap = h('div', { class: 'map-wrap' }, canvas);
  const controls = h('div', { class: 'map-controls' });
  const stats = h('div', { class: 'map-stats', 'aria-live': 'polite' });
  const legend = h('div', { class: 'map-legend' });
  const empty = h('div', { class: 'map-empty', hidden: true });
  const zoomBtn = (label, text, fn) => h('button', { class: 'icon-button map-zoom-btn', 'aria-label': label, onclick: fn }, text);
  const zoom = h('div', { class: 'map-zoom' },
    zoomBtn('Zoom in', '+', () => zoomAt(size.w / 2, size.h / 2, 1.4)),
    zoomBtn('Zoom out', '−', () => zoomAt(size.w / 2, size.h / 2, 1 / 1.4)),
    zoomBtn('Reset view', '⟲', () => { cam = { x: 0, y: 0, k: 1 }; requestDraw(); }));
  wrap.append(controls, stats, legend, zoom, empty);
  view.append(wrap);

  // ---- Deterministic randomness, so the map doesn't reshuffle each time ----
  function hash(str) {
    let x = 2166136261;
    for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); }
    return x >>> 0;
  }
  function rng(seed) {
    let s = seed || 1;
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- Layout --------------------------------------------------------------
  const radiusPx = (p) => (p.owner === 'me'
    ? (p.rating ? 2.2 + p.rating * 0.62 : 2.4)
    : 2.6 + 5.5 * p.weight);

  function computeLayout(mine, theirs) {
    const points = [
      ...mine.map((a) => ({ ...a, owner: 'me' })),
      ...theirs.map((a) => ({ ...a, owner: 'them' })),
    ];
    const maxPlays = Math.max(0, ...theirs.map((a) => a.plays || 0));
    for (const p of points) p.weight = Taste.albumWeight(p, p.owner === 'them' ? maxPlays : 0);

    // Genre importance by presence (not rating), so re-rating never reshapes the map.
    const totals = new Map();
    for (const p of points) {
      const sum = p.genres.reduce((s, g) => s + g.w, 0) || 1;
      for (const g of p.genres) totals.set(g.name, (totals.get(g.name) || 0) + g.w / sum);
    }
    const top = [...totals].sort((a, b) => b[1] - a[1]).slice(0, MAX_GENRES).map(([name, w]) => ({ name, w, family: Taste.familyOf(name) }));
    const topIndex = new Map(top.map((g, i) => [g.name, i]));

    // Families around the rim, each getting an arc proportional to its weight.
    const famWeight = new Map();
    for (const g of top) famWeight.set(g.family, (famWeight.get(g.family) || 0) + g.w);
    const families = [...famWeight.keys()].sort((a, b) => Taste.RING.indexOf(a) - Taste.RING.indexOf(b));
    const famTotal = families.reduce((s, f) => s + Math.sqrt(famWeight.get(f)), 0) || 1;
    const famInfo = new Map();
    let angle = -Math.PI / 2 - (Math.PI * Math.sqrt(famWeight.get(families[0]) || 0)) / famTotal;
    for (const f of families) {
      const span = (2 * Math.PI * Math.sqrt(famWeight.get(f))) / famTotal;
      const mid = angle + span / 2;
      famInfo.set(f, { name: f, start: angle, span, mid, x: Math.cos(mid) * 0.62, y: Math.sin(mid) * 0.62, weight: famWeight.get(f) });
      angle += span;
    }
    const single = families.length === 1;

    // Genre nodes start spread along their family's arc, then settle by co-occurrence.
    const byFam = new Map();
    for (const g of top) { if (!byFam.has(g.family)) byFam.set(g.family, []); byFam.get(g.family).push(g); }
    for (const [f, list] of byFam) {
      const info = famInfo.get(f);
      list.forEach((g, j) => {
        const a = single ? (j / list.length) * 2 * Math.PI : info.start + ((j + 0.5) / list.length) * info.span;
        const r = single ? 0.55 : 0.5 + 0.28 * ((j % 3) / 2);
        g.hx = Math.cos(a) * r; g.hy = Math.sin(a) * r;
        g.x = g.hx; g.y = g.hy;
      });
    }
    const co = top.map(() => new Float32Array(top.length));
    for (const p of points) {
      const gs = p.genres.filter((g) => topIndex.has(g.name));
      for (let i = 0; i < gs.length; i++) {
        for (let j = i + 1; j < gs.length; j++) {
          const a = topIndex.get(gs[i].name); const b = topIndex.get(gs[j].name);
          const v = Math.min(gs[i].w, gs[j].w);
          co[a][b] += v; co[b][a] += v;
        }
      }
    }
    for (let i = 0; i < top.length; i++) {
      for (let j = 0; j < top.length; j++) co[i][j] = co[i][j] / Math.sqrt(top[i].w * top[j].w + 1e-9);
    }
    for (let iter = 0; iter < 240; iter++) {
      for (let i = 0; i < top.length; i++) {
        const g = top[i];
        let fx = (g.hx - g.x) * 0.03; let fy = (g.hy - g.y) * 0.03;
        for (let j = 0; j < top.length; j++) {
          if (i === j) continue;
          const o = top[j];
          const dx = o.x - g.x; const dy = o.y - g.y;
          const d = Math.hypot(dx, dy) || 1e-4;
          if (co[i][j] > 0) { const pull = Math.min(0.5, co[i][j]) * 0.02; fx += dx * pull; fy += dy * pull; }
          if (d < 0.26) { const push = ((0.26 - d) / d) * 0.06; fx -= dx * push; fy -= dy * push; }
        }
        g.x += fx; g.y += fy;
        const r = Math.hypot(g.x, g.y);
        if (r > 0.95) { g.x *= 0.95 / r; g.y *= 0.95 / r; }
      }
    }

    // Albums sit at the weighted center of their genres, with a little scatter.
    const charted = []; const uncharted = [];
    for (const p of points) {
      const rand = rng(hash(p.key || `${p.artist}|${p.title}`));
      let sx = 0; let sy = 0; let sw = 0;
      for (const g of p.genres) {
        const i = topIndex.get(g.name);
        if (i === undefined) continue;
        sx += top[i].x * g.w; sy += top[i].y * g.w; sw += g.w;
      }
      if (!sw && p.genres.length) {
        const fam = famInfo.get(Taste.familyOf(p.genres[0].name));
        if (fam) { sx = fam.x; sy = fam.y; sw = 1; }
      }
      if (!sw) { uncharted.push(p); continue; }
      const a = rand() * Math.PI * 2; const r = 0.015 + rand() * 0.07;
      p.x = sx / sw + Math.cos(a) * r;
      p.y = sy / sw + Math.sin(a) * r;
      charted.push(p);
    }
    uncharted.sort((a, b) => (a.key || '').localeCompare(b.key || ''));
    uncharted.forEach((p, i) => {
      const a = -Math.PI / 2 + (i / Math.max(1, uncharted.length)) * Math.PI * 2;
      p.x = Math.cos(a) * 1.22; p.y = Math.sin(a) * 1.22;
      p.uncharted = true;
    });

    // Spread the cloud to fill the disc: co-occurrence pulls everything inward.
    const radii = charted.map((p) => Math.hypot(p.x, p.y)).sort((a, b) => a - b);
    const r95 = radii.length ? radii[Math.floor((radii.length - 1) * 0.95)] : 0;
    const spread = Math.min(2.6, 0.9 / Math.max(0.3, r95, ...top.map((g) => Math.hypot(g.x, g.y) * 0.85)));
    for (const p of charted) { p.x *= spread; p.y *= spread; }
    for (const g of top) { g.x *= spread; g.y *= spread; }

    // Family labels go just outside the rim, in the direction their genres actually landed.
    for (const f of famInfo.values()) {
      let x = 0; let y = 0;
      for (const g of top) if (g.family === f.name) { x += g.x * g.w; y += g.y * g.w; }
      const a = Math.hypot(x, y) > 0.05 ? Math.atan2(y, x) : f.mid;
      f.lx = Math.cos(a) * 1.06; f.ly = Math.sin(a) * 1.06;
    }

    // Gently push apart overlapping stars (spatial grid; reference scale 340px/unit).
    const REF = 340;
    for (let iter = 0; iter < 24; iter++) {
      const cell = 0.05;
      const grid = new Map();
      for (const p of charted) {
        const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(p);
      }
      for (const p of charted) {
        const cx = Math.floor(p.x / cell); const cy = Math.floor(p.y / cell);
        const rp = (radiusPx(p) + 1.5) / REF;
        for (let gx = cx - 1; gx <= cx + 1; gx++) {
          for (let gy = cy - 1; gy <= cy + 1; gy++) {
            for (const o of grid.get(`${gx},${gy}`) || []) {
              if (o === p || (o.owner !== p.owner && o.key === p.key)) continue;
              const dx = p.x - o.x; const dy = p.y - o.y;
              const d = Math.hypot(dx, dy) || 1e-5;
              const min = rp + (radiusPx(o) + 1.5) / REF;
              if (d < min) { const m = ((min - d) / d) * 0.25; p.x += dx * m; p.y += dy * m; o.x -= dx * m; o.y -= dy * m; }
            }
          }
        }
      }
    }
    // Shared albums sit exactly together, so your star appears inside their ring.
    const mineByKey = new Map(charted.filter((p) => p.owner === 'me').map((p) => [p.key, p]));
    for (const p of charted) {
      if (p.owner !== 'them') continue;
      const m = mineByKey.get(p.key);
      if (m) { p.x = m.x; p.y = m.y; p.shared = m; m.shared = p; }
    }

    const center = (owner) => {
      let x = 0; let y = 0; let w = 0;
      for (const p of charted) {
        if (p.owner !== owner) continue;
        const pw = owner === 'me' ? (p.rating ? Math.max(0, p.rating - 4) ** 2 : 0.2) : p.weight;
        x += p.x * pw; y += p.y * pw; w += pw;
      }
      return w ? { x: x / w, y: y / w } : null;
    };

    return {
      points: [...charted, ...uncharted],
      charted, uncharted, top, families: [...famInfo.values()], single,
      centers: { me: center('me'), them: theirs.length ? center('them') : null },
    };
  }

  // Glow: rendered once per layout into an offscreen canvas in world space.
  const GLOW_EXTENT = 1.5;
  function buildGlow() {
    const res = 640;
    const c = document.createElement('canvas');
    c.width = res; c.height = res;
    const g = c.getContext('2d');
    g.globalCompositeOperation = 'lighter';
    const toPx = (v) => ((v + GLOW_EXTENT) / (2 * GLOW_EXTENT)) * res;
    const rad = (0.17 / (2 * GLOW_EXTENT)) * res;
    for (const p of layout.charted) {
      if (p.owner !== 'me' || !p.rating || p.rating < 6) continue;
      const strength = 0.035 + 0.075 * ((p.rating - 5) / 5);
      const x = toPx(p.x); const y = toPx(p.y);
      const grad = g.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, `rgba(255,255,255,${strength})`);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grad;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    return c;
  }

  // ---- Camera --------------------------------------------------------------
  const scale = () => (Math.max(200, Math.min(size.w - frame.padX, size.h - frame.padY)) / 2 / 1.14) * cam.k;
  const toScreen = (x, y) => [size.w / 2 + cam.x + x * scale(), size.h / 2 + frame.offY + cam.y + y * scale()];
  const starScale = () => Math.min(2.2, Math.max(0.8, Math.sqrt(cam.k))) * frame.star;

  function zoomAt(sx, sy, factor) {
    const k = Math.min(10, Math.max(0.5, cam.k * factor));
    const f = k / cam.k;
    cam.x = sx - size.w / 2 - (sx - size.w / 2 - cam.x) * f;
    cam.y = sy - size.h / 2 - frame.offY - (sy - size.h / 2 - frame.offY - cam.y) * f;
    cam.k = k;
    requestDraw();
  }

  // ---- Drawing -------------------------------------------------------------
  function requestDraw() {
    if (dirty) return;
    dirty = true;
    requestAnimationFrame(() => { dirty = false; draw(); });
  }

  const visible = (p) => {
    if (p.owner === 'them') return true;
    if (mode === 'rated') return Boolean(p.rating);
    if (mode === 'loved') return p.rating >= 8;
    return true;
  };

  const fpx = (n) => Math.round(n * frame.text);

  function label(text, x, y, font, color, placed, align = 'center') {
    ctx.font = font;
    const w = ctx.measureText(text).width;
    const left = align === 'center' ? x - w / 2 : x;
    const box = { l: left - 4, r: left + w + 4, t: y - fpx(9), b: y + fpx(5) };
    if (placed && placed.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)) return false;
    if (placed) placed.push(box);
    ctx.textAlign = align;
    ctx.lineWidth = 4 * frame.text;
    ctx.strokeStyle = frame.bg ? 'rgba(0,0,0,0.85)' : 'rgba(13,13,13,0.85)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    return true;
  }

  function eclipseGlyph(x, y, r, solid) {
    ctx.save();
    if (solid) {
      const corona = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * 2.6);
      corona.addColorStop(0, 'rgba(255,255,255,0.45)');
      corona.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = corona;
      ctx.beginPath(); ctx.arc(x, y, r * 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#000';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  function draw() {
    const { w, h: hgt, dpr } = size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    if (frame.bg) { ctx.fillStyle = frame.bg; ctx.fillRect(0, 0, w, hgt); }
    if (!layout || !layout.points.length) return;
    const s = scale();
    const [ox, oy] = toScreen(0, 0);

    // Orbits
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    for (const r of [0.35, 0.7, 1.05]) { ctx.beginPath(); ctx.arc(ox, oy, r * s, 0, Math.PI * 2); ctx.stroke(); }
    if (layout.uncharted.length) {
      ctx.setLineDash([2, 6]);
      ctx.beginPath(); ctx.arc(ox, oy, 1.22 * s, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }

    // Glow
    if (glow) {
      const [gx, gy] = toScreen(-GLOW_EXTENT, -GLOW_EXTENT);
      ctx.drawImage(glow, gx, gy, 2 * GLOW_EXTENT * s, 2 * GLOW_EXTENT * s);
    }

    // Stars: their rings first, then yours on top.
    const ss = starScale();
    const showCompare = Boolean(compareId);
    for (const p of layout.points) {
      if (p.owner !== 'them') continue;
      const [x, y] = toScreen(p.x, p.y);
      if (x < -20 || y < -20 || x > w + 20 || y > hgt + 20) continue;
      const r = radiusPx(p) * ss + (p.shared ? 3 : 0);
      ctx.strokeStyle = p.shared ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 1.25;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    }
    for (const p of layout.points) {
      if (p.owner !== 'me') continue;
      const [x, y] = toScreen(p.x, p.y);
      if (x < -20 || y < -20 || x > w + 20 || y > hgt + 20) continue;
      const shown = visible(p);
      const r = radiusPx(p) * ss;
      ctx.globalAlpha = shown ? (showCompare ? 0.85 : 1) : 0.1;
      if (p.rating) {
        ctx.fillStyle = `rgba(255,255,255,${0.3 + 0.07 * p.rating})`;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        if (p.rating >= 9 && shown) {
          ctx.strokeStyle = 'rgba(255,255,255,0.3)';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(x, y, r + 3, 0, Math.PI * 2); ctx.stroke();
        }
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.22)';
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // Labels: family names around the rim, then the genres that fit. The
    // taste-center labels are reserved first so nothing lands on them.
    const placed = [];
    const { me, them } = layout.centers;
    for (const c of [me, compareId && them]) {
      if (!c) continue;
      const [x, y] = toScreen(c.x, c.y);
      placed.push({ l: x - 40, r: x + 40, t: y - 14, b: y + 34 });
    }
    for (const f of layout.families) {
      const [x, y] = layout.single ? toScreen(0, -1.06) : toScreen(f.lx, f.ly);
      label(f.name, x, y + 4, `400 ${fpx(15)}px ${NAME_FONT}`, 'rgba(255,255,255,0.55)', placed);
    }
    const genreLimit = cam.k > 2.2 ? layout.top.length : cam.k > 1.3 ? 22 : 14;
    layout.top.slice(0, genreLimit).forEach((g, i) => {
      const [x, y] = toScreen(g.x, g.y);
      const strong = i < 6;
      label(g.name, x, y + 4, `${strong ? 500 : 400} ${fpx(strong ? 14 : 13)}px ${TEXT_FONT}`,
        strong ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.62)', placed);
    });

    // Taste centers
    if (me && them && showCompare) {
      const [ax, ay] = toScreen(me.x, me.y); const [bx, by] = toScreen(them.x, them.y);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.restore();
      eclipseGlyph(bx, by, 9, false);
      label(profileName(), bx, by + fpx(26), `500 ${fpx(13)}px ${TEXT_FONT}`, 'rgba(255,255,255,0.85)', null);
    }
    if (me) {
      const [x, y] = toScreen(me.x, me.y);
      eclipseGlyph(x, y, 9, true);
      label('You', x, y + fpx(28), `500 ${fpx(13)}px ${TEXT_FONT}`, '#fff', null);
    }

    // Hover ring
    if (hover) {
      const [x, y] = toScreen(hover.x, hover.y);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, radiusPx(hover) * ss + 4, 0, Math.PI * 2); ctx.stroke();
    }
  }

  // ---- Interaction ---------------------------------------------------------
  function pick(sx, sy) {
    if (!layout) return null;
    let best = null; let bestD = Infinity;
    const ss = starScale();
    for (const p of layout.points) {
      if (p.owner === 'me' && !visible(p)) continue;
      const [x, y] = toScreen(p.x, p.y);
      const d = Math.hypot(x - sx, y - sy);
      const reach = Math.max(touching ? 18 : 9, radiusPx(p) * ss + 4); // a fingertip is less exact than a pointer
      // Prefer your own star when it sits inside a shared ring.
      const score = d - (p.owner === 'me' ? 0.5 : 0);
      if (d <= reach && score < bestD) { best = p; bestD = score; }
    }
    return best;
  }

  function showTooltip(p, sx, sy) {
    const mine = p.owner === 'me' ? p : p.shared;
    const theirs = p.owner === 'them' ? p : p.shared;
    tooltip.replaceChildren(
      h('div', { class: 'tip-head' },
        cover(p, 'cover-sm'),
        h('div', { class: 'tip-text' },
          h('strong', { text: p.title }),
          h('span', { text: [p.artist, p.year].filter(Boolean).join(', ') }))),
      mine && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: 'You' }),
        mine.rating ? [starRow(mine.rating, 'stars-sm'), h('span', { class: 'tip-score', text: formatRating(mine.rating) })] : h('span', { class: 'muted', text: 'Unrated' })),
      theirs && compareId && h('div', { class: 'tip-row' }, h('span', { class: 'tip-label', text: profileName() }),
        theirs.rating ? [starRow(theirs.rating, 'stars-sm'), h('span', { class: 'tip-score', text: formatRating(theirs.rating) })]
          : h('span', { class: 'muted', text: theirs.plays ? `${theirs.plays.toLocaleString()} plays` : 'In their library' })),
      p.genres.length > 0 && h('div', { class: 'tip-genres', text: p.genres.slice(0, 3).map((g) => g.name).join(', ') }),
      p.uncharted && h('div', { class: 'tip-genres', text: 'No genres yet' }));
    tooltip.hidden = false;
    const r = wrap.getBoundingClientRect();
    const tw = tooltip.offsetWidth; const th = tooltip.offsetHeight;
    let x = r.left + sx + 16; let y = r.top + sy + 16;
    if (x + tw > window.innerWidth - 8) x = r.left + sx - tw - 16;
    if (y + th > window.innerHeight - 8) y = r.top + sy - th - 16;
    tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  let drag = null;
  // Fingers on the map: one moves it, two pinch it bigger or smaller.
  const fingers = new Map();
  let pinch = null; // the two fingers as of the last move: { d, mx, my }
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
  };
  /** A finger left the map. True when that was part of a pinch, which never opens a star. */
  const lift = (e) => {
    fingers.delete(e.pointerId);
    if (!pinch) return false;
    if (fingers.size >= 2) { pinch = spread(); return true; }
    pinch = null;
    const [f] = fingers.values();
    drag = f ? { x: f.x, y: f.y, cx: cam.x, cy: cam.y, moved: true } : null;
    return true;
  };
  canvas.addEventListener('pointerdown', (e) => {
    touching = e.pointerType === 'touch';
    if (e.isPrimary) { fingers.clear(); pinch = null; } // the first finger down: any other still counted was lost track of
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (fingers.size === 2) { pinch = spread(); hover = null; tooltip.hidden = true; requestDraw(); }
    if (fingers.size > 1) return;
    drag = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left; const sy = e.clientY - r.top;
    if (fingers.has(e.pointerId)) fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch) {
      if (fingers.size < 2) return;
      const now = spread();
      cam.x += now.mx - pinch.mx; cam.y += now.my - pinch.my;
      zoomAt(now.mx - r.left, now.my - r.top, now.d / pinch.d);
      pinch = now;
      return;
    }
    if (drag) {
      const dx = e.clientX - drag.x; const dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > (touching ? 8 : 3)) drag.moved = true;
      if (drag.moved) {
        cam.x = drag.cx + dx; cam.y = drag.cy + dy;
        tooltip.hidden = true; hover = null;
        canvas.style.cursor = 'grabbing';
        requestDraw();
        return;
      }
    }
    const p = pick(sx, sy);
    if (p !== hover) { hover = p; requestDraw(); }
    canvas.style.cursor = p ? 'pointer' : 'grab';
    if (p) showTooltip(p, sx, sy); else tooltip.hidden = true;
  });
  canvas.addEventListener('pointercancel', (e) => { if (!lift(e)) drag = null; });
  canvas.addEventListener('lostpointercapture', (e) => { if (fingers.has(e.pointerId) && !lift(e)) drag = null; });
  canvas.addEventListener('pointerup', (e) => {
    if (lift(e)) return;
    const wasDrag = drag && drag.moved;
    drag = null;
    canvas.style.cursor = hover ? 'pointer' : 'grab';
    if (wasDrag) return;
    const r = canvas.getBoundingClientRect();
    const p = pick(e.clientX - r.left, e.clientY - r.top);
    if (!p) return;
    tooltip.hidden = true;
    if (p.owner === 'me') Drawer.open(p.id);
    else if (p.shared) Drawer.open(p.shared.id);
    else Drawer.openExternal(p, profileName());
  });
  canvas.addEventListener('pointerleave', () => { if (!drag) { hover = null; tooltip.hidden = true; requestDraw(); } });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => {
    const r = canvas.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, 1.8);
  });

  new ResizeObserver(() => {
    const r = wrap.getBoundingClientRect();
    if (!r.width || !r.height) return;
    size = { w: r.width, h: r.height, dpr: window.devicePixelRatio || 1 };
    frame = framing();
    canvas.width = Math.round(r.width * size.dpr);
    canvas.height = Math.round(r.height * size.dpr);
    draw();
  }).observe(wrap);

  // ---- Controls, stats, legend --------------------------------------------
  const profileName = () => (App.profiles.find((p) => p.id === compareId) || {}).name || 'Them';

  function renderControls() {
    const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Show' },
      [['all', 'All'], ['rated', 'Rated'], ['loved', '4★ and up']].map(([k, t]) => h('button', {
        class: 'seg-item', role: 'radio', 'aria-checked': String(mode === k),
        onclick: () => { mode = k; renderControls(); requestDraw(); },
      }, t)));
    const parts = [h('h1', { class: 'sr-only', text: 'Taste map' }), seg];
    if (App.profiles.length) {
      const select = h('select', { class: 'select', 'aria-label': 'Compare with' },
        h('option', { value: '', text: 'Compare with…' }),
        App.profiles.map((p) => h('option', { value: p.id, text: p.name })));
      select.value = compareId;
      select.addEventListener('change', () => { compareId = select.value; update(); App.reportView(); });
      parts.push(select);
    }
    if (layout && layout.charted.some((p) => p.owner === 'me')) parts.push(Share.button('map', {}));
    controls.replaceChildren(...parts);
  }

  function renderStats(mine) {
    const parts = [];
    const fams = [...Taste.vector(mine.filter((a) => a.rating), 'family')].sort((a, b) => b[1] - a[1]);
    if (fams.length) {
      parts.push(h('div', { class: 'map-stat' }, h('span', { class: 'label', text: 'Your center' }),
        h('strong', { text: fams[0][0] }),
        fams[1] && h('span', { class: 'muted', text: `then ${fams[1][0]}${fams[2] ? `, ${fams[2][0]}` : ''}` })));
    }
    if (compareId) {
      const prof = App.profiles.find((p) => p.id === compareId);
      if (prof) {
        const theirs = prof.albums.filter((a) => a.genres.length);
        const sim = Taste.similarity(mine, theirs);
        const keys = new Set(App.albums.map((a) => a.key));
        const shared = prof.albums.filter((a) => keys.has(a.key)).length;
        parts.push(h('div', { class: 'map-stat' }, h('span', { class: 'label', text: `Match with ${prof.name}` }),
          h('strong', { class: 'map-stat-big', text: `${Math.round(sim * 100)}%` }),
          h('span', { class: 'muted', text: `${shared.toLocaleString()} album${shared === 1 ? '' : 's'} in common` })));
      }
    }
    stats.replaceChildren(...parts);
    stats.hidden = !parts.length;
  }

  function renderLegend() {
    const dot = (r, a) => h('svg', { viewBox: '0 0 20 20', width: '20', height: '20', 'aria-hidden': 'true' },
      h('circle', { cx: '10', cy: '10', r: String(r), fill: `rgba(255,255,255,${a})` }));
    const items = [
      h('div', { class: 'legend-row' }, h('span', { class: 'legend-dots' }, dot(3, 0.45), dot(5, 0.7), dot(8.5, 1)), 'A bigger, brighter star is a higher rating'),
      h('div', { class: 'legend-row' },
        h('svg', { viewBox: '0 0 20 20', width: '20', height: '20', 'aria-hidden': 'true' },
          h('circle', { cx: '10', cy: '10', r: '5', fill: '#000', stroke: '#fff', 'stroke-width': '1.5' })),
        'The center of your taste, pulled toward your top ratings'),
    ];
    if (compareId) {
      items.push(h('div', { class: 'legend-row' },
        h('svg', { viewBox: '0 0 20 20', width: '20', height: '20', 'aria-hidden': 'true' },
          h('circle', { cx: '10', cy: '10', r: '5.5', fill: 'none', stroke: 'rgba(255,255,255,.6)', 'stroke-width': '1.25' })),
        `${profileName()}’s albums. A ringed star is one you both have`));
    }
    items.push(h('div', { class: 'legend-row legend-hint', text: window.matchMedia('(pointer: coarse)').matches ? 'Pinch to zoom, drag to move, tap a star to open it' : 'Scroll to zoom, drag to move, click a star to open it' }));
    legend.replaceChildren(...items);
  }

  /** Recompute the layout only when albums, ratings, genres or the comparison changed. */
  function ensureLayout() {
    if (compareId && !App.profiles.some((p) => p.id === compareId)) compareId = '';
    const mine = App.albums;
    const prof = compareId ? App.profiles.find((p) => p.id === compareId) : null;
    const theirs = prof ? prof.albums : [];
    const sig = JSON.stringify([compareId, theirs.length, mine.map((a) => [a.id, a.rating, a.genres.map((g) => g.name)]), theirs.map((a) => a.genres.length)]);
    if (sig !== layoutSig) {
      layoutSig = sig;
      layout = computeLayout(mine, theirs);
      glow = buildGlow();
      hover = null;
    }
    return { mine, theirs };
  }

  /**
   * The whole map, unzoomed and without controls, drawn into a new square
   * canvas `px` pixels wide (for share cards). Shows the comparison currently
   * picked on the map, if any. `glow: false` leaves out the rating glow (it
   * reads as smudges once inverted for a light card). Returns null when there
   * are no stars yet.
   */
  function snapshot(px, { glow: withGlow = true } = {}) {
    ensureLayout();
    if (!layout || !layout.charted.length) return null;
    const out = document.createElement('canvas');
    out.width = px; out.height = px;
    const saved = { ctx, size, cam, hover, frame, mode, glow };
    ctx = out.getContext('2d');
    // A fixed logical size keeps stars and labels in the same proportion as on
    // screen, whatever size the card asks for.
    const LOGICAL = 560;
    size = { w: LOGICAL, h: LOGICAL, dpr: px / LOGICAL };
    cam = { x: 0, y: 0, k: 1 };
    hover = null;
    // Leave room for family labels outside the rim (and albums without genres
    // orbiting at 1.22), and draw stars a little smaller than on screen so a
    // small map doesn't read as one blob.
    const pad = Math.ceil(size.w * 0.17);
    frame = { padX: pad, padY: pad, offY: 0, star: 0.85, text: 1.3, bg: '#000' };
    mode = 'all';
    if (!withGlow) glow = null;
    try { draw(); } finally { ({ ctx, size, cam, hover, frame, mode, glow } = saved); }
    return out;
  }

  function update() {
    const { mine, theirs } = ensureLayout();
    renderControls();
    renderStats(mine.filter((a) => a.genres.length));
    renderLegend();

    const chartedMine = layout.charted.filter((p) => p.owner === 'me').length;
    if (!mine.length && !theirs.length) {
      empty.replaceChildren(h('h2', { text: 'Your sky is empty' }),
        h('p', { text: 'Rate a few albums and they’ll appear here as stars, grouped by genre. The more you rate, the clearer your taste gets.' }),
        h('button', { class: 'button button-primary', onclick: () => App.show('library') }, 'Rate albums'));
      empty.hidden = false;
    } else if (!chartedMine && !theirs.length) {
      empty.replaceChildren(h('h2', { text: 'Finding genres…' }),
        h('p', { text: 'Eclipse is looking up genres for your albums on MusicBrainz. Stars will appear as they’re tagged.' }));
      empty.hidden = false;
    } else {
      empty.hidden = true;
    }
    requestDraw();
  }

  // The labels are drawn with the app's own fonts: draw again once they've loaded.
  document.fonts.ready.then(() => requestDraw());

  App.register('map', {
    update,
    activate: () => requestDraw(),
    snapshot,
    comparing: () => Boolean(compareId && App.profiles.some((p) => p.id === compareId)),
    /** Taste-center family names (most rated first) and the compared profile's name, for the map card. */
    summary() {
      ensureLayout();
      const fams = [...Taste.vector(App.albums.filter((a) => a.rating && a.genres.length), 'family')]
        .sort((a, b) => b[1] - a[1]).map(([f]) => f).filter((f) => f !== 'Other');
      return {
        families: fams,
        charted: layout ? layout.charted.filter((p) => p.owner === 'me').length : 0,
        genres: layout ? layout.top.length : 0,
        compareName: compareId ? profileName() : '',
      };
    },
  });
})();
