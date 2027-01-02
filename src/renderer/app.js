'use strict';

/* global eclipse, Lyrics, Taste, Share, Covers, Wrapped, Unreleased, Created, Playback, Scene, Lists */
/* exported App, h, $, fill, toast, starRow, starInput, cover, disc, sleeve, coverColor, RATING_WORDS, formatRating, debounce, STAR_PATH, WEB, HERE, PHONE, TOUCH */

/** In a browser (the web app) rather than the Windows app. A few things work or read differently there. */
const WEB = eclipse.platform === 'web';
/** Where your library and files are, in words. */
const HERE = WEB ? 'this device' : 'this computer';
/** A screen as narrow as a phone's (see phone.css): PHONE.matches says whether it is one now. */
const PHONE = window.matchMedia('(max-width: 700px)');
/** Fingers only, no mouse (a phone or a tablet): TOUCH.matches. Nothing can be dropped onto the page there, and nothing hovers. */
const TOUCH = window.matchMedia('(hover: none) and (pointer: coarse)');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

/** Build DOM nodes without innerHTML so remote text is never parsed as HTML. */
function h(tag, attrs, ...children) {
  const svg = ['svg', 'path', 'circle', 'ellipse', 'g', 'rect', 'line', 'text', 'defs', 'radialGradient', 'stop'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.setAttribute('class', value);
    else if (key === 'text') el.textContent = value;
    else if (key === 'style' && typeof value === 'object') { for (const [p, v] of Object.entries(value)) { if (p.startsWith('--')) el.style.setProperty(p, v); else el.style[p] = v; } }
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** replaceChildren that skips null/false, like h() does. */
function fill(el, ...children) {
  el.replaceChildren(...children.flat().filter((c) => c != null && c !== false));
}

function debounce(fn, ms) {
  let t = null;
  const wrapped = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
  wrapped.flush = (...args) => { clearTimeout(t); fn(...args); };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

let toastTimer = null;
/** Say something for a moment. `action`: a button's text and what it does; then it stays longer. */
function toast(message, action = '', fn = null) {
  const el = $('toast'); const hide = () => el.classList.remove('is-visible');
  fill(el, h('span', { text: message }), action && h('button', { onclick: () => { hide(); fn(); } }, action));
  el.toggleAttribute('data-action', Boolean(action));
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, action ? 7000 : 2800);
}

/** Rate an album by throwing it at a score. It's easy to miss by one, so it can be undone. */
function rateWithUndo(id, rating) {
  const a = App.byId.get(id); if (!a) return;
  eclipse.albums.rate(id, rating);
  toast(`${a.title}: ${formatRating(rating)} star${rating === 2 ? '' : 's'}`, 'Undo', async () => {
    const res = await eclipse.albums.undoRating(id);
    toast(res && res.ok ? `${a.title} is ${a.rating ? `back at ${formatRating(a.rating)}` : 'unrated again'}` : 'It’s been changed since, so that can’t be undone');
  });
}

const RATING_WORDS = ['', 'Awful', 'Bad', 'Poor', 'Weak', 'Okay', 'Decent', 'Good', 'Great', 'Excellent', 'Masterpiece'];
const formatRating = (r) => (r ? (r / 2).toFixed(1).replace(/\.0$/, '') : '–');

const STAR_PATH = 'M12 2.6l2.9 6 6.5.8-4.8 4.5 1.2 6.5L12 17.2l-5.8 3.2 1.2-6.5L2.6 9.4l6.5-.8L12 2.6Z';
function starIcon() {
  return h('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, h('path', { d: STAR_PATH, fill: 'currentColor' }));
}

/** Five stars with half-star fill, for display. */
function starRow(rating, className = '') {
  const row = h('span', { class: `stars ${className}`, role: 'img', 'aria-label': rating ? `${formatRating(rating)} out of 5 stars` : 'Not rated' });
  for (let i = 0; i < 5; i++) {
    const fill = Math.max(0, Math.min(2, (rating || 0) - i * 2)) * 50;
    row.append(h('span', { class: 'star' }, starIcon(), h('span', { class: 'star-fill', style: { width: `${fill}%` } }, starIcon())));
  }
  return row;
}

/** Interactive half-star rating. Arrow keys step by half a star; Delete clears. */
function starInput(value, onChange) {
  let current = value || 0;
  const row = starRow(current, 'stars-input');
  row.setAttribute('role', 'slider');
  row.setAttribute('tabindex', '0');
  row.setAttribute('aria-label', 'Your rating');
  row.setAttribute('aria-valuemin', '0');
  row.setAttribute('aria-valuemax', '5');
  const paint = (v) => {
    [...row.children].forEach((star, i) => {
      star.querySelector('.star-fill').style.width = `${Math.max(0, Math.min(2, v - i * 2)) * 50}%`;
    });
  };
  const sync = () => {
    paint(current);
    row.setAttribute('aria-valuenow', String(current / 2));
    row.setAttribute('aria-valuetext', current ? `${formatRating(current)} stars, ${RATING_WORDS[current]}` : 'Not rated');
    row.dispatchEvent(new CustomEvent('preview', { detail: current }));
  };
  const valueAt = (e) => {
    const r = row.getBoundingClientRect();
    return Math.min(10, Math.max(1, Math.ceil(((e.clientX - r.left) / r.width) * 10)));
  };
  const set = (v) => { current = v; sync(); onChange(v || null); };
  row.addEventListener('pointermove', (e) => {
    const v = valueAt(e);
    paint(v);
    row.dispatchEvent(new CustomEvent('preview', { detail: v }));
  });
  row.addEventListener('pointerleave', sync);
  row.addEventListener('click', (e) => set(valueAt(e) === current ? 0 : valueAt(e)));
  row.addEventListener('keydown', (e) => {
    const steps = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };
    if (e.key in steps) set(Math.min(10, Math.max(0, current + steps[e.key])));
    else if (e.key === 'Home') set(1);
    else if (e.key === 'End') set(10);
    else if (e.key === 'Delete' || e.key === 'Backspace') set(0);
    else if (/^[0-5]$/.test(e.key)) set(Number(e.key) * 2);
    else return;
    e.preventDefault();
  });
  row.setValue = (v) => { current = v || 0; sync(); };
  sync();
  return row;
}

/** Album artwork with a quiet lettered placeholder when there is none. */
function cover(album, className = '') {
  const el = h('div', { class: `cover ${className}` },
    h('span', { class: 'cover-letter', 'aria-hidden': 'true', text: (album.title || '?').trim().charAt(0).toUpperCase() }));
  if (album.image) {
    const img = h('img', { src: album.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    img.addEventListener('load', () => el.classList.add('has-image'));
    img.addEventListener('error', () => img.remove());
    el.append(img);
  }
  return el;
}

const coverColors = new Map(); // a cover's address -> a promise of its color
/** The color a cover is most of, as #rrggbb, leaving out what's nearly gray. '' when it has none. */
function coverColor(url) {
  const read = async () => {
    const res = url.startsWith('data:') ? { ok: true, dataUrl: url } : await eclipse.share.image(url);
    if (!res || !res.ok) return null;
    const img = new Image(); img.src = res.dataUrl; await img.decode();
    const c = document.createElement('canvas'); c.width = 32; c.height = 32;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 32, 32);
    const px = g.getImageData(0, 0, 32, 32).data; const bins = new Map(); // by hue: the color so far, and how much of it
    for (let i = 0; i < px.length; i += 4) {
      const [r, n, b] = [px[i], px[i + 1], px[i + 2]]; const hi = Math.max(r, n, b); const d = hi - Math.min(r, n, b);
      if (d < 28 || hi < 40) continue;
      const hue = (hi === r ? ((n - b) / d + 6) % 6 : hi === n ? (b - r) / d + 2 : (r - n) / d + 4) * 60;
      const k = Math.round(hue / 24) % 15; const w = (d / hi) * (hi / 255); const o = bins.get(k) || [0, 0, 0, 0];
      o[0] += r * w; o[1] += n * w; o[2] += b * w; o[3] += w; bins.set(k, o);
    }
    const best = [...bins.values()].sort((x, y) => y[3] - x[3])[0];
    return best && best[3] > 8 ? `#${best.slice(0, 3).map((v) => Math.round(v / best[3]).toString(16).padStart(2, '0')).join('')}` : '';
  };
  if (!coverColors.has(url)) {
    if (coverColors.size > 200) coverColors.clear();
    coverColors.set(url, read().catch(() => null).then((c) => { if (c === null) coverColors.delete(url); return c || ''; })); // one that couldn't be read is tried again
  }
  return coverColors.get(url);
}

/** A record, to sit behind a cover. */
function disc() {
  return h('span', { class: 'disc', 'aria-hidden': 'true' });
}

/** An album's cover with its record behind it, ready to lift out. */
function sleeve(album, className = '') {
  return h('span', { class: 'card-art' }, disc(), cover(album, className));
}

// ---------------------------------------------------------------------------
// App state and navigation
// ---------------------------------------------------------------------------
const App = {
  albums: [],
  profiles: [],   // who you can compare with: your friends, then the profiles you imported
  saved: [],      // the imported ones
  friends: [],    // your friends, as profiles (friends.js)
  lists: [],      // your lists (lists.js); a friend's are on their profile
  byId: new Map(),
  views: {},
  active: 'home',
  from: 'home',   // the section Settings was opened over
  settings: null,

  register(name, view) { this.views[name] = view; },

  setLibrary(snapshot) {
    this.albums = snapshot.albums || [];
    this.saved = snapshot.profiles || [];
    this.lists = snapshot.lists || [];
    this.profiles = [...this.friends, ...this.saved];
    this.byId = new Map(this.albums.map((a) => [a.id, a]));
    Scene.sync(); // where every record belongs, before anything shows them
    const view = this.views[this.active];
    if (view && view.update) view.update();
    Drawer.refresh();
    if (typeof Covers !== 'undefined') Covers.refresh();
    document.dispatchEvent(new CustomEvent('eclipse:library'));
  },

  /** Your friends changed. `redraw`: who they are or their albums did, not just a song one has on. */
  setFriends(list, redraw) {
    this.friends = list || [];
    this.profiles = [...this.friends, ...this.saved];
    if (!redraw) { Scene.company(); return; }
    // Settings redraws its own Friends card: the rest of it may be mid-typing.
    const view = this.active === 'import' ? null : this.views[this.active];
    if (view && view.update) view.update();
  },

  /** Show a section. The records in it fly from where they were to where they belong there (map.js). */
  show(name) { if (!this.views[name]) return; Lyrics.close(); Rewind.leave(name); Routes.leave(name); Scene.go(name, () => this.swap(name)); },
  swap(name) {
    if (name === 'import' && this.active !== 'import') this.from = this.started && this.shown ? this.active : 'home';
    this.active = name; this.shown = true;
    document.body.dataset.view = name;
    $('tooltip').hidden = true;
    for (const btn of document.querySelectorAll('.bar [data-view]')) {
      const on = btn.dataset.view === name;
      if (on) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
    }
    for (const key of Object.keys(this.views)) $(`view-${key}`).hidden = key !== name;
    const view = this.views[name];
    if (view.update) view.update();
    if (view.activate) view.activate();
    this.reportView();
  },

  /** Tell the main process which view is open, for the Discord status. */
  reportView() {
    const view = this.views[this.active];
    eclipse.discord.setView(this.active, Boolean(view && view.comparing && view.comparing()));
  },

  findByKey(artist, title) {
    const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
    const k = `${norm(artist)}|${norm(title)}`;
    return this.albums.find((a) => a.key === k) || null;
  },

  /** The library album a playing song (a media state) is from, if there is one. */
  albumOf(s) {
    // Only the main process can tell these: an unreleased single, or a song of an album you created.
    const claimed = s.singleId || s.albumId;
    const single = claimed ? this.byId.get(claimed) : null;
    if (single || !s.album) return single || null;
    return this.findByKey(s.artist, s.album) || (s.albumArtist ? this.findByKey(s.albumArtist, s.album) : null);
  },
};

function renderEnrich({ pending, covers, tracks }) {
  const el = $('enrich-status');
  el.textContent = pending ? `Tagging genres, ${pending.toLocaleString()} left`
    : covers ? `Finding covers, ${covers.toLocaleString()} left`
      : tracks ? `Fetching track lists, ${tracks.toLocaleString()} left` : '';
  el.title = el.textContent;
  el.classList.toggle('is-active', Boolean(pending || covers || tracks));
}

for (const btn of document.querySelectorAll('.bar [data-view]')) {
  // Settings opens over wherever you were, and its button takes you back there.
  btn.addEventListener('click', () => (btn.dataset.view === 'import' && App.active === 'import' ? App.views.import.close() : App.show(btn.dataset.view)));
}

// ---------------------------------------------------------------------------
// Album drawer: rate, review, edit genres, and see its tracks
// ---------------------------------------------------------------------------
const Drawer = (() => {
  const el = $('drawer');
  let openId = null;
  let external = null; // an album from an imported profile, not in your library
  let lastFocus = null;
  let saveReview = null;
  let renderedSig = '';

  // What you've played of the open album, from the play log and imported history.
  let listen = { key: '', id: null, data: null };
  let listenRev = 0;
  let tracksAll = false; // long track lists start folded
  const FOLD = 12;
  // The track list being edited: rows of { title, len ('m:ss'), own, orig (the title it had) }.
  let edit = null;
  // The song whose 1–10 picker is open ({ id, title }), and a score button to put focus back on after a redraw.
  let picking = null;
  let refocus = null;
  // An unreleased single being checked for its release: { id, status: 'loading' | 'done' | 'error', single, album, error }.
  let out = null;

  const tracksSig = (a) => a.tracks.map((t) => `${t.title}\u0002${t.ms}\u0002${t.own ? 1 : 0}\u0002${t.artist || ''}`).join('\u0001');
  const sig = (a) => (a ? JSON.stringify([Friends.ratingsSig(a), Lists.sig(a), a.id, a.title, a.artist, a.custom, a.rating, a.genres, a.image, a.customImage, a.year, a.type, a.mbid, a.enrich, a.trackState, a.tracksEdited, tracksSig(a), a.trackScores, a.trackRatings, Wrapped.tagsFor(a.id), a.sources, a.link, Playback.provider]) : '');
  // The link box under "Plays from", while it's open: { id, busy, error }.
  let linking = null;

  /** The taste map looks at whichever album is open here. */
  const tell = () => document.dispatchEvent(new CustomEvent('eclipse:drawer'));

  function close() {
    if (saveReview) saveReview.flush();
    openId = null; external = null; renderedSig = ''; edit = null; picking = null; refocus = null; out = null; pointed = null; chosen = null;
    el.classList.remove('is-open');
    el.setAttribute('aria-hidden', 'true');
    el.inert = true;
    tell(); // first: the section behind may have been out of reach while the album was up close
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
  }

  function open(id, { focus = 'rating' } = {}) {
    Lyrics.close();
    if (saveReview) saveReview.flush();
    if (!el.classList.contains('is-open')) lastFocus = document.activeElement;
    if (openId !== id) { edit = null; picking = null; refocus = null; out = null; pointed = null; chosen = null; }
    openId = id; external = null; renderedSig = ''; tracksAll = false;
    render();
    el.classList.add('is-open');
    el.removeAttribute('aria-hidden');
    el.inert = false;
    const target = el.querySelector(focus === 'review' ? '.review' : '.stars-input');
    if (target) target.focus({ preventScroll: focus !== 'review' });
    tell();
  }

  function openExternal(album, profileName) {
    Lyrics.close();
    const mine = App.findByKey(album.artist, album.title);
    if (mine) { open(mine.id); return; }
    if (!el.classList.contains('is-open')) lastFocus = document.activeElement;
    openId = null; external = { album, profileName }; edit = null; pointed = null; chosen = null;
    render();
    el.classList.add('is-open');
    el.removeAttribute('aria-hidden');
    el.inert = false;
    tell();
  }

  // ------------------------------------------------- the album up close (map.js)
  let pointed = null; let chosen = null; // the song whose ring you're pointing at, and the one you clicked
  const playsOf = () => (listen.id === openId && listen.data && listen.data.tracks) || [];
  /** The song its card is about: the one pointed at, else the one clicked, else the one playing. */
  const shownSong = () => pointed ?? chosen ?? Scene.songOn();
  /** Point at one of the album's songs, or none: its ring lights up, and its card and row show it. */
  function point(i) { if (i !== pointed) { pointed = i; showSong(); } }
  /** Keep a song's card open to score it; again to let it go. */
  function choose(i) { chosen = chosen === i ? null : i; showSong(); }
  function showSong() {
    const old = el.querySelector('.drawer-song'); const a = App.byId.get(openId); if (!old || !a) return;
    const f = document.activeElement; const key = old.contains(f) ? f.dataset.n : null;
    old.replaceWith(songCard(a)); if (key) { const again = el.querySelector(`.drawer-song [data-n="${key}"]`); if (again) again.focus({ preventScroll: true }); }
    const lead = pointed ?? chosen; for (const row of el.querySelectorAll('.track[data-i]')) row.classList.toggle('is-lead', Number(row.dataset.i) === lead);
    Scene.songsChanged();
  }
  /** Under the play buttons while the album is up close: the song on the ring you're looking at, and ten rings to score it. */
  function songCard(a) {
    const box = (...parts) => h('div', { class: 'drawer-song' }, ...parts); if (!a.tracks.length) return box();
    const i = shownSong(); const t = a.tracks[i]; if (!t) return box(h('p', { class: 'muted', text: 'Each ring is a song. Pick one to score it.' }));
    const sc = (a.trackScores || [])[i] || null; const own = sc && !sc.single ? sc.r : 0; const n = playsOf()[i] || 0;
    const row = h('div', { class: 'rings', role: 'radiogroup', 'aria-label': `Score ${t.title} out of 10` }, Array.from({ length: 10 }, (_, k) => k + 1).map((k) => h('button', {
      role: 'radio', 'aria-checked': String(k === own), 'aria-label': `${k} out of 10`, 'data-n': String(k), title: k === own ? 'Click again to clear' : null,
      onclick: () => { chosen = i; eclipse.albums.rateTrack(a.id, t.title, k === own ? null : k); },
    }, String(k))));
    return box(
      h('div', { class: 'nt-head' }, h('span', { class: 'nt-n', text: String(t.n || i + 1) }), h('span', { class: 'nt-title', text: t.title, title: t.title }), h('span', { class: 'nt-time', text: t.ms ? clock(t.ms) : '' })),
      h('div', { class: 'nt-meta' }, h('span', { text: n ? playsText(n) : listen.id === a.id && listen.data ? 'Not played yet' : '' }), h('span', { text: own ? `Your score, ${own} out of 10` : sc ? `${sc.r} from ${sc.single.album ? sc.single.title : 'the single'}` : 'Not scored yet' }),
        h('button', { class: 'link', onclick: () => Lyrics.show({ id: a.id, track: i }) }, 'Lyrics')),
      row);
  }

  /** The big cover. For your own albums: a Change cover button, and drop an image on it to use it. */
  function bigCover(a, editable) {
    if (!editable) return h('div', { class: 'drawer-cover' }, disc(), cover(a, 'cover-xl'));
    // The cover can be picked up and dropped on the player, like a card in the Library.
    const wrap = h('div', { class: 'drawer-cover', 'data-rec': a.id },
      disc(),
      cover(a, 'cover-xl'),
      h('button', { class: 'cover-edit', onclick: () => Covers.open(a.id) },
        h('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true' },
          h('path', { fill: 'currentColor', d: 'M15.6 3.6a2 2 0 0 1 2.8 0l2 2a2 2 0 0 1 0 2.8L9.8 19H5v-4.8L15.6 3.6ZM7 15v2h2l8.6-8.6-2-2L7 15Z' })),
        a.image ? 'Change cover' : 'Add cover'));
    wrap.addEventListener('dragover', (e) => { e.preventDefault(); wrap.classList.add('is-dragging'); });
    wrap.addEventListener('dragleave', () => wrap.classList.remove('is-dragging'));
    wrap.addEventListener('drop', (e) => {
      e.preventDefault();
      wrap.classList.remove('is-dragging');
      const got = Covers.fromTransfer(e.dataTransfer);
      if (got && got.file) Covers.useFile(a.id, got.file);
      else Covers.open(a.id, 'own');
    });
    return wrap;
  }

  function header(a, editable = false) {
    return [
      h('div', { class: 'drawer-top' },
        h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: close },
          h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
            h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })))),
      bigCover(a, editable),
      h('h2', { class: 'drawer-title', text: a.title }),
      h('p', { class: 'drawer-artist', text: a.artist }),
      // The release type, when it isn't a plain album: "Single", "EP", "Album, Live"…
      h('p', { class: 'drawer-meta', text: [a.type && a.type !== 'Album' ? a.type.replace(/\s*·\s*/g, ', ') : '', a.year, a.plays ? `${a.plays.toLocaleString()} plays` : ''].filter(Boolean).join(', ') }),
      editable && playRow(a),
      editable && songCard(a),
    ];
  }

  const PLAY_ICON = 'M10 6.9c0-1.2 1.3-1.9 2.3-1.3l14.2 9.1c.9.6.9 2 0 2.6l-14.2 9.1c-1 .6-2.3-.1-2.3-1.3V6.9Z';
  const playIcon = (size) => h('svg', { viewBox: '0 0 32 32', width: String(size), height: String(size), 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d: PLAY_ICON }));

  /** Play the record, or put it in Up next: what dragging it onto the player does, for the keyboard and a click. */
  function playRow(a) {
    return h('div', { class: 'drawer-play' },
      h('button', { class: 'button button-primary', onclick: () => Playback.play({ id: a.id }) }, playIcon(12), 'Play'),
      h('button', { class: 'button', title: 'Add it to Up next', onclick: () => Playback.enqueue({ id: a.id }) }, 'Play next'),
      h('span', { class: 'drawer-play-note', text: Playback.sourceNote(a) }));
  }

  /**
   * Where a record plays from, and changing that. An unreleased single plays
   * from a file or from the SoundCloud or YouTube page it's on; an album's
   * songs play from files, matched to its track list by their tags.
   */
  function sourceSection(a) {
    const single = Unreleased.is(a);
    const sources = a.sources || [];
    const here = sources.filter(Boolean).length;
    const has = sources[0] || '';
    const attach = async (kind) => {
      const res = await eclipse.playback.attachFiles(a.id, kind);
      if (!res || res.cancelled) return;
      if (!res.ok) { toast(res.error || 'Those files couldn’t be used'); return; }
      toast(res.total === 1 ? `${a.title} plays from that file now` : `Matched ${res.matched} of ${res.total} songs to your files`);
    };
    const forget = async (what) => { await eclipse.playback.detach(a.id, what); toast(what === 'link' ? 'Link removed' : WEB ? 'Eclipse forgot the files.' : 'Eclipse forgot the files. They’re still on your computer.'); };
    const open = linking && linking.id === a.id ? linking : null;
    const linkInput = open && h('input', { class: 'text-input source-link', type: 'url', placeholder: 'SoundCloud or YouTube link to the song', 'aria-label': 'SoundCloud or YouTube link to the song', maxlength: '2000', autocomplete: 'off', spellcheck: 'false' });
    const saveLink = async () => {
      if (!open || open.busy || !linkInput.value.trim()) return;
      open.busy = true;
      const res = await eclipse.playback.attachLink(a.id, linkInput.value.trim());
      open.busy = false;
      if (res && res.ok) { linking = null; toast(`${a.title} plays from that page now`); redrawSource(a.id); return; }
      const status = el.querySelector('.source-status');
      if (status) status.textContent = (res && res.error) || 'That link couldn’t be used.';
    };
    if (linkInput) linkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveLink(); } else if (e.key === 'Escape') { e.stopPropagation(); linking = null; redrawSource(a.id); } });
    const text = single
      ? (has === 'file' ? `A file on ${HERE}, played in Eclipse.`
        : has ? `Its page on ${has === 'youtube' ? 'YouTube' : 'SoundCloud'}, in a small player inside Eclipse.`
          : 'Nothing yet. Give it the song’s file, or the SoundCloud or YouTube page it’s on, and it can be played from here.')
      : here === 0 ? (Created.unreleased(a) ? 'Nothing yet. Choose the music files for its songs and Eclipse plays them itself.' : `${Playback.provider}, where Eclipse opens it. If you have its music files, Eclipse can play those itself.`)
        : here === a.tracks.length ? 'Your music files, played in Eclipse.'
          : `Your music files for ${here} of its ${a.tracks.length} songs.${Created.unreleased(a) ? '' : here * 2 >= a.tracks.length ? ' The rest are skipped.' : ` The whole album still opens in ${Playback.provider}; a song with a file plays from it.`}`;
    return h('div', { class: 'drawer-section drawer-source' },
      h('h3', { class: 'label', text: 'Plays from' }),
      h('p', { class: 'muted', text }),
      open && h('div', { class: 'inline-form' }, linkInput, h('button', { class: 'button', onclick: saveLink }, 'Use link')),
      open && h('p', { class: 'source-status cover-status', role: 'status', 'aria-live': 'polite' }),
      h('div', { class: 'drawer-actions' },
        h('button', { class: 'button', onclick: () => attach('files') }, single ? (has === 'file' ? 'Choose another file…' : 'Choose its file…') : here ? 'Choose files again…' : 'Choose its files…'),
        !single && h('button', { class: 'button', onclick: () => attach('folder') }, 'Choose a folder…'),
        single && !open && h('button', { class: 'button', onclick: () => { linking = { id: a.id, busy: false }; redrawSource(a.id); const input = el.querySelector('.source-link'); if (input) input.focus(); } }, a.link ? 'Change its link…' : 'Use a link…'),
        single && a.link && h('button', { class: 'button button-quiet', onclick: () => forget('link') }, 'Remove link'),
        here > 0 && (!single || has === 'file') && h('button', { class: 'button button-quiet', title: 'Eclipse forgets where the files are. The files themselves stay.', onclick: () => forget('files') }, 'Forget files')));
  }

  function redrawSource(id) {
    const a = App.byId.get(id);
    const old = el.querySelector('.drawer-source');
    if (a && old && openId === id) old.replaceWith(sourceSection(a));
  }

  function genreChips(a, editable) {
    const wrap = h('div', { class: 'chips' });
    for (const g of a.genres) {
      wrap.append(h('span', { class: 'chip', title: Taste.familyOf(g.name) },
        g.name,
        editable && h('button', {
          class: 'chip-x', 'aria-label': `Remove ${g.name}`,
          onclick: () => eclipse.albums.setGenres(a.id, a.genres.filter((x) => x.name !== g.name).map((x) => x.name)),
        }, '×')));
    }
    if (editable) {
      const input = h('input', { class: 'chip-input', placeholder: a.genres.length ? 'Add genre' : 'Add a genre', maxlength: '60', 'aria-label': 'Add genre' });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || !input.value.trim()) return;
        eclipse.albums.setGenres(a.id, [...a.genres.map((x) => x.name), input.value.trim()]);
        input.value = '';
      });
      wrap.append(input);
    }
    return wrap;
  }

  const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const playsText = (n) => `${n.toLocaleString()} play${n === 1 ? '' : 's'}`;
  const listened = (min) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);

  // -------------------------------------------------------------- track ratings
  /** A song's score, 1–10: click it to open the picker. A rated single's score shows until you rate the song yourself. */
  function scoreButton(a, title, score) {
    const r = score ? score.r : 0;
    const single = score && score.single; // a single's rating, or (single.album) the song's score on another album
    const where = single ? (single.album ? single.title : `the single ${single.title}`) : '';
    const tip = single ? `${r}/10 from ${where}. Click to rate the song yourself` : r ? `Your rating: ${r}/10` : 'Rate this song';
    return h('button', {
      class: `track-score${r ? '' : ' is-empty'}${single ? ' is-single' : ''}`,
      'data-title': title, title: tip, 'aria-label': `${title}: ${r ? `${r} out of 10${single ? `, from ${where}` : ''}` : 'not rated'}`,
      'aria-expanded': picking && picking.id === a.id && picking.title === title ? 'true' : 'false',
      onclick: () => {
        const open = picking && picking.id === a.id && picking.title === title;
        picking = open ? null : { id: a.id, title };
        if (open) refocus = title;
        redrawTracks(a.id, true);
      },
    }, r ? String(r) : '');
  }

  function rateTrack(id, title, r) {
    picking = null;
    refocus = title;
    eclipse.albums.rateTrack(id, title, r);
    redrawTracks(id, true);
  }

  /** The 1–10 row under a song. `own` is your rating of it (0 for none); `single` the single's score it shows otherwise. */
  function picker(a, title, own, single) {
    const close = () => { picking = null; refocus = title; redrawTracks(a.id, true); };
    const nums = Array.from({ length: 10 }, (_, i) => i + 1).map((n) => h('button', {
      class: `track-pick${n === own ? ' is-on' : ''}`, 'aria-pressed': n === own ? 'true' : 'false', 'aria-label': `${n} out of 10`,
      onclick: () => rateTrack(a.id, title, n),
    }, String(n)));
    const row = h('li', { class: 'track-picker', role: 'group', 'aria-label': `Rate ${title} out of 10` },
      h('div', { class: 'track-picks rings' }, nums),
      h('div', { class: 'track-picker-foot' },
        h('span', { class: 'track-picker-note', text: single ? `${single.single.album ? single.single.title : 'The single'} has ${single.r}. Keys 1 to 9, 0 for 10` : 'Keys 1 to 9, 0 for 10' }),
        own > 0 && h('button', { class: 'button button-quiet track-clear', onclick: () => rateTrack(a.id, title, null) }, single ? `Use ${single.single.album ? 'that' : 'the single’s'} ${single.r}` : 'Clear')));
    row.addEventListener('keydown', (e) => {
      if (/^[0-9]$/.test(e.key)) { e.preventDefault(); rateTrack(a.id, title, Number(e.key) || 10); }
      else if ((e.key === 'Backspace' || e.key === 'Delete') && own) { e.preventDefault(); rateTrack(a.id, title, null); }
      else if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    return row;
  }

  /** After a redraw: back into the open picker, or onto the score just rated. */
  function restoreTrackFocus() {
    if (picking) {
      const p = el.querySelector('.track-picker');
      const b = p && (p.querySelector('.track-pick.is-on') || p.querySelector('.track-pick'));
      if (b) b.focus({ preventScroll: true });
    } else if (refocus) {
      const b = [...el.querySelectorAll('.track-score')].find((x) => x.dataset.title === refocus);
      refocus = null;
      if (b) b.focus({ preventScroll: true });
    }
  }

  /**
   * The album's tracks (its original edition, from MusicBrainz). With listening
   * history, each track shows how often you've played it. Each song has a 1–10 score.
   */
  function tracksSection(a) {
    if (edit && edit.id === a.id) return editSection(a);
    const d = listen.id === a.id ? listen.data : null;
    const heardAny = Boolean(d && d.plays > 0);
    const other = heardAny ? d.other : []; // played, but not on this edition (or no list to check against)
    const waiting = a.trackState === 'pending' && Boolean(a.mbid || a.enrich === 'pending');
    const editBtn = !waiting && h('button', { class: 'button button-quiet tracks-edit-btn', onclick: () => startEdit(a) }, a.tracks.length ? 'Edit' : 'Create list');

    const scores = a.trackScores || [];
    const isPicking = (title) => picking && picking.id === a.id && picking.title === title;
    const rows = a.tracks.map((t, i) => {
      const n = heardAny ? d.tracks[i] || 0 : 0;
      const sc = scores[i] || null;
      return [h('li', { class: `track${heardAny && !n ? ' is-unheard' : ''}${i === (pointed ?? chosen) ? ' is-lead' : ''}`, 'data-rec': a.id, 'data-rec-track': String(i), 'data-i': String(i), onpointerenter: () => point(i), onpointerleave: () => point(null) },
        // The number is the play button: the album from this song on. The row itself can be dragged to the player, as the one song.
        h('button', { class: 'track-n track-play', title: `Play from ${t.title}`, 'aria-label': `Play ${a.title} from ${t.title}`, onclick: () => Playback.play({ id: a.id, from: i }) },
          h('span', { text: String(t.n) }), playIcon(11)),
        // A song by someone other than the album's artist (a compilation you made) names them.
        h('span', { class: 'track-title', title: t.artist ? `${t.title}, by ${t.artist}` : t.title }, t.title, t.artist && h('span', { class: 'track-by', text: t.artist })),
        n > 0 && h('span', { class: 'track-plays', text: playsText(n) }),
        scoreButton(a, t.title, sc),
        h('span', { class: 'track-len', text: t.ms ? clock(t.ms) : '' })),
      isPicking(t.title) && picker(a, t.title, sc && !sc.single ? sc.r : 0, sc && sc.single ? sc : null)];
    });
    const rated = scores.filter(Boolean);
    const average = rated.length ? rated.reduce((sum, x) => sum + x.r, 0) / rated.length : 0;
    const folded = !tracksAll && rows.length > FOLD + 2;
    const note = a.tracks.length
      ? (heardAny ? `Heard ${d.heard} of ${a.tracks.length}` : a.tracksEdited ? 'Your track list' : 'Original edition')
      : waiting ? 'Looking up…' : a.tracksEdited ? 'Your track list is empty' : 'No track list on MusicBrainz';
    const addOther = (t) => eclipse.albums.setTracks(a.id, [...a.tracks, { title: t.title, ms: 0, own: true }]).then(() => toast(`Added ${t.title}`));
    return h('div', { class: 'drawer-section drawer-tracks' },
      h('h3', { class: 'label' }, a.tracks.length || waiting ? 'Tracks' : 'Tracks you’ve played', h('span', { class: 'label-note', text: note }), editBtn),
      rows.length > 0 && h('ol', { class: 'tracks' }, (folded ? rows.slice(0, FOLD) : rows).flat()),
      folded && h('button', { class: 'button button-quiet tracks-more', onclick: () => { tracksAll = true; redrawTracks(a.id); } }, `Show all ${rows.length} tracks`),
      other.length > 0 && a.tracks.length > 0 && h('h3', { class: 'label tracks-also' }, 'Also played', h('span', { class: 'label-note', text: a.tracksEdited ? 'Not on your track list' : 'Not on the original edition' })),
      other.length > 0 && h('ul', { class: 'tracks' }, other.slice(0, 20).map((t) => [h('li', { class: 'track' },
        h('span', { class: 'track-title', text: t.title, title: t.title }),
        h('span', { class: 'track-plays', text: playsText(t.plays) }),
        scoreButton(a, t.title, t.r ? { r: t.r, single: null } : null),
        h('button', { class: 'track-add', title: `Add ${t.title} to the track list`, 'aria-label': `Add ${t.title} to the track list`, onclick: () => addOther(t) }, '+')),
      isPicking(t.title) && picker(a, t.title, t.r || 0, null)]).flat()),
      rated.length > 0 && h('p', { class: 'tracks-total tracks-average' },
        h('strong', { text: `Song average ${average.toFixed(1).replace(/\.0$/, '')} out of 10` }), `, ${rated.length} of ${a.tracks.length} scored`),
      heardAny && h('p', { class: 'tracks-total', text: `${playsText(d.plays)}, ${listened(d.minutes)} listened` }));
  }

  /** Redraw the tracks. `force` is for the editor's own changes; others wait while you're typing in it. */
  function redrawTracks(id, force = false) {
    const a = App.byId.get(id);
    const old = el.querySelector('.drawer-tracks');
    if (!a || !old || openId !== id) return;
    if (edit && !force && old.contains(document.activeElement)) return;
    const f = document.activeElement;
    if (!picking && !refocus && f && f.classList.contains('track-score') && old.contains(f)) refocus = f.dataset.title;
    old.replaceWith(tracksSection(a));
    restoreTrackFocus();
  }

  // ------------------------------------------------------------- track editor
  const parseLen = (s) => {
    const v = String(s || '').trim();
    if (!v) return 0;
    const m = /^(?:(\d+):)?(\d{1,3}):(\d{2})$/.exec(v);
    if (!m || Number(m[3]) > 59) return null;
    return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000;
  };

  function startEdit(a) {
    edit = { id: a.id, rows: a.tracks.map((t) => ({ title: t.title, len: t.ms ? clock(t.ms) : '', own: Boolean(t.own), orig: t.title, artist: t.artist || '' })), resetArmed: false };
    if (!edit.rows.length) edit.rows.push({ title: '', len: '', own: true, orig: '' });
    redrawTracks(a.id, true);
    const first = el.querySelector('.track-title-input');
    if (first) first.focus();
  }

  function stopEdit(id) {
    edit = null;
    renderedSig = '';
    const old = el.querySelector('.drawer-tracks');
    const a = App.byId.get(id);
    if (a && old && openId === id) { old.replaceWith(tracksSection(a)); renderedSig = sig(a); }
  }

  /** Redraw the editor and put the cursor in row i (its title, or another field by class). */
  function redrawEdit(id, i, field = 'track-title-input') {
    redrawTracks(id, true);
    const row = el.querySelectorAll('.track-edit')[i];
    const input = row && row.querySelector(`.${field}`);
    if (input) input.focus();
  }

  async function saveEdit(a) {
    const rows = edit.rows.filter((r) => r.title.trim());
    const bad = rows.findIndex((r) => parseLen(r.len) === null);
    if (bad !== -1) {
      redrawEdit(a.id, edit.rows.indexOf(rows[bad]), 'track-len-input');
      toast('Write lengths as 3:45');
      return;
    }
    const tracks = rows.map((r) => ({ title: r.title.trim(), ms: parseLen(r.len), own: r.own || r.title.trim() !== r.orig, from: r.orig, artist: r.artist || '' }));
    const res = await eclipse.albums.setTracks(a.id, tracks);
    if (!res || !res.ok) { toast('Couldn’t save the track list'); return; }
    stopEdit(a.id);
    toast('Track list saved');
  }

  function editSection(a) {
    const id = a.id;
    const rows = edit.rows;
    const move = (from, to) => {
      if (to < 0 || to >= rows.length || from === to) return;
      rows.splice(to, 0, rows.splice(from, 1)[0]);
    };
    const addRow = (at, title = '') => {
      rows.splice(at, 0, { title, len: '', own: true, orig: '' });
      redrawEdit(id, at);
    };
    let dragFrom = -1;

    const list = h('ol', { class: 'tracks tracks-editing' }, rows.map((r, i) => {
      const title = h('input', { class: 'track-title-input', value: r.title, maxlength: '300', placeholder: 'Track title', 'aria-label': `Track ${i + 1} title` });
      title.addEventListener('input', () => { r.title = title.value; });
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addRow(i + 1); }
        else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          const to = i + (e.key === 'ArrowUp' ? -1 : 1);
          if (to >= 0 && to < rows.length) { move(i, to); redrawEdit(id, to); }
        } else if (e.key === 'Backspace' && !title.value && rows.length > 1) {
          e.preventDefault(); rows.splice(i, 1); redrawEdit(id, Math.max(0, i - 1));
        }
      });
      const len = h('input', { class: 'track-len-input', value: r.len, maxlength: '8', placeholder: '0:00', inputmode: 'numeric', 'aria-label': `Track ${i + 1} length` });
      len.addEventListener('input', () => { r.len = len.value; len.classList.toggle('is-invalid', parseLen(len.value) === null); });
      if (parseLen(r.len) === null) len.classList.add('is-invalid');
      const li = h('li', { class: 'track track-edit' },
        h('span', { class: 'track-grip', title: 'Drag to reorder (or Alt+↑/↓)', 'aria-hidden': 'true', onpointerdown: () => { li.draggable = true; } }, '⠿'),
        h('span', { class: 'track-n', text: String(i + 1) }),
        title, len,
        h('button', { class: 'track-remove', 'aria-label': `Remove track ${i + 1}`, onclick: () => { rows.splice(i, 1); redrawEdit(id, Math.min(i, rows.length - 1)); } }, '×'));
      li.addEventListener('dragstart', (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; li.classList.add('is-dragging'); });
      li.addEventListener('dragend', () => { li.draggable = false; li.classList.remove('is-dragging'); });
      li.addEventListener('dragover', (e) => { if (dragFrom !== -1) { e.preventDefault(); li.classList.add('is-drop'); } });
      li.addEventListener('dragleave', () => li.classList.remove('is-drop'));
      li.addEventListener('drop', (e) => { e.preventDefault(); if (dragFrom !== -1) { move(dragFrom, i); dragFrom = -1; redrawTracks(id, true); } });
      return li;
    }));

    // Songs you've played by this album that aren't on the list yet.
    const d = listen.id === id ? listen.data : null;
    const listed = new Set(rows.map((r) => r.title.trim().toLowerCase()));
    const other = (d && d.other ? d.other : []).filter((t) => !listed.has(t.title.trim().toLowerCase())).slice(0, 20);

    const reset = a.tracksEdited && h('button', {
      class: 'button button-quiet',
      onclick: async (e) => {
        if (!edit.resetArmed) { edit.resetArmed = true; e.currentTarget.textContent = 'Click again to reset'; return; }
        await eclipse.albums.resetTracks(id);
        stopEdit(id);
        toast(a.mbid ? 'Fetching the MusicBrainz track list' : 'Track list reset');
      },
    }, a.mbid ? 'Reset to MusicBrainz' : 'Clear my list');

    const section = h('div', { class: 'drawer-section drawer-tracks is-editing' },
      h('h3', { class: 'label' }, 'Tracks', h('span', { class: 'label-note', text: 'Editing. Enter adds a track' })),
      list,
      h('button', { class: 'button button-quiet tracks-more', onclick: () => addRow(rows.length) }, '+ Add track'),
      other.length > 0 && h('h3', { class: 'label tracks-also' }, 'Also played', h('span', { class: 'label-note', text: 'Add what belongs on this album' })),
      other.length > 0 && h('ul', { class: 'tracks' }, other.map((t) => h('li', { class: 'track' },
        h('span', { class: 'track-title', text: t.title, title: t.title }),
        h('span', { class: 'track-plays', text: playsText(t.plays) }),
        h('button', { class: 'track-add', 'aria-label': `Add ${t.title}`, title: `Add ${t.title}`, onclick: () => addRow(rows.length, t.title) }, '+')))),
      h('p', { class: 'tracks-total', text: 'Tracks you add or rename also count their plays from singles and other editions by this artist.' }),
      h('div', { class: 'tracks-edit-actions' },
        h('button', { class: 'button button-primary', onclick: () => saveEdit(a) }, 'Save'),
        h('button', { class: 'button', onclick: () => stopEdit(id) }, 'Cancel'),
        reset));
    section.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); stopEdit(id); }
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveEdit(a); }
    });
    return section;
  }

  /** Fetch the open album's plays. Asking also moves its track list to the front of the queue. */
  async function loadListening(a) {
    const key = `${a.id}|${a.trackState}|${tracksSig(a)}|${JSON.stringify(a.trackRatings || {})}|${listenRev}`;
    if (listen.key === key) return;
    listen = { key, id: a.id, data: listen.id === a.id ? listen.data : null };
    const res = await eclipse.albums.listening(a.id);
    if (listen.key !== key) return;
    listen.data = res && res.ok ? res : null;
    redrawTracks(a.id); showSong();
  }

  // ------------------------------------------------- an unreleased single comes out
  /** Look for the release of an unreleased single: its single, and the album it's on. */
  async function findRelease(a) {
    out = { id: a.id, status: 'loading' };
    redrawRelease(a.id);
    const res = await eclipse.albums.findRelease(a.id);
    if (!out || out.id !== a.id) return;
    out = res && res.ok ? { id: a.id, status: 'done', single: res.single, album: res.album } : { id: a.id, status: 'error', error: (res && res.error) || 'Couldn’t search MusicBrainz.' };
    redrawRelease(a.id);
  }

  function redrawRelease(id) {
    const a = App.byId.get(id);
    const slot = el.querySelector('.drawer-release');
    if (!a || !slot || openId !== id) return;
    slot.className = out && out.id === id ? 'drawer-section drawer-release' : 'drawer-release';
    fill(slot, releaseParts(a));
    slot.scrollIntoView({ block: 'nearest' });
    const first = slot.querySelector('.button');
    if (first) first.focus({ preventScroll: true });
  }

  /** What "It's out now" found, and what to do with it. */
  function releaseParts(a) {
    if (!out || out.id !== a.id) return [];
    const stop = () => { out = null; redrawRelease(a.id); };
    const become = async (found) => {
      const res = await eclipse.albums.release(a.id, found);
      out = null;
      if (!res || !res.ok) { toast((res && res.error) || 'That didn’t work'); redrawRelease(a.id); return; }
      toast(found ? `${a.title} is now the released ${Created.is(a) ? 'album' : 'single'}` : `${a.title} is no longer marked unreleased`);
      if (res.id !== a.id) open(res.id); // it was already in the library: the two became one
    };
    const row = (r, sub, button) => h('div', { class: 'release-row' },
      cover(r, 'cover-sm'),
      h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: r.title, title: r.title }), h('span', { class: 'result-sub', text: sub })),
      button);
    const head = (note) => h('h3', { class: 'label' }, 'It’s out now', h('span', { class: 'label-note', text: note }));
    const plain = h('button', { class: 'button button-quiet', onclick: () => become(null) }, 'Just unmark it');
    const cancel = h('button', { class: 'button button-quiet', onclick: stop }, 'Cancel');
    if (out.status === 'loading') return [head('Looking on MusicBrainz…')];
    if (out.status === 'error') {
      return [head(''), h('p', { class: 'muted', text: out.error }),
        h('div', { class: 'release-actions' }, h('button', { class: 'button', onclick: () => findRelease(a) }, 'Try again'), plain, cancel)];
    }
    const { single, album } = out;
    const have = album && (App.albums.find((x) => x.mbid === album.mbid) || App.findByKey(album.artist, album.title));
    // An unreleased album you created: the release it turned into, if MusicBrainz lists it.
    if (Created.is(a)) {
      return [
        head(album ? 'Found on MusicBrainz' : ''),
        album && row(album, [album.artist, album.year, album.type && album.type.replace(/\s*·\s*/g, ', ')].filter(Boolean).join(', '),
          h('button', { class: 'button button-sm', onclick: () => become(album) }, 'Use this release')),
        h('p', { class: 'muted', text: !album
          ? 'MusicBrainz doesn’t list it yet. New releases can take a few days to appear there, and the title may have changed: edit yours to match and try again.'
          : have
            ? 'That release is already in your library. Using it folds this album into it: your rating, review and song scores fill in whatever it lacks.'
            : 'Using the release keeps your rating, review and song scores, and brings in its year, genres and track list in place of yours. A cover you chose stays until you switch to the original.' }),
        h('div', { class: 'release-actions' }, plain, cancel)];
    }
    return [
      head(single || album ? 'Found on MusicBrainz' : ''),
      single && row(single, [single.artist, single.year, 'the single'].filter(Boolean).join(', '),
        h('button', { class: 'button button-sm', onclick: () => become(single) }, 'Use this release')),
      album && row(album, [album.artist, album.year, 'the album it’s on'].filter(Boolean).join(', '),
        have ? h('button', { class: 'button button-sm', onclick: () => open(have.id) }, 'Open')
          : h('button', { class: 'button button-sm', onclick: async () => {
            const res = await eclipse.albums.add(album);
            if (res && res.ok) { toast(`Added ${album.title}. Your rating of the song shows on its track`); redrawRelease(a.id); } else toast('Couldn’t add that album');
          } }, 'Add the album')),
      h('p', { class: 'muted', text: single
        ? 'Using the release keeps your rating, review and score, and brings in its year, cover and track list.'
        : album
          ? 'It didn’t come out as a single. Add the album to rate it as a whole; this entry keeps the song’s own rating.'
          : 'MusicBrainz doesn’t list it yet. New releases can take a few days to appear there.' }),
      h('div', { class: 'release-actions' }, plain, cancel)];
  }

  /** What a Wrapped you've opened said about this album. */
  function wrappedSection(a) {
    const tags = Wrapped.tagsFor(a.id);
    if (!tags.length) return null;
    const years = [...new Set(tags.map((t) => t.year))];
    return years.map((year) => {
      const mine = tags.filter((t) => t.year === year);
      // An album that led several months says so once.
      const months = mine.filter((t) => t.kind === 'month').map((t) => t.short.replace(/^Your | d{4}$/g, ''));
      const labels = mine.filter((t) => t.kind !== 'month' || months.length === 1).map((t) => t.label);
      if (months.length > 1) labels.splice(mine.findIndex((t) => t.kind === 'month'), 0, `Most played album of ${months.slice(0, -1).join(', ')} and ${months[months.length - 1]} ${year}`);
      return h('div', { class: 'drawer-section' },
        h('h3', { class: 'label', text: `Wrapped ${year}` }),
        h('div', { class: 'chips' }, labels.map((text) => h('span', { class: 'chip wrapped-chip', text }))));
    });
  }

  function render() {
    if (external) {
      const { album: a, profileName } = external;
      el.replaceChildren(h('div', { class: 'drawer-body' },
        ...header(a),
        h('div', { class: 'drawer-section' },
          h('h3', { class: 'label', text: profileName ? `${profileName}’s rating` : 'Rating' }),
          a.rating ? h('div', { class: 'rating-line' }, starRow(a.rating), h('span', { class: 'rating-word', text: RATING_WORDS[a.rating] })) : h('p', { class: 'muted', text: profileName ? 'Not rated' : 'Add it to your library to rate it.' })),
        a.genres.length > 0 && h('div', { class: 'drawer-section' }, h('h3', { class: 'label', text: 'Genres' }), genreChips(a, false)),
        Friends.ratingsSection(a, profileName),
        Lists.section(a),
        h('div', { class: 'drawer-actions' },
          h('button', {
            class: 'button button-primary',
            onclick: async () => {
              const res = await eclipse.albums.add({ ...a, rating: null, plays: 0 });
              if (res.ok && res.id) { toast('Added to your library'); setTimeout(() => open(res.id), 120); }
            },
          }, 'Add to my library'),
          h('button', { class: 'button', onclick: () => eclipse.openInSpotify(`${a.artist} ${a.title}`) }, 'Find on Spotify'))));
      return;
    }

    const a = App.byId.get(openId);
    if (!a) { close(); return; }
    renderedSig = sig(a);
    loadListening(a);

    const word = h('span', { class: 'rating-word', text: a.rating ? RATING_WORDS[a.rating] : 'Pick a star' });
    const stars = starInput(a.rating, (v) => eclipse.albums.rate(a.id, v));
    stars.addEventListener('preview', (e) => { word.textContent = e.detail ? `${formatRating(e.detail)}, ${RATING_WORDS[e.detail]}` : 'Pick a star'; });

    const review = h('textarea', { class: 'review', placeholder: 'What stuck with you?', maxlength: '5000', rows: '5', 'aria-label': 'Review' });
    review.value = a.review || '';
    saveReview = debounce(() => { if (review.value !== (App.byId.get(a.id) || {}).review) eclipse.albums.review(a.id, review.value); }, 600);
    review.addEventListener('input', () => saveReview());
    review.addEventListener('blur', () => saveReview.flush());

    const unreleased = Unreleased.is(a);
    const created = Created.is(a);
    const notOut = Created.unreleased(a); // an album you created that hasn't come out
    let removeArmed = false;
    const removeBtn = h('button', {
      class: 'button button-quiet',
      onclick: () => {
        if (!removeArmed) { removeArmed = true; removeBtn.textContent = 'Click again to remove'; return; }
        eclipse.albums.remove(a.id); close(); toast(`Removed ${a.title}`);
      },
    }, 'Remove from library');

    el.replaceChildren(h('div', { class: 'drawer-body' },
      ...header(a, true),
      h('div', { class: 'drawer-section' },
        h('h3', { class: 'label', text: 'Your rating' }),
        h('div', { class: 'rating-line' }, stars, word)),
      Friends.ratingsSection(a),
      h('div', { class: 'drawer-section' },
        h('h3', { class: 'label', text: 'Review' }),
        review),
      h('div', { class: 'drawer-section' },
        h('h3', { class: 'label' }, 'Genres',
          a.enrich === 'pending' && h('span', { class: 'label-note', text: 'Looking up…' }),
          a.enrich === 'none' && !a.genres.length && h('span', { class: 'label-note', text: created && /^various(s+artists)?$/i.test(a.artist) ? 'Add the ones that fit' : unreleased || created ? 'MusicBrainz has none for this artist' : 'Not found on MusicBrainz' })),
        genreChips(a, true)),
      wrappedSection(a),
      tracksSection(a),
      Lists.section(a),
      sourceSection(a),
      // An unreleased single that has come out: what MusicBrainz lists for it now.
      (unreleased || notOut) && h('div', { class: out && out.id === a.id ? 'drawer-section drawer-release' : 'drawer-release' }, releaseParts(a)),
      h('div', { class: 'drawer-actions' },
        a.rating && Share.button('album', { id: a.id }),
        h('button', { class: 'button only-close', onclick: () => Covers.open(a.id) }, a.image ? 'Change cover' : 'Add cover'), // up close, the big cover isn't in the panel
        // An album you created: its title, artist, kind and songs are yours to change.
        created && h('button', { class: 'button', title: 'Change its title, artist, kind, year and songs', onclick: () => Created.open({ edit: a.id }) }, 'Edit album'),
        // Music that never came out isn't on Spotify; a single has the page it was added from, if any.
        !unreleased && !notOut && h('button', { class: 'button', onclick: () => eclipse.openInSpotify(`${a.artist} ${a.title}`) }, 'Find on Spotify'),
        unreleased && a.link && h('button', { class: 'button', onclick: () => eclipse.openExternal(a.link) }, 'Open its page'),
        (unreleased || notOut) && h('button', { class: 'button', title: 'Look for its release on MusicBrainz', onclick: () => findRelease(a) }, 'It’s out now'),
        a.mbid && h('button', { class: 'button', onclick: () => eclipse.openExternal(`https://musicbrainz.org/release-group/${a.mbid}`) }, 'MusicBrainz'),
        // Your own edition of a release: a deluxe, or the album with songs added or cut.
        !created && !unreleased && h('button', { class: 'button', title: 'Create your own edition of this album: a deluxe, or with songs added or cut', onclick: () => Created.open({ from: a.id }) }, 'New edition'),
        h('button', { class: 'button', onclick: () => { eclipse.albums.retag(a.id); toast(unreleased || created ? 'Looking up the artist’s genres' : 'Re-tagging from MusicBrainz'); } }, 'Re-tag')),
      h('div', { class: 'drawer-actions' }, removeBtn)));
  }

  function refresh() {
    if (!el.classList.contains('is-open') || external) return;
    const a = App.byId.get(openId);
    if (!a) { close(); return; }
    if (sig(a) === renderedSig) return;
    // Nor the link box under "Plays from".
    if (el.contains(document.activeElement) && document.activeElement.classList.contains('source-link')) return;
    // Don't yank the review box out from under someone typing.
    const typing = el.contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName);
    if (typing && document.activeElement.classList.contains('review')) return;
    if (edit && el.querySelector('.drawer-tracks.is-editing')?.contains(document.activeElement)) return;
    const hadChipFocus = typing;
    const score = document.activeElement && document.activeElement.classList.contains('track-score') && el.contains(document.activeElement);
    if (score && !picking) refocus = document.activeElement.dataset.title;
    render();
    if (hadChipFocus) { const input = el.querySelector('.chip-input'); if (input) input.focus(); }
    restoreTrackFocus();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && el.classList.contains('is-open') && !document.querySelector('dialog[open]')) close();
  });

  // New plays (or an import) change the counts beside the tracks.
  eclipse.listening.onChange(() => {
    listenRev++;
    const a = App.byId.get(openId);
    if (a && el.classList.contains('is-open')) loadListening(a);
  });

  return { open, openExternal, close, refresh, point, choose, get plays() { return playsOf(); }, get shown() { return shownSong(); }, get openId() { return openId; }, get isOpen() { return el.classList.contains('is-open'); } };
})();

// ---------------------------------------------------------------------------
// Updates: the exe downloads them in the background. This shows progress and a
// Restart button in the title bar when one is ready, and the version line on
// Settings.
// ---------------------------------------------------------------------------
const Updates = (() => {
  let status = null;

  const restart = () => eclipse.updates.restart();
  const check = async () => { setStatus({ ...status, state: 'checking' }); setStatus(await eclipse.updates.check()); };

  function sidebar() {
    const el = $('update-status');
    const s = status;
    const show = Boolean(s && (s.state === 'downloading' || s.state === 'ready'));
    el.hidden = !show;
    if (!show) return;
    fill(el,
      h('span', { class: 'update-text', text: s.state !== 'ready' ? `Downloading update, ${s.progress || 0}%` : WEB ? 'A newer Eclipse is ready' : `Eclipse ${s.version} is ready` }),
      s.state === 'ready' && h('button', { class: 'button', onclick: restart }, WEB ? 'Reload' : 'Restart'));
  }

  function fillLine(el) {
    const s = status;
    if (!s) return fill(el);
    const words = {
      checking: 'Checking for updates…',
      current: 'Up to date',
      downloading: `Downloading ${s.version || 'update'}… ${s.progress || 0}%`,
      ready: WEB ? 'A newer version is ready.' : `Version ${s.version} is ready. Restart to update.`,
      error: 'Couldn’t check for updates',
      off: s.available ? (s.error || '') : 'Updates are off when running from source',
    };
    const canCheck = s.available && ['idle', 'current', 'error'].includes(s.state);
    fill(el,
      `Eclipse ${s.current}`,
      words[s.state] && `. ${words[s.state]}`,
      canCheck && h('button', { class: 'button button-quiet', onclick: check }, 'Check for updates'),
      s.state === 'ready' && h('button', { class: 'button button-quiet', onclick: restart }, WEB ? 'Reload' : 'Restart'));
    if (s.state === 'error' && s.error) el.title = s.error; else el.removeAttribute('title');
  }

  function render() {
    sidebar();
    const line = $('update-line');
    if (line) fillLine(line);
  }

  function setStatus(s) {
    status = s;
    render();
  }

  eclipse.updates.onStatus(setStatus);
  eclipse.updates.get().then(setStatus);

  /** The version line for Settings. */
  function line() {
    const el = h('p', { class: 'footnote update-line', id: 'update-line' });
    fillLine(el);
    return el;
  }

  return { line };
})();

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
// Until everything here has loaded there's nothing to show it in, and starting up asks for the newest anyway.
eclipse.library.onChange((snap) => { if (App.started) App.setLibrary(snap); });
eclipse.enrich.onStatus(renderEnrich);
eclipse.enrich.get().then(renderEnrich);

window.addEventListener('DOMContentLoaded', async () => {
  App.settings = await eclipse.settings.get();
  App.setLibrary(await eclipse.library.get());
  App.started = true;
  App.show(App.first || 'home'); // someone arriving by an invite link starts where signing in is (account.js)
});

// On a phone the search box says less, where there's less room.
{
  const hint = $('find').placeholder;
  const say = () => { $('find').placeholder = PHONE.matches ? 'Search albums' : hint; };
  PHONE.addEventListener('change', say);
  say();
}
// A finger held on a record picks it up (drag.js), so it mustn't also bring up the browser's own menu.
document.addEventListener('contextmenu', (e) => {
  if (e.pointerType === 'touch' && e.target.closest && e.target.closest('[data-rec], .cover, .orrery, .dock')) e.preventDefault();
});

// Ctrl+K (or /) puts the cursor in search from anywhere.
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
  if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
    if (document.querySelector('dialog[open], .wrapped-overlay')) return;
    e.preventDefault();
    $('find').focus();
    $('find').select();
  }
});
