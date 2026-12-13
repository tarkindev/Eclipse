'use strict';

/* global eclipse, App, Drawer, Covers, h, fill, cover, toast, debounce, TOUCH */
/* exported Created */

// Albums you create yourself: an unreleased album, a deluxe edition, a
// compilation, a mixtape that never reached the catalogs. MusicBrainz doesn't
// list them the way you have them, so nothing about them is looked up: you
// give the title, the artist, the kind, the cover and the track list. This is
// the sheet that makes one (and edits it later). The album being built is on
// the left; on the right are the places its songs can come from: songs
// already in your library, a whole album to start from, any released song on
// MusicBrainz, or music files. Typing track titles in always works.
const Created = (() => {
  // What it is: [key, what the picker says, how the library names it (MusicBrainz's style)].
  const KINDS = [
    ['album', 'Album', 'Album'],
    ['deluxe', 'Deluxe edition', 'Album · Deluxe'],
    ['compilation', 'Compilation', 'Album · Compilation'],
    ['ep', 'EP', 'EP'],
    ['mixtape', 'Mixtape', 'Album · Mixtape'],
    ['live', 'Live album', 'Album · Live'],
    ['demos', 'Demos', 'Album · Demo'],
    ['remix', 'Remix album', 'Album · Remix'],
    ['soundtrack', 'Soundtrack', 'Album · Soundtrack'],
    ['other', 'Something else…', ''],
  ];
  const MARKS = { album: 'Created', deluxe: 'Deluxe', compilation: 'Compilation', ep: 'EP', mixtape: 'Mixtape', live: 'Live', demos: 'Demos', remix: 'Remixes', soundtrack: 'Soundtrack' };
  const TABS = [
    ['library', 'Library', 'Songs you already have: singles, unreleased singles and the tracks of your albums. Scores you gave them show on this album too.'],
    ['album', 'Album', 'Start from a whole album, from your library or MusicBrainz, then add, cut and reorder. The quick way to a deluxe.'],
    ['songs', 'Songs', 'Any released song on MusicBrainz. Add the artist’s name to narrow it down.'],
    ['files', 'Files', `Music files from ${HERE}: their tags become tracks, in album order.`],
  ];
  const VARIOUS = 'Various Artists';
  const MAX_TRACKS = 400;
  const SHOWN = 80;

  /** Whether a library entry is an album you created, and whether it's one that isn't out. */
  const is = (a) => Boolean(a && a.custom);
  const unreleased = (a) => is(a) && /\bunreleased\b/i.test(a.type || '');

  const low = (s) => String(s || '').trim().toLowerCase();
  const key = (s) => low(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  // The act a credit leads with: "A feat. B" and "A & B" are A's.
  const lead = (s) => String(s || '').split(/\s+[([]?(?:feat\.?|ft\.?|featuring)\s+|\s+(?:&|x|×)\s+/i)[0].trim();
  const sameAct = (a, b) => Boolean(key(lead(a))) && key(lead(a)) === key(lead(b));
  const clock = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const parseLen = (s) => {
    const v = String(s || '').trim();
    if (!v) return 0;
    const m = /^(?:(\d+):)?(\d{1,3}):(\d{2})$/.exec(v);
    if (!m || Number(m[3]) > 59) return null;
    return ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000;
  };
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  /** A type as the library holds it ("Album · Deluxe · Unreleased"), taken apart. */
  function readType(type) {
    const parts = String(type || '').split(/\s*·\s*/).filter(Boolean);
    const base = parts.filter((p) => !/^unreleased$/i.test(p)).join(' · ') || 'Album';
    const hit = KINDS.find((k) => k[2] && low(k[2]) === low(base));
    return { kind: hit ? hit[0] : 'other', label: hit ? '' : base, unreleased: parts.length > 0 && parts.some((p) => /^unreleased$/i.test(p)) };
  }

  function writeType(s) {
    const kind = KINDS.find((k) => k[0] === s.kind) || KINDS[0];
    const base = kind[2] || s.label.trim().replace(/\s*·\s*/g, ' ') || 'Album';
    return s.unreleased ? `${base} · Unreleased` : base;
  }

  /** The word on an album's cover in the Library that says you made it, and what it is. */
  function mark(a) {
    if (!is(a)) return '';
    const t = readType(a.type);
    return t.unreleased ? 'Unreleased' : MARKS[t.kind] || t.label.slice(0, 20) || 'Created';
  }

  const sheet = h('dialog', { class: 'create-sheet', 'aria-labelledby': 'create-sheet-title' });
  document.body.append(sheet);

  // The album being made: { id (when editing), title, artist, year, kind, label, unreleased,
  //   cover: { preview, send } | null, rows: [{ title, artist, len, orig }], various,
  //   tab, q: { library, album, songs }, find, songs (MusicBrainz searches), sources (library
  //   albums its songs came from), genres, busy, reading, leaving, initial }
  let state = null;
  let els = null;

  // Escape closes this sheet only, not the album panel behind it. With work in
  // it, the first Escape (or a click outside) only warns.
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('cancel', (e) => {
    if (!state || state.leaving || !dirty()) return;
    e.preventDefault();
    state.leaving = true;
    setStatus('Press Esc again to discard what you’ve entered.');
  });
  sheet.addEventListener('click', (e) => { if (e.target === sheet && state && !dirty()) sheet.close(); });
  sheet.addEventListener('close', () => { state = null; els = null; sheet.replaceChildren(); });

  function setStatus(text) {
    if (els) els.status.textContent = text || '';
  }

  const snap = () => JSON.stringify([state.title, state.artist, state.year, state.kind, state.label, state.unreleased, state.various,
    state.rows.filter((r) => r.title.trim()).map((r) => [r.title, r.artist, r.len]), state.cover && state.cover.preview]);
  const dirty = () => snap() !== state.initial;

  /** Open the album panel once the library update that carries the album has arrived. */
  function openWhenAdded(id, tries = 30) {
    if (App.byId.has(id)) Drawer.open(id);
    else if (tries) setTimeout(() => openWhenAdded(id, tries - 1), 60);
  }

  // -------------------------------------------------------------------------
  // The cover
  // -------------------------------------------------------------------------
  function drawCover() {
    const has = Boolean(state.cover && state.cover.preview);
    fill(els.cover,
      cover({ title: state.title || '+', image: has ? state.cover.preview : '' }),
      h('span', { class: 'create-cover-label', text: has ? 'Change cover' : 'Add cover' }));
  }

  async function useCoverFile(file) {
    const s = state;
    try {
      const dataUrl = await Covers.prepare(file);
      if (state !== s) return;
      state.cover = { preview: dataUrl, send: { dataUrl } };
      drawCover();
      setStatus('');
    } catch (err) {
      if (state === s) setStatus(err.message);
    }
  }

  function useCoverUrl(url) {
    state.cover = { preview: url, send: { url } };
    drawCover();
  }

  sheet.addEventListener('paste', (e) => {
    if (!state) return;
    const got = Covers.fromTransfer(e.clipboardData);
    if (!got || !got.file) return; // text goes where the cursor is
    e.preventDefault();
    useCoverFile(got.file);
  });

  // Dropping on the sheet: a picture is the cover, music files are tracks.
  const carries = (e) => Boolean(e.dataTransfer) && [...e.dataTransfer.types].some((t) => t === 'Files' || t === 'text/uri-list');
  sheet.addEventListener('dragover', (e) => { if (state && carries(e)) { e.preventDefault(); sheet.classList.add('is-dragging'); } });
  sheet.addEventListener('dragleave', (e) => { if (e.target === sheet || !sheet.contains(e.relatedTarget)) sheet.classList.remove('is-dragging'); });
  sheet.addEventListener('drop', (e) => {
    sheet.classList.remove('is-dragging');
    if (!state || !carries(e)) return;
    e.preventDefault();
    const files = [...(e.dataTransfer.files || [])];
    const image = files.find((f) => /^image\//.test(f.type));
    const paths = files.filter((f) => !/^image\//.test(f.type)).map((f) => eclipse.files.pathOf(f)).filter(Boolean);
    if (image) useCoverFile(image);
    if (paths.length) { readFiles(() => eclipse.created.filesOpen(paths)); return; }
    if (image) return;
    const got = Covers.fromTransfer(e.dataTransfer);
    if (got && got.url) useCoverUrl(got.url); else setStatus('Drop a picture for the cover, or music files for the tracks.');
  });

  // -------------------------------------------------------------------------
  // The track list
  // -------------------------------------------------------------------------
  const blank = () => ({ title: '', artist: '', len: '', orig: '' });
  const named = () => state.rows.filter((r) => r.title.trim());

  function drawCount() {
    const rows = named();
    const total = rows.reduce((sum, r) => sum + (parseLen(r.len) || 0), 0);
    const min = Math.round(total / 60000);
    els.count.textContent = !rows.length ? 'None yet. Type them in, or add songs from the right'
      : `${plural(rows.length, 'song')}${total ? `, ${min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`}` : ''}`;
  }

  /** Redraw the rows; `focus` ({ i, field }) puts the cursor in one. */
  function drawRows(focus) {
    const { rows } = state;
    let dragFrom = -1;
    const move = (from, to) => { if (to >= 0 && to < rows.length && from !== to) rows.splice(to, 0, rows.splice(from, 1)[0]); };
    const addRow = (at) => {
      if (rows.length >= MAX_TRACKS) { setStatus(`An album holds ${MAX_TRACKS} tracks at most.`); return; }
      rows.splice(at, 0, blank());
      drawRows({ i: at });
    };
    fill(els.list, rows.map((r, i) => {
      const title = h('input', { class: 'track-title-input', value: r.title, maxlength: '300', placeholder: 'Track title', 'aria-label': `Track ${i + 1} title`, autocomplete: 'off', spellcheck: 'false' });
      title.addEventListener('input', () => { r.title = title.value; drawCount(); });
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addRow(i + 1); }
        else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          const to = i + (e.key === 'ArrowUp' ? -1 : 1);
          if (to >= 0 && to < rows.length) { move(i, to); drawRows({ i: to }); }
        } else if (e.key === 'Backspace' && !title.value && rows.length > 1) {
          e.preventDefault(); rows.splice(i, 1); drawRows({ i: Math.max(0, i - 1) });
        }
      });
      const by = state.various && h('input', { class: 'track-title-input create-by', value: r.artist, maxlength: '300', placeholder: state.artist.trim() || 'Artist', 'aria-label': `Track ${i + 1} artist`, autocomplete: 'off', spellcheck: 'false' });
      if (by) by.addEventListener('input', () => { r.artist = by.value; });
      const len = h('input', { class: 'track-len-input', value: r.len, maxlength: '8', placeholder: '0:00', inputmode: 'numeric', 'aria-label': `Track ${i + 1} length` });
      len.addEventListener('input', () => { r.len = len.value; len.classList.toggle('is-invalid', parseLen(len.value) === null); drawCount(); });
      if (parseLen(r.len) === null) len.classList.add('is-invalid');
      const li = h('li', { class: 'track track-edit' },
        h('span', { class: 'track-grip', title: 'Drag to reorder (or Alt+↑/↓)', 'aria-hidden': 'true', onpointerdown: () => { li.draggable = true; } }, '⠿'),
        h('span', { class: 'track-n', text: String(i + 1) }),
        title, by, len,
        h('button', { class: 'track-remove', 'aria-label': `Remove track ${i + 1}`, onclick: () => { rows.splice(i, 1); if (!rows.length) rows.push(blank()); drawRows({ i: Math.min(i, rows.length - 1) }); drawResults(); } }, '×'));
      li.addEventListener('dragstart', (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; li.classList.add('is-dragging'); });
      li.addEventListener('dragend', () => { li.draggable = false; li.classList.remove('is-dragging'); dragFrom = -1; });
      li.addEventListener('dragover', (e) => { if (dragFrom !== -1) { e.preventDefault(); e.stopPropagation(); li.classList.add('is-drop'); } });
      li.addEventListener('dragleave', () => li.classList.remove('is-drop'));
      li.addEventListener('drop', (e) => { if (dragFrom === -1) return; e.preventDefault(); e.stopPropagation(); move(dragFrom, i); dragFrom = -1; drawRows(); });
      return li;
    }));
    drawCount();
    if (focus) {
      const row = els.list.children[focus.i];
      const input = row && row.querySelector(`.${focus.field || 'track-title-input'}`);
      if (input) input.focus();
    }
  }

  /**
   * After songs are added: while you haven't named the artist yourself, the
   * album is by whoever its songs are by (several acts make it Various
   * Artists). A song keeps its own artist only when that isn't the album's.
   */
  function settleArtists() {
    if (state.artistAuto) {
      const whoOf = (r) => r.artist.trim() || state.artist.trim();
      const acts = new Map();
      for (const r of named()) { const who = whoOf(r); if (key(lead(who)) && !acts.has(key(lead(who)))) acts.set(key(lead(who)), lead(who)); }
      const only = acts.size === 1 ? [...acts.values()][0] : '';
      // One act: the album is theirs, under the fuller credit it already has ("A & B") when that's the same act.
      const next = acts.size > 1 ? VARIOUS : only && !sameAct(state.artist, only) ? only : state.artist;
      if (low(next) !== low(state.artist)) {
        for (const r of named()) if (!r.artist.trim()) r.artist = state.artist; // who they were by until now
        state.artist = next;
        els.artist.value = next;
      }
    }
    for (const r of state.rows) if (r.artist && sameAct(r.artist, state.artist)) r.artist = '';
    if (state.rows.some((r) => r.artist.trim()) && !state.various) { state.various = true; els.various.checked = true; }
  }

  const has = (song) => state.rows.some((r) => key(r.title) === key(song.title) && (!song.artist || sameAct(r.artist || state.artist, song.artist)));

  /** Put songs ([{ title, artist, ms }]) at the end of the list. */
  function addSongs(list, message) {
    const rows = named();
    const room = MAX_TRACKS - rows.length;
    for (const s of list.slice(0, Math.max(0, room))) rows.push({ title: String(s.title || '').trim(), artist: String(s.artist || '').trim(), len: s.ms ? clock(s.ms) : '', orig: '' });
    state.rows = rows.length ? rows : [blank()];
    settleArtists();
    drawRows();
    drawResults();
    setStatus(list.length > room ? `An album holds ${MAX_TRACKS} tracks at most; the rest were left out.` : message || '');
    els.list.scrollTop = els.list.scrollHeight;
  }

  /** Fill in the details that are still empty from where the songs came from. `edition` is a whole album being built on. */
  function fillDetails(info, edition = false) {
    if (edition && !state.kindTouched && state.kind === 'album') { state.kind = 'deluxe'; els.kind.value = 'deluxe'; }
    if (!state.title.trim() && info.title) {
      state.title = edition && state.kind === 'deluxe' ? `${info.title} (Deluxe)` : info.title;
      els.title.value = state.title;
    }
    if (!state.artist.trim() && info.artist) { state.artist = info.artist; els.artist.value = info.artist; }
    if (!state.year.trim() && info.year) { state.year = String(info.year); els.year.value = state.year; }
    if (!state.cover && info.cover) state.cover = info.cover;
    if (!state.genres.length && Array.isArray(info.genres)) state.genres = info.genres;
    drawCover();
  }

  // -------------------------------------------------------------------------
  // Where songs come from
  // -------------------------------------------------------------------------
  const IDLE = { query: '', status: 'idle', results: [], error: '' };

  /** Every song in your library, with where it is. */
  function librarySongs() {
    const out = [];
    for (const a of App.albums) {
      if (a.id === state.id) continue;
      const scores = a.trackScores || [];
      if (a.tracks.length) {
        a.tracks.forEach((t, i) => out.push({
          title: t.title, artist: t.artist || a.artist, ms: t.ms || 0, album: a.title, id: a.id, image: a.image, score: scores[i] ? scores[i].r : 0,
          text: low(`${t.title} ${t.artist || ''} ${a.artist} ${a.title}`),
        }));
      } else if (/^single/i.test(a.type || '')) {
        out.push({ title: a.title, artist: a.artist, ms: 0, album: a.title, id: a.id, image: a.image, score: 0, text: low(`${a.title} ${a.artist}`) });
      }
    }
    return out;
  }

  const pickRow = ({ image, title, sub, meta, added, onclick }) => h('button', { class: `create-pick${added ? ' is-added' : ''}`, title: added ? `${title} is on the album` : `Add ${title}`, onclick },
    cover({ title, image }, 'cover-sm'),
    h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: title }), h('span', { class: 'result-sub', text: sub })),
    meta && h('span', { class: 'create-pick-meta', text: meta }),
    h('span', { class: 'create-pick-add', 'aria-hidden': 'true', text: added ? '✓' : '+' }));
  const hint = (text) => h('p', { class: 'create-hint', text });
  const group = (text) => h('h4', { class: 'label create-group', text });

  const findAlbums = debounce(async (q) => {
    const s = state;
    if (!s) return;
    s.find = { query: q, status: 'loading', results: [], error: '' };
    drawResults();
    const res = await eclipse.albums.search(q, 'album');
    if (state !== s || s.find.query !== q) return;
    s.find = res && res.ok ? { query: q, status: 'done', results: res.results, error: '' } : { query: q, status: 'error', results: [], error: (res && res.error) || 'Search failed.' };
    drawResults();
  }, 450);

  const findSongs = debounce(async (q) => {
    const s = state;
    if (!s) return;
    s.songs = { query: q, status: 'loading', results: [], error: '' };
    drawResults();
    const res = await eclipse.created.songs(q);
    if (state !== s || s.songs.query !== q) return;
    s.songs = res && res.ok ? { query: q, status: 'done', results: res.results, error: '' } : { query: q, status: 'error', results: [], error: (res && res.error) || 'Search failed.' };
    drawResults();
  }, 450);

  /** Copy an album's songs: one in your library ({ id }) or a MusicBrainz search result. */
  async function takeAlbum(src) {
    if (state.busy) return;
    const s = state;
    const mine = src.id ? App.byId.get(src.id) : null;
    const info = mine || src;
    s.busy = true;
    setStatus(`Copying the songs of ${info.title}…`);
    const res = await eclipse.created.album(mine ? { id: mine.id } : { mbid: src.mbid });
    if (state !== s) return;
    s.busy = false;
    if (!res || !res.ok) { setStatus((res && res.error) || 'Couldn’t read that album.'); return; }
    const image = info.image || '';
    fillDetails({
      title: info.title, artist: info.artist, year: info.year, genres: mine ? [] : info.genres,
      cover: !image ? null : mine ? { preview: image, send: { from: mine.id } } : { preview: image, send: { url: image.replace(/\/front-250$/, '/front-500') } },
    }, true);
    if (mine) s.sources.add(mine.id);
    if (!res.tracks.length) { setStatus(`${info.title} has no track list to copy. Type its songs in.`); return; }
    addSongs(res.tracks.map((t) => ({ title: t.title, artist: t.artist || info.artist, ms: t.ms })), `Copied ${plural(res.tracks.length, 'song')} from ${info.title}. Add, cut and reorder as you like.`);
  }

  /** Read the music files `run` asks the main process for, and add them as tracks. */
  async function readFiles(run) {
    if (state.busy) return;
    const s = state;
    s.busy = true; s.reading = true;
    drawResults();
    setStatus('Reading your files…');
    const res = await run();
    if (state !== s) return;
    s.busy = false; s.reading = false;
    if (!res || !res.ok) { setStatus(res && res.cancelled ? '' : (res && res.error) || 'Couldn’t read those files.'); drawResults(); return; }
    fillDetails({ title: res.album, artist: res.artist, year: res.year, cover: res.art ? { preview: res.art, send: { dataUrl: res.art } } : null });
    addSongs(res.tracks, `Added ${plural(res.tracks.length, 'song')} from your files.${res.capped ? ' Eclipse reads 400 files at a time.' : ''}`);
  }

  function libraryResults() {
    const words = low(state.q.library).split(/\s+/).filter(Boolean);
    if (!state.index) state.index = librarySongs();
    const artist = low(state.artist) === low(VARIOUS) ? '' : state.artist.trim();
    let list = [];
    if (words.length) list = state.index.filter((s) => words.every((w) => s.text.includes(w)));
    else if (artist) list = state.index.filter((s) => sameAct(s.artist, artist) || key(s.artist).includes(key(artist)));
    if (!list.length) {
      return [hint(words.length ? 'No song in your library matches that.'
        : !state.index.length ? 'Your library has no songs yet. Type the tracks in, or use the other tabs.'
          : artist ? `Nothing by ${artist} in your library yet. Search for any song, artist or album you have.`
            : 'Search for a song, an artist or an album you have. Its songs show up here to add.')];
    }
    const add = (s) => {
      if (has(s)) return;
      state.sources.add(s.id);
      addSongs([s], `Added ${s.title}.`);
    };
    return [
      !words.length && group(`By ${artist}`),
      list.slice(0, SHOWN).map((s) => pickRow({
        image: s.image, title: s.title, added: has(s), onclick: () => add(s),
        sub: [s.artist, s.album !== s.title && s.album].filter(Boolean).join(', '), meta: s.score ? `${s.score}/10` : '',
      })),
      list.length > SHOWN && hint(`${(list.length - SHOWN).toLocaleString()} more. Keep typing to narrow it down.`)];
  }

  function albumResults() {
    const q = state.q.album.trim();
    const words = low(q).split(/\s+/).filter(Boolean);
    const artist = state.artist.trim();
    const text = (a) => low(`${a.title} ${a.artist}`);
    const others = App.albums.filter((a) => a.id !== state.id);
    const mine = (words.length ? others.filter((a) => words.every((w) => text(a).includes(w)))
      : artist && low(artist) !== low(VARIOUS) ? others.filter((a) => sameAct(a.artist, artist)) : [])
      .sort((a, b) => b.tracks.length - a.tracks.length).slice(0, words.length ? 8 : 30);
    const row = (a, fromLibrary) => pickRow({
      image: a.image, title: a.title, onclick: () => takeAlbum(a),
      sub: [a.artist, a.year, a.type && a.type !== 'Album' && a.type.replace(/\s*·\s*/g, ', ')].filter(Boolean).join(', '),
      meta: fromLibrary && a.tracks.length ? plural(a.tracks.length, 'song') : '',
    });
    const parts = [];
    if (mine.length) parts.push(group('In your library'), mine.map((a) => row(a, true)));
    if (q.length >= 2) {
      parts.push(group('On MusicBrainz'));
      const f = state.find;
      if (f.query !== q || f.status === 'loading') parts.push(hint('Searching…'));
      else if (f.status === 'error') parts.push(hint(f.error));
      else if (!f.results.length) parts.push(hint(`No albums found for “${q}”. Try the artist’s name too.`));
      else parts.push(f.results.map((r) => row(r, false)));
    } else if (!mine.length) {
      parts.push(hint(artist && low(artist) !== low(VARIOUS) ? `Nothing by ${artist} in your library. Search for any album to copy its songs.` : 'Search for an album. Its songs are copied here, for you to add to, cut and reorder.'));
    }
    return parts;
  }

  function songResults() {
    const q = state.q.songs.trim();
    const f = state.songs;
    if (q.length < 2) return [hint('Search for a song by name. Its length comes with it.')];
    if (f.query !== q || f.status === 'loading') return [hint('Searching…')];
    if (f.status === 'error') return [hint(f.error)];
    if (!f.results.length) return [hint(`No songs found for “${q}”. Check the spelling, or type the track in by hand.`)];
    return f.results.map((s) => pickRow({
      image: '', title: s.title, added: has(s), onclick: () => { if (!has(s)) addSongs([s], `Added ${s.title}.`); },
      sub: [s.artist, s.album, s.year].filter(Boolean).join(', '), meta: s.ms ? clock(s.ms) : '',
    }));
  }

  function filesPanel() {
    if (state.reading) return [hint('Reading your files…')];
    return [h('div', { class: 'cover-drop create-drop' },
      h('svg', { viewBox: '0 0 24 24', width: '26', height: '26', 'aria-hidden': 'true' },
        h('path', { fill: 'currentColor', d: 'M19 3a1 1 0 0 1 1 1v11.5a3.5 3.5 0 1 1-2-3.16V7.3l-8 1.72v8.48a3.5 3.5 0 1 1-2-3.16V6.5a1 1 0 0 1 .79-.98l10-2.15A1 1 0 0 1 19 3Z' })),
      h('p', { class: 'cover-drop-title', text: TOUCH.matches ? 'Choose music files' : 'Drop music files here' }),
      !TOUCH.matches && h('p', { class: 'muted', text: 'or anywhere on this sheet. A picture dropped here becomes the cover.' }),
      h('div', { class: 'files-choose' },
        h('button', { class: 'button button-primary', onclick: () => readFiles(() => eclipse.created.files('files')) }, 'Choose files…'),
        !TOUCH.matches && h('button', { class: 'button', onclick: () => readFiles(() => eclipse.created.files('folder')) }, 'Choose a folder…'))),
    hint('Only the names, lengths and cover are taken. The files stay where they are.')];
  }

  /** Redraw what the open tab found, leaving its search box alone. */
  function drawResults() {
    if (!els) return;
    const parts = { library: libraryResults, album: albumResults, songs: songResults, files: filesPanel }[state.tab]();
    fill(els.results, parts.flat(2));
  }

  function drawPanel() {
    const tab = TABS.find((t) => t[0] === state.tab);
    for (const b of els.tabs.children) { const on = b.dataset.tab === state.tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
    let input = null;
    if (state.tab !== 'files') {
      const holder = { library: 'Search your library', album: 'Search albums', songs: 'Song and artist' }[state.tab];
      input = h('input', { class: 'text-input', type: 'search', value: state.q[state.tab], placeholder: holder, 'aria-label': holder, maxlength: '200', autocomplete: 'off', spellcheck: 'false' });
      const which = state.tab;
      input.addEventListener('input', () => {
        state.q[which] = input.value;
        const q = input.value.trim();
        if (which === 'album') { if (q.length >= 2) findAlbums(q); else findAlbums.cancel(); }
        if (which === 'songs') { if (q.length >= 2) findSongs(q); else findSongs.cancel(); }
        drawResults();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const q = input.value.trim();
        if (which === 'album' && q.length >= 2) findAlbums.flush(q);
        if (which === 'songs' && q.length >= 2) findSongs.flush(q);
      });
    }
    fill(els.panel, h('p', { class: 'create-tab-note', text: tab[2] }), input, els.results);
    drawResults();
    return input;
  }

  // -------------------------------------------------------------------------
  // The sheet
  // -------------------------------------------------------------------------
  function drawFoot() {
    els.go.disabled = state.busy;
    els.go.textContent = state.id ? 'Save changes' : 'Create album';
  }

  function build() {
    const editing = Boolean(state.id);
    const field = (label, control) => h('label', { class: 'share-field' }, h('span', { class: 'label', text: label }), control);

    const title = h('input', { class: 'text-input create-title', value: state.title, maxlength: '300', placeholder: 'Album title', autocomplete: 'off', spellcheck: 'false' });
    title.addEventListener('input', () => { state.title = title.value; if (!(state.cover && state.cover.preview)) drawCover(); });
    const artist = h('input', { class: 'text-input', value: state.artist, maxlength: '300', placeholder: 'Artist', autocomplete: 'off', spellcheck: 'false' });
    artist.addEventListener('input', () => { state.artist = artist.value; state.artistAuto = !artist.value.trim(); if (!state.q[state.tab]) drawResults(); });
    artist.addEventListener('change', () => { if (state.various) drawRows(); });
    const year = h('input', { class: 'text-input create-year', value: state.year, maxlength: '4', placeholder: 'Year', inputmode: 'numeric', 'aria-label': 'Year', autocomplete: 'off' });
    year.addEventListener('input', () => { state.year = year.value; });

    const label = h('input', { class: 'text-input create-label', value: state.label, maxlength: '40', placeholder: 'What is it? Bootleg, Session…', 'aria-label': 'What kind of album it is', autocomplete: 'off', hidden: state.kind !== 'other' });
    label.addEventListener('input', () => { state.label = label.value; });
    const kind = h('select', { class: 'select', 'aria-label': 'Kind' }, KINDS.map(([k, text]) => h('option', { value: k, selected: k === state.kind, text })));
    kind.addEventListener('change', () => {
      state.kind = kind.value;
      state.kindTouched = true;
      label.hidden = state.kind !== 'other';
      if (!label.hidden) label.focus();
    });
    const out = h('input', { type: 'checkbox', checked: state.unreleased });
    out.addEventListener('change', () => { state.unreleased = out.checked; });

    const coverInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', hidden: true });
    coverInput.addEventListener('change', () => { if (coverInput.files[0]) useCoverFile(coverInput.files[0]); coverInput.value = ''; });
    const coverBtn = h('button', { class: 'create-cover', title: 'Choose a picture, or drop or paste one', 'aria-label': 'Cover', onclick: () => coverInput.click() });

    const various = h('input', { type: 'checkbox', checked: state.various });
    various.addEventListener('change', () => {
      state.various = various.checked;
      if (!state.various) for (const r of state.rows) r.artist = ''; // every song is the album artist's again
      drawRows();
    });

    const list = h('ol', { class: 'tracks tracks-editing create-list' });
    const count = h('span', { class: 'label-note' });
    const tabs = h('div', { class: 'seg create-tabs', role: 'tablist', 'aria-label': 'Add songs from' },
      TABS.map(([k, text]) => h('button', { class: 'seg-item', role: 'tab', 'data-tab': k, onclick: () => { state.tab = k; const input = drawPanel(); if (input) input.focus(); } }, text)));
    tabs.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = TABS.findIndex((t) => t[0] === state.tab);
      state.tab = TABS[(i + step + TABS.length) % TABS.length][0];
      drawPanel();
      tabs.querySelector('[aria-selected="true"]').focus();
    });
    const panel = h('div', { class: 'create-panel', role: 'tabpanel' });
    const results = h('div', { class: 'create-results' });
    const status = h('p', { class: 'cover-status', role: 'status', 'aria-live': 'polite' });
    const go = h('button', { class: 'button button-primary', onclick: submit });

    els = { title, artist, year, kind, label, cover: coverBtn, various, list, count, tabs, panel, results, status, go };

    sheet.replaceChildren(
      h('div', { class: 'share-top' },
        h('h2', { class: 'share-title', id: 'create-sheet-title', text: editing ? 'Edit album' : 'Create an album' }),
        h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() },
          h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
            h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })))),
      h('div', { class: 'create-body' },
        h('div', { class: 'create-main' },
          h('div', { class: 'create-head' },
            coverBtn, coverInput,
            h('div', { class: 'create-fields' },
              field('Title', title),
              field('Artist', artist),
              h('div', { class: 'create-row' },
                kind, label, year,
                h('label', { class: 'create-check', title: 'It’s marked Unreleased until it comes out' }, out, 'Not out yet')))),
          h('div', { class: 'create-tracks-head' },
            h('h3', { class: 'label' }, 'Tracks', count),
            h('label', { class: 'create-check', title: 'Give each song its own artist, for a compilation' }, various, 'Songs by different artists')),
          list,
          h('button', { class: 'button button-quiet tracks-more', onclick: () => { state.rows.push(blank()); drawRows({ i: state.rows.length - 1 }); els.list.scrollTop = els.list.scrollHeight; } }, '+ Add track')),
        h('div', { class: 'create-side' },
          h('h3', { class: 'label', text: 'Add songs from' }),
          tabs, panel)),
      h('div', { class: 'create-foot' },
        status,
        h('button', { class: 'button', onclick: () => sheet.close() }, 'Cancel'),
        go));
    drawCover();
    drawRows();
    drawPanel();
    drawFoot();
  }

  async function submit() {
    if (!state || state.busy) return;
    const s = state;
    const title = s.title.trim();
    const artist = s.artist.trim() || (s.various && named().some((r) => r.artist.trim()) ? VARIOUS : '');
    if (!title) { setStatus('Give the album a title.'); els.title.focus(); return; }
    if (!artist) { setStatus('Say who it’s by.'); els.artist.focus(); return; }
    if (s.year.trim() && !/^[12]\d{3}$/.test(s.year.trim())) { setStatus('Write the year as four digits, or leave it out.'); els.year.focus(); return; }
    if (s.kind === 'other' && !s.label.trim()) { setStatus('Say what kind of album it is, or pick one from the list.'); els.label.focus(); return; }
    const rows = named();
    const bad = rows.find((r) => parseLen(r.len) === null);
    if (bad) { setStatus('Write lengths as 3:45.'); drawRows({ i: s.rows.indexOf(bad), field: 'track-len-input' }); return; }
    const album = {
      title, artist, year: s.year.trim(), type: writeType(s),
      tracks: rows.map((r) => ({ title: r.title.trim(), ms: parseLen(r.len), artist: s.various ? r.artist.trim() : '', from: r.orig })),
      sources: [...s.sources], genres: s.genres,
      ...(s.cover && s.cover.send ? { cover: s.cover.send } : {}),
    };
    s.busy = true;
    drawFoot();
    setStatus(s.id ? 'Saving…' : 'Creating…');
    const res = s.id ? await eclipse.created.update(s.id, album) : await eclipse.created.create(album);
    if (state !== s) return;
    s.busy = false;
    if (!res || !res.ok) { setStatus((res && res.error) || 'That didn’t work.'); drawFoot(); return; }
    sheet.close();
    toast(res.existing ? `You’ve already created ${title}` : res.note || (s.id ? `Saved ${title}` : `Created ${title}`));
    openWhenAdded(res.id);
  }

  /**
   * Open the sheet. With nothing, a new album. `edit` is the id of an album you
   * created, to change; `from` the id of a library album to build an edition on.
   */
  function open({ edit = '', from = '' } = {}) {
    const a = edit ? App.byId.get(edit) : null;
    if (edit && !is(a)) return;
    const t = a ? readType(a.type) : { kind: 'album', label: '', unreleased: false };
    state = {
      id: a ? a.id : '',
      title: a ? a.title : '', artist: a ? a.artist : '', year: a && a.year ? String(a.year) : '',
      kind: t.kind, label: t.label, unreleased: t.unreleased, kindTouched: Boolean(a), artistAuto: !a,
      cover: a && a.image ? { preview: a.image, send: null } : null,
      rows: a ? a.tracks.map((x) => ({ title: x.title, artist: x.artist || '', len: x.ms ? clock(x.ms) : '', orig: x.title })) : [],
      various: Boolean(a) && a.tracks.some((x) => x.artist),
      tab: from ? 'album' : 'library', q: { library: '', album: '', songs: '' }, find: IDLE, songs: IDLE,
      sources: new Set(), genres: [], index: null, busy: false, reading: false, leaving: false, initial: '',
    };
    if (!state.rows.length) state.rows.push(blank());
    build();
    state.initial = snap();
    if (!sheet.open) sheet.showModal();
    els.title.focus();
    if (from && App.byId.has(from)) takeAlbum({ id: from });
  }

  return { open, is, unreleased, mark, readType };
})();
