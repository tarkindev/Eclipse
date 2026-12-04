'use strict';

// Genre families and taste math shared by the map and the taste profile.

/* exported Taste */
const Taste = (() => {
  // Matching order matters: the first family whose pattern matches wins
  // ("jazz rap" is Hip hop, "blues rock" is Blues, "synth-pop" is Electronic).
  const MATCH = [
    ['Hip hop', /hip.?hop|\brap\b|trap\b|drill|grime|boom bap|horrorcore|phonk/],
    ['Metal', /metal|grind|djent|deathcore|doom|sludge|thrash|black gaze|blackgaze/],
    ['Punk', /punk|hardcore|\bemo\b|emo$|screamo|riot grrrl|oi!/],
    ['Jazz', /jazz|bebop|swing|big band|bossa nova|free improvisation/],
    ['Blues', /blues/],
    ['Soul & R&B', /soul|r&b|rhythm and blues|\brnb\b|funk|disco|gospel|motown|new jack/],
    ['Rock', /rock|grunge|shoegaze|britpop|psychedel|post-punk|new wave|krautrock|prog|math|lo-fi|slowcore|jangle/],
    ['Electronic', /electr|techno|house|edm|\bidm\b|dubstep|drum and bass|jungle|trance|synth|breakbeat|downtempo|trip hop|dance(?!hall)|club|footwork|garage|hyperpop|industrial|vaporwave|chillwave|bass music|witch house/],
    ['Reggae', /reggae|\bdub\b|\bska\b|dancehall|rocksteady/],
    ['Classical', /classical|baroque|romantic|opera|orchestr|chamber music|choral|symphon|soundtrack|film score|minimalism|modern composition/],
    ['Ambient & experimental', /ambient|experimental|drone|noise|avant|new age|sound art|field recording|musique|glitch|plunderphonics|sound collage|tape music/],
    ['Folk & country', /folk|country|americana|bluegrass|singer.?songwriter|acoustic|appalachian|outlaw/],
    ['Latin & global', /latin|reggaeton|salsa|samba|cumbia|afro|world|mpb|tropic|flamenco|bachata|highlife|bhangra|bossa|fado|mand?opop|raï|qawwali/],
    ['Pop', /pop|schlager|chanson|cabaret|adult contemporary|easy listening|teen/],
  ];

  // Ring order on the map: neighbors are musically close, so the space reads
  // as a continuous landscape rather than a list.
  const RING = [
    'Metal', 'Punk', 'Rock', 'Folk & country', 'Blues', 'Jazz', 'Soul & R&B', 'Hip hop',
    'Reggae', 'Latin & global', 'Pop', 'Electronic', 'Ambient & experimental', 'Classical', 'Other',
  ];

  const cache = new Map();
  function familyOf(genre) {
    const g = String(genre || '').toLowerCase();
    if (cache.has(g)) return cache.get(g);
    const hit = MATCH.find(([, re]) => re.test(g));
    const fam = hit ? hit[0] : 'Other';
    cache.set(g, fam);
    return fam;
  }

  /** How much an album says about your taste. Loved albums count most; unrated ones a little. */
  function albumWeight(a, maxPlays = 0) {
    if (a.rating) return (a.rating / 10) ** 2;
    if (a.plays && maxPlays) return 0.15 + 0.55 * Math.sqrt(a.plays / maxPlays);
    return 0.15;
  }

  /** Genre → weight vector for a set of albums. */
  function vector(albums, level = 'genre') {
    const maxPlays = Math.max(0, ...albums.map((a) => a.plays || 0));
    const v = new Map();
    for (const a of albums) {
      const w = albumWeight(a, maxPlays);
      const total = a.genres.reduce((s, g) => s + g.w, 0) || 1;
      for (const g of a.genres) {
        const k = level === 'family' ? familyOf(g.name) : g.name;
        v.set(k, (v.get(k) || 0) + (w * g.w) / total);
      }
    }
    return v;
  }

  function cosine(a, b) {
    let dot = 0; let na = 0; let nb = 0;
    for (const [k, x] of a) { na += x * x; if (b.has(k)) dot += x * b.get(k); }
    for (const y of b.values()) nb += y * y;
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  }

  /**
   * Taste similarity in [0, 1]: a blend of fine-genre and family overlap, so two
   * people who love different corners of the same scene still score as close.
   */
  function similarity(mine, theirs) {
    const fine = cosine(vector(mine), vector(theirs));
    const fam = cosine(vector(mine, 'family'), vector(theirs, 'family'));
    return 0.6 * fine + 0.4 * fam;
  }

  const avg = (list) => (list.length ? list.reduce((s, a) => s + a.rating, 0) / list.length : 0);

  /** Group rated albums by one or more keys each: { name, count, avg, best }. */
  function groupBy(rated, keyFn) {
    const m = new Map();
    for (const a of rated) {
      for (const k of [].concat(keyFn(a))) {
        if (!k) continue;
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(a);
      }
    }
    return [...m].map(([name, list]) => ({
      name, count: list.length, avg: avg(list),
      best: [...list].sort((x, y) => y.rating - x.rating)[0],
    }));
  }

  /** "Generous, polarized" and friends, from the mean and spread of your ratings. */
  function personality(rated) {
    const m = avg(rated) / 2;
    const sd = Math.sqrt(rated.reduce((s, a) => s + ((a.rating / 2 - m) ** 2), 0) / rated.length);
    const tone = m >= 3.8 ? 'Generous' : m <= 2.8 ? 'Tough critic' : 'Balanced';
    const spread = sd >= 1.15 ? 'polarized' : sd <= 0.6 ? 'consistent' : 'measured';
    return { label: `${tone}, ${spread}`, note: `Average ${m.toFixed(2)}★, spread ±${sd.toFixed(2)}`, mean: m, sd };
  }

  /**
   * You against an imported profile: genre match, albums in common, and how
   * closely your ratings agree on the albums you both rated.
   */
  function compare(mine, profile) {
    const sim = similarity(mine.filter((a) => a.genres.length), profile.albums.filter((a) => a.genres.length));
    const mineByKey = new Map(mine.map((a) => [a.key, a]));
    const shared = profile.albums.filter((a) => mineByKey.has(a.key)).map((t) => ({ t, m: mineByKey.get(t.key) }));
    const bothRated = shared.filter(({ t, m }) => t.rating && m.rating);
    const agreement = bothRated.length
      ? 1 - bothRated.reduce((s, { t, m }) => s + Math.abs(t.rating - m.rating), 0) / bothRated.length / 9
      : null;
    return { sim, shared, bothRated, agreement, mineByKey };
  }

  return { familyOf, albumWeight, vector, cosine, similarity, avg, groupBy, personality, compare, RING };
})();
