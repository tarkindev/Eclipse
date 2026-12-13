'use strict';

// Eclipse's proxy: fetches a public page, API answer, picture or song preview
// for the web app, from the sites that don't answer pages directly. It is
// written with only the standard fetch API, so the same file runs in the
// local server (web/serve.js) and in the deployed site's worker.
//
// It is not an open proxy: it reads (GET and HEAD) from the sites Eclipse
// uses, and from anywhere else only pictures. It sends no cookies and no
// sign-in, follows redirects itself so each hop is checked, and caps how much
// it passes on.

/** Sites the web app may read anything public from. */
const OPEN = [
  /^api\.deezer\.com$/i,
  /^open\.spotify\.com$/i,
  /^(www\.)?deezer\.com$/i,
  /(^|\.)bandcamp\.com$/i,
  /^(spotify\.link|link\.deezer\.com|deezer\.page\.link|on\.soundcloud\.com|soundcloud\.app\.goo\.gl)$/i,
  /^(www\.|m\.)?soundcloud\.com$/i,
  /^(www\.|music\.)?youtube\.com$/i,
  /^(musicbrainz\.org|coverartarchive\.org|itunes\.apple\.com|ws\.audioscrobbler\.com)$/i,
  /^audio-ssl\.itunes\.apple\.com$/i,
  /^[a-z0-9-]+\.dzcdn\.net$/i,
  /(^|\.)archive\.org$/i,
];

const PICTURE = /^image\/(jpeg|png|webp|gif|avif)$/i;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_HOPS = 6;
const AGENT = 'Eclipse/1.0 (music rating app; web)';

const refused = (why) => new Response(why, { status: 502, headers: { 'X-Eclipse-Proxy': 'refused', 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** A public https address, by name: never a bare IP address or a name inside this network. */
function target(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return null;
  if (/(^|\.)(localhost|local|internal|lan|home|test|invalid|example)$/.test(host)) return null;
  return u;
}

const isOpen = (u) => OPEN.some((h) => h.test(u.hostname));

/**
 * Answer /proxy?url=<https address>[&redirect=manual].
 * @param {Request} request
 * @returns {Promise<Response>}
 */
async function proxy(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return refused('Only reading is allowed.');
  const params = new URL(request.url).searchParams;
  let u = target(params.get('url') || '');
  if (!u) return refused('Not an address Eclipse reads.');
  const manual = params.get('redirect') === 'manual';
  const startedOpen = isOpen(u);
  const headers = {
    'User-Agent': (request.headers.get('x-eclipse-agent') || AGENT).slice(0, 300),
    Accept: (request.headers.get('accept') || '*/*').slice(0, 200),
    'Accept-Language': 'en',
  };

  let res;
  try {
    for (let hop = 0; ; hop++) {
      res = await fetch(u, { method: request.method, headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      if (res.status < 300 || res.status >= 400 || !res.headers.get('location')) break;
      if (manual) return new Response(null, { status: 307, headers: { 'X-Final-Url': u.toString(), 'Cache-Control': 'no-store' } });
      if (hop >= MAX_HOPS) return refused('Too many redirects.');
      const next = target(new URL(res.headers.get('location'), u).toString());
      if (!next) return refused('Redirected somewhere Eclipse doesn’t read.');
      if (res.body) await res.body.cancel().catch(() => {});
      u = next;
    }
  } catch (err) {
    return refused(`Couldn’t reach ${u.hostname}.`);
  }

  const type = String(res.headers.get('content-type') || '').split(';')[0].trim();
  // Outside the sites Eclipse uses, only pictures pass (a cover from a link you pasted).
  if (!(startedOpen && isOpen(u)) && res.ok && !PICTURE.test(type)) return refused('Only pictures are fetched from there.');
  const length = Number(res.headers.get('content-length'));
  if (length > MAX_BYTES) return refused('Too large.');

  const out = new Headers({ 'X-Final-Url': u.toString(), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (type) out.set('Content-Type', res.headers.get('content-type'));
  if (res.headers.get('content-length') && !res.headers.get('content-encoding')) out.set('Content-Length', res.headers.get('content-length'));
  // Pages and scripts from other sites are only ever read as text by the app, never shown.
  if (/html|javascript|xml/i.test(type)) out.set('Content-Type', 'text/plain; charset=utf-8');
  return new Response(request.method === 'HEAD' ? null : capped(res.body), { status: res.status, headers: out });
}

/** A body that stops at the size cap. */
function capped(body) {
  if (!body) return null;
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > MAX_BYTES) { controller.error(new Error('Too large')); return; }
      controller.enqueue(chunk);
    },
  }));
}

module.exports = { proxy };
