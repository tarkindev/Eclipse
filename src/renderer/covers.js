'use strict';

/* global eclipse, App, h, cover, toast, HERE, TOUCH */
/* exported Covers */

// The cover picker: choose an album's cover from the Cover Art Archive's
// editions, Apple Music or Deezer, or add your own: an image file, a pasted or
// dropped image, or an image link. Files are scaled to at most 1200 px and
// saved by the main process next to the library.
const Covers = (() => {
  const MAX_SIDE = 1200;
  const MAX_FILE_BYTES = 40 * 1024 * 1024;
  const TABS = [
    ['caa', 'Cover Art Archive'],
    ['itunes', 'Apple Music'],
    ['deezer', 'Deezer'],
    ['own', 'Your own'],
  ];

  const sheet = h('dialog', { class: 'cover-sheet', 'aria-labelledby': 'cover-sheet-title' });
  document.body.append(sheet);
  // Escape closes the picker only, not the album drawer behind it.
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    state = null;
    sheet.replaceChildren();
  });

  let state = null; // { id, tab, results: { [provider]: { status, items, note, error, query } }, busy }
  let defaultProvider = 'caa';

  const album = () => (state && App.byId.get(state.id)) || null;

  // ---------------------------------------------------------------------------
  // Saving
  // ---------------------------------------------------------------------------
  /** A data: URL of the image, scaled to fit MAX_SIDE. */
  async function prepare(file) {
    if (!file || !/^image\//.test(file.type)) throw new Error('That isn’t an image file.');
    if (file.size > MAX_FILE_BYTES) throw new Error('That image is too large (40 MB at most).');
    let bitmap;
    try { bitmap = await createImageBitmap(file); } catch { throw new Error('That image couldn’t be read.'); }
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.9);
  }

  function done(res, id) {
    if (!res || !res.ok) return false;
    const a = App.byId.get(id);
    toast(a ? `Cover updated for ${a.title}` : 'Cover updated');
    if (state && state.id === id) sheet.close();
    return true;
  }

  /** Use an image file (chosen, pasted or dropped) as the album's cover. */
  async function useFile(id, file) {
    setStatus('Saving…');
    try {
      const res = await eclipse.covers.setFile(id, await prepare(file));
      if (!done(res, id)) { setStatus(res.error || 'Couldn’t save that cover.'); if (!state) toast(res.error || 'Couldn’t save that cover'); }
    } catch (err) {
      setStatus(err.message);
      if (!state) toast(err.message);
    }
  }

  /** Use an image link as the album's cover. */
  async function useUrl(id, raw) {
    let url;
    try { url = new URL(String(raw || '').trim()); } catch { setStatus('That isn’t a link. Paste one that starts with https://'); return; }
    if (url.protocol !== 'https:') { setStatus('Only https:// links can be used.'); return; }
    setStatus('Checking the link…');
    const res = await eclipse.covers.setUrl(id, url.toString());
    if (!done(res, id)) setStatus((res && res.error) || 'Couldn’t use that link.');
  }

  function setStatus(text) {
    const el = sheet.querySelector('.cover-status');
    if (el) el.textContent = text;
  }

  /** An image file or link from a paste or drop, or null. */
  function fromTransfer(dt) {
    if (!dt) return null;
    const file = [...(dt.files || [])].find((f) => /^image\//.test(f.type))
      || [...(dt.items || [])].filter((i) => i.kind === 'file' && /^image\//.test(i.type)).map((i) => i.getAsFile()).find(Boolean);
    if (file) return { file };
    const text = (dt.getData('text/uri-list') || dt.getData('text/plain') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
    if (text && /^https:\/\//i.test(text.trim())) return { url: text.trim() };
    return null;
  }

  function useTransfer(id, got) {
    if (got.file) useFile(id, got.file);
    else useUrl(id, got.url);
  }

  sheet.addEventListener('paste', (e) => {
    if (!state) return;
    const got = fromTransfer(e.clipboardData);
    if (!got) return;
    // Pasting a link into the link box just fills it in.
    if (got.url && e.target.tagName === 'INPUT') return;
    e.preventDefault();
    useTransfer(state.id, got);
  });
  sheet.addEventListener('dragover', (e) => { if (state) { e.preventDefault(); sheet.classList.add('is-dragging'); } });
  sheet.addEventListener('dragleave', (e) => { if (e.target === sheet || !sheet.contains(e.relatedTarget)) sheet.classList.remove('is-dragging'); });
  sheet.addEventListener('drop', (e) => {
    sheet.classList.remove('is-dragging');
    if (!state) return;
    e.preventDefault();
    const got = fromTransfer(e.dataTransfer);
    if (got) useTransfer(state.id, got); else setStatus('Drop an image file or an image link.');
  });

  // ---------------------------------------------------------------------------
  // Searching providers
  // ---------------------------------------------------------------------------
  async function load(provider, query = '') {
    const a = album();
    if (!a) return;
    const id = state.id;
    state.results[provider] = { status: 'loading', items: [], query };
    render();
    const res = await eclipse.covers.search(provider, { artist: a.artist, title: a.title, mbid: a.mbid }, query);
    if (!state || state.id !== id) return;
    state.results[provider] = res && res.ok
      ? { status: 'done', items: res.results || [], note: res.note || '', query }
      : { status: 'error', items: [], error: (res && res.error) || 'Search failed', query };
    render();
  }

  function tile(item) {
    const a = album();
    const current = a && a.customImage === item.image;
    const thumb = h('div', { class: 'cover' }, h('span', { class: 'cover-letter', 'aria-hidden': 'true', text: (item.title || '?').trim().charAt(0).toUpperCase() }));
    const img = h('img', { src: item.thumb || item.image, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => { const b = img.closest('.cover-tile'); if (b) b.remove(); });
    thumb.append(img);
    const button = h('button', {
      class: 'cover-tile', 'aria-pressed': current ? 'true' : 'false',
      title: [item.label, item.sub].filter(Boolean).join(', '),
      onclick: async () => {
        if (state && state.busy) return;
        state.busy = true;
        button.classList.add('is-busy');
        setStatus('Saving…');
        const res = await eclipse.covers.setUrl(state.id, item.image);
        if (state) state.busy = false;
        button.classList.remove('is-busy');
        if (!done(res, a.id)) setStatus((res && res.error) || 'Couldn’t use that cover.');
      },
    }, thumb,
    h('span', { class: 'cover-tile-label', text: item.label || item.title }),
    h('span', { class: 'cover-tile-sub', text: item.sub || '' }));
    return button;
  }

  function providerPanel(provider) {
    const a = album();
    const r = state.results[provider];
    const searchable = provider !== 'caa';
    let form = null;
    if (searchable) {
      const input = h('input', {
        class: 'text-input', type: 'search', maxlength: '200',
        placeholder: `${a.artist} ${a.title}`, value: (r && r.query) || '',
        'aria-label': `Search ${TABS.find((t) => t[0] === provider)[1]}`,
      });
      const go = () => load(provider, input.value.trim());
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      form = h('div', { class: 'inline-form cover-search' }, input, h('button', { class: 'button', onclick: go }, 'Search'));
    }
    let body;
    if (!r || r.status === 'loading') body = h('p', { class: 'cover-empty', text: 'Searching…' });
    else if (r.status === 'error') body = h('div', { class: 'cover-empty' }, h('p', { text: r.error }), h('button', { class: 'button', onclick: () => load(provider, r.query) }, 'Try again'));
    else if (!r.items.length) body = h('p', { class: 'cover-empty', text: r.note || 'No covers found. Try a different search.' });
    else body = h('div', { class: 'cover-grid' }, r.items.map(tile));
    return [form, provider === 'caa' && r && r.items.length > 0 && h('p', { class: 'muted', text: 'Every edition of this album with artwork on the Cover Art Archive.' }), body];
  }

  function ownPanel() {
    const fileInput = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,image/bmp,image/avif', hidden: true });
    fileInput.addEventListener('change', () => { if (fileInput.files[0]) useFile(state.id, fileInput.files[0]); });
    const urlInput = h('input', { class: 'text-input', type: 'url', placeholder: 'https://…', 'aria-label': 'Image link', maxlength: '2000' });
    const useLink = () => useUrl(state.id, urlInput.value);
    urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') useLink(); });
    return [
      h('div', { class: 'cover-drop' },
        h('svg', { viewBox: '0 0 24 24', width: '28', height: '28', 'aria-hidden': 'true' },
          h('path', { fill: 'currentColor', d: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v9.6l3.3-3.3a1 1 0 0 1 1.4 0l3.3 3.3 2.3-2.3a1 1 0 0 1 1.4 0L19 15.6V6H5Zm10 1.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z' })),
        h('p', { class: 'cover-drop-title', text: TOUCH.matches ? 'Choose an image' : 'Drop an image here' }),
        h('p', { class: 'muted', text: TOUCH.matches ? 'JPEG, PNG and WebP work.' : 'or paste one with Ctrl+V. JPEG, PNG and WebP work.' }),
        h('button', { class: 'button button-primary', onclick: () => fileInput.click() }, 'Choose image…'),
        fileInput),
      h('label', { class: 'share-field' },
        h('span', { class: 'label', text: 'Or use an image link' }),
        h('div', { class: 'inline-form' }, urlInput, h('button', { class: 'button', onclick: useLink }, 'Use link'))),
      h('p', { class: 'share-hint', text: WEB ? 'Images you choose are saved on this device. They show in Eclipse and on share cards. Exported profiles can’t use them.'
        : 'Images you choose are saved on this computer. They show in Eclipse, on share cards and, once uploaded to catbox.moe, in your Discord status. Exported profiles can’t use them.' }),
    ];
  }

  function render() {
    const a = album();
    if (!a) { sheet.close(); return; }
    state.sig = sig(a);
    const statusText = (sheet.querySelector('.cover-status') || {}).textContent || '';
    const tabs = h('div', { class: 'seg cover-tabs', role: 'tablist', 'aria-label': 'Cover source' },
      TABS.map(([key, label]) => h('button', {
        class: 'seg-item', role: 'tab', 'aria-selected': state.tab === key ? 'true' : 'false', tabindex: state.tab === key ? '0' : '-1',
        onclick: () => select(key),
      }, label, key === defaultProvider && h('span', { class: 'cover-default', text: 'Default' }))));
    tabs.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = TABS.findIndex((t) => t[0] === state.tab);
      select(TABS[(i + step + TABS.length) % TABS.length][0]);
      const btn = sheet.querySelector('.cover-tabs [aria-selected="true"]');
      if (btn) btn.focus();
    });

    sheet.replaceChildren(
      h('div', { class: 'share-top' },
        h('h2', { class: 'share-title', id: 'cover-sheet-title', text: 'Change cover' }),
        h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() },
          h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
            h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })))),
      h('div', { class: 'share-head' },
        cover(a, 'cover-sm'),
        h('div', { class: 'result-text' },
          h('span', { class: 'result-title', text: a.title }),
          h('span', { class: 'result-sub', text: a.customImage ? `${a.artist}, your cover` : a.artist })),
        a.customImage && h('button', {
          class: 'button button-quiet',
          onclick: async () => {
            const res = await eclipse.covers.reset(a.id);
            if (res && res.ok) { toast('Back to the original cover'); sheet.close(); }
          },
        }, 'Use original cover')),
      tabs,
      h('div', { class: 'cover-panel', role: 'tabpanel' }, state.tab === 'own' ? ownPanel() : providerPanel(state.tab)),
      h('p', { class: 'cover-status', role: 'status', 'aria-live': 'polite', text: statusText }));
  }

  function select(tab) {
    if (!state) return;
    state.tab = tab;
    setStatus('');
    if (tab !== 'own' && !state.results[tab]) load(tab);
    else render();
  }

  /** Open the cover picker for an album in your library. */
  async function open(id, tab) {
    if (!App.byId.get(id)) return;
    try { defaultProvider = (await eclipse.covers.prefs()).provider || 'caa'; } catch { /* keep the last one */ }
    state = { id, tab: '', results: {}, busy: false };
    if (!sheet.open) sheet.showModal();
    select(tab || defaultProvider);
    const btn = sheet.querySelector('.cover-tabs [aria-selected="true"]');
    if (btn) btn.focus();
  }

  // Redraw the open picker only when this album's cover or match changes, not
  // on every library update while genres are tagged.
  const sig = (a) => (a ? `${a.image}|${a.customImage}|${a.mbid}` : '');
  function refresh() {
    if (!state || !sheet.open) return;
    const a = album();
    if (!a) { sheet.close(); return; }
    if (sig(a) === state.sig) return;
    const typing = sheet.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    if (!typing) render();
  }

  return { open, useFile, prepare, fromTransfer, refresh, close: () => sheet.open && sheet.close() };
})();
