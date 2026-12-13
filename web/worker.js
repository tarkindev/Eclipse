'use strict';

/* global FILES, VERSION */

// The web app's service worker: it keeps the app itself on the device, so
// Eclipse opens with no connection, from the home screen like any other app.
// web/build.js puts this file at the site's root as sw.js, with two lines in
// front of it: FILES, every file of the app, and VERSION, which changes when
// any of them does.
//
// A new version downloads beside the one in use, then takes its place. A page
// that's open carries on as it is and loads again as the new version when
// that interrupts nothing (web/offline.js).
//
// Your library isn't here: it lives in the page's own storage (web/host.js).
// Covers from other sites are kept as they are seen, where their site allows
// a page to keep them, so a library has its covers offline too.

const APP = `eclipse-app-${VERSION}`;
const COVERS = 'eclipse-covers';
const COVERS_KEPT = 1200;

/** Every file of the app, into this version's copy; all of them, or the install fails and is tried again later. */
async function fill() {
  const cache = await caches.open(APP);
  await Promise.all(FILES.map(async (f) => {
    // Straight from the site, past the browser's own cache, so the copy is all one version.
    const got = await fetch(new Request(f, { cache: 'reload' }));
    if (!got.ok) throw new Error(`${f}: ${got.status}`);
    // Some sites (Cloudflare's) send index.html on to the folder's address, and a
    // browser won't open a page from an answer that was sent on: keep a plain copy.
    await cache.put(f, got.redirected ? new Response(await got.blob(), { status: got.status, headers: got.headers }) : got);
  }));
}

self.addEventListener('install', (e) => {
  e.waitUntil(fill().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('eclipse-app-') && name !== APP) await caches.delete(name);
    await self.clients.claim();
  })());
});

/** The app's own file, from the copy on the device. */
async function own(name, request) {
  const hit = await (await caches.open(APP)).match(name);
  return hit || fetch(request);
}

// Sites that have refused to let a page keep their pictures: not asked that way again while this worker lives.
const closed = new Set();

/** A cover from another site: the kept copy if there is one, else fetched, and kept if its site allows. */
async function cover(request) {
  const cache = await caches.open(COVERS);
  const hit = await cache.match(request.url);
  if (hit) return hit;
  const host = new URL(request.url).host;
  if (!closed.has(host)) {
    try {
      const got = await fetch(request.url, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (got.ok && /^image\//.test(got.headers.get('content-type') || '')) {
        cache.put(request.url, got.clone()).then(() => trim(cache)).catch(() => {}); // out of room: it just isn't kept
      }
      return got;
    } catch {
      if (self.navigator.onLine !== false) closed.add(host);
    }
  }
  return fetch(request);
}

/** Past the limit, the covers kept longest ago go. */
async function trim(cache) {
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - COVERS_KEPT))) await cache.delete(key);
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (FILES.includes(name)) e.respondWith(own(name, request)); // the proxy, and anything else, goes to the site
  } else if (request.destination === 'image' && url.protocol === 'https:') {
    e.respondWith(cover(request));
  }
});
