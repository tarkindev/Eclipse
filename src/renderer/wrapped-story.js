'use strict';

/* global Haze, WrappedScenes */
/* exported WrappedStory */

// Wrapped: the story engine. mount() builds the slides inside a shadow root on
// the element it is given, runs their counts and moon phases, eases the haze
// from one slide to the next, and steps forward or back on a click. The same
// engine draws a single finished slide for a share card (`still`).
const WrappedStory = (() => {
  const BLOBS = 8;                 // per slide; the slot after them follows the pointer
  const Z = [180, 320, 1, 1, 0];
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const outCubic = (x) => 1 - Math.pow(1 - x, 3);
  const SVG = 'http://www.w3.org/2000/svg';

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  }

  function logo() {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const ring = document.createElementNS(SVG, 'circle');
    for (const [k, v] of Object.entries({ cx: 12, cy: 12, r: 9, fill: 'none', stroke: '#f5f2ff', 'stroke-width': 1.6 })) ring.setAttribute(k, v);
    const disc = document.createElementNS(SVG, 'circle');
    for (const [k, v] of Object.entries({ cx: 14.2, cy: 10.4, r: 7, fill: '#f5f2ff' })) disc.setAttribute(k, v);
    svg.append(ring, disc);
    return svg;
  }

  /** Inline styles arrive as data-style (the page's CSP blocks style attributes) and are applied here. */
  function applyStyles(root) {
    for (const node of root.querySelectorAll('[data-style]')) {
      node.style.cssText = node.getAttribute('data-style');
      node.removeAttribute('data-style');
    }
  }

  /**
   * @param {HTMLElement} host the element the story fills
   * @param {object|null} S a year's Wrapped, or null to show only the haze and a note
   * @param {{ still?: boolean, scene?: string, note?: { say: string, sub?: string },
   *           onScene?: (info: { id: string, label: string, index: number, total: number }) => void,
   *           rate?: (album: object, stars: number) => Promise<boolean> }} opts
   */
  function mount(host, S, opts = {}) {
    const still = Boolean(opts.still);
    const RM = still || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
    host.classList.toggle('still', still);
    host.dataset.scene = '';
    host.dataset.veil = 'low';

    const css = el('link', { rel: 'stylesheet', href: 'wrapped.css' });
    const styled = new Promise((resolve) => { css.addEventListener('load', resolve); css.addEventListener('error', resolve); });
    const canvas = el('canvas', { id: 'haze', 'aria-hidden': 'true' });
    const phases = el('div', { class: 'phases' });
    const topCover = el('img', { alt: '' });
    const brand = el('div', { class: 'brand' }, el('span', { class: 'mark' }, logo(), 'Eclipse'), el('span', { class: 'year' }, S ? `Wrapped ${S.year}` : 'Wrapped'));
    const stage = el('main', { class: 'stage' }, phases, el('div', { class: 'actor' }, topCover), brand);
    root.replaceChildren(css, canvas, el('div', { class: 'veil low' }), el('div', { class: 'veil mid' }), el('div', { class: 'veil high' }), stage);

    const haze = Haze.create(canvas);
    let scenes = []; let els = [];
    let cur = -1; let enteredAt = 0; let lead = 1;
    let counters = []; let moons = [];
    let alive = true; let raf = 0;
    const listening = new AbortController(); // removes this mount's listeners when it is destroyed

    // ---------------------------------------------------------------- layout
    const column = { x: 0, y: 0, scale: 1 };
    function fit() {
      const w = host.clientWidth; const h = host.clientHeight;
      if (!w || !h) return;
      column.scale = Math.min(h / 640, w / 360);
      column.x = (w - 360 * column.scale) / 2;
      column.y = (h - 640 * column.scale) / 2;
      host.style.setProperty('--s', String(column.scale));
      haze.resize(w, h);
    }
    const resized = new ResizeObserver(fit);
    resized.observe(host);
    fit();

    // ---------------------------------------------------------------- counts and moons
    function text(c, v, done) {
      if (done && c.final) return c.final;
      if (c.dec) return v.toFixed(c.dec);
      return c.plain ? String(Math.round(v)) : Math.round(v).toLocaleString('en-US');
    }
    const readCount = (node) => ({ el: node, to: Number(node.dataset.count), from: Number(node.dataset.from || 0), delay: Number(node.dataset.delay || 300), dur: 1700, lead: node.dataset.lead === '1', dec: Number(node.dataset.dec || 0), plain: node.dataset.plain === '1', final: node.dataset.final || '' });

    function setMoon(m, k) {
      if (m.cycle === null) { m.path.setAttribute('d', WrappedScenes.moonPath(m.lit * outCubic(k))); return; }
      const p = ((m.spins + m.cycle) * outCubic(k)) % 1;
      const end = k >= 1 ? m.cycle : p;
      m.path.setAttribute('d', WrappedScenes.moonPath(end < 0.5 ? end * 2 : 2 - end * 2));
      m.path.setAttribute('transform', end >= 0.5 ? 'scale(-1 1)' : '');
    }

    function tick(now) {
      const t = now - enteredAt;
      counters = counters.filter((c) => {
        const k = clamp01((t - c.delay) / c.dur);
        const e = outCubic(k);
        c.el.textContent = text(c, c.from + (c.to - c.from) * e, k >= 1);
        if (c.lead) lead = e;
        return k < 1;
      });
      moons = moons.filter((m) => { const k = clamp01((t - m.delay) / m.dur); setMoon(m, k); return k < 1; });
    }

    // ---------------------------------------------------------------- story
    function show(target) {
      let i = typeof target === 'string' ? scenes.findIndex((s) => s.id === target) : target;
      i = Math.max(0, Math.min(scenes.length - 1, i));
      if (i === cur || !scenes.length) return;
      cur = i;
      const scene = scenes[i]; const node = els[i];
      host.dataset.scene = scene.id;
      host.dataset.veil = scene.veil || 'low';
      els.forEach((x, n) => x.classList.toggle('on', n === i));
      [...phases.children].forEach((x, n) => x.classList.toggle('now', n === i));
      enteredAt = performance.now();
      lead = 1;
      counters = [...node.querySelectorAll('[data-count]')].map(readCount);
      moons = [...node.querySelectorAll('[data-lit], [data-cycle]')].map((svg) => ({
        path: svg.querySelector('.lit'), lit: Number(svg.dataset.lit || 0), cycle: svg.dataset.cycle === undefined ? null : Number(svg.dataset.cycle),
        spins: Number(svg.dataset.spins || 0), delay: Number(svg.dataset.delay || 300), dur: Number(svg.dataset.dur || 1500),
      }));
      if (RM) {
        counters.forEach((c) => { c.el.textContent = text(c, c.to, true); });
        moons.forEach((m) => setMoon(m, 1));
        counters = []; moons = [];
      } else {
        counters.forEach((c) => { c.el.textContent = text(c, c.from, false); if (c.lead) lead = 0; });
        moons.forEach((m) => setMoon(m, 0));
      }
      if (scene.enter) scene.enter(node, { rate: opts.rate });
      if (opts.onScene) opts.onScene({ id: scene.id, label: scene.label || '', index: i, total: scenes.length });
    }

    // A click on the left third goes back; anywhere else goes on.
    root.addEventListener('click', (e) => {
      if (still || !scenes.length || (e.target.closest && e.target.closest('[data-stop]'))) return;
      const r = host.getBoundingClientRect();
      show(cur + (e.clientX < r.left + r.width / 3 ? -1 : 1));
    }, { signal: listening.signal });

    // ---------------------------------------------------------------- haze
    // The haze leans toward the pointer and swells briefly when you press.
    const ptr = { x: 180, y: 320, tx: 180, ty: 320, v: 0, movedAt: -1e9, press: 0 };
    host.addEventListener('pointermove', (e) => {
      const r = host.getBoundingClientRect();
      ptr.tx = (e.clientX - r.left - column.x) / column.scale; ptr.ty = (e.clientY - r.top - column.y) / column.scale; ptr.movedAt = performance.now();
    }, { signal: listening.signal });
    host.addEventListener('pointerdown', () => { ptr.press = 1; }, { signal: listening.signal });

    const state = Array.from({ length: BLOBS }, () => Z.slice());
    const off = [0, 0];
    let soft = 95; let last = performance.now(); let time = 0; let first = true;
    const idle = (c) => { const g = outCubic(c.tau / 2.4); return [[180, 240, 150 * g + 10, 150 * g + 10, 0.62 * g], [40, 560, 130, 80, 0.42 * g], [340, 600, 120, 80, 0.36 * g]]; };

    function frame(now) {
      if (!alive) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min((now - last) / 1000, 0.05); last = now;
      if (!RM) time += dt;
      tick(now);

      const scene = scenes[cur];
      const tau = RM ? 99 : (now - enteredAt) / 1000;
      const want = scene ? scene.blobs({ tau, lead, el: els[cur], time }) : idle({ tau: RM ? 99 : time });
      const snap = RM || first;
      const kb = snap ? 1 : 1 - Math.exp(-dt * 4.2);
      const ko = snap ? 1 : 1 - Math.exp(-dt * 2.0);
      for (let i = 0; i < BLOBS; i++) {
        // An unused slot fades out where it is, instead of sliding to the middle.
        const t = want[i] || [state[i][0], state[i][1], state[i][2], state[i][3], 0];
        for (let j = 0; j < 5; j++) state[i][j] += (t[j] - state[i][j]) * kb;
      }
      const drift = [Math.max(0, cur) * 0.55, Math.sin(Math.max(0, cur) * 1.7) * 0.4];
      off[0] += (drift[0] - off[0]) * ko;
      off[1] += (drift[1] - off[1]) * ko;
      soft += (((scene && scene.soft) || 95) - soft) * kb;
      first = false;

      const kp = 1 - Math.exp(-dt * 5);
      ptr.x += (ptr.tx - ptr.x) * kp; ptr.y += (ptr.ty - ptr.y) * kp;
      ptr.press *= Math.exp(-dt * 2.6);
      const glow = RM ? 0 : (now - ptr.movedAt < 2500 ? 0.3 : 0) + ptr.press * 0.22;
      ptr.v += (glow - ptr.v) * kp;

      const blobs = state.map((b, i) => { const breathe = 1 + 0.025 * Math.sin(time * 1.3 + i * 1.7); return [b[0], b[1], b[2] * breathe, b[3] * breathe, b[4]]; });
      blobs.push([ptr.x, ptr.y, 70 + ptr.press * 40, 70 + ptr.press * 40, ptr.v]);
      haze.draw({ column, blobs, off, soft, time, grain: RM ? 0 : Math.floor(time * 12) }); // grain steps at 12 fps, like film
    }

    // ---------------------------------------------------------------- start
    function fitText() {
      for (const node of root.querySelectorAll('.scene [data-fit]')) {
        let size = parseFloat(getComputedStyle(node).fontSize);
        while (node.scrollWidth > node.clientWidth && size > 20) { size -= 2; node.style.fontSize = `${size}px`; }
      }
    }

    /** A cover that won't load falls back to the lettered placeholder. */
    function watchCovers() {
      const users = new Map();
      for (const node of root.querySelectorAll('.sun, .pt, .tile')) {
        const m = /url\(["']?(.*?)["']?\)/.exec(node.style.backgroundImage || '');
        if (m) users.set(m[1], [...(users.get(m[1]) || []), node]);
      }
      for (const [url, nodes] of users) {
        const img = new Image();
        img.onerror = () => { if (alive) for (const node of nodes) { node.style.backgroundImage = ''; node.classList.add('noart'); } };
        img.src = url;
      }
    }

    function note() {
      if (!opts.note) return;
      const box = el('div', { class: 'note' }, el('p', { class: 'say' }, opts.note.say));
      if (opts.note.sub) box.append(el('p', { class: 'sub' }, opts.note.sub));
      stage.insertBefore(box, brand);
    }

    async function start() {
      raf = requestAnimationFrame(frame);
      if (!S) { note(); await styled; return false; }
      scenes = WrappedScenes.build(S, { still });
      els = scenes.map((scene) => {
        const node = el('section', { class: `scene s-${scene.id}`, 'data-scene': scene.id });
        node.innerHTML = scene.html.replace(/ style="/g, ' data-style="');
        stage.insertBefore(node, brand);
        return node;
      });
      applyStyles(root);
      for (const node of root.querySelectorAll('.letters')) {
        const chars = [...node.textContent];
        node.setAttribute('aria-label', node.textContent);
        node.replaceChildren(...chars.map((ch, i) => { const span = el('span', { class: 'r', 'aria-hidden': 'true' }, ch); span.style.setProperty('--i', String(i)); return span; }));
      }
      const top = S.L && S.L.top;
      if (top && top.album.image) {
        topCover.addEventListener('error', () => topCover.removeAttribute('src'));
        topCover.src = top.album.image;
      }
      watchCovers();

      // One mark per slide: the moon closes in, totality, then it moves off.
      const total = scenes.findIndex((s) => s.id === 'totality');
      const n = scenes.length;
      phases.replaceChildren(...scenes.map((_, i) => {
        const mark = el('span', { class: i === total ? 'phase total' : 'phase' });
        if (i !== total) {
          const o = total < 0 ? 0.95 - 1.9 * (i / Math.max(1, n - 1))
            : i < total ? 0.95 - 0.8 * (i / Math.max(1, total)) : -(0.15 + 0.8 * ((i - total) / Math.max(1, n - 1 - total)));
          mark.style.setProperty('--off', o.toFixed(2));
        }
        return mark;
      }));

      // Size headlines against their final text, then let each slide count up from zero.
      for (const node of root.querySelectorAll('[data-count]')) { const c = readCount(node); node.textContent = text(c, c.to, true); }
      await styled;
      try { await Promise.all([document.fonts.load('italic 900 40px Fraunces'), document.fonts.load('600 20px Fraunces')]); } catch { /* falls back to Georgia */ }
      if (!alive) return false;
      fitText();
      if (opts.scene && !scenes.some((s) => s.id === opts.scene)) return false;
      show(opts.scene || 0);
      return true;
    }

    const ready = start();

    return {
      /** Resolves true once the first slide is showing (false: no such slide, or nothing to show). */
      ready,
      root,
      show,
      next: () => show(cur + 1),
      prev: () => show(cur - 1),
      get index() { return cur; },
      get total() { return scenes.length; },
      get scene() { return scenes[cur] ? scenes[cur].id : ''; },
      get ids() { return scenes.map((s) => s.id); },
      /** The current slide's cover elements, largest first (for share cards to sharpen). */
      covers() {
        if (!els[cur]) return [];
        const nodes = [...els[cur].querySelectorAll('.sun, .tile')].filter((node) => node.style.backgroundImage);
        if (['totality', 'reveal'].includes(host.dataset.scene) && topCover.getAttribute('src')) nodes.push(topCover);
        return nodes;
      },
      destroy() {
        alive = false;
        cancelAnimationFrame(raf);
        listening.abort();
        resized.disconnect();
        root.replaceChildren();
      },
    };
  }

  return { mount };
})();
