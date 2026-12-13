'use strict';

/* global eclipse, App, Drawer, Share, WrappedStory, Haze, h, fill, toast, TOUCH */
/* exported Wrapped */

// Wrapped inside the app: the banner at the top of the Library while a year is
// in season (December and January), the full-window story, the card on the
// Taste profile that reopens past years, and the tags a year leaves on albums
// once you've opened it. The numbers come from the main process
// (src/main/wrapped.js); the slides are drawn by wrapped-story.js. Each slide
// plays a 30-second preview of the music it's about.
const Wrapped = (() => {
  let status = { years: [], tags: {}, next: 2026, progress: null };
  let shape = '';          // the parts of the status the views are drawn from
  let overlay = null;      // the open story: { year, el, host, story, token }
  let slot = null;         // where the Library puts the banner
  let banner = null;       // { year, el, canvas, haze, seen }
  const RM = matchMedia('(prefers-reduced-motion: reduce)');

  const MONTH_DAY = 'December 1';

  // ---------------------------------------------------------------------------
  // Status and tags
  // ---------------------------------------------------------------------------
  function setStatus(next) {
    if (!next || !Array.isArray(next.years)) return;
    status = next;
    progressNote();
    const now = JSON.stringify([next.years, next.tags]);
    if (now === shape) return;
    shape = now;
    renderBanner();
    const view = App.views[App.active];
    if (view && view.update) view.update();
    Drawer.refresh();
  }

  /** Tags Wrapped gave an album, most notable first. Empty until that year's Wrapped has been opened. */
  const tagsFor = (id) => status.tags[id] || [];

  function pill(tag, full = false) {
    return h('span', { class: 'wrapped-pill', title: full ? null : `${tag.label}, Wrapped ${tag.year}`, text: tag.short });
  }

  /** The one tag an album's Library card carries. */
  function cardPill(id) {
    const tags = tagsFor(id);
    return tags.length ? pill(tags[0]) : null;
  }

  // ---------------------------------------------------------------------------
  // The banner: live haze sweeping across, the year set in dark ink over it
  // ---------------------------------------------------------------------------
  const inSeason = () => status.years.find((y) => y.inSeason && y.state === 'ready' && !y.hidden) || null;

  function logoMark() {
    return h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
      h('circle', { cx: '12', cy: '12', r: '9', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6' }),
      h('circle', { cx: '14.2', cy: '10.4', r: '7', fill: 'currentColor' }));
  }

  function renderBanner() {
    if (!slot) return;
    const y = inSeason();
    if (!y) { banner = null; fill(slot); return; }
    if (banner && banner.year === y.year && banner.seen === y.seen && slot.contains(banner.el)) return;

    const canvas = h('canvas', { class: 'wb-haze', 'aria-hidden': 'true' });
    const open = h('button', { class: 'wb-open', 'aria-label': `${y.seen ? 'Watch' : 'Open'} your ${y.year} Wrapped`, onclick: () => openStory(y.year) },
      h('span', { class: 'wb-brand' }, logoMark(), 'Eclipse'),
      h('span', { class: 'wb-title' }, h('span', { class: 'wb-year', text: String(y.year) }), ' Wrapped'),
      h('span', { class: 'wb-sub', text: y.seen ? 'Watch it again, or share a slide.' : 'Your year in albums is ready.' }),
      h('span', { class: 'wb-go' }, y.seen ? 'Watch again' : 'Open',
        h('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true' },
          h('path', { d: 'M9 6l6 6-6 6', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))));
    const hide = h('button', {
      class: 'wb-hide', 'aria-label': 'Hide this banner', title: 'Hide. Wrapped stays on your Taste profile.',
      onclick: async () => { setStatus(await eclipse.wrapped.hide(y.year, true)); toast('Hidden. Your Wrapped stays on the Taste profile.'); },
    }, h('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true' },
      h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round' })));
    const el = h('section', { class: 'wrapped-banner', 'aria-label': `${y.year} Wrapped` }, canvas, h('span', { class: 'wb-moon', 'aria-hidden': 'true' }), open, hide);
    fill(slot, el);
    banner = { year: y.year, seen: y.seen, el, canvas, text: open.querySelector('.wb-title'), sub: open.querySelector('.wb-sub'), haze: Haze.create(canvas), w: 0, h: 0, ink: 0 };
    if (!banner.haze.ok) el.classList.add('is-flat'); // no WebGL: a still gradient instead
    document.fonts.load('italic 900 40px Fraunces').then(() => { if (banner) banner.w = 0; }, () => {}); // measure again in the real typeface
    drawBanner(performance.now(), true);
  }

  // The banner is 200 haze units tall however large it is drawn. Moonlight sits
  // under the words (it is sized to them, so the dark ink always has light
  // behind it), then the haze cools through violet, magenta and ember into
  // night, where the eclipsed disc hangs.
  function drawBanner(now, force = false) {
    const b = banner;
    if (!b || !b.haze.ok || !b.el.isConnected) return;
    const w = b.el.clientWidth; const hgt = b.el.clientHeight;
    if (!w || !hgt) return; // the Library isn't showing
    if (w !== b.w || hgt !== b.h) {
      b.w = w; b.h = hgt;
      b.haze.resize(w, hgt);
      const left = b.el.getBoundingClientRect().left;
      b.ink = Math.max(b.text.getBoundingClientRect().right, b.sub.getBoundingClientRect().right) - left;
      b.el.classList.toggle('is-narrow', w - b.ink < 300);
      force = true;
    }
    const still = RM.matches;
    if (still && !force) return;
    const t = still ? 0 : now / 1000;
    const scale = hgt / 200;
    const W = w / scale;
    const ink = b.ink / scale + 30;            // where the words end
    const rest = Math.max(120, W - ink);       // what's left for the colors
    const sway = (speed, phase) => Math.sin(t * speed + phase);
    const blobs = [
      [ink / 2 - 60 + 14 * sway(0.11, 0), 100 + 10 * sway(0.17, 1.3), ink / 2 + 215, 330, 1],
      [ink + rest * 0.2 + 40 * sway(0.09, 2.1), 20 + 30 * sway(0.13, 0.4), rest * 0.26, 110, 0.84],
      [ink + rest * 0.34 + 36 * sway(0.07, 4), 200 + 24 * sway(0.12, 2.2), rest * 0.24, 90, 0.68],
      [ink + rest * 0.56 + 26 * sway(0.1, 5.2), 60 + 34 * sway(0.08, 3.1), rest * 0.16, 84, 0.52],
    ];
    if (!b.el.classList.contains('is-narrow')) { const r = 66 + 5 * sway(0.4, 0); blobs.push([W - 0.1 * W, 100, r, r, 0.6]); }
    b.haze.draw({ column: { x: 0, y: 0, scale }, blobs, off: [3.1 + t * 0.004, 0.7], soft: 110, time: t, grain: still ? 0 : Math.floor(t * 12) });
  }

  let lastFrame = 0;
  function bannerLoop(now) {
    requestAnimationFrame(bannerLoop);
    // 30 frames a second is plenty for something this slow; nothing is drawn behind the story.
    if (!banner || overlay || now - lastFrame < 33) return;
    lastFrame = now;
    drawBanner(now);
  }
  requestAnimationFrame(bannerLoop);

  /** The Library gives the banner a place to live. */
  function attachBanner(el) {
    slot = el;
    renderBanner();
  }

  // ---------------------------------------------------------------------------
  // The story, over the whole window
  // ---------------------------------------------------------------------------
  function progressNote() {
    if (!overlay || !overlay.waiting) return;
    const sub = overlay.story.root.querySelector('.note .sub');
    const p = status.progress;
    if (sub && p && p.year === overlay.year) sub.textContent = `Looking up the albums you played… ${Math.min(p.done + 1, p.total)} of ${p.total}`;
  }

  // ---------------------------------------------------------------------------
  // Sound: each slide plays 30 seconds of the music it's about
  // ---------------------------------------------------------------------------
  // The main process finds and downloads the clips; here they play through Web
  // Audio. That keeps Eclipse out of Windows' media controls, so the player bar
  // and the play log go on following your real player.
  const SOUND_KEY = 'eclipse.wrapped.sound';
  const VOLUME = 0.85;
  const SOURCES = { itunes: 'Apple Music', deezer: 'Deezer' };
  let soundOn = localStorage.getItem(SOUND_KEY) !== 'off';
  let audio = null;      // { ctx, master }, made the first time a song plays
  let voice = null;      // the clip playing now: { source, gain }
  let songTicket = 0;    // only the newest slide's song gets to start
  let nowPlaying = null; // { scene, title, artist, source }
  let settled = true;    // false while a slide's song is being fetched

  function audioGraph() {
    if (!audio) {
      const ctx = new AudioContext();
      const master = ctx.createGain();
      master.connect(ctx.destination);
      audio = { ctx, master };
    }
    if (audio.ctx.state === 'suspended' && !document.hidden) audio.ctx.resume().catch(() => {});
    return audio;
  }

  /** Fade out whatever is playing. */
  function hush(seconds = 0.7) {
    const v = voice;
    voice = null;
    if (!v) return;
    const t = audio.ctx.currentTime;
    v.gain.gain.cancelAndHoldAtTime(t);
    v.gain.gain.linearRampToValueAtTime(0, t + seconds);
    v.source.onended = () => { v.source.disconnect(); v.gain.disconnect(); };
    v.source.stop(t + seconds + 0.05);
  }

  function speaker(on) {
    return h('svg', { viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' },
      h('path', { d: 'M4 9.5h3.2L12 5.5v13l-4.8-4H4z', fill: 'currentColor' }),
      h('path', { d: on ? 'M15.5 9a4.2 4.2 0 010 6M17.8 6.5a7.6 7.6 0 010 11' : 'M15.5 9.5l5 5M20.5 9.5l-5 5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round' }));
  }

  function drawSoundButton() {
    if (!overlay) return;
    const b = overlay.soundBtn;
    fill(b, speaker(soundOn));
    b.setAttribute('aria-label', soundOn ? 'Turn the music off' : 'Turn the music on');
    b.setAttribute('aria-pressed', String(soundOn));
    b.title = soundOn ? 'Music on (M)' : 'Music off (M)';
  }

  /** The line that names the song, top left. */
  function showSong(info) {
    nowPlaying = info;
    if (!overlay) return;
    const el = overlay.songEl;
    el.classList.toggle('is-on', Boolean(info));
    if (!info) return; // the last name stays while it fades
    fill(el,
      h('svg', { viewBox: '0 0 24 24', width: '14', height: '14', 'aria-hidden': 'true' },
        h('path', { d: 'M9 17.5V6l10-2v11.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
        h('circle', { cx: '6.5', cy: '17.5', r: '2.5', fill: 'currentColor' }), h('circle', { cx: '16.5', cy: '15.5', r: '2.5', fill: 'currentColor' })),
      h('span', { class: 'ws-text' }, h('span', { class: 'ws-title', text: info.title }), h('span', { class: 'ws-artist', text: info.artist })),
      h('span', { class: 'ws-from', text: `Preview · ${SOURCES[info.source] || ''}` }));
  }

  /** Start the song for a slide, and get the next two ready. */
  async function playFor(scene) {
    const o = overlay;
    const ticket = ++songTicket;
    if (!o || !soundOn || !scene) { hush(); showSong(null); settled = true; return; }
    settled = false;
    // The last slide's song plays on for a moment while this one arrives, then gives way.
    const giveWay = setTimeout(() => { if (ticket === songTicket) { hush(1.2); showSong(null); } }, 1500);
    let res = null; let buffer = null;
    try {
      res = await eclipse.wrapped.song(o.year, scene);
      if (res && res.ok && res.data && ticket === songTicket) {
        const b = res.data;
        buffer = await audioGraph().ctx.decodeAudioData(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      }
    } catch (err) {
      console.error('Wrapped: that song preview could not be played.', err);
    }
    clearTimeout(giveWay);
    if (ticket !== songTicket) return; // another slide came up meanwhile
    hush();
    settled = true;
    if (!buffer || overlay !== o || !soundOn) { showSong(null); return; }
    const { ctx, master } = audioGraph();
    master.gain.value = res.quiet ? 0.0004 : 1;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(VOLUME, ctx.currentTime + 1.2);
    source.connect(gain).connect(master);
    source.start();
    voice = { source, gain };
    showSong({ scene, title: res.title, artist: res.artist, source: res.source });

    const ids = o.story.ids;
    for (const next of ids.slice(ids.indexOf(scene) + 1).slice(0, 2)) {
      if (overlay !== o || ticket !== songTicket) return;
      await eclipse.wrapped.song(o.year, next, 'fetch').catch(() => {});
    }
  }

  /** Look every slide's song up in the background, in story order, so none keeps a slide waiting. */
  async function findSongs(o) {
    if (o.finding) return;
    o.finding = true;
    for (const id of o.story.ids) {
      if (overlay !== o || !soundOn) break;
      await eclipse.wrapped.song(o.year, id, 'find').catch(() => {});
    }
    o.finding = false;
  }

  /** Sound on: your own player waits, and this slide's song starts. Off: the reverse. */
  function setSound(on) {
    soundOn = Boolean(on);
    localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off');
    drawSoundButton();
    if (!overlay || !overlay.slide) return;
    eclipse.wrapped.player(soundOn);
    playFor(overlay.slide.id);
    if (soundOn) findSongs(overlay);
  }

  // Minimized or hidden: the music waits with the story.
  document.addEventListener('visibilitychange', () => {
    if (!audio) return;
    if (document.hidden) audio.ctx.suspend().catch(() => {}); else if (overlay) audio.ctx.resume().catch(() => {});
  });

  function closeStory() {
    if (!overlay) return;
    const o = overlay;
    overlay = null;
    songTicket++;
    hush(0.4);
    nowPlaying = null;
    settled = true;
    eclipse.wrapped.player(false); // start again whatever opening the story paused
    o.story.destroy();
    o.el.remove();
    document.removeEventListener('keydown', onKey, true);
    for (const el of o.inerted) el.inert = false;
    eclipse.wrapped.chrome(false);
    if (o.lastFocus && document.contains(o.lastFocus)) o.lastFocus.focus();
  }

  function onKey(e) {
    if (!overlay || document.querySelector('dialog[open]')) return;
    const story = overlay.story;
    const onButton = e.target instanceof HTMLButtonElement;
    if (e.key === 'Escape') closeStory();
    else if (e.key === 'ArrowRight' || ((e.key === ' ' || e.key === 'Enter') && !onButton)) story.next();
    else if (e.key === 'ArrowLeft') story.prev();
    else if (e.key === 'Home' || e.key === 'r' || e.key === 'R') story.show(0);
    else if (e.key === 'End') story.show(story.total - 1);
    else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.altKey && !e.metaKey) setSound(!soundOn);
    else return;
    e.preventDefault();
    e.stopPropagation(); // the album panel behind also listens for Escape
  }

  async function openStory(year) {
    if (overlay) return;
    Drawer.close();
    const host = h('div', { class: 'wrapped-host' });
    const shareBtn = h('button', { class: 'wrapped-button wrapped-share', disabled: true, onclick: () => shareSlide() }, Share.icon(15), 'Share slide');
    const soundBtn = h('button', { class: 'wrapped-button wrapped-sound', onclick: () => setSound(!soundOn) });
    const songEl = h('p', { class: 'wrapped-song' });
    const closeBtn = h('button', { class: 'wrapped-button wrapped-close', 'aria-label': 'Close Wrapped', onclick: closeStory },
      h('svg', { viewBox: '0 0 24 24', width: '16', height: '16', 'aria-hidden': 'true' },
        h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })));
    const hint = h('p', { class: 'wrapped-hint', text: TOUCH.matches ? 'Tap to continue, tap the left edge to go back' : 'Click or press → to continue, ← to go back, Esc to close' });
    const el = h('div', { class: 'wrapped-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Wrapped ${year}`, tabindex: '-1' },
      host, h('div', { class: 'wrapped-drag' }), songEl, hint, h('div', { class: 'wrapped-chrome' }, shareBtn, soundBtn, closeBtn));
    const inerted = [...document.querySelectorAll('.titlebar, .shell, .player')].filter((x) => !x.inert);
    const lastFocus = document.activeElement;
    for (const x of inerted) x.inert = true;
    document.body.append(el);
    document.addEventListener('keydown', onKey, true);
    eclipse.wrapped.chrome(true);
    el.focus({ preventScroll: true });

    const token = {};
    const waitingStory = WrappedStory.mount(host, null, { note: { say: 'Gathering your year…', sub: 'One moment.' } });
    overlay = { year, el, host, story: waitingStory, token, inerted, lastFocus, waiting: true, shareBtn, soundBtn, songEl, slide: null, finding: false };
    drawSoundButton();

    const res = await eclipse.wrapped.get(year);
    if (!overlay || overlay.token !== token) return;
    overlay.waiting = false;
    overlay.story.destroy();
    if (!res || !res.ok || res.data.thin) {
      const say = res && res.ok ? `There isn’t enough from ${year} for a Wrapped.` : 'This Wrapped couldn’t be opened.';
      const sub = res && res.ok ? 'It needs at least 3 albums rated that year, or an hour of listening history between January and November.' : (res && res.error) || '';
      overlay.story = WrappedStory.mount(host, null, { note: { say, sub } });
      return;
    }
    if (soundOn) eclipse.wrapped.player(true); // whatever is playing waits while the story has the sound
    let started = false;
    const mounted = WrappedStory.mount(host, res.data, {
      onScene(info) {
        if (!overlay || overlay.token !== token) return;
        overlay.slide = info;
        if (info.index > 0) hint.classList.add('is-gone');
        if (started) playFor(info.id);
      },
      async rate(album, stars) {
        const done = await eclipse.wrapped.rate({ id: album.id, artist: album.artist, title: album.title }, stars);
        return Boolean(done && done.ok);
      },
    });
    overlay.story = mounted;
    const shown = await overlay.story.ready;
    if (!overlay || overlay.token !== token) return;
    shareBtn.disabled = !shown;
    // The first slide is up before the story is known here, so its song starts now.
    started = true;
    if (shown && overlay.slide) { playFor(overlay.slide.id); if (soundOn) findSongs(overlay); }
    // Opening it is what lets its tags show in the library.
    setStatus(await eclipse.wrapped.seen(year));
  }

  function shareSlide() {
    if (!overlay || !overlay.slide) return;
    Share.open('wrapped', { year: overlay.year, scene: overlay.slide.id, label: overlay.slide.label });
  }

  // ---------------------------------------------------------------------------
  // Taste profile: every year that's out
  // ---------------------------------------------------------------------------
  function tasteCard() {
    const rows = status.years.map((y) => {
      const c = y.counts;
      const what = y.state === 'ready'
        ? [c && c.rated ? `${c.rated.toLocaleString()} albums rated` : '', c && c.plays ? `${c.plays.toLocaleString()} plays` : '', c && c.reviews ? `${c.reviews.toLocaleString()} reviews` : ''].filter(Boolean).join(', ')
        : y.state === 'thin' ? 'Not enough from this year: Wrapped needs 3 albums rated in it, or an hour of listening history.'
          : 'Being put together…';
      return h('li', { class: 'profile-row' },
        h('div', { class: 'result-text' },
          h('span', { class: 'result-title wrapped-year-title' }, `${y.year} Wrapped`, y.seen && tagCount(y.year) > 0 && h('span', { class: 'muted', text: `, ${tagCount(y.year)} album${tagCount(y.year) === 1 ? '' : 's'} tagged` })),
          h('span', { class: 'result-sub', text: what })),
        y.state === 'ready' && y.inSeason && y.hidden && h('button', { class: 'button button-quiet', onclick: async () => setStatus(await eclipse.wrapped.hide(y.year, false)) }, 'Show banner'),
        y.state === 'ready' && h('button', { class: 'button', onclick: () => openStory(y.year) }, y.seen ? 'Watch again' : 'Open'));
    });
    return h('section', { class: 'card wrapped-card', 'aria-label': 'Wrapped' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Wrapped' }), h('span', { class: 'muted', text: 'Your year in albums, January to November' })),
      rows.length > 0 && h('ul', { class: 'profile-list' }, rows),
      h('p', { class: 'muted', text: `Your ${status.next} Wrapped arrives on ${MONTH_DAY}, ${status.next}.` }));
  }

  function tagCount(year) {
    let n = 0;
    for (const list of Object.values(status.tags)) if (list.some((t) => t.year === year)) n++;
    return n;
  }

  eclipse.wrapped.onChange(setStatus);
  eclipse.wrapped.status().then(setStatus);

  return { open: openStory, close: closeStory, attachBanner, tagsFor, pill, cardPill, tasteCard, get status() { return status; }, get isOpen() { return Boolean(overlay); },
    /** Where the music stands: whether it's on, whether the current slide's song has settled, and what's playing. */
    get sound() { return { on: soundOn, settled, playing: nowPlaying }; } };
})();
