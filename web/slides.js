'use strict';

// A Wrapped slide as a picture, for sharing. The Windows app opens the slide
// in a hidden window and photographs it. A page can't photograph itself, so
// here the slide is drawn in a hidden frame by the same file
// (wrapped-card.html), then copied into one SVG picture: its elements, its
// styles, its fonts and its covers all inside it, since a picture may not
// load anything from outside. The SVG is drawn on a canvas and that is the PNG.

const bridge = require('./bridge');

const CARD = { width: 1080, height: 1920 };
const XHTML = 'http://www.w3.org/1999/xhtml';
/** What an animation may have left an element at; set on the copy, where nothing animates. */
const SETTLED = ['opacity', 'visibility', 'transform', 'translate', 'rotate', 'scale', 'filter', 'clip-path', 'stroke-dashoffset', 'stroke-dasharray', '--off'];

let waiting = null; // told when the frame has drawn its slide
let turn = Promise.resolve(); // one slide at a time

/** The slide's page says it has drawn (or that there is no such slide). */
function cardReady(ok) {
  if (waiting) waiting(Boolean(ok));
  return true;
}

const dataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const fetched = new Map(); // the site's own files, as text or data: URLs
function own(path, how) {
  const key = `${how}:${path}`;
  if (!fetched.has(key)) {
    fetched.set(key, window.fetch(path).then((res) => {
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      return how === 'text' ? res.text() : res.blob().then(dataUrl);
    }));
  }
  return fetched.get(key);
}

/** A stylesheet with every file it names (the fonts) inside it. */
async function inlined(css) {
  const urls = [...new Set([...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1]).filter((u) => !u.startsWith('data:')))];
  let out = css;
  for (const u of urls) {
    const data = await own(u, 'data').catch(() => '');
    out = out.split(u).join(data);
  }
  return out;
}

/** A cover as a data: URL ('' when it can't be had). */
async function cover(url) {
  if (!url || url.startsWith('data:')) return url || '';
  const got = await bridge.invoke('share:image', url).catch(() => null);
  return got && got.ok ? got.dataUrl : '';
}

const urlIn = (value) => (/url\(["']?(.*?)["']?\)/.exec(value || '') || [])[1] || '';

/** The slide the frame has drawn, as an SVG picture with nothing outside it. */
async function picture(frame) {
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  const host = doc.getElementById('card');
  const root = host && host.shadowRoot;
  if (!root) throw new Error('The slide couldn’t be drawn.');

  // The haze is drawn afresh every frame and gone once shown: read it in the frame it was drawn in.
  const canvas = root.querySelector('canvas');
  const haze = canvas ? await new Promise((resolve) => {
    win.requestAnimationFrame(() => { try { resolve(canvas.toDataURL('image/jpeg', 0.92)); } catch { resolve(''); } });
  }) : '';

  // The story lives in a shadow root, which a picture can't have: its contents go in a plain element that the styles are pointed at instead.
  const card = document.createElementNS(XHTML, 'div');
  card.setAttribute('class', `wrapped-host ${host.getAttribute('class') || ''}`);
  for (const a of host.attributes) if (a.name.startsWith('data-')) card.setAttribute(a.name, a.value);
  // Through the style object, not the attribute: the page's rules don't let a style attribute be written, and this is the same thing.
  card.style.cssText = host.style.cssText;
  const originals = [];
  for (const node of root.childNodes) {
    if (node.nodeType === 1 && node.tagName === 'LINK') continue;
    card.append(document.importNode(node, true));
    if (node.nodeType === 1) originals.push(node, ...node.querySelectorAll('*'));
  }
  const copies = [...card.querySelectorAll('*')];
  if (copies.length !== originals.length) throw new Error('The slide couldn’t be copied.');

  const animated = new Set(SETTLED);
  for (const sheet of root.styleSheets) {
    let rules = [];
    try { rules = [...sheet.cssRules]; } catch { /* not readable: the usual properties will do */ }
    for (const rule of rules) if (rule.type === 7) for (const frameRule of rule.cssRules) for (const name of frameRule.style) animated.add(name);
  }

  const jobs = [];
  originals.forEach((from, i) => {
    const to = copies[i];
    const style = win.getComputedStyle(from);
    for (const name of animated) {
      const value = style.getPropertyValue(name);
      if (value) to.style.setProperty(name, value);
    }
    if (from.tagName === 'CANVAS') {
      const img = document.createElementNS(XHTML, 'img');
      for (const a of from.attributes) if (!['width', 'height', 'style'].includes(a.name)) img.setAttribute(a.name, a.value);
      img.style.cssText = from.style.cssText;
      for (const name of animated) { const value = style.getPropertyValue(name); if (value) img.style.setProperty(name, value); }
      img.setAttribute('src', haze);
      to.replaceWith(img);
      return;
    }
    if (from.tagName === 'IMG' && from.getAttribute('src')) jobs.push(cover(from.getAttribute('src')).then((data) => { if (data) to.setAttribute('src', data); else to.removeAttribute('src'); }));
    const behind = urlIn(from.style.backgroundImage);
    if (behind) jobs.push(cover(behind).then((data) => { to.style.backgroundImage = data ? `url("${data}")` : 'none'; }));
  });
  await Promise.all(jobs);

  const [base, story] = await Promise.all([own('wrapped-base.css', 'text').then(inlined), own('wrapped.css', 'text').then(inlined)]);
  const style = document.createElementNS(XHTML, 'style');
  style.textContent = [
    base,
    story.replace(/:host\(([^()]*)\)/g, '.wrapped-host$1').replace(/:host\b/g, '.wrapped-host'),
    '*, *::before, *::after { animation: none !important; transition: none !important; }',
  ].join('\n');

  const page = document.createElementNS(XHTML, 'div');
  page.style.cssText = `position: relative; width: ${CARD.width}px; height: ${CARD.height}px; overflow: hidden; background: #07060d;`;
  page.append(style, card);
  const body = new XMLSerializer().serializeToString(page);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD.width}" height="${CARD.height}" viewBox="0 0 ${CARD.width} ${CARD.height}"><foreignObject x="0" y="0" width="${CARD.width}" height="${CARD.height}">${body}</foreignObject></svg>`;
}

async function png(svg) {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = CARD.width;
  canvas.height = CARD.height;
  const ctx = canvas.getContext('2d');
  // Twice, a moment apart: some browsers draw a picture's fonts and covers only once they've been asked for.
  ctx.drawImage(img, 0, 0, CARD.width, CARD.height);
  await new Promise((r) => setTimeout(r, 150));
  ctx.drawImage(img, 0, 0, CARD.width, CARD.height);
  try { return canvas.toDataURL('image/png'); } catch { throw new Error('This browser won’t let a slide be saved as a picture.'); }
}

async function shoot(year, scene) {
  const frame = document.createElement('iframe');
  frame.className = 'web-slide';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  try {
    const drawn = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The slide took too long to draw.')), 30_000);
      waiting = (ok) => { clearTimeout(timer); if (ok) resolve(); else reject(new Error('That slide isn’t in this Wrapped.')); };
    });
    frame.src = `wrapped-card.html?${new URLSearchParams({ year: String(year), scene })}`;
    document.body.append(frame);
    await drawn;
    await new Promise((r) => setTimeout(r, 250)); // a few frames, so the haze and the last covers are painted
    return { ok: true, dataUrl: await png(await picture(frame)) };
  } finally {
    waiting = null;
    frame.remove();
  }
}

/** One Wrapped slide, finished and still, as a 1080 × 1920 PNG: { ok, dataUrl }. */
function captureSlide(year, scene) {
  const mine = turn.then(() => shoot(year, scene));
  turn = mine.catch(() => {});
  return mine;
}

module.exports = { captureSlide, cardReady };
