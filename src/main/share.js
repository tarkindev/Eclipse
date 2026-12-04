'use strict';

// Share cards are drawn on a canvas in the window. What touches the network
// or the disk happens here:
//   - artwork is fetched in the main process and handed over as a data: URL, so
//     the card canvas is never tainted by a cross-origin image and can always
//     be exported (the window's CSP also blocks fetches from the page);
//   - finished PNGs are saved where the user picks.
// Copying happens in the window (navigator.clipboard): in Electron 45 on
// Windows, clipboard.write() from this process resolves without storing
// image/png, so a main-process copy would silently do nothing.

const fs = require('node:fs');
const { dialog } = require('electron');
const { largerVersions } = require('./covers');

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_PNG_BYTES = 40 * 1024 * 1024;
const CACHE_LIMIT = 80;
const USER_AGENT = 'Eclipse/0.2.0 (desktop music rating app)';

const cache = new Map(); // url -> data: URL

async function fetchOne(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'image/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  // Redirects must stay on https.
  if (!res.url.startsWith('https:')) throw new Error('Insecure redirect');
  const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) throw new Error(`Not an image (${type || 'unknown type'})`);
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_IMAGE_BYTES) throw new Error('Image too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('Image too large');
  return `data:${type};base64,${buf.toString('base64')}`;
}

/** Artwork as a data: URL, or { ok: false } when it can't be fetched. */
async function fetchImage(rawUrl) {
  let url;
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:') return { ok: false, error: 'Only https images are used' };
    url = u.toString();
  } catch {
    return { ok: false, error: 'Not a valid image URL' };
  }
  if (cache.has(url)) return { ok: true, dataUrl: cache.get(url) };
  let lastError = null;
  // Larger artwork for cards: the library keeps a grid-sized version.
  for (const candidate of largerVersions(url)) {
    try {
      const dataUrl = await fetchOne(candidate);
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
      cache.set(url, dataUrl);
      return { ok: true, dataUrl };
    } catch (err) {
      lastError = err;
    }
  }
  return { ok: false, error: lastError ? lastError.message : 'Image unavailable' };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The bytes of a PNG data: URL from the card canvas. Rejects anything else. */
function pngFrom(dataUrl) {
  const s = String(dataUrl || '');
  const prefix = 'data:image/png;base64,';
  if (!s.startsWith(prefix)) throw new Error('Expected a PNG image');
  const buf = Buffer.from(s.slice(prefix.length), 'base64');
  if (!buf.length || buf.length > MAX_PNG_BYTES) throw new Error('Image is empty or too large');
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Expected a PNG image');
  return buf;
}

function safeFileName(name) {
  const base = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${base || 'eclipse-card'}.png`;
}

async function savePng(win, dataUrl, name) {
  const buf = pngFrom(dataUrl);
  const res = await dialog.showSaveDialog(win, {
    title: 'Save share card',
    defaultPath: safeFileName(name),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  fs.writeFileSync(res.filePath, buf);
  return { ok: true, path: res.filePath };
}

module.exports = { fetchImage, savePng, safeFileName, pngFrom };
