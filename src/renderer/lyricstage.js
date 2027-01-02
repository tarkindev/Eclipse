'use strict';

/* global h, coverColor */
/* exported LyricStage */

// What the lyrics look like (lyrics.js says what they are). Every line is an
// orbit under a great black record. The line being sung lies along the record's
// edge, and a point of light breaks over that edge above each word as it's
// sung, as the sun does at the end of an eclipse. Once sung, a line is pressed
// into the record as a groove of small type, so the record fills with the song.
// When nobody sings you step back: the whole record hangs in front of its
// light, which goes once around it and arrives as the next word starts. The
// light is the color of the cover.
//
// The picture is worked out from the song's position, so going back and forth
// in the song always shows the same thing. Nothing is drawn while nothing moves.
const LyricStage = (() => {
  const TAU = Math.PI * 2; const UNIT = 100; // letters are measured at this size
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const QUIET = 5.5;       // seconds without singing that are worth stepping back for
  const WHITE = [255, 255, 255];

  const canvas = h('canvas', { class: 'ly-sky', 'aria-hidden': 'true' });
  const ctx = canvas.getContext('2d');

  let does = { clock: () => ({ t: 0, playing: false, through: null }), line() {}, seek: null, browse() {} };
  let on = false; let raf = 0; let last = 0;
  let W = 0; let H = 0; let dpr = 1; let phone = false; let floor = 54; // what's kept free at the bottom
  let view = 'wait';       // wait: only the title | follow | beside: the record next to words that aren't followed
  let song = { key: '', title: '', artist: '', lines: [], length: 0 };
  let items = [];          // the title, each line, and the stretches where nobody sings
  let lineItems = [];      // where the lines are in that
  let rests = [];          // the long ones: [from, until]
  let length = 30;
  let type = { size: 50, R: 1000, wide: 600, lead: 58, rings: 24 };
  let atlas = null;        // the small type, drawn once: { canvas, px }

  let pos = 0;             // how far into the song, in seconds
  let browse = null;       // the line you went to look at, or null to follow the song
  let browsing = 0; let beside = 1;
  let skew = 0; let farSkew = 0; // what's left of a jump, easing away
  let fresh = 1;           // a new song's words coming up
  let hover = -1; let marked = -1; let current = -2; let boxes = [];

  // ---------------------------------------------------------------------------
  // The song, laid out in time
  // ---------------------------------------------------------------------------
  /** Lines as { t, end, parts: [{ t, d, text }], row }. When a line ends is only known from what comes after it, or from how long it is. */
  function layTime() {
    items = [{ kind: 'title', t: -1, end: -1, row: -1, parts: [] }]; rests = [];
    const lines = song.lines.map((l, row) => ({ ...l, row })).filter((l) => l.t !== null);
    let quiet = 0;
    lines.forEach((l, i) => {
      if (!l.text) return;
      const t = l.t / 1000; let k = i + 1; while (lines[k] && !lines[k].text) k++;
      const next = lines[k] ? lines[k].t / 1000 : Infinity; const hush = k > i + 1 ? lines[i + 1].t / 1000 : Infinity;
      const words = l.words.length ? l.words : [[l.t, l.text]];
      const parts = words.map(([at, text], n) => {
        const from = at / 1000; const to = words[n + 1] ? words[n + 1][0] / 1000
          : !l.words.length ? Math.min(next, hush, from + Math.max(3, 2.4 + text.length * 0.17))
            : Math.min(next, hush === Infinity ? from + 0.5 + text.length * 0.07 : Math.min(hush, from + 5));
        return { t: from, d: Math.max(0.08, to - from), text };
      });
      const end = Math.max(t + 0.1, parts[parts.length - 1].t + parts[parts.length - 1].d);
      if (t - quiet > QUIET) rests.push([quiet, t]);
      items.push({ kind: 'line', t, end, row: l.row, parts, worded: l.words.length > 0 });
      if (next - end > (hush === Infinity ? QUIET : 1.5)) items.push({ kind: 'rest', t: end, end, row: -1, parts: [] });
      quiet = end;
    });
    length = Math.max(song.length || 0, quiet + 1);
    if (items.length > 1) rests.push([quiet, Math.max(length, quiet + 20) + 9]);
    lineItems = items.map((it, i) => (it.kind === 'line' ? i : -1)).filter((i) => i >= 0);
  }

  // ---------------------------------------------------------------------------
  // Setting the words
  // ---------------------------------------------------------------------------
  const ROUND = /^[A-Za-zÄÖÜäöüÉé]$/;  // the letters Eclipse's own typeface has
  const WHOLE = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufeff]/; // scripts whose letters join or stack: drawn a word at a time
  const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
  const DENSE = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/; // written without spaces: a row can end after any of them
  const CLINGS = /^[、。，．！？」』）】〉》…ー〜～ぁぃぅぇぉっゃゅょァィゥェォッャュョ]$/;
  const cutter = (by) => (typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: by }) : null);
  const letters = cutter('grapheme'); const wordy = cutter('word');
  const cut = (text, by) => (by ? [...by.segment(text)].map((s) => s.segment) : [...text]);
  let face = 'Jost'; const font = (px) => `${px}px ${face}`;

  /** A line as units a row can break between, each { space, glyphs: [{ ch, part }] }. */
  function unitsOf(parts) {
    const text = parts.map((p) => p.text).join(''); const whole = WHOLE.test(text); const units = []; let space = false;
    const ends = []; let n = 0; for (const p of parts) { n += p.text.length; ends.push(n); }
    let c = 0; let part = 0;
    for (const ch of cut(text, whole ? wordy : letters)) {
      while (c >= ends[part] && part < parts.length - 1) part++;
      c += ch.length;
      if (!ch.trim()) { space = true; continue; }
      const was = units[units.length - 1];
      const joins = was && !space && !whole && !(DENSE.test(ch) && !CLINGS.test(ch)) && !(DENSE.test(was.glyphs[was.glyphs.length - 1].ch) && !CLINGS.test(ch));
      if (joins) was.glyphs.push({ ch, part }); else units.push({ space: Boolean(was) && space, glyphs: [{ ch, part }] });
      space = false;
    }
    return units;
  }

  const wide = (text) => ctx.measureText(text).width;
  /** One row: where each letter is, which stretch of it each timed part covers, and the chunks it's drawn in when it's small. */
  function rowOf(units, parts) {
    let text = ''; const glyphs = []; const chunks = []; const spans = new Map();
    units.forEach((u, i) => {
      if (i && u.space) text += ' ';
      const from = text.length; const joined = i && !u.space && chunks.length && chunks[chunks.length - 1].text.length < 5;
      for (const g of u.glyphs) {
        const x = wide(text); text += g.ch; const w = wide(text) - x; glyphs.push({ ch: g.ch, x, w, part: g.part });
        const s = spans.get(g.part); if (s) s.w = x + w - s.x; else spans.set(g.part, { ...parts[g.part], x, w });
      }
      const word = text.slice(from); const x = wide(text.slice(0, from)); const w = wide(text) - x;
      if (joined) { const k = chunks[chunks.length - 1]; k.text += word; k.w = x + w - k.x; } else chunks.push({ text: word, x, w });
    });
    return { text, glyphs, chunks, spans: [...spans.values()], bySpan: spans, width: wide(text), side: RTL.test(text) ? -1 : 1 };
  }

  /** Rows of about the same length, as few as fit; what still doesn't is set smaller. */
  function rowsOf(parts, limit, most) {
    const units = unitsOf(parts); if (!units.length) return { rows: [], fit: 1 };
    const said = (list) => list.map((u, i) => (i && u.space ? ' ' : '') + u.glyphs.map((g) => g.ch).join('')).join('');
    const split = (count, all) => { const out = [[]]; let x = 0; for (const u of units) { const w = wide(said([u])) + (u.space ? 25 : 0); if (out.length < count && out[out.length - 1].length && x + w / 2 > (all / count) * out.length) out.push([]); out[out.length - 1].push(u); x += w; } return out; };
    const all = wide(said(units)); let n = clamp(Math.ceil(all / limit), 1, most); let rows = split(n, all);
    while (n < most && rows.some((r) => wide(said(r)) > limit)) rows = split(++n, all);
    const set = rows.map((r) => rowOf(r, parts));
    return { rows: set, fit: Math.min(1, limit / Math.max(...set.map((r) => r.width))) };
  }

  function layType() {
    if (!W || !H) return;
    const size = phone ? clamp(W * 0.088, 28, 40) : clamp(Math.min(W * 0.054, H * 0.105), 34, 76);
    type = { size, R: phone ? W * 1.75 : Math.max(W * 1.04, H * 1.3), wide: phone ? W * 0.84 : Math.min(W * 0.66, 1080), lead: size * 1.16, rings: 0 };
    const everything = [song.title, song.artist, ...song.lines.map((l) => l.text)].join(' ').normalize('NFC');
    // Letters are drawn one by one, so a script Jost hasn't got is given one typeface for all of it.
    const east = /[\u3040-\u30ff]/.test(everything) ? '"Yu Gothic Medium", "Yu Gothic", "Hiragino Sans", "Noto Sans JP", "Noto Sans CJK JP", ' : DENSE.test(everything) ? '"Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", "Noto Sans CJK SC", ' : '';
    face = [...everything].every((ch) => !/\p{L}/u.test(ch) || ROUND.test(ch)) ? '"Eclipse Display", Jost, sans-serif' : `Jost, ${east}sans-serif`;
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.font = font(UNIT);
    const limit = (type.wide / size) * UNIT;
    for (const it of items) {
      if (it.kind === 'title') {
        const name = rowsOf([{ t: 0, d: 1, text: song.title.normalize('NFC') }], limit, 2); const by = song.artist ? rowsOf([{ t: 0, d: 1, text: song.artist.normalize('NFC') }], limit * 2.2, 1) : { rows: [], fit: 1 };
        it.rows = [...name.rows, ...by.rows]; it.fit = name.fit; it.by = name.rows.length; it.byFit = by.fit;
      } else Object.assign(it, rowsOf(it.parts.map((p) => ({ ...p, text: p.text.normalize('NFC') })), limit, 4));
      it.ring = type.rings; type.rings += it.rows.length;
    }
    type.rings = Math.max(type.rings, 24);
    press();
  }

  /** Draw the small type once, on a sheet of its own: turning pictures is far cheaper than turning letters. */
  function press() {
    const px = Math.round((phone ? 13 : 17) * dpr * 1.15); const high = Math.ceil(px * 1.6); const across = 2048;
    const sheet = document.createElement('canvas'); let x = 0; let y = 0; const spots = [];
    for (const it of items) for (const row of it.rows) for (const k of row.chunks) {
      const w = Math.min(across, Math.ceil((k.w * px) / UNIT) + 6); if (x + w > across) { x = 0; y += high; }
      k.at = [x, y, w, high]; spots.push(k); x += w;
    }
    sheet.width = across; sheet.height = Math.max(1, Math.min(8192, y + high));
    const g = sheet.getContext('2d'); g.font = font(px); g.fillStyle = '#fff'; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
    for (const k of spots) g.fillText(k.text, k.at[0] + k.at[2] / 2, k.at[1] + px * 1.1);
    atlas = { canvas: sheet, px };
  }

  // ---------------------------------------------------------------------------
  // Where everything is
  // ---------------------------------------------------------------------------
  /** 0 close to the record's edge, 1 stepped back from it. */
  function away(t) {
    if (view === 'wait' || !lineItems.length) return 1;
    if (browse !== null) return 0;
    let out = 0;
    for (const [a, b] of rests) out = Math.max(out, (a ? smooth(a + 0.3, a + 2.6, t) : 1) * (1 - smooth(b - 2.6, b - 0.25, t)));
    return still.matches ? Math.round(out) : out;
  }
  const farAt = () => clamp(away(pos) + farSkew);

  function camera() {
    const far = farAt(); const Rn = type.R; const Rf = phone ? Math.min(W * 0.36, H * 0.28) : H * 0.275;
    const R = Rn * (Rf / Rn) ** far; const edge = lerp(H * (phone ? 0.3 : 0.385), H * (phone ? 0.14 : 0.085) + Rf * 2, far);
    const c = { far, R, x: W / 2, y: edge - R, label: 0.34, back: Math.max(far, beside) };
    if (beside > 0.001) { // next to (on a phone, above) words that can't be followed
      c.R = R * ((phone ? W * 0.42 : Math.min(H * 0.46, W * 0.34)) / R) ** beside; c.x = lerp(c.x, phone ? W / 2 : W * 0.86, beside); c.y = lerp(c.y, phone ? H * 0.055 : H * 0.48, beside);
    }
    return c;
  }

  /** The line at the edge, as a number that slides from one to the next. */
  function lineAt(t) {
    let p = 0;
    for (let i = 1; i < items.length; i++) { const at = items[i].t + (items[i].kind === 'rest' ? 0.25 : 0); p += still.matches ? Number(t >= at - 0.2) : smooth(at - 0.42, at + 0.2, t); }
    return p;
  }
  const shownLine = () => clamp((browse === null ? lineAt(pos) : browse) + skew, 0, Math.max(0, items.length - 1));

  /** How far apart the grooves are. All fit when you step back; up close they never get too small to read. */
  function pitchOf(cam) { const fit = (cam.R * (1 - cam.label - 0.07)) / type.rings; return lerp(Math.max(fit, phone ? 14 : 18), fit, cam.back); }

  /** With item k at the edge: how far each row of item j is from it, how big it is, and how bright. */
  function place(k, j, cam) {
    const it = items[j]; const { size, lead } = type;
    if (j < k) { // pressed into the record: the newest groove is the outermost
      const pitch = pitchOf(cam); const small = clamp(pitch * 0.74, 2, phone ? 13 : 17); const rings = items[k].ring - it.ring;
      return it.rows.map((_, r) => ({ off: -pitch * (rings - r - 0.35) - cam.R * 0.02, size: small, alpha: lerp(0.5, 0.3, clamp(rings / 14)) }));
    }
    const name = (r) => (r < it.by ? { off: size * 1.2 + r * size * it.fit * 1.12, size: size * 1.05 * it.fit, alpha: 1 } : { off: size * 2.05 + (it.by - 1) * size * it.fit * 1.12, size: size * 0.42 * it.byFit, alpha: 0.6 });
    if (j === k) return it.rows.map((_, r) => (it.kind === 'title' ? name(r) : { off: size * 1.24 + r * lead * it.fit, size: size * it.fit, alpha: 1 }));
    const here = items[k]; const s1 = size * 0.46; const dim = [0, 0.62, 0.4, 0.24, 0.12, 0];
    let off = here.kind === 'title' ? size * (2.3 + (here.by - 1) * here.fit * 1.12) : here.rows.length ? size * 1.24 + (here.rows.length - 1) * lead * here.fit : size * 0.5;
    for (let q = k + 1; q <= j; q++) {
      const n = items[q].rows.length; if (!n) continue;
      off += s1 * (q === k + 1 ? 1.9 : 0.95);
      if (q === j) return it.rows.map((_, r) => ({ off: off + s1 * 1.08 * (r + 1) - s1 * 0.2, size: s1 * it.fit, alpha: dim[Math.min(5, j - k)] }));
      off += s1 * 1.08 * n;
    }
    return [];
  }

  /**
   * The light: where it is on the record's edge (a: 0 straight down, going right),
   * how strong, and how much of it is a point rather than a glow under a whole line
   * (wide: there are no times for its words).
   */
  function lightAt(t, cam) {
    const none = { a: 0, on: 0, bead: 0, moon: 0, held: 0, wide: false, item: -1 };
    if (beside > 0.5) { // beside the words it's how far through the song you are
      const { through } = does.clock(); const k = smooth(0.5, 1, beside);
      return { ...none, a: through === null ? -2.35 : -Math.PI + TAU * through, on: k * (through === null ? 0.7 : 1), bead: k, moon: 1 };
    }
    const dimmed = 1 - smooth(0, 0.5, beside);
    if (view === 'wait' || !lineItems.length) return { ...none, a: -2.35, on: 0.7 * dimmed, bead: 0.7 * dimmed, moon: 1 };
    const xOf = (it, row, x) => ((x - row.width / 2) * row.side * type.size * it.fit) / UNIT / cam.R;
    const startOf = (it) => xOf(it, it.rows[0], it.rows[0].spans[0].x);
    const rest = rests.find(([a, b]) => t >= a && t < b);
    if (rest) { // once around the record, arriving as the next word starts
      let before = null; let after = null;
      for (const i of lineItems) { const it = items[i]; if (it.end <= rest[0] + 0.01) before = it; else if (it.t >= rest[1] - 0.01) { after = it; break; } }
      const end = before && before.rows[before.rows.length - 1];
      const from = before ? (before.worded ? xOf(before, end, end.width) : 0) : -Math.PI; const to = after ? startOf(after) + (before ? TAU : 0) : Math.PI;
      const bead = (before && !before.worded ? smooth(rest[0], rest[0] + 0.7, t) : 1) * dimmed;
      return { ...none, a: lerp(from, to, clamp((t - rest[0]) / (rest[1] - rest[0]))), on: dimmed, bead, moon: cam.far };
    }
    let i = -1; for (const n of lineItems) { if (t < items[n].t - (i < 0 || t > items[i].end ? 0.4 : 0.16)) break; i = n; }
    if (i < 0) return none;
    const it = items[i]; const strong = smooth(it.t - 0.2, it.t + 0.12, t) * (1 - smooth(it.end, it.end + 0.5, t)) * dimmed;
    if (!it.worded) return { ...none, a: 0, on: strong, wide: true, item: i, ember: rests.some((r) => r[1] === it.t) ? { a: startOf(it), on: 1 - smooth(it.t, it.t + 0.5, t) } : null };
    let a = startOf(it); let held = 0;
    it.rows.forEach((row, r) => row.spans.forEach((w, n) => {
      if (t < w.t) return;
      const k = clamp((t - w.t) / sweep(w)); const was = a; a = xOf(it, row, w.x + w.w * k);
      if (r && !n && !still.matches) a = lerp(was, a, smooth(w.t, w.t + 0.22, t)); // back for the next row
      const next = row.spans[n + 1]; if (next) a += (xOf(it, row, next.x) - xOf(it, row, w.x + w.w)) * smooth(0.6, 1, k); // and on to the next word
      held = clamp((t - w.t) / 1.4) * clamp(w.d - 0.9);
    }));
    return { ...none, a, on: strong, bead: strong, held, item: i };
  }
  /** How long the light takes to cross a word: as long as it takes to say, even when it's held. */
  const sweep = (w) => Math.min(w.d, 0.16 + w.text.trim().length * 0.06);

  // ---------------------------------------------------------------------------
  // The cover, and its light
  // ---------------------------------------------------------------------------
  let art = ''; let artImg = null; let artAmt = 0;
  let tint = WHITE; let tintFrom = WHITE; let tintTo = WHITE; let tintAmt = 1;

  /** A cover's color as light: as bright as it goes, and pale enough to light a dark room. */
  function lightOf(hex) {
    if (!hex) return WHITE;
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); const top = Math.max(...c, 1); const full = c.map((v) => (v / top) * 255);
    const luma = (full[0] * 0.3 + full[1] * 0.59 + full[2] * 0.11) / 255; const pale = clamp((0.62 - luma) / (1 - luma + 0.001), 0.2, 0.6);
    return full.map((v) => Math.round(lerp(v, 255, pale)));
  }

  function cover(src) {
    if (src === art) return;
    art = src;
    const turnTo = (c) => { tintFrom = tint; tintTo = c; tintAmt = still.matches ? 1 : 0; if (tintAmt) tint = c; wake(); };
    if (!src) { artImg = null; turnTo(WHITE); return; }
    const img = new Image();
    img.onload = () => { if (art !== src) return; artImg = img; artAmt = still.matches ? 1 : 0; wake(); };
    img.onerror = () => { if (art !== src) return; artImg = null; wake(); };
    img.src = src;
    coverColor(src).then((c) => { if (art === src) turnTo(lightOf(c)); });
  }

  // ---------------------------------------------------------------------------
  // Things drawn once
  // ---------------------------------------------------------------------------
  const dust = Array.from({ length: 150 }, (_, i) => { const r = (n) => { const s = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return s - Math.floor(s); }; return { a: r(1) * TAU, d: 1.05 + r(2) * 2.6, s: 0.4 + r(3) * 0.9, b: 0.12 + r(4) * 0.4 }; });
  let corona = null; const coronas = new Map();
  /** Uneven rays around a black body, drawn in white and kept in each color it's used in. */
  function coronaIn(col) {
    if (!corona) {
      const S = 900; const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'); g.translate(S / 2, S / 2); const R = S * 0.25;
      const halo = g.createRadialGradient(0, 0, R * 0.98, 0, 0, S / 2); for (const [at, v] of [[0, 0.5], [0.07, 0.24], [0.28, 0.075], [1, 0]]) halo.addColorStop(at, rgba(WHITE, v));
      g.fillStyle = halo; g.fillRect(-S / 2, -S / 2, S, S); g.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 420; i++) {
        const a = (i / 420) * TAU; const n = 0.5 + 0.22 * Math.sin(a * 2 + 0.6) + 0.16 * Math.sin(a * 5 + 2.1) + 0.12 * Math.sin(a * 11 + 4); const far = R * (1.06 + n * 0.72);
        const ray = g.createRadialGradient(0, 0, R * 0.97, 0, 0, far); ray.addColorStop(0, rgba(WHITE, 0.055 * n)); ray.addColorStop(1, rgba(WHITE, 0));
        g.fillStyle = ray; g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, far, a - 0.028, a + 0.028); g.fill();
      }
      corona = document.createElement('canvas'); corona.width = corona.height = S; const soft = corona.getContext('2d'); soft.filter = 'blur(5px)'; soft.drawImage(c, 0, 0);
    }
    const key = col.join();
    if (!coronas.has(key)) {
      const c = document.createElement('canvas'); c.width = c.height = corona.width; const g = c.getContext('2d'); g.drawImage(corona, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = `rgb(${key})`; g.fillRect(0, 0, c.width, c.height);
      if (coronas.size > 3) coronas.delete(coronas.keys().next().value); coronas.set(key, c);
    }
    return coronas.get(key);
  }

  // ---------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------
  const flat = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  /** Stand at an angle on a ring around the record, feet outward. */
  function stand(cam, r, a, scale = 1) { const s = Math.sin(a); const c = Math.cos(a); ctx.setTransform(dpr * c * scale, -dpr * s * scale, dpr * s * scale, dpr * c * scale, dpr * (cam.x + r * s), dpr * (cam.y + r * c)); }
  const inSight = (cam, r, a, pad) => { const x = cam.x + r * Math.sin(a); const y = cam.y + r * Math.cos(a); return x > -pad && x < W + pad && y > -pad && y < H + pad; };
  const circle = (cam, r) => { ctx.beginPath(); ctx.arc(cam.x, cam.y, r, 0, TAU); };

  function draw() {
    const t = pos; const cam = camera(); const light = lightAt(t, cam); const p = shownLine();
    if (browse !== null && light.item !== Math.round(p)) { light.on *= 1 - browsing; light.bead *= 1 - browsing; light.ember = null; }
    flat(); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#0d0d0d'; ctx.fillRect(0, 0, W, H);
    const spin = still.matches ? 0 : t * 0.045;

    // Dust, farther than the record: it shifts less as you step back.
    const deep = cam.R * 0.35 + H * 0.35;
    for (const s of dust) { const a = s.a + spin * 0.08; const x = cam.x + Math.sin(a) * s.d * deep; const y = cam.y + Math.cos(a) * s.d * deep; if (x < 0 || x > W || y < 0 || y > H) continue; ctx.fillStyle = rgba(WHITE, s.b); ctx.fillRect(x, y, s.s, s.s); }

    // Light from behind.
    ctx.globalCompositeOperation = 'lighter';
    if (cam.back > 0.01) {
      const S = cam.R * 4; ctx.save(); ctx.translate(cam.x, cam.y); ctx.rotate(still.matches ? 0 : -t * 0.006);
      for (const [c, k] of [[tintFrom, 1 - tintAmt], [tintTo, tintAmt]]) if (k > 0.01) { ctx.globalAlpha = cam.back * 0.85 * k; ctx.drawImage(coronaIn(c), -S / 2, -S / 2, S, S); }
      ctx.restore();
    }
    const glow = (lerp(0.34, 0.3, light.moon) + light.held * 0.16) * light.on * (light.wide ? 0.7 : 1);
    if (glow > 0.005) {
      const x = cam.x + cam.R * Math.sin(light.a); const y = cam.y + cam.R * Math.cos(light.a); const r = light.wide ? type.wide * 0.62 : lerp(type.size * 5.4, cam.R * 0.75, light.moon) * (1 + light.held * 0.35);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r); for (const [at, v] of [[0, 1], [0.16, 0.46], [0.45, 0.13], [1, 0]]) g.addColorStop(at, rgba(tint, glow * v));
      ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    record(cam, spin);

    // The edge itself: a hair of light all along it, and much more near the light.
    ctx.strokeStyle = rgba(tint, lerp(0.22, 0.38, cam.back)); ctx.lineWidth = 1; circle(cam, cam.R); ctx.stroke();
    if (light.on > 0.01) {
      const sigma = light.wide ? (type.wide * 0.5) / cam.R : lerp((type.size * 2.6) / cam.R, 0.5, light.moon); const mid = Math.PI / 2 - light.a; const span = Math.min(Math.PI * 0.98, sigma * 2.6);
      for (const [width, strength, part] of [[1.2, 0.85, 1], [2.4, 0.7, 0.55]]) { // brighter and thicker toward it
        const g = ctx.createConicGradient(mid - Math.PI, cam.x, cam.y); for (let s = -8; s <= 8; s++) g.addColorStop(0.5 + ((s / 8) * span * part) / TAU, rgba(tint, Math.abs(s) === 8 ? 0 : Math.exp(-(((s / 8) * 2.4) ** 2)) * strength * light.on));
        ctx.strokeStyle = g; ctx.lineWidth = width; ctx.beginPath(); ctx.arc(cam.x, cam.y, cam.R, mid - span * part, mid + span * part); ctx.stroke();
      }
    }
    words(cam, t, p, light);
    bead(cam, light, light.a, light.bead);
    if (light.ember) bead(cam, light, light.ember.a, light.ember.on);
  }

  function record(cam, spin) {
    ctx.fillStyle = '#000'; circle(cam, cam.R); ctx.fill();
    // Grooves nothing is written in yet, and the sheen that says it's vinyl.
    const pitch = pitchOf(cam); const step = Math.max(1, Math.ceil(3 / pitch));
    ctx.lineWidth = 0.6; ctx.strokeStyle = rgba(WHITE, pitch > 9 ? 0.075 : 0.052);
    for (let i = 0; i < type.rings; i += step) { const r = cam.R * 0.98 - pitch * (i + 0.05); if (cam.y + r < 0 || r < cam.R * (cam.label + 0.04)) break; circle(cam, r); ctx.stroke(); }
    const sheen = ctx.createConicGradient(0.5, cam.x, cam.y); for (const [s, v] of [[0, 0], [0.07, 0.07], [0.15, 0], [0.5, 0], [0.58, 0.05], [0.66, 0], [1, 0]]) sheen.addColorStop(s, rgba(WHITE, v));
    ctx.fillStyle = sheen; circle(cam, cam.R * 0.985); ctx.fill();
    const L = cam.R * cam.label * 0.94; if (cam.y + L < 0) return;
    ctx.fillStyle = '#1b1b1b'; circle(cam, L); ctx.fill();
    if (artImg && artImg.naturalWidth) {
      const w = artImg.naturalWidth; const hi = artImg.naturalHeight; const s = Math.min(w, hi);
      ctx.save(); ctx.globalAlpha = artAmt; circle(cam, L); ctx.clip(); ctx.translate(cam.x, cam.y); ctx.rotate(-spin); ctx.drawImage(artImg, (w - s) / 2, (hi - s) / 2, s, s, -L, -L, L * 2, L * 2); ctx.restore();
    }
    ctx.fillStyle = '#000'; circle(cam, Math.max(2, L * 0.048)); ctx.fill();
  }

  /** A pressed row, around its groove until it meets itself. `since`: seconds since it was sung. */
  function groove(cam, row, no, R, size, alpha, turn, since) {
    const s = size / UNIT; const copies = Math.max(1, Math.floor(TAU / (((row.width + 150) * s) / R))); const gap = TAU / copies; const run = clamp(since / 5);
    // As the record moves off, the repeats turn into marks where the words are (one stroke a ring).
    const off = smooth(0.02, 0.2, cam.back);
    if (off > 0 && no % Math.ceil(3 / pitchOf(cam)) === 0) {
      if (!row.dash) row.dash = row.chunks.flatMap((k, n) => [k.w, Math.max(1, row.chunks[n + 1] ? row.chunks[n + 1].x - k.x - k.w : 150)]);
      const u = (gap * R) / (row.width + 150); const from = Math.PI / 2 - turn - gap / 2;
      flat(); ctx.globalAlpha = 1; ctx.setLineDash(row.dash.map((d) => d * u)); ctx.lineWidth = Math.max(0.7, size * 0.3); ctx.strokeStyle = rgba(WHITE, 0.26 * off * fresh);
      // While the record is still bigger than the window, only the stretch in sight: a dash is a shape to cut out, seen or not.
      const all = TAU * clamp(run + 1 / copies); const reach = R > H ? Math.asin(clamp((W / 2 + 20) / R)) : Math.PI; const start = reach < 1.5 ? ((((Math.PI / 2 - reach - from) % TAU) + TAU) % TAU) : 0; const until = start + (reach < 1.5 ? reach * 2 : TAU);
      for (const [a, b] of [[start, Math.min(until, all)], [0, Math.min(until - TAU, all)]]) if (b > a) { ctx.lineDashOffset = a * R; ctx.beginPath(); ctx.arc(cam.x, cam.y, R, from + a, from + b); ctx.stroke(); }
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
    }
    if (size < 4.2) return;
    const k0 = size / atlas.px;
    for (let c = 0; c < copies; c++) {
      const shown = c ? alpha * 0.36 * (1 - off) * clamp(run * copies - c) : alpha * (1 - 0.35 * off); if (shown < 0.01) break;
      const mid = turn + gap * c; if (!cam.far && !inSight(cam, R, mid, row.width * s)) continue;
      ctx.globalAlpha = shown;
      for (const k of row.chunks) {
        const a = mid + ((k.x + k.w / 2 - row.width / 2) * row.side * s) / R; if (!inSight(cam, R, a, k.w * s)) continue;
        stand(cam, R, a, k0); ctx.drawImage(atlas.canvas, ...k.at, -k.at[2] / 2, -atlas.px * 1.1, k.at[2], k.at[3]);
      }
    }
    ctx.globalAlpha = 1;
  }

  function words(cam, t, p, light) {
    boxes = []; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
    const k0 = Math.floor(p); const f = p - k0; const k1 = Math.min(k0 + 1, items.length - 1); const shown = (1 - smooth(0, 0.5, beside)) * fresh; const low = H - floor - (browse === null ? 0 : 50);
    for (let j = 0; j < Math.min(items.length, k0 + 7); j++) {
      const it = items[j]; if (!it.rows || !it.rows.length) continue;
      const A = place(k0, j, cam); const B = f > 0.001 ? place(k1, j, cam) : A; const title = it.kind === 'title'; const sung = j < k0 || (j === k0 && f > 0.5);
      // Pressed lines go round with the record, starting gently from where they were sung.
      const since = lerp(Math.max(0, t - (items[j + 1] ? items[j + 1].t : length)), Math.max(0, p - j - 1) * 3.4, browsing);
      const turn = still.matches ? (((j * 7) % 5) - 2) * 0.09 : -(since - 2 * (1 - Math.exp(-since / 2))) * 0.045;
      let veil = sung ? fresh : shown;
      if (j > p + 0.5) { const e = it.rows.length - 1; veil *= 1 - smooth(low - 42, low, cam.y + cam.R + lerp(A[e].off, B[e].off, f)); if (j > Math.ceil(p) + 1) veil *= 1 - cam.far; }
      it.rows.forEach((row, r) => {
        const R = cam.R + lerp(A[r].off, B[r].off, f); const size = lerp(A[r].size, B[r].size, f); let alpha = lerp(A[r].alpha, B[r].alpha, f) * veil; const s = size / UNIT;
        if (alpha < 0.01 || R < cam.R * (cam.label + 0.04)) return;
        if (sung && size < (phone ? 14 : 20)) { groove(cam, row, it.ring + r, R, size, alpha, turn, since); return; }
        const half = (row.width * s) / 2 / R;
        if (!sung && !title) boxes.push({ row: it.row, item: j, r0: R - size, r1: R + size * 0.3, half: half + 0.02 });
        if (hover === it.row && !sung && !title && j !== Math.round(p)) alpha = Math.min(1, alpha + 0.3);
        ctx.font = font(UNIT);
        const lit = title ? 1 : it.worded ? 0 : t < it.t ? smooth(it.t - 0.25, it.t + 0.15, t) : 1;
        const close = title ? 0 : smooth(type.size * it.fit * 0.5, type.size * it.fit * 0.95, size); // farther out a line is only its own gray
        for (const g of row.glyphs) {
          const a = ((g.x + g.w / 2 - row.width / 2) * row.side * s) / R + (sung ? turn : 0); if (!inSight(cam, R, a, size)) continue;
          let v = lit; let up = 0;
          if (it.worded) { const w = row.bySpan.get(g.part); const head = w.x + (w.w + 34) * clamp((t - w.t) / sweep(w)) - 17; v = t < w.t ? 0 : clamp((head - g.x - g.w / 2) / 34 + 0.5); up = v * (1 - smooth(w.t + w.d, w.t + w.d + 0.7, t)); }
          if (browse !== null && light.item !== j) { v = lerp(v, 1, browsing); up = 0; }
          stand(cam, R - up * size * 0.045, a, s); ctx.fillStyle = rgba(WHITE, lerp(alpha, lerp(0.46, 1, v) * (sung ? alpha : veil), close)); ctx.fillText(g.ch, 0, 0);
        }
        if (marked === it.row && !title && r === it.rows.length - 1) { flat(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(cam.x, cam.y, R + size * 0.36, Math.PI / 2 - half, Math.PI / 2 + half); ctx.stroke(); }
      });
    }
    flat();
  }

  /** The light where it breaks over the edge. Going round the record it's a moon; over a word, a flare along the edge. */
  function bead(cam, light, a, k) {
    if (k < 0.01) return;
    const size = lerp(type.size * 0.3, cam.R * 0.085, light.moon) * (1 + light.held * 0.5);
    ctx.globalCompositeOperation = 'lighter'; stand(cam, cam.R, a);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 1.6); g.addColorStop(0, rgba(WHITE, k)); g.addColorStop(0.13, rgba(tint, 0.85 * k)); g.addColorStop(0.35, rgba(tint, 0.24 * k)); g.addColorStop(1, rgba(tint, 0));
    ctx.fillStyle = g; ctx.fillRect(-size * 1.6, -size * 1.6, size * 3.2, size * 3.2);
    ctx.scale(1, 0.05); const L = size * lerp(5.5, 2.6, light.moon); const s = ctx.createRadialGradient(0, 0, 0, 0, 0, L); s.addColorStop(0, rgba(tint, 0.8 * k)); s.addColorStop(1, rgba(tint, 0)); ctx.fillStyle = s; ctx.fillRect(-L, -L, L * 2, L * 2);
    ctx.globalCompositeOperation = 'source-over'; flat();
  }

  // ---------------------------------------------------------------------------
  // Running
  // ---------------------------------------------------------------------------
  const wake = () => { if (on && !raf) { if (!last) last = performance.now(); raf = requestAnimationFrame(frame); } };
  /** Change something the picture hangs on, and ease there from what was shown rather than jump. */
  function ease(change) {
    const p = shownLine(); const far = farAt(); change();
    if (still.matches) { skew = 0; farSkew = 0; return; }
    const limit = (v, n) => clamp(v, -n, n);
    skew = 0; skew = limit(p - shownLine(), 3); farSkew = limit(far - away(pos), 1);
  }
  const toward = (v, to, rate) => (still.matches || Math.abs(to - v) < 0.002 ? to : lerp(v, to, rate));

  let late = 0; let sharp = true; // a graphics card that can't keep up gets fewer pixels
  function frame(now) {
    raf = 0; if (!on) return;
    if (now - last < 9) { raf = requestAnimationFrame(frame); return; } // sixty or so a second is plenty
    const gone = (now - last) / 1000; const dt = Math.min(0.5, Math.max(0.001, gone)); last = now;
    const c = does.clock();
    if (c.playing) pos += dt;
    if (Math.abs(c.t - pos) > 0.4) ease(() => { pos = c.t; }); else pos = c.playing ? pos + (c.t - pos) * Math.min(1, dt * 2) : lerp(pos, c.t, Math.min(1, dt * 10));
    if (!c.playing && Math.abs(c.t - pos) < 0.004) pos = c.t;
    const fast = 1 - Math.exp(-dt * 8); const slow = 1 - Math.exp(-dt * 5);
    skew = toward(skew, 0, fast); farSkew = toward(farSkew, 0, 1 - Math.exp(-dt * 3)); browsing = toward(browsing, browse === null ? 0 : 1, fast); beside = toward(beside, view === 'beside' ? 1 : 0, slow);
    fresh = Math.min(1, fresh + dt * 2.5); artAmt = Math.min(1, artAmt + dt * 2.5);
    if (tintAmt < 1) { tintAmt = Math.min(1, tintAmt + dt * 1.1); tint = tintFrom.map((v, i) => Math.round(lerp(v, tintTo[i], tintAmt))); }
    draw();
    let row = -1; if (view === 'follow') for (const i of lineItems) { if (items[i].t > pos) break; row = items[i].row; }
    if (row !== current) { current = row; does.line(row); }
    const busy = skew || farSkew || fresh < 1 || artAmt < 1 || tintAmt < 1 || browsing !== (browse === null ? 0 : 1) || beside !== (view === 'beside' ? 1 : 0) || pos !== c.t;
    if (c.playing && sharp && dpr > 1.3) { late = gone > 0.03 && gone < 0.3 ? late + 1 : Math.max(0, late - 2); if (late > 50) { sharp = false; measure(); } }
    if ((c.playing || busy) && !document.hidden) raf = requestAnimationFrame(frame); else last = 0;
  }

  function measure() {
    const r = canvas.getBoundingClientRect(); if (!r.width || !r.height) return;
    W = r.width; H = r.height; dpr = Math.min(sharp ? 2 : 1.25, window.devicePixelRatio || 1); phone = W <= 700;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); layType(); if (on) { if (!last) last = performance.now() - 16; draw(); wake(); }
  }
  new ResizeObserver(() => { if (on) measure(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = 0; wake(); } });

  // ---------------------------------------------------------------------------
  // What you can do
  // ---------------------------------------------------------------------------
  const canLook = () => view === 'follow' && lineItems.length > 0;
  function lookAt(item) { if (browse === item) return; ease(() => { browse = item; }); does.browse(browse !== null); wake(); }
  /** Look some lines further on or back. Returns the line's number. */
  function step(by) {
    if (!canLook()) return -1;
    const now = browse === null ? lineAt(pos) : browse; let near = 0; lineItems.forEach((n, i) => { if (Math.abs(n - now) < Math.abs(lineItems[near] - now)) near = i; });
    const item = lineItems[clamp(near + by, 0, lineItems.length - 1)]; lookAt(item); return items[item].row;
  }
  const under = (e) => { const b = canvas.getBoundingClientRect(); const cam = camera(); const x = e.clientX - b.left - cam.x; const y = e.clientY - b.top - cam.y; const r = Math.hypot(x, y); const a = Math.atan2(x, y); const hit = canLook() && does.seek ? boxes.find((q) => r >= q.r0 && r <= q.r1 && Math.abs(a) <= q.half) : null; return hit ? hit.row : -1; };
  let pull = 0; let drag = null; let dragged = false;
  canvas.addEventListener('wheel', (e) => { if (!canLook() || e.ctrlKey) return; e.preventDefault(); pull += e.deltaMode ? e.deltaY * 30 : e.deltaY; if (Math.abs(pull) > 60) { step(Math.sign(pull)); pull = 0; } }, { passive: false });
  canvas.addEventListener('pointerdown', (e) => { dragged = false; drag = e.pointerType === 'mouse' ? null : e.clientY; });
  canvas.addEventListener('pointermove', (e) => {
    if (drag !== null) { const d = drag - e.clientY; if (Math.abs(d) > 44) { step(Math.sign(d)); drag = e.clientY; dragged = true; } return; }
    const row = under(e); if (row !== hover) { hover = row; canvas.style.cursor = row >= 0 ? 'pointer' : ''; wake(); }
  });
  for (const type_ of ['pointerup', 'pointercancel']) canvas.addEventListener(type_, () => { drag = null; });
  canvas.addEventListener('pointerleave', () => { if (hover !== -1) { hover = -1; canvas.style.cursor = ''; wake(); } });
  canvas.addEventListener('click', (e) => { const row = dragged ? -1 : under(e); if (row >= 0) does.seek(row); });

  let ready = false;
  return {
    canvas, cover, step,
    /** clock() → { t (seconds), playing, through (0 to 1, or null) }; line(row); seek(row) or null; browse(away from the song). */
    connect(fns) { does = { ...does, ...fns }; wake(); },
    /** lines: as the lyrics come, only when they're to be followed. length: of the song, in seconds. */
    set(next, how) {
      const same = next.key === song.key;
      if (same && next.lines === song.lines && next.length === song.length && how === view) return;
      const was = view; const old = items.length;
      ease(() => { song = next; view = how; if (!same || next.lines.length === 0 || was !== how) browse = null; layTime(); layType(); if (on) { const c = does.clock(); pos = c.t; } });
      if (!same) { skew = 0; fresh = still.matches ? 1 : 0; } else if (!old) skew = 0;
      hover = -1; current = -2; does.browse(browse !== null); wake();
    },
    follow() { lookAt(null); },
    /** Look at a line: the keyboard is on it. */
    look(row) { const i = items.findIndex((it) => it.row === row && it.kind === 'line'); if (canLook() && i >= 0 && Math.round(shownLine()) !== i) lookAt(i); },
    mark(row) { if (marked !== row) { marked = row; wake(); } },
    room(px) { if (floor !== px) { floor = px; wake(); } },
    start() {
      on = true; last = 0; pos = does.clock().t; skew = 0; farSkew = 0; beside = view === 'beside' ? 1 : 0; current = -2; measure(); wake();
      if (!ready) { ready = true; Promise.all([document.fonts.load('100px "Eclipse Display"', 'Aa'), document.fonts.load('400 100px Jost', 'Aa')]).then(() => { if (on) measure(); }, () => {}); }
    },
    stop() { on = false; cancelAnimationFrame(raf); raf = 0; browse = null; browsing = 0; hover = -1; marked = -1; },
    wake,
  };
})();
