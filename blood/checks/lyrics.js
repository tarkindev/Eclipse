'use strict';

// Checks the lyrics rules (blood/lyrics.blood) and the lyrics in music files
// (blood/tags.blood) against what they should say. The words are made up.
//   node blood/checks/lyrics.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const blood = require('../../src/core/blood');

blood.start(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'eclipse.wasm'))));

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const read = (text) => blood.call('lyrics.read', text);
const line = (t, text, words = [], gap = false) => ({ t, text, words, gap });

check('plain text, with its verses apart', () => {
  assert.deepEqual(read('First one\r\nSecond   one\n\n\nThird one\n'), { timed: false, worded: false, lines: [line(null, 'First one'), line(null, 'Second one'), line(null, 'Third one', [], true)] });
  assert.deepEqual(read(''), { timed: false, worded: false, lines: [] });
  assert.equal(read('[Chorus]\nLa').lines[0].text, '[Chorus]');
});
check('LRC: stamps of every shape, what the file says of itself, lines out of order', () => {
  const r = read('\ufeff[ar:Someone]\n[ti:Something]\n[length: 03:10]\n[00:12.50]b\n[00:03]a\n[1:02.345]d\n[00:50:25]c\n[00:55.00]\nnot timed');
  assert.equal(r.timed, true);
  assert.deepEqual(r.lines.map((l) => [l.t, l.text]), [[3000, 'a'], [12500, 'b'], [50250, 'c'], [55000, ''], [62345, 'd']]);
});
check('LRC: a line sung twice, an offset, one silence for several', () => {
  assert.deepEqual(read('[00:10.00][00:20.00]again').lines.map((l) => l.t), [10000, 20000]);
  assert.deepEqual(read('[offset:+500]\n[00:10.00]a\n[00:00.20]b').lines.map((l) => l.t), [0, 9500]);
  assert.deepEqual(read('[00:01.00]\n[00:10.00]a\n[00:20.00]\n[00:21.00]\n[00:30.00]b').lines.map((l) => l.text), ['a', '', 'b']);
});
check('LRC: timed words', () => {
  const r = read('[00:10.00]<00:10.00>one <00:10.50>two <00:11.25>three\n[00:20.00]<00:20.00>alone');
  assert.equal(r.worded, true);
  assert.deepEqual(r.lines[0], line(10000, 'one two three', [[10000, 'one '], [10500, 'two '], [11250, 'three']]));
  assert.deepEqual(r.lines[1].words, []);
});
check('LRCLIB’s file', () => {
  const file = `version: '1.0'\nmetadata:\n  title: 'It''s'\nlines:\n- text: 'it''s: one'\n  start_ms: 1000\n  end_ms: 2000\n  words:\n  - text: 'it''s: '\n    start_ms: 1000\n  - text: one\n    start_ms: 1500\n- text: "say \\"two\\""\n  start_ms: 9000\n  end_ms: 9500\nplain: |\n  - text: not this\n`;
  const r = blood.call('lyrics.file', file);
  assert.deepEqual(r.lines, [line(1000, 'it\'s: one', [[1000, 'it\'s: '], [1500, 'one']]), line(2000, ''), line(9000, 'say "two"')]);
  for (const odd of ['', 'lines: []', 'lines:\n- text: |\n    x\n  start_ms: 1', 'lines:\n- text: a\n', '{"lines":1}']) assert.equal(blood.call('lyrics.file', odd).lines.length, 0, odd);
});
check('writing them, and reading that back', () => {
  const text = '[00:03.00]a\n[00:12.50]b\n[00:20.00]\n[01:02.35]c';
  assert.equal(blood.call('lyrics.write', read(text).lines), text);
  assert.equal(blood.call('lyrics.write', read('a\nb\n\nc').lines), 'a\nb\n\nc');
  assert.equal(blood.call('lyrics.write', [line(59999, 'x')]), '[01:00.00]x');
  assert.equal(blood.call('lyrics.write', [line(6000000, 'x')]), '[100:00.00]x');
});
check('what a song is searched for as', () => {
  const asks = (title, artist) => blood.call('lyrics.asks', { title, artist });
  assert.deepEqual(asks('Song Title (feat. Guest) - Remastered 2011', 'One & Two'), [{ title: 'song title', artist: 'One & Two' }, { title: 'song title', artist: 'One' }]);
  assert.deepEqual(asks('Été', 'Solo'), [{ title: 'Été', artist: 'Solo' }]);
  assert.deepEqual(asks('', 'Solo'), []);
  assert.equal(blood.call('lyrics.key', 'The One', 'Song (feat. X)'), blood.call('lyrics.key', 'one', 'Song'));
});
check('which answer is the song', () => {
  const row = (o) => ({ title: 'Song', artist: 'Band', ms: 200000, timed: true, text: true, instrumental: false, ...o });
  const pick = (rows, want = {}) => blood.call('lyrics.pick', rows, { title: 'Song', artist: 'Band', ms: 200000, ...want });
  assert.deepEqual(pick([row({ title: 'Other' }), row({ artist: 'Nobody' }), row({ ms: 260000 }), row({ timed: false }), row({ ms: 201500 }), row({})]), [{ i: 5, fits: true }, { i: 4, fits: true }, { i: 3, fits: true }, { i: 2, fits: false }]);
  assert.deepEqual(pick([row({ text: false, timed: false, instrumental: true }), row({ ms: 300000 })]), [{ i: 1, fits: false }, { i: 0, fits: true }]);
  assert.deepEqual(pick([row({ ms: 300000 })], { ms: 0 }), [{ i: 0, fits: true }]);
  assert.deepEqual(pick([]), []);
});

// ------------------------------------------------------------ music files
const be = (n, len = 4) => { const b = Buffer.alloc(len); b.writeUIntBE(n, 0, len); return b; };
const le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const safe = (n) => Buffer.from([(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127]);
const wide = (t) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, 'utf16le')]);
const frame = (id, ...d) => { const b = Buffer.concat(d); return Buffer.concat([Buffer.from(id), be(b.length), be(0, 2), b]); };
const mp3 = (...frames) => { const b = Buffer.concat([frame('TIT2', Buffer.from('\x03Song')), ...frames]); return Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0]), safe(b.length), b, Buffer.alloc(200)]); };
const atom = (t, ...d) => { const b = Buffer.concat(d); return Buffer.concat([be(b.length + 8), Buffer.from(t, 'latin1'), b]); };
function inFile(data) {
  const h = blood.call('tags.open', data.length);
  for (let i = 0; i < 100; i++) {
    const r = blood.call('tags.read', h);
    if (r.len === undefined) { const words = blood.call('tags.words', h); blood.call('tags.drop', h); return { title: r.title, words }; }
    blood.say('tags.give', Buffer.concat([Buffer.from(`${h}\u0001${r.from}\u0001${r.len}\u0001`), data.subarray(r.from, r.from + r.len)]));
  }
  throw new Error('kept asking');
}
check('in an MP3', () => {
  assert.deepEqual(inFile(mp3(frame('USLT', Buffer.from('\x03engname\0one\ntwo')))), { title: 'Song', words: 'one\ntwo' });
  assert.equal(inFile(mp3(frame('USLT', Buffer.from('\x01eng'), wide('name'), Buffer.alloc(2), wide('öne\ntwo')))).words, 'öne\ntwo');
  const timed = frame('SYLT', Buffer.from('\x03eng\x02\x01\0'), Buffer.from('one \0'), be(1000), Buffer.from('two\0'), be(1500), Buffer.from('\nthree\0'), be(3000));
  const r = read(inFile(mp3(frame('USLT', Buffer.from('\x03eng\0one two\nthree')), timed)).words);
  assert.deepEqual(r.lines.map((l) => [l.t, l.text, l.words.length]), [[1000, 'one two', 2], [3000, 'three', 0]]);
  const apart = frame('SYLT', Buffer.from('\x03eng\x02\x01\0'), Buffer.from('one\0'), be(1000), Buffer.from('two\0'), be(2000));
  assert.deepEqual(read(inFile(mp3(apart)).words).lines.map((l) => [l.t, l.text]), [[1000, 'one'], [2000, 'two']]);
  assert.equal(inFile(mp3()).words, '');
  for (const n of [1, 3, 5, 8]) inFile(mp3(frame('SYLT', Buffer.alloc(n, 2)), frame('USLT', Buffer.alloc(n, 1)))); // damaged: nothing stops
});
check('in a FLAC and an M4A', () => {
  const rows = ['TITLE=Song', 'LYRICS=one\ntwo', 'SYNCEDLYRICS=[00:01.00]one'].map((r) => Buffer.from(r));
  const said = Buffer.concat([le(0), le(rows.length), ...rows.flatMap((r) => [le(r.length), r])]);
  assert.equal(inFile(Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x84]), be(said.length, 3), said, Buffer.alloc(40)])).words, '[00:01.00]one');
  const item = (t, v) => atom(t, atom('data', Buffer.alloc(8), Buffer.from(v)));
  const moov = atom('moov', atom('mvhd', Buffer.alloc(40)), atom('udta', atom('meta', Buffer.alloc(4), atom('hdlr', Buffer.alloc(24)), atom('ilst', item('©nam', 'Song'), item('©lyr', 'one\ntwo')))));
  assert.deepEqual(inFile(Buffer.concat([atom('ftyp', Buffer.from('M4A isom')), moov])), { title: 'Song', words: 'one\ntwo' });
});

let failed = 0;
for (const [name, fn] of checks) {
  try { fn(); console.log(`✓ ${name}`); } catch (err) { failed++; console.log(`✗ ${name}\n  ${err.message}`); }
}
console.log(failed ? `\n${failed} of ${checks.length} failed.` : `\nAll ${checks.length} are right.`);
process.exitCode = failed ? 1 : 0;
