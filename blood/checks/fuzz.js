'use strict';

// Made-up input for the checks: real-looking names, and everything that has
// ever made a naming rule slip (accents, scripts, brackets, dashes, odd spaces).

let seed = 1;
const rnd = () => { // mulberry32
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (n) => Math.floor(rnd() * n);
const pick = (list) => list[int(list.length)];
const maybe = (p, x, ...y) => { const v = rnd() < p ? x : y.length ? y[0] : ''; return typeof v === 'function' ? v() : v; };
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const shuffle = (list) => list.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
const reseed = (n) => { seed = n; };

const ARTISTS = ['Kanye West', 'Future', 'Metro Boomin', 'Future & Metro Boomin', 'Future, Metro Boomin', 'Tyler, The Creator', 'The Beatles', 'Beatles', 'Beyoncé', 'Sigur Rós',
  'Earth, Wind & Fire', 'Drake', 'Drake, 21 Savage', '21 Savage', 'Björk', 'BTS', '방탄소년단', '椎名林檎', 'Мумий Тролль', 'AC/DC', 'P!nk', 'Ty Dolla $ign', '¥$', 'The The', 'U2', 'M83',
  'JAY‐Z feat. Kanye West', 'Drake ft. Rihanna', 'Silk Sonic x Bruno Mars', 'Skrillex × Fred again..', 'Various Artists', 'a', '"Weird Al" Yankovic', 'Sunn O)))', 'ΜΟΡΦΗ', 'İlhan', 'STRAẞE', 'ﬁnch'];
const TITLES = ['Graduation', 'Runaway', 'My Beautiful Dark Twisted Fantasy', 'Like That', 'The Dark Side of the Moon', 'Homework', 'In Rainbows', '無罪モラトリアム', 'Ágætis byrjun', 'IGOR', '4', '1989', 'reputation',
  'Vultures 1', 'What’s Going On', 'Sgt. Pepper’s Lonely Hearts Club Band', 'Σ', 'After Hours', 'Discovery', 'Blonde', 'channel ORANGE', 'Wish You Were Here', 'OK Computer', 'Live', 'With You', 'Mix', 'Clean', '&', '—', 'ⅣⅤ', '①②', 'Dеsire', '👑', 'e\u0301te\u0301'];
const TAILS = [' (Deluxe)', ' (Deluxe Edition)', ' [2011 Remaster]', ' - Remastered 2011', ' - 2009 Remaster', ' (feat. Pusha T)', ' [ft. Rihanna]', ' feat. Jay-Z', ' ft Drake', ' featuring X & Y', ' - Single', ' - EP', ' (Taylor’s Version)',
  ' (Expanded', ' (Bonus) Track)', ' (Live)', ' - Radio Edit', ' (Mono) [Stereo]', '(with SZA)', ' - Live - Mono Version', ' (30th Anniversary\nEdition)', ' - Version\nTwo', ' - mix-up', '  -  SINGLE', ' - single ', ' (Explicit)', '\u00a0(feat.\u00a0Q)', '\u3000-\u3000EP', ' - Bonus Track', ' (remastered_2)', ' - Feat. Z - mono'];
const BITS = [' ', '  ', '\n', '\t', '\r\n', '-', ' - ', '(', ')', '[', ']', '&', ',', '.', '"', 'é', 'ß', 'İ', '\u00a0', '\u2028', '\ufeff', '\u0301', 'ǅ', '𝔄', 'の', '的', 'ा', '٣', '½', 'the ', 'The', 'feat.', 'deluxe', 'Version', 'x', '0', '7', '~', '|', '_', 'ſ', 'K'];

const title = () => maybe(0.15, 'The ') + pick(TITLES) + maybe(0.5, () => pick(TAILS)) + maybe(0.15, () => pick(TAILS));
const artist = () => pick(ARTISTS) + maybe(0.08, () => pick([', ', ' & ', ' x ', ' feat. ', ' (feat. ']) + pick(ARTISTS));
const mess = () => many(int(9), () => pick([pick(BITS), pick(BITS), pick(TITLES), pick(TAILS), pick(ARTISTS)])).join('');
const word = () => maybe(0.35, mess, title());
const odd = () => pick([null, undefined, 0, 1, -3, 12.5, '', ' ', '7', '3.5', 'x', true, false, NaN, [], {}, 1e21, '2007', '1e3', '0x1f', ' 42abc']);

module.exports = { rnd, int, pick, maybe, many, shuffle, reseed, ARTISTS, TITLES, TAILS, BITS, title, artist, mess, word, odd };
