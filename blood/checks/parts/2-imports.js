'use strict';

const f = require('../fuzz');

const q = (s) => (/[",\n\r]/.test(s) || f.rnd() < 0.1 ? `"${String(s).replace(/"/g, '""')}"` : String(s));
const table = (head, rows, sep = ',') => [head, ...rows].map((r) => r.map(q).join(sep)).join(f.pick(['\n', '\r\n']));
const num = () => f.pick(['', '0', '3', '4.5', '7', '10', '85', '100', '3,5', 'x', '5 stars', String(f.int(120)), String(f.int(10) / 2)]);
const date = () => f.pick(['', '2007-09-11', '2023', '1997-01-20', 'September 11, 2007', '11 Sep 2007', '9/11/2007', 'x2001', '1799', '2100', '2024-05-06T07:08:09Z', '20240506', '2024-13-45']);
const HEADS = {
  artist: ['Artist', 'artist name', 'Artist Name(s)', 'Band', 'The Artist', 'Album Artist', '\ufeffArtist_Name'], title: ['Album', 'Title', 'Release Title', 'record', 'Album   Name', 'My Albums'],
  rating: ['Rating', 'My Score', 'Stars', 'Rating (mine)', 'Average Rating', 'Critic Score', 'User Score', 'Rating Count'], year: ['Year', 'Release Date', 'Date', 'Release Year', 'release_type', 'Released'],
  rated: ['Date Rated', 'Date', 'Date Added', 'Rated On'], plays: ['Plays', 'scrobbles', 'Play Count'], review: ['Review', 'Notes', 'review id', 'Review Text', 'My Review'], track: ['Track', 'Song Name'], other: ['Label', '', 'Critic', 'Aoty link', 'Country'],
};
const CELLS = { artist: f.artist, title: f.title, rating: num, year: date, rated: date, plays: num, review: () => f.pick(['', 'Good &amp; loud', 'a [b]bold[/b] &quot;x&quot; &#39;y&#039; &amp;lt;', f.mess()]), track: f.title, other: f.mess };

function csv() {
  const kinds = f.shuffle(Object.keys(HEADS)).slice(0, 1 + f.int(8));
  if (f.rnd() < 0.7) for (const k of ['artist', 'title']) if (!kinds.includes(k)) kinds.push(k);
  const together = f.rnd() < 0.15;
  const cells = kinds.map((k) => (k === 'title' && together ? () => `${f.artist()} ${f.pick(['-', '–', '—'])} ${f.title()}` : CELLS[k]));
  const names = kinds.filter((k) => !(together && k === 'artist')).map((k) => f.pick(HEADS[k]));
  const steady = f.pick([null, () => String(f.int(11) / 2), () => String(f.int(101)), () => String(f.int(11))]);
  const few = f.many(6, () => [f.artist(), f.title()]);
  const rows = f.many(f.int(40), () => { const again = f.rnd() < 0.5 && f.pick(few); return kinds.map((k, i) => (k === 'rating' && steady ? steady() : again && k === 'artist' ? again[0] : again && k === 'title' && !together ? again[1] : cells[i]())).filter((_, i) => !(together && kinds[i] === 'artist')).slice(0, f.rnd() < 0.05 ? 1 : 99); });
  return table(names, rows, f.pick([',', ',', ';', '\t']));
}
const rym = () => table(['RYM Album', ' First Name', 'Last Name', 'First Name localized', 'Title', 'Release_Date', 'Rating', 'Ownership', 'Review'], f.many(f.int(30), () => ['1', f.maybe(0.5, 'The'), f.artist(), '', f.title(), f.pick(['2007', '', '1999-01']), String(f.int(11)), 'n', CELLS.review()]));

const like = () => f.pick([undefined, 'LIKE', 'DISLIKE', 'LOVE', ' loved ', true, false, 1, -1, 0, '', 'Favourite', 'unlike', 'None', 'yes', null]);
function appleSong(album, artist) {
  const t = { [f.pick(['Title', 'Track Name', 'name'])]: f.title(), Artist: f.rnd() < 0.1 ? f.artist() : artist, Album: album, 'Track Year': f.pick([2007, '2007-09-11', 0, null, '12007', 1850]), 'Track Play Count': f.pick([f.int(50), String(f.int(9)), '', null, 'x']), 'Track Like Rating': like(), 'Album Like Rating': f.rnd() < 0.2 ? like() : undefined };
  if (f.rnd() < 0.5) t['Album Artist'] = artist;
  if (f.rnd() < 0.3) t['Content Type'] = f.pick(['Song', 'Music Video', 'Podcast', 'Audiobook', '']);
  if (f.rnd() < 0.05) delete t.Artist;
  return t;
}
function appleLibrary() {
  const albums = f.many(8, () => [f.title(), f.artist()]);
  const list = f.many(f.int(60), () => appleSong(...f.pick(albums)));
  if (f.rnd() < 0.2) list.push(null, 3, [], { Playlist: 'x' });
  return f.rnd() < 0.3 ? { version: 1, empty: [], songs: list } : list;
}
const stamp = () => f.pick(['', '2024-05-06T07:08:09.123Z', '2024-05-06T07:08:09Z', '2024-05-06 07:08:09', 'x', new Date(1.7e12 + f.int(3e9)).toISOString()]);
function activity(songs) {
  const cols = { song: f.pick(['Song Name', 'Content Name']), album: f.pick(['Album Name', 'Container Album Name']), ms: f.pick(['Play Duration Milliseconds', 'Play Duration ms']), start: 'Event Start Timestamp', end: 'Event End Timestamp' };
  if (f.rnd() < 0.4) cols.artist = 'Artist Name'; if (f.rnd() < 0.3) cols.container = 'Container Artist Name'; if (f.rnd() < 0.5) cols.type = 'Event Type'; if (f.rnd() < 0.3) cols.media = 'Media Type'; if (f.rnd() < 0.3) cols.received = 'Event Received Timestamp';
  if (f.rnd() < 0.05) delete cols.album; if (f.rnd() < 0.2) delete cols.start;
  const keys = Object.keys(cols);
  return table(Object.values(cols), f.many(1 + f.int(60), () => { const s = f.pick(songs); const v = { song: s.title, album: s.album, artist: f.maybe(0.8, s.artist), container: f.maybe(0.5, s.artist), ms: f.pick(['200000', '30000', '29999.6', '', '-5', 'x', '99999999']), start: stamp(), end: stamp(), received: stamp(), type: f.pick(['PLAY_END', 'PLAY_START', ' play_end ', 'LYRICS']), media: f.pick(['AUDIO', 'VIDEO', '']) }; return keys.map((k) => v[k]); }));
}
const daily = (songs) => table(['Country', 'Track Description', 'Date Played', 'Hours', 'Play Duration Milliseconds', 'Play Count'], f.many(1 + f.int(40), () => { const s = f.pick(songs); return ['US', `${s.artist} - ${s.title}`, f.pick(['20240506', '2024-05-06', '2024-0506', 'x', '202405', '20241399', '2024--05-06', '20240506-07']), f.pick(['', '7', '17, 18', ' 23 1', '24', 'x']), f.pick(['', '200000', '1000000', '10']), f.pick(['', '1', '3', '0', '-2'])]; }));
const song = () => ({ title: f.title(), artist: f.artist(), album: f.title() });
function spotify(when = () => new Date(1.5e12 + f.int(2e9) * 100).toISOString()) {
  const songs = f.many(5, song);
  return f.many(f.int(80), () => { const s = f.pick(songs); return f.rnd() < 0.05 ? f.odd() : { ts: f.maybe(0.95, when, undefined), platform: 'x', ms_played: f.pick([f.int(300000), 29999, 30000, 200000.5, String(f.int(300000)), null, -4]), master_metadata_track_name: f.maybe(0.95, s.title, null), master_metadata_album_artist_name: f.maybe(0.95, s.artist, null), master_metadata_album_album_name: f.maybe(0.95, s.album, null), reason: 'x' }; });
}
const oldSpotify = () => f.many(20, () => ({ endTime: '2020-01-01 10:00', artistName: f.artist(), trackName: f.title(), msPlayed: f.int(300000) }));

module.exports = ({ same, old, blood }) => {
  f.reseed(11);
  // The old importer reads through its host: give it the text itself.
  const { parseFile } = old('src/core/importers.js');
  const host = old('src/core/host.js');
  let on = null;
  host.files = { size: () => 0, text: () => on.text, name: (p) => p.split(/[\\/]/).pop() };
  const names = ['ratings.csv', 'my list.csv', 'aoty-export.csv', 'Album of the Year.csv', 'albumoftheyear.csv', 'x.y.csv', 'noext', 'Album-of--the year.txt', 'ends.', '.csv'];
  const songs = f.many(12, song);
  const profile = () => ({ format: 'eclipse-profile', name: f.pick(['Me', '', undefined, 7]), albums: f.many(f.int(9), () => ({ title: f.title(), artist: f.maybe(0.9, f.artist), year: 2001, rating: 7, genres: [{ name: 'rap', w: 0.5 }], custom: true, tracks: [{ title: 'x' }] })) });
  const library = () => { const s = f.many(4, song); return { albums: f.rnd() < 0.8 ? f.many(f.int(5), () => ({ artist: f.artist(), album: f.title() })) : undefined, tracks: f.many(f.int(20), () => { const x = f.pick(s); return { artist: x.artist, album: f.maybe(0.9, x.album), track: x.title }; }) }; };
  const make = [csv, csv, csv, csv, rym, () => JSON.stringify(appleLibrary()), () => activity(songs), () => activity(songs.slice(0, 2)), () => daily(songs), () => JSON.stringify(spotify()), () => JSON.stringify(oldSpotify()), () => JSON.stringify(profile()), () => JSON.stringify(library()), f.mess, () => `[${f.mess()}`, () => '{"a":1} x', () => JSON.stringify(f.odd()) || ''];
  const list = f.many(12000, () => ({ text: f.maybe(0.2, '\ufeff') + f.maybe(0.1, ' ') + f.pick(make)(), name: f.pick(names), hint: f.maybe(0.1, 'aoty') }));
  const was = new Map();
  return (async () => { for (const x of list) { on = x; try { was.set(x, await parseFile(x.name, x.hint)); } catch (err) { was.set(x, err); } } })().then(() => {
    same('parseFile', list, (x) => { const v = was.get(x); if (v instanceof Error) throw v; return v; }, (x) => blood.say('import.file', `${x.hint}\u0001${x.name}\u0001${x.text}`));
    const kinds = {}; for (const v of was.values()) { const k = v instanceof Error ? v.message.slice(0, 60) : v.format; kinds[k] = (kinds[k] || 0) + 1; }
    console.log('  covers', kinds);
  });
};

// The other checks make their files the same way.
Object.assign(module.exports, { appleLibrary, activity, daily, song, spotify, oldSpotify });
