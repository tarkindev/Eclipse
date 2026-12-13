'use strict';

/* global App, Drawer, Taste, Share, Wrapped, h, $, fill, starRow, cover, sleeve, formatRating, RATING_WORDS */

// Taste profile: what your ratings say about you, and how you compare.
(() => {
  const view = $('view-taste');
  const tooltip = $('tooltip');
  let compareId = '';

  const avg = Taste.avg;
  const stars = (r10) => `${(r10 / 2).toFixed(1)}★`;

  function hoverTip(el, lines) {
    el.addEventListener('pointerenter', () => {
      tooltip.replaceChildren(...lines.map((l, i) => (i === 0 ? h('strong', { text: l }) : h('div', { class: 'tip-line', text: l }))));
      tooltip.hidden = false;
      const r = el.getBoundingClientRect();
      const tw = tooltip.offsetWidth;
      const x = Math.min(window.innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2));
      tooltip.style.transform = `translate(${Math.round(x)}px, ${Math.round(r.top - tooltip.offsetHeight - 8)}px)`;
    });
    el.addEventListener('pointerleave', () => { tooltip.hidden = true; });
    return el;
  }

  const tile = (label, value, note) => h('div', { class: 'tile' },
    h('span', { class: 'label', text: label }),
    h('strong', { class: 'tile-value' }, value),
    note && h('span', { class: 'tile-note', text: note }));

  const card = (title, sub, ...body) => h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: title }), sub && h('span', { class: 'muted', text: sub })),
    ...body);

  function histogram(rated) {
    const counts = Array.from({ length: 10 }, (_, i) => rated.filter((a) => a.rating === i + 1).length);
    const max = Math.max(1, ...counts);
    return h('div', { class: 'histogram', role: 'img', 'aria-label': `Rating distribution: ${counts.map((c, i) => `${(i + 1) / 2} stars ${c}`).join(', ')}` },
      counts.map((c, i) => hoverTip(h('div', { class: 'hist-col' },
        h('div', { class: 'hist-bar-wrap' },
          h('div', { class: 'hist-bar', style: { height: `${c ? Math.max(2, (c / max) * 100) : 0}%` } })),
        h('span', { class: 'hist-label', text: (i + 1) % 2 === 0 ? `${(i + 1) / 2}★` : '' })),
      [`${formatRating(i + 1)} stars, ${RATING_WORDS[i + 1]}`, `${c.toLocaleString()} album${c === 1 ? '' : 's'}`, `${Math.round((c / rated.length) * 100)}% of your ratings`])));
  }

  /** Horizontal bars: length is how many albums, the number on the right is your average. */
  function barList(rows, unit) {
    const max = Math.max(1, ...rows.map((r) => r.count));
    return h('ol', { class: 'bars' }, rows.map((r) => hoverTip(h('li', { class: 'bar-row' },
      h('span', { class: 'bar-name', text: r.name }),
      h('span', { class: 'bar-track' }, h('span', { class: 'bar-fill', style: { width: `${(r.count / max) * 100}%` } })),
      h('span', { class: 'bar-value', text: stars(r.avg) })),
    [r.name, `${r.count.toLocaleString()} rated ${unit}${r.count === 1 ? '' : 's'}`, `Average ${stars(r.avg)}`, r.best ? `Top: ${r.best.title}` : ''].filter(Boolean))));
  }

  const groupBy = Taste.groupBy;

  function miniAlbum(a, right, onClick) {
    return h('li', {}, h('button', { class: 'mini-album', onclick: onClick },
      cover(a, 'cover-sm'),
      h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: a.title }), h('span', { class: 'result-sub', text: a.artist })),
      h('span', { class: 'result-meta' }, right)));
  }

  function comparison(rated) {
    if (!App.profiles.length) {
      return card('Compare tastes', null,
        h('p', { class: 'muted', text: 'Import a friend’s Eclipse profile or a Last.fm username to see how your tastes line up.' }),
        h('button', { class: 'button', onclick: () => App.show('import') }, 'Import a profile'));
    }
    // "Compare" on a friend opens this screen on them.
    if (App.compareWith) { compareId = App.compareWith; App.compareWith = ''; }
    if (!App.profiles.some((p) => p.id === compareId)) compareId = App.profiles[0].id;
    const prof = App.profiles.find((p) => p.id === compareId);
    const select = h('select', { class: 'select', 'aria-label': 'Compare with' }, App.profiles.map((p) => h('option', { value: p.id, text: p.name })));
    select.value = compareId;
    select.addEventListener('change', () => { compareId = select.value; update(); });

    const { sim, shared, bothRated, agreement, mineByKey } = Taste.compare(App.albums, prof);
    const disagreements = [...bothRated].sort((a, b) => Math.abs(b.t.rating - b.m.rating) - Math.abs(a.t.rating - a.m.rating)).filter(({ t, m }) => Math.abs(t.rating - m.rating) >= 3).slice(0, 5);

    // Their favorites you don't have, leaning toward genres you already love.
    const myVec = Taste.vector(rated);
    const recs = prof.albums
      .filter((a) => !mineByKey.has(a.key) && (a.rating ? a.rating >= 8 : a.plays > 0))
      .map((a) => {
        const fit = a.genres.reduce((s, g) => s + (myVec.get(g.name) || 0) * g.w, 0);
        const base = a.rating ? a.rating / 10 : Math.min(1, Math.log10(1 + a.plays) / 3);
        return { a, score: base * (0.4 + fit) };
      })
      .sort((x, y) => y.score - x.score)
      .slice(0, 8);

    return card(`You and ${prof.name}`, null,
      h('div', { class: 'card-tools' }, select, Share.button('compare', () => ({ profileId: compareId }))),
      h('div', { class: 'tiles tiles-3' },
        tile('Genre match', `${Math.round(sim * 100)}%`, 'How much your genres overlap'),
        tile('Albums in common', shared.length.toLocaleString(), `${prof.albums.length.toLocaleString()} in their profile`),
        tile('Rating agreement', agreement == null ? '–' : `${Math.round(agreement * 100)}%`, bothRated.length ? `Across ${bothRated.length} albums you both rated` : 'No albums rated by both of you yet')),
      disagreements.length > 0 && h('div', {},
        h('h3', { class: 'label', text: 'Where you disagree' }),
        h('ul', { class: 'mini-list' }, disagreements.map(({ t, m }) => miniAlbum(m,
          h('span', { class: 'versus' }, `You ${formatRating(m.rating)}★`, h('span', { class: 'muted', text: `, ${prof.name.split(' ')[0]} ${formatRating(t.rating)}★` })),
          () => Drawer.open(m.id))))),
      recs.length > 0 && h('div', {},
        h('h3', { class: 'label', text: `From ${prof.name}’s favorites` }),
        h('ul', { class: 'mini-list' }, recs.map(({ a }) => miniAlbum(a,
          a.rating ? starRow(a.rating, 'stars-sm') : h('span', { class: 'muted', text: `${a.plays.toLocaleString()} plays` }),
          () => Drawer.openExternal(a, prof.name))))));
  }

  function update() {
    tooltip.hidden = true;
    const rated = App.albums.filter((a) => a.rating);
    const header = h('div', { class: 'view-header' }, h('div', {},
      h('h1', { class: 'view-title', text: 'Your taste' }),
      h('p', { class: 'view-subtitle', text: rated.length ? `Based on ${rated.length.toLocaleString()} rated album${rated.length === 1 ? '' : 's'}` : '' })),
    rated.length >= 3 && Share.button('profile', {}));

    if (rated.length < 3) {
      fill(view, header,
        Wrapped.tasteCard(),
        h('div', { class: 'empty-state' },
          h('div', { class: 'empty-orbit', 'aria-hidden': 'true' }),
          h('h2', { text: 'Rate a few more albums' }),
          h('p', { text: `Your taste profile appears after 3 ratings${rated.length ? ` (you have ${rated.length})` : ''}. Import your ratings from RateYourMusic or a spreadsheet to fill it in quickly.` }),
          h('div', { class: 'empty-actions' },
            h('button', { class: 'button button-primary', onclick: () => App.show('library') }, 'Rate albums'),
            h('button', { class: 'button', onclick: () => App.show('import') }, 'Import ratings'))),
        App.profiles.length ? comparison(rated) : null);
      return;
    }

    const tagged = rated.filter((a) => a.genres.length);
    const genres = groupBy(tagged, (a) => a.genres.slice(0, 4).map((g) => g.name)).sort((a, b) => b.count - a.count).slice(0, 12);
    const families = groupBy(tagged, (a) => [...new Set(a.genres.slice(0, 4).map((g) => Taste.familyOf(g.name)))]).sort((a, b) => b.count - a.count);
    const decades = groupBy(rated, (a) => (a.year ? `${Math.floor(a.year / 10) * 10}s` : null)).sort((a, b) => a.name.localeCompare(b.name));
    const artists = groupBy(rated, (a) => a.artist).filter((r) => r.count >= 2).sort((a, b) => b.avg - a.avg || b.count - a.count).slice(0, 8);
    const loved = groupBy(tagged, (a) => a.genres.slice(0, 4).map((g) => g.name)).filter((g) => g.count >= 3).sort((a, b) => b.avg - a.avg)[0];
    const thisYear = rated.filter((a) => a.ratedAt && new Date(a.ratedAt).getFullYear() === new Date().getFullYear()).length;
    const p = Taste.personality(rated);
    const favorites = [...rated].sort((a, b) => b.rating - a.rating || (b.ratedAt || 0) - (a.ratedAt || 0)).slice(0, 6);

    const decadeMax = Math.max(1, ...decades.map((d) => d.count));

    fill(view, header,
      Wrapped.tasteCard(),
      h('div', { class: 'tiles' },
        tile('Average rating', h('span', { class: 'tile-stars' }, starRow(Math.round(avg(rated)), 'stars-md'), (avg(rated) / 2).toFixed(2)), p.label),
        tile('Most loved genre', loved ? loved.name : '–', loved ? `${stars(loved.avg)} across ${loved.count} albums` : 'Needs 3 rated albums in one genre'),
        tile('Home family', families[0] ? families[0].name : '–', families[0] ? `${Math.round((families[0].count / Math.max(1, tagged.length)) * 100)}% of tagged ratings` : 'Waiting for genre tags'),
        tile('Rated this year', thisYear.toLocaleString(), `${App.albums.length.toLocaleString()} albums in your library`)),
      card('Favorites', 'Your six highest rated', h('div', { class: 'fav-row' }, favorites.map((a) => h('button', { class: 'fav', title: `${a.title}, by ${a.artist}`, onclick: () => Drawer.open(a.id) },
        sleeve(a), h('span', { class: 'card-title', text: a.title }), h('span', { class: 'card-artist', text: a.artist }), starRow(a.rating, 'stars-sm'))))),
      h('div', { class: 'cards' },
        card('How you rate', p.note, histogram(rated)),
        genres.length ? card('Genres', 'The line is how many you’ve rated, the number is your average', barList(genres, 'album'))
          : card('Genres', null, h('p', { class: 'muted', text: 'Genre tags are still being looked up.' })),
        families.length > 0 && card('Genre families', 'The line is how many you’ve rated, the number is your average', barList(families.slice(0, 10), 'album')),
        decades.length > 0 && card('Decades', 'Albums rated per decade', h('div', { class: 'histogram histogram-decades' },
          decades.map((d) => hoverTip(h('div', { class: 'hist-col' },
            h('div', { class: 'hist-bar-wrap' }, h('div', { class: 'hist-bar', style: { height: `${Math.max(2, (d.count / decadeMax) * 100)}%` } })),
            h('span', { class: 'hist-label', text: `’${d.name.slice(2)}` })),
          [d.name, `${d.count} album${d.count === 1 ? '' : 's'}`, `Average ${stars(d.avg)}`, `Top: ${d.best.title}`])))),
        artists.length > 0 && card('Top artists', 'At least 2 rated albums', h('ol', { class: 'artist-list' }, artists.map((r, i) => h('li', { class: 'artist-row' },
          h('span', { class: 'rank', text: String(i + 1) }),
          h('span', { class: 'artist-name', text: r.name }),
          h('span', { class: 'muted', text: `${r.count} albums` }),
          h('span', { class: 'bar-value', text: stars(r.avg) }))))),
        comparison(rated)));
  }

  App.register('taste', { update });
})();
