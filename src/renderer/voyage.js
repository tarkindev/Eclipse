'use strict';

/* global eclipse, App, Cosmos, Flight, Orbits, Playback, Scene, Rewind, Routes, Drawer, h, $, fill, toast, starRow, starInput, TOUCH */
/* exported Voyage */

// Flying through your taste map in a rocket: every genre where the map has it,
// every album a planet you can land on and walk about, its songs standing along
// the way out from the ship. Where everything is, how the ship moves and what an
// album's ground is like are worked out in Blood (flight.js); cosmos.js draws it.
// This is what you press, and the words over it.
const Voyage = (() => {
  const el = $('voyage');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const KEYS = 'eclipse.flown'; // how many flights the keys have been shown on
  const SIGN = 512;             // a song's sign, in pixels a side

  let open = false; let starting = 0;
  let canvas = null; let cosmos = null; let flight = null; let code = null; let watch = null;
  let suns = []; let planets = []; let shape = ''; // the galaxy, as the map had it
  let media = { status: 'loading' };
  let raf = 0; let last = 0; let time = 0;
  let marked = -1; let point = null;  // what the pointer is over, and where it is
  let behind = false; let chart = false; let keysOpen = false;
  let album = null;                   // the one landed on: { i, a, mine, songs, signs }
  let lastFocus = null; let inerted = [];
  const held = new Set();             // keys that are down
  const fingers = new Map();          // pointers that are down: id -> { x, y, x0, y0, t, role, dragged }
  let looked = [0, 0]; let jumped = false; let set = -1;

  const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const count = (n, one, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
  const own = (p) => (p && p.owner === 'me' ? App.byId.get(p.id) || null : p ? App.albums.find((a) => a.key === p.key) || null : null);

  // ------------------------------------------------------------ the galaxy
  /** The map's genres and the people around it, with their albums, as the flight takes them. */
  function gather() {
    const { wells, systems } = Scene.chart(); suns = []; planets = [];
    for (const w of [...wells, ...systems]) {
      const sun = suns.length;
      suns.push({ name: w.friend ? `friend ${w.id}` : w.name, label: w.friend ? w.name : Orbits.genreName(w.name), friend: w.friend ? w.id : '', x: w.x, y: w.y, b: w.b, R: w.R, m: w.m, bare: Boolean(w.bare), rings: w.rings.map((r) => r.r), count: w.list.length });
      for (const { a, goal } of w.list) {
        const src = a.src || a;
        planets.push({ name: a.id, id: a.id, key: a.key, owner: a.owner, sun, r: goal.r, th: goal.th, size: goal.size, rating: a.rating || 0, title: src.title || a.title, artist: src.artist || a.artist, year: src.year || 0, image: src.image || a.image || '' });
      }
    }
    const sig = JSON.stringify([suns.map((s) => [s.name, s.x, s.y, s.R]), planets.map((p) => [p.id, p.sun, p.r, p.th, p.rating, p.image])]);
    const changed = sig !== shape; shape = sig; return changed;
  }
  const galaxy = () => ({ suns, planets });
  const named = (what) => (what >= Flight.SUN ? suns[what - Flight.SUN] : planets[what]) || null;

  function onLibrary() {
    if (!open || !flight) return;
    const was = album && planets[album.i]; if (!gather()) { if (album) { album.a = own(planets[album.i]); resign(); } cards(); return; }
    const i = was ? planets.findIndex((p) => p.id === was.id) : -1;
    flight.change(galaxy(), i); cosmos.galaxy(flight.shape, planets.map((p) => p.image)); marked = -1;
    if (album) { if (i < 0) album = null; else { album.i = i; album.a = own(planets[i]); resign(); } }
    cards();
  }
  document.addEventListener('eclipse:library', () => setTimeout(onLibrary, 0)); // the map first

  // ------------------------------------------------------------ what's on
  const active = () => media.status === 'active' && !Playback.waiting(media);
  /** The album and song that are on: { i (its planet), a, song, part }. */
  function playing() {
    if (!active() || !media.title) return null;
    const a = App.albumOf(media); if (!a) return null;
    const song = Orbits.songAt(Orbits.songs(a), a, media);
    const pos = (media.positionMs || 0) + (media.playing ? Math.max(0, Date.now() - (media.receivedAt || Date.now())) : 0);
    return { i: planets.findIndex((p) => p.owner === 'me' && p.id === a.id), a, song, part: media.durationMs ? Math.min(1, pos / media.durationMs) : 0 };
  }

  // ------------------------------------------------------------ the page
  const ICON = { close: 'M6 6l12 12M18 6L6 18', play: 'M8 5.5v13l10.5-6.5z', pause: 'M8 6v12M16 6v12' };
  const icon = (d, solid) => h('svg', { viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' }, h('path', solid ? { d, fill: 'currentColor' } : { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }));
  const does = (text, fn, { main, key, label } = {}) => h('button', { class: `button${main ? ' button-primary' : ''}`, 'aria-label': label, onclick: fn }, text, key && !TOUCH.matches && h('kbd', { text: key }));
  const layer = h('div', { class: 'vo-names', 'aria-hidden': 'true' });
  const names = Array.from({ length: 24 }, () => { const n = h('span', { class: 'vo-name', hidden: true }, h('b'), h('i')); layer.append(n); return n; });
  const aim = h('div', { class: 'vo-aim', 'aria-hidden': 'true' });
  const stick = h('div', { class: 'vo-stick', hidden: true, 'aria-hidden': 'true' }, h('i'));
  const topEl = h('div', { class: 'vo-top' }); const placeEl = h('div', { class: 'vo-place' }); const onEl = h('div', { class: 'vo-on' });
  const sayEl = h('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  const arc = (cls) => h('circle', { class: cls, cx: '40', cy: '40', r: '34', pathLength: '100' });
  const speedText = h('b', { text: '0' }); const speedArc = arc('vo-arc'); const setArc = arc('vo-set');
  const gauge = h('div', { class: 'vo-gauge', 'aria-hidden': 'true' }, h('svg', { viewBox: '0 0 80 80' }, arc('vo-ring'), setArc, speedArc), speedText);
  const slide = h('input', { class: 'vo-throttle', type: 'range', min: '0', max: '100', value: '35', 'aria-label': 'Throttle', oninput: (e) => { set = Number(e.target.value) / 100; } });
  const boost = h('button', { class: 'vo-boost', 'aria-label': 'Boost' }, 'Boost');
  boost.addEventListener('pointerdown', (e) => { boost.setPointerCapture(e.pointerId); held.add('boost'); }); for (const t of ['pointerup', 'pointercancel']) boost.addEventListener(t, () => held.delete('boost'));
  const chartEl = h('div', { class: 'vo-chart', role: 'dialog', 'aria-label': 'Star chart', hidden: true });
  const keysEl = h('div', { class: 'vo-keys', hidden: true });
  const waitEl = h('div', { class: 'vo-wait' }, h('p', { text: 'Fueling up' }));

  function drawTop() {
    const phase = flight ? flight.now.phase : 'flying'; const ground = Boolean(flight && flight.now.onGround);
    fill(topEl,
      h('button', { class: 'button', onclick: () => close() }, 'Leave', !TOUCH.matches && !ground && h('kbd', { text: 'Esc' })),
      !ground && phase !== 'nearing' && does('Star chart', () => showChart(!chart), { key: 'M' }),
      !ground && phase !== 'nearing' && does(behind ? 'Cockpit' : 'Outside', turnView, { key: 'V', label: behind ? 'See it from the cockpit' : 'See the ship from behind' }),
      h('button', { class: 'button', 'aria-expanded': String(keysOpen), onclick: () => showKeys(!keysOpen) }, 'Controls'));
  }

  // ---- What you're at, and what you can do there ----
  let cardSig = ''; let said = '';
  function cards(force) {
    if (!open || !flight) return;
    const n = flight.now; const on = playing(); const ground = n.phase === 'walking';
    const what = n.onGround ? -2 : n.phase === 'nearing' || n.phase === 'leaving' ? n.landed : n.going >= 0 ? n.going : n.near >= 0 ? n.near : marked >= 0 ? marked : n.aimed;
    const song = ground && album && n.stone >= 0 ? n.stone : -1; const a = album && album.a;
    const sig = JSON.stringify([n.phase, what, n.near, n.going, song, a && [a.id, a.rating, a.review, a.image], song >= 0 && sigOf(album.songs[song]), on && [on.a.id, on.song], media.playing, media.title, active(), behind, TOUCH.matches, shape.length, album && album.ready]);
    if (sig === cardSig && !force) return;
    if (!force && el.querySelector('.vo-place :is([role="slider"], button):active')) return; // being pressed: when it's let go
    cardSig = sig; el.dataset.phase = n.phase; el.toggleAttribute('data-ground', n.onGround);
    const f = document.activeElement; const key = placeEl.contains(f) ? f.dataset.fk : null;
    if (song >= 0) fill(placeEl, ...songCard(song, on)); else if (n.onGround) fill(placeEl, ...(ground ? albumCard(on) : [])); else fill(placeEl, ...skyCard(what, n));
    if (key) { const again = placeEl.querySelector(`[data-fk="${key}"]`); if (again) again.focus({ preventScroll: true }); }
    const words = song >= 0 ? `${album.songs[song].title}` : n.phase === 'walking' && album ? `On ${planets[album.i].title}` : n.near >= 0 ? `Close to ${planets[n.near].title}. F lands there.` : '';
    if (words && words !== said) { said = words; sayEl.textContent = words; }
    drawOn(); drawTop();
  }
  const head = (title, sub, small) => [h('h2', { class: small ? 'is-small' : '', text: title, title }), sub && h('p', { class: 'vo-sub', text: sub })];
  function skyCard(what, n) {
    const t = named(what); if (!t) return [];
    if (what >= Flight.SUN) {
      const sub = t.friend ? `${count(t.count, 'album')} of theirs` : t.bare ? `${count(t.count, 'album')} with no genre` : count(t.count, 'album');
      return [...head(t.label, sub), n.going === what ? h('p', { class: 'vo-note', text: 'On the way' }) : h('div', { class: 'vo-row' }, does('Fly there', () => flight.go(what)))];
    }
    const theirs = t.owner !== 'me'; const who = theirs ? suns[t.sun].label : '';
    const going = n.phase === 'going' && n.going === what; const down = n.phase === 'nearing'; const leaving = n.phase === 'leaving';
    return [...head(t.title, [t.artist, t.year || null].filter(Boolean).join(', ')),
      h('div', { class: 'vo-row' }, t.rating ? starRow(t.rating, 'stars-sm') : h('span', { class: 'vo-note', text: 'Not rated yet' }), theirs && who && h('span', { class: 'vo-note', text: `${who}’s rating` })),
      down || leaving ? null : h('div', { class: 'vo-row' }, going ? does('Stop', () => flight.stop(), {}) : n.near === what ? does('Land', land, { main: true, key: 'F' }) : does('Fly there and land', () => flight.go(what, true), { key: n.aimed === what || n.near < 0 ? 'F' : '' }))];
  }
  function albumCard(on) {
    const p = planets[album.i]; const a = album.a; const theirs = p.owner !== 'me'; const mine = on && a && on.a.id === a.id;
    return [...head(p.title, [p.artist, p.year || null].filter(Boolean).join(', ')),
      theirs && h('div', { class: 'vo-row' }, p.rating ? starRow(p.rating, 'stars-sm') : null, h('span', { class: 'vo-note', text: p.rating ? `${suns[p.sun].label}’s rating` : `${suns[p.sun].label} hasn’t rated it` })),
      a && h('div', { class: 'vo-row' }, (() => { const s = starInput(a.rating, (v) => eclipse.albums.rate(a.id, v)); s.dataset.fk = 'rate'; return s; })(), theirs && h('span', { class: 'vo-note', text: 'Yours' })),
      a && a.review && h('blockquote', { class: 'vo-review', text: a.review }),
      !album.songs.length && h('p', { class: 'vo-note', text: a ? 'Its songs aren’t listed, so nothing stands here yet.' : 'Add it to your library to see its songs here.' }),
      h('div', { class: 'vo-row' },
        a ? does(mine && media.playing ? 'Pause' : 'Play', () => (mine ? eclipse.media.command('playPause') : Playback.play({ id: a.id })), { main: true, key: mine ? 'P' : '' }) : does('Add to my library', () => add(p), { main: true }),
        a && does('Open', () => { close(); Drawer.open(a.id); }),
        does('Take off', lift, { key: 'F' }))];
  }
  function songCard(i, on) {
    const a = album.a; const s = album.songs[i]; const sc = s.score; const mine = sc && !sc.single ? sc.r : 0; const sings = on && on.a.id === a.id && on.song === i;
    return [...head(s.title, [s.ms ? clock(s.ms) : null, s.plays ? count(s.plays, 'play') : 'No plays yet'].filter(Boolean).join(', '), true),
      h('div', { class: 'vo-score', role: 'radiogroup', 'aria-label': `Score ${s.title} out of 10` }, Array.from({ length: 10 }, (_, k) => k + 1).map((k) => h('button', { role: 'radio', 'aria-checked': String(k === mine), 'aria-label': `${k} out of 10`, 'data-fk': `s${k}`, 'data-single': sc && sc.single && sc.r === k, onclick: () => score(i, k === mine ? null : k) }, String(k)))),
      h('div', { class: 'vo-row' },
        does(sings && media.playing ? 'Pause' : 'Play from here', () => (sings ? eclipse.media.command('playPause') : Playback.play({ id: a.id, from: i })), { main: true, key: 'Enter' }),
        does('Take off', lift, { key: 'F' }))];
  }
  function drawOn() {
    if (!active() || !media.title) { fill(onEl); return; }
    const on = playing(); const there = on && on.i >= 0 && !flight.now.onGround && flight.now.phase !== 'nearing' && flight.now.near !== on.i;
    fill(onEl, h('div', {}, h('p', { class: 'vo-song', text: media.title, title: media.title }), h('p', { class: 'vo-sub', text: media.artist || '' }), there && h('button', { class: 'link', onclick: () => flight.go(on.i) }, 'Fly to it')),
      h('button', { class: 'icon-button', 'aria-label': media.playing ? 'Pause' : 'Play', onclick: () => eclipse.media.command('playPause') }, icon(media.playing ? ICON.pause : ICON.play, !media.playing)));
  }

  function score(i, r) { const a = album && album.a; const s = album && album.songs[i]; if (!a || !s) return; eclipse.albums.rateTrack(a.id, s.title, r); }
  async function add(p) {
    const src = { title: p.title, artist: p.artist, year: p.year || null, image: p.image };
    const friend = Scene.chart().systems.flatMap((w) => w.list).find((r) => r.a.id === p.id); const full = friend ? friend.a.src : src;
    const res = await eclipse.albums.add({ title: full.title, artist: full.artist, year: full.year, type: full.type, mbid: full.mbid, image: full.image, genres: full.genres, rating: null, plays: 0 });
    toast(res && res.ok !== false ? `${p.title} is in your library` : (res && res.error) || 'That couldn’t be added');
  }

  // ------------------------------------------------------------ an album's ground
  const songsOf = (a, counts) => Orbits.songs(a, counts);
  /** What a song's stone says: its number, its name, how long it is and how you scored it. */
  function sign(s, i) {
    const c = document.createElement('canvas'); c.width = SIGN; c.height = SIGN; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
    const font = (px, face, weight = 400) => { g.font = `${weight} ${px}px ${face}`; }; const JOST = 'Jost, sans-serif'; const SHOW = '"Eclipse Display", Jost, sans-serif';
    const pad = 44; const wide = SIGN - pad * 2;
    g.globalAlpha = 0.65; font(50, JOST, 500); g.fillText(String(s.n || i + 1), pad, 76);
    if (s.ms) { const t = clock(s.ms); g.fillText(t, SIGN - pad - g.measureText(t).width, 76); }
    g.globalAlpha = 1; let size = 88; let rows = [];
    for (; size >= 34; size -= 6) {
      font(size, SHOW); rows = []; let row = '';
      for (const word of String(s.title).split(/\s+/)) { const next = row ? `${row} ${word}` : word; if (g.measureText(next).width > wide && row) { rows.push(row); row = word; } else row = next; }
      rows.push(row); if (rows.length * size * 1.12 < 285 && rows.every((r) => g.measureText(r).width <= wide)) break;
    }
    rows.slice(0, 7).forEach((r, k) => g.fillText(r, pad, 104 + size + k * size * 1.12, wide));
    const r = s.score ? s.score.r : 0; const y = SIGN - 78; // its score, as ten marks
    for (let k = 1; k <= 10; k++) { g.globalAlpha = k <= r ? 1 : 0.2; g.fillRect(pad + (k - 1) * (wide / 10), y, wide / 10 - 8, 10); }
    g.globalAlpha = 0.55; font(37, JOST, 500); g.fillText(r ? `${r} out of 10` : 'Not scored', pad, y + 50); if (s.plays) { const t = count(s.plays, 'play'); g.fillText(t, SIGN - pad - g.measureText(t).width, y + 50); }
    return c;
  }
  const sigOf = (s) => JSON.stringify([s.title, s.ms, s.plays, s.score && [s.score.r, s.score.single]]);
  /** The ship is on its way down: what the ground will be like, in the seconds before it's in sight. */
  async function prepare(i) {
    const p = planets[i]; const a = own(p); const mine = { i, a, songs: songsOf(a), signs: [], counts: [], ready: false }; album = mine;
    flight.ground(mine.songs.map(() => ({}))); // something to stand on, whatever comes of the rest
    if (a) { const res = await Promise.race([eclipse.albums.listening(a.id).catch(() => null), new Promise((r) => setTimeout(r, 1200))]); mine.counts = (res && res.ok && res.tracks) || []; }
    if (album !== mine || !flight || flight.now.phase !== 'nearing') { if (album === mine && flight) lay(mine, false); return; }
    lay(mine, true);
  }
  function lay(mine, ground) {
    mine.songs = songsOf(mine.a, mine.counts);
    if (ground) flight.ground(mine.songs.map((s) => ({ plays: s.plays, score: s.score ? s.score.r : 0, seconds: s.ms / 1000 })));
    mine.signs = mine.songs.map(sigOf); cosmos.ashore(flight.shape, mine.songs.map(sign), SIGN); mine.ready = true;
  }
  /** A score changed while you stand there: that stone says so. */
  function resign() {
    if (!album || !album.ready) return; const next = songsOf(album.a, album.counts); if (next.length !== album.songs.length) return; // a track list that changed is for the next visit
    album.songs = next; next.forEach((s, i) => { const sig = sigOf(s); if (sig === album.signs[i]) return; album.signs[i] = sig; cosmos.sign(i, sign(s, i), SIGN); });
  }

  // ------------------------------------------------------------ doing things
  function land() { if (!flight) return; const n = flight.now; if (n.phase !== 'flying') return; if (n.near < 0 && marked >= 0 && marked < Flight.SUN) flight.go(marked, true); else if (flight.land() < 0) toast('Nothing ahead to land on. Point the ship at an album, or pick one on the star chart.'); cards(); }
  function lift() { if (flight && flight.lift()) cards(); }
  function turnView() { behind = !behind; if (flight) flight.behind(behind); cards(true); }
  function showKeys(on) {
    keysOpen = on; keysEl.hidden = !on; drawTop(); if (!on) return;
    const rows = TOUCH.matches
      ? [['Drag', 'steer'], ['Tap an album or genre', 'fly there'], ['Slider', 'throttle'], ['On an album, left side', 'walk'], ['Right side', 'look around'], ['Tap a stone', 'walk to that song']]
      : [['Drag, or arrow keys', 'steer'], ['W and S', 'throttle'], ['Shift or Space', 'boost'], ['Click', 'fly there, or walk there'], ['F', 'land, and take off'], ['V', 'cockpit or outside'], ['M', 'star chart'], ['On an album: W A S D', 'walk'], ['Shift, Space', 'run, jump'], ['1 to 9, and 0', 'score a song'], ['P', 'play or pause']];
    fill(keysEl, h('dl', {}, rows.flatMap(([k, t]) => [h('dt', { text: k }), h('dd', { text: t })])));
  }

  // ---- The star chart ----
  let chartRows = 0; let chartAt = -1; let search = null;
  function showChart(on) {
    if (on && flight && (flight.now.onGround || flight.now.phase === 'nearing')) return;
    chart = on; chartEl.hidden = !on; held.clear(); if (!on) { canvas.focus({ preventScroll: true }); return; }
    search = h('input', { type: 'search', placeholder: 'Find an album, genre or friend', 'aria-label': 'Find an album, genre or friend', oninput: () => listChart() });
    const plan = h('canvas', { class: 'vo-plan' }); const tip = h('p', { class: 'vo-tip', 'aria-hidden': 'true' });
    plan.addEventListener('pointermove', (e) => { const r = plan.getBoundingClientRect(); const at = flight.mapAt(e.clientX - r.left, e.clientY - r.top); chartAt = at; const t = named(at); tip.textContent = t ? (at >= Flight.SUN ? t.label : `${t.title}, ${t.artist}`) : ''; plan.style.cursor = t ? 'pointer' : ''; });
    plan.addEventListener('pointerleave', () => { chartAt = -1; tip.textContent = ''; });
    plan.addEventListener('click', (e) => { const r = plan.getBoundingClientRect(); const at = flight.mapAt(e.clientX - r.left, e.clientY - r.top); if (at >= 0) setOut(at); });
    fill(chartEl, h('div', { class: 'vo-sky' }, plan, tip), h('div', { class: 'vo-side' }, h('div', { class: 'vo-row' }, h('h2', { text: 'Star chart' }), h('button', { class: 'icon-button', 'aria-label': 'Close the star chart', onclick: () => showChart(false) }, icon(ICON.close))), search, h('ul', { class: 'vo-list' })));
    listChart(); if (!TOUCH.matches) search.focus({ preventScroll: true });
  }
  function setOut(what) { showChart(false); flight.go(what); cards(); }
  const plain = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function listChart() {
    const q = plain(search.value.trim()); const hit = (...t) => !q || t.some((s) => plain(s).includes(q));
    const places = suns.map((s, i) => ({ what: Flight.SUN + i, title: s.label, sub: s.friend ? 'Friend' : count(s.count, 'album'), on: hit(s.label) })).filter((r) => r.on);
    const albums = !q ? [] : planets.map((p, i) => ({ what: i, title: p.title, sub: p.owner === 'me' ? p.artist : `${p.artist}, in ${suns[p.sun].label}’s`, on: hit(p.title, p.artist, `${p.artist} ${p.title}`) })).filter((r) => r.on).slice(0, 60);
    const rows = [...places, ...albums];
    fill(chartEl.querySelector('.vo-list'), rows.length ? rows.map((r) => h('li', {}, h('button', { onclick: () => setOut(r.what), onfocus: () => { chartAt = r.what; }, onpointerenter: () => { chartAt = r.what; } }, h('b', { text: r.title }), h('span', { text: r.sub })))) : h('li', { class: 'vo-note', text: 'Nothing by that name.' }));
  }
  function drawChart() {
    const plan = chartEl.querySelector('.vo-plan'); if (!plan) return; const w = plan.clientWidth; const t = plan.clientHeight; if (!w || !t) return; const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (plan.width !== Math.round(w * dpr) || plan.height !== Math.round(t * dpr)) { plan.width = Math.round(w * dpr); plan.height = Math.round(t * dpr); }
    const g = plan.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, t); chartRows = flight.map(w, t); const v = flight.chart.now; const dot = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, 7); };
    for (let i = 0; i < suns.length; i++) {
      const [x, y, r, b] = v.subarray(i * 4, i * 4 + 4); const on = chartAt === Flight.SUN + i; g.strokeStyle = `rgba(255,255,255,${on ? 0.5 : 0.12})`; g.lineWidth = 1; dot(x, y, r); g.stroke();
      if (b > 0) { const glow = g.createRadialGradient(x, y, b * 0.8, x, y, b * 2.6); glow.addColorStop(0, 'rgba(255,255,255,.5)'); glow.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = glow; dot(x, y, b * 2.6); g.fill(); g.fillStyle = '#000'; dot(x, y, b); g.fill(); }
    }
    const on = playing();
    for (let i = 0; i < planets.length; i++) { const at = (suns.length + i) * 4; const x = v[at]; const y = v[at + 1]; const r = Math.max(1.6, v[at + 2]); const [cr, cg, cb] = cosmos.tint(planets[i].image); g.fillStyle = `rgba(${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)},${planets[i].rating ? 1 : 0.5})`; dot(x, y, r); g.fill(); if (chartAt === i || (on && on.i === i)) { g.strokeStyle = '#fff'; g.lineWidth = chartAt === i ? 2 : 1; dot(x, y, r + 4); g.stroke(); } }
    g.font = `500 ${w < 500 ? 12 : 13}px Jost, sans-serif`; g.textAlign = 'center';
    // The one pointed at is always named; then the largest first, where there's room.
    const sized = suns.map((_, i) => i).sort((a, b) => (chartAt === Flight.SUN + b) - (chartAt === Flight.SUN + a) || v[b * 4 + 2] - v[a * 4 + 2]); const taken = [];
    for (const i of sized) {
      const [x, y, r] = v.subarray(i * 4, i * 4 + 3); const half = g.measureText(suns[i].label).width / 2; const nx = Math.max(half, Math.min(w - half, x)); const ny = Math.max(14, y - r - 7);
      if (taken.some((o) => Math.abs(o[0] - nx) < o[2] + half + 6 && Math.abs(o[1] - ny) < 15)) continue;
      taken.push([nx, ny, half]); g.fillStyle = chartAt === Flight.SUN + i ? '#fff' : 'rgba(235,235,235,.66)'; g.fillText(suns[i].label, nx, ny);
    }
    const [x, y, a] = v.subarray((chartRows - 1) * 4, chartRows * 4); g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, -11); g.lineTo(7, 8); g.lineTo(0, 4); g.lineTo(-7, 8); g.closePath(); g.stroke(); g.fill(); g.restore();
  }

  // ------------------------------------------------------------ hands
  const down = (...keys) => keys.some((k) => held.has(k));
  const near = (v) => Math.max(-1, Math.min(1, v));
  function asked(dt) {
    const walking = flight.now.phase === 'walking'; let steerX = 0; let steerY = 0; let ahead = 0; let side = 0; let [lookX, lookY] = looked; looked = [0, 0];
    const lr = (down('ArrowRight') ? 1 : 0) - (down('ArrowLeft') ? 1 : 0); const ud = (down('ArrowUp') ? 1 : 0) - (down('ArrowDown') ? 1 : 0); const ad = (down('d') ? 1 : 0) - (down('a') ? 1 : 0); const ws = (down('w') ? 1 : 0) - (down('s') ? 1 : 0);
    if (walking) { ahead = near(ws + ud); side = ad; lookX += (lr + (down('e') ? 1 : 0) - (down('q') ? 1 : 0)) * dt * 2; } else { steerX = near(lr + ad); steerY = ud; }
    for (const p of fingers.values()) {
      if (!p.dragged) continue; const x = near((p.x - p.x0) / 110); const y = near((p.y - p.y0) / 110);
      if (p.role === 'steer') { steerX = near(steerX + x * Math.abs(x) ** 0.4); steerY = near(steerY - y * Math.abs(y) ** 0.4); } else if (p.role === 'walk') { ahead = near(ahead - y * 1.6); side = near(side + x * 1.6); }
    }
    const a = { dt, calm: still.matches, aspect: canvas.clientWidth / Math.max(1, canvas.clientHeight), steerX, steerY, more: walking ? 0 : ws, set, boost: !walking && down('Shift', ' ', 'boost'), lookX, lookY, ahead, side, run: walking && down('Shift'), jump: walking && jumped };
    jumped = false; set = -1; return a;
  }

  function onDown(e) {
    if (e.button > 0 || !flight) return; canvas.focus({ preventScroll: true }); canvas.setPointerCapture(e.pointerId);
    const walking = flight.now.onGround; const r = canvas.getBoundingClientRect(); const role = walking ? (e.pointerType === 'touch' && e.clientX < r.width / 2 ? 'walk' : 'look') : 'steer';
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t: performance.now(), role, dragged: false }); if (keysOpen && TOUCH.matches) showKeys(false);
  }
  function onMove(e) {
    point = e.pointerType === 'touch' ? null : [e.clientX, e.clientY]; const p = fingers.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p.x; const dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (!p.dragged && Math.hypot(p.x - p.x0, p.y - p.y0) > (e.pointerType === 'touch' ? 10 : 5)) p.dragged = true;
    if (p.dragged && p.role === 'look') { const k = e.pointerType === 'touch' ? 0.0062 : 0.0042; looked[0] += dx * k; looked[1] -= dy * k; }
  }
  function onUp(e) {
    const p = fingers.get(e.pointerId); if (!p) return; fingers.delete(e.pointerId); if (e.type === 'pointercancel' || p.dragged || performance.now() - p.t > 500) return;
    const at = under(e.clientX, e.clientY, e.pointerType === 'touch' ? 0.035 : 0.012); if (at < 0) return; const n = flight.now;
    if (n.phase === 'walking') flight.walk(at); else if (at === n.near) land(); else flight.go(at, false); cards();
  }
  function under(x, y, slack) { const r = canvas.getBoundingClientRect(); return flight.pick(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2, slack); }

  function onKey(e) {
    if (!open || document.querySelector('dialog[open], .wrapped-overlay')) return; const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); if (e.repeat) return;
      if (chart) showChart(false); else if (keysOpen) showKeys(false); else if (!flight || flight.now.phase === 'flying') close(); else if (flight.now.phase === 'walking') lift(); else if (flight.now.phase === 'going') flight.stop(); return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) { if (key === 'k') { e.preventDefault(); e.stopPropagation(); } return; }
    e.stopPropagation(); // the map behind has its own uses for keys
    if (!flight) return;
    if (chart) { if (key === 'Enter' && e.target === search) { const first = chartEl.querySelector('.vo-list button'); if (first) { e.preventDefault(); first.click(); } } return; }
    if (e.target.closest('input')) return;
    if (e.target.closest('button, [role="slider"]') && (key === ' ' || key === 'Enter' || /^Arrow|^[0-9]$|^(Delete|Backspace|Home|End)$/.test(key))) return;
    const n = flight.now; const song = n.phase === 'walking' && album && album.a ? n.stone : -1;
    if (/^(Arrow|Shift$| $)/.test(key) || 'wasdqe'.includes(key)) { e.preventDefault(); if (key === ' ' && !e.repeat) jumped = true; held.add(key); return; }
    if (e.repeat) return;
    if (key === 'f') { if (n.phase === 'walking') lift(); else land(); } else if (key === 'v' && !n.onGround) turnView(); else if (key === 'm') showChart(true); else if (key === 'p') eclipse.media.command('playPause');
    else if (song >= 0 && /^[0-9]$/.test(key)) score(song, Number(key) || 10); else if (song >= 0 && (key === 'Backspace' || key === 'Delete')) score(song, null);
    else if (song >= 0 && key === 'Enter') Playback.play({ id: album.a.id, from: song }); else return;
    e.preventDefault();
  }
  function onKeyUp(e) { if (open) held.delete(e.key.length === 1 ? e.key.toLowerCase() : e.key); }
  window.addEventListener('keydown', onKey, true); window.addEventListener('keyup', onKeyUp, true); window.addEventListener('blur', () => { held.clear(); fingers.clear(); });
  // A button that was clicked lets go of the keys again: Space is for the ship.
  el.addEventListener('click', (e) => { if (e.detail > 0 && canvas && !chart && e.target.closest('button')) canvas.focus({ preventScroll: true }); });

  // ------------------------------------------------------------ a frame
  let phase = ''; let hudAt = 0;
  function frame(now) {
    raf = 0; if (!open || !flight) return;
    const dt = Math.min(0.25, Math.max(0, (now - last) / 1000)); last = now; time += dt;
    try {
      const n = flight.step(chart ? { ...asked(dt), steerX: 0, steerY: 0, more: 0, boost: false } : asked(dt));
      if (n.phase !== phase) { const was = phase; phase = n.phase; if (phase === 'nearing') prepare(n.landed); if (phase === 'walking' && album && !album.ready) lay(album, false); if (was === 'leaving' || phase === 'flying') album = n.landed >= 0 ? album : null; point = null; marked = -1; cards(); }
      if (point && !fingers.size && !chart) { marked = under(point[0], point[1], 0.012); canvas.style.cursor = marked >= 0 && marked !== Flight.GROUND ? 'pointer' : ''; } else if (!point || chart) marked = -1;
      const on = playing(); const here = Boolean(n.onGround && album && on && album.a && on.a.id === album.a.id && on.song >= 0); const aimed = marked >= 0 ? marked : n.going >= 0 ? n.going : n.near >= 0 ? n.near : n.aimed;
      cosmos.draw(n, flight, { time, dt, marked: n.onGround ? marked : aimed, lit: aimed >= Flight.SUN ? aimed - Flight.SUN : aimed >= 0 && planets[aimed] ? planets[aimed].sun : -1, calm: still.matches, songs: album ? album.songs.length : 0,
        singing: here ? on.song : -1, played: here ? (on.song + on.part) * n.gap : -1, show: (tall) => flight.show(still.matches ? 0 : time, tall, on ? on.i : -1, here ? on.song : -1, here ? on.part : 0) });
      if (cosmos.lost) { close(); toast('The graphics stopped, so the flight did too.'); return; }
      words(n); if (chart) drawChart(); if (now - hudAt > 120) { hudAt = now; cards(); }
    } catch (err) { console.error('[eclipse] flight:', err); close(); toast('Something went wrong up there, so you’re back on the map.'); return; }
    if (!document.hidden) raf = requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { held.clear(); if (open && flight && !document.hidden && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); } });

  /** Names beside what they're of, the speed, and the stick under a finger. */
  function words(n) {
    const many = n.onGround || chart ? 0 : flight.name(canvas.clientWidth, canvas.clientHeight); const v = flight.names.now;
    names.forEach((t, i) => {
      if (i >= many) { if (!t.hidden) t.hidden = true; return; }
      const [what, x, y, clear] = v.subarray(i * 6, i * 6 + 6); const s = named(what); if (!s) { t.hidden = true; return; } const sun = what >= Flight.SUN;
      if (t.what !== what || t.of !== s) { t.what = what; t.of = s; t.classList.toggle('is-sun', sun); t.children[0].textContent = sun ? s.label : s.title; t.children[1].textContent = sun ? '' : s.artist; }
      t.hidden = false; t.style.opacity = String(Math.round(clear * (1 - n.veil) * 50) / 50); t.style.transform = `translate(${Math.round(x * 2) / 2}px, ${Math.round(y * 2) / 2}px) translate(-50%, ${sun ? '-100%' : '0'})`;
    });
    speedText.textContent = String(Math.round(n.speed)); speedArc.style.strokeDashoffset = String(100 - Math.min(100, (n.speed / 1080) * 100)); setArc.style.strokeDashoffset = String(100 - (n.throttle * 300 * 100) / 1080);
    if (document.activeElement !== slide && !slide.matches(':active')) slide.value = String(Math.round(n.throttle * 100));
    const p = [...fingers.values()].find((f) => f.dragged && f.role !== 'look'); stick.hidden = !p; if (p) { const d = Math.hypot(p.x - p.x0, p.y - p.y0); const k = Math.min(1, 46 / Math.max(d, 1)); stick.style.transform = `translate(${p.x0}px, ${p.y0}px)`; stick.firstChild.style.transform = `translate(${(p.x - p.x0) * k}px, ${(p.y - p.y0) * k}px)`; }
  }

  // ------------------------------------------------------------ in and out
  async function show() {
    if (open) return; Rewind.stop(); Routes.stop(); Scene.alone(); Drawer.close();
    gather(); if (!planets.length) { toast('Add an album first, so there’s somewhere to fly.'); return; }
    open = true; const mine = ++starting; lastFocus = document.activeElement; behind = false; chart = false; keysOpen = false; album = null; phase = ''; cardSig = ''; said = ''; time = 0; held.clear(); fingers.clear(); point = null; marked = -1;
    canvas = h('canvas', { class: 'vo-canvas', tabindex: '-1', 'aria-label': 'Your music, from a rocket' });
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove); for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, onUp); canvas.addEventListener('pointerleave', () => { point = null; });
    canvas.addEventListener('wheel', (e) => { if (flight && !flight.now.onGround) set = Math.max(0, Math.min(1, flight.now.throttle - Math.sign(e.deltaY) * 0.08)); }, { passive: true }); canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    placeEl.replaceChildren(); onEl.replaceChildren(); chartEl.hidden = true; keysEl.hidden = true; waitEl.hidden = false;
    fill(el, canvas, layer, aim, stick, h('div', { class: 'vo-drag' }), topEl, keysEl, h('div', { class: 'vo-dash' }, placeEl, gauge, onEl), h('div', { class: 'vo-thumbs' }, slide, boost), chartEl, waitEl, sayEl);
    inerted = [...document.querySelectorAll('.bar, .shell, .player, .dock')].filter((x) => !x.inert && !x.contains(el)); for (const x of inerted) x.inert = true;
    el.hidden = false; document.body.dataset.voyage = ''; drawTop(); canvas.focus({ preventScroll: true });
    try {
      code = code || await eclipse.flight(); await Promise.all([document.fonts.load('40px "Eclipse Display"'), document.fonts.load('500 30px Jost')]).catch(() => {}); if (mine !== starting) return;
      const made = await Flight.open(code, galaxy()); if (mine !== starting) { made.close(); return; }
      cosmos = Cosmos.create(canvas); if (!cosmos) throw new Error('No WebGL'); cosmos.begin(made.shape); cosmos.galaxy(made.shape, planets.map((p) => p.image)); flight = made;
    } catch (err) { if (mine !== starting) return; console.error('[eclipse] flight:', err); close(); toast('The ship wouldn’t start on this device.'); return; }
    waitEl.hidden = true; let flown = 0; try { flown = Number(localStorage.getItem(KEYS)) || 0; localStorage.setItem(KEYS, String(flown + 1)); } catch { /* storage unavailable */ } if (flown < 2) { showKeys(true); setTimeout(() => { if (mine === starting && keysOpen) showKeys(false); }, 14000); }
    last = performance.now(); raf = requestAnimationFrame(frame);
  }

  function close() {
    if (!open) return; open = false; starting++; cancelAnimationFrame(raf); raf = 0;
    if (flight) { try { flight.close(); } catch { /* it stopped by itself */ } } flight = null; if (cosmos) cosmos.close(); cosmos = null; album = null; chart = false; keysOpen = false; held.clear(); fingers.clear();
    el.hidden = true; el.replaceChildren(); canvas = null; delete document.body.dataset.voyage; for (const x of inerted) x.inert = false; inerted = [];
    document.dispatchEvent(new CustomEvent('eclipse:voyage')); if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true }); lastFocus = null;
  }

  watch = (state) => { media = state || { status: 'empty' }; if (open) cards(); };
  eclipse.media.onState(watch); eclipse.media.get().then(({ state }) => { if (state) watch(state); }).catch(() => {});
  return { show, close, get isOpen() { return open; }, works: () => Cosmos.works() };
})();
