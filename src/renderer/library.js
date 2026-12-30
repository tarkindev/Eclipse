'use strict';

/* global eclipse, App, Drawer, Wrapped, Unreleased, Created, MusicFiles, Scene, Drag, h, $, fill, toast, starRow, cover, sleeve, debounce, formatRating, RATING_WORDS, PHONE */

// Library: your albums, plus search (MusicBrainz) to add albums, EPs and
// singles. The search box is the one in the title bar: typing in it from any
// screen brings you here. Paste a link to an album, single or song from Apple Music, Spotify,
// Deezer, Bandcamp or MusicBrainz to add it from there instead, or a SoundCloud or YouTube
// link to a song, which can also go in as an unreleased single. Add files brings in music
// files from this computer (files.js), and Create album makes one of your own (create.js).
//
// The albums stand on shelves, one for each score, month, letter or decade,
// depending on how they're sorted, with a rail beside them to jump between
// shelves. Their records land in their covers when you come here (map.js).
(() => {
  const view = $('view-library');
  const PAGE = 120;
  let filter = 'all';
  let sort = 'recent';
  let query = '';
  let shown = PAGE;
  let remote = { query: '', kind: '', status: 'idle', results: [], error: '' };
  let searchSeq = 0;
  let searchKind = 'album'; // what MusicBrainz search looks for: 'album' (and EPs), 'single' or 'all'
  // A pasted link, resolved by the main process.
  let link = { text: '', status: 'idle', result: null, error: '' };
  let linkSeq = 0;
  const isLink = (s) => /^(https?:\/\/\S+|spotify:(album|track):\w+)$/i.test(s);

  const input = $('find');

  const remoteSearch = debounce(async (q) => {
    const seq = ++searchSeq;
    const kind = searchKind;
    remote = { query: q, kind, status: 'loading', results: [], error: '' };
    renderBody();
    const res = await eclipse.albums.search(q, kind);
    if (seq !== searchSeq) return;
    remote = res.ok ? { query: q, kind, status: 'done', results: res.results, error: '' } : { query: q, kind, status: 'error', results: [], error: res.error };
    renderBody();
  }, 450);

  const resolveLink = debounce(async (text) => {
    const seq = ++linkSeq;
    link = { text, status: 'loading', result: null, error: '' };
    renderBody();
    const res = await eclipse.albums.fromLink(text);
    if (seq !== linkSeq) return;
    link = res.ok ? { text, status: 'done', result: res, error: '' } : { text, status: 'error', result: null, error: res.error };
    renderBody();
  }, 250);

  /** Of your albums that match, the one whose title or artist it starts, else the one you rated highest. */
  function bestOf(q) {
    const low = q.toLowerCase(); const rank = (a) => (a.title.toLowerCase() === low ? 3 : a.title.toLowerCase().startsWith(low) ? 2 : a.artist.toLowerCase().startsWith(low) ? 1 : 0);
    return App.albums.filter((a) => matches(a, q)).sort((a, b) => rank(b) - rank(a) || (b.rating || 0) - (a.rating || 0))[0] || null;
  }
  const mine = (q) => App.albums.filter((a) => matches(a, q)).map((a) => a.id);
  input.addEventListener('input', () => {
    query = input.value.trim();
    shown = PAGE;
    // On the map, what you type lights the albums it matches. Enter, or a link, comes here for the rest.
    Scene.find(isLink(query) ? '' : query, query && !isLink(query) ? mine(query) : []);
    if (App.active === 'map' && !isLink(query)) return;
    if (query && PHONE.matches) view.scrollTop = 0; // the results are at the top; on a phone that's all there's room for
    if (query && App.active !== 'library') App.show('library');
    lookUp(); renderBody();
  });
  /** Ask outside your library for what's typed. */
  function lookUp() {
    if (isLink(query)) {
      remoteSearch.cancel(); searchSeq++;
      if (query !== link.text) resolveLink(query);
    } else {
      resolveLink.cancel(); linkSeq++; link = { text: '', status: 'idle', result: null, error: '' };
      if (query.length >= 2) remoteSearch(query);
      else { remoteSearch.cancel(); searchSeq++; remote = { query: '', kind: '', status: 'idle', results: [], error: '' }; }
    }
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) { input.value = ''; input.dispatchEvent(new Event('input')); e.stopPropagation(); }
    else if (e.key === 'Escape') input.blur();
    else if (e.key === 'Enter' && Routes.picking && query && !isLink(query)) { // picking a route on the map: the best match is the one
      const a = bestOf(query); if (!a) return;
      Routes.take(a.id);
    } else if (e.key === 'Enter' && App.active !== 'library') App.show('library');
  });

  const segmented = (options, value, onPick, label) => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label },
    options.map(([key, text]) => h('button', {
      class: 'seg-item', role: 'radio', 'aria-checked': String(key === value),
      onclick: () => onPick(key),
    }, text)));

  const sortSelect = h('select', { class: 'select', 'aria-label': 'Sort by' },
    [['recent', 'Recently rated'], ['rating', 'Highest rated'], ['added', 'Recently added'], ['artist', 'Artist'], ['year', 'Release year']]
      .map(([v, t]) => h('option', { value: v, text: t })));
  sortSelect.addEventListener('change', () => Scene.rearrange(() => { sort = sortSelect.value; shown = PAGE; view.scrollTop = 0; renderBody(); }));

  const toolbar = h('div', { class: 'toolbar' });
  const body = h('div', { class: 'library-body' });
  const title = h('h1', { class: 'view-title' });
  const subtitle = h('p', { class: 'view-subtitle' });
  const rail = h('nav', { class: 'rail', 'aria-label': 'Jump to', hidden: true });
  const bannerSlot = h('div', { class: 'wrapped-slot' }); // the Wrapped banner, in December and January
  const reminderSlot = h('div', { class: 'reminder-slot' }); // the November reminder to request your history

  view.append(
    rail, bannerSlot, reminderSlot,
    h('div', { class: 'library-head' }, h('div', {}, title, subtitle), toolbar),
    body);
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
      h('p', { class: 'muted', text: `Your ${r.year} Wrapped comes out on December 1. To count what you played away from ${HERE}, request ${what.join(' and ')} now. ${r.services.length > 1 ? 'They take' : 'It takes'} a few days to arrive (Apple’s up to a week). ${r.services.length > 1 ? 'Import them when they come: Wrapped picks them up' : 'Import it when it comes: Wrapped picks it up'} through January.` }),
      h('div', { class: 'history-row' },
        h('button', { class: 'button', onclick: openHistory }, 'How to request it'),
        h('button', { class: 'button button-quiet', onclick: async () => renderReminder(await eclipse.listening.hideReminder()) }, 'Not this year'))));
  }
  eclipse.listening.get().then(renderReminder, () => {});
  eclipse.listening.onChange(renderReminder);

  function renderToolbar() {
    toolbar.replaceChildren(
      // "Created" lists the albums you made yourself, once there is one.
      segmented([['all', 'All'], ['rated', 'Rated'], ['unrated', 'Unrated'], ...(filter === 'created' || App.albums.some(Created.is) ? [['created', 'Created']] : [])],
        filter, (k) => Scene.rearrange(() => { filter = k; shown = PAGE; view.scrollTop = 0; renderToolbar(); renderBody(); }), 'Filter'),
      sortSelect,
      h('button', { class: 'button', title: `Add music files from ${HERE}`, onclick: () => MusicFiles.open() }, 'Add files'),
      h('button', { class: 'button', title: 'Make an album of your own: an unreleased album, a deluxe, a compilation', onclick: () => Created.open() }, 'Create album'));
  }

  function matches(a, q) {
    const s = `${a.title} ${a.artist} ${a.year || ''} ${a.type || ''} ${a.genres.map((g) => g.name).join(' ')}`.toLowerCase();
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

  const longMonth = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }); const shortMonth = new Intl.DateTimeFormat('en-US', { month: 'short' }); // making one is slow: these are kept
  /** Which shelf an album stands on: { key, name, word, short (on the rail), year (stands in for it on a long rail) }. */
  function shelfOf(a) {
    if (sort === 'rating' || (sort === 'recent' && !a.rating)) return a.rating ? { key: `s${a.rating}`, name: formatRating(a.rating), word: RATING_WORDS[a.rating], short: formatRating(a.rating) } : { key: 'none', name: 'Not rated yet', short: '–' };
    if (sort === 'artist') { const c = a.artist.trim().normalize('NFKD').charAt(0).toUpperCase(); const k = /\p{L}/u.test(c) ? c : '#'; return { key: `l${k}`, name: k, short: k }; }
    if (sort === 'year') { const d = Math.floor(a.year / 10) * 10; return a.year ? { key: `y${d}`, name: `${d}s`, short: `’${String(d).slice(-2)}s` } : { key: 'none', name: 'No release year', short: '–' }; }
    const t = sort === 'added' ? a.addedAt : a.ratedAt; if (!t) return { key: 'none', name: 'No date', short: '–' };
    const d = new Date(t); return { key: `m${d.getFullYear()}-${d.getMonth()}`, name: longMonth.format(d), short: shortMonth.format(d), year: String(d.getFullYear()) };
  }
  /** The list, cut into shelves. Each knows where it starts in the list. */
  function shelvesOf(list) {
    const shelves = new Map();
    list.forEach((a, i) => { const s = shelfOf(a); if (!shelves.has(s.key)) shelves.set(s.key, { ...s, from: i, albums: [] }); shelves.get(s.key).albums.push(a); });
    return [...shelves.values()];
  }

  const RAIL_MAX = 27;
  /** Letters for a long rail: A to Z each have a stop, and a run of others (another alphabet, say) shares one, which goes to the first of them. */
  function letters(shelves) {
    const stops = []; let run = null;
    for (const s of shelves) {
      if (/^[A-Z#]$/.test(s.name)) { stops.push(s); run = null; } else if (run) { run.albums = [...run.albums, ...s.albums]; run.name = `${run.short} to ${s.name}`; } else { run = { ...s }; stops.push(run); }
    }
    return stops;
  }
  function renderRail(shelves) {
    let stops = shelves;
    if (stops.length > RAIL_MAX && sort === 'artist') stops = letters(shelves);
    else if (stops.length > RAIL_MAX) { const years = new Set(); stops = shelves.filter((s) => s.year && !years.has(s.year) && years.add(s.year)).map((s) => ({ ...s, short: s.year, name: s.year, albums: shelves.filter((o) => o.year === s.year).flatMap((o) => o.albums) })); }
    rail.hidden = stops.length < 2;
    fill(rail, h('div', { class: 'rail-jump', style: { '--n': stops.length } }, stops.map((s) => h('button', { 'aria-label': `${s.name}, ${s.albums.length.toLocaleString()} album${s.albums.length === 1 ? '' : 's'}`, onclick: () => jump(s) }, s.short))));
  }
  function jump(s) {
    if (s.from >= shown) { shown = s.from + PAGE; renderBody(); } // it's further than the page goes yet
    const el = body.querySelector(`[data-shelf="${CSS.escape(s.key)}"]`); if (!el) return;
    view.scrollTo({ top: el.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop - 10, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  // Reuse card nodes across re-renders so artwork doesn't flicker while the
  // background genre tagger updates the library.
  const cardCache = new Map();
  function card(a) {
    const tag = Wrapped.tagsFor(a.id)[0];
    const key = `${a.rating}|${a.image}|${a.title}|${a.artist}|${a.type}|${a.custom ? 1 : 0}|${tag ? `${tag.year}${tag.short}` : ''}`;
    const hit = cardCache.get(a.id);
    if (hit && hit.key === key) return hit.node;
    const node = buildCard(a);
    cardCache.set(a.id, { key, node });
    return node;
  }

  function buildCard(a) {
    const art = sleeve(a);
    art.querySelector('.cover').dataset.slot = a.id; // where its record lands
    const pill = Wrapped.cardPill(a.id); // what a Wrapped you've opened said about this album
    if (pill) art.querySelector('.cover').append(pill);
    if (Unreleased.is(a)) art.querySelector('.cover').append(h('span', { class: 'unreleased-pill', text: 'Unreleased' }));
    // An album you created says so, and what it is: Unreleased, Deluxe, Compilation…
    if (Created.is(a)) art.querySelector('.cover').append(h('span', { class: 'unreleased-pill', title: 'An album you created', text: Created.mark(a) }));
    // A card can be picked up and dropped on the player (drag.js).
    return h('button', { class: 'album-card', 'data-id': a.id, 'data-rec': a.id, title: `${a.title}, by ${a.artist}`, onclick: () => Drawer.open(a.id) },
      art,
      h('span', { class: 'card-title', text: a.title }),
      h('span', { class: 'card-artist', text: a.artist }),
      a.rating ? h('span', { class: 'card-rating' }, starRow(a.rating, 'stars-sm'), h('span', { class: 'card-score', text: formatRating(a.rating) }))
        : h('span', { class: 'card-unrated', text: 'Unrated' }));
  }

  function resultRow(r) {
    const mine = (r.mbid && App.albums.find((a) => a.mbid === r.mbid)) || App.findByKey(r.artist, r.title);
    const add = async () => {
      if (mine) { Drawer.open(mine.id); return; }
      // The song as it is, never released: its artist and title are a reading of the page, so check them first.
      if (r.role === 'unreleased') { Unreleased.fromLink(r, link.result && link.result.service); return; }
      const res = await eclipse.albums.add(r);
      if (!res.ok || !res.id) { toast(res.error || `Couldn’t add that ${/^single/i.test(r.type || '') ? 'single' : 'album'}`); return; }
      // The library update arrives a moment later; open once it has.
      const tryOpen = (n) => (App.byId.has(res.id) ? Drawer.open(res.id) : n && setTimeout(() => tryOpen(n - 1), 60));
      tryOpen(20);
    };
    return h('li', {},
      h('button', { class: 'result', onclick: add },
        cover(r, 'cover-sm'),
        h('span', { class: 'result-text' },
          h('span', { class: 'result-title', text: r.title }),
          h('span', { class: 'result-sub', text: [r.artist, r.year, r.type && r.type.replace(/\s*·\s*/g, ', ')].filter(Boolean).join(', ') })),
        mine
          ? h('span', { class: 'result-meta' }, mine.rating ? starRow(mine.rating, 'stars-sm') : 'In library')
          : h('span', { class: 'result-add', text: 'Add & rate' })));
  }

  function emptyState() {
    return h('div', { class: 'empty-state' },
      h('div', { class: 'empty-orbit', 'aria-hidden': 'true' }),
      h('h2', { text: 'Start your collection' }),
      h('p', { text: `Search for any album or single in the bar at the top, or paste a link to one, and give it a rating. Or add music files from ${HERE}, or bring in what you’ve already rated elsewhere. Every rating adds a star to your taste map.` }),
      h('div', { class: 'empty-actions' },
        h('button', { class: 'button button-primary', onclick: () => input.focus() }, 'Search albums'),
        h('button', { class: 'button', onclick: () => MusicFiles.open() }, 'Add files'),
        h('button', { class: 'button', onclick: () => Created.open() }, 'Create an album'),
        h('button', { class: 'button', onclick: () => App.views.import.open('music') }, 'Import ratings')));
  }

  function renderBody() {
    const rated = App.albums.filter((a) => a.rating).length;
    const n = App.albums.length;
    title.textContent = n ? `${n.toLocaleString()} album${n === 1 ? '' : 's'}` : 'Library';
    subtitle.textContent = !n ? '' : rated === n ? 'All of them rated' : `${rated.toLocaleString()} rated, ${(n - rated).toLocaleString()} still to rate`;
    toolbar.hidden = !App.albums.length;
    rail.hidden = true;

    view.toggleAttribute('data-searching', Boolean(query)); // a phone clears the banner away for the results
    if (!App.albums.length && !query) { body.replaceChildren(emptyState()); return; }
    if (isLink(query)) { body.replaceChildren(...linkParts()); return; }

    let list = App.albums;
    if (filter === 'rated') list = list.filter((a) => a.rating);
    if (filter === 'unrated') list = list.filter((a) => !a.rating);
    if (filter === 'created') list = list.filter(Created.is);
    if (query) list = list.filter((a) => matches(a, query));
    list = sorted(list);

    const parts = [];
    if (query) {
      parts.push(h('h2', { class: 'section-title' }, h('span', { text: 'In your library' }), h('span', { text: String(list.length) })));
    }
    if (list.length) {
      if (query) parts.push(h('div', { class: 'grid' }, list.slice(0, shown).map(card)));
      else {
        const shelves = shelvesOf(list); renderRail(shelves);
        for (const s of shelves) {
          if (s.from >= shown) break;
          parts.push(h('section', { class: 'shelf', 'data-shelf': s.key, 'aria-label': s.name },
            h('h2', { class: 'shelf-head' }, h('span', { class: 'shelf-name', text: s.name }), s.word && h('span', { class: 'shelf-word', text: s.word }), h('span', { class: 'shelf-n', text: s.albums.length.toLocaleString() })),
            h('div', { class: 'grid' }, s.albums.slice(0, shown - s.from).map(card))));
        }
      }
      if (list.length > shown) {
        parts.push(h('button', { class: 'button show-more', onclick: () => { shown += PAGE * 2; renderBody(); } },
          `Show more (${(list.length - shown).toLocaleString()} left)`));
      }
    } else if (query) {
      parts.push(h('p', { class: 'muted', text: 'No matches in your library.' }));
    } else {
      parts.push(h('p', { class: 'muted', text: filter === 'unrated' ? 'Everything is rated.' : filter === 'created' ? 'You haven’t created an album yet. Create album makes one: an unreleased album, a deluxe edition, a compilation.' : 'Nothing rated yet.' }));
    }

    if (query.length >= 2) {
      parts.push(h('h2', { class: 'section-title' }, h('span', { text: 'Add from MusicBrainz' }),
        segmented([['album', 'Albums'], ['single', 'Singles'], ['all', 'All']], searchKind, (k) => {
          if (k === searchKind) return;
          searchKind = k;
          remoteSearch.flush(query);
        }, 'Look for')));
      if (remote.status === 'loading' || remote.query !== query || remote.kind !== searchKind) {
        parts.push(h('ul', { class: 'results' }, Array.from({ length: 4 }, () => h('li', { class: 'skeleton' }))));
      } else if (remote.status === 'error') {
        parts.push(h('p', { class: 'muted', text: remote.error }));
      } else if (!remote.results.length) {
        const what = { album: 'albums', single: 'singles', all: 'albums or singles' }[searchKind];
        parts.push(h('p', { class: 'muted', text: `No ${what} found for “${query}”. Try the artist name too${searchKind === 'album' ? ', or look in Singles' : ''}.` }));
      } else {
        parts.push(h('ul', { class: 'results' }, remote.results.map(resultRow)));
      }
    }
    body.replaceChildren(...parts);
  }

  /** What a pasted link adds: an album or single, or for a song, its single and its album. */
  function linkParts() {
    const parts = [h('h2', { class: 'section-title' }, h('span', { text: link.result ? `From ${link.result.service}` : 'From this link' }))];
    if (link.status === 'loading' || link.text !== query) {
      parts.push(h('ul', { class: 'results' }, Array.from({ length: 2 }, () => h('li', { class: 'skeleton' }))));
    } else if (link.status === 'error') {
      parts.push(h('p', { class: 'muted', text: link.error }));
    } else if (link.result) {
      // A song whose release is already in your library isn't offered again as unreleased.
      const out = (x) => { const mine = x.role === 'unreleased' && App.findByKey(x.artist, x.title); return Boolean(mine) && !Unreleased.is(mine); };
      const r = { ...link.result, results: link.result.results.filter((x) => !out(x)) };
      if (r.kind === 'song') {
        const both = r.results.length > 1;
        const loose = r.results.some((x) => x.role === 'unreleased');
        parts.push(h('p', { class: 'muted link-note', text: loose
          ? (both
            ? `“${r.song}” looks like a song that’s out. Add its release, or keep it as an unreleased single if this is a different recording.`
            : `MusicBrainz doesn’t list “${r.song}”, so it can go in as an unreleased single.`)
          : both
            ? `“${r.song}” is a song. Add its single, or the album it’s on.`
            : `“${r.song}” is a song. ${r.results[0].role === 'single' ? 'This is its single.' : 'It wasn’t released as a single; this is the album it’s on.'}` }));
      }
      parts.push(h('ul', { class: 'results' }, r.results.map(resultRow)));
    }
    return parts;
  }

  // Drop a record on a shelf to give it that shelf's score, when they're sorted by rating. The rail of scores takes it either way (drag.js).
  const scoreShelves = () => (sort === 'rating' ? [...body.querySelectorAll('.shelf[data-shelf^="s"]')] : []);
  Drag.zone(body, (x, y) => {
    const v = view.getBoundingClientRect(); if (y < v.top || y > v.bottom) return '';
    const s = scoreShelves().find((el) => { const b = el.getBoundingClientRect(); return x >= b.left && x <= b.right && y >= b.top - 18 && y <= b.bottom + 18; }); return s ? `r${s.dataset.shelf.slice(1)}` : '';
  }, { over: (score) => { for (const el of scoreShelves()) el.classList.toggle('is-target', el.dataset.shelf === `s${score}`); } });

  let stood = ''; // which albums stood where when the page was last drawn
  const standing = () => { const list = sorted(App.albums.filter((a) => (filter === 'rated' ? a.rating : filter === 'unrated' ? !a.rating : true))).slice(0, shown); return `${sort} ${filter} ${query} ${list.map((a) => `${a.id}${shelfOf(a).key}`).join()}`; };
  App.register('library', {
    best: bestOf,
    /** Empty the search box. */
    unsearch() { if (!input.value) return; input.value = ''; input.dispatchEvent(new Event('input')); },
    /** Your library changed. An album that belongs elsewhere now moves there. */
    update() {
      const now = standing(); const draw = () => { renderToolbar(); renderBody(); }; const moved = stood && now !== stood && !query; stood = now;
      if (moved) Scene.rearrange(draw); else draw();
      if (query) Scene.find(isLink(query) ? '' : query, isLink(query) ? [] : mine(query));
    },
    activate() { if (query && !isLink(query) && remote.query !== query) lookUp(); if (!App.albums.length) input.focus(); },
    /** Open the Library on one of its filters (Home's links use this). */
    showFilter(key) { filter = key; shown = PAGE; if (input.value) { input.value = ''; input.dispatchEvent(new Event('input')); } App.show('library'); },
  });
})();
