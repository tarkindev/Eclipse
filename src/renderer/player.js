'use strict';

/* global eclipse, App, Drawer, h, $, toast, starRow */

// Now playing: whatever owns Windows media controls, with transport buttons
// and a one-click way to rate the album you're listening to.
(() => {
  const player = $('player');
  const img = $('player-img');
  const buttons = { playPause: $('btn-playpause'), next: $('btn-next'), previous: $('btn-previous') };
  const rateSlot = $('player-rate');
  let current = { status: 'loading' };
  let busy = false;

  function renderRate() {
    if (current.status !== 'active' || !current.album) { rateSlot.replaceChildren(); return; }
    const mine = App.findByKey(current.artist, current.album);
    if (mine) {
      rateSlot.replaceChildren(h('button', { class: 'player-rate-btn', onclick: () => Drawer.open(mine.id), title: `${mine.title}: open` },
        mine.rating ? starRow(mine.rating, 'stars-sm') : 'Rate album'));
      return;
    }
    rateSlot.replaceChildren(h('button', {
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
    const active = s.status === 'active';
    player.dataset.state = active ? 'active' : 'empty';
    player.dataset.playing = String(Boolean(active && s.playing));
    $('player-title').textContent = active ? (s.title || 'Unknown title') : 'Nothing playing';
    $('player-sub').textContent = active
      ? [s.artist, s.album].filter(Boolean).join(' — ')
      : 'Music from Spotify, a browser or Media Player shows up here.';
    buttons.playPause.disabled = !active || !s.canPlayPause;
    buttons.playPause.setAttribute('aria-label', active && s.playing ? 'Pause' : 'Play');
    buttons.next.disabled = !active || !s.canNext;
    buttons.previous.disabled = !active || !s.canPrevious;
    renderRate();
  }

  function renderArtwork({ trackKey, dataUrl }) {
    if (trackKey && current.trackKey && trackKey !== current.trackKey) return;
    if (dataUrl) { img.src = dataUrl; img.classList.add('is-visible'); } else { img.classList.remove('is-visible'); img.removeAttribute('src'); }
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

  eclipse.media.onState(render);
  eclipse.media.onArtwork(renderArtwork);
  eclipse.media.get().then(({ state, artwork }) => {
    if (state) render(state); else render({ status: 'empty' });
    if (artwork && artwork.dataUrl) renderArtwork(artwork);
  });
  eclipse.library.onChange(() => renderRate());
})();
