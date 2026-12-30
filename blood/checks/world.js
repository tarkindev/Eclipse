'use strict';

// A made-up library and listening history whose names overlap the way real ones do.

const f = require('./fuzz');

const TYPES = ['Album', 'EP', 'Single', 'Album · Live', 'Single · Unreleased', 'Album · Unreleased', '', 'Album · Compilation', 'single'];
const id = () => f.many(12, () => '0123456789abcdef'[f.int(16)]).join('');
const T0 = new Date(2025, 0, 1).getTime();
const moment = (from = T0, days = 730) => from + Math.floor(f.rnd() * days * 86400000);

function library(size, { trackKey, from = T0, days = 730 } = {}) {
  const names = f.many(Math.max(2, size >> 1), () => [f.title(), f.artist()]);
  const songs = f.many(size * 3 + 4, f.title);
  const out = [];
  for (let i = 0; i < size; i++) {
    const [title, artist] = f.pick(names);
    const custom = f.rnd() < 0.2;
    const type = f.pick(TYPES);
    const n = /single/i.test(type) ? 1 : f.int(9);
    const a = {
      id: id(), title: f.maybe(0.7, title, title + f.pick(f.TAILS)), artist: f.maybe(0.8, artist, f.artist), type, year: f.pick([null, 1973, 1997, 2007, 2016, 2025, 2026]), mbid: f.maybe(0.6, () => `${id()}-x`), image: f.maybe(0.6, () => `https://x.test/${i}.jpg`),
      genres: f.many(f.int(4), () => ({ name: f.pick(['rap', 'pop', 'art pop', 'idm', 'rock']), w: f.pick([1, 0.5, 0.33]) })), plays: f.int(40), rating: f.maybe(0.7, () => 1 + f.int(10), null), review: '', custom: custom || undefined,
      tracks: f.many(n, (k) => ({ n: k + 1, title: /single/i.test(type) ? title : f.maybe(0.85, () => f.pick(songs), f.title), ms: 1000 * f.int(400), own: custom || f.rnd() < 0.1, ...(custom && f.rnd() < 0.5 ? { artist: f.artist() } : {}) })),
      tracksEdited: custom || f.rnd() < 0.3, trackState: f.pick(['done', 'done', 'pending', 'none']), trackRatings: {}, customImage: '', autoImage: '', source: 'x', addedAt: moment(from, days), enrich: 'done',
    };
    a.ratedAt = a.rating ? moment(from, days) : null;
    if (f.rnd() < 0.4) { a.ratingLog = f.many(f.int(4), () => [moment(from, days), f.int(11)]).sort((x, y) => x[0] - y[0]); }
    if (f.rnd() < 0.4) { a.review = f.many(1 + f.int(40), () => f.pick(['loud', 'honest', 'production', 'beautiful', 'drums', 'the', 'and', 'melodies', 'don’t', 'album', 'gorgeous', 'skits.', 'Wow!', 'Really?', 'synths,', '\n', title])).join(' '); if (f.rnd() < 0.7) a.reviewedAt = moment(from, days); }
    for (const t of a.tracks) if (f.rnd() < 0.3) a.trackRatings[trackKey(t.title)] = { r: 1 + f.int(10), title: t.title, at: f.maybe(0.9, () => moment(from, days), undefined) };
    if (f.rnd() < 0.1) a.trackRatings.gone = { r: f.int(3), title: 'Gone', at: 5 };
    out.push(a);
  }
  return out;
}

/** What someone played: mostly from their library, often misspelled the way players do. */
function history(albums, count, { from = T0, days = 730, apps = ['Spotify', 'Apple Music', 'foobar2000', ''] } = {}) {
  const outside = f.many(6, () => ({ title: f.title(), artist: f.artist(), tracks: f.many(5, () => ({ title: f.title() })) }));
  const loved = f.many(4, () => f.pick(albums.length ? albums : outside));
  const out = [];
  let t = from + f.int(5) * 86400000;
  while (out.length < count) {
    const a = f.rnd() < 0.4 ? f.pick(loved) : f.rnd() < 0.6 && albums.length ? f.pick(albums) : f.pick(outside);
    for (let k = 1 + f.int(6); k > 0 && out.length < count; k--) {
      const s = a.tracks.length && f.rnd() < 0.95 ? f.pick(a.tracks) : { title: f.title() };
      const app = f.pick(apps);
      const ms = 30000 + f.int(300000);
      out.push({
        t, ms, track: s.title + f.maybe(0.1, () => f.pick(f.TAILS)), artist: s.artist || (f.rnd() < 0.9 ? a.artist : f.artist()), album: f.maybe(0.85, a.title, f.title) + f.maybe(0.05, ' (Deluxe)'),
        ...(f.rnd() < 0.15 ? { aa: a.artist } : {}), ...(app ? { app } : {}), ...(app === 'Spotify' && f.rnd() < 0.6 ? { imported: true, exact: true } : {}),
      });
      t += ms + f.int(100000);
    }
    t += Math.floor(f.rnd() * f.rnd() * (days * 86400000 * 7) / count);
  }
  return out.filter((p) => p.track.trim() && p.artist.trim() && p.album.trim());
}

module.exports = { library, history, moment, id, T0 };
