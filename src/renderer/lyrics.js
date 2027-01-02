'use strict';

/* global eclipse, App, LyricStage, Playback, Orbits, h, $, fill, toast, TOUCH */
/* exported Lyrics */

// A song's lyrics over the whole space, from any section, with the player strip
// kept underneath. They follow the song when they're timed, drawn around its
// record (lyricstage.js); clicking a line jumps there when Eclipse is the one
// playing. Words that can't be followed are a page beside the record. From here
// you can also pick another version, write or paste your own, and time them by
// tapping along. Where they're found is in src/core/lyrics.js; what you write is
// kept on this device.
const Lyrics = (() => {
  const el = $('lyrics');
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');
  const button = $('btn-lyrics');
  const TAP_BACK = 2500;   // undoing a tap rewinds to this long before it

  let media = { status: 'loading' };
  let artwork = '';        // what the player itself sent for the song
  let open = false;
  let fixed = null;        // a library song you opened, { id, track }; null follows whatever is playing
  let song = null;         // the song shown: what the main process is asked about
  let answer = null;       // what it said; null while it's looking
  let mode = 'read';       // read | versions | edit | tap
  let versions = null;     // every version of the song, once asked for
  let draft = null;        // words you were writing when the viewer closed: { of, text }
  let tap = null;          // tapping along: { lines, times }
  let asked = 0;
  let lastFocus = null;
  let inerted = [];

  let rows = [];           // the lines on the page, by their number; while they're followed they're there for the keyboard and screen readers
  let at = -1;             // the one being sung; -1 before the first
  let drawn = '';          // what the page was last put up for

  // ------------------------------------------------------------ the song
  const active = () => media.status === 'active' && !Playback.waiting(media);
  const keyOf = (s) => (s ? [s.title, s.artist, s.album, s.id, s.track].join('\n') : '');

  function playing() {
    if (!active() || !media.title) return null;
    const a = App.albumOf(media);
    const track = a ? Orbits.songAt(Orbits.songs(a), a, media) : -1;
    return { title: media.title, artist: media.artist || (a && a.artist) || '', album: media.album || '', ms: media.durationMs || 0, id: track >= 0 ? a.id : '', track };
  }

  function wanted() {
    if (!fixed) return playing();
    const a = App.byId.get(fixed.id); const t = a && a.tracks[fixed.track];
    return t ? { title: t.title, artist: t.artist || a.artist, album: a.title, ms: t.ms || 0, id: a.id, track: fixed.track } : null;
  }

  /** The song shown is the one playing, so its lines can follow it. */
  function live() {
    const now = song && playing();
    return Boolean(now && !media.ad && (song.id ? now.id === song.id && now.track === song.track : keyOf(now) === keyOf(song)));
  }
  const canSeek = () => live() && media.internal && media.canSeek;
  const shown = () => (answer && answer.ok && answer.shown) || null;
  const timed = () => { const v = shown(); return Boolean(v && v.timed && v.fits); };
  const followed = () => mode === 'read' && timed() && live();

  function position() {
    const moved = media.playing ? Math.max(0, Date.now() - (media.receivedAt || Date.now())) : 0;
    const pos = (media.positionMs || 0) + moved;
    return media.durationMs ? Math.min(media.durationMs, pos) : pos;
  }

  // ------------------------------------------------------------ the page
  const ICONS = { close: 'M6 6l12 12M18 6L6 18' };
  const titleEl = h('h2', { class: 'ly-title' });
  const artistEl = h('p', { class: 'ly-artist' });
  const toolsEl = h('div', { class: 'ly-tools' });
  const bodyEl = h('div', { class: 'ly-body' });
  const backBtn = h('button', { class: 'button ly-back', hidden: true, onclick: () => follow() }, 'Back to the song');
  const closeBtn = h('button', { class: 'icon-button ly-close', 'aria-label': 'Close lyrics', onclick: () => close() },
    h('svg', { viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' }, h('path', { d: ICONS.close, stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })));
  fill(el,
    LyricStage.canvas,
    h('div', { class: 'ly-page' }, h('div', { class: 'ly-song' }, titleEl, artistEl), bodyEl),
    backBtn, toolsEl, closeBtn);

  function drawSong() {
    const a = song && song.id ? App.byId.get(song.id) : live() ? App.albumOf(media) : null;
    LyricStage.cover((live() && artwork) || (a && a.image) || '');
    titleEl.textContent = song ? song.title : '';
    titleEl.title = titleEl.textContent;
    artistEl.textContent = song ? song.artist : '';
  }

  const NONE = [];
  /** How it's laid out: the title alone while it looks, the words around the record while they're followed, or a page beside it. */
  function lay() {
    const view = followed() ? 'follow' : mode === 'read' && song && !answer ? 'wait' : 'beside';
    el.dataset.view = view;
    LyricStage.connect({ seek: canSeek() ? go : null });
    LyricStage.set({ key: keyOf(song), title: song ? song.title : '', artist: song ? song.artist : '', lines: view === 'follow' ? shown().lines : NONE, length: ((live() && media.durationMs) || (song && song.ms) || 0) / 1000 }, view);
    stir();
  }

  // The buttons go while you listen, and come back when you move.
  let idle = null;
  function stir() {
    el.classList.remove('is-listening'); clearTimeout(idle);
    if (open && el.dataset.view === 'follow' && media.playing) idle = setTimeout(() => el.classList.add('is-listening'), TOUCH.matches ? 4000 : 2600);
  }
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'focusin']) el.addEventListener(type, stir);

  const seconds = (ms) => `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${(Math.abs(ms) / 1000).toFixed(1)} s`;

  /** Beside the words: where they're from, and what you can do with them. */
  function drawTools() {
    const v = shown();
    if (mode !== 'read' || !v) { fill(toolsEl, mode === 'read' && song && !answer && h('p', { class: 'ly-from ly-wait', role: 'status', text: 'Looking for the words' })); return; }
    const words = v.worded && v.fits ? 'timed word by word' : timed() ? 'timed' : 'not timed';
    const act = (text, fn) => h('button', { class: 'link', onclick: fn }, text);
    fill(toolsEl,
      h('p', { class: 'ly-from', text: `${v.name}, ${words}${v.timed && !v.fits ? '. Its timings are for another recording, so it doesn’t follow this one.' : ''}` }),
      timed() && h('div', { class: 'ly-nudge', role: 'group', 'aria-label': 'Move the timings' },
        act('Earlier', () => nudge(-250)),
        h('span', { class: 'num', 'aria-live': 'polite', text: seconds(answer.shift) }),
        act('Later', () => nudge(250))),
      h('div', { class: 'ly-acts' },
        act('Other versions', showVersions),
        act('Edit', startEdit),
        act(timed() ? 'Time them again' : 'Time them', startTap)));
  }

  const say = (title, text, ...actions) => h('div', { class: 'ly-say' },
    h('h3', { text: title }), text && h('p', { text }), actions.some(Boolean) && h('div', { class: 'ly-row' }, ...actions));
  const does = (text, fn, main) => h('button', { class: `button${main ? ' button-primary' : ''}`, onclick: fn }, text);

  function draw() {
    if (!open) return;
    rows = []; at = -1; drawn = `${followed()} ${canSeek()}`;
    el.dataset.mode = mode;
    drawSong(); drawTools(); lay();
    if (mode === 'versions') return drawVersions();
    if (mode === 'edit') return; // the box is put up once, by startEdit: drawing it again would lose the cursor
    if (mode === 'tap') return drawTap();
    const own = does('Write or paste them', startEdit);
    if (!song) fill(bodyEl, say(active() ? 'This song has no name' : 'Nothing playing', active() ? 'Without one there’s nothing to look for.' : 'Play something and its words come up here.'));
    else if (!answer) fill(bodyEl);
    else if (!answer.ok) fill(bodyEl, say('That didn’t work', answer.error || '', does('Try again', () => load(true), true), own));
    else if (answer.instrumental) fill(bodyEl, say('Instrumental', 'LRCLIB has this song down as having no words.', own));
    else if (!shown()) {
      fill(bodyEl, answer.failed
        ? say('Couldn’t look everywhere', `${answer.failed.join(' and ')} didn’t answer, and there’s nothing for this song elsewhere.`, does('Try again', () => load(true), true), own)
        : say('No lyrics found', 'They’re not in your files, on LRCLIB or on lyrics.ovh.', does('Write or paste them', startEdit, true), does('Look again', () => load(true))));
    } else drawLines();
  }

  // ------------------------------------------------------------ the words
  function drawLines() {
    const on = followed(); const can = on && canSeek(); let gap = false;
    const list = h('div', { class: 'ly-lines', tabindex: can ? null : '0', role: 'group', 'aria-label': `Lyrics of ${song.title}` });
    shown().lines.forEach((l, i) => {
      if (!l.text) { gap = true; return; }
      const line = h(can ? 'button' : 'p', { class: `ly-line${l.gap || gap ? ' is-verse' : ''}`, dir: 'auto', tabindex: can ? '-1' : null, onclick: can ? () => go(i) : null, onfocus: can ? () => { LyricStage.look(i); LyricStage.mark(line.matches(':focus-visible') ? i : -1); } : null, onblur: can ? () => LyricStage.mark(-1) : null }, l.text);
      gap = false; rows[i] = line; list.append(line);
    });
    fill(bodyEl, list);
    if (can) { const first = rows.find(Boolean); if (first) first.tabIndex = 0; }
  }

  /** The song has come to a line. */
  function light(i) {
    if (!followed()) return;
    const was = rows[at]; const now = rows[i]; at = i;
    if (was) { was.classList.remove('is-on'); was.removeAttribute('aria-current'); }
    if (!now) return;
    now.classList.add('is-on'); now.setAttribute('aria-current', 'true');
    if (now.tagName === 'BUTTON') for (const r of rows) if (r) r.tabIndex = r === now ? 0 : -1;
  }

  const go = (i) => { Playback.seek(Math.max(0, shown().lines[i].t + answer.shift)); follow(); };
  const follow = () => { const had = document.activeElement === backBtn; LyricStage.follow(); if (had) closeBtn.focus({ preventScroll: true }); };
  /** The arrow keys look ahead and back. */
  function look(by) { const i = LyricStage.step(by); if (rows[i] && rows[i].tagName === 'BUTTON') rows[i].focus({ preventScroll: true }); }

  LyricStage.connect({
    clock: () => {
      const on = Boolean(song) && live(); const ms = on ? position() : 0;
      return { t: Math.max(0, ms - ((answer && answer.shift) || 0)) / 1000, playing: on && media.playing, through: on && media.durationMs ? ms / media.durationMs : null };
    },
    line: light,
    browse: (away) => { backBtn.hidden = !away; },
  });

  async function nudge(by) {
    const of = song;
    answer.shift += by;
    drawTools(); LyricStage.wake();
    const again = [...toolsEl.querySelectorAll('.ly-nudge .link')][by < 0 ? 0 : 1];
    if (again) again.focus({ preventScroll: true });
    await eclipse.lyrics.nudge(of, answer.shift);
  }

  // ------------------------------------------------------------ finding them
  async function load(again = false) {
    const turn = ++asked;
    answer = null; versions = null; mode = 'read';
    draw();
    if (!song) return;
    const res = await eclipse.lyrics.get(song, again).catch(() => ({ ok: false }));
    if (turn !== asked || !open) return;
    answer = res; draw();
  }

  /** The song may have changed: show its words, unless you're in the middle of something with the last one's. */
  function sync() {
    if (!open || mode === 'edit' || mode === 'tap') return;
    const next = wanted();
    // A player often knows a song's length a moment after its name.
    const late = next && song && answer && !shown() && next.ms && !song.ms;
    if (keyOf(next) === keyOf(song) && !late) return;
    song = next; load();
  }

  /** Do something that answers with the song's words, then show them. */
  async function take(job) {
    const turn = ++asked;
    const res = await job.catch(() => ({ ok: false }));
    if (turn !== asked) return false;
    if (!res.ok) { toast(res.error || 'That didn’t work'); return false; }
    answer = res; mode = 'read'; draw();
    sync(); // the song may have gone on to the next one meanwhile
    return true;
  }

  // ------------------------------------------------------------ other versions
  async function showVersions() {
    mode = 'versions'; versions = null; draw();
    const turn = ++asked;
    const res = await eclipse.lyrics.all(song).catch(() => ({ ok: false }));
    if (turn !== asked || !open) return;
    versions = res; draw();
    const first = bodyEl.querySelector('.ly-version'); if (first) first.focus({ preventScroll: true });
  }

  const length = (ms) => `${Math.floor(Math.round(ms / 1000) / 60)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}`;
  const reading = () => { asked++; mode = 'read'; draw(); sync(); };

  function drawVersions() {
    const back = does('Back to the words', reading);
    if (!versions) { fill(bodyEl, h('p', { class: 'ly-wait', role: 'status', text: 'Looking everywhere' })); return; }
    if (!versions.ok) { fill(bodyEl, say('That didn’t work', versions.error || '', back)); return; }
    const on = shown();
    fill(bodyEl, h('div', { class: 'ly-sheet' },
      h('h3', { text: 'Other versions' }),
      h('p', { class: 'muted', text: 'Eclipse remembers the one you pick for this song.' }),
      h('ul', { class: 'ly-versions' }, versions.versions.map((v) => {
        const first = v.lines.find((l) => l.text);
        const kind = v.worded ? 'Timed word by word' : v.timed ? 'Timed' : 'Not timed';
        return h('li', {}, h('button', { class: 'ly-version', 'aria-current': on && on.id === v.id ? 'true' : null, onclick: () => take(eclipse.lyrics.choose(song, v.id)) },
          h('span', { class: 'ly-v-name', text: [v.name, v.album].filter(Boolean).join(', ') }),
          h('span', { class: 'ly-v-kind', text: [kind, v.ms ? length(v.ms) : '', v.fits ? '' : 'another length'].filter(Boolean).join(', ') }),
          first && h('span', { class: 'ly-v-first', dir: 'auto', text: first.text })));
      })),
      versions.failed && h('p', { class: 'muted', text: `${versions.failed.join(' and ')} didn’t answer.` }),
      h('div', { class: 'ly-row' }, back)));
  }

  // ------------------------------------------------------------ your own words
  async function startEdit() {
    const turn = ++asked;
    const of = keyOf(song);
    const v = shown();
    const res = v ? await eclipse.lyrics.text(v.lines).catch(() => ({})) : {};
    if (turn !== asked || !open) return;
    mode = 'edit'; draw();
    const was = res.text || '';
    const box = h('textarea', { class: 'review ly-box', spellcheck: 'false', dir: 'auto', 'aria-label': `Lyrics of ${song.title}`, placeholder: 'One line of the song on each line' });
    box.value = draft && draft.of === of ? draft.text : was;
    box.addEventListener('input', () => { draft = box.value === was ? null : { of, text: box.value }; });
    const save = async () => {
      if (!box.value.trim() && !answer?.mine) { box.focus(); return; }
      if (await take(eclipse.lyrics.put(song, box.value))) { draft = null; toast('Kept on this device'); }
    };
    const file = async () => {
      const got = await eclipse.lyrics.open().catch(() => ({ ok: false, error: 'That file couldn’t be opened.' }));
      if (got.ok) { box.value = got.text; box.dispatchEvent(new Event('input')); box.focus(); } else if (!got.cancelled) toast(got.error || 'That file couldn’t be opened.');
    };
    fill(bodyEl, h('div', { class: 'ly-sheet is-edit' },
      box,
      h('p', { class: 'muted', text: 'A time in front of a line, like [01:23.45], says when it’s sung. Without any, save them and tap along to time them.' }),
      v && v.worded && h('p', { class: 'muted', text: 'Saving keeps when each line is sung, but not each word.' }),
      h('div', { class: 'ly-row' },
        does('Save', save, true),
        does('Open a file', file),
        does('Cancel', () => { draft = null; reading(); }),
        answer && answer.mine && h('button', { class: 'link', onclick: async () => { if (await take(eclipse.lyrics.put(song, ''))) { draft = null; toast('Your words were removed'); } } }, 'Remove my words'))));
    box.focus(); box.setSelectionRange(0, 0); box.scrollTop = 0;
  }

  // ------------------------------------------------------------ tapping along
  function startTap() {
    const lines = shown().lines.filter((l) => l.text).map((l) => ({ text: l.text, gap: l.gap }));
    if (!live()) { toast('Play this song first, then tap along to it'); return; }
    asked++;
    tap = { lines, times: [], over: false };
    mode = 'tap';
    draw();
    if (canSeek()) { Playback.seek(0); if (!media.playing) eclipse.media.command('playPause'); }
  }

  function drawTap() {
    const k = tap.times.length; const left = tap.lines.length - k;
    const list = h('div', { class: 'ly-lines is-tap' }, tap.lines.map((l, i) => h('p', { class: `ly-line${l.gap ? ' is-verse' : ''}${i === k ? ' is-on' : ''}${i < k ? ' is-done' : ''}`, dir: 'auto', text: l.text })));
    const how = tap.over ? `The song ended with ${left} ${left === 1 ? 'line' : 'lines'} to go.`
      : !media.playing ? 'Paused. Play the song to carry on.'
        : k ? `${left} ${left === 1 ? 'line' : 'lines'} to go`
          : `${media.internal ? '' : 'Start the song from the beginning. '}${TOUCH.matches ? 'Tap the button' : 'Press Space'} as the lit line starts.`;
    const first = !bodyEl.querySelector('.is-tap');
    fill(bodyEl, list, h('div', { class: 'ly-tap' },
      h('p', { class: 'ly-how', role: 'status', text: how }),
      h('div', { class: 'ly-row' },
        !tap.over && h('button', { class: 'button button-primary ly-tap-btn', onclick: stamp }, 'This line starts now'),
        k > 0 && does('Undo', untap),
        k > 0 && does(tap.over ? 'Save what I timed' : 'Finish here', finish),
        does('Cancel', () => { tap = null; reading(); }))));
    const on = list.querySelector('.is-on') || list.lastChild;
    // The list is new each time: start where the last one was, then move on.
    const top = (row) => row.offsetTop - list.clientHeight * 0.4 + row.offsetHeight / 2;
    if (!first && on.previousElementSibling) list.scrollTop = top(on.previousElementSibling);
    list.scrollTo({ top: top(on), behavior: first || still.matches ? 'auto' : 'smooth' });
  }

  function stamp() {
    if (!tap || tap.over) return;
    if (!live()) { toast('Play this song to carry on timing it'); return; }
    if (!media.playing) { eclipse.media.command('playPause'); return; }
    const last = tap.times[tap.times.length - 1] ?? -1;
    tap.times.push(Math.max(last + 10, Math.round(position())));
    if (tap.times.length === tap.lines.length) finish(); else draw();
  }

  /** Take the last one back, and the song with it when Eclipse is playing it. */
  function untap() {
    if (!tap || !tap.times.length) return;
    const t = tap.times.pop();
    tap.over = false;
    if (canSeek()) Playback.seek(Math.max(0, tap.times[tap.times.length - 1] ?? 0, t - TAP_BACK)); // never before a line that's already timed
    draw();
  }

  /** Keep the times. Lines you didn't get to go at the song's end, so none of the words are lost. */
  async function finish() {
    const end = Math.max((tap.times[tap.times.length - 1] || 0) + 1000, song.ms || 0);
    const lines = tap.lines.map((l, i) => ({ t: tap.times[i] ?? end, text: l.text, words: [], gap: false }));
    if (await take(eclipse.lyrics.put(song, lines))) { tap = null; toast('Timed, and kept on this device'); }
  }

  // ------------------------------------------------------------ open and close
  /** Show the words of what's playing, or of a song in your library: { id, track }. */
  function show(which = null) {
    fixed = which;
    const now = playing(); const started = !open;
    if (fixed && now && now.id === fixed.id && now.track === fixed.track) fixed = null; // it's what's on: keep following
    if (!open) {
      open = true;
      lastFocus = document.activeElement;
      inerted = [...document.querySelectorAll('.content, #drawer')].filter((x) => !x.inert);
      for (const x of inerted) x.inert = true;
      el.hidden = false;
      document.body.dataset.lyrics = '';
      button.setAttribute('aria-pressed', 'true');
      closeBtn.focus({ preventScroll: true });
    }
    tap = null; mode = 'read';
    song = wanted(); load();
    if (started) LyricStage.start();
  }

  function close() {
    if (!open) return;
    if (mode === 'edit' && draft) toast('Not saved. Choose Edit for this song again to carry on.');
    open = false; asked++; tap = null; mode = 'read'; rows = [];
    clearTimeout(idle); LyricStage.stop();
    el.hidden = true;
    delete document.body.dataset.lyrics;
    document.dispatchEvent(new CustomEvent('eclipse:lyrics'));
    button.setAttribute('aria-pressed', 'false');
    for (const x of inerted) x.inert = false;
    inerted = [];
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
    lastFocus = null;
  }

  button.addEventListener('click', () => (open ? close() : show()));

  // Before anything else hears the key: what's behind has its own uses for Escape.
  window.addEventListener('keydown', (e) => {
    if (!open || document.querySelector('dialog[open], .wrapped-overlay') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^(INPUT|SELECT)$/.test(e.target.tagName)) return; // search, in the title bar
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      if (mode === 'read') close(); else { tap = null; if (mode === 'edit' && draft) toast('Not saved. Choose Edit for this song again to carry on.'); reading(); }
    } else if (mode === 'read' && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && el.dataset.view === 'follow' && !e.target.closest('.player')) {
      e.preventDefault(); e.stopPropagation(); look(e.key === 'ArrowDown' ? 1 : -1);
    } else if (mode === 'tap' && (e.key === ' ' || e.key === 'Backspace')) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) { if (e.key === ' ') stamp(); else untap(); }
    }
  }, true);
  // A button is pressed as Space comes back up: while tapping, that key is only the tap.
  window.addEventListener('keyup', (e) => { if (open && mode === 'tap' && e.key === ' ') e.preventDefault(); }, true);

  function onMedia(state) {
    const was = media;
    media = state || { status: 'empty' };
    if (was.trackKey !== media.trackKey) artwork = '';
    if (!open) return;
    drawSong();
    if (mode === 'tap') {
      const over = !live();
      if (over !== tap.over || was.playing !== media.playing) { tap.over = over && tap.times.length > 0; draw(); }
      return;
    }
    if (mode === 'edit') return;
    sync();
    if (mode !== 'read') return;
    // The lines are followed only while this song is on, and are buttons only while it can be moved to them.
    if (shown() && drawn !== `${followed()} ${canSeek()}`) draw(); else { if (was.durationMs !== media.durationMs) lay(); if (was.playing !== media.playing) stir(); LyricStage.wake(); }
  }

  eclipse.media.onState(onMedia);
  eclipse.media.onArtwork(({ trackKey, dataUrl }) => {
    if (trackKey && media.trackKey && trackKey !== media.trackKey) return;
    artwork = dataUrl || ''; if (open) drawSong();
  });
  eclipse.media.get().then(({ state, artwork: art }) => { if (state) onMedia(state); if (art && art.dataUrl) { artwork = art.dataUrl; if (open) drawSong(); } });
  document.addEventListener('eclipse:library', () => { if (open) { drawSong(); sync(); } });
  new ResizeObserver(() => LyricStage.room(toolsEl.offsetHeight + 6)).observe(toolsEl);

  return { show, close, get isOpen() { return open; } };
})();
