'use strict';

// Wrapped: your year in albums, from January 1 to November 30, out on
// December 1. Every number comes from what Eclipse really holds: ratings and
// reviews in the library, the play log, and imported Spotify and Apple Music history. A slide
// whose data isn't there is left out; nothing is estimated or filled in.
// Each slide also gets a song from the music it's about.
//
// compute() is the arithmetic. The Wrapped class keeps one result per year
// (wrapped.json), looks up albums that aren't in the library so the top-album
// rule can be applied to them, and remembers which years you've opened.

const host = require('./host');
const { EventEmitter } = require('./emitter');
const { Resolver, trackKey, nameKey } = require('./listening');

const DAY = 86400000;
const FIRST_YEAR = 2026;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const LOOKUP_BUDGET = 40;   // albums outside the library looked up per build
const COVER_BUDGET = 40;
const HEARD_SHARE = 0.7;    // a top album is one you heard at least this much of

const fmtDate = (t) => { const d = new Date(t); return `${MONTHS[d.getMonth()]} ${d.getDate()}`; };
const localDay = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
const maxBy = (list, f) => list.reduce((best, x) => (best === null || f(x) > f(best) ? x : best), null);
const minBy = (list, f) => maxBy(list, (x) => -f(x));

const windowOf = (year) => ({ start: new Date(year, 0, 1).getTime(), end: new Date(year, 11, 1).getTime() });
const releasedAt = (year) => new Date(year, 11, 1).getTime();
const seasonEnd = (year) => new Date(year + 1, 1, 1).getTime();

/** The rating an album held at the end of a window, and when it was given, if it was given inside it. */
function ratingIn(a, start, end) {
  if (Array.isArray(a.ratingLog) && a.ratingLog.length) {
    const inside = a.ratingLog.filter((e) => e[0] >= start && e[0] < end);
    const last = inside[inside.length - 1];
    return last && last[1] ? { rating: last[1], at: last[0], first: (inside.find((e) => e[1]) || last)[0] } : null;
  }
  return a.rating && a.ratedAt >= start && a.ratedAt < end ? { rating: a.rating, at: a.ratedAt, first: a.ratedAt } : null;
}

/** The rating an album held at a moment (0 when it had none). */
function ratingAt(a, t) {
  if (Array.isArray(a.ratingLog) && a.ratingLog.length) {
    const before = a.ratingLog.filter((e) => e[0] < t);
    return before.length ? before[before.length - 1][1] : 0;
  }
  return a.rating && a.ratedAt && a.ratedAt < t ? a.rating : 0;
}

// Words too common to say anything about how you write.
const STOP = new Set(('about above after again against album albums also although always among another around because been before being below best better between both cant cannot could does doesnt doing dont down during each even ever every feel feels felt first from further gets gives given going gonna good great have having here hers himself his honestly however into isnt itself just kind like listen made make makes many more most much must myself near need never next nor not nothing only onto other ours over past quite rather really same shall should since some something song songs still such than that thats the their theirs them then there theres these they theyre thing things think this those though through time times together too track tracks under until upon very want wasnt well were werent what when where which while will with within without would wouldnt your youre yours overall despite along didnt anything someone everything maybe pretty little almost actually already').split(' '));

// ---------------------------------------------------------------------------
// The arithmetic
// ---------------------------------------------------------------------------
/**
 * @param {{ year: number, albums: object[], plays: object[], info: (key: string) => (object|undefined), gaveUp: (key: string) => boolean }} ctx
 *   `plays` is every known play, oldest first. `info(key)` is what's been
 *   looked up for an album outside the library ({ looked, mbid, year, type,
 *   tracks, image }); `gaveUp(key)` says a lookup failed and won't be retried now.
 * @returns {{ S: object, needs: object[], shown: object[] }}
 */
function compute({ year, albums, plays, info, gaveUp }) {
  const { start, end } = windowOf(year);
  const days = Math.round((end - start) / DAY);
  const dayOf = (t) => Math.min(days - 1, Math.max(0, Math.round((localDay(t) - start) / DAY)));
  const dayStart = (i) => { const d = new Date(start); return new Date(d.getFullYear(), 0, 1 + i).getTime(); };
  const needs = new Map();
  const shown = new Map();
  const resolver = new Resolver(albums, plays);

  // ------------------------------------------------------------------ ratings
  const rated = [];
  const ratedById = new Map();
  for (const a of albums) {
    const w = ratingIn(a, start, end);
    if (!w) continue;
    const row = { a, rating: w.rating, at: w.at, first: w.first };
    rated.push(row);
    ratedById.set(a.id, row);
  }
  /** A library album as the slides show it, with the rating it held in the window. */
  const card = (a) => {
    const w = ratedById.get(a.id);
    return { id: a.id, title: a.title, artist: a.artist, year: a.year || 0, image: a.image || '', rating: w ? w.rating : ratingAt(a, end) };
  };

  let R = null;
  if (rated.length >= 3) {
    const avg = sum(rated, (r) => r.rating) / rated.length;
    const m = avg / 2;
    const sd = Math.sqrt(sum(rated, (r) => (r.rating / 2 - m) ** 2) / rated.length);
    // The same thresholds and words as the taste profile (Taste.personality).
    const tone = m >= 3.8 ? 'Generous' : m <= 2.8 ? 'Tough critic' : 'Balanced';
    const spread = sd >= 1.15 ? 'polarized' : sd <= 0.6 ? 'consistent' : 'measured';
    const dist = Array.from({ length: 11 }, () => []);
    for (const r of [...rated].sort((x, y) => x.at - y.at)) dist[r.rating].push(card(r.a));
    const mode = maxBy([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], (r) => dist[r].length);

    const months = Array.from({ length: 11 }, () => []);
    for (const r of rated) months[Math.min(10, new Date(r.at).getMonth())].push(r);
    const monthStats = months.map((list, i) => ({ month: i, count: list.length, avg: list.length ? sum(list, (r) => r.rating) / list.length : 0 }));
    const withData = monthStats.filter((x) => x.count);
    const eligible = monthStats.filter((x) => x.count >= 3);
    const bestMonth = withData.length >= 2 ? maxBy(eligible.length ? eligible : withData, (x) => x.avg) : null;

    const byDay = new Map();
    for (const r of rated) { const k = localDay(r.at); byDay.set(k, [...(byDay.get(k) || []), r]); }
    const bingeDay = maxBy([...byDay], (e) => e[1].length);
    const binge = bingeDay && bingeDay[1].length >= 5
      ? { date: fmtDate(bingeDay[0]), count: bingeDay[1].length, albums: bingeDay[1].sort((x, y) => x.at - y.at).slice(0, 60).map((r) => card(r.a)) } : null;

    const dated = rated.filter((r) => r.a.year);
    const oldestRow = dated.length >= 5 ? minBy(dated, (r) => r.a.year * 1e13 + r.at) : null;
    const traveler = oldestRow && year - oldestRow.a.year >= 1 ? {
      album: card(oldestRow.a), span: year - oldestRow.a.year,
      thisYearShare: dated.filter((r) => r.a.year === year).length / dated.length,
      years: dated.map((r) => r.a.year),
    } : null;
    const tens = rated.filter((r) => r.rating === 10).sort((x, y) => x.at - y.at).map((r) => card(r.a));
    const lowestRow = minBy(rated, (r) => r.rating * 1e13 + r.at);
    const lowest = rated.length >= 5 && lowestRow.rating < avg ? card(lowestRow.a) : null;

    R = {
      count: rated.length, avg, sd, tone, spread, dist, mode,
      monthStats, bestMonth, firstMonth: withData[0].month, monthsWithData: withData.length,
      binge, traveler, tens, lowest,
      oldShare: dated.length ? dated.filter((r) => year - r.a.year >= 10).length / dated.length : null,
      thisYearShare: dated.length ? dated.filter((r) => r.a.year === year).length / dated.length : null,
      firstslow: null,
    };
  }

  // ------------------------------------------------------------------ reviews
  let V = null;
  {
    const inWindow = (t) => t >= start && t < end;
    // A review written before Eclipse recorded review dates counts for the year its album was rated.
    const written = albums.filter((a) => String(a.review || '').trim() && (a.reviewedAt ? inWindow(a.reviewedAt) : ratedById.has(a.id)));
    const rows = written.map((a) => ({ album: card(a), words: words(a.review).length, text: String(a.review).replace(/\s+/g, ' ').trim() }));
    if (rows.length) {
      const counts = new Map();
      for (const r of rows) {
        const own = new Set(words(`${r.album.title} ${r.album.artist}`.toLowerCase().replace(/[^a-z0-9\s]/g, '')));
        for (const raw of r.text.toLowerCase().replace(/[’']/g, '').split(/[^a-z]+/)) {
          if (raw.length < 4 || STOP.has(raw) || own.has(raw)) continue;
          counts.set(raw, (counts.get(raw) || 0) + 1);
        }
      }
      const ranked = [...counts].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]));
      const repeated = ranked.filter((e) => e[1] >= 2).slice(0, 14);
      const top = [...repeated, ...ranked.filter((e) => e[1] < 2).sort((a, b) => b[0].length - a[0].length || a[0].localeCompare(b[0]))].slice(0, 14).map(([word, n]) => ({ word, n }));
      const longest = maxBy(rows, (r) => r.words);
      const shortest = minBy(rows, (r) => r.words);
      const sentences = longest.text.match(/[^.!?]+[.!?]+/g) || [longest.text];
      const quote = (sentences.find((s) => s.trim().length >= 60 && s.trim().length <= 170) || sentences[0]).trim();
      const loved = rows.filter((r) => r.album.rating >= 8);
      const down = rows.filter((r) => r.album.rating && r.album.rating <= 6);
      const mean = (list) => (list.length ? Math.round(sum(list, (r) => r.words) / list.length) : 0);
      const total = sum(rows, (r) => r.words);
      V = {
        count: rows.length, words: total, pages: total / 275,
        all: rows.length >= 2 ? rows.map((r) => r.text.slice(0, 700)) : null,
        longest: longest.words >= 15 ? { album: longest.album, words: longest.words, quote: quote.length > 220 ? `${quote.slice(0, 218)}…` : quote } : null,
        shortest: rows.length >= 2 && shortest.album.id !== longest.album.id ? { album: shortest.album, words: shortest.words, text: shortest.text } : null,
        top: repeated.length >= 3 && top.length >= 6 ? top : null,
        rantrave: loved.length && down.length ? { loved: { n: loved.length, avg: mean(loved) }, down: { n: down.length, avg: mean(down) } } : null,
      };
    }
  }

  // ------------------------------------------------------------------ listening
  const ents = new Map();
  const artists = new Map();
  const songs = new Map();
  const firstByArtist = new Map();  // first play ever, for "new to you"
  const firstByAlbum = new Map();
  const daily = new Array(days).fill(0);
  const hourMs = new Array(24).fill(0);
  const apps = new Map();
  const dayAlbum = new Map();
  const monthArtistAlbum = new Map();
  let totalMs = 0; let count = 0; let firstInWindow = null;
  let fromImport = 0;
  const importedFrom = new Set();

  for (const p of plays) {
    if (p.t >= end) break;
    const r = resolver.resolve(p);
    const ak = nameKey(r.artist);
    if (!firstByArtist.has(ak)) firstByArtist.set(ak, p.t);
    if (!firstByAlbum.has(r.key)) firstByAlbum.set(r.key, p.t);
    // A song that is also on an album you created (or, from one, on the album it came from): that album hears it too.
    const shared = resolver.also(p, r);
    for (const a of shared) if (!firstByAlbum.has(`lib:${a.id}`)) firstByAlbum.set(`lib:${a.id}`, p.t);
    if (p.t < start) continue;

    count++; totalMs += p.ms;
    if (p.imported) { fromImport++; importedFrom.add(p.app); }
    if (firstInWindow === null) firstInWindow = p.t;
    const d = new Date(p.t);
    const month = Math.min(10, d.getMonth());
    const day = dayOf(p.t);

    let e = ents.get(r.key);
    if (!e) { e = { key: r.key, lib: r.lib, title: r.title, artist: r.lib ? r.lib.artist : r.artist, plays: 0, ms: 0, tracks: new Map(), months: new Array(11).fill(0) }; ents.set(r.key, e); }
    e.plays++; e.ms += p.ms; e.months[month]++;
    const tk = trackKey(p.track);
    e.tracks.set(tk, (e.tracks.get(tk) || 0) + 1);
    // Both albums get the play. The year's totals, artists and songs count it once.
    for (const a of shared) {
      const k = `lib:${a.id}`;
      let o = ents.get(k);
      if (!o) { o = { key: k, lib: a, title: a.title, artist: a.artist, plays: 0, ms: 0, tracks: new Map(), months: new Array(11).fill(0) }; ents.set(k, o); }
      o.plays++; o.ms += p.ms; o.months[month]++;
      o.tracks.set(tk, (o.tracks.get(tk) || 0) + 1);
    }

    let ar = artists.get(ak);
    if (!ar) { ar = { key: ak, name: r.artist, plays: 0, ms: 0, months: new Array(11).fill(0), albums: new Map() }; artists.set(ak, ar); }
    ar.plays++; ar.ms += p.ms; ar.months[month]++;
    ar.albums.set(r.key, (ar.albums.get(r.key) || 0) + 1);
    const mak = `${month}|${ak}`;
    if (!monthArtistAlbum.has(mak)) monthArtistAlbum.set(mak, new Map());
    monthArtistAlbum.get(mak).set(r.key, (monthArtistAlbum.get(mak).get(r.key) || 0) + 1);

    const sk = `${r.key}\u0001${tk}`;
    const s = songs.get(sk) || { track: p.track, ent: e, plays: 0 };
    s.plays++; songs.set(sk, s);

    daily[day] += p.ms / 60000;
    hourMs[d.getHours()] += p.ms;
    apps.set(p.app || 'Other', (apps.get(p.app || 'Other') || 0) + p.ms);
    const dk = `${day}|${r.key}`;
    dayAlbum.set(dk, (dayAlbum.get(dk) || 0) + 1);
  }

  /** An album from listening as the slides show it. Ones outside the library get their art looked up. */
  const show = (e) => {
    if (e.lib) return card(e.lib);
    shown.set(e.key, e);
    const i = info(e.key) || {};
    return { id: '', key: e.key, title: e.title, artist: e.artist, year: i.year || 0, image: i.image || '', rating: 0 };
  };

  /** What's known of an album's track list: undefined when it can still be looked up, null when there is none. */
  const trackInfo = (e) => {
    if (e.lib) {
      if (e.lib.trackState === 'done' && e.lib.tracks.length) return { tracks: e.lib.tracks, single: false };
      return e.lib.trackState === 'pending' && e.lib.mbid ? undefined : null;
    }
    const i = info(e.key);
    if (!i || !i.looked) return gaveUp(e.key) ? null : undefined;
    return Array.isArray(i.tracks) && i.tracks.length ? { tracks: i.tracks, single: /^single/i.test(i.type || '') } : null;
  };

  // The top-album rule: you heard at least 70% of the album's tracks during
  // the window. With no track list to go by, three different tracks. Singles
  // outside your library aren't albums.
  const qualifies = (e) => {
    if (e.q) return e.q;
    const ti = trackInfo(e);
    if (ti === undefined && e.tracks.size >= 2) needs.set(e.key, e);
    if (ti) {
      const keys = new Set(ti.tracks.map((t) => trackKey(t.title)));
      const heard = [...keys].filter((k) => e.tracks.has(k)).length;
      e.q = { ok: !ti.single && heard / keys.size >= HEARD_SHARE, heard, total: keys.size };
    } else {
      e.q = { ok: e.tracks.size >= 3, heard: e.tracks.size, total: 0 };
    }
    return e.q;
  };
  const order = (a, b) => b.plays - a.plays || b.ms - a.ms || a.key.localeCompare(b.key);

  let L = null;
  const minutes = Math.round(totalMs / 60000);
  if (count >= 30 && minutes >= 60) {
    const byPlays = [...ents.values()].sort(order);
    const topEnts = [];
    for (const e of byPlays) { if (topEnts.length >= 5) break; if (qualifies(e).ok) topEnts.push(e); }
    const albumRow = (e) => ({ album: show(e), plays: e.plays, minutes: Math.round(e.ms / 60000), heard: e.q ? e.q.heard : 0, total: e.q ? e.q.total : 0 });

    const artistRows = [...artists.values()].sort(order);
    const artistAlbum = (map) => { const k = maxBy([...map], (x) => x[1]); return k ? show(ents.get(k[0])) : null; };
    const songRows = [...songs.values()].sort((a, b) => b.plays - a.plays || a.track.localeCompare(b.track));

    const brightIdx = daily.indexOf(Math.max(...daily));
    const onDay = (i) => [...dayAlbum].filter(([k]) => k.startsWith(`${i}|`)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const brightAlbum = onDay(brightIdx)[0];
    const peakHour = hourMs.indexOf(Math.max(...hourMs));

    let best = { len: 0, end: -1 }; let run = 0;
    daily.forEach((m, i) => { run = m > 0 ? run + 1 : 0; if (run > best.len) best = { len: run, end: i }; });

    const repeat = maxBy([...dayAlbum], (e) => e[1] * 1000 - Number(e[0].split('|')[0]));
    const [repeatDay, ...repeatKey] = repeat[0].split('|');

    // "New to you" needs listening from before the year to compare against.
    const earliest = plays.length ? plays[0].t : null;
    let newArtists = null;
    if (earliest !== null && earliest <= start - 180 * DAY) {
      const fresh = [...artists.values()].map((a) => ({ name: a.name, t: firstByArtist.get(a.key) })).filter((f) => f.t >= start).sort((a, b) => a.t - b.t);
      const groups = new Map();
      for (const f of fresh) { const k = localDay(f.t); groups.set(k, [...(groups.get(k) || []), f]); }
      const big = maxBy([...groups], (g) => g[1].length);
      if (fresh.length >= 3) {
        newArtists = {
          count: fresh.length, of: artists.size, names: fresh.slice(0, 6).map((f) => f.name),
          day: big && big[1].length >= 2 ? { date: fmtDate(big[0]), names: big[1].slice(0, 3).map((f) => f.name) } : null,
        };
      }
    }

    const monthArtist = Array.from({ length: 11 }, (_, m) => {
      const t = maxBy(artistRows.filter((a) => a.months[m]), (a) => a.months[m]);
      return t ? { artist: t.name, plays: t.months[m], album: artistAlbum(monthArtistAlbum.get(`${m}|${t.key}`)) } : null;
    });
    const monthAlbum = Array.from({ length: 11 }, (_, m) => {
      const ranked = byPlays.filter((e) => e.months[m]).sort((a, b) => b.months[m] - a.months[m] || order(a, b));
      const e = ranked.find((x) => qualifies(x).ok);
      return e ? { album: show(e), plays: e.months[m] } : null;
    });

    const appRows = [...apps].map(([name, ms]) => ({ name, share: ms / totalMs })).sort((a, b) => b.share - a.share);
    const maxHour = Math.max(...hourMs);
    L = {
      minutes, days: minutes / 1440, plays: count,
      since: firstInWindow > start + 14 * DAY ? fmtDate(firstInWindow) : null,
      sources: { imported: fromImport > 0, logged: fromImport < count, from: [...importedFrom].sort() },
      topAlbums: topEnts.map(albumRow),
      topArtists: artistRows.slice(0, 5).map((a) => ({ artist: a.name, plays: a.plays, minutes: Math.round(a.ms / 60000), album: artistAlbum(a.albums) })),
      artistCount: artists.size,
      topSongs: songRows.length >= 3 ? songRows.slice(0, 5).map((s) => ({ track: s.track, album: show(s.ent), plays: s.plays })) : null,
      daily: daily.map((m) => Math.round(m * 10) / 10), dailyMax: daily[brightIdx],
      brightest: { index: brightIdx, date: fmtDate(dayStart(brightIdx)), minutes: Math.round(daily[brightIdx]), album: show(ents.get(brightAlbum[0].slice(brightAlbum[0].indexOf('|') + 1))) },
      hours: hourMs.map((ms) => ms / maxHour), peakHour, nightShare: sum(hourMs.slice(0, 5), (x) => x) / totalMs,
      streak: best.len >= 3 ? { len: best.len, from: fmtDate(dayStart(best.end - best.len + 1)), to: fmtDate(dayStart(best.end)) } : null,
      apps: appRows.length >= 2 ? appRows.slice(0, 3) : null,
      onRepeat: repeat[1] >= 5 ? { album: show(ents.get(repeatKey.join('|'))), count: repeat[1], date: fmtDate(dayStart(Number(repeatDay))) } : null,
      newArtists,
      monthArtist: monthArtist.filter(Boolean).length >= 3 ? monthArtist : null,
      monthAlbum: monthAlbum.filter(Boolean).length >= 3 ? monthAlbum : null,
    };
    L.top = L.topAlbums[0] || null;
  }

  // ------------------------------------------------------------------ ratings against listening
  const libPlays = (id) => { const e = ents.get(`lib:${id}`); return e ? e.plays : 0; };
  let cross = null;
  if (L && R) {
    const bestRow = maxBy(rated, (r) => r.rating * 1e9 + libPlays(r.a.id));
    const admired = minBy(rated.filter((r) => r.rating >= 9 && libPlays(r.a.id) > 0), (r) => libPlays(r.a.id));
    const heart = maxBy(rated.filter((r) => r.rating <= 7), (r) => libPlays(r.a.id));
    cross = {
      agree: L.top ? { top: L.top.album, best: card(bestRow.a), same: Boolean(L.top.album.id) && L.top.album.id === bestRow.a.id } : null,
      headheart: admired && heart && libPlays(heart.a.id) >= 10 && libPlays(admired.a.id) * 2 <= libPlays(heart.a.id)
        ? { admired: { album: card(admired.a), plays: libPlays(admired.a.id) }, heart: { album: card(heart.a), plays: libPlays(heart.a.id) } } : null,
    };
  }
  // The album you played most and never rated, in the library or not.
  let unrated = null;
  if (L) {
    const e = [...ents.values()].sort(order).find((x) => !(x.lib && x.lib.rating) && x.tracks.size >= 3);
    if (e && e.plays >= 10) unrated = { album: show(e), plays: e.plays };
  }
  // From your first listen to your first rating: the quickest and the slowest.
  if (R && plays.length) {
    const gaps = rated.map((r) => ({ r, gap: r.first - (firstByAlbum.get(`lib:${r.a.id}`) ?? Infinity) })).filter((g) => g.gap > 0);
    const quick = minBy(gaps, (g) => g.gap);
    const slow = maxBy(gaps, (g) => g.gap);
    if (quick && slow && quick.r !== slow.r && quick.gap < 2 * DAY && slow.gap >= 14 * DAY) {
      const mins = Math.max(1, Math.round(quick.gap / 60000));
      R.firstslow = {
        quick: { album: card(quick.r.a), n: mins < 90 ? mins : Math.round(mins / 60), unit: mins < 90 ? (mins === 1 ? 'minute' : 'minutes') : 'hours' },
        slow: { album: card(slow.r.a), days: Math.round(slow.gap / DAY) },
      };
    }
  }

  // ------------------------------------------------------------------ your phase
  const pct = (x) => `${Math.round(x * 100)}%`;
  const options = [];
  if (L && L.newArtists) options.push({ phase: 0.0, name: 'New Moon', title: 'The explorer.', score: (L.newArtists.count / L.artistCount) * 1.5, why: `${L.newArtists.count} of the ${L.artistCount} artists you played were new to you this year.` });
  if (R && R.thisYearShare !== null) options.push({ phase: 0.125, name: 'Waxing Crescent', title: 'The early listener.', score: R.thisYearShare * 0.9, why: `${pct(R.thisYearShare)} of the albums you rated came out in ${year}.` });
  if (R && V) options.push({ phase: 0.25, name: 'First Quarter', title: 'The critic.', score: Math.min(1, V.count / R.count) * 2.4, why: `You reviewed ${V.count} album${V.count === 1 ? '' : 's'} and rated ${R.count}.` });
  if (L && L.topArtists[0]) options.push({ phase: 0.5, name: 'Full Moon', title: 'The devotee.', score: (L.topArtists[0].plays / L.plays) * 2.6, why: `${pct(L.topArtists[0].plays / L.plays)} of everything you played was ${L.topArtists[0].artist}.` });
  if (R && R.oldShare !== null) options.push({ phase: 0.75, name: 'Last Quarter', title: 'The time traveler.', score: R.oldShare * 3, why: `${pct(R.oldShare)} of what you rated is more than ten years old.` });
  if (L) options.push({ phase: 0.875, name: 'Waning Crescent', title: 'The night owl.', score: L.nightShare * 2.2, why: `${pct(L.nightShare)} of your listening happened between midnight and 5 am.` });
  const pick = options.length >= 2 ? maxBy(options, (o) => o.score) : null;
  const persona = pick && pick.score > 0 ? { phase: pick.phase, name: pick.name, title: pick.title, why: pick.why } : null;

  // ------------------------------------------------------------------ the closing slide
  let also = '';
  if (L && L.topArtists[0]) {
    also = `${L.topArtists[0].artist} was your top artist${L.topSongs ? ` and “${L.topSongs[0].track}” your top song` : ''}.`;
  } else if (R) {
    const groups = new Map();
    for (const r of rated) { const name = resolver.artists.main(r.a.artist); groups.set(name, (groups.get(name) || 0) + 1); }
    const most = maxBy([...groups], (g) => g[1]);
    if (most && most[1] >= 2 && [...groups].filter((g) => g[1] === most[1]).length === 1) also = `${most[0]} was the artist you rated most, with ${most[1]} albums.`;
  }

  // ------------------------------------------------------------------ tags for the library
  const tags = [];
  const tag = (album, kind, label, short, rank) => { if (album && album.id) tags.push({ id: album.id, kind, label, short, rank }); };
  if (L) {
    L.topAlbums.forEach((row, i) => tag(row.album, 'top', `#${i + 1} most played album of ${year}`, `#${i + 1} of ${year}`, i));
    (L.monthAlbum || []).forEach((m, i) => { if (m) tag(m.album, 'month', `Most played album of ${MONTHS[i]} ${year}`, `Your ${MONTHS[i]} ${year}`, 10 + i); });
    if (L.onRepeat) tag(L.onRepeat.album, 'standout', `On repeat: ${L.onRepeat.count} plays on ${L.onRepeat.date}, ${year}`, 'On repeat', 30);
    if (L.topSongs) tag(L.topSongs[0].album, 'standout', `Home of your top song of ${year}, “${L.topSongs[0].track}”`, 'Top song', 31);
  }
  if (V && V.longest) tag(V.longest.album, 'standout', `Your longest review of ${year}`, 'Longest review', 32);
  if (V && V.shortest) tag(V.shortest.album, 'standout', `Your shortest review of ${year}`, 'Shortest review', 33);
  if (R && R.lowest) tag(R.lowest, 'standout', `Your lowest rating of ${year}`, 'Lowest rated', 34);
  if (R && R.traveler) tag(R.traveler.album, 'standout', `The oldest record you rated in ${year}`, 'Oldest record', 35);
  if (R) R.tens.forEach((a) => tag(a, 'five', `One of your 5★ albums of ${year}`, `5★ of ${year}`, 50));

  // ------------------------------------------------------------------ a song for each slide
  // A slide about an album or a song plays that music: the track of it you
  // played most, or its opening track when you have no plays of it. Slides
  // about the year as a whole take your favorites in turn. No song plays twice
  // in one story, and an album is used once before any is used again.
  const slideSongs = {};
  {
    const libById = new Map(albums.map((a) => [a.id, a]));
    const albumKey = (c) => `${nameKey(c.artist)}|${nameKey(c.title)}`;
    const fromEnt = (e) => ({ id: e.lib ? e.lib.id : '', key: e.key, title: e.title, artist: e.artist });
    /** An album's tracks: the ones you played most first, then the rest in album order (or the other way round). */
    const tracksOf = (c, openingFirst) => {
      const e = ents.get(c.id ? `lib:${c.id}` : c.key);
      const lib = c.id ? libById.get(c.id) : null;
      const listed = (lib ? lib.tracks : c.key && (info(c.key) || {}).tracks) || [];
      const played = e ? [...e.tracks].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tk]) => songs.get(`${e.key}\u0001${tk}`)).filter(Boolean).map((s) => s.track) : [];
      const out = new Map();
      for (const title of openingFirst ? [...listed.map((t) => t.title), ...played] : [...played, ...listed.map((t) => t.title)]) {
        if (!out.has(trackKey(title))) out.set(trackKey(title), title);
      }
      return [...out.values()];
    };
    const used = new Set();
    const usedAlbums = new Set();
    const left = []; // slides whose own music was already taken by another slide
    const set = (id, artist, album, track, exact) => {
      used.add(`${nameKey(artist)}|${trackKey(track)}`);
      usedAlbums.add(`${nameKey(artist)}|${nameKey(album)}`);
      slideSongs[id] = { artist, album, track, ...(exact ? { exact: true } : {}) };
      return true;
    };
    /** Give a slide a track of this album that no other slide plays. */
    const give = (id, c, openingFirst = false) => {
      if (!c || !c.title || !c.artist || slideSongs[id]) return false;
      const list = tracksOf(c, openingFirst);
      // With no track list and no plays, the album's first track is looked up by name, once.
      if (!list.length) return usedAlbums.has(albumKey(c)) ? false : set(id, c.artist, c.title, '');
      const free = list.find((t) => !used.has(`${nameKey(c.artist)}|${trackKey(t)}`));
      return free ? set(id, c.artist, c.title, free) : false;
    };
    const own = (id, c, openingFirst) => { if (c && !give(id, c, openingFirst)) left.push(id); };
    const last = (list) => (list || []).filter(Boolean).pop() || null;

    if (L) {
      // The Top songs slide plays your top song, whatever else wants it.
      if (L.topSongs) set('songs', L.topSongs[0].album.artist, L.topSongs[0].album.title, L.topSongs[0].track, true);
      if (L.top) { own('reveal', L.top.album); own('totality', L.top.album, true); }
      own('brightest', L.brightest.album);
      if (L.onRepeat) own('onrepeat', L.onRepeat.album);
      if (L.topArtists[0]) own('orbit', L.topArtists[0].album);
      if (L.monthArtist) own('moons', (last(L.monthArtist) || {}).album);
      if (L.newArtists) {
        const ar = artists.get(nameKey(L.newArtists.names[0]));
        const top = ar && maxBy([...ar.albums], (x) => x[1]);
        if (top) own('newmoons', fromEnt(ents.get(top[0])));
      }
      if (L.topAlbums[1]) own('close', L.topAlbums[1].album);
      if (L.monthAlbum) own('calendar', (last(L.monthAlbum) || {}).album);
    }
    if (unrated) own('stilldark', unrated.album);
    if (cross && cross.agree) own('agree', cross.agree.best);
    if (cross && cross.headheart) own('headheart', cross.headheart.heart.album);
    if (R) {
      if (R.tens.length) own('tens', maxBy(R.tens, (a) => libPlays(a.id)));
      if (R.lowest) own('lightsout', R.lowest);
      if (R.firstslow) own('firstslow', R.firstslow.slow.album);
      if (R.bestMonth) {
        const best = maxBy(rated.filter((r) => Math.min(10, new Date(r.at).getMonth()) === R.bestMonth.month), (r) => r.rating * 1e13 + r.at);
        if (best) own('bestmonth', card(best.a));
      }
      if (R.binge) own('binge', maxBy(R.binge.albums, (a) => a.rating));
      if (R.traveler) own('traveler', R.traveler.album);
    }
    if (V && V.longest) own('mosttosay', V.longest.album);
    if (V && V.shortest) own('verdict', V.shortest.album);

    // Favorites for the rest: your most played songs, then your highest-rated albums.
    const open = ['intro', 'summary', ...(persona ? ['persona'] : []),
      ...(L ? ['minutes', 'afterdark', ...(L.streak ? ['streak'] : []), ...(L.apps ? ['apps'] : [])] : []),
      ...(R ? ['sky', 'critic'] : []), ...(V ? ['words', ...(V.top ? ['yourwords'] : []), ...(V.rantrave ? ['rantrave'] : [])] : []),
      ...left];
    const favorites = [];
    if (L) {
      for (const s of [...songs.values()].sort((a, b) => b.plays - a.plays || a.track.localeCompare(b.track)).slice(0, 200)) {
        favorites.push({ album: `${nameKey(s.ent.artist)}|${nameKey(s.ent.title)}`, once: true, take: (id) => !used.has(`${nameKey(s.ent.artist)}|${trackKey(s.track)}`) && set(id, s.ent.artist, s.ent.title, s.track) });
      }
    }
    for (const r of [...rated].sort((x, y) => y.rating - x.rating || y.at - x.at)) {
      favorites.push({ album: albumKey(r.a), once: false, take: (id) => give(id, card(r.a)) });
    }
    for (const freshAlbumsOnly of [true, false]) {
      for (const id of open) {
        if (slideSongs[id]) continue;
        for (let i = 0; i < favorites.length; i++) {
          const f = favorites[i];
          if (freshAlbumsOnly && usedAlbums.has(f.album)) continue;
          if (!f.take(id)) continue;
          if (f.once) favorites.splice(i, 1);
          break;
        }
      }
    }
  }

  const S = {
    year, start, days, months: MONTHS,
    thin: !(L || R),
    L, R, V, cross, unrated, persona, also, tags, songs: slideSongs,
    counts: { rated: rated.length, plays: count, reviews: V ? V.count : 0 },
  };
  return { S, needs: [...needs.values()], shown: [...shown.values()] };
}

// ---------------------------------------------------------------------------
// Years, results and what you've opened
// ---------------------------------------------------------------------------
class Wrapped extends EventEmitter {
  /**
   * @param {{ store: object, plays: object, mb: object, covers: object, provider: () => string }} deps
   */
  constructor({ store, plays, mb, covers, provider }) {
    super();
    Object.assign(this, { store, plays, mb, covers, provider });
    this.name = 'wrapped.json';
    this.data = { years: {}, albums: {} };
    try {
      const text = host.data.read(this.name);
      const raw = text == null ? null : JSON.parse(text);
      if (raw && typeof raw === 'object') {
        if (raw.years && typeof raw.years === 'object') this.data.years = raw.years;
        if (raw.albums && typeof raw.albums === 'object') this.data.albums = raw.albums;
      }
    } catch (err) {
      console.error(`[eclipse] wrapped.json could not be read: ${err.message}`);
    }
    this.rev = 0;            // bumped when the library or the listening history changes
    this.built = new Map();  // year -> rev its result was built from
    this.jobs = new Map();   // year -> the build in progress
    this.progress = null;
    this.timer = null;
  }

  save() {
    try {
      host.data.write(this.name, JSON.stringify(this.data));
    } catch (err) {
      console.error('[eclipse] could not save Wrapped:', err.message);
    }
  }

  rec(year) {
    const k = String(year);
    if (!this.data.years[k]) this.data.years[k] = { seenAt: null, hidden: false, builtAt: null, snapshot: null };
    return this.data.years[k];
  }

  /** Years whose Wrapped is out, newest first. */
  years(now = Date.now()) {
    const out = [];
    for (let y = new Date(now).getFullYear(); y >= FIRST_YEAR; y--) if (now >= releasedAt(y)) out.push(y);
    return out;
  }

  inSeason(year, now = Date.now()) {
    return now >= releasedAt(year) && now < seasonEnd(year);
  }

  /** The library or the listening history changed: results in season are rebuilt shortly. */
  touch() {
    this.rev++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.warm(), 4000);
  }

  /** Build what's out and stale in the background, so it's ready when opened. */
  warm() {
    for (const year of this.years()) {
      const rec = this.rec(year);
      if (this.inSeason(year) ? this.built.get(year) !== this.rev : !rec.snapshot) this.get(year).catch((err) => console.error('[eclipse] Wrapped build failed:', err.message));
    }
  }

  /** A year's result. Fixed once its season (December and January) is over. */
  get(year, now = Date.now()) {
    if (!Number.isInteger(year) || year < FIRST_YEAR || now < releasedAt(year)) return Promise.resolve(null);
    const rec = this.rec(year);
    if (rec.snapshot && (!this.inSeason(year, now) || this.built.get(year) === this.rev)) return Promise.resolve(rec.snapshot);
    if (!this.jobs.has(year)) {
      const job = this.build(year).finally(() => { this.jobs.delete(year); this.progress = null; this.emit('change'); });
      this.jobs.set(year, job);
      this.emit('change');
    }
    return this.jobs.get(year);
  }

  async build(year) {
    const failed = new Set(); // couldn't be asked this time (offline): not remembered
    const tried = new Set();
    const run = () => compute({ year, albums: Object.values(this.store.data.albums), plays: this.plays.all(), info: (key) => this.data.albums[key], gaveUp: (key) => failed.has(key) });
    const step = (done, total) => { this.progress = { year, done, total }; this.emit('progress', this.progress); };

    // Track lists that decide the top albums. Each answer can move the ranking
    // and raise a new question, so repeat until none is left.
    let out = run();
    let lookups = 0;
    for (;;) {
      const todo = out.needs.filter((e) => !tried.has(e.key));
      if (!todo.length || lookups >= LOOKUP_BUDGET) break;
      for (const e of todo) {
        if (lookups >= LOOKUP_BUDGET) break;
        tried.add(e.key);
        step(lookups, lookups + todo.length);
        lookups++;
        try { await this.lookup(e); } catch (err) { failed.add(e.key); console.error(`[eclipse] Wrapped couldn’t look up ${e.title}: ${err.message}`); }
      }
      out = run();
    }
    // Anything still unknown (offline, or past the budget) is ranked by the three-track rule.

    // Artwork for albums on the slides that aren't in the library.
    const bare = out.shown.filter((e) => { const i = this.data.albums[e.key]; return !(i && i.art); }).slice(0, COVER_BUDGET);
    for (let n = 0; n < bare.length; n++) {
      const e = bare[n];
      step(n, bare.length);
      const i = this.data.albums[e.key] || {};
      try {
        const found = await this.covers.autoCover({ artist: e.artist, title: e.title, mbid: i.mbid || '' }, i.mbid ? this.provider() : 'deezer');
        this.data.albums[e.key] = { ...i, image: found.image, art: true, at: Date.now() };
      } catch (err) {
        console.error(`[eclipse] Wrapped couldn’t find art for ${e.title}: ${err.message}`);
      }
    }

    const { S } = run();
    const rec = this.rec(year);
    rec.snapshot = S;
    rec.builtAt = Date.now();
    this.built.set(year, this.rev);
    this.save();
    return S;
  }

  /** Find an album on MusicBrainz and fetch its track list. */
  async lookup(e) {
    if (e.lib) {
      const list = await this.mb.trackList(e.lib.mbid, true);
      this.store.setTracks(e.lib.id, list ? list.tracks : null);
      return;
    }
    const found = await this.mb.findAlbum(e.artist, e.title, true);
    const kept = this.data.albums[e.key] || {};
    if (!found) { this.data.albums[e.key] = { ...kept, looked: true, at: Date.now() }; return; }
    const list = await this.mb.trackList(found.mbid, true);
    this.data.albums[e.key] = { ...kept, looked: true, mbid: found.mbid, year: found.year || 0, type: found.type || '', tracks: list ? list.tracks : [], at: Date.now() };
  }

  /** The song each slide of a year plays, by slide: { artist, album, track } (track '' means any track of the album). */
  songs(year) {
    const rec = this.data.years[String(year)];
    return (rec && rec.snapshot && rec.snapshot.songs) || {};
  }

  /** Forget every year on this device (signing out without keeping it). */
  forget() {
    this.data = { years: {}, albums: {} };
    this.built.clear();
    this.rev++;
    this.save();
    this.emit('change');
  }

  setSeen(year) {
    const rec = this.rec(year);
    if (!rec.seenAt) { rec.seenAt = Date.now(); this.save(); this.emit('change'); }
  }

  setHidden(year, hidden) {
    this.rec(year).hidden = Boolean(hidden);
    this.save();
    this.emit('change');
  }

  /** What the window needs to offer Wrapped: the years out, the one in season, and tags from years you've opened. */
  status(now = Date.now()) {
    const years = this.years(now).map((year) => {
      const rec = this.rec(year);
      const s = rec.snapshot;
      return {
        year, inSeason: this.inSeason(year, now), seen: Boolean(rec.seenAt), hidden: Boolean(rec.hidden),
        state: this.jobs.has(year) && !s ? 'building' : !s ? 'pending' : s.thin ? 'thin' : 'ready',
        counts: s ? s.counts : null,
      };
    });
    const tags = {};
    for (const y of years) {
      const rec = this.rec(y.year);
      if (!y.seen || !rec.snapshot) continue;
      for (const t of rec.snapshot.tags || []) (tags[t.id] = tags[t.id] || []).push({ year: y.year, kind: t.kind, label: t.label, short: t.short, rank: t.rank });
    }
    for (const list of Object.values(tags)) list.sort((a, b) => b.year - a.year || a.rank - b.rank);
    const y = new Date(now).getFullYear();
    const next = now >= releasedAt(y) ? y + 1 : y;
    return { years, tags, next: Math.max(next, FIRST_YEAR), progress: this.progress };
  }
}

module.exports = { Wrapped, compute, ratingIn, ratingAt, windowOf, FIRST_YEAR };
