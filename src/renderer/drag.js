'use strict';

/* global App, Playback, h, $ */
/* exported Drag */

// Picking up a record. Anything that stands for a library entry (a card, a
// cover, a track in the album panel) can be dragged onto the player: on the
// record to play it now, on its orbits to play it next. On Home the player is
// the orbit system itself. On the other screens the strip at the bottom rises
// into a small one for as long as you're holding a record.
//
// With a mouse a record is picked up by dragging it. Under a finger a drag
// scrolls the page, so there a record is picked up by resting on it a moment.
//
// A draggable element carries data-rec (the entry's id) and, for one song,
// data-rec-track (its place in the track list). Screens register where records
// can be dropped with Drag.zone().
const Drag = (() => {
  const START = 7;  // pixels the pointer travels before a press becomes a drag
  const HOLD = 380; // ms a finger rests on a record before it lifts
  const SLIP = 10;  // pixels a resting finger may wander meanwhile; further and it's scrolling
  const RISE = 30;  // pixels a held record sits above the finger, so it can be seen
  const zones = [];
  let press = null; // { src, ref, x, y, timer }; timer only under a finger
  let drag = null;  // { ref, src, zone, kind, touch }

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
    drag = { ref, src, zone: null, kind: '', touch: Boolean(press.timer) };
    if (drag.touch) ghost.dataset.touch = ''; else delete ghost.dataset.touch;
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
    reveal();
    move(e);
  }

  /** On Home the player is at the top of the page: if it has scrolled away, bring it back to be dropped on. */
  function reveal() {
    const home = $('view-home');
    if (document.body.dataset.view !== 'home' || !home.scrollTop) return;
    const system = home.querySelector('.orrery');
    if (system && system.getBoundingClientRect().bottom < home.getBoundingClientRect().top + system.offsetHeight / 2) home.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function move(e) {
    // Under a finger the record rides just above it, and lands where it is seen to be.
    const x = e.clientX; const y = e.clientY - (drag.touch ? RISE : 0);
    ghost.style.transform = `translate(${x}px, ${y}px)`;
    for (const z of zones) {
      if (!z.el.getClientRects().length) continue; // on a screen that isn't showing
      const kind = z.hit(x, y);
      if (kind) { if (drag.zone !== z || drag.kind !== kind) setOver(z, kind); return; }
    }
    if (drag.zone) setOver(null, '');
  }

  function letGo() {
    if (press) clearTimeout(press.timer);
    press = null;
  }

  function end(drop) {
    const d = drag;
    drag = null;
    letGo();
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
    letGo();
    const src = e.target.closest('[data-rec]');
    if (!src) return;
    // A control inside a row (a score, a remove button) is pressed, not picked up.
    const control = e.target.closest('button, a, input, textarea, select, [role="slider"], [role="radio"]');
    if (control && control !== src && src.contains(control)) return;
    const ref = refOf(src);
    if (!ref) return;
    press = { src, ref, x: e.clientX, y: e.clientY, timer: 0 };
    if (e.pointerType !== 'touch') return;
    const held = press;
    press.timer = setTimeout(() => {
      if (press !== held || drag) return;
      begin({ clientX: held.x, clientY: held.y });
      if (drag && navigator.vibrate) navigator.vibrate(12);
    }, HOLD);
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (drag) { e.preventDefault(); move(e); return; }
    if (!press) return;
    const far = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (press.timer) { if (far > SLIP) letGo(); return; }
    if (!(e.buttons & 1)) { press = null; return; }
    if (far >= START) begin(e);
  });
  // A held record moves with the finger; the page under it stays where it is.
  document.addEventListener('touchmove', (e) => { if (drag && e.cancelable) e.preventDefault(); }, { passive: false });
  window.addEventListener('pointerup', () => { if (drag) end(true); else letGo(); });
  window.addEventListener('pointercancel', () => end(false));
  window.addEventListener('blur', () => end(false));
  window.addEventListener('keydown', (e) => { if (drag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(false); } }, true);
  // The browser's own drag (of a cover image, of selected text) would get in the way.
  document.addEventListener('dragstart', (e) => { if (e.target.closest && e.target.closest('[data-rec]')) e.preventDefault(); });

  return { zone, radial, box, get active() { return Boolean(drag); } };
})();
