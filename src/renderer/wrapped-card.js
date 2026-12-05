'use strict';

/* global eclipse, WrappedStory */

// Draws one Wrapped slide, finished and still, for the main process to
// photograph (see shootCard in src/main/main.js). The window is 1080 × 1920,
// three times the story's 360 × 640 layout, so covers are swapped for larger
// versions before the picture is taken.
(async () => {
  const params = new URLSearchParams(location.search);
  const year = Number(params.get('year'));
  const scene = params.get('scene') || '';
  const res = await eclipse.wrapped.get(year);
  if (!res || !res.ok) { eclipse.wrapped.cardReady(false); return; }

  const story = WrappedStory.mount(document.getElementById('card'), res.data, { still: true, scene });
  if (!(await story.ready)) { eclipse.wrapped.cardReady(false); return; }

  // Sharper artwork for covers drawn large. Small ones (the dots of a chart) are fine as they are.
  const urlOf = (node) => (node.tagName === 'IMG' ? node.getAttribute('src') : (/url\(["']?(.*?)["']?\)/.exec(node.style.backgroundImage) || [])[1]);
  const big = story.covers().filter((node) => node.getBoundingClientRect().width >= 120);
  const byUrl = new Map();
  for (const node of big) { const url = urlOf(node); if (url) byUrl.set(url, [...(byUrl.get(url) || []), node]); }
  await Promise.all([...byUrl].slice(0, 16).map(async ([url, nodes]) => {
    const got = await eclipse.share.image(url).catch(() => null);
    if (!got || !got.ok) return;
    const img = new Image();
    img.src = got.dataUrl;
    try { await img.decode(); } catch { return; }
    for (const node of nodes) {
      if (node.tagName === 'IMG') node.src = got.dataUrl;
      else node.style.backgroundImage = `url("${got.dataUrl}")`;
    }
  }));

  // Covers still at their library size need to have arrived too.
  const pending = [...new Set(story.covers().map(urlOf).filter((u) => u && !u.startsWith('data:')))];
  await Promise.all(pending.map((url) => new Promise((done) => {
    const img = new Image();
    const timer = setTimeout(done, 6000);
    img.onload = img.onerror = () => { clearTimeout(timer); done(); };
    img.src = url;
  })));

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  eclipse.wrapped.cardReady(true);
})().catch((err) => {
  console.error('[wrapped card]', err);
  eclipse.wrapped.cardReady(false);
});
