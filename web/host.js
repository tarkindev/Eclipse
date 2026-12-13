'use strict';

// The browser's side of src/core/host.js. Eclipse's data lives in the
// browser's own database (IndexedDB) on this device: everything is read into
// memory when the page opens, so the shared code gets its answers at once, and
// every change is written back behind it. The user's music files are copied
// into the same database when the library remembers them, since a page can't
// go back to a file on disk later.

const { sha256 } = require('./sha256');

const DB_NAME = 'eclipse';
const DATA = 'data';   // name -> text or bytes
const FILES = 'files'; // kept file reference -> the file

let db = null;
const mem = new Map();  // Eclipse's own data, by name
const kept = new Map(); // copies of the user's music files, by reference
let writing = Promise.resolve();
let onFull = () => {}; // told when a music file's copy couldn't be kept

const text = new TextDecoder();
const request = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(DATA)) r.result.createObjectStore(DATA);
      if (!r.result.objectStoreNames.contains(FILES)) r.result.createObjectStore(FILES);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('Eclipse’s data is in use by another tab.'));
  });
}

function everything(store) {
  return new Promise((resolve, reject) => {
    const out = [];
    const r = db.transaction(store).objectStore(store).openCursor();
    r.onsuccess = () => { const c = r.result; if (!c) { resolve(out); return; } out.push([c.key, c.value]); c.continue(); };
    r.onerror = () => reject(r.error);
  });
}

/** Write behind: changes go to the database in the order they were made. */
function persist(store, key, value) {
  writing = writing.then(() => {
    const os = db.transaction(store, 'readwrite').objectStore(store);
    return request(value === undefined ? os.delete(key) : os.put(value, key));
  }).catch((err) => {
    console.error(`[eclipse] couldn’t save ${key}: ${err && err.message}`);
    if (store === FILES && value !== undefined) onFull(key);
  });
  return writing;
}

/** Open the database and read Eclipse's data into memory. Ask the browser not to clear it. */
async function load() {
  db = await openDb();
  for (const [name, value] of await everything(DATA)) mem.set(name, value);
  for (const [ref, blob] of await everything(FILES)) kept.set(ref, blob);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

const data = {
  read(name) {
    const v = mem.get(name);
    return v == null ? null : typeof v === 'string' ? v : text.decode(v);
  },
  write(name, value) { mem.set(name, String(value)); persist(DATA, name, String(value)); },
  append(name, value) { data.write(name, (data.read(name) || '') + value); },
  remove(name) { mem.delete(name); persist(DATA, name, undefined); },
  readBytes(name) {
    const v = mem.get(name);
    return v == null ? null : Buffer.from(typeof v === 'string' ? new TextEncoder().encode(v) : v);
  },
  writeBytes(name, buf) { const bytes = Uint8Array.from(buf); mem.set(name, bytes); persist(DATA, name, bytes); },
  has: (name) => mem.has(name),
  list(folder) {
    const prefix = `${folder}/`;
    return [...mem.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map((k) => k.slice(prefix.length));
  },
  keepAside(name) {
    const aside = `${name}.broken-${Date.now()}`;
    const v = mem.get(name);
    if (v != null) { mem.set(aside, v); persist(DATA, aside, v); data.remove(name); }
    return aside;
  },
  where: () => '',
};

// ---------------------------------------------------------------------------
// The user's files. A chosen or dropped file is known as pick:<n>/<path> while
// the page is open; once the library remembers it, its copy is kept:<id>/<name>.
// ---------------------------------------------------------------------------
const KEPT = /^kept:[0-9a-f]{16}\/[^/]{1,240}$/;
const nodes = new Map();  // pick reference -> { kind: 'file', blob } | { kind: 'folder', names, entry? }
const keptOf = new Map(); // pick reference -> its kept copy's reference
let picks = 0;

const baseName = (ref) => String(ref).slice(String(ref).lastIndexOf('/') + 1);
const folderOf = (ref) => { const s = String(ref); const i = s.lastIndexOf('/'); return i === -1 ? '' : s.slice(0, i); };

function addFile(ref, blob) {
  nodes.set(ref, { kind: 'file', blob });
  // Every folder above it knows it's there.
  for (let child = ref, parent = folderOf(ref); parent.includes('/'); child = parent, parent = folderOf(parent)) {
    if (!nodes.has(parent)) nodes.set(parent, { kind: 'folder', names: new Set() });
    nodes.get(parent).names.add(baseName(child));
  }
}

/** A place for one batch of chosen or dropped files: files of one batch count as being in one folder. */
const newRoot = () => `pick:${++picks}`;

/** Files the user chose or dropped, as references: each file on its own, or a chosen folder as one. */
function take(files, root = newRoot()) {
  const out = new Set();
  for (const f of files) {
    const rel = (f.webkitRelativePath || f.name).replace(/^\/+/, '');
    addFile(`${root}/${rel}`, f);
    out.add(`${root}/${rel.split('/')[0]}`);
  }
  return [...out];
}

/** A dropped folder, read only when it's looked into. */
function takeFolder(entry, root = newRoot()) {
  const ref = `${root}/${entry.name}`;
  nodes.set(ref, { kind: 'folder', names: null, entry });
  return ref;
}

async function readFolder(ref, node) {
  if (node.names) return;
  const names = new Set();
  const reader = node.entry.createReader();
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    for (const e of batch) {
      names.add(e.name);
      if (e.isDirectory) nodes.set(`${ref}/${e.name}`, { kind: 'folder', names: null, entry: e });
      else nodes.set(`${ref}/${e.name}`, { kind: 'file', blob: await new Promise((resolve, reject) => e.file(resolve, reject)) });
    }
  }
  node.names = names;
}

function blobOf(ref) {
  const blob = kept.get(ref) || (nodes.get(ref) && nodes.get(ref).blob);
  if (!blob) throw new Error('That file isn’t on this device any more.');
  return blob;
}

const files = {
  /** The reference the library keeps: the file's copy on this device, made the first time it's asked for. */
  clean(ref) {
    const s = typeof ref === 'string' ? ref : '';
    if (KEPT.test(s)) return s;
    const node = nodes.get(s);
    if (!node || node.kind !== 'file' || !node.blob) return '';
    if (!keptOf.has(s)) {
      const id = Buffer.from(crypto.getRandomValues(new Uint8Array(8))).toString('hex');
      const copy = `kept:${id}/${baseName(s).slice(0, 240)}`;
      keptOf.set(s, copy);
      kept.set(copy, node.blob);
      persist(FILES, copy, node.blob);
    }
    return keptOf.get(s);
  },
  resolve: (ref) => String(ref),
  join: (folder, name) => `${folder}/${name}`,
  name: baseName,
  folder: folderOf,
  async kind(ref) {
    if (kept.has(ref)) return 'file';
    const node = nodes.get(ref);
    return node ? node.kind : '';
  },
  async list(ref) {
    const node = nodes.get(ref);
    if (!node || node.kind !== 'folder') throw new Error('Not a folder');
    await readFolder(ref, node);
    return [...node.names];
  },
  size: async (ref) => blobOf(ref).size,
  text: async (ref) => blobOf(ref).text(),
  async open(ref) {
    const blob = blobOf(ref);
    return {
      size: blob.size,
      read: async (pos, len) => Buffer.from(await blob.slice(pos, pos + Math.max(0, len)).arrayBuffer()),
      close: async () => {},
    };
  },
};

/** Drop the kept copies the library no longer uses. */
function sweepKept(inUse) {
  for (const ref of [...kept.keys()]) {
    if (inUse.has(ref) || [...keptOf.values()].includes(ref)) continue;
    kept.delete(ref);
    persist(FILES, ref, undefined);
  }
}

// ---------------------------------------------------------------------------
// Choosing and saving files
// ---------------------------------------------------------------------------
function pick({ folder = false, multiple = false, filters } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    if (folder) input.webkitdirectory = true;
    else {
      input.multiple = multiple;
      const kinds = (filters || []).flatMap((f) => f.extensions || []);
      if (kinds.length && !kinds.includes('*')) input.accept = kinds.map((x) => `.${x}`).join(',');
    }
    let done = false;
    const finish = (refs) => { if (done) return; done = true; input.remove(); resolve(refs); };
    input.addEventListener('change', () => finish(input.files && input.files.length ? take([...input.files]) : null));
    input.addEventListener('cancel', () => finish(null));
    document.body.append(input);
    input.click();
  });
}

async function save({ name, data: content }) {
  const body = typeof content === 'function' ? content() : content;
  const type = /\.png$/i.test(name) ? 'image/png' : /\.json$/i.test(name) ? 'application/json' : 'application/octet-stream';
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { ok: true, path: name };
}

/** A picture as a JPEG at most `side` pixels wide or tall, or null when it isn't one. */
async function jpeg(buf, side, quality) {
  try {
    const img = await createImageBitmap(new Blob([buf]));
    const scale = Math.min(1, side / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality / 100));
    return blob ? Buffer.from(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Open a link in a new tab. A spotify: link becomes its page on open.spotify.com, which opens the app where there is one. */
async function openExternal(url) {
  let target = String(url);
  const m = /^spotify:(album|track|artist|search):(.+)$/.exec(target);
  if (m) target = `https://open.spotify.com/${m[1]}/${m[2]}`;
  if (!/^https:\/\//.test(target)) throw new Error('nothing here opens that');
  const tab = window.open(target, '_blank');
  if (tab) { try { tab.opener = null; } catch { /* already on its way */ } return; }
  held(target);
}

/**
 * A browser only opens a new tab right after a click, and finding where an
 * album is can take longer than it allows. When the tab is held back, a
 * notice with the link takes its place: clicking that always works.
 */
function held(target) {
  for (const old of document.querySelectorAll('.web-held')) old.remove();
  const site = new URL(target).hostname.replace(/^(www|open)\./, '');
  const link = document.createElement('a');
  link.href = target;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = `Open ${site}`;
  const el = document.createElement('p');
  el.className = 'web-held';
  el.setAttribute('role', 'status');
  el.append('Your browser held the new tab back. ', link);
  const gone = () => el.remove();
  link.addEventListener('click', () => setTimeout(gone, 0));
  document.body.append(el);
  setTimeout(gone, 30_000);
}

const SECRET = 'eclipse.secret.';
const secrets = {
  available: () => true,
  read(name) { try { return localStorage.getItem(SECRET + name) || ''; } catch { return ''; } },
  write(name, value) { localStorage.setItem(SECRET + name, value); },
  remove(name) { localStorage.removeItem(SECRET + name); },
};

// Keys the Windows app reads from config.local.json. Here they're typed into
// Eclipse and kept in this browser.
const CONFIG = 'eclipse.config';
function savedConfig() {
  try { const c = JSON.parse(localStorage.getItem(CONFIG) || '{}'); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
}
function setConfig(changes) {
  localStorage.setItem(CONFIG, JSON.stringify({ ...savedConfig(), ...changes }));
}

/** Nothing here can see what other players are playing (yet): always empty. */
function quietMedia() {
  return {
    state: { status: 'empty' }, artwork: { trackKey: null, dataUrl: '' }, hasPolled: true, polledAt: 0,
    command: async () => ({ ok: false, error: 'Nothing is playing.' }),
    setPlaying: async () => false,
    on() {},
  };
}

function webHost(extra) {
  return {
    platform: 'web',
    capture: false,
    data,
    files,
    random: (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))),
    sha256: (content) => Buffer.from(sha256(typeof content === 'string' ? new TextEncoder().encode(content) : content)),
    image: { jpeg },
    secrets,
    signIn: extra.signIn,
    account: extra.account,
    openExternal,
    pick,
    save,
    config() {
      const c = savedConfig();
      return { found: false, error: null, config: { lastfm: { apiKey: String(c.lastfmKey || ''), username: String(c.lastfmUser || '') }, discord: { clientId: '' }, spotify: { clientId: '' }, shortcuts: {} } };
    },
    info: () => ({ configFile: '', shortcuts: [] }),
    audioUrl: extra.audioUrl,
    media: quietMedia(),
    send: extra.send,
  };
}

module.exports = { webHost, load, take, takeFolder, newRoot, sweepKept, blobOf, setConfig, saved: () => writing, whenFull(fn) { onFull = fn; } };
