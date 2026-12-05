'use strict';

/* global eclipse, Taste, Share, Covers, Wrapped */
/* exported App, h, $, fill, toast, starRow, cover, RATING_WORDS, formatRating, debounce, STAR_PATH */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

/** Build DOM nodes without innerHTML so remote text is never parsed as HTML. */
function h(tag, attrs, ...children) {
  const svg = ['svg', 'path', 'circle', 'g', 'rect', 'line', 'text'].includes(tag);
  const el = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.setAttribute('class', value);
    else if (key === 'text') el.textContent = value;
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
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
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2800);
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

// ---------------------------------------------------------------------------
// App state and navigation
// ---------------------------------------------------------------------------
const App = {
  albums: [],
  profiles: [],
  byId: new Map(),
  views: {},
  active: 'library',
  settings: null,

  register(name, view) { this.views[name] = view; },

  setLibrary(snapshot) {
    this.albums = snapshot.albums || [];
    this.profiles = snapshot.profiles || [];
    this.byId = new Map(this.albums.map((a) => [a.id, a]));
    renderSidebarStats();
    const view = this.views[this.active];
    if (view && view.update) view.update();
    Drawer.refresh();
    if (typeof Covers !== 'undefined') Covers.refresh();
  },

  show(name) {
    if (!this.views[name]) return;
    this.active = name;
    for (const btn of document.querySelectorAll('[data-view]')) {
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
};

function renderSidebarStats() {
  const rated = App.albums.filter((a) => a.rating);
  const avg = rated.length ? rated.reduce((s, a) => s + a.rating, 0) / rated.length : 0;
  $('sidebar-stats').replaceChildren(
    h('div', { class: 'stat-mini' }, h('strong', { text: App.albums.length.toLocaleString() }), h('span', { text: 'albums' })),
    h('div', { class: 'stat-mini' }, h('strong', { text: rated.length.toLocaleString() }), h('span', { text: 'rated' })),
    h('div', { class: 'stat-mini' }, h('strong', { text: rated.length ? (avg / 2).toFixed(2) : '–' }), h('span', { text: 'avg ★' })),
  );
}

function renderEnrich({ pending, covers, tracks }) {
  const el = $('enrich-status');
  el.textContent = pending ? `Tagging genres… ${pending.toLocaleString()} left`
    : covers ? `Finding covers… ${covers.toLocaleString()} left`
      : tracks ? `Fetching track lists… ${tracks.toLocaleString()} left` : '';
  el.classList.toggle('is-active', Boolean(pending || covers || tracks));
}

for (const btn of document.querySelectorAll('[data-view]')) {
  btn.addEventListener('click', () => App.show(btn.dataset.view));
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

  const sig = (a) => (a ? JSON.stringify([a.id, a.rating, a.genres, a.image, a.customImage, a.year, a.mbid, a.enrich, a.trackState, a.tracks.length, Wrapped.tagsFor(a.id)]) : '');

  function close() {
    if (saveReview) saveReview.flush();
    openId = null; external = null; renderedSig = '';
    el.classList.remove('is-open');
    el.setAttribute('aria-hidden', 'true');
    el.inert = true;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  function open(id) {
    if (saveReview) saveReview.flush();
    if (!el.classList.contains('is-open')) lastFocus = document.activeElement;
    openId = id; external = null; renderedSig = ''; tracksAll = false;
    render();
    el.classList.add('is-open');
    el.removeAttribute('aria-hidden');
    el.inert = false;
    const stars = el.querySelector('.stars-input');
    if (stars) stars.focus({ preventScroll: true });
  }

  function openExternal(album, profileName) {
    const mine = App.findByKey(album.artist, album.title);
    if (mine) { open(mine.id); return; }
    if (!el.classList.contains('is-open')) lastFocus = document.activeElement;
    openId = null; external = { album, profileName };
    render();
    el.classList.add('is-open');
    el.removeAttribute('aria-hidden');
    el.inert = false;
  }

  /** The big cover. For your own albums: a Change cover button, and drop an image on it to use it. */
  function bigCover(a, editable) {
    if (!editable) return cover(a, 'cover-xl');
    const wrap = h('div', { class: 'drawer-cover' },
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
      h('p', { class: 'drawer-meta', text: [a.year, a.plays ? `${a.plays.toLocaleString()} plays` : ''].filter(Boolean).join(' · ') }),
    ];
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

  /**
   * The album's tracks (its original edition, from MusicBrainz). With listening
   * history, each track shows how often you've played it.
   */
  function tracksSection(a) {
    const d = listen.id === a.id ? listen.data : null;
    const heardAny = Boolean(d && d.plays > 0);
    const other = heardAny ? d.other : []; // played, but not on this edition (or no list to check against)
    const waiting = a.trackState === 'pending' && Boolean(a.mbid || a.enrich === 'pending');
    if (!a.tracks.length && !waiting && !other.length) return h('div', { class: 'drawer-tracks', hidden: true });

    const rows = a.tracks.map((t, i) => {
      const n = heardAny ? d.tracks[i] || 0 : 0;
      return h('li', { class: heardAny && !n ? 'track is-unheard' : 'track' },
        h('span', { class: 'track-n', text: String(t.n) }),
        h('span', { class: 'track-title', text: t.title, title: t.title }),
        n > 0 && h('span', { class: 'track-plays', text: playsText(n) }),
        h('span', { class: 'track-len', text: t.ms ? clock(t.ms) : '' }));
    });
    const folded = !tracksAll && rows.length > FOLD + 2;
    const note = a.tracks.length
      ? (heardAny ? `Heard ${d.heard} of ${a.tracks.length}` : 'Original edition')
      : waiting ? 'Looking up…' : 'No track list on MusicBrainz';
    return h('div', { class: 'drawer-section drawer-tracks' },
      h('h3', { class: 'label' }, a.tracks.length || waiting ? 'Tracks' : 'Tracks you’ve played', h('span', { class: 'label-note', text: note })),
      rows.length > 0 && h('ol', { class: 'tracks' }, folded ? rows.slice(0, FOLD) : rows),
      folded && h('button', { class: 'button button-quiet tracks-more', onclick: () => { tracksAll = true; redrawTracks(a.id); } }, `Show all ${rows.length} tracks`),
      other.length > 0 && a.tracks.length > 0 && h('h3', { class: 'label tracks-also' }, 'Also played', h('span', { class: 'label-note', text: 'Not on the original edition' })),
      other.length > 0 && h('ul', { class: 'tracks' }, other.slice(0, 20).map((t) => h('li', { class: 'track' },
        h('span', { class: 'track-title', text: t.title, title: t.title }),
        h('span', { class: 'track-plays', text: playsText(t.plays) })))),
      heardAny && h('p', { class: 'tracks-total', text: `${playsText(d.plays)} · ${listened(d.minutes)} listened` }));
  }

  function redrawTracks(id) {
    const a = App.byId.get(id);
    const old = el.querySelector('.drawer-tracks');
    if (a && old && openId === id) old.replaceWith(tracksSection(a));
  }

  /** Fetch the open album's plays. Asking also moves its track list to the front of the queue. */
  async function loadListening(a) {
    const key = `${a.id}|${a.trackState}|${a.tracks.length}|${listenRev}`;
    if (listen.key === key) return;
    listen = { key, id: a.id, data: listen.id === a.id ? listen.data : null };
    const res = await eclipse.albums.listening(a.id);
    if (listen.key !== key) return;
    listen.data = res && res.ok ? res : null;
    redrawTracks(a.id);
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
          h('h3', { class: 'label', text: `${profileName}’s rating` }),
          a.rating ? h('div', { class: 'rating-line' }, starRow(a.rating), h('span', { class: 'rating-word', text: RATING_WORDS[a.rating] })) : h('p', { class: 'muted', text: 'Not rated' })),
        a.genres.length > 0 && h('div', { class: 'drawer-section' }, h('h3', { class: 'label', text: 'Genres' }), genreChips(a, false)),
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

    const word = h('span', { class: 'rating-word', text: a.rating ? RATING_WORDS[a.rating] : 'Tap a star' });
    const stars = starInput(a.rating, (v) => eclipse.albums.rate(a.id, v));
    stars.addEventListener('preview', (e) => { word.textContent = e.detail ? `${formatRating(e.detail)} · ${RATING_WORDS[e.detail]}` : 'Tap a star'; });

    const review = h('textarea', { class: 'review', placeholder: 'What stuck with you?', maxlength: '5000', rows: '5', 'aria-label': 'Review' });
    review.value = a.review || '';
    saveReview = debounce(() => { if (review.value !== (App.byId.get(a.id) || {}).review) eclipse.albums.review(a.id, review.value); }, 600);
    review.addEventListener('input', () => saveReview());
    review.addEventListener('blur', () => saveReview.flush());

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
      h('div', { class: 'drawer-section' },
        h('h3', { class: 'label', text: 'Review' }),
        review),
      h('div', { class: 'drawer-section' },
        h('h3', { class: 'label' }, 'Genres',
          a.enrich === 'pending' && h('span', { class: 'label-note', text: 'Looking up…' }),
          a.enrich === 'none' && !a.genres.length && h('span', { class: 'label-note', text: 'Not found on MusicBrainz' })),
        genreChips(a, true)),
      wrappedSection(a),
      tracksSection(a),
      h('div', { class: 'drawer-actions' },
        a.rating && Share.button('album', { id: a.id }),
        h('button', { class: 'button', onclick: () => eclipse.openInSpotify(`${a.artist} ${a.title}`) }, 'Find on Spotify'),
        a.mbid && h('button', { class: 'button', onclick: () => eclipse.openExternal(`https://musicbrainz.org/release-group/${a.mbid}`) }, 'MusicBrainz'),
        h('button', { class: 'button', onclick: () => { eclipse.albums.retag(a.id); toast('Re-tagging from MusicBrainz'); } }, 'Re-tag')),
      h('div', { class: 'drawer-actions' }, removeBtn)));
  }

  function refresh() {
    if (!el.classList.contains('is-open') || external) return;
    const a = App.byId.get(openId);
    if (!a) { close(); return; }
    if (sig(a) === renderedSig) return;
    // Don't yank the review box out from under someone typing.
    const typing = el.contains(document.activeElement) && /^(TEXTAREA|INPUT)$/.test(document.activeElement.tagName);
    if (typing && document.activeElement.classList.contains('review')) return;
    const hadChipFocus = typing;
    render();
    if (hadChipFocus) { const input = el.querySelector('.chip-input'); if (input) input.focus(); }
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

  return { open, openExternal, close, refresh, get openId() { return openId; } };
})();

// ---------------------------------------------------------------------------
// Updates: the exe downloads them in the background. This shows progress, a
// Restart button when one is ready, and the version line on Import & share.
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
      h('span', { class: 'update-text', text: s.state === 'ready' ? `Eclipse ${s.version} is ready` : `Downloading update… ${s.progress || 0}%` }),
      s.state === 'ready' && h('button', { class: 'button button-quiet', onclick: restart }, 'Restart'));
  }

  function fillLine(el) {
    const s = status;
    if (!s) return fill(el);
    const words = {
      checking: 'Checking for updates…',
      current: 'Up to date',
      downloading: `Downloading ${s.version || 'update'}… ${s.progress || 0}%`,
      ready: `Version ${s.version} is ready. Restart to update.`,
      error: 'Couldn’t check for updates',
      off: s.available ? (s.error || '') : 'Updates are off when running from source',
    };
    const canCheck = s.available && ['idle', 'current', 'error'].includes(s.state);
    fill(el,
      `Eclipse ${s.current}`,
      words[s.state] && ` · ${words[s.state]}`,
      canCheck && h('button', { class: 'button button-quiet', onclick: check }, 'Check for updates'),
      s.state === 'ready' && h('button', { class: 'button button-quiet', onclick: restart }, 'Restart'));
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

  /** The version line for Import & share. */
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
eclipse.library.onChange((snap) => App.setLibrary(snap));
eclipse.enrich.onStatus(renderEnrich);
eclipse.enrich.get().then(renderEnrich);

window.addEventListener('DOMContentLoaded', async () => {
  App.settings = await eclipse.settings.get();
  App.setLibrary(await eclipse.library.get());
  App.show('library');
});
