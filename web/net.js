'use strict';

// The shared code's fetch, in a browser. A page can only read what another
// site lets pages read, so requests to the sites that don't (Deezer's API,
// Spotify's and Bandcamp's pages, short links) go through Eclipse's own
// proxy, and so does anything that turns out to be closed to pages.

/** Sites that never answer a page directly: no point trying. */
const PROXIED = [
  /^api\.deezer\.com$/i,
  /^open\.spotify\.com$/i,
  /(^|\.)bandcamp\.com$/i,
  /^(spotify\.link|link\.deezer\.com|deezer\.page\.link|on\.soundcloud\.com|soundcloud\.app\.goo\.gl)$/i,
];

/** Headers a page may not set (or that make a site refuse it); the proxy sends them instead. */
const NOT_FROM_A_PAGE = /^(user-agent|accept-language)$/i;

const PROXY = '/proxy';

function viaProxy(url, init) {
  const headers = {};
  const sent = new Headers(init.headers || {});
  if (sent.has('user-agent')) headers['X-Eclipse-Agent'] = sent.get('user-agent');
  if (sent.has('accept')) headers.Accept = sent.get('accept');
  const q = new URLSearchParams({ url });
  if (init.redirect === 'manual') q.set('redirect', 'manual');
  return window.fetch(`${PROXY}?${q}`, { method: init.method || 'GET', headers, signal: init.signal }).then((res) => {
    // A 502 with this header is the proxy's own refusal, not the site's answer.
    if (res.headers.get('x-eclipse-proxy') === 'refused') throw new TypeError('fetch failed');
    const final = res.headers.get('x-final-url') || url;
    Object.defineProperty(res, 'url', { value: final });
    return res;
  });
}

async function direct(url, init) {
  const headers = new Headers(init.headers || {});
  for (const name of [...headers.keys()]) if (NOT_FROM_A_PAGE.test(name)) headers.delete(name);
  const res = await window.fetch(url, { ...init, headers });
  // A page isn't shown where a redirect leads, only that there was one.
  if (res.type === 'opaqueredirect') return new Response(null, { status: 307 });
  return res;
}

/** fetch, for the shared code. Only GET and HEAD go through the proxy. */
async function fetch(input, init = {}) {
  const url = String(input);
  let u;
  try { u = new URL(url); } catch { throw new TypeError('Invalid URL'); }
  const readOnly = !init.method || /^(GET|HEAD)$/i.test(init.method);
  if (readOnly && PROXIED.some((h) => h.test(u.hostname))) return viaProxy(url, init);
  try {
    return await direct(url, init);
  } catch (err) {
    // Timed out or given up on: the proxy wouldn't do better. Anything sent with a sign-in stays out of the proxy.
    const closed = err instanceof TypeError;
    const signedIn = new Headers(init.headers || {}).has('authorization');
    if (!closed || !readOnly || signedIn || (init.signal && init.signal.aborted)) throw err;
    return viaProxy(url, init);
  }
}

module.exports = { fetch };
