'use strict';

/* global App, Playback, h, $ */
/* exported Drag */

// Picking up a record. Anything that stands for a library entry (a card, a
// cover, a track in the album panel) can be dragged onto the player: on the
// record to play it now, on its orbits to play it next. On Home the player is
// the orbit system itself. On the other screens the strip at the bottom rises
// into a small one for as long as you're holding a record.
//
// A draggable element carries data-rec (the entry's id) and, for one song,
// data-rec-track (its place in the track list). Screens register where records
// can be dropped with Drag.zone().
const Drag = (() => {
  const START = 7; // pixels the pointer travels before a press becomes a drag
  const zones = [];
  let press = null; // { src, ref, x, y }
  let drag = null;  // { ref, src, zone, kind }

  const ghostArt = h('span', { class: 'drag-art' });
  const ghostTitle = h('strong');
  const ghostHint = h('span');
  const ghost = h('div', { class: 'drag-ghost', 'aria-hidden': 'true', hidden: true },
    h('span', { class: 'drag-disc' }, ghostArt, h('i')),
    h('span', { class: 'drag-text' }, ghostTitle, ghostHint));
  document.body.append(ghost);

  // The dock: the strip's record, risen into a small orbit system to drop on.
  const dockArt = h('span', { class: 'dock-art' });
  const dockTitle = h('strong', { class: 'dock-title' });
  const dockSub = h('span', { class: 'dock-sub' });
  const dockOrrery = h('div', { class: 'dock-orrery' },
    h('svg', { viewBox: '0 0 160 160' },
      h('circle', { class: 'dock-ring', cx: '80', cy: '80', r: '74' }),
      h('circle', { class: 'dock-ring dock-ring-inner', cx: '80', cy: '80', r: '58' }),
      h('circle', { class: 'dock-vinyl', cx: '80', cy: '80', r: '40' })),
    h('span', { class: 'dock-label' }, dockArt, h('i')));
  const dock = h('div', { class: 'dock', 'aria-hidden': 'true' }, dockOrrery, h('div', { class: 'dock-text' }, dockTitle, dockSub));
  document.body.append(dock);

  /** A round drop target: the middle (`now` of its radius) plays now, the rest out to `next` plays next. */
  function radial(el, now, next) {
    return (x, y) => {
      const r = el.getBoundingClientRect();
      if (!r.width) return '';
      const d = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2)) / (r.width / 2);
      return d <= now ? 'now' : d <= next ? 'next' : '';
    };
  }

  /** A rectangular drop target that does one thing. */
  function box(el, kind) {
    return (x, y) => {
      const r = el.getBoundingClientRect();
      return r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? kind : '';
    };
  }

  /** Register a place to drop records: `hit(x, y)` answers 'now', 'next' or ''. The element gets data-over while a record is over it. */
  function zone(el, hit) { zones.push({ el, hit }); }
  zone(dockOrrery, radial(dockOrrery, 0.56, 1.12));

  function refOf(el) {
    const id = el.dataset.rec;
    if (!id || !App.byId.has(id)) return null;
    const t = el.dataset.recTrack;
    return t != null && t !== '' && Number.isInteger(Number(t)) ? { id, track: Number(t) } : { id };
  }

  function setOver(z, kind) {
    if (drag.zone && drag.zone !== z) delete drag.zone.el.dataset.over;
    drag.zone = z;
    drag.kind = kind;
    if (z) z.el.dataset.over = kind;
    ghost.dataset.over = kind || '';
    ghostHint.textContent = kind === 'now' ? 'Play now' : kind === 'next' ? 'Play next' : 'Drop it on the player';
    // Over the dock, the dock says what a drop does, so the record travels without its caption.
    if (z && z.el === dockOrrery) { dock.dataset.over = kind; ghost.dataset.docked = ''; } else { delete dock.dataset.over; delete ghost.dataset.docked; }
    dockTitle.textContent = dock.dataset.over === 'now' ? 'Play now' : dock.dataset.over === 'next' ? 'Play next' : 'Drop it on the record';
    dockSub.textContent = dock.dataset.over === 'next' ? `After ${Playback.queue.length ? 'what’s already up next' : 'what’s playing'}`
      : dock.dataset.over === 'now' ? 'It takes the place of what’s playing' : 'to play it now, or on its orbit to play it next';
  }

  function begin(e) {
    const { src, ref } = press;
    const a = App.byId.get(ref.id);
    if (!a) { press = null; return; }
    drag = { ref, src, zone: null, kind: '' };
    const img = a.image && h('img', { src: a.image, alt: '', referrerpolicy: 'no-referrer' });
    if (img) img.addEventListener('error', () => img.remove());
    ghostArt.replaceChildren(...(img ? [img] : []));
    ghostTitle.textContent = Playback.nameOf(ref);
    ghost.hidden = false;
    ghost.classList.remove('is-dropped');
    // The dock's record shows what's on now, as the strip does.
    const strip = $('player-img');
    const on = strip && strip.classList.contains('is-visible') ? strip.getAttribute('src') : '';
    dockArt.replaceChildren(...(on ? [h('img', { src: on, alt: '', referrerpolicy: 'no-referrer' })] : []));
    document.body.dataset.dragging = Number.isInteger(ref.track) ? 'song' : 'record';
    src.classList.add('is-lifted');
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    setOver(null, '');
    move(e);
  }

  function move(e) {
    ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    for (const z of zones) {
      if (!z.el.getClientRects().length) continue; // on a screen that isn't showing
      const kind = z.hit(e.clientX, e.clientY);
      if (kind) { if (drag.zone !== z || drag.kind !== kind) setOver(z, kind); return; }
    }
    if (drag.zone) setOver(null, '');
  }

  function end(drop) {
    const d = drag;
    drag = null;
    press = null;
    if (!d) return;
    if (d.zone) delete d.zone.el.dataset.over;
    delete dock.dataset.over;
    delete document.body.dataset.dragging;
    d.src.classList.remove('is-lifted');
    if (drop && d.kind) {
      ghost.classList.add('is-dropped');
      setTimeout(() => { ghost.hidden = true; }, 220);
      if (d.kind === 'now') Playback.play(d.ref); else Playback.enqueue(d.ref);
    } else {
      ghost.hidden = true;
    }
    // The press that ended the drag isn't also a click on what was under it.
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', swallow, true);
    setTimeout(() => window.removeEventListener('click', swallow, true), 60);
  }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || drag) return;
    const src = e.target.closest('[data-rec]');
    if (!src) return;
    // A control inside a row (a score, a remove button) is pressed, not picked up.
    const control = e.target.closest('button, a, input, textarea, select, [role="slider"], [role="radio"]');
    if (control && control !== src && src.contains(control)) return;
    const ref = refOf(src);
    if (ref) press = { src, ref, x: e.clientX, y: e.clientY };
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (drag) { e.preventDefault(); move(e); return; }
    if (!press) return;
    if (!(e.buttons & 1)) { press = null; return; }
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) >= START) begin(e);
  });
  window.addEventListener('pointerup', () => { if (drag) end(true); else press = null; });
  window.addEventListener('pointercancel', () => end(false));
  window.addEventListener('blur', () => end(false));
  window.addEventListener('keydown', (e) => { if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); } }, true);
  // The browser's own drag (of a cover image, of selected text) would get in the way.
  document.addEventListener('dragstart', (e) => { if (e.target.closest && e.target.closest('[data-rec]')) e.preventDefault(); });

  return { zone, radial, box };
})();
