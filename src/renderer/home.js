'use strict';

/* global eclipse, App, Drawer, Lyrics, Taste, Unreleased, Created, Playback, Drag, Scene, Orbits, h, $, fill, toast, starRow, starInput, cover, disc, debounce, formatRating, RATING_WORDS */

// Home: the record that's playing, up close, with one orbit per song and a moon
// travelling the song that's on; your map lies on the horizon behind it.
// Beside it, what's left to rate; under it, what you rated lately. The record,
// its orbits and the horizon are drawn in the one space (map.js); this says
// what goes there and answers the pointer and the keyboard. On this screen it
// stands in for the now-playing strip the other screens have.
//
// The system is also the player. Drop a record on the one in the middle and
// it plays; drop it on the orbits and it waits its turn, parked on the rim
// with the others that are up next. When Eclipse is playing the song itself,
// the moon can be dragged along its orbit to move through it.
(() => {
  const view = $('view-home');

  const WAIT_SHOWN = 9;
  const TODO_SHORT = 2;
  const TODO_LONG = 8;

  let media = { status: 'loading' };
  let artwork = '';
  let info = null;          // from the main process: plays per album, albums played but not in the library, the last play
  let listen = { id: null, data: null }; // the playing album's plays per song
  let pinned = null;        // the orbit you clicked: its song shows instead of the playing one
  let hovered = null;
  let orbits = [];          // { title, n, ms, t (0 the nearest orbit, 1 the farthest), plays, heat, score }
  let playingAt = -1;       // which orbit the playing song is on (-1: the stray orbit)
  let expanded = '';        // the to-do group showing its longer list
  let adding = '';          // an album being looked up before it can be rated
  let nowSig = '';

  // ---------------------------------------------------------------- helpers
  const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n.toLocaleString()} times`);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const isSingle = (a) => /^single/i.test(a.type || '');
  function day(t) {
    const d = new Date(t); const now = new Date();
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString('en-US', d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', year: 'numeric' });
  }
  const icon = (d, size = 18) => h('svg', { viewBox: '0 0 32 32', width: String(size), height: String(size), 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d }));
  const ICONS = {
    previous: 'M7 7.5c0-.8.7-1.5 1.5-1.5S10 6.7 10 7.5V14l11.4-7.3c1-.6 2.3.1 2.3 1.3v16c0 1.2-1.3 1.9-2.3 1.3L10 18v6.5c0 .8-.7 1.5-1.5 1.5S7 25.3 7 24.5v-17Z',
    next: 'M25 7.5c0-.8-.7-1.5-1.5-1.5S22 6.7 22 7.5V14L10.6 6.7c-1-.6-2.3.1-2.3 1.3v16c0 1.2 1.3 1.9 2.3 1.3L22 18v6.5c0 .8.7 1.5 1.5 1.5s1.5-.7 1.5-1.5v-17Z',
    play: 'M10 6.9c0-1.2 1.3-1.9 2.3-1.3l14.2 9.1c.9.6.9 2 0 2.6l-14.2 9.1c-1 .6-2.3-.1-2.3-1.3V6.9Z',
    pause: 'M9.6 6h2.3a1.6 1.6 0 0 1 1.6 1.6v16.8a1.6 1.6 0 0 1-1.6 1.6H9.6A1.6 1.6 0 0 1 8 24.4V7.6A1.6 1.6 0 0 1 9.6 6Zm10.5 0h2.3A1.6 1.6 0 0 1 24 7.6v16.8a1.6 1.6 0 0 1-1.6 1.6h-2.3a1.6 1.6 0 0 1-1.6-1.6V7.6A1.6 1.6 0 0 1 20.1 6Z',
  };

  const active = () => media.status === 'active' && !Playback.waiting(media);
  /** The library album that's playing, if it is one. An unreleased single is known by its song, not by an album name. */
  const playingAlbum = () => (active() ? App.albumOf(media) : null);
  function position() {
    if (!active()) return 0;
    const moved = media.playing ? Date.now() - (media.receivedAt || Date.now()) : 0;
    const pos = (media.positionMs || 0) + Math.max(0, moved);
    return media.durationMs ? Math.min(media.durationMs, pos) : pos;
  }

  // ----------------------------------------------------------------- the DOM
  const nowEl = h('div', { class: 'now' });
  const queueEl = h('aside', { class: 'upnext', 'aria-label': 'Up next', hidden: true });
  const waitingEl = h('div', { class: 'waiting' });
  const hintNow = h('span', { class: 'drop-now', text: 'Play now' });
  const hintNext = h('span', { class: 'drop-next', text: 'Play next' });
  // The room the record and its orbits take up. They're drawn behind it; this is what you point at and reach with the keyboard.
  const orreryEl = h('div', { class: 'orrery', tabindex: '0', role: 'slider', 'aria-label': 'Song on this album', 'aria-orientation': 'vertical' });
  const systemEl = h('div', { class: 'orrery-wrap' }, orreryEl, waitingEl, h('div', { class: 'drop-hint', 'aria-hidden': 'true' }, hintNow, hintNext));
  const todoEl = h('aside', { class: 'todo', 'aria-label': 'Left to rate' });
  const tasteEl = h('aside', { class: 'home-taste', 'aria-label': 'Your taste' });
  const ratedEl = h('section', { class: 'home-rated', 'aria-label': 'Recently rated' });
  const friendsEl = h('section', { class: 'home-friends', 'aria-label': 'Friends', hidden: true });

  view.append(
    h('h1', { class: 'sr-only', text: 'Home' }),
    h('section', { class: 'system', 'aria-label': 'Now playing' },
      systemEl,
      // The embedded player's tile sits under what's playing. It is never moved: taking a frame out of the page stops it.
      h('div', { class: 'now-col' }, nowEl, Playback.embedEl)),
    h('div', { class: 'home-side' }, queueEl, todoEl, tasteEl),
    h('div', { class: 'home-lower' }, ratedEl, friendsEl));

  /** Redraw part of the screen without losing the keyboard's place in it. */
  function keepFocus(el, draw) {
    const f = document.activeElement;
    const key = f && el.contains(f) ? f.dataset.fk : '';
    draw();
    if (key) { const again = el.querySelector(`[data-fk="${CSS.escape(key)}"]`); if (again) again.focus({ preventScroll: true }); }
  }

  /** Wait for an album the main process just added to reach the library, then do something with it. */
  function whenInLibrary(id, then, tries = 30) {
    if (App.byId.has(id)) then(App.byId.get(id));
    else if (tries) setTimeout(() => whenInLibrary(id, then, tries - 1), 60);
  }

  // ------------------------------------------------------------- the system
  /** One orbit per song, spaced by how much of the album each song takes up. */
  function layoutSystem() {
    const a = playingAlbum();
    orbits = Orbits.songs(a, a && listen.id === a.id && listen.data ? listen.data.tracks || [] : []);
    playingAt = Orbits.songAt(orbits, a, media);
    if (pinned !== null && pinned >= orbits.length) pinned = null;
    if (hovered !== null && hovered >= orbits.length) hovered = null;

    orreryEl.setAttribute('tabindex', orbits.length ? '0' : '-1');
    paintOrbits();
    stage();
  }

  /** The record that has the middle: the one playing, else one on its way to another app, else the last you played, waiting there unlit. */
  function middle() {
    if (active()) {
      const a = playingAlbum();
      return a ? { id: a.id, title: a.title, image: a.image || artwork, rating: a.rating } : { id: `now:${media.artist}|${media.album || media.title}`, title: media.album || media.title || '?', image: artwork };
    }
    const wait = Playback.handoff; const last = info && info.last;
    return (wait && !wait.seen && App.byId.get(wait.id)) || (last && last.id && App.byId.get(last.id)) || null;
  }
  /** Tell the space what goes on the stage. */
  function stage() {
    Scene.onStage({
      album: middle(), lit: active(), turning: active() && media.playing, queued: Playback.queue.length > 0,
      rings: orbits.map((o) => ({ t: o.t, heat: o.heat, scored: Boolean(o.score) })), at: active() ? playingAt : null, shown: shownAt(), progress,
      grabbed: Boolean(seeking) || onMoon, held: 'dragging' in document.body.dataset, over: orreryEl.dataset.over || '',
    }, orreryEl);
  }

  /** The orbit whose song the panel is showing: the one pointed at, else the one clicked, else the one playing. */
  const shownAt = () => (hovered !== null ? hovered : pinned !== null ? pinned : playingAt);

  function paintOrbits() {
    const shown = shownAt();
    const o = orbits[shown];
    if (o) {
      orreryEl.setAttribute('aria-valuemin', '1');
      orreryEl.setAttribute('aria-valuemax', String(orbits.length));
      orreryEl.setAttribute('aria-valuenow', String(shown + 1));
      orreryEl.setAttribute('aria-valuetext', `${o.n}. ${o.title}${o.score ? `, scored ${o.score.r} out of 10` : ', not scored'}`);
    }
  }

  /** How far through the song it is, 0 to 1. The space asks every time it draws. */
  const progress = () => (seeking ? seeking.p : media.durationMs ? position() / media.durationMs : 0);
  const sayTime = (ms) => { const time = nowEl.querySelector('.nt-time[data-live]'); if (time) time.textContent = media.durationMs ? `${clock(ms)} / ${clock(media.durationMs)}` : clock(ms); };
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  function tick() { if (!active() || seeking) return; sayTime(position()); if (still.matches || Scene.rests) Scene.wake(); }

  // Pointing at an orbit names its song; clicking keeps it there. Dragging the
  // moon along its orbit moves through the song, when Eclipse is the one playing it.
  let seeking = null; // { p }
  let onMoon = false;
  const canSeek = () => active() && media.canSeek && media.durationMs;
  const reach = (e) => (e.pointerType === 'mouse' ? 7 : 16);
  function hoverOn(i, moon) {
    if (hovered === i && onMoon === moon) return;
    const song = hovered !== i; hovered = i; onMoon = moon;
    if (song) { paintOrbits(); renderNow(true); }
    stage();
  }
  orreryEl.addEventListener('pointermove', (e) => {
    if (seeking) {
      let p = Scene.turnAt(e.clientX, e.clientY);
      // The far side of the orbit is both the start and the end: the moon stops there instead of jumping across.
      if (Math.abs(p - seeking.p) > 0.5) p = seeking.p > 0.5 ? 1 : 0;
      seeking.p = p; sayTime(p * media.durationMs); Scene.wake();
      return;
    }
    if (e.pointerType !== 'mouse') return;
    const on = Scene.stageAt(e.clientX, e.clientY);
    orreryEl.style.cursor = !on ? '' : on.moon && canSeek() ? 'grab' : on.record || orbits[on.ring] ? 'pointer' : '';
    hoverOn(on && orbits[on.ring] ? on.ring : null, Boolean(on && on.moon && canSeek()));
  });
  orreryEl.addEventListener('pointerleave', () => { if (!seeking) hoverOn(null, false); });
  let sought = false;
  orreryEl.addEventListener('pointerdown', (e) => {
    sought = false; if (e.button !== 0 || !canSeek()) return;
    const on = Scene.stageAt(e.clientX, e.clientY, reach(e)); if (!on || !on.moon) return;
    e.preventDefault(); orreryEl.setPointerCapture(e.pointerId);
    seeking = { p: progress() }; orreryEl.classList.add('is-seeking'); stage();
  });
  const endSeek = (go) => {
    if (!seeking) return;
    const p = Math.min(0.999, seeking.p); seeking = null; sought = true; orreryEl.classList.remove('is-seeking');
    if (go && canSeek()) { media = { ...media, positionMs: p * media.durationMs, receivedAt: Date.now() }; Playback.seek(p * media.durationMs); }
    stage(); tick();
  };
  orreryEl.addEventListener('pointerup', () => endSeek(true));
  orreryEl.addEventListener('pointercancel', () => endSeek(false));
  orreryEl.addEventListener('touchmove', (e) => { if (seeking && e.cancelable) e.preventDefault(); }, { passive: false });
  orreryEl.addEventListener('click', (e) => {
    if (sought) { sought = false; return; }
    const on = Scene.stageAt(e.clientX, e.clientY, e.pointerType === 'touch' ? 16 : 7); const m = middle();
    if (on && on.record) { if (m && App.byId.has(m.id)) Drawer.open(m.id); return; }
    if (!on || !orbits[on.ring]) return;
    pinned = pinned === on.ring || on.ring === playingAt ? null : on.ring; paintOrbits(); renderNow(true); stage();
  });

  // The map on the horizon: point at a genre to light it, click to go there. (By keyboard, the Taste map's own tab.)
  const onHorizon = (e) => (e.target.closest('button, a, input, iframe, .orrery, .now-col, .home-side, .home-lower') || 'dragging' in document.body.dataset ? null : Scene.horizonAt(e.clientX, e.clientY));
  view.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse') return; const w = onHorizon(e); Scene.point(w); view.style.cursor = w ? 'pointer' : ''; });
  view.addEventListener('pointerleave', () => Scene.point(null));
  view.addEventListener('click', (e) => { const w = onHorizon(e); if (w) Scene.visit(w); });

  /** Put what belongs to the system, but is part of the page, where the space has it. */
  function settle() {
    if (App.active !== 'home') return;
    Scene.settle();
    const waiting = [...waitingEl.children]; const spots = Scene.rimSpots([...waiting.map((_, i) => 0.13 + i * 0.045), 0.5]); if (!spots.length) return;
    waiting.forEach((el, i) => { el.style.left = `${spots[i][0].toFixed(1)}px`; el.style.top = `${spots[i][1].toFixed(1)}px`; });
    hintNext.style.top = `${spots[waiting.length][1].toFixed(1)}px`;
  }
  new ResizeObserver(settle).observe(orreryEl);
  document.addEventListener('eclipse:space', settle);
  new MutationObserver(() => { if (App.active === 'home') stage(); }).observe(document.body, { attributes: true, attributeFilter: ['data-dragging'] });
  new MutationObserver(stage).observe(orreryEl, { attributes: true, attributeFilter: ['data-over'] });

  // ------------------------------------------------------------ what's on
  async function command(action) {
    if (action === 'playPause' && active()) { media = { ...media, playing: !media.playing, positionMs: position(), receivedAt: Date.now() }; setState(); renderNow(true); stage(); }
    const res = await eclipse.media.command(action);
    if (!res.ok) toast(res.error || 'That didn’t work');
  }

  async function addPlaying() {
    if (adding) return;
    adding = 'playing';
    renderNow(true);
    const res = await eclipse.albums.fromPlaying({ artist: media.artist, album: media.album });
    adding = '';
    if (!res.ok) { toast(res.error || 'Couldn’t find that album'); renderNow(true); return; }
    whenInLibrary(res.id, () => update());
  }

  function transport() {
    const btn = (action, label, d, primary, enabled) => h('button', {
      class: `icon-button${primary ? ' icon-button-primary' : ''}`, 'aria-label': label, 'data-fk': action, disabled: !enabled,
      onclick: () => command(action),
    }, icon(d, primary ? 16 : 18));
    return h('div', { class: 'transport', role: 'group', 'aria-label': 'Playback controls' },
      btn('previous', 'Previous track', ICONS.previous, false, media.canPrevious),
      btn('playPause', media.playing ? 'Pause' : 'Play', media.playing ? ICONS.pause : ICONS.play, true, media.canPlayPause),
      btn('next', 'Next track', ICONS.next, false, media.canNext));
  }

  /** The song under the album: the one playing, or the one whose orbit you picked. With ten rings to score it. */
  function trackBlock(a) {
    const shown = shownAt();
    const o = orbits[shown] || null;
    const live = shown === playingAt;
    const title = o ? o.title : media.title || 'Unknown title';
    const time = live
      ? h('span', { class: 'nt-time', 'data-live': '', text: media.durationMs ? `${clock(position())} / ${clock(media.durationMs)}` : clock(position()) })
      : h('span', { class: 'nt-time', text: o && o.ms ? clock(o.ms) : '' });
    const own = o && o.score && !o.score.single ? o.score.r : 0;
    const single = o && o.score && o.score.single ? o.score : null;
    const heard = a && listen.id === a.id && listen.data;
    const playsNote = !a ? 'Add the album to score its songs'
      : !o ? 'Not on this album’s track list'
        : !heard ? ''
          : o.plays ? `Played ${times(o.plays)}` : 'Not played yet';
    const scoreNote = !a || !o && !live ? ''
      : own ? `Your score, ${own} out of 10`
        : single ? `${single.r} from ${single.single.album ? single.single.title : 'the single'}`
          : 'Not scored yet';
    const canScore = Boolean(a && (o || live));
    // A video or a radio stream names no album: its title is already the heading, so only the clock goes here.
    if (!a && !media.album) {
      return h('div', { class: 'now-track' },
        h('div', { class: 'nt-head' }, h('span', { class: 'nt-plain', text: 'No album came with this. If it’s a song that never came out, rate it as an unreleased single.' }), time));
    }
    const rate = (n) => eclipse.albums.rateTrack(a.id, title, n === own ? null : n);
    const rings = canScore && h('div', { class: 'rings', role: 'radiogroup', 'aria-label': `Score ${title} out of 10` },
      Array.from({ length: 10 }, (_, i) => i + 1).map((n) => h('button', {
        role: 'radio', 'aria-checked': String(n === own), 'aria-label': `${n} out of 10`, 'data-fk': `ring-${n}`, title: n === own ? 'Click again to clear' : null,
        onclick: () => rate(n),
      }, String(n))));
    if (rings) {
      rings.addEventListener('keydown', (e) => {
        if (/^[0-9]$/.test(e.key)) { e.preventDefault(); rate(Number(e.key) || 10); }
      });
    }
    return h('div', { class: 'now-track' },
      h('div', { class: 'nt-head' },
        o && h('span', { class: 'nt-n', text: String(o.n) }),
        h('h3', { class: 'nt-title', text: title, title }),
        time),
      h('div', { class: 'nt-meta', style: o ? null : { marginLeft: '0' } },
        h('span', { text: playsNote }),
        !live && pinned !== null && hovered === null
          ? h('span', { class: 'nt-links' },
            a && o && h('button', { class: 'link', 'data-fk': 'play-song', title: `Play ${a.title} from this song`, onclick: () => Playback.play({ id: a.id, from: shown }) }, 'Play it'),
            h('button', { class: 'link', 'data-fk': 'unpin', onclick: () => { pinned = null; paintOrbits(); renderNow(true); stage(); } }, 'Back to what’s playing'))
          : h('span', { text: scoreNote })),
      rings);
  }

  function renderNow(force = false) {
    const a = playingAlbum();
    const wait = Playback.handoff;
    const sig = JSON.stringify([media.status, media.trackKey, media.playing, media.canNext, media.canPrevious, media.canPlayPause, media.appName,
      media.internal, media.source, media.ad, media.canSeek, wait && [wait.id, wait.seen, wait.title],
      a && [a.id, a.rating, a.year, Boolean(a.review), a.trackScores, a.tracks.length], listen.id, listen.data && listen.data.tracks, pinned, hovered, adding,
      !active() && info && info.last]);
    if (!force && sig === nowSig) return;
    nowSig = sig;
    keepFocus(nowEl, () => {
      if (!active()) { fill(nowEl, emptyNow()); return; }
      const name = media.album || media.title || 'Unknown title';
      const word = a && h('span', { class: 'rating-word', text: a.rating ? RATING_WORDS[a.rating] : 'Pick a star' });
      const stars = a && starInput(a.rating, (v) => eclipse.albums.rate(a.id, v));
      if (stars) {
        stars.dataset.fk = 'stars';
        stars.setAttribute('aria-label', `Your rating of ${a.title}`);
        stars.addEventListener('preview', (e) => { word.textContent = e.detail ? `${formatRating(e.detail)}, ${RATING_WORDS[e.detail]}` : 'Pick a star'; });
      }
      fill(nowEl,
        h('p', { class: 'now-source', text: `${media.ad ? 'An ad is playing' : media.playing ? 'Playing' : 'Paused'}${whereFrom()}` }),
        h('h2', { class: `now-album${name.length > 14 ? ' is-long' : ''}`, text: a ? a.title : name, title: a ? a.title : name }),
        h('p', { class: 'now-artist' }, (a && a.artist) || media.artist || '',
          a && (a.year || Unreleased.is(a) || Created.unreleased(a)) && h('span', { text: Unreleased.is(a) || Created.unreleased(a) ? 'Unreleased' : String(a.year) })),
        h('div', { class: 'now-rating' },
          a ? [stars, word] : [
            media.album && h('button', { class: 'button', 'data-fk': 'add', disabled: Boolean(adding), onclick: addPlaying }, adding === 'playing' ? 'Finding the album' : 'Add and rate this album'),
            // A song that never came out has no album to add: it goes in as a single of its own.
            h('button', { class: media.album ? 'link' : 'button', 'data-fk': 'song', onclick: () => Unreleased.fromPlaying(media, artwork) }, media.album ? 'It’s an unreleased song' : 'Rate this song')]),
        trackBlock(a),
        h('div', { class: 'now-actions' },
          transport(),
          media.internal && volumeControl(),
          h('button', { class: 'button', 'data-fk': 'lyrics', onclick: () => Lyrics.show(a && pinned !== null ? { id: a.id, track: pinned } : null) }, 'Lyrics'),
          a && h('button', { class: 'button', 'data-fk': 'review', onclick: () => Drawer.open(a.id, { focus: 'review' }) }, a.review ? 'Edit review' : 'Write a review'),
          a && h('button', { class: 'button', 'data-fk': 'open', onclick: () => Drawer.open(a.id) }, 'Open album')),
        orbits.length > 1
          ? h('p', { class: 'now-legend', text: 'Each orbit is a song. Brighter ones you’ve played more; dashed ones aren’t scored yet.' })
          : a && a.trackState === 'pending' ? h('p', { class: 'now-legend', text: 'Looking up this album’s songs. Each one gets an orbit.' }) : null);
    });
  }

  /** Where the music is coming from: another app, or Eclipse's own playback of a file or a page. */
  function whereFrom() {
    if (media.internal) return { file: ' from your files', youtube: ' from YouTube', soundcloud: ' from SoundCloud' }[media.source] || ' in Eclipse';
    // What the web app shows of your Spotify account or another device: it can't be paused or skipped from here.
    if (media.remote === 'spotify') return ' on Spotify';
    if (media.remote === 'device') return /^Eclipse/.test(media.appName) ? ' on another device' : ` in ${media.appName}`;
    return media.appName ? ` in ${media.appName}` : '';
  }

  /** How loud Eclipse's own playback is. Other apps keep their own volume. */
  function volumeControl() {
    const input = h('input', { type: 'range', class: 'volume-range', min: '0', max: '100', step: '1', value: String(Math.round(Playback.volume * 100)), 'aria-label': 'Volume', 'data-fk': 'volume' });
    const paint = () => input.style.setProperty('--fill', `${input.value}%`);
    input.addEventListener('input', () => { Playback.setVolume(Number(input.value) / 100); paint(); });
    paint();
    return h('label', { class: 'volume', title: 'Volume' },
      h('svg', { viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' }, h('path', { fill: 'currentColor', d: 'M4 9.5h3.2L12 5.6c.5-.4 1.2 0 1.2.6v11.6c0 .6-.7 1-1.2.6l-4.8-3.9H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Zm12.2-1.3a.9.9 0 0 1 1.3 0 5.4 5.4 0 0 1 0 7.6.9.9 0 1 1-1.3-1.3 3.6 3.6 0 0 0 0-5 .9.9 0 0 1 0-1.3Z' })),
      input);
  }

  function emptyNow() {
    const wait = Playback.handoff;
    // A record Eclipse just opened in another app, which hasn't started there yet.
    if (wait && !wait.seen) {
      return h('div', { class: 'now-empty' },
        h('h2', { text: `Over to ${wait.provider}` }),
        h('p', { text: `Eclipse opened ${wait.title} there. It takes its place here once it’s playing; if it hasn’t started, press play in ${wait.provider}.` }));
    }
    const last = info && info.last;
    const mine = last && last.id ? App.byId.get(last.id) : null;
    const lastRow = last && h(mine ? 'button' : 'div', { class: 'now-last', 'data-fk': 'last', onclick: mine ? () => Drawer.open(mine.id) : null },
      cover(mine || { title: last.album }),
      h('span', { class: 'now-last-text' }, `Last played, ${day(last.t).toLowerCase()}`,
        h('strong', { text: last.track }), [last.artist, last.album].filter(Boolean).join(', ')));
    return h('div', { class: 'now-empty' },
      h('h2', { text: media.status === 'loading' ? 'Listening for music' : 'Nothing playing' }),
      h('p', { text: TOUCH.matches ? 'Hold a record, then drop it here to play it, with a song on every orbit.' : WEB ? 'Drag a record here to play it, with a song on every orbit.' : 'Drag a record here to play it. Or play something in Spotify, a browser or Media Player and it takes its place, with a song on every orbit.' }),
      lastRow,
      mine && h('div', { class: 'now-actions' }, h('button', { class: 'button', 'data-fk': 'last-play', onclick: () => Playback.play({ id: mine.id }) }, 'Play it again')));
  }

  function setState() {
    view.dataset.state = !active() ? 'empty' : media.playing ? 'playing' : 'paused';
  }

  // ---------------------------------------------------------------- Up next
  /** The records waiting their turn: a list beside the system, and each one parked on its rim. */
  function renderQueue() {
    const q = Playback.queue;
    const entry = (item) => {
      const a = App.byId.get(item.id);
      const t = a && item.track !== null ? a.tracks[item.track] : null;
      return a ? { a, title: t ? t.title : a.title, sub: t ? `${t.artist || a.artist}, a song on ${a.title}` : a.artist } : null;
    };
    const rows = q.map((item, i) => {
      const e = entry(item);
      return e && h('li', { class: 'todo-row upnext-row', 'data-rec': e.a.id, 'data-rec-track': item.track !== null ? String(item.track) : null },
        cover(e.a),
        h('span', { class: 'todo-text' }, h('span', { class: 'todo-title', text: e.title, title: e.title }), h('span', { class: 'todo-sub', text: i === 0 ? `Next. ${e.sub}` : e.sub })),
        h('button', { class: 'button button-sm', 'data-fk': `q-play-${item.qid}`, onclick: () => Playback.jump(item.qid) }, 'Play'),
        h('button', { class: 'upnext-remove', 'data-fk': `q-remove-${item.qid}`, 'aria-label': `Take ${e.title} out of Up next`, title: 'Take it out of Up next', onclick: () => Playback.remove(item.qid) },
          h('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true' }, h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }))));
    }).filter(Boolean);
    queueEl.hidden = !rows.length;
    keepFocus(queueEl, () => fill(queueEl,
      h('div', { class: 'home-head' }, h('h2', { text: 'Up next' }),
        h('button', { class: 'link', 'data-fk': 'q-clear', onclick: () => Playback.clear() }, 'Clear')),
      h('ul', {}, rows.slice(0, TODO_LONG)),
      rows.length > TODO_LONG && h('p', { class: 'todo-sub', text: `And ${(rows.length - TODO_LONG).toLocaleString()} more after these.` })));
    // Parked on the rim, clockwise from the right, in the order they'll play. settle() puts them there.
    fill(waitingEl, q.slice(0, WAIT_SHOWN).map((item, i) => {
      const e = entry(item);
      if (!e) return null;
      const img = e.a.image && h('img', { src: e.a.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
      if (img) img.addEventListener('error', () => img.remove());
      return h('button', {
        class: 'waiting-rec', title: `${i === 0 ? 'Next' : 'Up next'}: ${e.title}. Click to play it now.`, 'aria-label': `Play ${e.title} now`,
        onclick: () => Playback.jump(item.qid),
      }, img, h('i'));
    }), q.length > WAIT_SHOWN && h('span', { class: 'waiting-more', text: `+${q.length - WAIT_SHOWN}` }));
    settle();
  }

  // ----------------------------------------------------------- left to rate
  function todoRow({ album, title, sub, action, fk, onAct, busy }) {
    return h('li', { class: 'todo-row', 'data-rec': album.id || null },
      cover(album),
      h('span', { class: 'todo-text' }, h('span', { class: 'todo-title', text: title, title }), h('span', { class: 'todo-sub', text: sub })),
      h('button', { class: 'button button-sm', 'data-fk': fk, disabled: Boolean(busy), onclick: onAct }, action));
  }

  function renderTodo() {
    const plays = (info && info.lib) || {};
    const playsOf = (a) => (plays[a.id] ? plays[a.id][0] : 0);

    // Played but never rated: albums outside the library, then ones in it you haven't got to.
    const strangers = ((info && info.strangers) || []).filter((s) => !App.findByKey(s.artist, s.title));
    const unrated = App.albums.filter((a) => !a.rating && playsOf(a) > 0).sort((x, y) => plays[y.id][1] - plays[x.id][1]);
    const played = [
      ...unrated.map((a) => ({ album: a, title: a.title, sub: `${a.artist}, ${plural(playsOf(a), 'play')}`, action: 'Rate', fk: `rate-${a.id}`, onAct: () => Drawer.open(a.id) })),
      ...strangers.map((s) => {
        const key = `${s.artist}|${s.title}`;
        return {
          album: { title: s.title }, title: s.title, sub: `${s.artist}, ${plural(s.plays, 'play')}`, action: adding === key ? 'Finding' : 'Rate', fk: `add-${key}`, busy: adding,
          onAct: async () => {
            adding = key; renderTodo();
            const res = await eclipse.albums.fromPlaying({ artist: s.artist, album: s.title });
            adding = '';
            if (!res.ok) { toast(res.error || 'Couldn’t find that album'); renderTodo(); return; }
            whenInLibrary(res.id, () => Drawer.open(res.id));
          },
        };
      }),
    ];
    const playedTotal = unrated.length + Math.max(strangers.length, (info && info.strangerCount) || 0);

    // Albums with songs still to score, the ones you play most first.
    const toScore = App.albums.filter((a) => a.rating && !isSingle(a) && a.tracks.length > 1 && (a.trackScores || []).some((s) => !s))
      .map((a) => ({ a, left: a.trackScores.filter((s) => !s).length, n: playsOf(a) }))
      .sort((x, y) => y.n - x.n || (y.a.ratedAt || 0) - (x.a.ratedAt || 0));
    const score = toScore.map(({ a, left, n }) => ({
      album: a, title: a.title, fk: `score-${a.id}`, action: 'Score', onAct: () => Drawer.open(a.id),
      sub: left < a.tracks.length ? `${plural(left, 'song')} left of ${a.tracks.length}` : n ? `${plural(a.tracks.length, 'song')}, ${plural(n, 'play')}` : plural(a.tracks.length, 'song'),
    }));

    // The ones you loved and never said why.
    const review = App.albums.filter((a) => a.rating >= 9 && !String(a.review || '').trim())
      .sort((x, y) => y.rating - x.rating || (y.ratedAt || 0) - (x.ratedAt || 0))
      .map((a) => ({ album: a, title: a.title, sub: `${a.artist}, ${formatRating(a.rating)} stars`, action: 'Review', fk: `review-${a.id}`, onAct: () => Drawer.open(a.id, { focus: 'review' }) }));

    const group = (key, name, rows, total = rows.length) => rows.length > 0 && h('div', { class: 'todo-group' },
      h('h3', {}, name,
        total > TODO_SHORT && h('button', { class: 'link', 'data-fk': `all-${key}`, 'aria-expanded': String(expanded === key), onclick: () => { expanded = expanded === key ? '' : key; renderTodo(); } },
          expanded === key ? 'Fewer' : `All ${total.toLocaleString()}`)),
      h('ul', {}, rows.slice(0, expanded === key ? TODO_LONG : TODO_SHORT).map(todoRow)),
      expanded === key && total > TODO_LONG && h('p', { class: 'todo-sub', text: `And ${(total - TODO_LONG).toLocaleString()} more. They move up as you work through these.` }));

    const groups = [group('played', 'Played, not rated', played, playedTotal), group('score', 'Songs to score', score), group('review', 'Rated high, no review', review)].filter(Boolean);
    keepFocus(todoEl, () => fill(todoEl,
      h('div', { class: 'home-head' }, h('h2', { text: 'Left to rate' })),
      groups.length ? groups
        : h('p', { class: 'todo-empty', text: App.albums.length
          ? 'Nothing left. Everything you’ve played is rated, every song is scored and your favorites have reviews.'
          : 'When you’ve played or rated something, what’s still to do shows up here.' })));
  }

  // --------------------------------------------------------- recently rated
  function renderRated() {
    const recent = App.albums.filter((a) => a.rating).sort((x, y) => (y.ratedAt || 0) - (x.ratedAt || 0)).slice(0, 12);
    if (!recent.length) {
      keepFocus(ratedEl, () => fill(ratedEl,
        h('div', { class: 'home-head' }, h('h2', { text: 'Recently rated' })),
        h('p', { class: 'todo-empty', text: 'Nothing rated yet. Search for an album in the bar at the top, or bring in ratings you already have.' }),
        h('div', { class: 'empty-actions' },
          h('button', { class: 'button button-primary', 'data-fk': 'search', onclick: () => $('find').focus() }, 'Search albums'),
          h('button', { class: 'button', 'data-fk': 'import', onclick: () => App.views.import.open('music') }, 'Import ratings'))));
      return;
    }
    /** The album's cover, where its record lands when you come to Home. */
    const landing = (a) => { const c = cover(a); c.dataset.slot = a.id; return c; };
    const wrap = h('div', { class: 'rises-wrap' },
      h('div', { class: 'rises' }, recent.map((a) => h('button', {
        class: `rise${isSingle(a) ? ' is-single' : ''}`, 'data-fk': `rise-${a.id}`, 'data-rec': a.id, title: `${a.title}, by ${a.artist}`,
        style: { '--up': (0.04 + (a.rating / 10) * 0.42).toFixed(3) }, onclick: () => Drawer.open(a.id),
      },
      h('span', { class: 'rise-art' }, disc(), landing(a)),
      h('span', { class: 'rise-text' },
        h('span', { class: 'rise-title', text: a.title }),
        h('span', { class: 'rise-artist', text: a.artist }),
        h('span', { class: 'rise-rating' }, starRow(a.rating, 'stars-sm'), a.ratedAt ? day(a.ratedAt) : ''))))));
    keepFocus(ratedEl, () => fill(ratedEl,
      h('div', { class: 'home-head' }, h('h2', { text: 'Recently rated' }),
        h('button', { class: 'link', 'data-fk': 'library', onclick: () => App.show('library') }, `Library, ${plural(App.albums.length, 'album')}`)),
      wrap));
    measureRises();
  }

  /** The horizon sits where the covers end, which depends on how tall the text under them is. */
  function measureRises() {
    const text = ratedEl.querySelector('.rise-text');
    const wrap = ratedEl.querySelector('.rises-wrap');
    if (text && wrap && text.offsetHeight) wrap.style.setProperty('--below', `${text.offsetHeight}px`);
  }

  // ------------------------------------------------------------- your taste
  function renderTaste() {
    const rated = App.albums.filter((a) => a.rating);
    const head = h('div', { class: 'home-head' }, h('h2', { text: 'Your taste' }),
      rated.length >= 3 && h('button', { class: 'link', 'data-fk': 'profile', onclick: () => App.show('taste') }, 'Taste profile'));
    if (!rated.length) {
      keepFocus(tasteEl, () => fill(tasteEl, head, h('p', { class: 'todo-empty', text: 'Every album you rate joins the map behind your record, in orbit around its genre.' })));
      return;
    }
    const avg = rated.reduce((s, a) => s + a.rating, 0) / rated.length / 2;
    const genres = Taste.groupBy(rated.filter((a) => a.genres.length), (a) => a.genres.slice(0, 4).map((g) => g.name)).sort((a, b) => b.count - a.count).slice(0, 3).map((g) => g.name);
    const mostly = genres.length ? ` Mostly ${genres.length > 1 ? `${genres.slice(0, -1).join(', ')} and ${genres[genres.length - 1]}` : genres[0]}.` : '';
    const counts = Array.from({ length: 10 }, (_, i) => rated.filter((a) => a.rating === i + 1).length);
    const max = Math.max(1, ...counts);
    keepFocus(tasteEl, () => fill(tasteEl, head,
      h('p', { class: 'taste-line' }, h('strong', { text: rated.length.toLocaleString() }), ` album${rated.length === 1 ? '' : 's'} rated, `, h('strong', { text: avg.toFixed(2) }), ` stars on average.${mostly}`),
      h('div', { class: 'spread', role: 'img', 'aria-label': `How you rate: ${counts.map((c, i) => `${(i + 1) / 2} stars ${c}`).join(', ')}` },
        counts.map((c, i) => h('div', { class: 'spread-col', title: `${formatRating(i + 1)} stars: ${plural(c, 'album')}` },
          h('i', { style: { height: `${Math.round((c / max) * 28)}px` } }),
          h('span', { text: (i + 1) % 2 === 0 ? `${(i + 1) / 2}★` : '' }))))));
  }

  // ---------------------------------------------------------------- updates
  let systemSig = '';
  function renderSystem(force = false) {
    const a = playingAlbum();
    const sig = JSON.stringify([active(), media.status, media.trackKey, a && [a.id, a.tracks.map((t) => [t.title, t.ms]), a.trackScores], listen.id, listen.data && listen.data.tracks]);
    if (force || sig !== systemSig) { systemSig = sig; layoutSystem(); }
    setState();
    renderNow();
    stage();
    settle();
  }

  /** The playing album's plays per song, for how bright each orbit is. */
  async function loadListening() {
    const a = playingAlbum();
    if (!a) { listen = { id: null, data: null }; return; }
    const id = a.id;
    if (listen.id !== id) listen = { id, data: null };
    const res = await eclipse.albums.listening(id);
    if (listen.id !== id) return;
    listen.data = res && res.ok ? res : null;
    if (App.active === 'home') renderSystem();
  }

  const loadInfo = debounce(async () => {
    const res = await eclipse.listening.home();
    if (!res || !res.ok) return;
    info = res;
    if (App.active === 'home') { renderTodo(); renderSystem(); }
  }, 200);

  /** Your friends: the song each has on, and what they rated last. Not there until you have one. */
  function renderFriends() {
    const parts = Friends.home();
    friendsEl.hidden = !parts;
    keepFocus(friendsEl, () => fill(friendsEl, ...(parts || [])));
  }

  function update() {
    renderSystem();
    renderQueue();
    renderTodo();
    renderRated();
    renderFriends();
    renderTaste();
  }

  // Arrow keys walk the orbits; Escape goes back to the playing song.
  orreryEl.addEventListener('keydown', (e) => {
    if (!orbits.length) return;
    const step = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (step) {
      const from = pinned !== null ? pinned : playingAt >= 0 ? playingAt : step > 0 ? -1 : orbits.length;
      pinned = Math.max(0, Math.min(orbits.length - 1, from + step));
      if (pinned === playingAt) pinned = null;
    } else if (e.key === 'Home') pinned = 0;
    else if (e.key === 'End') pinned = orbits.length - 1;
    else if (e.key === 'Escape' && pinned !== null) { pinned = null; e.stopPropagation(); } else return;
    e.preventDefault();
    hovered = null;
    paintOrbits();
    renderNow(true);
    stage();
  });

  // The clock moves once a second while music plays and this screen is showing.
  setInterval(() => { if (App.active === 'home' && active() && media.playing && !document.hidden) tick(); }, 1000);

  let lastAlbumId = null;
  function onMedia(state) {
    const was = media;
    media = state || { status: 'empty' };
    if (was.trackKey !== media.trackKey) { pinned = null; hovered = null; if (!active() || was.album !== media.album) artwork = ''; }
    const a = playingAlbum();
    if ((a ? a.id : null) !== lastAlbumId) { lastAlbumId = a ? a.id : null; loadListening(); }
    if (App.active === 'home') renderSystem();
  }

  eclipse.media.onState(onMedia);
  eclipse.media.onArtwork(({ trackKey, dataUrl }) => {
    if (trackKey && media.trackKey && trackKey !== media.trackKey) return;
    artwork = dataUrl || '';
    if (App.active === 'home') stage();
  });
  eclipse.media.get().then(({ state, artwork: art }) => {
    if (art && art.dataUrl) artwork = art.dataUrl;
    onMedia(state || { status: 'empty' });
  });
  eclipse.listening.onChange(() => { loadInfo(); loadListening(); });
  // Up next changed, or a record went over to another app.
  document.addEventListener('eclipse:queue', () => { if (App.active === 'home') { renderQueue(); renderSystem(); } });
  // The middle of the system plays a record now; out to the rim, it plays next. So does dropping it on the list.
  Drag.zone(orreryEl, Scene.dropAt);
  Drag.zone(queueEl, Drag.box(queueEl, 'next'));
  eclipse.library.onChange(() => loadInfo());
  Friends.onChange(() => { if (App.active === 'home') renderFriends(); });
  document.fonts.ready.then(measureRises);
  new ResizeObserver(measureRises).observe(ratedEl);

  App.register('home', {
    update,
    activate() { loadInfo(); loadListening(); },
  });
})();
