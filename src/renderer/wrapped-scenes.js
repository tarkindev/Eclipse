'use strict';

/* exported WrappedScenes */

// Wrapped: the slides. build(S) turns a year's numbers (computed in the main
// process, src/main/wrapped.js) into scenes, in story order. A scene appears
// only when its data is there, so a year with ratings but no listening history
// simply has fewer slides.
//
// Each scene is { id, veil, html, blobs(c) } plus optional soft (haze edge
// width) and enter(el, api). blobs(c) returns haze blobs for the scene at time
// c.tau (seconds since it opened); c.lead is the 0..1 progress of the scene's
// headline count.
//
// Scenes are written as HTML strings, unlike the rest of the app, because they
// are layouts more than data. Every piece of text from your library or
// listening history goes through esc() first, and the page's content security
// policy runs no inline script either way. Inline styles are carried in
// data-style and applied through the CSSOM by the story engine.
const WrappedScenes = (() => {
  /** What you do to a slide to move on: with a finger or with a mouse. */
  const PRESS = window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 'Tap' : 'Click';
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const num = (x) => Math.round(x).toLocaleString('en-US');
  const star = (r) => `${(r / 2).toFixed(1).replace(/\.0$/, '')}★`;
  const pct = (x) => Math.round(x * 100);
  const short = (title) => String(title).replace(/\s*[([].*[)\]]\s*$/, '') || String(title);
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const outCubic = (x) => 1 - Math.pow(1 - clamp01(x), 3);
  const hour12 = (h) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;
  const cssUrl = (u) => String(u).replace(/['"()\\\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  const bg = (a) => (a && a.image ? `background-image:url('${esc(cssUrl(a.image))}')` : '');
  const letter = (a) => esc((String((a && a.title) || '?').trim()[0] || '?').toUpperCase());
  // No artwork (or it failed to load): the app's lettered placeholder.
  const sun = (a, extra = '', cls = '', inner = '') => `<div class="sun ${cls}${a && a.image ? '' : ' noart'}" data-letter="${letter(a)}" style="${bg(a)};${extra}">${inner}</div>`;
  const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
  const r = (i, extra = '') => `class="r ${extra}" style="--i:${i}"`;
  const wordwise = (text) => text.split(/\s+/).map((w, i) => `<span class="r" style="--i:${i}">${esc(w)}</span>`).join(' ');
  const count = (to, o = {}) => `<span data-count="${to}" data-delay="${o.delay ?? 300}"${o.from !== undefined ? ` data-from="${o.from}"` : ''}${o.dec ? ` data-dec="${o.dec}"` : ''}${o.plain ? ' data-plain="1"' : ''}${o.lead ? ' data-lead="1"' : ''}${o.final ? ` data-final="${esc(o.final)}"` : ''}>0</span>`;
  const rated = (a, lead = ', ') => (a.rating ? `${lead}${star(a.rating)}` : '');

  /** Lit part of a moon of radius 1 centered on 0,0. f is the lit fraction, lit from the right. */
  function moonPath(f) {
    if (f <= 0.002) return '';
    if (f >= 0.998) return 'M0,-1A1,1 0 1 1 0,1A1,1 0 1 1 0,-1Z';
    const k = 2 * f - 1;
    return `M0,-1A1,1 0 0 1 0,1A${Math.abs(k).toFixed(4)},1 0 0 ${k > 0 ? 1 : 0} 0,-1Z`;
  }
  const moon = (attrs = '', f = 0) => `<svg class="moon-svg" viewBox="-1.08 -1.08 2.16 2.16" ${attrs} aria-hidden="true"><circle class="moon-ring" r="1"/><path class="lit" d="${moonPath(f)}"/></svg>`;

  const LOGO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="#f5f2ff" stroke-width="1.6"/><circle cx="14.2" cy="10.4" r="7" fill="#f5f2ff"/></svg>';
  const STAR_PATH = 'M12 2.6l2.9 6 6.5.8-4.8 4.5 1.2 6.5L12 17.2l-5.8 3.2 1.2-6.5L2.6 9.4l6.5-.8L12 2.6Z';

  function rngFrom(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  /** @param {object} S a year's Wrapped. @param {{ still?: boolean }} opts still: a slide drawn once, for a share card. */
  function build(S, opts = {}) {
    const { L, R, V, cross, persona, year } = S;
    const MONTHS = S.months;
    const rng = rngFrom(year * 100 + 99);
    const mon = (m) => MONTHS[m].slice(0, 3);
    const top = L && L.top;
    const scenes = [];

    // ---------------------------------------------------------------- intro
    scenes.push({
      id: 'intro', veil: 'low', label: 'Opening',
      html: `
        <svg class="mark-big" viewBox="0 0 24 24" aria-hidden="true">
          <circle class="ring" cx="12" cy="12" r="9" fill="none" stroke="#f5f2ff" stroke-width="0.7" transform="rotate(-150 12 12)"/>
          <circle class="disc" cx="14.2" cy="10.4" r="7" fill="#f5f2ff"/>
        </svg>
        <div class="copy">
          <p class="big yr r">${year}</p>
          <h1 class="big wr letters">Wrapped</h1>
          <p class="sub r">Your year in albums.${opts.still ? '' : ` ${PRESS} anywhere to begin.`}</p>
        </div>`,
      blobs: (c) => { const g = outCubic(c.tau / 2.4); return [[180, 205, 150 * g + 10, 150 * g + 10, 0.8 * g], [40, 560, 130, 80, 0.42 * g], [340, 600, 120, 80, 0.36 * g]]; },
    });

    // ---------------------------------------------------------------- listening
    if (L) {
      const length = L.days >= 2 ? `${L.days.toFixed(1)} days` : plural(Math.round(L.minutes / 60), 'hour');
      scenes.push({
        id: 'minutes', veil: 'low', label: 'Minutes listened',
        html: `<div class="copy">
            <p class="big n-xl fat" data-fit>${count(L.minutes, { lead: true })}</p>
            <p class="say r" style="--i:3">minutes of music in ${year}.</p>
            <p class="sub r" style="--i:5">That is ${length} of sound, start to finish.${L.since ? ` Counted from ${esc(L.since)}, where your listening history begins.` : ''}</p>
          </div>`,
        blobs: (c) => [[180, 190, 105 + 70 * c.lead, 100 + 70 * c.lead, 0.56 + 0.24 * c.lead], [40, 430, 120, 80, 0.45], [340, 540, 120, 80, 0.5]],
      });

      {
        const rays = L.hours.map((v, h) => {
          const len = 8 + 70 * v;
          return `<line class="ray${h < 5 ? ' night' : ''}${h === L.peakHour ? ' peak' : ''}" style="--i:${h}" pathLength="1" x1="156" y1="${90}" x2="156" y2="${(90 - len).toFixed(1)}" transform="rotate(${h * 15} 156 156)"/>`;
        }).join('');
        const th = (L.peakHour * 15 * Math.PI) / 180;
        scenes.push({
          id: 'afterdark', veil: 'low', label: 'When you listen',
          html: `
            <svg class="clock" viewBox="0 0 312 312" aria-hidden="true">
              ${rays}
              <g transform="translate(156 156) scale(46)"><circle class="moon-ring" r="1"/><path class="lit" d="${moonPath(0.26)}"/></g>
              <text class="tick" x="156" y="4">midnight</text><text class="tick" x="156" y="322">noon</text>
            </svg>
            <div class="copy">
              <p class="big n-lg fat" data-fit>${hour12(L.peakHour)}</p>
              <p class="say r" style="--i:3">is when you listen most.</p>
              <p class="sub r" style="--i:5">${pct(L.nightShare)}% of your year played between midnight and 5 am.</p>
            </div>`,
          blobs: (c) => { const g = outCubic((c.tau - 0.4) / 1.6); return [[180, 206, 150, 150, 0.42], [180 + Math.sin(th) * 100, 206 - Math.cos(th) * 100, 40 + 45 * g, 40 + 45 * g, 0.72 * g]]; },
        });
      }

      {
        const step = 312 / S.days;
        const bx = (L.brightest.index + 0.5) * step;
        const lines = L.daily.map((m, i) => `<line class="day${i === L.brightest.index ? ' max' : ''}" x1="${((i + 0.5) * step).toFixed(1)}" x2="${((i + 0.5) * step).toFixed(1)}" y1="200" y2="${(200 - 4 - 152 * (m / L.dailyMax)).toFixed(1)}"/>`).join('');
        const labels = MONTHS.slice(0, 11).map((name, m) => { const day = Math.round((new Date(year, m, 15) - S.start) / 86400000); return `<text class="mon" x="${(day * step).toFixed(1)}" y="216">${name[0]}</text>`; }).join('');
        const reach = 0.35 + 1.7 * (bx / 312);
        scenes.push({
          id: 'brightest', veil: 'low', label: 'Brightest day',
          html: `
            <div class="yearstrip days"><svg viewBox="0 0 312 230" width="312" height="230" aria-hidden="true">${lines}${labels}</svg></div>
            <div class="pin r" style="--x:${bx.toFixed(1)};top:80px;--base:${Math.round(reach * 1000)}ms">${sun(L.brightest.album)}</div>
            <div class="copy" style="--base:${Math.round(reach * 1000 + 200)}ms">
              <p class="big n-lg fat" data-fit>${esc(L.brightest.date)}</p>
              <p class="say r" style="--i:3">was your brightest day.</p>
              <p class="sub r" style="--i:5">${num(L.brightest.minutes)} minutes in one day, mostly ${esc(L.brightest.album.title)} by ${esc(L.brightest.album.artist)}.</p>
            </div>`,
          blobs: (c) => { const on = c.tau > reach ? 1 : 0; const after = Math.max(0, c.tau - reach); return [[24 + bx, 190, 60 + on * (40 + 40 * Math.exp(-after * 2.2)), 110 + on * 40, 0.24 + 0.58 * on], [180, 300, 220, 30, 0.4]]; },
        });
      }

      if (L.streak) {
        const rows = Math.ceil(Math.min(L.streak.len, 56) / 7);
        scenes.push({
          id: 'streak', veil: 'low', label: 'Longest streak',
          html: `
            <div class="chain">${Array.from({ length: Math.min(L.streak.len, 56) }, (_, i) => `<span class="night" style="--i:${i}"></span>`).join('')}</div>
            <div class="copy">
              <p class="big n-xl fat" data-fit>${count(L.streak.len, { lead: true })} days</p>
              <p class="say r" style="--i:3">in a row with music.</p>
              <p class="sub r" style="--i:5">From ${esc(L.streak.from)} to ${esc(L.streak.to)}, you didn&rsquo;t miss one.</p>
            </div>`,
          blobs: (c) => [[139, 74 + rows * 17, 50 + 110 * c.lead, 40 + rows * 16 * c.lead, 0.3 + 0.42 * c.lead], [320, 420, 100, 80, 0.45]],
        });
      }

      if (L.apps) {
        const from = (L.sources.from && L.sources.from.length ? L.sources.from : ['Spotify']).join(' and ');
        const note = L.sources.imported && L.sources.logged ? `${from} ${L.sources.from && L.sources.from.length > 1 ? 'come' : 'comes'} from your imported history. Other apps were logged while Eclipse was open.`
          : L.sources.imported ? `From your imported ${from} history.` : `Logged while Eclipse was open on ${window.eclipse && window.eclipse.platform === 'web' ? 'this device' : 'this computer'}.`;
        scenes.push({
          id: 'apps', veil: 'mid', label: 'Where you listened',
          html: `
            <p class="big n-sm head r">Where you listened</p>
            <ol class="rows">${L.apps.map((a, i) => `
              <li ${r(1 + i * 2)}>${moon(`data-lit="${a.share.toFixed(4)}" data-delay="${600 + i * 240}"`)}
                <div><p class="title">${esc(a.name)}</p><p class="big n-md">${count(pct(a.share), { delay: 600 + i * 240 })}%</p></div></li>`).join('')}
            </ol>
            <div class="foot"><p class="sub r" style="--i:8">${note}</p></div>`,
          blobs: () => L.apps.map((a, i) => [65, 165 + i * 104, 40 + a.share * 90, 40 + a.share * 90, 0.3 + a.share * 0.5]).concat([[330, 560, 120, 90, 0.4]]),
        });
      }

      if (L.topSongs) {
        const list = L.topSongs;
        scenes.push({
          id: 'songs', veil: 'mid', label: 'Top songs',
          html: `
            <p class="big n-sm head r">Your top songs</p>
            <ol class="rows">${list.map((s, i) => `
              <li ${r(1 + i)}><span class="rank big">${i + 1}</span>${sun(s.album)}
                <div style="min-width:0"><p class="title clip">${esc(s.track)}</p><p class="artist clip">${esc(s.album.artist)}</p></div>
                <div><p class="big plays">${count(s.plays, { delay: 700 + i * 120 })}</p><p class="meta">plays</p></div>
                <span class="bar" style="--w:${(s.plays / list[0].plays).toFixed(3)};--i:${i}"></span></li>`).join('')}
            </ol>`,
          blobs: () => [[340, 70, 150, 110, 0.6], [10, 600, 170, 110, 0.62], [0, 300, 60, 120, 0.36]],
        });
      }

      if (L.onRepeat) {
        scenes.push({
          id: 'onrepeat', veil: 'low', label: 'On repeat',
          html: `
            <div class="echoes">${Array.from({ length: 7 }, (_, i) => sun(L.onRepeat.album, `--i:${i}`)).join('')}</div>
            <div class="copy" style="--base:900ms">
              <p class="big n-lg fat" data-fit>${count(L.onRepeat.count, { delay: 900, lead: true })} times</p>
              <p class="say r" style="--i:3">in a single day.</p>
              <p class="sub r" style="--i:5">${esc(L.onRepeat.album.title)} by ${esc(L.onRepeat.album.artist)}, on ${esc(L.onRepeat.date)}.</p>
            </div>`,
          blobs: (c) => { const g = outCubic(c.tau / 1.4); return [[252, 176, 140, 130, 0.72], [252 - 100 * g, 176 + 74 * g, 110, 90, 0.5 * g], [252 - 185 * g, 176 + 134 * g, 80, 60, 0.34 * g]]; },
        });
      }

      if (L.topArtists.length >= 3) {
        const RAD = [40, 66, 90, 112, 132]; const SIZE = [44, 38, 32, 28, 26]; const T = [26, 38, 52, 66, 84]; const A = [0.1, 0.55, 0.3, 0.8, 0.45];
        const list = L.topArtists;
        scenes.push({
          id: 'orbit', veil: 'low', label: 'Top artists',
          html: `
            <p class="big n-sm head r">In orbit</p>
            <div class="system"><span class="core"></span>${list.map((a, i) => `
              <div class="lane r" style="--rad:${RAD[i]};--i:${1 + i}"><div class="path" style="--t:${T[i]};--a:${A[i]}">${sun(a.album, `--d:${SIZE[i]}px`)}</div></div>`).join('')}
            </div>
            <ol class="rows" style="--base:900ms">${list.map((a, i) => `
              <li ${r(i)}><span class="rank big">${i + 1}</span><p class="title clip">${esc(a.artist)}</p><p class="meta">${num(a.plays)} plays</p></li>`).join('')}
            </ol>`,
          blobs: (c) => [[180, 234, 150, 150, 0.36 + 0.04 * Math.sin(c.tau * 0.9)], [180, 234, 36, 36, 0.74]],
        });
      }

      if (L.monthArtist) {
        scenes.push({
          id: 'moons', veil: 'mid', label: 'Artist of each month',
          html: `
            <p class="big n-sm head r">Eleven moons</p>
            <p class="sub lede r" style="--i:1">Your top artist, month by month.</p>
            <div class="grid" style="--step:80ms">${L.monthArtist.map((m, i) => `
              <div class="cell r" style="--i:${3 + i}">${m ? sun(m.album) : '<div class="empty-moon"></div>'}<span class="mo">${mon(i)}</span><span class="who clip">${m ? esc(m.artist) : 'Quiet'}</span></div>`).join('')}
              <div class="cell r" style="--i:15"><div class="empty-moon"></div><span class="mo">Dec</span><span class="who clip">Still turning</span></div>
            </div>`,
          blobs: () => [[50, 210, 120, 90, 0.48], [310, 420, 130, 100, 0.55], [180, 660, 200, 80, 0.42]],
        });
      }

      if (L.newArtists) {
        const cells = []; for (let row = 0; row < 4; row++) for (let col = 0; col < 5; col++) cells.push([col, row]);
        for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
        const shown = Math.min(L.newArtists.count, 20);
        const dots = cells.slice(0, shown).map(([col, row], i) => {
          const d = 18 + rng() * 24;
          const name = L.newArtists.names[i] || '';
          return `<span class="nm r" style="--d:${d.toFixed(0)}px;--i:${i};left:${(col * 62.4 + rng() * (62.4 - d)).toFixed(0)}px;top:${(row * 68 + rng() * (68 - d - 16)).toFixed(0)}px">${name ? `<span>${esc(name)}</span>` : ''}</span>`;
        }).join('');
        const day = L.newArtists.day;
        scenes.push({
          id: 'newmoons', veil: 'low', label: 'New artists',
          html: `
            <div class="field">${dots}</div>
            <div class="copy" style="--base:900ms">
              <p class="big n-xl fat" data-fit>${count(L.newArtists.count, { delay: 900 })}</p>
              <p class="say r" style="--i:3">artists you heard for the first time.</p>
              ${day ? `<p class="sub r" style="--i:5">Your biggest day of discovery was ${esc(day.date)}: ${esc(day.names.join(', '))}.</p>` : ''}
            </div>`,
          blobs: () => [[180, 210, 210, 160, 0.3], [310, 110, 70, 60, 0.44], [40, 330, 90, 60, 0.4]],
        });
      }
    }

    // ---------------------------------------------------------------- ratings
    if (R) {
      {
        let i = 0;
        const pts = [];
        for (let rating = 1; rating <= 10; rating++) R.dist[rating].forEach((a, k) => { pts.push(`<span class="pt" style="left:${((rating - 1) * 31.2 + 2 + (k % 2) * 14.2).toFixed(1)}px;bottom:${(Math.floor(k / 2) * 14.2).toFixed(1)}px;--i:${Math.min(i++, 80)};${bg(a)}"></span>`); });
        scenes.push({
          id: 'sky', veil: 'low', label: 'Albums rated',
          html: `
            <div class="plot">${pts.join('')}</div>
            <div class="axis">${Array.from({ length: 10 }, (_, k) => `<span>${(k + 1) / 2}</span>`).join('')}</div>
            <div class="copy" style="--base:1100ms">
              <p class="big n-lg fat" data-fit>${count(R.count, { delay: 1100, lead: true })}</p>
              <p class="say r" style="--i:3">albums rated.</p>
              <p class="sub r" style="--i:5">Your average was ${star(R.avg)}. You gave ${star(R.mode)} more than any other score.</p>
            </div>`,
          blobs: (c) => [[180, 110, 200, 80, 0.44], [24 + (R.mode - 0.5) * 31.2, 300, 70, 60 + 80 * c.lead, 0.3 + 0.36 * c.lead]],
        });
      }

      {
        const p1 = clamp01((R.avg / 2 - 2) / 2.6);
        const p2 = clamp01((R.sd - 0.3) / 1.2);
        scenes.push({
          id: 'critic', veil: 'low', soft: 40 + p2 * 150, label: 'How you rate',
          html: `
            <div class="scale r" style="top:128px;--p:${p1.toFixed(3)};--i:1"><div class="ends"><span>Tough</span><span>Generous</span></div><div class="track"><span class="knob"></span></div></div>
            <div class="scale r" style="top:232px;--p:${p2.toFixed(3)};--i:3"><div class="ends"><span>Consistent</span><span>Polarized</span></div><div class="track"><span class="knob"></span></div></div>
            <div class="copy" style="--base:1500ms">
              <p class="big n-lg fat" data-fit>${esc(R.tone)},</p>
              <p class="big n-lg fat" data-fit style="--i:1">${esc(R.spread)}.</p>
              <p class="sub r" style="--i:5">Your average rating was ${(R.avg / 2).toFixed(2)}★, with a spread of ±${R.sd.toFixed(2)}.</p>
            </div>`,
          blobs: () => [[24 + p1 * 312, 152, 90, 70, 0.62], [24 + p2 * 312, 256, 90, 70, 0.62]],
        });
      }

      if (R.tens.length) {
        const shown = R.tens.slice(0, 9);
        scenes.push({
          id: 'tens', veil: 'mid', label: 'Five-star albums',
          html: `
            <p class="big n-sm head r">Total eclipses</p>
            <p class="sub lede r" style="--i:1">Every album you gave 5★ this year${R.tens.length > 9 ? `, and ${R.tens.length - 9} more` : ''}.</p>
            <div class="tens">${shown.map((a, i) => `<div class="cell r" style="--i:${3 + i}">${sun(a, `--i:${i}`, '', '<i></i>')}<p class="name">${esc(a.title)}</p></div>`).join('')}</div>`,
          blobs: (c) => { const g = outCubic((c.tau - 0.9) / 1.6); return [[70, 200, 60 + 40 * g, 60 + 40 * g, 0.3 + 0.3 * g], [290, 330, 60 + 50 * g, 60 + 50 * g, 0.3 + 0.32 * g], [160, 470, 80 + 50 * g, 70 + 30 * g, 0.3 + 0.22 * g]]; },
        });
      }

      if (R.lowest) {
        scenes.push({
          id: 'lightsout', veil: 'low', label: 'Lowest rating',
          html: `
            ${sun(R.lowest)}
            <div class="copy" style="--base:1500ms">
              <p class="big n-xl fat" data-fit>${star(R.lowest.rating)}</p>
              <p class="say r" style="--i:3">Your lowest rating of the year.</p>
              <p class="sub r" style="--i:5">${esc(R.lowest.title)} by ${esc(R.lowest.artist)}. Not every night is clear.</p>
            </div>`,
          blobs: (c) => { const out = c.tau < 1 ? 1 : Math.exp(-(c.tau - 1) * 2.0); return [[180, 194, 170, 160, 0.14 + 0.62 * out], [60, 520, 100, 70, 0.4 * out]]; },
        });
      }

      if (R.firstslow) {
        const { quick, slow } = R.firstslow;
        scenes.push({
          id: 'firstslow', veil: 'mid', label: 'First listen, slow burn',
          html: `
            <div class="duo a r" style="--i:0">${sun(quick.album)}<div><p class="kicker">Rated in</p><p class="big n-md">${count(quick.n, { delay: 500 })} ${quick.unit}</p><p class="title">${esc(quick.album.title)}</p><p class="artist">${esc(quick.album.artist)}</p></div></div>
            <div class="duo b flip r" style="--i:5"><div><p class="kicker">Took</p><p class="big n-md">${count(slow.days, { delay: 1100 })} days</p><p class="title">${esc(slow.album.title)}</p><p class="artist">${esc(slow.album.artist)}</p></div>${sun(slow.album)}</div>
            <div class="foot"><p class="say r" style="--i:10">Some you knew at once. Some needed a while.</p></div>`,
          blobs: (c) => { const g = outCubic((c.tau - 1.0) / 2.6); return [[76, 136, 78, 78, 0.92], [284, 306, 60 + 80 * g, 60 + 70 * g, 0.5 * g]]; },
        });
      }

      if (R.bestMonth) {
        const best = R.bestMonth;
        scenes.push({
          id: 'bestmonth', veil: 'low', label: 'Best month',
          html: `
            <div class="months" style="--step:60ms">${R.monthStats.map((x, m) => `<div class="m r${m === best.month ? ' best' : ''}" style="--i:${m}">${moon(`data-lit="${(x.avg / 10).toFixed(3)}" data-delay="${500 + m * 90}"`)}<span>${MONTHS[m][0]}</span></div>`).join('')}</div>
            <div class="copy" style="--base:1300ms">
              <p class="big n-lg fat" data-fit>${MONTHS[best.month]}</p>
              <p class="say r" style="--i:3">was your best month.</p>
              <p class="sub r" style="--i:5">${plural(best.count, 'album')} rated, averaging ${star(best.avg)}.${R.monthsWithData < 6 ? ` Your ratings start in ${MONTHS[R.firstMonth]}.` : ''}</p>
            </div>`,
          blobs: (c) => { const g = outCubic((c.tau - 1.2) / 1.2); return [[24 + (best.month + 0.5) * (312 / 11), 208, 50 + 40 * g, 70 + 50 * g, 0.3 + 0.48 * g], [180, 222, 190, 26, 0.36]]; },
        });
      }

      if (R.binge) {
        const list = R.binge.albums;
        const pts = []; let left = list.length; let row = 0; let i = 0;
        while (left > 0) {
          // A mound, not a tower: a wide base that narrows by one disc every second row.
          const n = Math.min(left, Math.max(3, 10 - Math.floor(row / 2)));
          for (let j = 0; j < n; j++) { pts.push(`<span class="pt" style="left:${(154 - (n * 30) / 2 + j * 30 + (rng() - 0.5) * 8).toFixed(1)}px;bottom:${(row * 28 + (rng() - 0.5) * 7).toFixed(1)}px;--i:${i};--rot:${Math.round((rng() - 0.5) * 120)}deg;${bg(list[i])}"></span>`); i++; }
          left -= n; row++;
        }
        scenes.push({
          id: 'binge', veil: 'low', label: 'Biggest rating day',
          html: `
            <div class="heap">${pts.join('')}</div>
            <div class="copy" style="--base:1200ms">
              <p class="big n-xl fat" data-fit>${count(R.binge.count, { delay: 400, lead: true })}</p>
              <p class="say r" style="--i:3">albums rated in one day.</p>
              <p class="sub r" style="--i:5">${esc(R.binge.date)}. That was a night.</p>
            </div>`,
          blobs: (c) => [[180, 350, 170, 40 + 60 * c.lead, 0.34 + 0.3 * c.lead], [180, 110, 90, 70, 0.34]],
        });
      }

      if (R.traveler) {
        const T = R.traveler;
        const oldest = T.album;
        const span = Math.max(1, T.span);
        const sorted = T.years.slice().sort((a, b) => b - a);
        const seen = new Map();
        const pts = sorted.map((y, i) => { const k = seen.get(y) || 0; seen.set(y, k + 1); return `<span class="pt" style="left:${(3 + ((y - oldest.year) / span) * 300).toFixed(1)}px;bottom:${(Math.min(k, 36) * 7.2 + 2).toFixed(1)}px;--i:${Math.min(i, 80)}"></span>`; }).join('');
        scenes.push({
          id: 'traveler', veil: 'low', label: 'Oldest record',
          html: `
            <div class="line">${pts}${sun(oldest, '', 'r')}<span class="yr" style="left:0">${oldest.year}</span><span class="yr" style="right:0">${year}</span></div>
            <div class="copy" style="--base:500ms">
              <p class="big n-xl fat" data-fit>${count(oldest.year, { from: year, plain: true, delay: 500, lead: true })}</p>
              <p class="say r" style="--i:3">is as far back as you went.</p>
              <p class="sub r" style="--i:5">${esc(oldest.title)} by ${esc(oldest.artist)}, ${plural(T.span, 'year')} old. ${pct(T.thisYearShare)}% of what you rated came out this year.</p>
            </div>`,
          blobs: (c) => [[322, 220, 60, 150, 0.6 - 0.2 * c.lead], [54, 300, 50 + 40 * c.lead, 50 + 30 * c.lead, 0.2 + 0.56 * c.lead], [180, 362, 190, 22, 0.36]],
        });
      }
    }

    // ---------------------------------------------------------------- reviews
    if (V) {
      if (V.all) {
        const all = V.all.map((x) => esc(x)).join(' &nbsp; ');
        const pages = V.pages < 0.75 ? 'Under a page' : V.pages < 1.25 ? 'About a page' : `About ${Math.round(V.pages * 2) / 2} pages`;
        scenes.push({
          id: 'words', veil: 'low', label: 'Words written',
          html: `
            <div class="wordhaze" aria-hidden="true"><p>${all}<br><br>${all}<br><br></p></div>
            <div class="copy">
              <p class="big n-xl fat" data-fit>${count(V.words, { lead: true })}</p>
              <p class="say r" style="--i:3">words written about music.</p>
              <p class="sub r" style="--i:5">Across ${plural(V.count, 'review')}. ${pages}, in your own voice.</p>
            </div>`,
          blobs: (c) => [[180, 200, 130 + 60 * c.lead, 120 + 40 * c.lead, 0.4 + 0.22 * c.lead], [330, 470, 90, 70, 0.42]],
        });
      }

      if (V.longest) {
        scenes.push({
          id: 'mosttosay', veil: 'mid', label: 'Longest review',
          html: `
            <div class="who r">${sun(V.longest.album)}<div style="min-width:0"><p class="title clip">${esc(V.longest.album.title)}</p><p class="artist">${esc(V.longest.album.artist)}</p><p class="meta">${V.longest.words} words${rated(V.longest.album)}</p></div></div>
            <p class="quote wordwise">${wordwise(V.longest.quote)}</p>
            <div class="foot" style="--base:2000ms"><p class="sub r">The album you had the most to say about.</p></div>`,
          blobs: () => [[60, 96, 80, 70, 0.62], [270, 340, 150, 120, 0.5], [40, 600, 120, 80, 0.4]],
        });
      }

      if (V.top) {
        const maxN = V.top[0].n;
        const order = V.top.map((w) => ({ w, k: rng() })).sort((a, b) => a.k - b.k).map((x) => x.w);
        scenes.push({
          id: 'yourwords', veil: 'mid', label: 'Your words',
          html: `
            <p class="big n-sm head r">Your words</p>
            <div class="cloud">${order.map((w, i) => `<span class="r${w.n < 2 ? ' once' : ''}" style="--i:${1 + i};font-size:${w.n < 2 ? 19 : Math.round(36 + 36 * ((w.n - 2) / Math.max(1, maxN - 2)))}px">${esc(w.word)}</span>`).join('')}</div>
            <div class="foot" style="--base:1900ms"><p class="sub r">The words you reached for most across ${plural(V.count, 'review')}.</p></div>`,
          blobs: () => [[110, 230, 170, 130, 0.5], [300, 350, 90, 90, 0.64], [330, 60, 90, 60, 0.4]],
        });
      }

      if (V.shortest) {
        const text = V.shortest.text.length > 170 ? `${V.shortest.text.slice(0, 168)}…` : V.shortest.text;
        const len = text.length;
        const size = len <= 14 ? 84 : len <= 30 ? 60 : len <= 60 ? 44 : len <= 110 ? 34 : 26;
        scenes.push({
          id: 'verdict', veil: 'mid', label: 'Shortest review',
          html: `
            <p class="big verdict wordwise" style="font-size:${size}px">${wordwise(text)}</p>
            <div class="who r">${sun(V.shortest.album)}<div><p class="title">${esc(V.shortest.album.title)}</p><p class="artist">${esc(V.shortest.album.artist)}${rated(V.shortest.album)}</p></div></div>
            <div class="foot"><p class="sub r">Your shortest review of the year. ${plural(V.shortest.words, 'word')}.</p></div>`,
          blobs: () => [[280, 150, 120, 110, 0.6], [50, 430, 110, 90, 0.48]],
        });
      }

      if (V.rantrave) {
        const { loved, down } = V.rantrave;
        const max = Math.max(loved.avg, down.avg, 1);
        const ratio = down.avg / Math.max(1, loved.avg);
        const line = ratio > 1.25 ? 'You write more when an album lets you down.' : ratio < 0.8 ? 'You write more when you love an album.' : 'Loved or not, you give albums the same space.';
        scenes.push({
          id: 'rantrave', veil: 'low', label: 'Rant or rave',
          html: `
            <div class="side l r" style="--i:0"><p class="big n-lg">${count(loved.avg, { delay: 500 })}</p><p class="sub">words a review<br>for albums you loved</p></div>
            <div class="side rr r" style="--i:2"><p class="big n-lg">${count(down.avg, { delay: 740 })}</p><p class="sub">words a review<br>for albums that let you down</p></div>
            <div class="copy" style="--base:1500ms">
              <p class="say r">${line}</p>
              <p class="sub r" style="--i:2">Loved means 4★ and up (${plural(loved.n, 'review')}). Let down means 3★ and under (${num(down.n)}).</p>
            </div>`,
          blobs: (c) => { const g = outCubic((c.tau - 0.4) / 1.6); return [[96, 182, 30 + 80 * g * (loved.avg / max), 30 + 80 * g * (loved.avg / max), 0.66], [264, 182, 30 + 80 * g * (down.avg / max), 30 + 80 * g * (down.avg / max), 0.66]]; },
        });
      }
    }

    // ---------------------------------------------------------------- ratings against listening
    if (cross && cross.headheart) {
      const { admired, heart } = cross.headheart;
      scenes.push({
        id: 'headheart', veil: 'mid', label: 'Head and heart',
        html: `
          <div class="duo a r" style="--i:0">${sun(admired.album)}<div><p class="kicker">Admired from afar</p><p class="title" style="margin-top:6px">${esc(admired.album.title)}</p><p class="artist">${esc(admired.album.artist)}</p><p class="meta">Rated ${star(admired.album.rating)}. Played ${plural(admired.plays, 'time')}.</p></div></div>
          <div class="duo b flip r" style="--i:5"><div><p class="kicker">Couldn&rsquo;t stop playing</p><p class="title" style="margin-top:6px">${esc(heart.album.title)}</p><p class="artist">${esc(heart.album.artist)}</p><p class="meta">Played ${plural(heart.plays, 'time')}. Rated ${star(heart.album.rating)}.</p></div>${sun(heart.album)}</div>
          <div class="foot"><p class="say r" style="--i:10">What you admire and what you play aren&rsquo;t always the same album.</p></div>`,
        blobs: (c) => { const g = outCubic(c.tau / 1.8); return [[76 + 20 * g, 136, 80, 80, 0.56], [284 - 20 * g, 306, 90, 90, 0.74]]; },
      });
    }

    if (S.unrated) {
      const U = S.unrated;
      scenes.push({
        id: 'stilldark', veil: 'low', label: 'Never rated',
        html: `
          ${sun(U.album, '', '', '<i></i>')}
          <div class="copy" style="--base:700ms">
            <p class="big n-lg fat" data-fit>${count(U.plays, { delay: 700 })} plays</p>
            <p class="say r js-say" style="--i:3">and you never rated it.</p>
            <p class="sub r" style="--i:5">${esc(U.album.title)} by ${esc(U.album.artist)}.</p>
            <div class="rate r" style="--i:7" data-stop>${[1, 2, 3, 4, 5].map((k) => `<button type="button" data-stars="${k}" aria-label="Rate ${k} star${k > 1 ? 's' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${STAR_PATH}"/></svg></button>`).join('')}<span class="sub js-hint">Rate it now</span></div>
          </div>`,
        enter(el, api) {
          if (el.dataset.bound) return;
          el.dataset.bound = '1';
          const buttons = [...el.querySelectorAll('.rate button')];
          const hint = el.querySelector('.js-hint');
          buttons.forEach((b) => b.addEventListener('click', async () => {
            if (!api || !api.rate) return;
            const k = Number(b.dataset.stars);
            hint.textContent = 'Saving…';
            // The rating is saved to your library before the slide says so.
            const ok = await api.rate(U.album, k);
            if (!ok) { hint.textContent = 'Couldn’t save that rating'; return; }
            buttons.forEach((x) => x.classList.toggle('fill', Number(x.dataset.stars) <= k));
            el.classList.add('lit');
            el.querySelector('.js-say').textContent = 'Out of the dark.';
            hint.textContent = `Rated ${k}★`;
          }));
        },
        blobs: (c) => (c.el.classList.contains('lit') ? [[180, 174, 190, 180, 0.86]] : [[180, 174, 150, 140, 0.3]]),
      });
    }

    // ---------------------------------------------------------------- top albums
    if (top && L.topAlbums.length >= 3) {
      const offs = [0.78, 0.58, 0.38, 0.17];
      const others = L.topAlbums.slice(1, 5).reverse();
      const said = ['', 'One album', 'Two albums', 'Three albums', 'Four albums'][others.length];
      scenes.push({
        id: 'close', veil: 'mid', label: 'Runners-up',
        html: `
          <p class="big head r" style="font-size:25px">${said} came close.</p>
          <ol class="rows">${others.map((row, i) => `
            <li ${r(2 + i * 2)}><span class="rank big">${others.length + 1 - i}</span>
              <div class="orbit-rim">${sun(row.album, `--off:${offs[i + 4 - others.length]};--i:${2 + i * 2}`, 'bitten')}</div>
              <div style="min-width:0"><p class="title">${esc(row.album.title)}</p><p class="artist">${esc(row.album.artist)}</p><p class="meta">${num(row.plays)} plays${rated(row.album)}</p></div></li>`).join('')}
          </ol>`,
        blobs: () => [[330, 60, 150, 110, 0.62], [20, 610, 170, 110, 0.6], [360, 360, 60, 120, 0.36]],
      });
    }

    if (top) {
      scenes.push({
        id: 'totality', veil: 'low', label: 'Totality',
        html: `<div class="copy">
            <p class="big n-lg fat" data-fit>${count(top.plays, { delay: 2000 })} plays</p>
            <p class="say r" style="--i:3">One album eclipsed everything else.</p>
            ${opts.still ? '' : `<p class="sub r" style="--i:6">${PRESS} to see it.</p>`}
          </div>`,
        blobs: (c) => {
          // The sun waits; when the moon lands (1.6 s) the halo flares, then pulses.
          const after = Math.max(0, c.tau - 1.6); const landed = c.tau > 1.6 ? 1 : 0;
          const flare = landed * (40 + 50 * Math.exp(-after * 2.4) + 7 * Math.sin(after * 4.6));
          return [[180, 240, 300, 250, 0.2 + 0.1 * landed], [180, 240, 135 + flare, 135 + flare, 1]];
        },
      });

      scenes.push({
        id: 'reveal', veil: 'low', label: 'Your top album',
        html: `
          <div class="name"><p class="big fat" data-fit style="font-size:58px">${esc(short(top.album.title))}</p><p class="artist r" style="--i:2">${esc(top.album.artist)}</p></div>
          <dl class="stats">
            <div ${r(4)}><dd class="big">${count(top.plays, { delay: 1200 })}</dd><dt>plays</dt></div>
            <div ${r(5)}><dd class="big">${count(top.minutes, { delay: 1320 })}</dd><dt>minutes</dt></div>
            ${top.album.rating ? `<div ${r(6)}><dd class="big">${count(top.album.rating / 2, { delay: 1440, dec: 1, final: star(top.album.rating) })}</dd><dt>your rating</dt></div>` : top.total ? `<div ${r(6)}><dd class="big">${top.heard}/${top.total}</dd><dt>tracks heard</dt></div>` : ''}
          </dl>`,
        blobs: () => [[180, 210, 210, 200, 0.66], [40, 40, 120, 90, 0.4], [340, 600, 130, 90, 0.5]],
      });
    }

    if (cross && cross.agree) {
      const { top: played, best, same } = cross.agree;
      scenes.push({
        id: 'agree', veil: 'low', label: 'Ears and scores',
        html: `
          <div class="pair" style="--join:${same ? 82 : 24}">${sun(played, '', 'pa')}${sun(best, '', 'pb')}</div>
          <div class="labels r" style="--i:2"><div><p class="meta">Most played</p><p class="title">${esc(short(played.title))}</p></div><div><p class="meta">Highest rated</p><p class="title">${esc(short(best.title))}</p></div></div>
          <div class="copy" style="--base:2300ms">
            <p class="say r">${same ? 'Your ears and your scores agreed.' : 'Your ears and your scores went different ways.'}</p>
            <p class="sub r" style="--i:2">${same ? `${esc(played.title)} was both your most played album and your highest rated.` : `You played ${esc(played.title)} the most, but rated ${esc(best.title)} highest.`}</p>
          </div>`,
        blobs: (c) => {
          const after = Math.max(0, c.tau - 2.3);
          if (same && c.tau > 2.3) return [[180, 172, 130 + 50 * Math.exp(-after * 2.2), 120 + 40 * Math.exp(-after * 2.2), 0.9], [180, 172, 230, 190, 0.3]];
          return [[98, 172, 90, 90, 0.56], [262, 172, 90, 90, 0.56]];
        },
      });
    }

    // ---------------------------------------------------------------- closing
    if (persona) {
      scenes.push({
        id: 'persona', veil: 'low', label: 'Your phase',
        html: `
          ${moon(`data-cycle="${persona.phase}" data-spins="2" data-delay="400" data-dur="2400"`)}
          <div class="copy">
            <p class="big n-lg fat" data-fit>${esc(persona.name)}</p>
            <p class="say r" style="--i:3">Your phase: ${esc(persona.title.toLowerCase())}</p>
            <p class="sub r" style="--i:5">${esc(persona.why)}</p>
          </div>`,
        blobs: (c) => { const after = Math.max(0, c.tau - 2.8); const done = c.tau > 2.8 ? 1 : 0; return [[180, 186, 140 + done * 36 * Math.exp(-after * 2), 140 + done * 36 * Math.exp(-after * 2), 0.5 + 0.18 * done], [320, 470, 90, 70, 0.4]]; },
      });
    }

    if (L && L.monthAlbum) {
      scenes.push({
        id: 'calendar', veil: 'mid', label: 'Album of each month',
        html: `
          <p class="big n-sm head r">${year}, month by month</p>
          <div class="grid" style="--step:70ms">${L.monthAlbum.map((m, i) => `
            <div class="cell r" style="--i:${2 + i}"><div class="tile${m ? (m.album.image ? '' : ' noart') : ' blank'}"${m ? ` data-letter="${letter(m.album)}"` : ''} style="${m ? bg(m.album) : ''}"></div><span class="mo">${mon(i)}</span></div>`).join('')}
            <div class="cell r" style="--i:13"><div class="tile blank">${LOGO}</div><span class="mo">Dec</span></div>
          </div>
          <div class="foot" style="--base:1500ms"><p class="sub r">Your most played album of each month.</p></div>`,
        blobs: () => [[180, 260, 210, 170, 0.5], [30, 70, 90, 70, 0.42], [330, 580, 110, 80, 0.46]],
      });
    }

    if (top) {
      scenes.push({
        id: 'summary', veil: 'high', label: `Your ${year}`,
        html: `
          <p class="big n-md head r">Your ${year}</p>
          <ol class="rows">${L.topAlbums.map((row, i) => `
            <li ${r(2 + i)}><span class="rank big">${i + 1}</span>${sun(row.album)}<div style="min-width:0"><p class="title clip">${esc(row.album.title)}</p><p class="artist clip">${esc(row.album.artist)}</p></div></li>`).join('')}
          </ol>
          <dl class="stats">
            <div ${r(8)}><dd class="big">${count(L.minutes, { delay: 1300 })}</dd><dt>minutes</dt></div>
            ${R ? `<div ${r(9)}><dd class="big">${count(R.count, { delay: 1420 })}</dd><dt>albums rated</dt></div>` : `<div ${r(9)}><dd class="big">${count(L.artistCount, { delay: 1420 })}</dd><dt>artists</dt></div>`}
            ${V ? `<div ${r(10)}><dd class="big">${count(V.words, { delay: 1540 })}</dd><dt>words written</dt></div>` : ''}
          </dl>
          ${S.also ? `<p class="sub also r" style="--i:12">${esc(S.also)}</p>` : ''}`,
        blobs: () => [[180, 735, 360, 190, 0.72], [300, 70, 90, 70, 0.36]],
      });
    } else {
      // No top albums to list (no listening history, or nothing heard in full): the year in numbers.
      const facts = [];
      if (L) facts.push([count(L.minutes, { delay: 900 }), 'minutes of music']);
      if (R) {
        facts.push([count(R.count, { delay: 900 + facts.length * 140 }), 'albums rated']);
        facts.push([count(R.avg / 2, { delay: 900 + facts.length * 140, dec: 2, final: `${(R.avg / 2).toFixed(2)}★` }), 'average rating']);
        if (R.tens.length) facts.push([count(R.tens.length, { delay: 900 + facts.length * 140 }), R.tens.length === 1 ? 'five-star album' : 'five-star albums']);
      }
      if (V) facts.push([count(V.words, { delay: 900 + facts.length * 140 }), 'words written']);
      if (L && facts.length < 5) facts.push([count(L.artistCount, { delay: 900 + facts.length * 140 }), 'artists played']);
      scenes.push({
        id: 'summary', veil: 'high', label: `Your ${year}`,
        html: `
          <p class="big n-md head r">Your ${year}</p>
          <dl class="facts">${facts.slice(0, 5).map(([value, label], i) => `<div ${r(2 + i)}><dd class="big">${value}</dd><dt>${label}</dt></div>`).join('')}</dl>
          ${S.also ? `<p class="sub also r" style="--i:9">${esc(S.also)}</p>` : ''}`,
        blobs: () => [[180, 735, 360, 190, 0.72], [300, 70, 90, 70, 0.36], [20, 330, 70, 110, 0.4]],
      });
    }

    return scenes;
  }

  return { build, moonPath };
})();
