'use strict';

/* global eclipse, App, Drawer, h, cover, toast */
/* exported Unreleased */

// Unreleased singles: songs that never came out officially (a leak, a loosie,
// a demo). They're added from what's playing or from a SoundCloud or YouTube
// link, and neither names a song the way a catalog does: a video's title is
// "Artist - Song (Unreleased) [prod. X]" and its artist is whoever uploaded
// it. So before one is added this sheet shows Eclipse's reading of the artist
// and the song, to check or correct.
const Unreleased = (() => {
  const MAX_SIDE = 1200;

  /** Whether a library entry is an unreleased single. (An unreleased album you created is Created's.) */
  const is = (a) => Boolean(a) && !a.custom && /^single\b.*\bunreleased\b/i.test(a.type || '');

  const sheet = h('dialog', { class: 'song-sheet', 'aria-labelledby': 'song-sheet-title' });
  document.body.append(sheet);
  // Escape closes the sheet only, not the album panel behind it.
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', () => { draft = null; sheet.replaceChildren(); });

  let draft = null; // { title, artist, image, art, link, heard, note }
  let busy = false;

  /** The player's picture as a JPEG the main process can save, or '' when it can't be read. */
  async function asJpeg(dataUrl) {
    if (!/^data:image\//.test(dataUrl || '')) return '';
    try {
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.9);
    } catch {
      return '';
    }
  }

  function setStatus(text) {
    const el = sheet.querySelector('.cover-status');
    if (el) el.textContent = text;
  }

  /** Open the album panel once the library update that carries the new entry has arrived. */
  function openWhenAdded(id, tries = 30) {
    if (App.byId.has(id)) Drawer.open(id);
    else if (tries) setTimeout(() => openWhenAdded(id, tries - 1), 60);
  }

  async function add(titleInput, artistInput) {
    if (busy || !draft) return;
    const title = titleInput.value.trim();
    const artist = artistInput.value.trim();
    if (!title) { setStatus('Give the song its name.'); titleInput.focus(); return; }
    if (!artist) { setStatus('Say who it’s by.'); artistInput.focus(); return; }
    busy = true;
    setStatus('Adding…');
    const res = await eclipse.albums.addUnreleased({
      title, artist, image: /^https:/.test(draft.image || '') ? draft.image : '', art: draft.art || '', link: draft.link || '', heard: draft.heard || null,
    });
    busy = false;
    if (!res || !res.ok) { setStatus((res && res.error) || 'Couldn’t add that song.'); return; }
    sheet.close();
    toast(res.existing ? `${title} is already in your library` : `Added ${title} as an unreleased single`);
    openWhenAdded(res.id);
  }

  function render() {
    const titleInput = h('input', { class: 'text-input', value: draft.title || '', maxlength: '300', placeholder: 'Song title', autocomplete: 'off', spellcheck: 'false' });
    const artistInput = h('input', { class: 'text-input', value: draft.artist || '', maxlength: '300', placeholder: 'Artist', autocomplete: 'off', spellcheck: 'false' });
    const go = () => add(titleInput, artistInput);
    for (const input of [titleInput, artistInput]) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    sheet.replaceChildren(
      h('div', { class: 'share-top' },
        h('h2', { class: 'share-title', id: 'song-sheet-title', text: 'Unreleased single' }),
        h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() },
          h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
            h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })))),
      h('p', { class: 'muted', text: draft.note }),
      h('div', { class: 'song-form' },
        cover({ title: draft.title, image: draft.image || draft.art || '' }),
        h('div', { class: 'song-fields' },
          h('label', { class: 'share-field' }, h('span', { class: 'label', text: 'Song' }), titleInput),
          h('label', { class: 'share-field' }, h('span', { class: 'label', text: 'Artist' }), artistInput))),
      h('p', { class: 'share-hint', text: 'It goes in your library as a single marked Unreleased, with its own rating and review. Eclipse counts its plays from now on, and when the song comes out you can turn it into the release.' }),
      h('p', { class: 'cover-status', role: 'status', 'aria-live': 'polite' }),
      h('div', { class: 'song-actions' },
        h('button', { class: 'button', onclick: () => sheet.close() }, 'Cancel'),
        h('button', { class: 'button button-primary', onclick: go }, 'Add and rate')));
    return draft.title ? (draft.artist ? titleInput : artistInput) : titleInput;
  }

  /** Show the sheet for a song: { title, artist, image, art, link, heard, note }. */
  function open(song) {
    draft = { ...song };
    busy = false;
    const first = render();
    if (!sheet.open) sheet.showModal();
    first.focus();
    first.select();
  }

  /** Rate the playing song as an unreleased single. `media` is the player's state, `art` its picture (a data: URL). */
  async function fromPlaying(media, art) {
    if (!media || media.status !== 'active' || !media.title) return;
    const heard = { track: media.title, artist: media.artist || '', album: media.album || '' };
    // A track that names its album is tagged properly; anything else is read like a video's title.
    const [guess, picture] = await Promise.all([eclipse.albums.guessSong(media.title, media.artist || '', Boolean(media.album)), asJpeg(art)]);
    open({
      title: (guess && guess.song) || media.title, artist: (guess && guess.artist) || media.artist || '', art: picture, heard,
      note: media.album
        ? 'Check the song and the artist. Eclipse will recognize it by these names whenever it plays.'
        : 'This is Eclipse’s reading of what’s playing. Check the song and the artist: a video’s title and uploader often aren’t them.',
    });
  }

  /** Add an unreleased single found from a SoundCloud or YouTube link: { title, artist, image, link }. */
  function fromLink(r, service) {
    open({
      title: r.title, artist: r.artist, image: r.image, link: r.link,
      note: `This is Eclipse’s reading of the title${service ? ` on ${service}` : ''}. Check the song and the artist: uploads are often named by whoever posted them.`,
    });
  }

  return { is, open, fromPlaying, fromLink };
})();
