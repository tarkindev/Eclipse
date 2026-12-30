'use strict';

/* global eclipse, App, Drawer, Playback, Scene, Wrapped, h, $, fill, cover, toast */
/* exported Rewind, Routes */

// Two ways to move through your taste. Rewind takes the map and Taste back to an
// earlier date, along a time line at the bottom. Routes finds a way from one
// album to another through albums that change a little at each step. What was
// where, and which way to go, are Eclipse's rules (blood/journeys.blood). The
// space draws them (map.js); this has the words, the buttons and the time line.

const Rewind = (() => {
  const WHOLE = 12000; // ms Play takes over the whole line
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  let z = null;     // { by ('rated' or 'released'), from, to, marks, steps, t (where it is now), sig }
  let running = 0;  // the frame Play is waiting for
  let asked = 0;    // counts questions, so a late answer to an earlier one is dropped
  let range = null; let output = null; let marks = null; let height = 0;
  const bar = h('div', { class: 'rewind', role: 'group', 'aria-label': 'Rewind', hidden: true });
  document.querySelector('.content').append(bar);

  const byYear = () => z.by === 'released';
  const day = (t, long) => new Date(t).toLocaleDateString('en-US', { month: long ? 'long' : 'short', day: 'numeric', year: long || new Date(z.from).getFullYear() !== new Date(z.to).getFullYear() ? 'numeric' : undefined });
  const when = () => (byYear() ? String(z.t) : z.t >= z.to ? 'Today' : day(z.t));

  /** The ratings your albums had by now on the line, by id. One that isn't there yet is left out. */
  function ratings() {
    const m = new Map();
    for (const [id, steps] of z.steps) { let r; for (const [t, v] of steps) if (t <= z.t) r = v; else break; if (r !== undefined) m.set(id, r); }
    return m;
  }
  /** Take everything to where the line is. The space and Taste only hear about it when an album came, went or changed. */
  function apply() {
    const then = ratings(); const sig = [...then].join();
    if (sig !== z.sig) { z.sig = sig; z.then = then; if (App.active === 'taste') App.views.taste.rewound(then); else Scene.goBack(then); }
    if (range) { range.value = z.t; range.setAttribute('aria-valuetext', when()); output.textContent = when(); }
    if (App.active === 'taste') App.views.taste.retitle(); else Scene.say();
  }

  function pause() { if (!running) return; cancelAnimationFrame(running); running = 0; draw(); }
  function play() {
    if (z.t >= z.to) z.t = z.from;
    let at = z.t; let last = performance.now();
    const tick = (now) => {
      at += ((z.to - z.from) * Math.min(100, now - last)) / WHOLE; last = now; z.t = Math.min(z.to, byYear() ? Math.floor(at) : at);
      running = z.t < z.to ? requestAnimationFrame(tick) : 0; if (!running) draw(); apply();
    };
    running = requestAnimationFrame(tick); draw(); apply();
  }

  const icon = (d) => h('svg', { viewBox: '0 0 32 32', width: '14', height: '14', 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d }));
  const PLAY = 'M10 6.9c0-1.2 1.3-1.9 2.3-1.3l14.2 9.1c.9.6.9 2 0 2.6l-14.2 9.1c-1 .6-2.3-.1-2.3-1.3V6.9Z'; const PAUSE = 'M8 6h5.500v20H8zM18.500 6H24v20h-5.500z';
  const span = () => z.to - z.from || 1;
  const bars = () => { const most = Math.max(1, ...z.marks.map((m) => m[1])); return z.marks.map(([t, n]) => h('i', { style: { left: `${((t - z.from) / span()) * 100}%`, height: `${4 + 18 * Math.sqrt(n / most)}px` } })); };
  function draw() {
    const held = bar.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    range = h('input', { type: 'range', min: String(z.from), max: String(z.to), step: byYear() ? '1' : 'any', 'data-fk': 'range', 'aria-label': 'Go back to' }); range.value = z.t;
    range.addEventListener('input', () => { const t = Number(range.value); if (running) pause(); z.t = t; apply(); });
    // A year or a day at a time with the arrow keys, however long the line is.
    range.addEventListener('keydown', (e) => {
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -7, PageUp: 7 }[e.key]; if (!by || byYear()) return;
      e.preventDefault(); if (running) pause(); const d = new Date(z.t); z.t = Math.min(z.to, Math.max(z.from, new Date(d.getFullYear(), d.getMonth(), d.getDate() + by, 23, 59, 59).getTime())); apply();
    });
    marks = h('div', { class: 'rewind-marks', 'aria-hidden': 'true' }, bars());
    output = h('output', { text: when() }); range.setAttribute('aria-valuetext', when());
    fill(bar,
      h('button', { class: 'icon-button icon-button-primary', 'data-fk': 'run', 'aria-label': running ? 'Pause' : z.t >= z.to ? 'Play from the start' : 'Play', onclick: () => (running ? pause() : play()) }, icon(running ? PAUSE : PLAY)),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Go back by' }, [['rated', 'When you rated'], ['released', 'When they came out']].map(([k, t]) => h('button', { class: 'seg-item', role: 'radio', 'data-fk': k, 'aria-checked': String(z.by === k), onclick: () => { if (z.by !== k) load(k); } }, t))),
      h('div', { class: 'rewind-line' }, marks, range),
      output,
      h('button', { class: 'button button-sm', 'data-fk': 'back', onclick: stop }, 'Back to today'));
    if (held) { const el = bar.querySelector(`[data-fk="${held}"]`); if (el) el.focus({ preventScroll: true }); }
  }

  /** Fetch the line for `by` and stand at its end. */
  async function load(by) {
    const mine = ++asked; const line = await eclipse.albums.past(by).catch(() => null); if (mine !== asked) return;
    if (!line || !line.ok || !line.marks.length) { toast(by === 'released' ? 'None of your albums have a release year yet.' : 'Rate a few albums first. Then you can look back at them.'); return; }
    const fresh = !z; if (fresh) { Routes.stop(); if (Drawer.isOpen) Drawer.close(); Scene.alone(); }
    if (running) { cancelAnimationFrame(running); running = 0; }
    z = { by, from: line.from, to: line.to, marks: line.marks, steps: new Map(Object.entries(line.steps)), t: line.to, sig: null };
    if (!fresh) { draw(); apply(); return; }
    document.body.dataset.rewound = ''; $('player-rate').inert = true; bar.hidden = false; draw(); height = bar.offsetHeight + 8;
    apply(); if (App.active === 'map') range.focus({ preventScroll: true });
  }
  /** Your library changed: the line does too, while Play goes on and the slider stays in your hand. */
  async function refresh() {
    const { by } = z; const mine = asked; const line = await eclipse.albums.past(by).catch(() => null); if (mine !== asked || !z || !line || !line.ok) return;
    if (z.by !== by) { refresh(); return; }
    if (!line.marks.length) { stop(); return; }
    const end = z.t >= z.to; Object.assign(z, { from: line.from, to: line.to, marks: line.marks, steps: new Map(Object.entries(line.steps)), sig: null }); z.t = end ? z.to : Math.min(z.to, Math.max(z.from, z.t));
    range.min = String(z.from); range.max = String(z.to); fill(marks, bars()); apply();
  }
  function stop() {
    asked++; if (!z) return;
    const inside = bar.contains(document.activeElement); if (running) { cancelAnimationFrame(running); running = 0; }
    z = null; range = null; output = null; marks = null; bar.hidden = true; height = 0; delete document.body.dataset.rewound; $('player-rate').inert = false;
    if (App.active === 'taste') App.views.taste.rewound(null); else Scene.goBack(null);
    if (inside) { const el = document.querySelector(`#view-${App.active} [data-fk="rewind"]`); if (el) el.focus({ preventScroll: true }); }
  }

  /** The map's words while it shows an earlier date, or null. */
  function words() {
    if (!z) return null;
    const list = [...z.then.values()]; const rated = list.filter(Boolean).length; const top = Scene.strongest(); const pull = top ? ` ${top} ${z.t >= z.to ? 'pulls' : 'pulled'} hardest.` : '';
    if (byYear()) { const out = App.albums.length - z.steps.size; return [h('h2', { text: `Up to ${z.t}` }), h('p', { text: `${plural(list.length, 'album')} of yours ${list.length === 1 ? 'was' : 'were'} out.${pull}${out ? ` ${out.toLocaleString()} without a year ${out === 1 ? 'isn’t' : 'aren’t'} shown.` : ''}` })]; }
    return [h('h2', { text: z.t >= z.to ? 'Today' : day(z.t, true) }), h('p', { text: rated ? `${plural(rated, 'album')} rated.${pull}` : 'Nothing rated yet.' })];
  }
  /** Asked to open an album, which is about today. */
  function ask(id) { const a = App.byId.get(id); if (a) toast(`Leave Rewind to open ${a.title}, or to rate or play it.`, 'Open it', () => { stop(); Drawer.open(id); }); }

  // An album's panel is about today, so is the rest of Eclipse: opening one leaves Rewind.
  document.addEventListener('eclipse:drawer', () => { if (z && Drawer.isOpen) stop(); });
  document.addEventListener('eclipse:library', () => { if (z) refresh(); });
  window.addEventListener('resize', () => { if (z) height = bar.offsetHeight + 8; });

  return {
    /** Go back in time, or come back to today. */
    toggle() { if (z) stop(); else load('rated'); },
    stop, ask, words,
    /** Another section is about to show. Only the map and Taste go back. */
    leave(name) { if (name !== 'map' && name !== 'taste') stop(); },
    get on() { return Boolean(z); },
    get height() { return height; },
    /** The ratings your albums had then, by id, and what to call that moment; or null. */
    get then() { return z && { ratings: z.then, title: byYear() ? `Up to ${z.t}` : z.t >= z.to ? 'Today' : day(z.t, true), byYear: byYear() }; },
  };
})();

const Routes = (() => {
  let z = null;   // { from, to (album ids), without (stops you took out), stops: [{ id, jump }] }
  let asked = 0;
  const album = (id) => App.byId.get(id) || { title: 'An album', artist: '' };
  // What was searched for has done its job once an album is picked: left in the box, it would dim the route.
  const show = () => { if (z && z.from) App.views.library.unsearch(); Scene.route(z && { from: z.from, ids: z.stops && z.stops.map((s) => s.id), jumps: z.stops && z.stops.map((s) => s.jump) }); };
  const find = async (from, to, without = []) => { const res = await eclipse.albums.route(Scene.charted(), from, to, without).catch(() => null); return res && res.ok ? res.stops : null; };

  function start() { asked++; Rewind.stop(); if (Drawer.isOpen) Drawer.close(); Scene.alone(); z = {}; show(); }
  function stop() { asked++; if (!z) return; z = null; show(); }
  /** Find the way, for the two that were picked. */
  async function seek(focus) {
    const mine = ++asked; const stops = await find(z.from, z.to, z.without); if (mine !== asked || !z) return;
    if (!stops) { toast('Couldn’t find a way between those two.'); z = {}; } else z.stops = stops;
    show(); if (focus) { const el = document.querySelector(focus); if (el) el.focus({ preventScroll: true }); }
  }
  /** An album was picked: where to start, or where to end. */
  function take(id) {
    const a = App.byId.get(id); if (!z || z.stops || !a || id === z.from) return;
    if (!Scene.charted().some((o) => o.id === id && o.genres.length)) { toast(`${a.title} has no genres yet, so there’s no way to it. Add some in its panel.`); return; }
    if (!z.from) { z.from = id; show(); } else { z.to = id; seek(); }
  }
  /** Two albums you love from different genres, with a good way between them. */
  async function surprise() {
    const all = Scene.charted().filter((a) => a.genres.length && a.rating); const mine = ++asked;
    const loved = all.filter((a) => a.rating >= 9); const from = loved.length > 5 ? loved : all; const any = (l) => l[Math.floor(Math.random() * l.length)];
    let best = null;
    for (let i = 0; i < 6; i++) {
      const a = any(from); const far = from.filter((b) => b.id !== a.id && Scene.homeOf(b.id) !== Scene.homeOf(a.id)); const b = any(far.length ? far : from.filter((o) => o.id !== a.id)); if (!b) break;
      const stops = await find(a.id, b.id); if (mine !== asked || !z) return; if (!stops) continue;
      const cost = stops.filter((s) => s.jump).length * 3 + (stops.length < 4 ? 2 : 0); if (!best || cost < best.cost) best = { cost, stops }; if (!cost) break;
    }
    if (!best) { toast('Rate a few more albums first.'); return; }
    z = { from: best.stops[0].id, to: best.stops[best.stops.length - 1].id, stops: best.stops }; show();
  }
  function queue() {
    const ids = z.stops.map((s) => s.id); Playback.enqueueAll(ids);
  }

  /** The map's words while there's a route on it, or null. */
  function words() {
    if (!z) return null;
    const row = (...buttons) => h('div', { class: 'map-row' }, buttons); const cancel = h('button', { class: 'button button-quiet', 'data-fk': 'cancel', onclick: stop }, 'Cancel');
    const q = z.stops ? '' : Scene.asking; const best = q && App.views.library.best(q);
    const typed = !q ? '' : best ? `Press Enter for ${best.title} by ${best.artist}.` : `Nothing of yours matches “${q}”.`;
    if (!z.from) return [h('h2', { text: 'Pick where to start' }), h('p', { text: typed || 'Click a record, or search for one and press Enter. Eclipse finds a way through your albums to the next one you pick.' }), row(h('button', { class: 'button', 'data-fk': 'surprise', onclick: surprise }, 'Pick two for me'), cancel)];
    if (!z.stops) return [h('h2', { text: `From ${album(z.from).title}` }), h('p', { text: typed || 'Now pick where to end.' }), row(cancel)];
    const jumps = z.stops.filter((s) => s.jump).length; const n = z.stops.length;
    return [h('h2', { text: `${album(z.from).title} to ${album(z.to).title}` }),
      h('p', { text: n === 2 ? 'Nothing else you rated 3½ or more leads from one to the other, so it’s a single step.' : `${n} albums${jumps ? '' : ', each close to the last'}.${jumps ? ` ${jumps === 1 ? 'One step is a jump' : `${jumps} steps are jumps`}, drawn dashed.` : ''}` }),
      h('ol', { class: 'map-stops' }, z.stops.map((s, i) => { const a = album(s.id); return h('li', {},
        h('button', { class: 'map-stop', 'aria-label': `${a.title} by ${a.artist}${s.jump ? ', a jump from the one before' : ''}`, onclick: () => Drawer.open(s.id) }, cover(a, 'cover-sm'), h('span', {}, h('strong', { text: a.title }), h('span', { text: a.artist }))),
        i > 0 && i < n - 1 && h('button', { class: 'map-stop-x', 'aria-label': `Go around ${a.title}`, title: 'Go around this one', onclick: () => { z.without = [...(z.without || []), s.id]; seek('.map-stop-x, .map-row button'); } }, '×')); })),
      row(h('button', { class: 'button button-primary', onclick: queue }, 'Put in Up next'), h('button', { class: 'button', onclick: start }, 'New route'), h('button', { class: 'button button-quiet', onclick: stop }, 'Done'))];
  }

  document.addEventListener('eclipse:library', () => { if (z && [z.from, z.to, ...(z.stops || []).map((s) => s.id)].some((id) => id && !App.byId.has(id))) stop(); });
  // Noted before anything answers the key: by the time it gets here, what was open over the map has closed, and that's all Escape was for.
  let over = false; document.addEventListener('keydown', () => { over = Drawer.isOpen || Wrapped.isOpen || Boolean(document.querySelector('dialog[open]')); }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !['map', 'taste'].includes(App.active) || over) return;
    if (z && App.active === 'map') stop(); else Rewind.stop();
  });

  return {
    toggle() { if (z) stop(); else start(); },
    stop, take, words,
    /** Another section is about to show: a route you were still picking is dropped, a finished one waits on the map. */
    leave(name) { if (name !== 'map' && z && !z.stops) stop(); },
    get on() { return Boolean(z); },
    get picking() { return Boolean(z && !z.stops); },
  };
})();
