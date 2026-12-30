'use strict';

/* global App, Drawer, Drag, Orbits, Rewind, Scene, Taste, Share, Wrapped, h, $, fill, starRow, cover, formatRating, RATING_WORDS, PHONE */

// Taste profile: what your ratings say about you, and how you compare. The
// records of your library stand here in stacks, by score, decade, genre or
// artist, or spread out against someone else's scores. This says which record
// belongs in which stack; the space draws them (map.js).
(() => {
  const view = $('view-taste');
  const tooltip = $('tooltip');
  let by = 'score';   // how the records are stacked: score, decade, genre or artist
  let compareId = ''; // whose scores yours are set against, if anyone's
  let laid = '';      // what the stacks showed when they were last laid

  /** Your albums, with the ratings they had at the date Rewind is at, if it's on. */
  const library = () => { const then = Rewind.then; return then ? App.albums.filter((a) => then.ratings.has(a.id)).map((a) => ({ ...a, rating: then.ratings.get(a.id) })) : App.albums; };
  const ratedNow = () => library().filter((a) => a.rating);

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

  const card = (title, sub, ...body) => h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: title }), sub && h('span', { class: 'muted', text: sub })),
    ...body);

  /** Horizontal bars: length is how many albums, the number on the right is your average. */
  function barList(rows, unit) {
    const max = Math.max(1, ...rows.map((r) => r.count));
    return h('ol', { class: 'bars' }, rows.map((r) => hoverTip(h('li', { class: 'bar-row' },
      h('span', { class: 'bar-name', text: Orbits.genreName(r.name) }),
      h('span', { class: 'bar-track' }, h('span', { class: 'bar-fill', style: { width: `${(r.count / max) * 100}%` } })),
      h('span', { class: 'bar-value', text: stars(r.avg) })),
    [Orbits.genreName(r.name), `${r.count.toLocaleString()} rated ${unit}${r.count === 1 ? '' : 's'}`, `Average ${stars(r.avg)}`, r.best ? `Top: ${r.best.title}` : ''].filter(Boolean))));
  }

  const groupBy = Taste.groupBy;

  function miniAlbum(a, right, onClick) {
    return h('li', {}, h('button', { class: 'mini-album', onclick: onClick },
      cover(a, 'cover-sm'),
      h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: a.title }), h('span', { class: 'result-sub', text: a.artist })),
      h('span', { class: 'result-meta' }, right)));
  }

  // ---- The stacks ------------------------------------------------------------
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const who = () => App.profiles.find((p) => p.id === compareId) || null;

  const words = h('div', { class: 'taste-words' });
  const tools = h('div', { class: 'taste-tools' });
  const axis = h('div', { class: 'taste-axis' });
  const chart = h('div', { class: 'taste-chart', tabindex: '0', role: 'application' }, axis);
  const said = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const side = h('aside', { class: 'taste-side', 'aria-label': 'In short' });
  const top = h('div', { class: 'taste-top' }, h('div', { class: 'taste-main' }, h('header', { class: 'taste-head' }, words, tools), chart, said), side);
  const more = h('div', { class: 'taste-more' });

  /** The stacks to show. At an earlier date they're today's stacks, with what was in each by then. */
  function stacksNow(rated) {
    if (!Rewind.on) return { stacks: stacksOf(rated), most: 0 };
    const today = stacksOf(App.albums.filter((a) => a.rating)); const { of } = today; const sorted = highestFirst(rated);
    return { stacks: today.map((s) => ({ ...s, list: sorted.filter((a) => of(a) === s.key) })), most: Math.max(0, ...today.map((s) => s.list.length)) };
  }
  const highestFirst = (list) => [...list].sort((a, b) => b.rating - a.rating || (a.ratedAt || 0) - (b.ratedAt || 0));
  /** The stacks, first to last: { key, label, list, tip, genre }, and `of`, which says the stack an album is in. Lowest in a stack is what you rate highest. */
  function stacksOf(rated) {
    const sorted = highestFirst(rated);
    const stacks = (keys, of) => { const m = new Map(keys.map((k) => [k.key, { ...k, list: [] }])); for (const a of sorted) { const s = m.get(of(a)); if (s) s.list.push(a); } return Object.assign([...m.values()], { of }); };
    if (by === 'score') return stacks(Array.from({ length: 10 }, (_, i) => ({ key: i + 1, label: formatRating(i + 1), tip: `${formatRating(i + 1)} stars, ${RATING_WORDS[i + 1]}` })), (a) => a.rating);
    if (by === 'decade') {
      const of = (a) => (a.year ? Math.floor(a.year / 10) * 10 : 0); const all = rated.map(of).filter(Boolean); const keys = [];
      if (all.length) for (let y = Math.min(...all); y <= Math.max(...all); y += 10) keys.push({ key: y, label: PHONE.matches ? `’${String(y).slice(2)}s` : `${y}s`, tip: `${y}s` });
      return stacks(keys, of);
    }
    if (by === 'genre') {
      const wells = Scene.genres(); const home = new Map(wells.flatMap((w) => w.ids.map((id) => [id, w.name])));
      const all = stacks(wells.map((w) => ({ key: w.name, label: w.label, tip: w.label, genre: w })), (a) => home.get(a.id));
      return Object.assign(all.filter((s) => s.list.length).sort((a, b) => Boolean(a.genre.bare) - Boolean(b.genre.bare)).slice(0, PHONE.matches ? 5 : 13), { of: all.of });
    }
    return stacks(groupBy(rated, (a) => a.artist).sort((a, b) => b.count - a.count || b.avg - a.avg).slice(0, PHONE.matches ? 6 : 10).map((r) => ({ key: r.name, label: r.name, tip: r.name })), (a) => a.artist);
  }

  /** What the stacks say, as a headline and a line under it. */
  function sayStacks(rated, stacks) {
    const heaviest = stacks.reduce((m, s) => (s.list.length > m.list.length ? s : m), stacks[0] || { label: '', list: [] }); const most = heaviest.list.length * 2 > rated.length;
    const total = `${plural(rated.length, 'album')} rated, ${stars(avg(rated))} on average.`;
    if (by === 'score') return [most ? `Most of your albums land on ${heaviest.label}` : `You give ${heaviest.label} stars most often`, total];
    if (by === 'decade') { const none = rated.filter((a) => !a.year).length; return [most ? `Most of what you rate is from the ${heaviest.tip}` : `The ${heaviest.tip || 'years'} weigh the most`, `${total}${none ? ` ${none.toLocaleString()} without a year ${none === 1 ? 'isn’t' : 'aren’t'} here.` : ''}`]; }
    if (by === 'genre') { const top1 = stacks.find((s) => !s.genre.bare); const rest = rated.length - stacks.reduce((n, s) => n + s.list.length, 0); return [top1 ? `${top1.label} pulls you hardest` : 'No genres yet', `Each album stands under the genre that pulls it most.${rest > 0 ? ` ${plural(rest, 'album')} in other genres ${rest === 1 ? 'isn’t' : 'aren’t'} shown.` : ''}`]; }
    return [`${heaviest.label} takes the most room`, `The ${stacks.length === 1 ? 'artist' : `${stacks.length} artists`} you’ve rated the most albums by.`];
  }

  /** What they say while Rewind is on: when it is, and what you'd rated. */
  function sayThen(rated, then) {
    const n = plural(rated.length, 'album');
    return [then.title, !rated.length ? 'Nothing rated yet.' : then.byYear ? `${n} you’ve rated ${rated.length === 1 ? 'was' : 'were'} out, ${stars(avg(rated))} on average.` : `${n} rated, ${stars(avg(rated))} on average.`];
  }

  /** How big a stack's name can be with its longest word still in one piece, in pixels. */
  const ruler = document.createElement('canvas').getContext('2d');
  function fit(label, wide) { ruler.font = '500 100px Jost, "Segoe UI", sans-serif'; const long = Math.max(...label.split(' ').map((w) => ruler.measureText(w).width)); return Math.min(15, Math.max(10, Math.floor(((wide - 3) / long) * 200) / 2)); }

  let columns = []; // where the stacks stand
  /** Put the records in their places and write the names under them. */
  function lay(rated) {
    const prof = who(); const at = (x, y) => ({ left: `${x}px`, top: `${y}px` });
    if (prof) {
      const { bothRated } = Taste.compare(App.albums, prof); const cells = new Map();
      for (const { t, m } of bothRated) { const k = `${m.rating}|${t.rating}`; if (!cells.has(k)) cells.set(k, { mine: m.rating, theirs: t.rating, ids: [] }); cells.get(k).ids.push(m.id); }
      const { x0, y0, cell } = Scene.plane(chart, [...cells.values()], { name: prof.name, of: new Map(bothRated.map(({ t, m }) => [m.id, t])) });
      const nums = Array.from({ length: 10 }, (_, i) => i + 1); const small = cell < 26;
      fill(axis,
        nums.map((n) => (!small || n % 2 === 0) && h('span', { class: 'tick tick-x', style: at(x0 + (n - 0.5) * cell, y0 + 6), text: formatRating(n) })),
        nums.map((n) => (!small || n % 2 === 0) && h('span', { class: 'tick tick-y', style: at(x0 - 8, y0 - (n - 0.5) * cell), text: formatRating(n) })),
        h('span', { class: 'axis-name axis-you', style: at(x0 + 5 * cell, y0 + 24), text: 'Your score' }),
        h('span', { class: 'axis-name axis-them', style: at(x0 - 34, y0 - 5 * cell), text: 'Their score' }),
        !bothRated.length && h('p', { class: 'axis-none', text: 'No albums rated by both of you yet.' }));
      chart.setAttribute('aria-label', `Albums you and ${prof.name} both rated, your score across and theirs going up. Arrow keys go from one to the next, Enter opens it.`);
      return;
    }
    const { stacks, most } = stacksNow(rated); const { floor, cols } = Scene.stack(chart, stacks.map((s) => s.list.map((a) => a.id)), most); columns = cols;
    fill(axis, stacks.map((s, i) => {
      const { x, wide } = cols[i]; const n = s.list.length; const mean = n ? stars(avg(s.list)) : '';
      const name = s.genre && !s.genre.bare ? h('button', { class: 'stack-title', 'aria-label': `${s.label}, on the map`, onclick: () => Scene.visit(s.genre), text: s.label }) : h('span', { class: 'stack-title', text: s.label });
      return hoverTip(h('div', { class: 'stack-name', style: { ...at(x - wide / 2, floor + 68), width: `${wide}px`, fontSize: `${fit(s.label, wide)}px` } }, name, h('span', { class: 'stack-count', text: by !== 'score' && n && wide > 66 ? `${n.toLocaleString()}, ${mean}` : n.toLocaleString() })),
        [s.tip, plural(n, 'album'), n && by === 'score' ? `${Math.round((n / rated.length) * 100)}% of your ratings` : '', n && by !== 'score' ? `Average ${mean}` : '', n && by !== 'score' ? `Top: ${s.list[0].title}` : ''].filter(Boolean));
    }));
    chart.setAttribute('aria-label', `Your rated albums, stacked by ${by}: ${stacks.map((s) => `${s.tip || s.label}, ${s.list.length}`).join('; ')}. Arrow keys go from one to the next, Enter opens it.`);
  }

  // A record in the stacks: rest on it to see what it is, click it to open it. With the keyboard, the arrows go from one to the next.
  let looking = null; // the one the keyboard is on
  const open = (id) => { if (Rewind.on) Rewind.ask(id); else Drawer.open(id); };
  const look = (id) => { Scene.look(id); chart.classList.toggle('is-over', Boolean(id)); };
  chart.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' && !('dragging' in document.body.dataset)) look(Scene.pileAt(e.clientX, e.clientY)); });
  chart.addEventListener('pointerleave', () => look(null));
  chart.addEventListener('click', (e) => { const id = Scene.pileAt(e.clientX, e.clientY); if (id) { looking = id; look(null); open(id); } });
  chart.addEventListener('blur', () => look(null));
  chart.addEventListener('keydown', (e) => {
    if (e.target !== chart || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' && looking && App.byId.has(looking)) { e.preventDefault(); look(null); open(looking); return; }
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!way) return;
    e.preventDefault();
    const next = looking && Scene.stacked(looking) ? Scene.pileBeside(looking, ...way) || looking : Scene.firstPiled(); if (!next) return;
    looking = next; look(next);
    const a = library().find((o) => o.id === next); if (a) said.textContent = `${a.title} by ${a.artist}, ${formatRating(a.rating)} stars`;
  });

  // Stacked by score, the stacks take a record you throw at them (drag.js).
  Drag.zone(chart, (x, y) => { const b = chart.getBoundingClientRect(); return x >= b.left && x <= b.right && y >= b.top && y <= b.bottom && columns[Scene.columnAt(x)] ? `r${Scene.columnAt(x) + 1}` : ''; }, {
    name: 'stacks', when: () => App.active === 'taste' && by === 'score' && !who() && !Rewind.on && columns.length === 10,
    over: (score) => { chart.querySelectorAll('.stack-name').forEach((el, i) => el.classList.toggle('is-target', i + 1 === score)); },
  });
  chart.addEventListener('pointerdown', (e) => { const id = Scene.pileAt(e.clientX, e.clientY); if (id && e.button === 0 && e.isPrimary && !e.target.closest('button')) { look(null); Drag.press({ id }, e); } });

  // ---- The words beside and below ----------------------------------------------
  /** A fact: what it is, what it comes to, and a word on it. */
  const fact = (label, value, note) => h('div', { class: 'fact' }, h('dt', { text: label }), h('dd', {}, h('strong', {}, value), note && h('span', { text: note })));

  function renderTools(rated) {
    const prof = who(); const held = tools.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    const pick = App.profiles.length > 0 && !Rewind.on && h('select', { class: 'select', 'data-fk': 'with', 'aria-label': 'Compare with', onchange: () => Scene.rearrange(() => { compareId = pick.value; render(); }) },
      h('option', { value: '', text: prof ? 'Just you' : 'Compare with…' }), App.profiles.map((p) => h('option', { value: p.id, text: p.name })));
    if (pick) pick.value = compareId;
    fill(tools,
      !prof && h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Stack by' }, [['score', 'Score'], ['decade', 'Decade'], ['genre', 'Genre'], ['artist', 'Artist']].map(([k, t]) => h('button', {
        class: 'seg-item', role: 'radio', 'data-fk': k, 'aria-checked': String(by === k), onclick: () => { if (by !== k) Scene.rearrange(() => { by = k; render(); }); } }, t))),
      pick,
      !prof && (rated.length >= 3 || Rewind.on) && h('button', { class: 'button', 'data-fk': 'rewind', 'aria-pressed': String(Rewind.on), title: 'See your taste at an earlier date', onclick: () => Rewind.toggle() }, 'Rewind'),
      Rewind.on ? null : prof ? Share.button('compare', () => ({ profileId: compareId })) : rated.length >= 3 && Share.button('profile', {}));
    if (held) { const el = tools.querySelector(`[data-fk="${held}"]`); if (el) el.focus(); }
  }

  /** You and someone else. */
  function renderCompared(rated, prof) {
    const { sim, shared, bothRated, agreement, mineByKey } = Taste.compare(App.albums, prof); const first = prof.name.split(' ')[0];
    const close = bothRated.filter(({ t, m }) => Math.abs(t.rating - m.rating) <= 1).length;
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
    fill(words, h('h1', { class: 'view-title', text: `You and ${prof.name}` }),
      h('p', { text: bothRated.length ? `${plural(bothRated.length, 'album')} you both rated, ${close.toLocaleString()} within half a star of each other. Those sit along the line; the further off it, the more you disagree.` : 'Where your scores meet shows here once you’ve both rated the same albums.' }));
    fill(side,
      h('dl', { class: 'facts' },
        fact('Genre match', `${Math.round(sim * 100)}%`, 'How much your genres overlap'),
        fact('Albums in common', shared.length.toLocaleString(), `${prof.albums.length.toLocaleString()} in their profile`),
        fact('Rating agreement', agreement == null ? '–' : `${Math.round(agreement * 100)}%`, bothRated.length ? `Across ${plural(bothRated.length, 'album')} you both rated` : 'No albums rated by both of you yet')),
      disagreements.length > 0 && h('div', {},
        h('h2', { class: 'label', text: 'Where you disagree' }),
        h('ul', { class: 'mini-list' }, disagreements.map(({ t, m }) => miniAlbum(m,
          h('span', { class: 'versus' }, `You ${formatRating(m.rating)}★`, h('span', { class: 'muted', text: `, ${first} ${formatRating(t.rating)}★` })),
          () => Drawer.open(m.id))))));
    fill(more, recs.length > 0 && card(`From ${prof.name}’s favorites`, 'Not in your library yet',
      h('ul', { class: 'mini-list mini-list-wide' }, recs.map(({ a }) => miniAlbum(a,
        a.rating ? starRow(a.rating, 'stars-sm') : h('span', { class: 'muted', text: `${a.plays.toLocaleString()} plays` }),
        () => Drawer.openExternal(a, prof.name))))));
  }

  /** You. */
  function renderYou(rated) {
    const tagged = rated.filter((a) => a.genres.length); const most = (list) => list.sort((a, b) => b.count - a.count);
    const all = groupBy(tagged, (a) => a.genres.slice(0, 4).map((g) => g.name)); const loved = all.filter((g) => g.count >= 3).sort((a, b) => b.avg - a.avg)[0];
    const genres = most(all).slice(0, 12);
    const families = most(groupBy(tagged, (a) => [...new Set(a.genres.slice(0, 4).map((g) => Taste.familyOf(g.name)))]));
    const artists = groupBy(rated, (a) => a.artist).filter((r) => r.count >= 2).sort((a, b) => b.avg - a.avg || b.count - a.count).slice(0, 8);
    const thisYear = rated.filter((a) => a.ratedAt && new Date(a.ratedAt).getFullYear() === new Date().getFullYear()).length;
    const p = Taste.personality(rated);
    const favorites = [...rated].sort((a, b) => b.rating - a.rating || (b.ratedAt || 0) - (a.ratedAt || 0)).slice(0, 6);
    const then = Rewind.then; more.hidden = Boolean(then); const [title, text] = then ? sayThen(rated, then) : sayStacks(rated, stacksOf(rated));
    fill(words, h('h1', { class: 'view-title', text: title }), h('p', { text }));
    if (then && !rated.length) fill(side); else fill(side,
      h('dl', { class: 'facts' },
        fact('How you rate', p.label, p.note),
        fact('Most loved genre', loved ? Orbits.genreName(loved.name) : '–', loved ? `${stars(loved.avg)} across ${loved.count} albums` : 'Needs 3 rated albums in one genre'),
        fact('Home family', families[0] ? families[0].name : '–', families[0] ? `${Math.round((families[0].count / Math.max(1, tagged.length)) * 100)}% of tagged ratings` : 'Waiting for genre tags'),
        !then && fact('Rated this year', thisYear.toLocaleString(), `${App.albums.length.toLocaleString()} albums in your library`)),
      h('div', {}, h('h2', { class: 'label', text: 'Your highest rated' }),
        h('div', { class: 'taste-favs' }, favorites.map((a) => h('button', { 'aria-label': `${a.title} by ${a.artist}, ${formatRating(a.rating)} stars`, title: `${a.title}, by ${a.artist}`, 'data-rec': a.id, onclick: () => open(a.id) }, cover(a))))));
    if (!then) fill(more, h('div', { class: 'cards' },
      genres.length ? card('Genres', 'The line is how many you’ve rated, the number is your average', barList(genres, 'album'))
        : card('Genres', null, h('p', { class: 'muted', text: 'Genre tags are still being looked up.' })),
      families.length > 0 && card('Genre families', 'The line is how many you’ve rated, the number is your average', barList(families.slice(0, 10), 'album')),
      artists.length > 0 && card('Top artists', 'At least 2 rated albums', h('ol', { class: 'artist-list' }, artists.map((r, i) => h('li', { class: 'artist-row' },
        h('span', { class: 'rank', text: String(i + 1) }),
        h('span', { class: 'artist-name', text: r.name }),
        h('span', { class: 'muted', text: `${r.count} albums` }),
        h('span', { class: 'bar-value', text: stars(r.avg) }))))),
      Wrapped.tasteCard(),
      !App.profiles.length && card('Compare tastes', null,
        h('p', { class: 'muted', text: 'Import a friend’s Eclipse profile or a Last.fm username to see how your tastes line up.' }),
        h('div', {}, h('button', { class: 'button', onclick: () => App.views.import.open('music') }, 'Import a profile')))));
  }

  /** What decides where the records stand. */
  const shapeOf = (rated) => { const prof = who(); return JSON.stringify([by, compareId, prof ? prof.albums.map((a) => [a.key, a.rating]) : 0, rated.map((a) => [a.id, a.rating, by === 'decade' ? a.year : by === 'artist' ? a.artist : 0]), by === 'genre' ? Scene.genres().map((g) => [g.name, g.ids]) : 0]); };

  function render() {
    tooltip.hidden = true;
    // "Compare" on a friend opens this screen on them.
    if (App.compareWith) { compareId = App.compareWith; App.compareWith = ''; }
    if (!who() || Rewind.on) compareId = '';
    const rated = ratedNow(); const prof = who(); if (prof) more.hidden = false;
    if (rated.length < 3 && !prof && !Rewind.on) {
      laid = '';
      fill(view,
        h('div', { class: 'view-header' }, h('h1', { class: 'view-title', text: 'Your taste' })),
        h('div', { class: 'empty-state' },
          h('div', { class: 'empty-orbit', 'aria-hidden': 'true' }),
          h('h2', { text: 'Rate a few more albums' }),
          h('p', { text: `Your taste profile appears after 3 ratings${rated.length ? ` (you have ${rated.length})` : ''}. Import your ratings from RateYourMusic or a spreadsheet to fill it in quickly.` }),
          h('div', { class: 'empty-actions' },
            h('button', { class: 'button button-primary', onclick: () => App.show('library') }, 'Rate albums'),
            h('button', { class: 'button', onclick: () => App.views.import.open('music') }, 'Import ratings'),
            App.profiles.length > 0 && h('button', { class: 'button', onclick: () => { compareId = App.profiles[0].id; render(); } }, `Compare with ${App.profiles[0].name}`))),
        Wrapped.tasteCard());
      Scene.stack(chart, []);
      return;
    }
    if (top.parentElement !== view) fill(view, top, more);
    renderTools(rated);
    if (prof) renderCompared(rated, prof); else renderYou(rated);
    lay(rated); laid = shapeOf(rated); size = `${chart.clientWidth} ${chart.clientHeight}`;
  }

  /** Your library changed. A record that belongs elsewhere now moves there; otherwise only the words are written again. */
  function update() {
    const moved = laid && laid !== shapeOf(ratedNow());
    if (moved) Scene.rearrange(render); else render();
  }

  /** Rewind went to another date (its ratings by album), or back to today (null). Records leave their stacks, or land in the ones they were in. */
  function rewound(ratings) { Scene.rearrange(() => { Scene.goBack(ratings); render(); }, 420, 0); }

  /** The date moved on without anything else changing. */
  function retitle() { const t = words.querySelector('h1'); if (t && Rewind.then) t.textContent = Rewind.then.title; }

  let size = '';
  new ResizeObserver(() => { const now = `${chart.clientWidth} ${chart.clientHeight}`; if (now === size || !chart.clientWidth || !chart.isConnected) return; size = now; lay(ratedNow()); }).observe(chart);
  PHONE.addEventListener('change', () => { if (App.active === 'taste') render(); });

  App.register('taste', { update, rewound, retitle });
})();
