'use strict';

// Between the window's scripts and the shared code, in one page. In the
// Windows app they are two processes and everything passed between them is
// copied; here it's copied the same way, so neither side can change the
// other's objects. Covers saved on this device are known to the shared code
// as eclipse-cover://local/<name>, which a browser can't load, so on the way
// to the page each becomes an address the page can show, and on the way back
// it becomes its name again.

const core = require('../src/core/app');
const covers = require('../src/core/covers');

const COVER = 'eclipse-cover://';
const shown = new Map(); // eclipse-cover address -> the page's address for it
const named = new Map(); // and back

function toPageUrl(s) {
  if (!s.startsWith(COVER)) return s;
  if (shown.has(s)) return shown.get(s);
  const file = covers.readLocal(s);
  if (!file) return waiting(s);
  const url = URL.createObjectURL(new Blob([file.data], { type: file.type }));
  shown.set(s, url);
  named.set(url, s);
  return url;
}

/**
 * A cover whose picture isn't on this device yet (sync brings an album before
 * its picture): an empty picture that still names the cover, so it comes back
 * as the same cover if the page saves the album meanwhile.
 */
function waiting(s) {
  const url = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' id='${encodeURIComponent(s.slice(COVER.length))}'/%3E`;
  named.set(url, s);
  return url;
}

const fromPageUrl = (s) => ((s.startsWith('blob:') || s.startsWith('data:image/svg+xml,')) && named.get(s)) || s;

/** A copy of anything that can cross between the two, with every string passed through `text`. */
function copy(value, text) {
  if (typeof value === 'string') return text(value);
  if (value === null || typeof value !== 'object') return typeof value === 'function' ? undefined : value;
  if (value instanceof Uint8Array) return new Uint8Array(value);
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Blob) return value;
  if (Array.isArray(value)) return value.map((v) => copy(v, text));
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [copy(k, text), copy(v, text)]));
  if (value instanceof Set) return new Set([...value].map((v) => copy(v, text)));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== 'function') out[k] = copy(v, text);
  }
  return out;
}

const toPage = (value) => copy(value, toPageUrl);
const fromPage = (value) => copy(value, fromPageUrl);

// ---------------------------------------------------------------------------
let ready = new Promise(() => {}); // set by start(): nothing is answered before Eclipse's data is read
const listeners = new Map(); // channel -> Set of (event, payload) listeners

/** What the window's `eclipse.*` calls come down to. */
async function invoke(channel, ...args) {
  await ready;
  return toPage(await core.invoke(channel, ...fromPage(args)));
}

function on(channel, listener) {
  if (!listeners.has(channel)) listeners.set(channel, new Set());
  listeners.get(channel).add(listener);
}

function off(channel, listener) {
  const set = listeners.get(channel);
  if (set) set.delete(listener);
}

/** News for the window: library changes, what's playing, and so on. */
function send(channel, payload) {
  const set = listeners.get(channel);
  if (!set || !set.size) return;
  for (const listener of [...set]) {
    try { listener(null, toPage(payload)); } catch (err) { console.error(err); }
  }
}

module.exports = { invoke, on, off, send, start(whenReady) { ready = whenReady; } };
