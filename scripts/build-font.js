'use strict';

// Draws Eclipse Display and writes it as a TrueType font, with no dependencies:
//   npm run font   ->   src/renderer/fonts/eclipse-display.ttf
//
// The design: a light geometric face. Straight strokes are one even weight.
// Every full circle (O, o, and the bowls of a b d g p q) is an eclipse: the
// inner circle sits up and to the right of the outer one, so the stroke swells
// to a crescent at the lower left, like the app's mark. Dots are moons, and the
// capital A carries one instead of a crossbar.
//
// To change a letter, edit its entry under "Glyphs" and run this again.
const fs = require('fs');
const path = require('path');

const UPM = 1000;
const CAP = 700;      // capital height
const XH = 470;       // lowercase height
const ASC = 730;      // b d f h k l
const DESC = -240;    // g j p q y
const S = 60;         // stroke
const rad = (d) => (d * Math.PI) / 180;

// ------------------------------------------------------------------ outlines
// A contour is a list of { x, y, on }: on-curve points and quadratic controls.

/** Points along a circular arc from a0 to a1 degrees (counterclockwise if a1 > a0). */
function arcPts(cx, cy, r, a0, a1) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / 45));
  const step = (a1 - a0) / n;
  const at = (a, rr, on) => ({ x: cx + rr * Math.cos(rad(a)), y: cy + rr * Math.sin(rad(a)), on });
  const pts = [at(a0, r, true)];
  for (let k = 0; k < n; k++) {
    pts.push(at(a0 + step * (k + 0.5), r / Math.cos(rad(step / 2)), false));
    pts.push(at(a0 + step * (k + 1), r, true));
  }
  return pts;
}
const circle = (cx, cy, r) => arcPts(cx, cy, r, 0, 360).slice(0, -1);
const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x, y, on: true }));

/** Keep the part of a polygon below (or above) a horizontal line. */
function clipY(poly, y, keepBelow) {
  const inside = (p) => (keepBelow ? p.y <= y : p.y >= y);
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) out.push({ x: a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y), y });
  }
  return out;
}

/**
 * A stroke along straight segments, with sharp corners. `top` and `bottom` cut
 * it flat at those heights: an end that reaches one is run past it first.
 */
function strokePoly(points, { top = Infinity, bottom = -Infinity, w = S } = {}) {
  const p = points.map(([x, y]) => ({ x, y }));
  const n = p.length;
  const dir = (a, b) => { const l = Math.hypot(b.x - a.x, b.y - a.y); return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };
  const reaches = (q) => q.y >= top - 1 || q.y <= bottom + 1;
  const d0 = dir(p[0], p[1]), d1 = dir(p[n - 2], p[n - 1]);
  if (reaches(p[0])) p[0] = { x: p[0].x - d0.x * w * 1.5, y: p[0].y - d0.y * w * 1.5 };
  if (reaches(p[n - 1])) p[n - 1] = { x: p[n - 1].x + d1.x * w * 1.5, y: p[n - 1].y + d1.y * w * 1.5 };
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? dir(p[i - 1], p[i]) : null;
    const b = i < n - 1 ? dir(p[i], p[i + 1]) : null;
    let m, len;
    if (!a || !b) { const d = a || b; m = { x: -d.y, y: d.x }; len = w / 2; }
    else {
      const t = { x: a.x + b.x, y: a.y + b.y }, tl = Math.hypot(t.x, t.y);
      m = { x: -t.y / tl, y: t.x / tl };
      len = (w / 2) / (m.x * -a.y + m.y * a.x);
    }
    left.push({ x: p[i].x + m.x * len, y: p[i].y + m.y * len });
    right.push({ x: p[i].x - m.x * len, y: p[i].y - m.y * len });
  }
  let poly = [...left, ...right.reverse()];
  if (Number.isFinite(top)) poly = clipY(poly, top, true);
  if (Number.isFinite(bottom)) poly = clipY(poly, bottom, false);
  return poly.map((q) => ({ x: q.x, y: q.y, on: true }));
}

/** Round to the grid, drop repeats, and wind it clockwise (holes: counterclockwise). */
function finish(pts, hole) {
  let c = [];
  for (const q of pts) {
    const r = { x: Math.round(q.x), y: Math.round(q.y), on: q.on };
    const prev = c[c.length - 1];
    if (prev && prev.x === r.x && prev.y === r.y) { prev.on = prev.on || r.on; continue; }
    c.push(r);
  }
  if (c.length > 1 && c[0].x === c[c.length - 1].x && c[0].y === c[c.length - 1].y) c.pop();
  let area = 0;
  for (let i = 0; i < c.length; i++) { const a = c[i], b = c[(i + 1) % c.length]; area += a.x * b.y - b.x * a.y; }
  if ((area > 0) !== Boolean(hole)) c.reverse();
  const first = c.findIndex((q) => q.on);
  if (first > 0) c = [...c.slice(first), ...c.slice(0, first)];
  return c;
}

/** The drawing tools a glyph is made with. */
function pen() {
  const contours = [];
  const add = (pts, hole = false) => { const c = finish(pts, hole); if (c.length >= 3) contours.push(c); };
  return {
    contours,
    V(x, y0, y1, w = S) { add(rect(x - w / 2, y0, x + w / 2, y1)); },
    H(x0, x1, y, w = S) { add(rect(x0, y - w / 2, x1, y + w / 2)); },
    D(points, opts) { add(strokePoly(points, opts)); },
    /** Part of a ring. (dx, dy) moves the inner circle, which is what makes a crescent. */
    arc(cx, cy, ro, ri, a0, a1, dx = 0, dy = 0) { add([...arcPts(cx, cy, ro, a0, a1), ...arcPts(cx + dx, cy + dy, ri, a1, a0)]); },
    ring(cx, cy, ro, ri, dx = 0, dy = 0) { add(circle(cx, cy, ro)); add(circle(cx + dx, cy + dy, ri), true); },
    dot(cx, cy, r) { add(circle(cx, cy, r)); },
  };
}

// The two eclipses: capital and lowercase. d is how far the inner circle is moved.
const U = { cy: 350, ro: 356, ri: 296, d: 19 };
const L = { cy: 235, ro: 241, ri: 183, d: 16 };
const eclipse = (g, cx, P) => g.ring(cx, P.cy, P.ro, P.ri, P.d, P.d);
const crescent = (g, cx, P, a0, a1) => g.arc(cx, P.cy, P.ro, P.ri, a0, a1, P.d, P.d);

// -------------------------------------------------------------------- Glyphs
// Each entry: [advance width, draw]. Coordinates: baseline at 0, x from the left edge.
const top = CAP, x = XH;
const sUpper = (g, cx = 235) => { g.arc(cx, 510, 190, 130, 30, 270); g.arc(cx, 190, 190, 130, 210, 450); };
const GLYPHS = {
  ' ': [260, () => {}],

  A: [660, (g) => { g.D([[52, 0], [330, top], [608, 0]], { top, bottom: 0 }); g.dot(330, 200, 48); }],
  B: [590, (g) => { g.V(105, 0, top); g.H(75, 310, 670); g.H(75, 330, 370); g.H(75, 330, 30); g.arc(310, 520, 180, 120, -90, 90); g.arc(330, 200, 200, 140, -90, 90); }],
  C: [700, (g) => crescent(g, 401, U, 42, 318)],
  D: [740, (g) => { g.V(105, 0, top); g.H(75, 340, 670); g.H(75, 340, 30); g.arc(340, 350, 350, 290, -90, 90); }],
  E: [580, (g) => { g.V(105, 0, top); g.H(75, 520, 670); g.H(75, 480, 350); g.H(75, 520, 30); }],
  F: [550, (g) => { g.V(105, 0, top); g.H(75, 510, 670); g.H(75, 470, 350); }],
  G: [800, (g) => { crescent(g, 401, U, 42, 360); g.H(430, 745, 350); }],
  H: [690, (g) => { g.V(105, 0, top); g.V(585, 0, top); g.H(75, 615, 350); }],
  I: [210, (g) => g.V(105, 0, top)],
  J: [530, (g) => { g.V(425, 190, top); g.arc(235, 190, 220, 160, 195, 360); }],
  K: [620, (g) => { g.V(105, 0, top); g.D([[545, top], [150, 335], [565, 0]], { top, bottom: 0 }); }],
  L: [530, (g) => { g.V(105, 0, top); g.H(75, 500, 30); }],
  M: [840, (g) => { g.V(105, 0, top); g.V(735, 0, top); g.D([[109, top], [420, 60], [731, top]], { top, bottom: 0 }); }],
  N: [720, (g) => { g.V(105, 0, top); g.V(615, 0, top); g.D([[112, top], [608, 0]], { top, bottom: 0 }); }],
  O: [802, (g) => eclipse(g, 401, U)],
  P: [585, (g) => { g.V(105, 0, top); g.H(75, 330, 670); g.H(75, 330, 330); g.arc(330, 500, 200, 140, -90, 90); }],
  Q: [802, (g) => { eclipse(g, 401, U); g.D([[480, 165], [700, -50]]); }],
  R: [600, (g) => { g.V(105, 0, top); g.H(75, 330, 670); g.H(75, 330, 330); g.arc(330, 500, 200, 140, -90, 90); g.D([[312, 318], [540, 0]], { bottom: 0 }); }],
  S: [470, (g) => sUpper(g)],
  T: [600, (g) => { g.V(300, 0, top); g.H(40, 560, 670); }],
  U: [690, (g) => { g.V(105, 275, top); g.V(585, 275, top); g.arc(345, 275, 270, 210, 180, 360); }],
  V: [640, (g) => g.D([[52, top], [320, 0], [588, top]], { top, bottom: 0 })],
  W: [940, (g) => g.D([[52, top], [261, 0], [470, top], [679, 0], [888, top]], { top, bottom: 0 })],
  X: [610, (g) => { g.D([[58, top], [552, 0]], { top, bottom: 0 }); g.D([[552, top], [58, 0]], { top, bottom: 0 }); }],
  Y: [620, (g) => { g.D([[52, top], [310, 330], [568, top]], { top }); g.V(310, 0, 340); }],
  Z: [620, (g) => { g.H(70, 576, 670); g.H(44, 560, 30); g.D([[540, top], [80, 0]], { top, bottom: 0 }); }],

  a: [602, (g) => { eclipse(g, 286, L); g.V(497, 0, x); }],
  b: [602, (g) => { g.V(105, 0, ASC); eclipse(g, 316, L); }],
  c: [480, (g) => crescent(g, 286, L, 48, 312)],
  d: [602, (g) => { eclipse(g, 286, L); g.V(497, 0, ASC); }],
  e: [572, (g) => { crescent(g, 286, L, 0, 318); g.H(75, 512, 235); }],
  f: [370, (g) => { g.V(160, 0, 560); g.arc(300, 560, 170, 110, 70, 180); g.H(40, 330, 440); }],
  g: [602, (g) => { eclipse(g, 286, L); g.V(497, -40, x); g.arc(327, -40, 200, 140, 205, 360); }],
  h: [600, (g) => { g.V(105, 0, ASC); g.arc(300, 245, 225, 165, 0, 180); g.V(495, 0, 245); }],
  i: [210, (g) => { g.V(105, 0, x); g.dot(105, 640, 46); }],
  j: [295, (g) => { g.V(190, -60, x); g.dot(190, 640, 46); g.arc(50, -60, 170, 110, 250, 360); }],
  k: [520, (g) => { g.V(105, 0, ASC); g.D([[455, x], [135, 190], [470, 0]], { top: x, bottom: 0 }); }],
  l: [210, (g) => g.V(105, 0, ASC)],
  m: [870, (g) => { g.V(105, 0, x); g.arc(270, 275, 195, 135, 0, 180); g.V(435, 0, 275); g.arc(600, 275, 195, 135, 0, 180); g.V(765, 0, 275); }],
  n: [600, (g) => { g.V(105, 0, x); g.arc(300, 245, 225, 165, 0, 180); g.V(495, 0, 245); }],
  o: [572, (g) => eclipse(g, 286, L)],
  p: [602, (g) => { g.V(105, DESC, x); eclipse(g, 316, L); }],
  q: [602, (g) => { eclipse(g, 286, L); g.V(497, DESC, x); }],
  r: [452, (g) => { g.V(105, 0, x); g.arc(300, 245, 225, 165, 55, 180); }],
  s: [352, (g) => { g.arc(176, 339, 131, 77, 35, 270); g.arc(176, 131, 131, 77, 215, 450); }],
  t: [380, (g) => { g.V(160, 180, 620); g.arc(310, 180, 180, 120, 180, 290); g.H(40, 330, 440); }],
  u: [600, (g) => { g.V(105, 225, x); g.arc(300, 225, 225, 165, 180, 360); g.V(495, 0, x); }],
  v: [520, (g) => g.D([[48, x], [260, 0], [472, x]], { top: x, bottom: 0 })],
  w: [770, (g) => g.D([[46, x], [216, 0], [385, x], [554, 0], [724, x]], { top: x, bottom: 0 })],
  x: [480, (g) => { g.D([[55, x], [425, 0]], { top: x, bottom: 0 }); g.D([[425, x], [55, 0]], { top: x, bottom: 0 }); }],
  y: [520, (g) => { g.D([[48, x], [262, 0]], { top: x, bottom: 0 }); g.D([[472, x], [155, DESC]], { top: x, bottom: DESC }); }],
  z: [480, (g) => { g.H(60, 447, 440); g.H(33, 430, 30); g.D([[410, x], [70, 0]], { top: x, bottom: 0 }); }],

  0: [580, (g) => { g.arc(290, 455, 245, 185, 0, 180); g.arc(290, 245, 245, 185, 180, 360); g.V(75, 245, 455); g.V(505, 245, 455); }],
  1: [430, (g) => { g.V(260, 0, top); g.D([[90, 540], [275, 715]], { top }); }],
  2: [580, (g) => { g.arc(290, 490, 210, 150, -40, 180); g.D([[428, 374], [114, 0]], { bottom: 0 }); g.H(84, 510, 30); }],
  3: [540, (g) => { g.arc(270, 515, 185, 125, -90, 150); g.arc(270, 195, 195, 135, 210, 450); }],
  4: [620, (g) => { g.V(430, 0, top); g.D([[445, 715], [70, 215]], { top }); g.H(40, 570, 200); }],
  5: [570, (g) => { g.H(130, 500, 670); g.V(160, 350, top); g.arc(280, 225, 225, 165, -150, 135); }],
  6: [580, (g) => { g.ring(290, 225, 225, 165); g.D([[362, 715], [108, 300]], { top }); }],
  7: [580, (g) => { g.H(50, 538, 670); g.D([[505, top], [200, 0]], { top, bottom: 0 }); }],
  8: [580, (g) => { g.ring(290, 520, 180, 120); g.ring(290, 200, 200, 140); }],
  9: [580, (g) => { g.ring(290, 475, 225, 165); g.D([[218, -15], [472, 400]], { bottom: 0 }); }],

  '.': [210, (g) => g.dot(105, 48, 48)],
  ',': [210, (g) => { g.dot(105, 48, 48); g.D([[122, 50], [72, -110]], { w: 46 }); }],
  ':': [210, (g) => { g.dot(105, 48, 48); g.dot(105, 400, 48); }],
  '!': [210, (g) => { g.V(105, 210, top); g.dot(105, 48, 48); }],
  '?': [480, (g) => { g.arc(250, 520, 180, 120, -60, 160); g.D([[325, 390], [250, 347], [250, 210]]); g.dot(250, 48, 48); }],
  '-': [400, (g) => g.H(60, 340, 270)],
  '–': [560, (g) => g.H(50, 510, 270)],
  "'": [210, (g) => g.V(105, 490, top)],
  '"': [330, (g) => { g.V(105, 490, top); g.V(225, 490, top); }],
  '(': [330, (g) => g.arc(700, 300, 628, 572, 131.4, 228.6)],
  ')': [330, (g) => g.arc(-370, 300, 628, 572, -48.6, 48.6)],
  '/': [380, (g) => g.D([[40, -60], [340, 760]])],
  '+': [520, (g) => { g.H(60, 460, 330); g.V(260, 130, 530); }],
  $: [470, (g) => { sUpper(g); g.V(235, -70, 770, 46); }],
  '&': [640, (g) => { g.ring(275, 545, 155, 97); g.arc(275, 205, 211, 151, 90, 385); g.D([[232, 425], [560, 0]], { bottom: 0 }); }],
  '*': [400, (g) => { for (const a of [90, 30, 150]) g.D([[200 - 115 * Math.cos(rad(a)), 560 - 115 * Math.sin(rad(a))], [200 + 115 * Math.cos(rad(a)), 560 + 115 * Math.sin(rad(a))]], { w: 46 }); }],
  '#': [620, (g) => { g.D([[250, 60], [310, 640]], { w: 50 }); g.D([[410, 60], [470, 640]], { w: 50 }); g.H(70, 590, 450, 50); g.H(40, 560, 250, 50); }],
};
// Letters with marks: the base letter, plus two moons or a stroke above it.
const dots = (g, cx, y) => { g.dot(cx - 82, y, 40); g.dot(cx + 82, y, 40); };
const acute = (g, cx, y) => g.D([[cx - 30, y - 45], [cx + 55, y + 55]], { w: 46 });
for (const [ch, base, mark] of [['Ä', 'A', dots], ['Ö', 'O', dots], ['Ü', 'U', dots], ['ä', 'a', dots], ['ö', 'o', dots], ['ü', 'u', dots], ['É', 'E', acute], ['é', 'e', acute]]) {
  const [adv, draw] = GLYPHS[base];
  GLYPHS[ch] = [adv, (g) => { draw(g); mark(g, base === 'a' ? 286 : base === 'E' ? 300 : adv / 2, base === base.toUpperCase() ? 800 : 615); }];
}
// Other characters that use one of the glyphs above.
const ALIASES = { ' ': ' ', '’': "'", '‘': "'", '“': '"', '”': '"', '—': '–' };

// ------------------------------------------------------------- font file
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n & 0xffff); return b; };
const i16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const pad4 = (b) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]) : b);
const checksum = (b) => { const p = pad4(b); let s = 0; for (let i = 0; i < p.length; i += 4) s = (s + p.readUInt32BE(i)) >>> 0; return s; };

function glyfRecord(contours) {
  if (!contours.length) return Buffer.alloc(0);
  const pts = contours.flat();
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const box = { xMin: Math.min(...xs), yMin: Math.min(...ys), xMax: Math.max(...xs), yMax: Math.max(...ys) };
  const parts = [i16(contours.length), i16(box.xMin), i16(box.yMin), i16(box.xMax), i16(box.yMax)];
  let end = -1;
  for (const c of contours) { end += c.length; parts.push(u16(end)); }
  parts.push(u16(0)); // no hinting instructions
  // Strokes overlap on purpose; bit 6 on the first flag tells renderers so.
  parts.push(Buffer.from(pts.map((p, i) => (p.on ? 1 : 0) | (i === 0 ? 0x40 : 0))));
  let px = 0, py = 0;
  for (const p of pts) { parts.push(i16(p.x - px)); px = p.x; }
  for (const p of pts) { parts.push(i16(p.y - py)); py = p.y; }
  return Object.assign(pad4(Buffer.concat(parts)), { box, points: pts.length, contours: contours.length });
}

function build() {
  // Glyph 0 is the "missing" box; the rest follow in character order.
  const chars = Object.keys(GLYPHS).sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  const notdef = pen(); notdef.ring(0, 0, 0, 0); notdef.contours.length = 0;
  notdef.contours.push(finish(rect(80, 0, 420, CAP)), finish(rect(120, 40, 380, CAP - 40), true));
  const glyphs = [{ adv: 500, contours: notdef.contours }];
  const gidOf = new Map();
  for (const ch of chars) {
    const [adv, draw] = GLYPHS[ch];
    const g = pen(); draw(g);
    gidOf.set(ch.codePointAt(0), glyphs.length);
    glyphs.push({ adv, contours: g.contours });
  }
  for (const [alias, ch] of Object.entries(ALIASES)) gidOf.set(alias.codePointAt(0), gidOf.get(ch.codePointAt(0)));

  const records = glyphs.map((g) => glyfRecord(g.contours));
  const drawn = records.filter((r) => r.length);
  const all = { xMin: Math.min(...drawn.map((r) => r.box.xMin)), yMin: Math.min(...drawn.map((r) => r.box.yMin)), xMax: Math.max(...drawn.map((r) => r.box.xMax)), yMax: Math.max(...drawn.map((r) => r.box.yMax)) };
  const ascent = 880, descent = 260;

  // loca (long offsets) and glyf
  let at = 0;
  const loca = Buffer.concat([...records.map((r) => { const b = u32(at); at += r.length; return b; }), u32(at)]);
  const glyf = Buffer.concat(records);

  const hmtx = Buffer.concat(glyphs.map((g, i) => Buffer.concat([u16(g.adv), i16(records[i].length ? records[i].box.xMin : 0)])));

  const created = BigInt(Math.floor((Date.UTC(2026, 11, 5) - Date.UTC(1904, 0, 1)) / 1000));
  const date = Buffer.alloc(8); date.writeBigInt64BE(created);
  const head = Buffer.concat([u32(0x00010000), u32(0x00010000), u32(0), u32(0x5f0f3cf5), u16(0x0003), u16(UPM), date, date,
    i16(all.xMin), i16(all.yMin), i16(all.xMax), i16(all.yMax), u16(0), u16(8), i16(2), i16(1), i16(0)]);

  const hhea = Buffer.concat([u32(0x00010000), i16(ascent), i16(-descent), i16(0), u16(Math.max(...glyphs.map((g) => g.adv))),
    i16(Math.min(...drawn.map((r) => r.box.xMin))),
    i16(Math.min(...glyphs.map((g, i) => (records[i].length ? g.adv - records[i].box.xMax : Infinity)))),
    i16(all.xMax), i16(1), i16(0), i16(0), i16(0), i16(0), i16(0), i16(0), i16(0), u16(glyphs.length)]);

  const maxp = Buffer.concat([u32(0x00010000), u16(glyphs.length), u16(Math.max(...drawn.map((r) => r.points))), u16(Math.max(...drawn.map((r) => r.contours))),
    u16(0), u16(0), u16(2), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0)]);

  // cmap: one Windows Unicode table, format 4
  const segs = [];
  for (const [code, gid] of [...gidOf].sort((a, b) => a[0] - b[0])) {
    const s = segs[segs.length - 1];
    if (s && code === s.end + 1 && gid === s.lastGid + 1) { s.end = code; s.lastGid = gid; } else segs.push({ start: code, end: code, gid, lastGid: gid });
  }
  segs.push({ start: 0xffff, end: 0xffff, gid: 0 });
  const n = segs.length, pow = 2 ** Math.floor(Math.log2(n));
  const sub = Buffer.concat([u16(4), u16(16 + 8 * n), u16(0), u16(2 * n), u16(2 * pow), u16(Math.log2(pow)), u16(2 * n - 2 * pow),
    ...segs.map((s) => u16(s.end)), u16(0), ...segs.map((s) => u16(s.start)), ...segs.map((s) => u16(s.gid - s.start)), ...segs.map(() => u16(0))]);
  const cmap = Buffer.concat([u16(0), u16(1), u16(3), u16(1), u32(12), sub]);

  const names = [[1, 'Eclipse Display'], [2, 'Regular'], [3, 'Eclipse Display Regular 1.000'], [4, 'Eclipse Display'], [5, 'Version 1.000'], [6, 'EclipseDisplay-Regular']];
  const strings = names.map(([, s]) => Buffer.from(s, 'utf16le').swap16());
  let off = 0;
  const name = Buffer.concat([u16(0), u16(names.length), u16(6 + 12 * names.length),
    ...names.map(([id], i) => { const r = Buffer.concat([u16(3), u16(1), u16(0x409), u16(id), u16(strings[i].length), u16(off)]); off += strings[i].length; return r; }),
    ...strings]);

  const codes = [...gidOf.keys()];
  const os2 = Buffer.concat([u16(4), i16(Math.round(glyphs.reduce((s, g) => s + g.adv, 0) / glyphs.length)), u16(300), u16(5), u16(0),
    i16(650), i16(600), i16(0), i16(75), i16(650), i16(600), i16(0), i16(350), i16(50), i16(280), i16(0),
    Buffer.alloc(10), u32(1), u32(0), u32(0), u32(0), Buffer.from('ECLP'), u16(0x00c0), u16(Math.min(...codes)), u16(Math.min(0xffff, Math.max(...codes))),
    i16(ascent), i16(-descent), i16(0), u16(ascent), u16(descent), u32(1), u32(0), i16(XH), i16(CAP), u16(0), u16(32), u16(0)]);

  const post = Buffer.concat([u32(0x00030000), u32(0), i16(-100), i16(50), u32(0), u32(0), u32(0), u32(0), u32(0)]);

  const tables = Object.entries({ 'OS/2': os2, cmap, glyf, head, hhea, hmtx, loca, maxp, name, post });
  const pow2 = 2 ** Math.floor(Math.log2(tables.length));
  const header = Buffer.concat([u32(0x00010000), u16(tables.length), u16(16 * pow2), u16(Math.log2(pow2)), u16(16 * tables.length - 16 * pow2)]);
  let offset = 12 + 16 * tables.length;
  const dir = [], body = [];
  for (const [tag, data] of tables) {
    dir.push(Buffer.concat([Buffer.from(tag), u32(checksum(data)), u32(offset), u32(data.length)]));
    body.push(pad4(data));
    offset += pad4(data).length;
  }
  const file = Buffer.concat([header, ...dir, ...body]);
  // head.checkSumAdjustment makes the whole file sum to a fixed number.
  const headAt = 12 + 16 * tables.length + body.slice(0, tables.findIndex(([t]) => t === 'head')).reduce((s, b) => s + b.length, 0);
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, headAt + 8);
  return { file, glyphs: glyphs.length };
}

const { file, glyphs } = build();
const out = path.join(__dirname, '..', 'src', 'renderer', 'fonts', 'eclipse-display.ttf');
fs.writeFileSync(out, file);
console.log(`Wrote ${out}: ${glyphs} glyphs, ${file.length.toLocaleString()} bytes`);
