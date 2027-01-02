'use strict';

// Checks which library album a playing track is taken for (blood/library.blood),
// however the player credits its artists.
//   node blood/checks/playing.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const blood = require('../../src/core/blood');

blood.start(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'eclipse.wasm'))));

const albums = [
  ['throne', 'Watch the Throne', 'Jay‐Z & Kanye West'],
  ['trust', "WE DON'T TRUST YOU", 'Future & Metro Boomin'],
  ['igor', 'IGOR', 'Tyler, The Creator'],
  ['grad', 'Graduation', 'Kanye West'],
  ['hits2', 'Greatest Hits', 'Future & Queen'],
  ['hits', 'Greatest Hits', 'Queen'],
  ['mine', 'Take Care (Deluxe)', 'Drake', true],
].map(([id, title, artist, custom]) => ({ id, title, artist, custom }));

const checks = [
  ['only the first artist, as Spotify says it', 'JAŸ-Z', 'Watch The Throne', 'throne'],
  ['only the second artist', 'Kanye West', 'Watch The Throne', 'throne'],
  ['every artist, with commas', 'JAY-Z, Kanye West', 'Watch the Throne', 'throne'],
  ['the other way round, with a guest', 'Kanye West, JAY-Z feat. Otis Redding', 'Watch the Throne', 'throne'],
  ['an edition of it', 'JAY-Z', 'Watch The Throne (Deluxe)', 'throne'],
  ['a track’s artist, with the album’s beside it', 'The Weeknd', "WE DON'T TRUST YOU", 'trust', 'Future, Metro Boomin'],
  ['a name with a comma in it', 'Tyler, The Creator', 'IGOR', 'igor'],
  ['and with a guest', 'Tyler, The Creator, Playboi Carti', 'IGOR', 'igor'],
  ['an edition of an album by one artist', 'Kanye West', 'Graduation (Deluxe Edition)', 'grad'],
  ['its exact artist before one that shares an act', 'Queen', 'Greatest Hits', 'hits'],
  ['someone else’s album of the same name', 'ABBA', 'Greatest Hits', null],
  ['another album by the same artist', 'JAY-Z', 'The Blueprint', null],
  ['an album you created is not taken for the release', 'Drake', 'Take Care', null],
  ['no album named', 'JAY-Z', '', null],
  ['no artist named', '', 'Watch the Throne', null],
];

let failed = 0;
for (const [name, artist, album, id, albumArtist = ''] of checks) {
  try { assert.equal(blood.call('lib.albumPlaying', albums, { artist, albumArtist, album }), id); console.log(`✓ ${name}`); } catch (err) { failed++; console.log(`✗ ${name}\n  ${err.message}`); }
}
console.log(failed ? `\n${failed} of ${checks.length} failed.` : `\nAll ${checks.length} are right.`);
process.exitCode = failed ? 1 : 0;
