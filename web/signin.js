'use strict';

// Coming back from a sign-in page, in a browser: the sign-in opens in a small
// window, the service sends that window to Eclipse's own callback page, and
// the callback page hands the answer to this one and closes. Used for Spotify
// sync, whose app lists the callback page as a redirect URI.

const REDIRECT_URI = `${location.origin}/callback.html`;
const CHANNEL = 'eclipse-signin';
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

let pending = null; // gives up on the sign-in under way

function cancel() {
  const stop = pending;
  pending = null;
  if (stop) stop(new Error('Sign-in canceled.'));
}

/** Open the sign-in page `authUrl` and wait for it to come back to the callback page with a code. */
function waitForCode(authUrl, stateParam) {
  cancel();
  return new Promise((resolve, reject) => {
    const popup = window.open(authUrl, 'eclipse-signin', 'popup,width=520,height=780');
    if (!popup) { reject(new Error('Your browser stopped the sign-in window from opening. Allow pop-ups for Eclipse, then try again.')); return; }
    const channel = new BroadcastChannel(CHANNEL);
    let timeout = null;
    const finish = (err, code) => {
      clearTimeout(timeout);
      channel.close();
      if (pending === stop) pending = null;
      if (err) reject(err); else resolve(code);
    };
    const stop = (err) => { try { popup.close(); } catch { /* already closed */ } finish(err); };
    channel.onmessage = (e) => {
      const q = new URLSearchParams(String(e.data || ''));
      // Not this sign-in's answer: an old window, or a page that isn't Eclipse's.
      if (q.get('state') !== stateParam) return;
      const err = q.get('error');
      const code = q.get('code');
      if (err || !code) finish(new Error(err === 'access_denied' ? 'Spotify wasn’t connected: access was declined.' : `Spotify sign-in failed (${err || 'no code'}).`));
      else finish(null, code);
    };
    timeout = setTimeout(() => stop(new Error('The Spotify sign-in timed out. Try again.')), SIGN_IN_TIMEOUT_MS);
    pending = stop;
  });
}

module.exports = { REDIRECT_URI, waitForCode, cancel };
