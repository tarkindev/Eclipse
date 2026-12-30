'use strict';

const f = require('../fuzz');

module.exports = ({ same, old, blood }) => {
  f.reseed(7);
  const texts = [...f.ARTISTS, ...f.TITLES, ...f.TAILS, ...f.BITS, '', ...f.many(60000, () => f.pick([f.word, f.title, f.artist, f.mess])())];
  const mb = old('src/core/musicbrainz.js'); const li = old('src/core/listening.js');
  const say = (name) => (s) => blood.say(name, s);
  same('normalize', texts, mb.normalize, say('normalize'));
  same('trackKey', texts, li.trackKey, say('trackKey'));
  same('nameKey', texts, li.nameKey, say('nameKey'));
  same('stripKind', texts, mb.stripKind, say('stripKind'));
  same('lower', texts, (s) => s.toLowerCase(), say('lower'));
  const loose = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
  same('loose', texts, loose, say('loose'));
  const plain = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '') || `~${String(s || '').toLowerCase().trim()}`;
  same('plain', texts, plain, say('plain'));
  same('clean', [...texts, ...f.many(500, () => f.many(60, f.word).join(' '))], (s) => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300).toWellFormed().replace(/\ufffd$/, ''), say('clean'));
  const keys = f.many(20000, () => [li.nameKey(f.artist()), li.nameKey(f.artist())]);
  same('compatible', keys, ([a, b]) => li.compatible(a, b), ([a, b]) => blood.call('compatible', a, b));
  const nums = ['', ' ', '0', '-0', '1.', '.5', '+.5', '-.5e3', '1e3', '1e', '1e+', '0x1F', '0b101', '0o17', '0x', '1_000', 'Infinity', '-Infinity', 'infinity', '12abc', ' 42 ', '\ufeff7', '1.2.3', '1e400', '9007199254740993', '1e21', '0.1', '123456789012345678901234567890', '5e-324', '--1', '+-1', '.', '-', 'e5', '٣',
    ...f.many(20000, () => f.pick(['', '-', '+', ' ']) + f.maybe(0.9, () => String(f.int(1e9))) + f.maybe(0.5, '.') + f.maybe(0.5, () => String(f.int(1e6))) + f.maybe(0.2, () => `e${f.int(40) - 20}`) + f.maybe(0.1, 'x'))];
  same('Number', nums, Number, say('number'));
  same('parseInt', nums, (s) => parseInt(s, 10), say('parseInt'));
  same('parseFloat', nums, parseFloat, say('parseFloat'));
  const reals = [1e21, 1e20, 123456789012345680000, 1e-6, 1e-7, 1.5e-7, 0.000123, 5e-324, 1.7976931348623157e308, -1e21, 9007199254740993, 0.1, 1 / 3, ...f.many(20000, () => (f.rnd() - 0.5) * 10 ** (f.int(60) - 30)), ...f.many(5000, () => Math.round(f.rnd() * 1e6) * 10 ** (f.int(30) - 10))];
  same('String(number)', reals, String, (x) => blood.call('text', x));
  const values = f.many(3000, () => { const v = (d) => (d > 3 ? f.word() : f.pick([() => f.odd(), () => f.word(), () => f.rnd() * 10 ** (f.int(40) - 20), () => f.many(f.int(4), () => v(d + 1)), () => Object.fromEntries(f.many(f.int(4), (i) => [f.word() + i, v(d + 1)]))])()); return v(0); });
  same('JSON', values, (v) => [v][0] ?? null, (v) => blood.call('echo', v)[0]);
};
