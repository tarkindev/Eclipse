'use strict';

/* global ECLIPSE_WORKER */

// The app kept on the device (see web/worker.js), and moving to a newer
// version of it. A newer version downloads in the background and replaces the
// copy on the device by itself; the page that's open is then a version behind
// until it loads again. It does that at a moment that interrupts nothing (see
// idle() in web/main.js), or when asked to from the notice in the title bar.
//
// (Holding the newer version back until the page asks for it would be tidier,
// but a browser can take a long while to hand over once asked, and Eclipse
// would have to sit waiting for it at start-up.)

let registration = null;
let behind = false; // the copy on the device is newer than the page that's running
let lastLook = Date.now();

/** A newer version is on the device; this page is the one before it. */
const newer = () => behind;

/** Start keeping the app on the device. `whenNewer` is called once a newer version has taken the old one's place. */
async function start(whenNewer) {
  if (!ECLIPSE_WORKER || !('serviceWorker' in navigator)) return;
  // On a first visit the worker takes charge of the page too, and that isn't an update.
  let kept = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (kept) { behind = true; whenNewer(); }
    kept = true;
  });
  registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
}

/** Load the page again, as the newer version. `before` saves what needs saving first. */
async function apply(before) {
  if (!behind) return false;
  if (before) await before();
  location.reload();
  return true;
}

/** Ask the site whether there's a newer version, at most once an hour: an app left open on a phone never loads its page again by itself. */
function look() {
  if (!registration || Date.now() - lastLook < 3600e3) return;
  lastLook = Date.now();
  registration.update().catch(() => {}); // offline: next time
}

module.exports = { start, apply, look, newer };
