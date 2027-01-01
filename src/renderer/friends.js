'use strict';

/* global eclipse, App, Drawer, Scene, Taste, Lists, h, toast, cover, starRow, formatRating, WEB */

// Friends: people with an account on the same Eclipse site who opened your
// friend link (or joined with your invite). Each is a profile you can compare
// with, like one you imported, that keeps itself up to date. This file draws
// where they show: the Friends card on Settings, the question a friend
// link asks, their ratings in the album panel, the Friends row on Home, and a
// friend's albums to browse and add from.
// eslint-disable-next-line no-unused-vars
const Friends = (() => {
  let info = { signedIn: false, stamp: 0, site: '', link: '', share: true, profiles: [], pending: null };
  let waitingOn = '';
  let pointed = '';        // the friend link Settings was opened for
  let byKey = new Map();   // album key -> [{ friend, album }], for the album panel
  let pasted = '';
  const listeners = new Set();

  const sheet = h('dialog', { class: 'song-sheet friend-sheet', 'aria-labelledby': 'friend-sheet-title' });
  document.body.append(sheet);
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  sheet.addEventListener('close', () => {
    const was = sheet.dataset.for;
    sheet.replaceChildren();
    sheet.dataset.for = '';
    // Closing the question without answering is "not now".
    if (was === 'pending' && info.pending) eclipse.friends.answer(false);
  });

  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const closeIcon = () => h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
    h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }));
  const sheetTop = (title) => h('div', { class: 'share-top' },
    h('h2', { class: 'share-title', id: 'friend-sheet-title', text: title }),
    h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() }, closeIcon()));

  function face(p, cls = '') {
    const letter = h('span', { class: `account-face ${cls}`, 'aria-hidden': 'true', text: (p.name || '?').trim().charAt(0).toUpperCase() });
    if (!p.picture) return letter;
    const img = h('img', { class: `account-face ${cls}`, src: p.picture, alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.replaceWith(letter));
    return img;
  }

  function ago(t) {
    const days = Math.floor((Date.now() - t) / 86_400_000);
    if (days < 1) return 'today';
    if (days < 2) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    return new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) });
  }

  /** How alike your genres are, as a percentage, or null when either of you has too few albums to say. */
  function match(p) {
    const mine = App.albums.filter((a) => a.genres.length);
    const theirs = p.albums.filter((a) => a.genres.length);
    if (mine.length < 3 || theirs.length < 3) return null;
    return Math.round(Taste.similarity(mine, theirs) * 100);
  }

  const rated = (p) => p.albums.filter((a) => a.rating);
  const latest = (p, n) => rated(p).sort((x, y) => (y.ratedAt || 0) - (x.ratedAt || 0)).slice(0, n);

  /** Run a call from a button, showing which one is busy and saying what went wrong. */
  async function act(name, fn, done = '') {
    if (waitingOn) return null;
    waitingOn = name;
    changed();
    let res = null;
    try {
      res = await fn();
      if (res && res.ok === false) { if (!res.signedOut) toast(res.error || 'That didn’t work.'); } else if (done) toast(done);
    } catch {
      toast('That didn’t work.');
    }
    waitingOn = '';
    changed();
    return res;
  }

  function armed(label, confirm, onConfirm, cls = 'button button-quiet') {
    let ready = false;
    const btn = h('button', { class: cls, onclick: () => { if (!ready) { ready = true; btn.textContent = confirm; return; } onConfirm(); } }, label);
    return btn;
  }

  /** The line under a friend's name where they have a song on. */
  function playingLine(p) {
    if (!p.playing) return null;
    return h('span', { class: 'friend-playing', title: [p.playing.title, p.playing.artist, p.playing.album].filter(Boolean).join(', ') },
      h('i', { class: 'friend-live', 'aria-hidden': 'true' }),
      h('span', { text: `Playing ${p.playing.title}${p.playing.artist ? `, ${p.playing.artist}` : ''}` }));
  }

  // -------------------------------------------------------------------------
  // A friend link's question
  // -------------------------------------------------------------------------
  function askPending() {
    const p = info.pending;
    const w = p.who;
    const done = (yes) => async () => {
      sheet.dataset.for = '';
      sheet.close();
      const res = await eclipse.friends.answer(yes);
      if (yes) toast(res && res.ok ? `You and ${w.name} are friends` : (res && res.error) || 'That didn’t work.');
    };
    sheet.dataset.for = 'pending';
    sheet.dataset.code = p.code;
    if (w.self || w.already) {
      sheet.replaceChildren(
        sheetTop(w.self ? 'That’s your own friend link' : 'Already friends'),
        h('p', { class: 'muted', text: w.self ? 'Send it to someone else with an account here: when they open it, you’re friends.' : `You and ${w.name} are friends already.` }),
        h('div', { class: 'drawer-actions' }, h('button', { class: 'button button-primary', onclick: done(false) }, 'OK')));
    } else {
      sheet.replaceChildren(
        sheetTop('Be friends?'),
        h('div', { class: 'account-who' }, face(w), h('div', { class: 'account-lines' },
          h('div', { class: 'account-name' }, h('span', { text: w.name })),
          h('p', { class: 'muted', text: 'sent you their friend link.' }))),
        h('p', { class: 'muted', text: `You and ${w.name} will see each other’s albums with their ratings and genres, the lists each of you shares, and the song each of you has on. Reviews, song ratings and listening history stay private. Either of you can end it at any time.` }),
        h('div', { class: 'drawer-actions' },
          h('button', { class: 'button button-primary', onclick: done(true) }, 'Be friends'),
          h('button', { class: 'button', onclick: done(false) }, 'Not now')));
    }
    if (!sheet.open) sheet.showModal();
  }

  // -------------------------------------------------------------------------
  // Someone's albums, to look through and add from: a friend's, or an imported profile's
  // -------------------------------------------------------------------------
  let browsing = null; // { id (the profile's), query, all }
  function browse(id) {
    browsing = { id, query: '', all: false };
    sheet.dataset.for = 'browse';
    drawBrowse();
    if (!sheet.open) sheet.showModal();
  }

  function drawBrowse(keepFocus = false) {
    const p = App.profiles.find((x) => x.id === browsing.id);
    if (!p) { sheet.close(); return; }
    const m = match(p);
    const q = browsing.query.trim().toLowerCase();
    const all = [...p.albums].sort((x, y) => (y.rating || 0) - (x.rating || 0) || (y.ratedAt || 0) - (x.ratedAt || 0) || x.title.localeCompare(y.title));
    const found = q ? all.filter((a) => a.title.toLowerCase().includes(q) || a.artist.toLowerCase().includes(q)) : all;
    const shown = browsing.all ? found : found.slice(0, 60);
    const search = h('input', { class: 'text-input', type: 'search', placeholder: `Search ${p.name}’s albums`, 'aria-label': `Search ${p.name}’s albums`, value: browsing.query, autocomplete: 'off' });
    search.addEventListener('input', () => { browsing.query = search.value; browsing.all = false; drawBrowse(true); });
    const list = h('ul', { class: 'friend-albums' }, shown.map((a) => {
      const mine = App.findByKey(a.artist, a.title);
      const open = () => { sheet.close(); if (mine) Drawer.open(mine.id); else Drawer.openExternal(a, p.name); };
      return h('li', { class: 'friend-album' },
        h('button', { class: 'mini-album', onclick: open },
          cover(a, 'cover-sm'),
          h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: a.title }), h('span', { class: 'result-sub', text: [a.artist, a.year].filter(Boolean).join(', ') })),
          h('span', { class: 'result-meta' }, a.rating ? starRow(a.rating, 'stars-sm') : h('span', { class: 'muted', text: 'Not rated' }))),
        mine
          ? h('span', { class: 'friend-have muted', text: mine.rating ? `You: ${formatRating(mine.rating)}` : 'In your library' })
          : h('button', {
            class: 'button', 'aria-label': `Add ${a.title} to your library`,
            onclick: async (e) => {
              e.currentTarget.disabled = true;
              const res = await eclipse.albums.add({ title: a.title, artist: a.artist, year: a.year, type: a.type, mbid: a.mbid, image: a.image, genres: a.genres, rating: null, plays: 0 });
              toast(res && res.ok ? `Added ${a.title} to your library` : 'Couldn’t add that album.');
            },
          }, 'Add'));
    }));
    const parts = [
      sheetTop(`${p.name}’s albums`),
      h('p', { class: 'muted', text: [plural(rated(p).length, 'album rated', 'albums rated'), m === null ? '' : `${m}% genre match`].filter(Boolean).join(', ') }),
      p.albums.length > 0 && !Scene.at(p.id) && h('div', {}, h('button', { class: 'button', onclick: () => { sheet.close(); Scene.meet(p.id); } }, 'See them on the map')),
      (p.lists || []).length > 0 && h('div', { class: 'friend-lists' }, h('h3', { class: 'label', text: 'Lists' }), h('div', { class: 'chips' }, p.lists.map((l) => h('button', { class: 'chip', onclick: () => { sheet.close(); Lists.show(l.id, p.friend); } }, l.title || 'Untitled list')))),
      all.length > 8 && search,
      found.length ? list : h('p', { class: 'muted', text: all.length ? 'Nothing matches.' : `${p.name} hasn’t added any albums yet.` }),
      found.length > shown.length && h('button', { class: 'button', onclick: () => { browsing.all = true; drawBrowse(); } }, `Show all ${found.length.toLocaleString()}`),
    ].filter(Boolean);
    if (keepFocus) {
      // Only the list and what follows change while typing: the search box keeps its place and its caret.
      const old = sheet.querySelector('input[type="search"]');
      if (old) {
        while (old.nextSibling) old.nextSibling.remove();
        sheet.append(...parts.slice(parts.indexOf(search) + 1));
        return;
      }
    }
    sheet.replaceChildren(...parts);
  }

  // -------------------------------------------------------------------------
  // Settings: the Friends card
  // -------------------------------------------------------------------------
  function compareWith(p) {
    App.compareWith = p.id;
    App.show('taste');
  }

  function linkPart() {
    if (!info.link) {
      return h('div', { class: 'drawer-actions' },
        h('button', { class: 'button', disabled: Boolean(waitingOn), onclick: () => act('link', () => eclipse.friends.setLink(true)) }, waitingOn === 'link' ? 'Making…' : 'Make a friend link'));
    }
    const link = `${info.site}/?friend=${info.link}`;
    const field = h('input', { class: 'text-input', readonly: 'readonly', value: link, 'aria-label': 'Your friend link', onfocus: (e) => e.target.select() });
    return h('div', { class: 'invite' }, field,
      h('button', { class: 'button', onclick: async () => { try { await navigator.clipboard.writeText(link); toast('Friend link copied'); } catch { field.focus(); toast('Copy the link from the box'); } } }, 'Copy'),
      armed('New link', 'Click again: the old one stops working', () => act('link', () => eclipse.friends.setLink(true), 'New friend link made')),
      h('button', { class: 'button button-quiet', disabled: Boolean(waitingOn), onclick: () => act('link', () => eclipse.friends.setLink(false)) }, 'Turn off'));
  }

  function pastePart() {
    const input = h('input', { class: 'text-input', value: pasted, placeholder: 'Paste a friend’s link', 'aria-label': 'A friend’s link', autocomplete: 'off', spellcheck: 'false' });
    const go = async () => {
      if (!input.value.trim()) return;
      const res = await act('look', () => eclipse.friends.look(input.value));
      if (res && res.ok) { pasted = ''; changed(true); }
    };
    input.addEventListener('input', () => { pasted = input.value; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return h('div', { class: 'invite' }, input, h('button', { class: 'button', disabled: Boolean(waitingOn), onclick: go }, waitingOn === 'look' ? 'Looking…' : 'Add friend'));
  }

  /** The card for Settings, or null when signed out with no friend link waiting. */
  function card() {
    if (!info.signedIn) {
      if (!info.pending) return null;
      return h('section', { class: 'card friends-card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'A friend link is waiting' })),
        h('p', { class: 'muted', text: 'Sign in above, and Eclipse asks whether to be friends with the person who sent it.' }),
        h('div', { class: 'drawer-actions' }, h('button', { class: 'button button-quiet', onclick: () => eclipse.friends.answer(false) }, 'Forget the link')));
    }
    const list = info.profiles;
    return h('section', { class: 'card friends-card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Friends' }),
        list.length > 0 && h('span', { class: 'muted', text: 'Find them around your map' })),
      list.length
        ? h('ul', { class: 'profile-list' }, list.map((p) => {
          const m = match(p);
          return h('li', { class: 'profile-row friend-row' },
            face(p, 'friend-face'),
            h('div', { class: 'result-text' },
              h('span', { class: 'result-title', text: p.name }),
              h('span', { class: 'result-sub', text: [plural(rated(p).length, 'album rated', 'albums rated'), m === null ? '' : `${m}% genre match`].filter(Boolean).join(', ') }),
              playingLine(p)),
            h('button', { class: 'button', onclick: () => browse(p.id) }, 'Albums'),
            h('button', { class: 'button', onclick: () => compareWith(p) }, 'Compare'),
            armed('Remove', 'Click again to remove', () => act('remove', () => eclipse.friends.remove(p.friend), `You and ${p.name} aren’t friends any more`)));
        }))
        : h('p', { class: 'muted', text: 'Nobody yet. Send your friend link to someone with an account here: when they open it, you’re friends.' }),
      h('h3', { class: 'label', text: 'Your friend link' }),
      linkPart(),
      h('p', { class: 'share-hint', text: 'Anyone with an account here who opens your link becomes your friend, both ways. Friends see your albums with their ratings and genres, the lists you share, and the song you have on (there’s a switch for that in Your account). Your reviews, song ratings and listening history stay private.' }),
      pastePart());
  }

  /** The switch for Your account: whether friends see the song you have on. */
  function shareSwitch() {
    if (!info.signedIn) return null;
    const box = h('input', { type: 'checkbox', 'data-pref': 'share-playing', checked: info.share, disabled: Boolean(waitingOn) });
    box.addEventListener('change', async () => {
      const on = box.checked;
      const res = await act('share', () => eclipse.friends.setShare(on));
      if (!res || !res.ok) changed(true);
    });
    return h('label', { class: 'share-check' }, box,
      h('span', {}, h('span', { text: 'Friends see what I’m playing' }),
        h('span', { class: 'share-hint', text: 'The song you have on, while it plays. Your other devices see it either way.' })));
  }

  // -------------------------------------------------------------------------
  // The album panel: what your friends gave this album
  // -------------------------------------------------------------------------
  function index() {
    byKey = new Map();
    for (const p of info.profiles) {
      for (const a of p.albums) {
        if (!a.rating) continue;
        if (!byKey.has(a.key)) byKey.set(a.key, []);
        byKey.get(a.key).push({ p, a });
      }
    }
  }

  const ratingsOf = (album, except) => (byKey.get(album.key) || []).filter(({ p }) => p.name !== except);

  /** What tells the album panel to redraw: your friends' ratings of this album. */
  function ratingsSig(album) {
    return album ? ratingsOf(album).map(({ p, a }) => `${p.friend}:${a.rating}:${p.name}`).join() : '';
  }

  /** A section for the album panel, or null when no friend rated the album. `except`: a name whose rating is shown already. */
  function ratingsSection(album, except = '') {
    const list = ratingsOf(album, except).sort((x, y) => y.a.rating - x.a.rating);
    if (!list.length) return null;
    return h('div', { class: 'drawer-section friend-ratings' },
      h('h3', { class: 'label', text: except ? 'Other friends' : list.length === 1 ? 'A friend’s rating' : 'Friends’ ratings' }),
      h('ul', { class: 'friend-rating-list' }, list.map(({ p, a }) => h('li', { class: 'friend-rating' },
        face(p, 'friend-face-sm'),
        h('span', { class: 'friend-rating-name', text: p.name }),
        starRow(a.rating, 'stars-sm'),
        h('span', { class: 'muted', text: formatRating(a.rating) })))));
  }

  // -------------------------------------------------------------------------
  // Home: what your friends are playing, and what they rated last
  // -------------------------------------------------------------------------
  function home() {
    const list = info.signedIn ? info.profiles : [];
    if (!list.length) return null;
    // Whoever has a song on comes first, then whoever rated something last.
    const last = (p) => Math.max(0, ...p.albums.map((a) => a.ratedAt || 0));
    const order = [...list].sort((x, y) => Boolean(y.playing) - Boolean(x.playing) || last(y) - last(x));
    return [
      h('div', { class: 'home-head' }, h('h2', { text: 'Friends' }),
        h('button', { class: 'link', 'data-fk': 'friends', onclick: () => App.views.import.open('account') }, plural(list.length, 'friend', 'friends'))),
      h('div', { class: 'friend-cards' }, order.map((p) => {
        const recent = latest(p, 5);
        const m = match(p);
        const on = p.playing;
        return h('article', { class: `friend-card${on ? ' is-playing' : ''}` },
          h('button', { class: 'friend-head', 'data-fk': `friend-${p.friend}`, title: `${p.name}’s albums`, onclick: () => browse(p.id) },
            face(p, 'friend-face'),
            h('span', { class: 'result-text' },
              h('span', { class: 'result-title', text: p.name }),
              on ? playingLine(p) : h('span', { class: 'result-sub', text: recent.length ? `Rated ${recent[0].title} ${ago(recent[0].ratedAt || 0)}` : 'Nothing rated yet' })),
            on && on.image ? h('img', { class: 'friend-now-art', src: on.image, alt: '', referrerpolicy: 'no-referrer' }) : null,
            m !== null && !on ? h('span', { class: 'friend-match', title: 'How alike your genres are', text: `${m}%` }) : null),
          recent.length > 0 && h('div', { class: 'friend-recent' }, recent.map((a) => h('button', {
            class: 'friend-rec', 'data-fk': `friend-${p.friend}-${a.id}`, title: `${a.title}, by ${a.artist}. ${p.name} gave it ${formatRating(a.rating)}.`,
            onclick: () => Drawer.openExternal(a, p.name),
          }, cover(a), h('span', { class: 'friend-rec-rating', text: formatRating(a.rating) })))));
      })),
    ];
  }

  // -------------------------------------------------------------------------
  function changed(force = false) {
    for (const fn of listeners) fn(force);
  }

  function take(next) {
    const was = info;
    info = next || was;
    index();
    App.setFriends(info.profiles, info.stamp !== was.stamp || info.signedIn !== was.signedIn);
    Drawer.refresh();
    // A friend link was opened: ask, or (signed out) point at where signing in is.
    const p = info.pending;
    if (p && p.who) {
      if (sheet.dataset.for !== 'pending' || sheet.dataset.code !== p.code) askPending();
    } else {
      if (sheet.dataset.for === 'pending') { sheet.dataset.for = ''; sheet.close(); }
      if (p && pointed !== p.code) {
        pointed = p.code;
        if (App.started) App.views.import.open('account'); else App.first = 'import';
      }
    }
    if (sheet.dataset.for === 'browse' && info.stamp !== was.stamp) drawBrowse();
    changed();
  }

  eclipse.friends.onChange(take);
  eclipse.friends.get().then(take).catch(() => {});
  // An album added from a friend's list: its row says so.
  document.addEventListener('eclipse:library', () => { if (sheet.dataset.for === 'browse') drawBrowse(); });

  return {
    card, shareSwitch, ratingsSection, ratingsSig, home, browse, match, face, playingLine,
    /** Call `fn(force)` when what this draws would look different. */
    onChange(fn) { listeners.add(fn); },
  };
})();
