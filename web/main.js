'use strict';

/* global ECLIPSE_VERSION */

// The web app's start, the browser's counterpart of src/main/main.js. One
// page holds everything: this fills in the host for the shared code
// (src/core), answers the few things only each app can, and gives the window
// the same `eclipse` object the Windows app's preload does. The window's own
// scripts (src/renderer) load after this file and run unchanged.

const blood = require('../src/core/blood');
const host = require('../src/core/host');
const core = require('../src/core/app');
const bridge = require('./bridge');
const { webHost, load, sweepKept, blobOf, setConfig, saved, whenFull } = require('./host');
const { Embeds, listening } = require('./embeds');
const signIn = require('./signin');
const { webAccount } = require('./account');
const offline = require('./offline');
const { captureSlide, cardReady } = require('./slides');

const LOCK = 'eclipse-data';

/** A notice over the whole page, for when Eclipse can't start here. */
function notice(title, text) {
  const show = () => {
    const el = document.createElement('div');
    el.className = 'web-notice';
    el.setAttribute('role', 'alert');
    const h = document.createElement('h1');
    h.textContent = title;
    const p = document.createElement('p');
    p.textContent = text;
    el.append(h, p);
    document.body.append(el);
  };
  if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
}

/** Eclipse's rules (the blood folder), which everything else asks. */
async function rules() {
  const got = await window.fetch('eclipse.wasm');
  if (!got.ok) throw new Error(`eclipse.wasm: ${got.status}`);
  blood.start(await WebAssembly.compile(await got.arrayBuffer()));
}

/**
 * Eclipse's data is read into memory, so two tabs would each save over the
 * other. Only one tab has it at a time; another waits and starts when it's free.
 */
function holdData() {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
      resolve(Boolean(lock));
      return lock ? new Promise(() => {}) : undefined; // kept for as long as the page lives
    }).catch(() => resolve(true));
  });
}

// ---------------------------------------------------------------------------
// Music files the library remembers play from their copies on this device.
// ---------------------------------------------------------------------------
const audioUrls = new Map(); // kept file -> an address the page's audio player can open

function audioUrl(albumId, trackIndex) {
  const a = core.store.data.albums[String(albumId)];
  const t = a ? a.tracks[Number(trackIndex)] : null;
  const src = t ? core.store.sourceOf(a, t) : null;
  if (!src || src.kind !== 'file') return '';
  if (!audioUrls.has(src.file)) {
    try { audioUrls.set(src.file, URL.createObjectURL(blobOf(src.file))); } catch { return ''; }
  }
  return audioUrls.get(src.file);
}

function filesInUse() {
  const inUse = new Set();
  for (const a of Object.values(core.store.data.albums)) for (const file of Object.values(a.files || {})) inUse.add(file);
  return inUse;
}

// ---------------------------------------------------------------------------
// What the window asks for that each app answers in its own way.
// ---------------------------------------------------------------------------
function registerWeb() {
  const embeds = new Embeds((state) => bridge.send('playback:embed-state', state));
  core.handle('playback:embed', (action, value) => embeds.command(String(action || ''), Number(value) || 0));
  // The embedded YouTube player only takes messages from a page it was told about.
  const resolve = (id) => core.invoke('playback:resolve', id);
  core.handle('playback:resolve-web', async (id) => {
    const res = await resolve(id);
    if (res && res.ok) for (const t of res.tracks) if (t.src) t.src = listening(t.src);
    return res;
  });

  core.handle('wrapped:capture', (year, scene) => captureSlide(Number(year), String(scene || '')));
  core.handle('wrapped:card-ready', (ok) => cardReady(ok));
  core.handle('flight:code', async () => { const got = await window.fetch('flight.wasm'); if (!got.ok) throw new Error(`flight.wasm: ${got.status}`); return got.arrayBuffer(); });
  core.handle('wrapped:chrome', () => false); // no window buttons to recolor

  // The site is the newest version. Where the app is kept on the device (web/offline.js), a newer one arrives by itself and the page loads again as it.
  core.handle('updates:get', version);
  core.handle('updates:check', version);
  core.handle('updates:restart', async () => { if (!(await offline.apply(save))) location.reload(); return true; });

  // A page can't reach the Discord app on this device: the status is the Windows app's.
  const noDiscord = () => ({ prefs: core.prefs.get('discord'), status: { state: 'off' }, ready: false, app: { source: '', clientId: '' }, hasDefault: false });
  core.handle('discord:get', noDiscord);
  core.handle('discord:set', noDiscord);
  core.handle('discord:client-id', () => ({ ok: false, error: 'The Discord status is part of the Windows app.' }));
  core.handle('discord:view', () => ({ ok: true }));

  // The Last.fm API key, which the Windows app reads from config.local.json.
  core.handle('settings:lastfm-key', (key) => {
    const k = String(key || '').trim();
    if (k && !/^[0-9a-f]{32}$/i.test(k)) return { ok: false, error: 'A Last.fm API key is 32 letters and digits.' };
    setConfig({ lastfmKey: k });
    return { ok: true };
  });
}

const version = () => ({ state: offline.newer() ? 'ready' : 'web', current: ECLIPSE_VERSION, version: '', available: false });

let started = false; // the library is loaded

/** Everything written down, before the page goes away on purpose. */
async function save() {
  if (started) core.store.flush();
  await saved();
}

/** Nothing going on that loading the page again would interrupt. */
function idle() {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
  const playing = [...document.querySelectorAll('audio')].some((a) => !a.paused) || document.querySelector('.embed iframe, .wrapped-overlay, .lyrics:not([hidden]), .voyage:not([hidden])');
  return !typing && !playing && !document.querySelector('dialog[open], .drawer.is-open');
}

async function boot() {
  // The app is kept on this device to open offline. When a newer version has arrived, the page loads again as it
  // if nothing is going on; otherwise the title bar says so, and it happens when Eclipse is next come back to.
  offline.start(() => { if (idle()) offline.apply(save); else bridge.send('updates:status', version()); })
    .catch((err) => console.error('[eclipse] the app couldn’t be kept on this device', err));

  if (!(await holdData())) {
    notice('Eclipse is open in another tab', 'Your library can only be open in one tab at a time. Close the other one and this one starts.');
    navigator.locks.request(LOCK, () => { location.reload(); return new Promise(() => {}); });
    return new Promise(() => {});
  }
  await Promise.all([load(), rules()]);
  Object.assign(host, webHost({
    send: bridge.send,
    audioUrl,
    signIn: { redirectUri: signIn.REDIRECT_URI, waitForCode: (url, state) => signIn.waitForCode(url, state), cancel: () => signIn.cancel() },
    account: webAccount(save),
  }));
  whenFull((ref) => {
    if (typeof window.toast === 'function') window.toast(`This device is out of room for music files. ${host.files.name(ref)} plays until Eclipse is closed, then needs adding again.`);
  });
  core.init();
  started = true;
  sweepKept(filesInUse());
  registerWeb();
  // The library removed from this device takes the music files copied into the browser with it.
  core.hooks.wiped = () => { for (const url of audioUrls.values()) URL.revokeObjectURL(url); audioUrls.clear(); sweepKept(new Set()); };
  core.start();

  // Nothing says when a page is about to go away for good, so save whenever it's put aside.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { core.store.flush(); if (core.sync.owner) core.sync.save(); core.watch(false); return; }
    core.sync.touch(); // what other devices changed meanwhile
    core.watch(true);
    // Come back to: a newer version takes over if that interrupts nothing, and the site is asked for one now and then.
    if (offline.newer() && idle()) offline.apply(save); else offline.look();
  });
  window.addEventListener('pagehide', () => { core.stop(); });
  window.addEventListener('online', () => { core.account.again().catch(() => {}); });
  // Brought back after being put away whole: start afresh rather than carry on half stopped.
  window.addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });
}

const ready = boot();
ready.catch((err) => {
  console.error('[eclipse] couldn’t start', err);
  notice('Eclipse couldn’t start', 'This browser wouldn’t open Eclipse’s storage. A private window, or a browser set to keep nothing, can cause that. Open Eclipse in a normal window.');
});
bridge.start(ready);

// The same `eclipse` object the Windows app's window gets, from the same file.
require('../src/preload.js');
Object.assign(window.eclipse, { platform: 'web' });
window.eclipse.playback.resolve = (id) => bridge.invoke('playback:resolve-web', String(id || ''));
window.eclipse.settings.setLastfmKey = (key) => bridge.invoke('settings:lastfm-key', String(key || ''));
// For checks from the console and from tests: when everything is saved.
window.eclipse.saved = () => ready.then(() => { core.store.flush(); return saved(); });
