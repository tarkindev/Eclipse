'use strict';

// What a list's stats are made from. A list remembers the albums on it as
// they were put there; here each is met again with what this device knows
// now: your library's entry for it, how often you've played it and, for a
// friend's list, what they gave it. The counting is a rule (blood/lists.blood).

const blood = require('./blood');
const { trackKey } = require('./listening');

const length = (tracks) => (tracks.length && tracks.every((t) => t.ms > 0) ? tracks.reduce((n, t) => n + t.ms, 0) : 0);

/**
 * A list's stats.
 * @param {object} list
 * @param {object} from
 *   `shown`: the library as the window has it (Store.snapshot), whose albums carry their songs' scores.
 *   `entry(a)`: the library's entry for an album the list remembers, or null.
 *   `plays(rule, ...)`: asks a rule about the play log.
 *   `theirs`: a friend's albums by id, when it's their list.
 */
function statsOf(list, { shown, entry, plays, theirs = null }) {
  const scored = new Map(shown.map((a) => [a.id, a]));
  const items = list.items.filter((it) => it.a);
  const outside = new Map(); // albums on the list that aren't in the library: their plays count too
  const rows = items.map((it) => {
    const found = entry(it.a);
    const mine = found && (scored.get(found.id) || found);
    const friends = theirs && theirs[it.a.id];
    const row = { id: it.id, key: it.a.key, song: '', artist: it.a.artist, year: (mine || it.a).year, mine: Boolean(mine), score: 0, ms: 0, album: '' };
    row.genres = [mine, friends, it.a].map((x) => (x && x.genres) || []).find((g) => g.length) || [];
    if (mine) row.album = mine.id;
    else {
      const key = `outside:${it.a.key}`;
      if (!outside.has(key)) outside.set(key, { id: key, title: it.a.title, artist: it.a.artist, type: 'Album', tracks: [] });
      row.album = key;
    }
    if (it.kind === 'song') {
      const at = mine ? mine.tracks.findIndex((t) => trackKey(t.title) === trackKey(it.song.title)) : -1;
      const score = at >= 0 && mine.trackScores ? mine.trackScores[at] : null;
      row.song = it.song.title;
      row.artist = it.song.artist || it.a.artist;
      row.score = (score && score.r) || 0;
      row.ms = (at >= 0 && mine.tracks[at].ms) || it.song.ms || 0;
    } else if (mine) {
      row.score = mine.rating || 0;
      row.ms = length(mine.tracks);
    }
    // A friend's ratings of songs are theirs alone, and never sent.
    if (theirs) row.theirs = (it.kind === 'album' && friends && friends.rating) || 0;
    return row;
  });
  const counted = plays('listening.list', [...shown, ...outside.values()].map(({ id, title, artist, type, custom, tracksEdited, tracks }) => ({ id, title, artist, type, custom, tracksEdited, tracks })), rows);
  rows.forEach((row, i) => { [row.plays, row.heard] = counted[i]; });
  return blood.call('lists.stats', rows);
}

module.exports = { statsOf };
