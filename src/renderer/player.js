'use strict';

/* global eclipse, App, Drawer, Unreleased, Playback, h, $, toast, starRow */

// On Home the record and its orbits show what's playing, so this strip is
// hidden there; everywhere else it is the way back to it.

// Now playing: whatever owns Windows media controls, with transport buttons
// and a one-click way to rate the album you're listening to.
(() => {
  const player = $('player');
  const img = $('player-img');
  const buttons = { playPause: $('btn-playpause'), next: $('btn-next'), previous: $('btn-previous') };
  const rateSlot = $('player-rate');
  let current = { status: 'loading' };
  let busy = false;
  let art = ''; // what the player itself sent for this song

  /** The library entry that's playing: an unreleased single by its song, an album you created by what the main process made of it, anything else by its album. */
  function playing() {
    if (current.status !== 'active') return null;
    const claimed = current.singleId || current.albumId;
    const mine = claimed ? App.byId.get(claimed) : null;
    return mine || (current.album ? App.findByKey(current.artist, current.album) : null);
  }

  /** The little record's label: the player's own picture, or your cover for the album when it sent none. */
  function renderArt() {
    const mine = playing();
    const src = current.status === 'active' ? art || (mine && mine.image) || '' : '';
    if (src) { if (img.getAttribute('src') !== src) img.src = src; img.classList.add('is-visible'); } else { img.classList.remove('is-visible'); img.removeAttribute('src'); }
  }

  /** How many records are waiting in Up next; clicking goes to Home, where the list is. */
  function upNext() {
    const n = Playback.queue.length;
    return n ? h('button', { class: 'player-next', title: 'Show Up next on Home', onclick: () => App.show('home') }, `Up next, ${n}`) : null;
  }

  function renderRate() {
    const next = upNext();
    if (current.status !== 'active') { rateSlot.replaceChildren(...(next ? [next] : [])); return; }
    const mine = playing();
    const put = (btn) => rateSlot.replaceChildren(...(next ? [next, btn] : [btn]));
    if (mine) {
      put(h('button', { class: 'player-rate-btn', onclick: () => Drawer.open(mine.id), title: `${mine.title}: open` },
        mine.rating ? starRow(mine.rating, 'stars-sm') : Unreleased.is(mine) ? 'Rate single' : 'Rate album'));
      return;
    }
    // No album came with it: a song that never came out can still be rated, as an unreleased single.
    if (!current.album) {
      put(h('button', { class: 'player-rate-btn', title: 'Add it as an unreleased single', onclick: () => Unreleased.fromPlaying(current, art) }, 'Rate this song'));
      return;
    }
    put(h('button', {
      class: 'player-rate-btn', disabled: busy,
      onclick: async () => {
        busy = true; renderRate();
        const res = await eclipse.albums.fromPlaying({ artist: current.artist, album: current.album });
        busy = false; renderRate();
        if (!res.ok) { toast(res.error || 'Couldn’t find that album'); return; }
        const tryOpen = (n) => (App.byId.has(res.id) ? Drawer.open(res.id) : n && setTimeout(() => tryOpen(n - 1), 60));
        tryOpen(30);
      },
    }, busy ? 'Finding album…' : 'Rate this album'));
  }

  function render(s) {
    current = s;
    const active = s.status === 'active' && !Playback.waiting(s);
    player.dataset.state = active ? 'active' : 'empty';
    player.dataset.playing = String(Boolean(active && s.playing));
    // A record Eclipse just opened in another app, which hasn't started there yet.
    const wait = !active && Playback.handoff && !Playback.handoff.seen ? Playback.handoff : null;
    $('player-title').textContent = active ? (s.title || 'Unknown title') : wait ? `Over to ${wait.provider}` : 'Nothing playing';
    $('player-sub').textContent = active
      ? [s.artist, s.album].filter(Boolean).join(', ')
      : wait ? `${wait.title} is open there. Press play if it hasn’t started.`
        : TOUCH.matches ? 'Hold a record, then drop it here.' : WEB ? 'Drag a record here to play it.' : 'Drag a record here to play it, or play something in another app.';
    buttons.playPause.disabled = !active || !s.canPlayPause;
    buttons.playPause.setAttribute('aria-label', active && s.playing ? 'Pause' : 'Play');
    buttons.next.disabled = !active || !s.canNext;
    buttons.previous.disabled = !active || !s.canPrevious;
    if (!active) art = '';
    renderRate();
    renderArt();
  }

  function renderArtwork({ trackKey, dataUrl }) {
    if (trackKey && current.trackKey && trackKey !== current.trackKey) return;
    art = dataUrl || '';
    renderArt();
  }

  for (const [action, btn] of Object.entries(buttons)) {
    btn.addEventListener('click', async () => {
      if (action === 'playPause' && current.status === 'active') {
        current = { ...current, playing: !current.playing };
        player.dataset.playing = String(current.playing);
      }
      const res = await eclipse.media.command(action);
      if (!res.ok) toast(res.error || 'That didn’t work');
    });
  }

  $('player-now').addEventListener('click', () => App.show('home'));

  eclipse.media.onState(render);
  eclipse.media.onArtwork(renderArtwork);
  eclipse.media.get().then(({ state, artwork }) => {
    if (state) render(state); else render({ status: 'empty' });
    if (artwork && artwork.dataUrl) renderArtwork(artwork);
  });
  // The library can arrive after the first song does, and ratings change under it.
  document.addEventListener('eclipse:library', () => { renderRate(); renderArt(); });
  document.addEventListener('eclipse:queue', () => render(current));
})();
