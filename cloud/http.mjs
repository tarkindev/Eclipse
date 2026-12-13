// Small things every part of the Worker uses.

/** Something to refuse a request with: the status, and words the app can show. */
export class Refusal extends Error {
  constructor(status, message, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
});

export const redirect = (to, headers = []) => {
  const h = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  for (const [k, v] of headers) h.append(k, v);
  return new Response(null, { status: 302, headers: h });
};

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** `n` random bytes, as text that is safe in an address. */
export const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

export async function sha256(text, as = 'hex') {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return as === 'base64url' ? b64url(digest) : [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function cookie(request, name) {
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

/** A cookie only this site's own requests carry, that the page's scripts can't read. */
export function setCookie(url, name, value, maxAge, path = '/') {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`;
}

/** The body of a request as JSON, up to a size. */
export async function body(request, max = 512 * 1024) {
  const text = await request.text();
  if (text.length > max) throw new Refusal(413, 'That is too much at once.');
  try { return JSON.parse(text); } catch { throw new Refusal(400, 'Expected JSON.'); }
}

export const isLocal = (url) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
