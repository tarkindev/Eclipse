'use strict';

/* global eclipse, App, Drawer, Wrapped, h, $, toast, starRow, cover, debounce, formatRating */

// Library: your albums, plus album search (MusicBrainz) to add new ones.
(() => {
  const view = $('view-library');
  const PAGE = 120;
  let filter = 'all';
  let sort = 'recent';
  let query = '';
  let shown = PAGE;
  let remote = { query: '', status: 'idle', results: [], error: '' };
  let searchSeq = 0;

  const input = h('input', {
    type: 'search', class: 'search-input', placeholder: 'Search your library, or find any album to add',
    'aria-label': 'Search albums', autocomplete: 'off', spellcheck: 'false', maxlength: '200',
  });
  const searchBox = h('div', { class: 'search-field' },
    h('svg', { class: 'search-icon', viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' },
      h('path', { fill: 'currentColor', d: 'M10.5 3a7.5 7.5 0 0 1 5.9 12.1l4.3 4.3a1 1 0 0 1-1.4 1.4l-4.3-4.3A7.5 7.5 0 1 1 10.5 3Zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z' })),
    input);

  const remoteSearch = debounce(async (q) => {
    const seq = ++searchSeq;
    remote = { query: q, status: 'loading', results: [], error: '' };
    renderBody();
    const res = await eclipse.albums.search(q);
    if (seq !== searchSeq) return;
    remote = res.ok ? { query: q, status: 'done', results: res.results, error: '' } : { query: q, status: 'error', results: [], error: res.error };
    renderBody();
  }, 450);

  input.addEventListener('input', () => {
    query = input.value.trim();
    shown = PAGE;
    if (query.length >= 2) remoteSearch(query);
    else { remoteSearch.cancel(); searchSeq++; remote = { query: '', status: 'idle', results: [], error: '' }; }
    renderBody();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) { input.value = ''; input.dispatchEvent(new Event('input')); e.stopPropagation(); }
  });

  const segmented = (options, value, onPick, label) => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label },
    options.map(([key, text]) => h('button', {
      class: 'seg-item', role: 'radio', 'aria-checked': String(key === value),
      onclick: () => onPick(key),
    }, text)));

  const sortSelect = h('select', { class: 'select', 'aria-label': 'Sort by' },
    [['recent', 'Recently rated'], ['rating', 'Highest rated'], ['added', 'Recently added'], ['artist', 'Artist'], ['year', 'Release year']]
      .map(([v, t]) => h('option', { value: v, text: t })));
  sortSelect.addEventListener('change', () => { sort = sortSelect.value; renderBody(); });

  const toolbar = h('div', { class: 'toolbar' });
  const body = h('div', { class: 'library-body' });
  const subtitle = h('p', { class: 'view-subtitle' });
  const bannerSlot = h('div', { class: 'wrapped-slot' }); // the Wrapped banner, in December and January
  const reminderSlot = h('div', { class: 'reminder-slot' }); // the November reminder to request your history

  view.append(
    h('div', { class: 'view-header' }, h('div', {}, h('h1', { class: 'view-title', text: 'Library' }), subtitle)),
    bannerSlot, reminderSlot, searchBox, toolbar, body);
  Wrapped.attachBanner(bannerSlot);

  // In November: request your Spotify and Apple Music history in time for
  // Wrapped. The main process decides whether to show it and for which services.
  let reminderKey = '';
  function renderReminder(info) {
    const r = info && info.reminder;
    const key = r ? `${r.year}:${r.services.join(',')}` : '';
    if (key === reminderKey) return;
    reminderKey = key;
    if (!r) { reminderSlot.replaceChildren(); return; }
    const what = r.services.map((s) => (s === 'Spotify' ? 'your Spotify extended streaming history' : 'your Apple Music play activity'));
    const openHistory = () => App.views.import.showListening();
    reminderSlot.replaceChildren(h('section', { class: 'card listening-reminder', 'aria-label': 'Wrapped reminder' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Get your phone’s listening into Wrapped' })),
      h('p', { class: 'muted', text: `Your ${r.year} Wrapped comes out on December 1. To count what you played away from this computer, request ${what.join(' and ')} now. ${r.services.length > 1 ? 'They take' : 'It takes'} a few days to arrive (Apple’s up to a week). ${r.services.length > 1 ? 'Import them when they come: Wrapped picks them up' : 'Import it when it comes: Wrapped picks it up'} through January.` }),
      h('div', { class: 'history-row' },
        h('button', { class: 'button', onclick: openHistory }, 'How to request it'),
        h('button', { class: 'button button-quiet', onclick: async () => renderReminder(await eclipse.listening.hideReminder()) }, 'Not this year'))));
  }
  eclipse.listening.get().then(renderReminder, () => {});
  eclipse.listening.onChange(renderReminder);

  function renderToolbar() {
    toolbar.replaceChildren(
      segmented([['all', 'All'], ['rated', 'Rated'], ['unrated', 'Unrated']], filter, (k) => { filter = k; shown = PAGE; renderToolbar(); renderBody(); }, 'Filter'),
      sortSelect);
  }

  function matches(a, q) {
    const s = `${a.title} ${a.artist} ${a.year || ''} ${a.genres.map((g) => g.name).join(' ')}`.toLowerCase();
    return q.toLowerCase().split(/\s+/).every((w) => s.includes(w));
  }

  function sorted(list) {
    const by = {
      recent: (a, b) => (b.ratedAt || 0) - (a.ratedAt || 0) || (b.addedAt || 0) - (a.addedAt || 0),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || (b.ratedAt || 0) - (a.ratedAt || 0),
      added: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
      artist: (a, b) => a.artist.localeCompare(b.artist) || (a.year || 0) - (b.year || 0),
      year: (a, b) => (b.year || 0) - (a.year || 0) || a.artist.localeCompare(b.artist),
    }[sort];
    return [...list].sort(by);
  }

  // Reuse card nodes across re-renders so artwork doesn't flicker while the
  // background genre tagger updates the library.
  const cardCache = new Map();
  function card(a) {
    const tag = Wrapped.tagsFor(a.id)[0];
    const key = `${a.rating}|${a.image}|${a.title}|${a.artist}|${tag ? `${tag.year}${tag.short}` : ''}`;
    const hit = cardCache.get(a.id);
    if (hit && hit.key === key) return hit.node;
    const node = buildCard(a);
    cardCache.set(a.id, { key, node });
    return node;
  }

  function buildCard(a) {
    const art = cover(a);
    const pill = Wrapped.cardPill(a.id); // what a Wrapped you've opened said about this album
    if (pill) art.append(pill);
    return h('button', { class: 'album-card', 'data-id': a.id, title: `${a.title} — ${a.artist}`, onclick: () => Drawer.open(a.id) },
      art,
      h('span', { class: 'card-title', text: a.title }),
      h('span', { class: 'card-artist', text: a.artist }),
      a.rating ? h('span', { class: 'card-rating' }, starRow(a.rating, 'stars-sm'), h('span', { class: 'card-score', text: formatRating(a.rating) }))
        : h('span', { class: 'card-unrated', text: 'Unrated' }));
  }

  function resultRow(r) {
    const mine = App.albums.find((a) => a.mbid === r.mbid) || App.findByKey(r.artist, r.title);
    const add = async () => {
      if (mine) { Drawer.open(mine.id); return; }
      const res = await eclipse.albums.add(r);
      if (!res.ok || !res.id) { toast(res.error || 'Couldn’t add that album'); return; }
      // The library update arrives a moment later; open once it has.
      const tryOpen = (n) => (App.byId.has(res.id) ? Drawer.open(res.id) : n && setTimeout(() => tryOpen(n - 1), 60));
      tryOpen(20);
    };
    return h('li', {},
      h('button', { class: 'result', onclick: add },
        cover(r, 'cover-sm'),
        h('span', { class: 'result-text' },
          h('span', { class: 'result-title', text: r.title }),
          h('span', { class: 'result-sub', text: [r.artist, r.year, r.type].filter(Boolean).join(' · ') })),
        mine
          ? h('span', { class: 'result-meta' }, mine.rating ? starRow(mine.rating, 'stars-sm') : 'In library')
          : h('span', { class: 'result-add', text: 'Add & rate' })));
  }

  function emptyState() {
    return h('div', { class: 'empty-state' },
      h('div', { class: 'empty-orbit', 'aria-hidden': 'true' }),
      h('h2', { text: 'Start your collection' }),
      h('p', { text: 'Search for any album above and give it a rating, or bring in what you’ve already rated elsewhere. Every rating adds a star to your taste map.' }),
      h('div', { class: 'empty-actions' },
        h('button', { class: 'button button-primary', onclick: () => input.focus() }, 'Search albums'),
        h('button', { class: 'button', onclick: () => App.show('import') }, 'Import ratings')));
  }

  function renderBody() {
    const rated = App.albums.filter((a) => a.rating).length;
    const n = App.albums.length;
    subtitle.textContent = n ? `${n.toLocaleString()} album${n === 1 ? '' : 's'} · ${rated.toLocaleString()} rated` : '';
    toolbar.hidden = !App.albums.length;

    if (!App.albums.length && !query) { body.replaceChildren(emptyState()); return; }

    let list = App.albums;
    if (filter === 'rated') list = list.filter((a) => a.rating);
    if (filter === 'unrated') list = list.filter((a) => !a.rating);
    if (query) list = list.filter((a) => matches(a, query));
    list = sorted(list);

    const parts = [];
    if (query) {
      parts.push(h('h2', { class: 'section-title' }, h('span', { text: 'In your library' }), h('span', { text: String(list.length) })));
    }
    if (list.length) {
      parts.push(h('div', { class: 'grid' }, list.slice(0, shown).map(card)));
      if (list.length > shown) {
        parts.push(h('button', { class: 'button show-more', onclick: () => { shown += PAGE * 2; renderBody(); } },
          `Show more (${(list.length - shown).toLocaleString()} left)`));
      }
    } else if (query) {
      parts.push(h('p', { class: 'muted', text: 'No matches in your library.' }));
    } else {
      parts.push(h('p', { class: 'muted', text: filter === 'unrated' ? 'Everything is rated. Nice.' : 'Nothing rated yet.' }));
    }

    if (query.length >= 2) {
      parts.push(h('h2', { class: 'section-title' }, h('span', { text: 'Add from MusicBrainz' })));
      if (remote.status === 'loading' || remote.query !== query) {
        parts.push(h('ul', { class: 'results' }, Array.from({ length: 4 }, () => h('li', { class: 'skeleton' }))));
      } else if (remote.status === 'error') {
        parts.push(h('p', { class: 'muted', text: remote.error }));
      } else if (!remote.results.length) {
        parts.push(h('p', { class: 'muted', text: `No albums found for “${query}”. Try the artist name too.` }));
      } else {
        parts.push(h('ul', { class: 'results' }, remote.results.map(resultRow)));
      }
    }
    body.replaceChildren(...parts);
  }

  App.register('library', {
    update() { renderToolbar(); renderBody(); },
    activate() { if (!App.albums.length) input.focus(); },
  });
})();
