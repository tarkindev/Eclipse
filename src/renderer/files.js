'use strict';

/* global eclipse, App, Drawer, h, cover, toast, TOUCH */
/* exported MusicFiles */

// Music files from your computer: choose them (or a folder), or drop them
// anywhere on the window. Eclipse reads each file's tags, puts files that
// share an album together, and looks everything up. This sheet then shows
// what each would be added as, to check before anything goes in: the real
// release when the music is out, an unreleased single for a song that isn't,
// or the album as your files name it. Only names and covers are taken; the
// files stay where they are.
const MusicFiles = (() => {
  const sheet = h('dialog', { class: 'files-sheet', 'aria-labelledby': 'files-sheet-title' });
  const veil = h('div', { class: 'music-drop', 'aria-hidden': 'true' }, h('p', { text: 'Drop to add to your library' }));
  document.body.append(sheet, veil);

  // { stage: 'choose' | 'reading' | 'review' | 'adding', error, batch, files, capped,
  //   items: Map<id, item>, picks: Map<id, { on, pick }>, editing: id }
  let state = null;
  const rows = new Map();

  // Escape closes the sheet only, not the album panel behind it.
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', () => {
    if (state && state.batch) eclipse.files.close(state.batch);
    state = null;
    rows.clear();
    sheet.replaceChildren();
  });

  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const named = (item) => Boolean(item.title && item.artist);
  const chosen = (item) => item.choices[(state.picks.get(item.id) || {}).pick || 0] || null;

  /** Open the album panel once the library update that carries the new entry has arrived. */
  function openWhenAdded(id, tries = 30) {
    if (App.byId.has(id)) Drawer.open(id);
    else if (tries) setTimeout(() => openWhenAdded(id, tries - 1), 60);
  }

  function choiceLabel(c, item) {
    const mine = c.mine ? ' (in your library)' : '';
    if (c.role === 'unreleased') return `Unreleased single${mine}`;
    if (c.role === 'files') return `As your files name it${mine}`;
    if (item.kind === 'album') return `Its release on MusicBrainz${mine}`;
    return c.role === 'single' ? `Its single${mine}` : `Its album, ${c.title}${mine}`;
  }

  function top(title) {
    return h('div', { class: 'share-top' },
      h('h2', { class: 'share-title', id: 'files-sheet-title', text: title }),
      h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() },
        h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
          h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }))));
  }

  // -------------------------------------------------------------------------
  // Choosing
  // -------------------------------------------------------------------------
  function renderChoose() {
    sheet.replaceChildren(
      top('Add music files'),
      h('div', { class: 'cover-drop' },
        h('svg', { viewBox: '0 0 24 24', width: '28', height: '28', 'aria-hidden': 'true' },
          h('path', { fill: 'currentColor', d: 'M19 3a1 1 0 0 1 1 1v11.5a3.5 3.5 0 1 1-2-3.16V7.3l-8 1.72v8.48a3.5 3.5 0 1 1-2-3.16V6.5a1 1 0 0 1 .79-.98l10-2.15A1 1 0 0 1 19 3Z' })),
        h('p', { class: 'cover-drop-title', text: TOUCH.matches ? 'Choose music files' : 'Drop music files or a folder here' }),
        h('p', { class: 'muted', text: 'MP3, FLAC, M4A, Ogg, Opus, WAV, AIFF and WMA work.' }),
        h('div', { class: 'files-choose' },
          h('button', { class: 'button button-primary', onclick: () => load(() => eclipse.files.choose('files')) }, 'Choose files…'),
          !TOUCH.matches && h('button', { class: 'button', onclick: () => load(() => eclipse.files.choose('folder')) }, 'Choose a folder…'))),
      h('p', { class: 'cover-status', role: 'status', 'aria-live': 'polite', text: state.error || '' }),
      h('p', { class: 'share-hint', text: 'Eclipse reads the song, artist, album and cover from each file and looks it up. Music that’s out is added as its real release; a song that isn’t becomes an unreleased single. The files stay where they are.' }));
  }

  function renderReading() {
    sheet.replaceChildren(
      top('Add music files'),
      h('p', { class: 'files-reading muted', role: 'status', text: 'Reading your files…' }));
  }

  // -------------------------------------------------------------------------
  // Reviewing
  // -------------------------------------------------------------------------
  /** Look an item up again, under new names or the same ones. */
  async function relook(item, names) {
    const { batch } = state;
    state.items.set(item.id, { ...item, ...names, status: 'looking', failed: false, choices: [] });
    state.picks.set(item.id, { on: true, pick: 0 });
    drawRow(item.id);
    drawFoot();
    const res = await eclipse.files.rename(batch, item.id, names);
    if (state && state.batch === batch && res && res.ok) take(res.item);
  }

  function editRow(item) {
    const title = h('input', { class: 'text-input', value: item.title, maxlength: '300', placeholder: item.kind === 'album' ? 'Album title' : 'Song title', 'aria-label': item.kind === 'album' ? 'Album title' : 'Song title', autocomplete: 'off', spellcheck: 'false' });
    const artist = h('input', { class: 'text-input', value: item.artist, maxlength: '300', placeholder: 'Artist', 'aria-label': 'Artist', autocomplete: 'off', spellcheck: 'false' });
    const save = () => {
      const names = { title: title.value.trim(), artist: artist.value.trim() };
      if (!names.title) { title.focus(); return; }
      if (!names.artist) { artist.focus(); return; }
      state.editing = '';
      relook(item, names);
    };
    const cancel = () => { state.editing = ''; drawRow(item.id).querySelector('.file-rename').focus(); };
    for (const input of [title, artist]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      });
    }
    return h('li', { class: 'file-row is-editing' },
      h('div', { class: 'file-edit' }, title, artist),
      h('div', { class: 'file-edit-actions' },
        h('button', { class: 'button button-sm', onclick: cancel }, 'Cancel'),
        h('button', { class: 'button button-sm button-primary', onclick: save }, 'Look up')));
  }

  function buildRow(item) {
    if (state.editing === item.id) return editRow(item);
    const pick = state.picks.get(item.id);
    const c = chosen(item);
    const looking = item.status !== 'done';
    const ok = named(item);
    const box = h('input', { type: 'checkbox', checked: pick.on && ok, disabled: !ok || state.stage === 'adding', 'aria-label': `Add ${item.title || item.file}` });
    box.addEventListener('change', () => { pick.on = box.checked; drawFoot(); });

    const shown = !looking && c ? c : { title: item.title, artist: item.artist };
    const type = !looking && c && c.type ? c.type.replace(/\s*·\s*/g, ', ') : '';
    const sub = !ok ? `Needs ${item.title ? 'an artist' : 'a title'} before it can be added`
      : [shown.artist, !looking && c && c.year, type].filter(Boolean).join(', ');
    const from = item.kind === 'album' ? plural(item.count, 'file') : item.file;
    const failed = !looking && item.failed;

    let what;
    if (!ok) what = null;
    else if (looking) what = h('span', { class: 'file-what muted', text: 'Looking it up…' });
    else if (failed) what = h('button', { class: 'button button-sm file-what', disabled: state.stage === 'adding', onclick: () => relook(item, { title: item.title, artist: item.artist }) }, 'Try again');
    else if (item.choices.length > 1) {
      what = h('select', { class: 'select file-what', 'aria-label': `Add ${item.title} as`, disabled: state.stage === 'adding' },
        item.choices.map((x, i) => h('option', { value: String(i), selected: i === pick.pick, text: choiceLabel(x, item) })));
      what.addEventListener('change', () => { pick.pick = Number(what.value) || 0; drawRow(item.id).querySelector('select').focus(); });
    } else what = h('span', { class: 'file-what muted', text: c ? choiceLabel(c, item) : '' });

    return h('li', { class: 'file-row' },
      box,
      cover({ title: shown.title || item.file, image: (!looking && c && c.image) || item.thumb }, 'cover-sm'),
      h('span', { class: 'result-text' },
        h('span', { class: 'result-title', text: shown.title || item.file }),
        h('span', { class: 'result-sub', text: sub }),
        h('span', { class: failed ? 'file-from is-note' : 'file-from', text: failed ? 'MusicBrainz didn’t answer, so Eclipse can’t tell whether this is out. Try again, or add it as your files name it.' : from })),
      what,
      h('button', { class: 'icon-button file-rename', title: 'Fix the names', 'aria-label': `Fix the names of ${item.title || item.file}`, disabled: state.stage === 'adding', onclick: () => { const was = state.editing; state.editing = item.id; if (was && was !== item.id) drawRow(was); drawRow(item.id).querySelector('input').select(); } },
        h('svg', { viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' },
          h('path', { fill: 'currentColor', d: 'M16.7 3.3a2.4 2.4 0 0 1 3.4 0l.6.6a2.4 2.4 0 0 1 0 3.4L9.1 18.9a1 1 0 0 1-.46.26l-4.4 1.1a1 1 0 0 1-1.2-1.2l1.1-4.4a1 1 0 0 1 .26-.46L16.7 3.3Zm2 1.4a.4.4 0 0 0-.58 0L16.6 6.2l1.2 1.2 1.5-1.5a.4.4 0 0 0 0-.58l-.6-.62ZM16.4 8.8l-1.2-1.2-9.2 9.2-.6 2.4 2.4-.6 8.6-9.8Z' }))));
  }

  /** (Re)draw one row in place. Returns its element. */
  function drawRow(id) {
    const item = state.items.get(id);
    const li = buildRow(item);
    const old = rows.get(id);
    if (old && old.isConnected) old.replaceWith(li);
    rows.set(id, li);
    return li;
  }

  function ready() {
    const on = [...state.items.values()].filter((i) => named(i) && state.picks.get(i.id).on);
    return { on, waiting: on.filter((i) => i.status !== 'done').length };
  }

  function drawFoot() {
    const foot = sheet.querySelector('.files-foot');
    if (!foot) return;
    const { on, waiting } = ready();
    const left = [...state.items.values()].filter((i) => i.status !== 'done').length;
    const adding = state.stage === 'adding';
    const status = state.error || (adding ? 'Adding…' : left ? `Looking them up on MusicBrainz, ${left.toLocaleString()} to go…` : '');
    foot.replaceChildren(
      h('p', { class: 'cover-status', role: 'status', 'aria-live': 'polite', text: status }),
      h('button', { class: 'button', onclick: () => sheet.close() }, 'Cancel'),
      h('button', { class: 'button button-primary', disabled: adding || !on.length || waiting > 0, onclick: add }, on.length ? `Add ${on.length.toLocaleString()}` : 'Add'));
  }

  function renderReview() {
    const items = [...state.items.values()];
    const albums = items.filter((i) => i.kind === 'album').length;
    const songs = items.length - albums;
    const parts = [albums && plural(albums, 'album'), songs && plural(songs, 'song')].filter(Boolean).join(' and ');
    rows.clear();
    sheet.replaceChildren(
      top('Add music files'),
      h('p', { class: 'muted', text: `${plural(state.files, 'file')}: ${parts}.${state.capped ? ' That’s as many as Eclipse reads at once; add the rest after these.' : ''} Check what each will be added as, and fix any names Eclipse read wrong.` }),
      h('ul', { class: 'files-list' }, items.map((i) => drawRow(i.id))),
      h('div', { class: 'files-foot' }));
    drawFoot();
  }

  function render() {
    if (!state) return;
    if (state.stage === 'choose') renderChoose();
    else if (state.stage === 'reading') renderReading();
    else renderReview();
  }

  /** An item's cover arrived or its lookup finished. */
  function take(item) {
    const before = state.items.get(item.id);
    if (!before) return;
    state.items.set(item.id, item);
    const pick = state.picks.get(item.id);
    if (before.status !== 'done' || pick.pick >= item.choices.length) pick.pick = 0;
    // Not looked up after all: left out unless you tick it.
    if (before.status !== 'done' && item.status === 'done' && item.failed) pick.on = false;
    if (state.editing !== item.id) drawRow(item.id);
    drawFoot();
  }
  eclipse.files.onItem(({ batch, item }) => { if (state && state.batch === batch && state.stage === 'review') take(item); });

  /** Read the files `run` asks the main process for, then show them. */
  async function load(run) {
    const mine = { stage: 'reading', error: '' };
    state = mine;
    render();
    if (!sheet.open) sheet.showModal();
    const res = await run();
    if (state !== mine) { if (res && res.ok) eclipse.files.close(res.batch); return; } // closed meanwhile
    if (!res || !res.ok) {
      state = { stage: 'choose', error: res && res.cancelled ? '' : (res && res.error) || 'Couldn’t read those files.' };
      render();
      return;
    }
    state = {
      stage: 'review', error: '', batch: res.batch, files: res.files, capped: res.capped, editing: '',
      items: new Map(res.items.map((i) => [i.id, i])),
      picks: new Map(res.items.map((i) => [i.id, { on: true, pick: 0 }])),
    };
    render();
  }

  async function add() {
    const { on, waiting } = ready();
    if (state.stage !== 'review' || !on.length || waiting) return;
    const picks = on.map((i) => ({ id: i.id, pick: state.picks.get(i.id).pick }));
    const first = chosen(on[0]);
    const { batch } = state;
    state.stage = 'adding';
    state.error = '';
    state.editing = '';
    for (const id of state.items.keys()) drawRow(id);
    drawFoot();
    const res = await eclipse.files.add(batch, picks);
    if (!state || state.batch !== batch) return;
    if (!res || !res.ok) {
      state.stage = 'review';
      state.error = (res && res.error) || 'Couldn’t add those.';
      for (const id of state.items.keys()) drawRow(id);
      drawFoot();
      return;
    }
    state.batch = null; // the main process has let go of it
    sheet.close();
    const one = res.ids.length === 1;
    if (!res.added) toast(one ? `${first.title} is already in your library` : 'Those are already in your library');
    else toast(one ? `Added ${first.title}` : `Added ${res.added.toLocaleString()} to your library`);
    if (one) openWhenAdded(res.ids[0]);
    else if (res.ids.length) App.show('library');
  }

  function open() {
    state = { stage: 'choose', error: '' };
    render();
    if (!sheet.open) sheet.showModal();
  }

  // -------------------------------------------------------------------------
  // Dropping files anywhere on the window
  // -------------------------------------------------------------------------
  const carriesFiles = (e) => Boolean(e.dataTransfer) && [...e.dataTransfer.types].includes('Files');
  // Pictures are for covers, which have their own places to drop them.
  const onlyImages = (e) => { const items = [...(e.dataTransfer.items || [])].filter((i) => i.kind === 'file'); return items.length > 0 && items.every((i) => /^image\//.test(i.type)); };
  // Another sheet is up, or files are already being looked at.
  const busy = () => { const up = document.querySelector('dialog[open]'); return Boolean(up && up !== sheet) || Boolean(state && state.stage !== 'choose'); };
  const dragging = (on) => { veil.classList.toggle('is-visible', on && !sheet.open); sheet.classList.toggle('is-dragging', on); };

  document.addEventListener('dragover', (e) => {
    if (e.defaultPrevented || !carriesFiles(e) || onlyImages(e) || busy()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dragging(true);
  });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) dragging(false); });
  document.addEventListener('drop', (e) => {
    dragging(false);
    if (e.defaultPrevented || !carriesFiles(e) || onlyImages(e) || busy()) return;
    e.preventDefault();
    const paths = [...e.dataTransfer.files].map((f) => eclipse.files.pathOf(f)).filter(Boolean);
    if (paths.length) load(() => eclipse.files.open(paths));
  });

  return { open };
})();
