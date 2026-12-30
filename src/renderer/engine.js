'use strict';

/* global eclipse, App, Drawer, h, toast */
/* exported Playback */

// Playing music from Eclipse. A record plays by what the library has for it:
//
//  - songs with a file on this computer play here, in an audio element;
//  - an unreleased single added from SoundCloud or YouTube plays in that
//    service's embedded player (a frame Home shows as a small tile; the main
//    process drives it, since a page can't reach into another site's frame);
//  - music that's out opens in the service you chose (Spotify by default),
//    and Eclipse follows it through Windows media controls like anything else.
//
// What Eclipse plays itself is reported to the main process, which hands it to
// every screen as what's playing, in the same shape as another app's music.
// Up next is a list of records that Eclipse works through as each one ends.
const Playback = (() => {
  const audio = new Audio();
  audio.preload = 'auto';
  let frame = null;
  /** The embedded player's tile. Home gives it its place; it keeps playing while Home is hidden. */
  const embedEl = h('div', { class: 'embed', hidden: true });

  let cur = null;      // what Eclipse plays itself: { id, list: [track], at, turn, misses, since }
  let handoff = null;  // a record handed to another app: { id, track, since, seen, last, late, provider, title }
  let queue = [];      // Up next: [{ qid, id, track }]
  let outside = { status: 'empty' }; // what's playing, as every screen sees it
  let emb = null;      // the embedded player's last word: { paused, t, d, at, ad }
  let volume = 1;
  let provider = 'Spotify';
  let seq = 0;
  let turns = 0;
  let qids = 0;
  let saying = false;

  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const track = () => (cur ? cur.list[cur.at] : null);
  const isFile = () => { const t = track(); return Boolean(t && t.kind === 'file'); };
  const changed = () => document.dispatchEvent(new CustomEvent('eclipse:queue'));
  const songKey = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/\s+-\s+.*$/, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');

  // ------------------------------------------------------------- reporting
  function positionMs() {
    const t = track();
    if (!t) return 0;
    if (t.kind === 'file') return (audio.currentTime || 0) * 1000;
    return emb ? emb.t * 1000 + (emb.paused ? 0 : Date.now() - emb.at) : 0;
  }

  function report() {
    const t = track();
    if (!t) { eclipse.playback.report(null); return; }
    const file = t.kind === 'file';
    const durationMs = file ? (Number.isFinite(audio.duration) ? audio.duration * 1000 : t.ms) : emb && emb.d ? emb.d * 1000 : t.ms;
    eclipse.playback.report({
      id: cur.id, track: t.i, turn: cur.turn, source: t.kind,
      playing: file ? !audio.paused && !audio.ended : emb ? !emb.paused : true,
      positionMs: positionMs(), durationMs,
      canNext: cur.at < cur.list.length - 1 || queue.length > 0,
      ad: Boolean(emb && emb.ad),
    });
  }

  /** Report once things settle: several events often arrive together. */
  function say() {
    if (saying) return;
    saying = true;
    queueMicrotask(() => { saying = false; report(); });
  }

  /** Tell Windows what's on, so its media flyout and the keyboard's media keys know the song. */
  function session(t) {
    if (!('mediaSession' in navigator)) return;
    const a = cur ? App.byId.get(cur.id) : null;
    try {
      navigator.mediaSession.metadata = t && a
        ? new MediaMetadata({ title: t.title, artist: t.artist, album: a.title, artwork: (WEB ? /^(https|blob):/ : /^https:/).test(a.image || '') ? [{ src: a.image }] : [] })
        : null;
    } catch { /* a cover Windows can't use: it goes without */ }
  }

  // ------------------------------------------------------------- the players
  function unloadFrame() {
    if (frame) { frame.remove(); frame = null; }
    embedEl.hidden = true;
    emb = null;
  }

  function unloadAudio() {
    audio.pause();
    if (audio.getAttribute('src')) { audio.removeAttribute('src'); audio.load(); }
  }

  /** Start the track the record is at. */
  function start() {
    const t = track();
    cur.turn = String(++turns);
    cur.since = Date.now();
    emb = null;
    if (t.kind === 'file') {
      unloadFrame();
      // In a browser the file is a blob: address, which stops working with anything after it but a #.
      audio.src = `${t.url}${t.url.startsWith('blob:') ? '#' : '?'}turn=${cur.turn}`;
      audio.volume = volume;
      audio.play().catch(() => {}); // a file that can't be played says so through the element's error event
    } else {
      unloadAudio();
      if (frame) frame.remove();
      frame = h('iframe', { class: 'embed-frame', title: `${t.title}, playing from ${t.kind === 'youtube' ? 'YouTube' : 'SoundCloud'}`, allow: 'autoplay; encrypted-media', referrerpolicy: 'strict-origin-when-cross-origin', src: t.src });
      embedEl.prepend(frame);
      embedEl.dataset.service = t.kind;
      embedEl.hidden = false;
    }
    session(t);
    say();
    changed();
  }

  /** Stop what Eclipse is playing itself. Up next is left as it is. */
  function stop() {
    if (!cur) return;
    cur = null;
    unloadAudio();
    unloadFrame();
    session(null);
    report();
    changed();
  }

  /** The record's next song, or the next record. `auto` is the music getting there by itself. */
  function advance(auto) {
    if (cur && cur.at < cur.list.length - 1) { cur.at++; start(); return; }
    if (queue.length) { nextUp(); return; }
    if (auto) stop();
  }

  function nextUp() {
    const q = queue.shift();
    changed();
    if (!q) return;
    play(q, { auto: true }).then((ok) => { if (!ok && queue.length) nextUp(); });
  }

  /** A song that wouldn't play: say so, and move on unless nothing on the record plays. */
  function failed(message) {
    const t = track();
    if (!t) return;
    toast(message || `Couldn’t play ${t.title}. Its file may have moved, or it’s a kind Eclipse can’t play.`);
    cur.misses++;
    if (cur.misses >= cur.list.length) { stop(); return; }
    advance(true);
  }

  for (const ev of ['play', 'playing', 'pause', 'seeked', 'durationchange']) audio.addEventListener(ev, () => { if (isFile()) say(); });
  audio.addEventListener('ended', () => { if (isFile()) advance(true); });
  audio.addEventListener('error', () => { if (isFile() && audio.error) failed(); });

  // The embedded player, as the main process reads it twice a second.
  eclipse.playback.onEmbed((s) => {
    const t = track();
    if (!t || t.kind === 'file' || !s) return;
    const now = Date.now();
    if (!s.ready || s.failed) {
      // An upload that refuses to play inside another app, or never started: it goes to the browser.
      if (s.failed || now - cur.since > 20000) blocked(t);
      return;
    }
    const was = emb;
    emb = { paused: s.paused, t: s.t, d: s.d, at: now, ad: Boolean(s.ad) };
    if (!was) { eclipse.playback.embed('volume', volume); say(); return; }
    if (s.ended && !s.ad && now - cur.since > 1500) { advance(true); return; }
    const expected = was.t + (was.paused ? 0 : (now - was.at) / 1000);
    if (was.paused !== s.paused || was.ad !== emb.ad || Math.abs(was.d - s.d) > 0.5 || Math.abs(expected - s.t) > 1.5) say();
  });

  function blocked(t) {
    const id = cur.id;
    stop();
    toast(`${t.title} can’t play inside Eclipse, so it’s open in your browser.`);
    if (t.link) eclipse.openExternal(t.link);
    handoff = { id, track: t.i, since: Date.now(), seen: false, last: null, late: false, provider: 'your browser', title: t.title };
    changed();
  }

  // ---------------------------------------------------------------- controls
  function toggle() {
    const t = track();
    if (!t) return;
    if (t.kind === 'file') { if (audio.paused) audio.play().catch(() => {}); else audio.pause(); return; }
    const resume = emb ? emb.paused : false;
    eclipse.playback.embed(resume ? 'play' : 'pause');
    if (emb) { emb = { ...emb, t: positionMs() / 1000, paused: !resume, at: Date.now() }; say(); }
  }

  function setPlaying(on) {
    const t = track();
    if (!t) return;
    const playing = t.kind === 'file' ? !audio.paused : emb ? !emb.paused : true;
    if (playing !== on) toggle();
  }

  function seek(ms) {
    const t = track();
    if (!t) return;
    const to = Math.max(0, Number(ms) || 0) / 1000;
    if (t.kind === 'file') { audio.currentTime = to; return; }
    eclipse.playback.embed('seek', to);
    if (emb) { emb = { ...emb, t: to, at: Date.now() }; say(); }
  }

  function previous() {
    if (!cur) return;
    if (positionMs() > 4000 || cur.at === 0) { seek(0); return; }
    cur.at--;
    start();
  }

  function setVolume(v) {
    volume = Math.min(1, Math.max(0, Number(v) || 0));
    audio.volume = volume;
    if (frame) eclipse.playback.embed('volume', volume);
    saveVolume();
  }
  let volumeTimer = null;
  function saveVolume() {
    clearTimeout(volumeTimer);
    volumeTimer = setTimeout(() => eclipse.playback.setPrefs({ volume }), 400);
  }

  // The transport buttons, the global shortcuts and the main process all speak through here.
  eclipse.playback.onCommand(({ action }) => {
    if (action === 'playPause') toggle();
    else if (action === 'next') advance(false);
    else if (action === 'previous') previous();
    else if (action === 'pause') setPlaying(false);
    else if (action === 'play') setPlaying(true);
    else if (action === 'yield' || action === 'stop') stop(); // another app started playing, or the record left the library
  });

  if ('mediaSession' in navigator) {
    const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch { /* not offered here */ } };
    on('play', () => setPlaying(true));
    on('pause', () => setPlaying(false));
    on('previoustrack', previous);
    on('nexttrack', () => advance(false));
    on('seekto', (e) => { if (e && Number.isFinite(e.seekTime)) seek(e.seekTime * 1000); });
  }

  // ----------------------------------------------------------------- playing
  /**
   * Play a record now. `ref` is { id } for the whole record, { id, from } for
   * the record from one song on, or { id, track } for one song alone.
   * Resolves to whether something started (or opened in another app).
   */
  async function play(ref, { auto = false } = {}) {
    const mine = ++seq;
    if (!ref || !App.byId.has(ref.id)) return false;
    const res = await eclipse.playback.resolve(ref.id);
    if (mine !== seq) return false;
    if (!res || !res.ok) { toast((res && res.error) || 'That couldn’t be played'); return false; }
    provider = res.provider || provider;
    const one = Number.isInteger(ref.track) ? ref.track : null;
    const from = Number.isInteger(ref.from) ? ref.from : 0;
    const want = one !== null ? res.tracks.filter((t) => t.i === one) : res.tracks.filter((t) => t.i >= from);
    const here = want.filter((t) => t.kind);
    // Music that's out plays here only when Eclipse has most of it; otherwise the whole record goes to the service.
    if (here.length && (!res.released || one !== null || here.length * 2 >= want.length)) {
      handoff = null;
      if (cur) { unloadAudio(); unloadFrame(); }
      cur = { id: ref.id, list: here, at: 0, turn: '', misses: 0, since: Date.now() };
      start();
      const missing = want.length - here.length;
      if (missing && !auto) toast(`Playing ${plural(here.length, 'song')} of ${res.title}. ${missing === 1 ? 'One has' : `${missing} have`} nothing to play from yet.`);
      return true;
    }
    if (res.released) return hand(ref, res, one !== null ? one : from > 0 ? from : null);
    if (!auto) {
      toast(`${res.title} has nothing to play from yet. Attach its file or a link.`);
      Drawer.open(ref.id);
    }
    return false;
  }

  /** Open a record that's out in the service you chose, and follow it from there. */
  async function hand(ref, res, index) {
    stop();
    const t = index !== null ? res.tracks.find((x) => x.i === index) : null;
    const title = t ? t.title : res.title;
    handoff = { id: ref.id, track: t ? index : null, since: Date.now(), seen: false, last: null, late: false, provider: res.provider, title };
    changed();
    const mine = seq;
    const out = await eclipse.playback.open(ref.id, t ? index : null);
    if (mine !== seq) return true;
    if (!out || !out.ok) { handoff = null; changed(); toast((out && out.error) || `Couldn’t open ${res.provider}`); return false; }
    toast(out.exact ? `Opening ${title} in ${out.provider}` : `Looking for ${title} in ${out.provider}`);
    // A page can't see what another app is playing, so there is nothing to wait for.
    if (WEB) { handoff = null; changed(); }
    return true;
  }

  /** Whether what another app is playing is the record Eclipse handed it. */
  function isHanded(s) {
    if (!handoff || s.status !== 'active' || s.internal) return false;
    const a = App.byId.get(handoff.id);
    if (!a) return false;
    const claimed = s.albumId || s.singleId;
    const album = claimed ? App.byId.get(claimed) : s.album ? App.findByKey(s.artist, s.album) || (s.albumArtist ? App.findByKey(s.albumArtist, s.album) : null) : null;
    const song = handoff.track !== null && a.tracks[handoff.track] ? a.tracks[handoff.track].title : '';
    if (song) return songKey(song) === songKey(s.title) && (!album || album.id === a.id);
    return Boolean(album && album.id === a.id);
  }

  /**
   * Whether Eclipse is still waiting on a record it opened in another app.
   * Something left paused in a third app doesn't count as what's on.
   */
  function waiting(s) {
    if (!handoff || handoff.seen) return false;
    return !(s && s.status === 'active' && (s.playing || s.internal || isHanded(s)));
  }

  // A record in another app is over when its last song plays out (or stops at
  // its end). Then Up next goes on. If you put something else on yourself
  // midway, Up next waits instead of taking the player back.
  function watch() {
    if (!handoff) return;
    const s = outside;
    const now = Date.now();
    const a = App.byId.get(handoff.id);
    if (isHanded(s)) {
      const pos = (s.positionMs || 0) + (s.playing ? Math.max(0, now - (s.receivedAt || now)) : 0);
      const lastSong = handoff.track !== null || !a || a.tracks.length < 2 || songKey(a.tracks[a.tracks.length - 1].title) === songKey(s.title);
      const atEnd = lastSong && s.durationMs > 0 && pos >= s.durationMs - 8000;
      const firstSight = !handoff.seen;
      if (s.playing) handoff.seen = true;
      if (handoff.seen) {
        if (!s.playing && (atEnd || (handoff.late && pos < 2000))) { finish(true); return; }
        handoff.last = { lastSong, dur: s.durationMs || 0, pos, at: now, playing: s.playing };
        handoff.late = atEnd;
      }
      if (firstSight && handoff.seen) changed();
      return;
    }
    if (!handoff.seen) {
      // Never started there: stop waiting for it after a few minutes.
      if (now - handoff.since > 180000) finish(false);
      return;
    }
    const l = handoff.last;
    const reached = l ? l.pos + (l.playing ? now - l.at : 0) : 0;
    finish(Boolean(l && l.lastSong && l.dur > 0 && reached >= l.dur - 12000));
  }

  function finish(over) {
    handoff = null;
    changed();
    if (over && queue.length) nextUp();
  }

  eclipse.media.onState((s) => { outside = s || { status: 'empty' }; watch(); });
  eclipse.media.get().then(({ state }) => { if (state) outside = state; });
  setInterval(() => { if (handoff && !handoff.seen) watch(); }, 30000);

  // ----------------------------------------------------------------- Up next
  const nameOf = (ref) => {
    const a = App.byId.get(ref.id);
    const t = a && Number.isInteger(ref.track) ? a.tracks[ref.track] : null;
    return t ? t.title : a ? a.title : '';
  };

  /** Add a record (or one song) to Up next. With nothing on, it just plays. */
  function enqueue(ref) {
    if (!ref || !App.byId.has(ref.id)) return;
    const idle = !cur && !handoff && !(outside.status === 'active' && outside.playing);
    if (idle && !queue.length) { play(ref); return; }
    queue.push({ qid: ++qids, id: ref.id, track: Number.isInteger(ref.track) ? ref.track : null });
    toast(queue.length === 1 ? `${nameOf(ref)} plays next` : `${nameOf(ref)} added to Up next`);
    changed();
    if (cur) say();
  }

  /** Add several records to Up next, in order. They wait there, even with nothing on. */
  function enqueueAll(ids) {
    const list = ids.filter((id) => App.byId.has(id)).map((id) => ({ qid: ++qids, id, track: null })); if (!list.length) return;
    const idle = !cur && !handoff && !(outside.status === 'active' && outside.playing) && !queue.length;
    queue.push(...list); const text = `${plural(list.length, 'album')} added to Up next`;
    if (idle) toast(text, 'Start now', () => jump(list[0].qid)); else toast(text);
    changed();
    if (cur) say();
  }

  function remove(qid) {
    queue = queue.filter((q) => q.qid !== qid);
    changed();
    if (cur) say();
  }

  function clear() {
    queue = [];
    changed();
    if (cur) say();
  }

  /** Play something from Up next now; the rest keeps its order. */
  function jump(qid) {
    const q = queue.find((x) => x.qid === qid);
    if (!q) return;
    queue = queue.filter((x) => x !== q);
    changed();
    play(q);
  }

  /** Move one entry of Up next to where another is. */
  function move(qid, beforeQid) {
    const q = queue.find((x) => x.qid === qid);
    if (!q || qid === beforeQid) return;
    const rest = queue.filter((x) => x !== q);
    const at = rest.findIndex((x) => x.qid === beforeQid);
    rest.splice(at === -1 ? rest.length : at, 0, q);
    queue = rest;
    changed();
  }

  // A record removed from the library leaves Up next too.
  document.addEventListener('eclipse:library', () => {
    const kept = queue.filter((q) => App.byId.has(q.id));
    if (kept.length !== queue.length) { queue = kept; changed(); }
    if (handoff && !App.byId.has(handoff.id)) { handoff = null; changed(); }
  });

  /** How a library entry would play, in a few words, for its panel. */
  function sourceNote(a) {
    const sources = a.sources || [];
    const here = sources.filter(Boolean).length;
    const unreleased = /\bunreleased\b/i.test(a.type || '');
    const word = { file: `a file on ${HERE}`, youtube: 'YouTube, inside Eclipse', soundcloud: 'SoundCloud, inside Eclipse' };
    if (a.tracks.length === 1 && here) return `Plays from ${word[sources[0]]}`;
    if (here && here === a.tracks.length) return 'Plays from your files';
    if (here && (unreleased || here * 2 >= a.tracks.length)) return `${here} of ${a.tracks.length} songs play from your files`;
    if (unreleased) return 'Nothing to play it from yet';
    return here ? `Plays in ${provider}; ${plural(here, 'song')} from your files` : `Plays in ${provider}`;
  }

  eclipse.playback.prefs().then((p) => {
    if (!p || !p.ok) return;
    volume = p.volume;
    provider = p.providers[p.provider] || provider;
  });

  // In a browser, the lock screen, a headset's buttons and the keyboard's media keys reach the page itself.
  // (In the Windows app they come through the main process, above.)
  if (WEB && 'mediaSession' in navigator) {
    const on = (name, fn) => { try { navigator.mediaSession.setActionHandler(name, fn); } catch { /* not one this browser knows */ } };
    on('play', () => setPlaying(true));
    on('pause', () => setPlaying(false));
    on('previoustrack', () => previous());
    on('nexttrack', () => advance(false));
    on('seekto', (e) => { if (Number.isFinite(e.seekTime)) seek(e.seekTime * 1000); });
  }

  return {
    play, enqueue, enqueueAll, remove, clear, jump, move, stop, seek, toggle, setVolume, sourceNote, nameOf, embedEl,
    next: () => advance(false), previous,
    get queue() { return queue; },
    /** The record Eclipse handed to another app and is waiting on, or null: { id, provider, title, seen }. */
    get handoff() { return handoff; },
    waiting,
    get playing() { return cur ? { id: cur.id, track: track().i } : null; },
    get volume() { return volume; },
    get provider() { return provider; },
    set provider(name) { provider = name; },
  };
})();
