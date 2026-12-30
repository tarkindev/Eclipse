'use strict';

// What counts as the same artist, album or song, and what your plays say
// about the library: rules, written in Blood (blood/names.blood and
// blood/listening.blood). The plays themselves are kept in plays.js.

const blood = require('./blood');

// Names come up again and again, so what a rule made of one is remembered a while.
function remembered(rule) {
  const known = new Map();
  return (text) => {
    const t = String(text || '');
    let k = known.get(t);
    if (k === undefined) {
      if (known.size >= 20_000) known.clear();
      known.set(t, k = blood.say(rule, t));
    }
    return k;
  };
}

/** The key names are compared by: an album's title or an artist. */
const nameKey = remembered('nameKey');
/** The key a song's title is compared by. */
const trackKey = remembered('trackKey');
/** Whether a library album is a single. */
const isSingle = (a) => blood.call('single', { type: a.type, tracks: a.tracks });

module.exports = { nameKey, trackKey, isSingle };
