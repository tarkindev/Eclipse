'use strict';

// The Windows app's sign-in to Eclipse's site. Signing in opens the site in
// the browser; when Discord or Google has said who it is, the site sends the
// browser back to this computer (signin.js) with a code only this app can
// trade for its token. Windows keeps the token encrypted for this user.
//
// Where the site is: "site" in src/site.json (it travels with the app's code,
// so an update can set it), or ECLIPSE_SITE when working on it. With neither
// there are no accounts in this app.

const crypto = require('node:crypto');
const signIn = require('./signin');
let fromFile = '';
try { fromFile = String(require('../site.json').site || ''); } catch { /* no file: no site */ }

const SITE = String(process.env.ECLIPSE_SITE || fromFile || '').replace(/\/+$/, '');
const SECRET = 'account';

const WORDS = {
  done: ['Signed in', 'You can close this tab and go back to Eclipse.'],
  failed: ['Not signed in', 'Eclipse wasn’t signed in. You can close this tab and go back to it.'],
  timedOut: 'The sign-in timed out. Try again.',
  error: (why) => Object.assign(new Error('The sign-in didn’t go through. Try again.'), { code: why || 'failed' }),
};

function desktopAccount({ secrets, openExternal }) {
  let token = null;
  const held = () => { if (token === null) token = secrets.read(SECRET) || ''; return token; };
  return {
    site: SITE,
    has: () => Boolean(held()),
    fetch: (path, init = {}) => fetch(SITE + path, {
      ...init,
      headers: { ...(init.headers || {}), ...(held() ? { Authorization: `Bearer ${held()}` } : {}) },
      signal: AbortSignal.timeout(30_000),
    }),
    async begin(way) {
      if (!secrets.available()) throw new Error('Windows can’t keep a sign-in safe on this computer, so Eclipse can’t sign in here.');
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const state = crypto.randomBytes(16).toString('base64url');
      signIn.cancel(); // a sign-in left unfinished gives way to this one
      const code = await signIn.waitForCode(`${SITE}/api/auth/start?${new URLSearchParams({ provider: way, app: signIn.REDIRECT_URI, challenge, state })}`, state, openExternal, WORDS);
      const res = await fetch(`${SITE}/api/auth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier }), signal: AbortSignal.timeout(30_000) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.token) throw new Error(body.error || 'The sign-in didn’t go through. Try again.');
      secrets.write(SECRET, body.token);
      token = body.token;
    },
    end() {
      token = '';
      secrets.remove(SECRET);
    },
    arrived: '',
    invite: '',
  };
}

module.exports = { desktopAccount };
