'use strict';

/* global eclipse, App, Lists, Taste, h, cover, toast, formatRating, RATING_WORDS, STAR_PATH, WEB, TOUCH */
/* exported Share */

// Share cards: Spotify-style image cards for an album rating, your taste
// profile, a taste match with a friend, your taste map, and your lists. Cards
// are drawn on a canvas in Eclipse's palette (black, white and grays; only
// artwork, and a list's own tint, carries color) in Story, Square and Wide sizes, dark or light, then copied to the
// clipboard or saved as a PNG. Artwork is fetched by the main process (see
// src/main/share.js) so the canvas can always be exported. A Wrapped slide is
// the exception: it is shared as it looks in the story, colors and all.
// The /eclipse command in Discord gets the same cards (discordshare.js), and
// one more that only it asks for: what's playing right now.
const Share = (() => {
  // ---------------------------------------------------------------------------
  // Formats, themes, type
  // ---------------------------------------------------------------------------
  const FORMATS = {
    story: { w: 1080, h: 1920, label: 'Story', ratio: '9:16', glyph: '9 / 16' },
    square: { w: 1080, h: 1080, label: 'Square', ratio: '1:1', glyph: '1 / 1' },
    wide: { w: 1200, h: 630, label: 'Wide', ratio: '1.91:1', glyph: '1.91 / 1' },
  };

  // Mirrors the design tokens in styles.css; light is the same scale inverted.
  const THEMES = {
    dark: {
      label: 'Dark', rgb: '13,13,13', ink: '255,255,255',
      bg: '#0d0d0d', fg: '#f2f2f2', fg2: '#a6a6a6', fg3: '#7d7d7d',
      line: 'rgba(255,255,255,0.14)', track: 'rgba(255,255,255,0.12)', empty: 'rgba(255,255,255,0.2)',
      shadow: 'rgba(0,0,0,0.6)', veil: [0.5, 0.92], tile: ['#1b1b1b', '#141414'], letter: '#505050',
    },
    light: {
      label: 'Light', rgb: '255,255,255', ink: '0,0,0',
      bg: '#ffffff', fg: '#0d0d0d', fg2: '#555555', fg3: '#868686',
      line: 'rgba(0,0,0,0.12)', track: 'rgba(0,0,0,0.08)', empty: 'rgba(0,0,0,0.16)',
      shadow: 'rgba(0,0,0,0.22)', veil: [0.6, 0.93], tile: ['#e6e6e6', '#f4f4f4'], letter: '#adadad',
    },
  };

  // Per-format layout: padding, hero size, type scale (k) and alignment.
  const TEMPLATES = {
    story: { pad: 96, hero: 760, k: 1, align: 'center', gapHero: 72, reviewLines: 5, genreRows: 5 },
    square: { pad: 72, hero: 420, k: 0.78, align: 'center', gapHero: 44, reviewLines: 2, genreRows: 3 },
    wide: { pad: 56, hero: 518, k: 0.6, align: 'left', gapHero: 0, reviewLines: 3, genreRows: 3 },
  };

  // The app's own faces (see styles.css). Eclipse Display has one weight, so it is always set at 400.
  const DISPLAY = '"Eclipse Display", "Jost", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';
  const TEXT = '"Jost", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif';
  const font = (weight, px, family = TEXT) => `${weight} ${Math.round(px)}px ${family}`;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const STAR = new Path2D(STAR_PATH);

  // ---------------------------------------------------------------------------
  // Artwork: fetched once by the main process, decoded here
  // ---------------------------------------------------------------------------
  const images = new Map(); // url -> Promise<HTMLImageElement | null>
  function loadImage(url) {
    if (!url) return Promise.resolve(null);
    if (!images.has(url)) {
      const p = eclipse.share.image(url)
        .then((res) => {
          if (!res || !res.ok) return null;
          const img = new Image();
          img.src = res.dataUrl;
          return img.decode().then(() => img, () => null);
        })
        .catch(() => null)
        .then((img) => { if (!img) images.delete(url); return img; }); // retry next time
      images.set(url, p);
    }
    return images.get(url);
  }

  // ---------------------------------------------------------------------------
  // Drawing primitives
  // ---------------------------------------------------------------------------
  function wrapLines(ctx, text, maxW, maxLines) {
    const fits = (s) => ctx.measureText(s).width <= maxW;
    const lines = [];
    let line = '';
    for (const word of String(text || '').replace(/\s+/g, ' ').trim().split(' ')) {
      const test = line ? `${line} ${word}` : word;
      if (fits(test)) { line = test; continue; }
      if (line) lines.push(line);
      let rest = word; // break words longer than a whole line
      while (rest.length > 1 && !fits(rest)) {
        let n = rest.length - 1;
        while (n > 1 && !fits(rest.slice(0, n))) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
      if (lines.length > maxLines) break;
    }
    if (line) lines.push(line);
    if (lines.length <= maxLines) return lines;
    const out = lines.slice(0, maxLines);
    let last = out[maxLines - 1];
    while (last && !fits(`${last}…`)) last = last.slice(0, -1);
    out[maxLines - 1] = `${last.replace(/[\s,.;:–—-]+$/, '')}…`;
    return out;
  }

  /** Shrink text to fit one line (down to `min` px), then ellipsize. */
  function fitLine(ctx, text, maxW, weight, size, min, family) {
    let px = size;
    ctx.font = font(weight, px, family);
    while (px > min && ctx.measureText(text).width > maxW) { px -= 2; ctx.font = font(weight, px, family); }
    return wrapLines(ctx, text, maxW, 1)[0] || '';
  }

  function drawImageCover(ctx, img, x, y, w, hgt) {
    const s = Math.max(w / img.width, hgt / img.height);
    const iw = img.width * s; const ih = img.height * s;
    ctx.drawImage(img, x + (w - iw) / 2, y + (hgt - ih) / 2, iw, ih);
  }

  function drawLogo(ctx, x, y, size, color) {
    const k = size / 24;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k, k);
    ctx.strokeStyle = color; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(12, 12, 9, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(14.2, 10.4, 7, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /** Logo and wordmark. `align` is where (x, y) sits: left edge or center. */
  function drawBrand(ctx, x, y, k, theme, align = 'left') {
    const logo = 40 * k; const gap = 12 * k;
    ctx.save();
    ctx.font = font(400, 34 * k, DISPLAY);
    const w = logo + gap + ctx.measureText('Eclipse').width;
    const left = align === 'center' ? x - w / 2 : x;
    drawLogo(ctx, left, y, logo, theme.fg);
    ctx.fillStyle = theme.fg;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText('Eclipse', left + logo + gap, y + logo / 2 + 1);
    ctx.restore();
  }

  function drawEyebrow(ctx, text, x, y, k, theme, align) {
    ctx.save();
    ctx.font = font(500, 27 * k);
    ctx.fillStyle = theme.fg2;
    ctx.textBaseline = 'middle';
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  function drawStars(ctx, x, y, size, gap, rating, theme) {
    for (let i = 0; i < 5; i++) {
      const fillPart = clamp01(((rating || 0) - i * 2) / 2);
      ctx.save();
      ctx.translate(x + i * (size + gap), y);
      ctx.scale(size / 24, size / 24);
      ctx.fillStyle = theme.empty;
      ctx.fill(STAR);
      if (fillPart > 0) {
        ctx.beginPath(); ctx.rect(0, 0, 24 * fillPart, 24); ctx.clip();
        ctx.fillStyle = theme.fg;
        ctx.fill(STAR);
      }
      ctx.restore();
    }
  }

  /** Artwork tile with the app's lettered placeholder when there's no image. */
  function drawCover(ctx, img, album, x, y, size, radius, theme, shadow = true) {
    ctx.save();
    if (shadow) {
      ctx.shadowColor = theme.shadow;
      ctx.shadowBlur = size * 0.14;
      ctx.shadowOffsetY = size * 0.05;
    }
    ctx.beginPath(); ctx.roundRect(x, y, size, size, radius);
    ctx.fillStyle = theme.tile[0];
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, y, size, size, radius); ctx.clip();
    if (img) {
      drawImageCover(ctx, img, x, y, size, size);
    } else {
      const g = ctx.createLinearGradient(x, y, x + size, y + size);
      g.addColorStop(0, theme.tile[0]); g.addColorStop(1, theme.tile[1]);
      ctx.fillStyle = g;
      ctx.fillRect(x, y, size, size);
      ctx.fillStyle = theme.letter;
      ctx.font = font(400, size * 0.36, DISPLAY);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(((album && album.title) || '?').trim().charAt(0).toUpperCase(), x + size / 2, y + size / 2);
    }
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = Math.max(1, size * 0.003);
    ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, radius); ctx.stroke();
    ctx.restore();
  }

  /** Background: theme color, optionally a blurred grayscale cover under a veil. */
  function drawBackdrop(ctx, W, H, theme, img) {
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, W, H);
    if (!img) return;
    const big = Math.max(W, H);
    ctx.save();
    ctx.filter = `blur(${Math.round(big * 0.05)}px) grayscale(1)`;
    drawImageCover(ctx, img, -big * 0.12, -big * 0.12, W + big * 0.24, H + big * 0.24);
    ctx.restore();
    const veil = ctx.createLinearGradient(0, 0, 0, H);
    veil.addColorStop(0, `rgba(${theme.rgb},${theme.veil[0]})`);
    veil.addColorStop(1, `rgba(${theme.rgb},${theme.veil[1]})`);
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
  }

  /** A soft corona behind the artwork. */
  function drawCorona(ctx, cx, cy, r, theme, strength = 0.14) {
    const g = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
    g.addColorStop(0, `rgba(${theme.ink},${strength})`);
    g.addColorStop(1, `rgba(${theme.ink},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  }

  // ---------------------------------------------------------------------------
  // Blocks: measured, then stacked; optional blocks drop out when space is short
  // ---------------------------------------------------------------------------
  function textBlock(str, o) {
    let lines = [];
    const lh = o.size * (o.lh || 1.22);
    const setFont = (ctx) => {
      ctx.font = font(o.weight || 400, o.size, o.family || TEXT);
      if (o.spacing) ctx.letterSpacing = o.spacing;
    };
    const text = o.upper ? String(str).toUpperCase() : String(str);
    return {
      mt: o.mt || 0, drop: o.drop || 0, group: o.group,
      measure(ctx, w) {
        ctx.save(); setFont(ctx);
        lines = wrapLines(ctx, text, Math.min(w, o.maxW || w), o.lines || 1);
        ctx.restore();
        return lines.length * lh;
      },
      draw(ctx, x, y, w, align, theme) {
        ctx.save(); setFont(ctx);
        ctx.fillStyle = theme[o.color || 'fg'];
        ctx.textBaseline = 'middle';
        ctx.textAlign = align;
        const tx = align === 'center' ? x + w / 2 : x;
        lines.forEach((line, i) => ctx.fillText(line, tx, y + i * lh + lh / 2));
        ctx.restore();
      },
    };
  }

  function starsBlock(rating, o) {
    const gap = o.size * 0.16;
    const total = 5 * o.size + 4 * gap;
    return {
      mt: o.mt || 0, drop: o.drop || 0,
      measure: () => o.size,
      draw(ctx, x, y, w, align, theme) {
        drawStars(ctx, align === 'center' ? x + (w - total) / 2 : x, y, o.size, gap, rating, theme);
      },
    };
  }

  /** Big value over a small label, in equal columns. */
  function statsBlock(items, o) {
    const k = o.k; const vs = 60 * k; const ls = 24 * k;
    return {
      mt: o.mt || 0, drop: o.drop || 0,
      measure: () => vs * 1.15 + 10 * k + ls * 1.3,
      draw(ctx, x, y, w, align, theme) {
        const colW = w / items.length;
        items.forEach((it, i) => {
          const cx = align === 'center' ? x + colW * i + colW / 2 : x + colW * i;
          const maxW = colW - 24 * k;
          ctx.save();
          ctx.textAlign = align; ctx.textBaseline = 'middle';
          ctx.fillStyle = theme.fg;
          const value = fitLine(ctx, String(it.value), maxW, 400, vs, vs * 0.55, DISPLAY);
          ctx.fillText(value, cx, y + (vs * 1.15) / 2);
          ctx.fillStyle = theme.fg2;
          ctx.font = font(400, ls);
          ctx.fillText(wrapLines(ctx, it.label, maxW, 1)[0], cx, y + vs * 1.15 + 10 * k + (ls * 1.3) / 2);
          ctx.restore();
          if (i > 0 && align === 'center') {
            ctx.fillStyle = theme.line;
            ctx.fillRect(Math.round(x + colW * i), y + 6 * k, Math.max(1, 2 * k), vs * 1.15 + ls * 1.3);
          }
        });
      },
    };
  }

  /** Genre bars: length = how many albums, number = your average, or how many when there's none. */
  function barsBlock(rows, o) {
    const k = o.k; const size = 30 * k; const rowH = size * 1.85;
    const max = Math.max(1, ...rows.map((r) => r.count));
    return {
      mt: o.mt || 0, drop: o.drop || 0, group: o.group,
      measure: () => rows.length * rowH,
      draw(ctx, x0, y, w0, align, theme) {
        const w = Math.min(w0, 860 * k);
        const x = align === 'center' ? x0 + (w0 - w) / 2 : x0;
        const nameW = w * 0.36; const valueW = 84 * k; const gap = 20 * k;
        const barX = x + nameW + gap; const barMax = w - nameW - gap * 2 - valueW;
        rows.forEach((r, i) => {
          const cy = y + i * rowH + rowH / 2;
          ctx.save();
          ctx.textBaseline = 'middle';
          ctx.font = font(i === 0 ? 600 : 400, size);
          ctx.fillStyle = theme.fg;
          ctx.textAlign = 'left';
          ctx.fillText(wrapLines(ctx, r.name.charAt(0).toUpperCase() + r.name.slice(1), nameW, 1)[0], x, cy);
          const bh = size * 0.42;
          ctx.fillStyle = theme.track;
          ctx.beginPath(); ctx.roundRect(barX, cy - bh / 2, barMax, bh, bh / 2); ctx.fill();
          ctx.fillStyle = i === 0 ? theme.fg : theme.fg2;
          ctx.beginPath(); ctx.roundRect(barX, cy - bh / 2, Math.max(bh, (r.count / max) * barMax), bh, bh / 2); ctx.fill();
          ctx.fillStyle = theme.fg2;
          ctx.textAlign = 'right';
          ctx.fillText(r.avg ? `${(r.avg / 2).toFixed(1)}★` : r.count.toLocaleString(), x + w, cy);
          ctx.restore();
        });
      },
    };
  }

  function coversBlock(items, o) {
    const size = o.size; const gap = size * 0.12;
    const total = items.length * size + (items.length - 1) * gap;
    return {
      mt: o.mt || 0, drop: o.drop || 0, group: o.group,
      measure: () => size,
      draw(ctx, x, y, w, align, theme) {
        const left = align === 'center' ? x + (w - total) / 2 : x;
        items.forEach((it, i) => drawCover(ctx, it.img, it.album, left + i * (size + gap), y, size, size * 0.06, theme, false));
      },
    };
  }

  function heroBlock(hero, size, tall = size) {
    return {
      mt: 0, drop: 0,
      measure: () => tall,
      draw(ctx, x, y, w, align, theme) { hero(ctx, align === 'center' ? x + (w - size) / 2 : x, y, size, theme, tall); },
    };
  }

  /** Lay blocks out top to bottom, centered vertically; drop optional ones until they fit. */
  function stack(ctx, blocks, box, align, theme) {
    let list = blocks.filter(Boolean);
    const heights = () => list.map((b, i) => (i ? b.mt : 0) + b.measure(ctx, box.w));
    let hs = heights();
    const sum = (a) => a.reduce((s, v) => s + v, 0);
    while (sum(hs) > box.h) {
      const droppable = list.filter((b) => b.drop > 0);
      if (!droppable.length) break;
      const worst = droppable.reduce((a, b) => (b.drop >= a.drop ? b : a));
      list = list.filter((b) => b !== worst && !(worst.group && b.group === worst.group));
      hs = heights();
    }
    let y = box.y + Math.max(0, (box.h - sum(hs)) / 2);
    list.forEach((b, i) => {
      y += i ? b.mt : 0;
      const bh = hs[i] - (i ? b.mt : 0);
      b.draw(ctx, box.x, y, box.w, align, theme);
      y += bh;
    });
  }

  // ---------------------------------------------------------------------------
  // Heroes: the big picture at the top (or left) of each card
  // ---------------------------------------------------------------------------
  const coverHero = (img, album) => (ctx, x, y, size, theme) => drawCover(ctx, img, album, x, y, size, size * 0.035, theme);

  /** Four favorites in a 2×2 grid, like a playlist cover. */
  const mosaicHero = (items) => (ctx, x, y, size, theme) => {
    if (items.length < 4) { coverHero(items[0].img, items[0].album)(ctx, x, y, size, theme); return; }
    const r = size * 0.035;
    ctx.save();
    ctx.shadowColor = theme.shadow; ctx.shadowBlur = size * 0.14; ctx.shadowOffsetY = size * 0.05;
    ctx.beginPath(); ctx.roundRect(x, y, size, size, r); ctx.fillStyle = theme.tile[0]; ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, y, size, size, r); ctx.clip();
    const half = size / 2;
    items.slice(0, 4).forEach((it, i) => drawCover(ctx, it.img, it.album, x + (i % 2) * half, y + Math.floor(i / 2) * half, half, 0, theme, false));
    ctx.restore();
  };

  /**
   * Two bodies: you (the bright disc) and them (the dark disc). The closer your
   * tastes, the more they overlap; a 100% match is a total eclipse.
   */
  const eclipseHero = (sim) => (ctx, x, y, size, theme) => {
    const cx = x + size / 2; const cy = y + size / 2;
    const R = size * 0.25;
    const d = 2 * R * (1 - clamp01(sim));
    const sunX = cx - d / 2; const moonX = cx + d / 2;
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = Math.max(1, size * 0.004);
    for (const r of [0.36, 0.48]) { ctx.beginPath(); ctx.arc(cx, cy, size * r, 0, Math.PI * 2); ctx.stroke(); }
    drawCorona(ctx, sunX, cy, R * 2.1, theme, 0.32);
    ctx.fillStyle = theme.fg;
    ctx.beginPath(); ctx.arc(sunX, cy, R, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = theme.bg;
    ctx.beginPath(); ctx.arc(moonX, cy, R * 0.98, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = theme.fg;
    ctx.lineWidth = Math.max(1.5, size * 0.007);
    ctx.stroke();
    ctx.restore();
  };

  /**
   * Covers for the map or a list, most wanted first, as address -> image. There
   * can be hundreds, so only the first ones are fetched, and the card doesn't
   * wait long for slow ones: those records show their album's first letter.
   */
  const waited = new Set(); // slow covers keep loading behind the first card of something, so its next ones needn't wait as long
  async function manyCovers(what, urls, most = 90, patience = 5000) {
    const ms = waited.has(what) ? 800 : patience; waited.add(what);
    const got = new Map(); const next = urls.slice(0, most);
    const lane = async () => { while (next.length) { const url = next.shift(); const img = await loadImage(url); if (img) got.set(url, img); } };
    await Promise.race([Promise.all(Array.from({ length: 8 }, lane)), new Promise((r) => setTimeout(r, ms))]);
    return got;
  }

  /** A window on the night sky, on the light card too: covers on it would make no sense inverted. `paint(ctx)` draws in it, from its corner. */
  function skyWindow(ctx, x, y, w, tall, theme, paint) {
    const r = w * 0.035;
    ctx.save();
    ctx.shadowColor = theme.shadow; ctx.shadowBlur = w * 0.1; ctx.shadowOffsetY = w * 0.03;
    ctx.beginPath(); ctx.roundRect(x, y, w, tall, r);
    ctx.fillStyle = '#0d0d0d';
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x, y, w, tall, r); ctx.clip();
    ctx.translate(x, y);
    paint(ctx);
    ctx.restore();
    ctx.save();
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = Math.max(1, w * 0.003);
    ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, w - 1, tall - 1, r); ctx.stroke();
    ctx.restore();
  }

  /** Your taste map, rendered fresh. */
  const mapHero = (covers, alone) => (ctx, x, y, size, theme) => {
    const snap = App.views.map.snapshot(Math.round(size), covers, alone);
    skyWindow(ctx, x, y, size, size, theme, (c) => { if (snap) c.drawImage(snap, 0, 0, size, size); });
  };

  /** One of your lists, as it's arranged. */
  const listHero = (list, covers) => (ctx, x, y, size, theme, tall) => skyWindow(ctx, x, y, size, tall, theme, (c) => list.paint(c, size, tall, covers));

  // ---------------------------------------------------------------------------
  // Subjects: what a card is about
  // ---------------------------------------------------------------------------
  const ratedAlbums = () => App.albums.filter((a) => a.rating);
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const meName = (opts) => String(opts.name || '').trim();
  /**
   * The first `n` albums as { album, img }, preferring ones whose artwork
   * actually loads (a card of placeholders looks broken). Keeps their order.
   */
  async function withArt(list, n, pool = 10) {
    const loaded = await Promise.all(list.slice(0, Math.max(n, pool)).map(async (album) => ({ album, img: await loadImage(album.image) })));
    const keep = new Set([...loaded.filter((x) => x.img), ...loaded.filter((x) => !x.img)].slice(0, n));
    return loaded.filter((x) => keep.has(x));
  }

  /** This device's own picture of the song it is playing, when that is the song meant. */
  async function playerArt(song) {
    try {
      const { state, artwork } = await eclipse.media.get();
      if (!state || state.status !== 'active' || state.title !== song.title || !artwork || !artwork.dataUrl) return null;
      const img = new Image();
      img.src = artwork.dataUrl;
      await img.decode();
      return img;
    } catch {
      return null;
    }
  }

  const SUBJECTS = {
    album: {
      title: 'Share album',
      unavailable(opts) {
        const a = App.byId.get(opts.id);
        if (!a) return 'That album isn’t in your library.';
        return a.rating ? '' : 'Rate this album to share it.';
      },
      head(opts) {
        const a = App.byId.get(opts.id);
        return { art: cover(a, 'cover-sm'), title: a.title, sub: a.artist };
      },
      async prepare(opts) {
        const a = App.byId.get(opts.id);
        if (!a) return null;
        const img = await loadImage(a.image);
        return {
          fileName: `${a.artist} - ${a.title}`,
          eyebrow: 'My rating',
          backdrop: img,
          hero: coverHero(img, a),
          blocks: (t) => {
            const k = t.k;
            const meta = [a.year, ...a.genres.slice(0, 2).map((g) => g.name)].filter(Boolean).join(', ');
            return [
              textBlock(a.title, { size: 68 * k, weight: 400, family: DISPLAY, lines: 2, lh: 1.12, mt: t.gapHero }),
              textBlock(a.artist, { size: 40 * k, color: 'fg2', mt: 10 * k }),
              meta && textBlock(meta, { size: 28 * k, color: 'fg3', mt: 12 * k, drop: 3 }),
              starsBlock(a.rating, { size: 64 * k, mt: 44 * k }),
              textBlock(`${RATING_WORDS[a.rating]}, ${formatRating(a.rating)} out of 5`, { size: 32 * k, weight: 600, color: 'fg2', mt: 18 * k }),
              opts.review && a.review.trim() && textBlock(`“${a.review.trim()}”`, {
                size: 34 * k, lh: 1.45, lines: t.reviewLines, mt: 44 * k, drop: 2,
              }),
            ];
          },
        };
      },
    },

    profile: {
      title: 'Share your taste',
      unavailable() {
        const n = ratedAlbums().length;
        return n >= 3 ? '' : `Rate at least 3 albums to make a taste card${n ? ` (you have ${n})` : ''}.`;
      },
      head() {
        const rated = ratedAlbums();
        return { title: 'Your taste profile', sub: plural(rated.length, 'rated album') };
      },
      async prepare(opts) {
        const rated = ratedAlbums();
        if (rated.length < 3) return null;
        const tagged = rated.filter((a) => a.genres.length);
        const p = Taste.personality(rated);
        const genres = Taste.groupBy(tagged, (a) => a.genres.slice(0, 4).map((g) => g.name)).sort((a, b) => b.count - a.count);
        const families = Taste.groupBy(tagged, (a) => [...new Set(a.genres.slice(0, 4).map((g) => Taste.familyOf(g.name)))]).sort((a, b) => b.count - a.count);
        const byRating = [...rated].sort((a, b) => b.rating - a.rating || (b.ratedAt || 0) - (a.ratedAt || 0));
        const items = await withArt(byRating, 4);
        const name = meName(opts);
        return {
          fileName: name ? `${name} - taste` : 'My taste',
          eyebrow: 'Taste profile',
          backdrop: items[0].img,
          hero: mosaicHero(items),
          heroScale: { story: 0.8, square: 0.82 },
          blocks: (t) => {
            const k = t.k;
            return [
              textBlock(name || 'My taste', { size: 72 * k, weight: 400, family: DISPLAY, lines: 1, mt: t.gapHero }),
              textBlock(p.label, { size: 40 * k, color: 'fg2', mt: 8 * k }),
              statsBlock([
                { value: rated.length.toLocaleString(), label: 'albums rated' },
                { value: `${p.mean.toFixed(2)}★`, label: 'average rating' },
                { value: families[0] ? families[0].name : '–', label: 'home family' },
              ], { k, mt: 52 * k }),
              genres.length > 0 && textBlock('Top genres', { size: 27 * k, weight: 500, color: 'fg3', mt: 52 * k, drop: 2, group: 'genres' }),
              genres.length > 0 && barsBlock(genres.slice(0, t.genreRows), { k, mt: 16 * k, drop: 2, group: 'genres' }),
            ];
          },
        };
      },
    },

    compare: {
      title: 'Share a taste match',
      unavailable() { return App.profiles.length ? '' : 'Import a friend’s profile to compare first.'; },
      head(opts) {
        const prof = App.profiles.find((p) => p.id === opts.profileId) || App.profiles[0];
        return { title: `You & ${prof.name}`, sub: 'Taste match' };
      },
      async prepare(opts) {
        const prof = App.profiles.find((p) => p.id === opts.profileId) || App.profiles[0];
        if (!prof) return null;
        const c = Taste.compare(App.albums, prof);
        // Albums you both love most; if none are rated by both, your favorites you share.
        const both = c.bothRated.length
          ? [...c.bothRated].sort((x, y) => (y.t.rating + y.m.rating) - (x.t.rating + x.m.rating))
          : [...c.shared].sort((x, y) => (y.m.rating || 0) - (x.m.rating || 0));
        const items = await withArt(both.map(({ m }) => m), 3);
        const me = meName(opts) || 'You';
        return {
          fileName: `${me} & ${prof.name} - taste match`,
          eyebrow: 'Taste match',
          backdrop: null,
          hero: eclipseHero(c.sim),
          heroScale: { story: 0.72, square: 0.62 },
          blocks: (t) => {
            const k = t.k;
            return [
              textBlock(`${me} & ${prof.name}`, { size: 60 * k, weight: 400, family: DISPLAY, lines: 2, lh: 1.12, mt: t.gapHero }),
              textBlock(`${Math.round(c.sim * 100)}%`, { size: 150 * k, weight: 400, family: DISPLAY, lh: 1.05, mt: 16 * k }),
              textBlock('genre match', { size: 34 * k, color: 'fg2', mt: 0 }),
              statsBlock([
                { value: c.shared.length.toLocaleString(), label: 'albums in common' },
                { value: c.agreement == null ? '–' : `${Math.round(c.agreement * 100)}%`, label: 'rating agreement' },
              ], { k, mt: 48 * k }),
              items.length > 0 && textBlock(c.bothRated.length ? 'We both love' : 'In both libraries', { size: 27 * k, weight: 500, color: 'fg3', mt: 48 * k, drop: 2, group: 'loved' }),
              items.length > 0 && coversBlock(items, { size: 190 * k, mt: 18 * k, drop: 2, group: 'loved' }),
            ];
          },
        };
      },
    },

    map: {
      title: 'Share your taste map',
      unavailable() {
        return App.views.map && App.views.map.summary().charted ? '' : 'Your map is empty until your rated albums have genres.';
      },
      head() {
        const s = App.views.map.summary();
        return { title: 'Your taste map', sub: s.compareName ? `With ${s.compareName}’s albums, as on your map` : plural(s.charted, 'album') };
      },
      /** `alone`: only your albums, whoever's are among them on the map. */
      async prepare({ alone } = {}) {
        const s = App.views.map.summary(alone);
        if (!s.charted) return null;
        const [first, ...rest] = s.top;
        const covers = await manyCovers('map', s.covers);
        return {
          fileName: 'My taste map',
          eyebrow: 'My taste map',
          backdrop: null,
          hero: mapHero(covers, alone),
          heroScale: { story: 1.15, square: 1.2 },
          blocks: (t) => {
            const k = t.k;
            return [
              textBlock(first ? `${first} pulls me hardest` : 'My taste map', { size: 60 * k, weight: 400, family: DISPLAY, lines: 2, lh: 1.12, mt: t.gapHero }),
              rest.length > 0 && textBlock(`Then ${rest.slice(0, 2).join(' and ')}`, { size: 36 * k, color: 'fg2', mt: 10 * k, drop: 3 }),
              statsBlock([
                { value: s.charted.toLocaleString(), label: 'albums mapped' },
                { value: s.genres.toLocaleString(), label: 'genres' },
              ], { k, mt: 44 * k, drop: 2 }),
              s.compareName && textBlock(`Ringed in white: albums ${s.compareName} has too`, { size: 26 * k, color: 'fg3', mt: 28 * k, drop: 4 }),
            ];
          },
        };
      },
    },

    list: {
      title: 'Share a list',
      unavailable(opts) {
        const list = Lists.forCard(opts.id);
        if (!list) return 'That list isn’t there any more.';
        return list.empty ? 'Put something on this list to share it.' : '';
      },
      head(opts) {
        const list = Lists.forCard(opts.id);
        return { title: list.title || 'Untitled list', sub: list.count };
      },
      /** `plain`: without its stats, so the picture has the room. `note`: with what you wrote about it. */
      async prepare({ id, plain, note }) {
        const list = Lists.forCard(id);
        if (!list || list.empty) return null;
        const [covers, res] = await Promise.all([manyCovers(`list:${id}`, list.covers, 300, 8000), plain ? null : eclipse.lists.stats(id, '').catch(() => null)]);
        const s = res && res.ok && res.stats.albums + res.stats.songs > 0 ? res.stats : null;
        const counted = s && (!s.songs ? 'album' : !s.albums ? 'song' : 'record');
        // As tall as the list is for its width, within what each format has room for.
        const room = s ? { story: [888, 560, 900], square: [936, 460, 540], wide: [600, 518, 518] } : { story: [1000, 600, 1240], square: [936, 460, 660], wide: [700, 518, 518] };
        return {
          fileName: list.title || 'My list',
          eyebrow: 'My list',
          backdrop: null,
          hero: listHero(list, covers),
          heroSize: (format) => { const [w, least, most] = room[format]; return [w, Math.round(Math.max(least, Math.min(most, w / list.shape)))]; },
          blocks: (t) => {
            const k = t.k;
            return [
              textBlock(list.title || 'My list', { size: 68 * k, weight: 400, family: DISPLAY, lines: t.align === 'left' ? 3 : 2, lh: 1.12, mt: t.gapHero * 0.75 }),
              note && list.note.trim() && textBlock(list.note.trim(), { size: 32 * k, lh: 1.4, lines: t.reviewLines, color: 'fg2', mt: 18 * k, drop: 1 }),
              s && statsBlock([
                { value: (s.albums + s.songs).toLocaleString(), label: counted === 'record' ? 'albums and songs' : s.albums + s.songs === 1 ? counted : `${counted}s` },
                s.yours.rated > 0 && { value: `${(s.yours.average / 2).toFixed(1)}★`, label: 'my average' },
                { value: s.artists.toLocaleString(), label: s.artists === 1 ? 'artist' : 'artists' },
              ].filter(Boolean), { k, mt: 40 * k, drop: 2 }),
              s && s.genres.length > 0 && textBlock('Genres', { size: 27 * k, weight: 500, color: 'fg3', mt: 44 * k, drop: 3, group: 'genres' }),
              s && s.genres.length > 0 && barsBlock(s.genres.slice(0, 3).map(([name, count]) => ({ name, count })), { k, mt: 12 * k, drop: 3, group: 'genres' }),
            ];
          },
        };
      },
    },

    // The song you have on, for the /eclipse command in Discord: `song` is what the
    // account says is playing (on this device or another), `id` its album here when the library has it.
    playing: {
      title: 'Share what’s playing',
      unavailable(opts) { return opts.song && opts.song.title ? '' : 'Nothing is playing.'; },
      head(opts) { return { title: opts.song.title, sub: opts.song.artist || 'Now playing' }; },
      async prepare(opts) {
        const s = opts.song;
        if (!s || !s.title) return null;
        const a = (opts.id && App.byId.get(opts.id)) || null;
        // The player's own picture when this device is the one playing, then the album's cover, then the picture the song came with.
        const img = (await playerArt(s)) || (a && await loadImage(a.image)) || await loadImage(s.image);
        return {
          fileName: `${s.artist ? `${s.artist} - ` : ''}${s.title}`,
          eyebrow: 'Now playing',
          backdrop: img,
          hero: coverHero(img, a || { title: s.album || s.title }),
          blocks: (t) => {
            const k = t.k;
            return [
              textBlock(s.title, { size: 68 * k, weight: 400, family: DISPLAY, lines: 2, lh: 1.12, mt: t.gapHero }),
              s.artist && textBlock(s.artist, { size: 40 * k, color: 'fg2', mt: 10 * k }),
              s.album && textBlock(s.album, { size: 28 * k, color: 'fg3', mt: 12 * k, drop: 3 }),
              a && a.rating && starsBlock(a.rating, { size: 64 * k, mt: 44 * k }),
              a && a.rating && textBlock(`The album: ${RATING_WORDS[a.rating].toLowerCase()}, ${formatRating(a.rating)} out of 5`, { size: 32 * k, weight: 600, color: 'fg2', mt: 18 * k }),
            ];
          },
        };
      },
    },

    // A slide of your Wrapped, exactly as it appears in the story. The main
    // process lays it out in a hidden window and photographs it, so it comes in
    // one size (a 9:16 story) and keeps its own colors.
    wrapped: {
      title: 'Share this slide',
      fixed: true,
      unavailable(opts) { return opts.year && opts.scene ? '' : 'Open a Wrapped slide to share it.'; },
      head(opts) { return { title: `Wrapped ${opts.year}`, sub: opts.label || 'Your year in albums' }; },
      async render(opts) {
        const res = await eclipse.wrapped.capture(opts.year, opts.scene);
        if (!res || !res.ok) throw new Error((res && res.error) || 'The slide couldn’t be drawn.');
        const img = new Image();
        img.src = res.dataUrl;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        return { canvas, fileName: `Eclipse Wrapped ${opts.year} - ${opts.label || opts.scene}`, label: 'Wrapped slide' };
      },
    },
  };

  // ---------------------------------------------------------------------------
  // Composition
  // ---------------------------------------------------------------------------
  /** Draw a card. Returns { canvas, fileName } or null when the subject has nothing to show. */
  async function render(kind, opts, formatKey, themeKey) {
    const subject = SUBJECTS[kind];
    if (subject && subject.render) return subject.render(opts || {});
    const fmt = FORMATS[formatKey] || FORMATS.story;
    const theme = THEMES[themeKey] || THEMES.dark;
    const t = TEMPLATES[formatKey] || TEMPLATES.story;
    const spec = subject && await subject.prepare(opts || {});
    if (!spec) return null;

    const canvas = document.createElement('canvas');
    canvas.width = fmt.w; canvas.height = fmt.h;
    const ctx = canvas.getContext('2d');
    const { w: W, h: H } = fmt;
    const { pad, k } = t;
    drawBackdrop(ctx, W, H, theme, spec.backdrop);
    const blocks = spec.blocks(t);

    if (formatKey === 'wide') {
      const hs = H - 2 * pad;
      const wide = spec.heroSize ? spec.heroSize(formatKey)[0] : hs;
      if (!spec.backdrop) drawCorona(ctx, pad + wide / 2, pad + hs / 2, wide * 0.75, theme, 0.07);
      spec.hero(ctx, pad, pad, wide, theme, hs);
      const x = pad + wide + 56;
      const w = W - x - pad;
      drawBrand(ctx, x, pad, k, theme);
      drawEyebrow(ctx, spec.eyebrow, W - pad, pad + 20 * k, k, theme, 'right');
      const top = pad + 40 * k + 28;
      stack(ctx, blocks, { x, y: top, w, h: H - pad - top }, 'left', theme);
    } else {
      const square = Math.round(t.hero * ((spec.heroScale && spec.heroScale[formatKey]) || 1));
      const hero = heroBlock((c, x, y, size, th, tall) => {
        if (!spec.backdrop) drawCorona(c, x + size / 2, y + tall / 2, Math.max(size, tall) * 0.85, th, 0.08);
        spec.hero(c, x, y, size, th, tall);
      }, ...(spec.heroSize ? spec.heroSize(formatKey) : [square]));
      if (formatKey === 'story') {
        drawEyebrow(ctx, spec.eyebrow, W / 2, pad + 20, k, theme, 'center');
        drawBrand(ctx, W / 2, H - pad - 40 * k, k, theme, 'center');
        const top = pad + 80;
        stack(ctx, [hero, ...blocks], { x: pad, y: top, w: W - 2 * pad, h: H - pad - 40 * k - 48 - top }, 'center', theme);
      } else {
        drawBrand(ctx, pad, pad, k, theme);
        drawEyebrow(ctx, spec.eyebrow, W - pad, pad + 20 * k, k, theme, 'right');
        const top = pad + 40 * k + 36;
        stack(ctx, [hero, ...blocks], { x: pad, y: top, w: W - 2 * pad, h: H - pad - top }, 'center', theme);
      }
    }
    return { canvas, fileName: `${spec.fileName} (${fmt.label.toLowerCase()})` };
  }

  // ---------------------------------------------------------------------------
  // Share sheet
  // ---------------------------------------------------------------------------
  const PREFS_KEY = 'eclipse.share';
  const prefs = (() => {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch { return {}; }
  })();
  if (!FORMATS[prefs.format]) prefs.format = 'story';
  if (!THEMES[prefs.theme]) prefs.theme = 'dark';
  const savePrefs = () => {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ format: prefs.format, theme: prefs.theme, name: prefs.name || '' })); } catch { /* storage unavailable */ }
  };

  const sheet = h('dialog', { class: 'share-sheet', 'aria-labelledby': 'share-title' });
  document.body.append(sheet);
  // Escape closes the sheet only, not the album drawer behind it.
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  // 'close' fires a task later; if the sheet was reopened meanwhile, keep the new one.
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    state = null; seq++; els = null;
    sheet.replaceChildren();
  });

  let state = null; // { kind, opts, card }
  let seq = 0;
  let els = null;

  function fit() {
    if (!els || !state || !state.card) return;
    const c = state.card.canvas;
    const r = els.stage.getBoundingClientRect();
    const room = 28;
    const s = Math.min((r.width - room * 2) / c.width, (r.height - room * 2) / c.height);
    if (!(s > 0)) return;
    c.style.width = `${Math.floor(c.width * s)}px`;
    c.style.height = `${Math.floor(c.height * s)}px`;
  }
  const stageObserver = new ResizeObserver(fit);

  function setStatus(text) { if (els) els.status.textContent = text; }

  async function redraw() {
    if (!state) return;
    const mine = ++seq;
    els.stage.classList.add('is-busy');
    els.actions.forEach((b) => { b.disabled = true; });
    try {
      const card = await render(state.kind, { ...state.opts, name: prefs.name }, prefs.format, prefs.theme);
      if (mine !== seq || !state) return;
      if (!card) { setStatus('There’s nothing to put on this card yet.'); return; }
      state.card = card;
      card.canvas.classList.add('share-canvas');
      card.canvas.setAttribute('role', 'img');
      card.canvas.setAttribute('aria-label', card.label ? `${card.label} preview` : `${FORMATS[prefs.format].label} card preview, ${THEMES[prefs.theme].label.toLowerCase()} theme`);
      els.stage.querySelector('.share-canvas')?.remove();
      els.stage.prepend(card.canvas);
      fit();
      setStatus(`${card.canvas.width} × ${card.canvas.height} PNG`);
      els.actions.forEach((b) => { b.disabled = false; });
    } catch (err) {
      console.error('[share] card failed', err);
      if (mine === seq) setStatus(SUBJECTS[state.kind].fixed && err.message ? err.message : 'Couldn’t draw this card.');
    } finally {
      if (mine === seq && els) els.stage.classList.remove('is-busy');
    }
  }

  function choiceGroup(label, options, value, onPick) {
    const group = h('div', { class: 'share-choices', role: 'radiogroup', 'aria-label': label });
    const buttons = options.map(([key, content, aria]) => h('button', {
      class: 'share-choice', role: 'radio', 'aria-checked': String(key === value), 'aria-label': aria,
      onclick: (e) => {
        for (const b of buttons) b.setAttribute('aria-checked', String(b === e.currentTarget));
        onPick(key);
      },
    }, content));
    group.append(...buttons);
    // Arrow keys move between options, like a native radio group.
    group.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement);
      const next = buttons[(Math.max(0, i) + step + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
    return h('div', { class: 'share-field' }, h('span', { class: 'label', text: label }), group);
  }

  function subjectOptions(kind) {
    const opts = state.opts;
    if (kind === 'album') {
      const a = App.byId.get(opts.id);
      const hasReview = Boolean(a && a.review && a.review.trim());
      const box = h('input', { type: 'checkbox', checked: Boolean(opts.review), disabled: !hasReview });
      box.addEventListener('change', () => { opts.review = box.checked; redraw(); });
      return h('label', { class: 'share-check' }, box,
        h('span', {}, h('span', { text: 'Include your review' }),
          h('span', { class: 'share-hint', text: hasReview ? 'Reviews are private unless you add them here.' : 'This album has no review.' })));
    }
    if (kind === 'list') {
      const hasNote = Boolean(Lists.forCard(opts.id).note.trim());
      const tick = (on, off, text, hint, pick) => {
        const box = h('input', { type: 'checkbox', checked: on, disabled: off });
        box.addEventListener('change', () => { pick(box.checked); redraw(); });
        return h('label', { class: 'share-check' }, box, h('span', {}, h('span', { text }), h('span', { class: 'share-hint', text: hint })));
      };
      return [
        tick(!opts.plain, false, 'Include its stats', 'Without them, the list has more room.', (on) => { opts.plain = !on; }),
        tick(false, !hasNote, 'Include what it’s about', hasNote ? 'What you wrote under Stats.' : 'Nothing is written about this list yet.', (on) => { opts.note = on; }),
      ];
    }
    if (kind === 'profile' || kind === 'compare') {
      const input = h('input', { class: 'text-input', value: prefs.name || '', placeholder: kind === 'profile' ? 'My taste' : 'You', maxlength: '40', 'aria-label': 'Your name on the card' });
      const later = (() => { let t = null; return () => { clearTimeout(t); t = setTimeout(redraw, 250); }; })();
      input.addEventListener('input', () => { prefs.name = input.value.trim(); savePrefs(); later(); });
      const fields = [h('label', { class: 'share-field' }, h('span', { class: 'label', text: 'Your name' }), input)];
      if (kind === 'compare' && App.profiles.length > 1) {
        const select = h('select', { class: 'select', 'aria-label': 'Compare with' }, App.profiles.map((p) => h('option', { value: p.id, text: p.name })));
        select.value = opts.profileId;
        select.addEventListener('change', () => { opts.profileId = select.value; renderHead(); redraw(); });
        fields.push(h('label', { class: 'share-field' }, h('span', { class: 'label', text: 'Compare with' }), select));
      }
      return fields;
    }
    return null;
  }

  function renderHead() {
    const info = SUBJECTS[state.kind].head(state.opts);
    els.head.replaceChildren(
      info.art || h('div', { class: 'share-head-glyph', 'aria-hidden': 'true' }),
      h('div', { class: 'result-text' },
        h('span', { class: 'result-title', text: info.title }),
        h('span', { class: 'result-sub', text: info.sub })));
  }

  /** Whether this device hands pictures to its own share sheet (the web app on a phone or tablet). */
  function canSend() {
    if (!WEB || !TOUCH.matches || typeof navigator.canShare !== 'function') return false;
    try { return navigator.canShare({ files: [new File([''], 'card.png', { type: 'image/png' })] }); } catch { return false; }
  }

  function flash(button, label) {
    const original = button.dataset.label;
    button.textContent = label;
    setTimeout(() => { if (button.isConnected) button.textContent = original; }, 1600);
  }

  /** Open the share sheet. kind: 'album' ({ id }), 'profile', 'compare' ({ profileId }), 'map', 'list' ({ id }) or 'wrapped' ({ year, scene, label }). */
  function open(kind, opts = {}) {
    const subject = SUBJECTS[kind];
    if (!subject) return false;
    const reason = subject.unavailable(opts);
    if (reason) { toast(reason); return false; }
    if (kind === 'compare' && !App.profiles.some((p) => p.id === opts.profileId)) opts.profileId = App.profiles[0].id;
    state = { kind, opts: { ...opts }, card: null };

    const copyBtn = h('button', { class: 'button button-primary share-action', 'data-label': 'Copy image' }, 'Copy image');
    const saveBtn = h('button', { class: 'button share-action', 'data-label': 'Save PNG…' }, 'Save PNG…');
    copyBtn.addEventListener('click', async () => {
      if (!state || !state.card) return;
      // Written from the page during the click (the main process can't put
      // images on the clipboard in Electron 45). The blob is passed as a
      // promise so the click still counts as the user's gesture.
      const { canvas } = state.card;
      const blob = new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('empty image'))), 'image/png'));
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        flash(copyBtn, 'Copied');
        setStatus('Copied. Paste it into any chat or post.');
      } catch (err) {
        console.error('[share] copy failed', err);
        setStatus('Couldn’t copy the card. Try Save PNG… instead.');
      }
    });
    saveBtn.addEventListener('click', async () => {
      if (!state || !state.card) return;
      const res = await eclipse.share.save(state.card.canvas.toDataURL('image/png'), state.card.fileName);
      if (res && res.ok) { flash(saveBtn, 'Saved'); setStatus(`Saved ${res.path.split(/[\\/]/).pop()}`); } else if (res && !res.canceled) setStatus(res.error || 'Couldn’t save the card.');
    });

    // On a phone or a tablet, the system's own share sheet sends the card anywhere: a chat, a story, the photo library.
    const sendBtn = canSend() && h('button', { class: 'button button-primary share-action', 'data-label': 'Share…' }, 'Share…');
    if (sendBtn) {
      copyBtn.classList.remove('button-primary');
      sendBtn.addEventListener('click', async () => {
        if (!state || !state.card) return;
        const { canvas, fileName } = state.card;
        try {
          const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('empty image'))), 'image/png'));
          await navigator.share({ files: [new File([blob], `${fileName}.png`, { type: 'image/png' })] });
        } catch (err) {
          if (err && err.name === 'AbortError') return; // closed without sending
          console.error('[share] sending failed', err);
          setStatus('Couldn’t open sharing. Try Save PNG… instead.');
        }
      });
    }

    const stage = h('div', { class: 'share-stage' }, h('div', { class: 'share-busy', 'aria-hidden': 'true', text: 'Preparing card…' }));
    const head = h('div', { class: 'share-head' });
    const status = h('p', { class: 'share-status', role: 'status', 'aria-live': 'polite' });
    els = { stage, head, status, actions: [sendBtn, copyBtn, saveBtn].filter(Boolean) };

    const formats = choiceGroup('Format', Object.entries(FORMATS).map(([key, f]) => [key, [
      h('span', { class: 'share-glyph', style: { aspectRatio: f.glyph }, 'aria-hidden': 'true' }),
      h('span', { class: 'share-choice-name', text: f.label }),
      h('span', { class: 'share-choice-note', text: f.ratio }),
    ], `${f.label}, ${f.ratio}`]), prefs.format, (key) => { prefs.format = key; savePrefs(); redraw(); });
    const themes = choiceGroup('Theme', Object.entries(THEMES).map(([key, th]) => [key, [
      h('span', { class: `share-swatch share-swatch-${key}`, 'aria-hidden': 'true' }),
      h('span', { class: 'share-choice-name', text: th.label }),
    ], th.label]), prefs.theme, (key) => { prefs.theme = key; savePrefs(); redraw(); });

    sheet.replaceChildren(
      stage,
      h('div', { class: 'share-panel' },
        h('div', { class: 'share-top' },
          h('h2', { class: 'share-title', id: 'share-title', text: SUBJECTS[kind].title }),
          h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() },
            h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
              h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' })))),
        head,
        !subject.fixed && formats,
        !subject.fixed && themes,
        subject.fixed && h('p', { class: 'share-hint', text: 'A 9:16 story image of this slide, as it looks in your Wrapped.' }),
        subjectOptions(kind),
        h('div', { class: 'share-actions' }, sendBtn, copyBtn, saveBtn, status)));
    renderHead();
    if (!sheet.open) sheet.showModal();
    stageObserver.disconnect();
    stageObserver.observe(stage);
    (sendBtn || copyBtn).focus({ preventScroll: true }); // on a phone the sheet scrolls, and the card at its top comes first
    redraw();
    return true;
  }

  /** The share icon used on every Share button. */
  function icon(size = 16) {
    return h('svg', { viewBox: '0 0 24 24', width: String(size), height: String(size), 'aria-hidden': 'true' },
      h('path', { fill: 'currentColor', d: 'M12 2.6l4.7 4.7-1.4 1.4L13 6.4V15h-2V6.4L8.7 8.7 7.3 7.3 12 2.6ZM5 11h3v2H7v7h10v-7h-1v-2h3v11H5V11Z' }));
  }

  /** A "Share" button for any view. */
  function button(kind, opts, label = 'Share') {
    return h('button', { class: 'button', onclick: () => open(kind, typeof opts === 'function' ? opts() : opts) }, icon(), label);
  }

  return {
    open, button, icon, render, wrapLines, DISPLAY, TEXT, unavailable: (kind, opts = {}) => SUBJECTS[kind].unavailable(opts), FORMATS, THEMES,
    /** The name you put on your cards, or ''. */
    name: () => String(prefs.name || '').trim(),
  };
})();
