'use strict';

// Coming back from a sign-in page: the service sends the browser to an address
// on this computer, where a web server that lives only for the sign-in is
// waiting for it. Used for Spotify sync, whose app lists this address as its
// redirect URI, and for signing in to your Eclipse account (account.js).

const http = require('node:http');

const PORT = 43827;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

/** What a sign-in says, in the browser tab and in Eclipse. These are Spotify's; another sign-in passes its own. */
const SPOTIFY = {
  done: ['Spotify connected', 'You can close this tab and go back to Eclipse.'],
  failed: ['Not connected', 'Spotify wasn’t connected. You can close this tab.'],
  timedOut: 'The Spotify sign-in timed out. Try again.',
  error: (why) => new Error(why === 'access_denied' ? 'Spotify wasn’t connected: access was declined.' : `Spotify sign-in failed (${why || 'no code'}).`),
};

let pending = null; // { server, reject }

function cancel() {
  const s = pending;
  pending = null;
  if (!s) return;
  try { s.server.close(); } catch { /* closed */ }
  s.reject(new Error('Sign-in canceled.'));
}

/** Open the sign-in page `authUrl` in the browser and wait for it to come back to 127.0.0.1 with a code. */
function waitForCode(authUrl, stateParam, openExternal, words = SPOTIFY) {
  return new Promise((resolve, reject) => {
    const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>Eclipse</title><body style="font:16px system-ui;background:#000;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="max-width:28em;text-align:center"><h1 style="font-weight:600">${title}</h1><p style="color:#aaa">${text}</p></div>`;
    let timeout = null;
    const finish = (err, code) => {
      clearTimeout(timeout);
      if (pending && pending.server === server) pending = null;
      setTimeout(() => { try { server.close(); } catch { /* closed */ } }, 500);
      if (err) reject(err); else resolve(code);
    };
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, REDIRECT_URI);
      if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
      const err = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (u.searchParams.get('state') !== stateParam) {
        res.end(page('That didn’t work', 'This sign-in didn’t come from Eclipse. Start again from Eclipse.'));
        return;
      }
      if (err || !code) {
        res.end(page(...words.failed));
        finish(words.error(err));
        return;
      }
      res.end(page(...words.done));
      finish(null, code);
    });
    server.on('error', (e) => finish(new Error(e.code === 'EADDRINUSE'
      ? `Port ${PORT} is in use by another program, so the sign-in can’t come back to Eclipse. Close it and try again.`
      : `Couldn’t start the sign-in (${e.message}).`)));
    server.listen(PORT, '127.0.0.1', () => { openExternal(authUrl); });
    timeout = setTimeout(() => finish(new Error(words.timedOut)), SIGN_IN_TIMEOUT_MS);
    pending = { server, reject: (e) => finish(e) };
  });
}

module.exports = { REDIRECT_URI, waitForCode, cancel };
