'use strict';

// The app's icon at the sizes a browser and a phone's home screen ask for,
// made from assets/eclipse-icon.png when the web app is built. The icon is
// drawn to the edges with the mark well inside, so the same picture serves a
// round or a squircle home-screen icon ("maskable") as well as a square one.
// PNG reading and writing are done here, with nothing but zlib, since this is
// the only place the project resizes a picture outside a window.

const fs = require('node:fs');
const zlib = require('node:zlib');

/** A PNG file as { width, height, channels, data } (8 bits a channel, not interlaced: what the icon is). */
function read(file) {
  const png = fs.readFileSync(file);
  let at = 8; let head = null; const parts = [];
  while (at < png.length) {
    const size = png.readUInt32BE(at); const type = png.toString('latin1', at + 4, at + 8);
    if (type === 'IHDR') head = { width: png.readUInt32BE(at + 8), height: png.readUInt32BE(at + 12), depth: png[at + 16], color: png[at + 17], interlace: png[at + 20] };
    if (type === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + size));
    at += 12 + size;
  }
  const channels = head && { 2: 3, 6: 4 }[head.color];
  if (!head || head.depth !== 8 || !channels || head.interlace) throw new Error(`${file}: expected an 8-bit RGB or RGBA PNG, not interlaced`);
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const { width, height } = head; const row = width * channels;
  const data = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const v = raw[y * (row + 1) + 1 + x];
      const a = x >= channels ? data[y * row + x - channels] : 0;
      const b = y ? data[(y - 1) * row + x] : 0;
      const c = y && x >= channels ? data[(y - 1) * row + x - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      data[y * row + x] = (v + add) & 255;
    }
  }
  return { width, height, channels, data };
}

/** The picture at `size` pixels square, each new pixel the average of the old ones under it. Without transparency. */
function shrink(img, size) {
  const out = Buffer.alloc(size * size * 3);
  const step = img.width / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0]; let weight = 0;
      const x0 = x * step; const x1 = x0 + step; const y0 = y * step; const y1 = y0 + step;
      for (let sy = Math.floor(y0); sy < Math.min(img.height, Math.ceil(y1)); sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        for (let sx = Math.floor(x0); sx < Math.min(img.width, Math.ceil(x1)); sx++) {
          const w = wy * (Math.min(sx + 1, x1) - Math.max(sx, x0));
          const i = (sy * img.width + sx) * img.channels;
          const alpha = img.channels === 4 ? img.data[i + 3] / 255 : 1; // over black
          for (let c = 0; c < 3; c++) sum[c] += img.data[i + c] * alpha * w;
          weight += w;
        }
      }
      for (let c = 0; c < 3; c++) out[(y * size + x) * 3 + c] = Math.round(sum[c] / weight);
    }
  }
  return out;
}

const CRC = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0); out.write(type, 4, 'latin1'); body.copy(out, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + body.length; i++) crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 8 + body.length);
  return out;
}

/** RGB pixels as a PNG file. */
function write(file, rgb, size) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) rgb.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3);
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}

/** Write `<prefix><size>.png` for each size. */
function icons(source, prefix, sizes) {
  const img = read(source);
  if (img.width !== img.height) throw new Error(`${source}: the icon should be square`);
  for (const size of sizes) write(`${prefix}${size}.png`, shrink(img, size), size);
}

module.exports = { icons };
