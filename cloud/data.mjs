// What syncs between a person's devices.
//
// Everything is kept in parts: an album's rating is one part, its review
// another, a month of the play log another. A device sends the parts it
// changed, each with the time of the change, and of two changes to the same
// part the later one is kept. Every change kept gets the account's next
// number (`rev`), each its own, so a device asks only for what came after the
// last it saw.
//
// The server never reads what a part says. It is text to it.

import { Refusal, json, body } from './http.mjs';
import { signedIn } from './auth.mjs';

const KINDS = new Set(['album', 'profile', 'wrapped', 'log', 'history', 'spotify', 'pref']);
const NAME = /^[\w .:|+@-]{1,120}$/;
const MAX_PART = 1_800_000;        // a part's text; the database takes 2 MB a row
const SMALL = 32 * 1024;           // parts up to this size travel in lists; larger ones go one at a time
const LIST_BYTES = 256 * 1024;
const LIST_ROWS = 400;
const AHEAD_MS = 60_000;           // a device's clock may run this far ahead, no further

const COVER = /^[0-9a-f]{24}\.(jpg|png|webp)$/;
const COVER_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX_COVER = 1_900_000;
const MAX_COVERS = 4000;

const KEEP_LATER = `ON CONFLICT (account, kind, id, part) DO UPDATE SET t = excluded.t, v = excluded.v, rev = excluded.rev
  WHERE excluded.t > items.t OR (excluded.t = items.t AND excluded.v > items.v)`;

function checked(kind, id, part, t, v) {
  if (!KINDS.has(kind) || !NAME.test(String(id)) || !NAME.test(String(part))) throw new Refusal(400, 'Not something Eclipse syncs.');
  if (typeof v !== 'string' || v.length > MAX_PART) throw new Refusal(413, 'That part is too large to sync.');
  const at = Math.round(Number(t));
  if (!(at > 0)) throw new Refusal(400, 'A change needs its time.');
  return [kind, String(id), String(part), Math.min(at, Date.now() + AHEAD_MS), v];
}

/** Take `n` numbers for an account's changes: the ones up to its new `rev`. */
const bump = (env, account, n) => env.DB.prepare('UPDATE accounts SET rev = rev + ? WHERE id = ?').bind(n, account);

/**
 * GET /api/sync?since=<rev>: the parts changed after that, oldest first. A
 * large part comes without its text (null, then its length): ask for it by name.
 * GET /api/sync?kind=…&id=…: every part of one thing, whole.
 */
async function pull(env, who, url) {
  const kind = url.searchParams.get('kind');
  if (kind) {
    const all = await env.DB.prepare('SELECT kind, id, part, t, v FROM items WHERE account = ? AND kind = ? AND id = ?').bind(who.account, kind, url.searchParams.get('id') || '').all();
    return json({ now: Date.now(), items: all.results.map((r) => [r.kind, r.id, r.part, r.t, r.v]) });
  }
  const since = Math.max(0, Math.round(Number(url.searchParams.get('since')) || 0));
  const rows = await env.DB.prepare(
    `SELECT kind, id, part, t, rev, length(v) AS n, CASE WHEN length(v) > ${SMALL} THEN NULL ELSE v END AS v
     FROM items WHERE account = ? AND rev > ? ORDER BY rev LIMIT ${LIST_ROWS + 1}`,
  ).bind(who.account, since).all();
  const items = [];
  let bytes = 0;
  let rev = since;
  for (const r of rows.results) {
    if (items.length >= LIST_ROWS || bytes > LIST_BYTES) break;
    items.push(r.v == null ? [r.kind, r.id, r.part, r.t, null, r.n] : [r.kind, r.id, r.part, r.t, r.v]);
    bytes += r.v == null ? 0 : r.n;
    rev = r.rev;
  }
  return json({ now: Date.now(), rev, more: items.length < rows.results.length, items });
}

/** POST /api/sync { items: [[kind, id, part, t, v], …] } */
async function push(request, env, who) {
  const b = await body(request, 600 * 1024);
  if (!Array.isArray(b.items) || b.items.length > 2000) throw new Refusal(400, 'Expected a list of changes.');
  const items = b.items.map((it) => (Array.isArray(it) ? checked(it[0], it[1], it[2], it[3], it[4]) : checked()));
  if (items.length) {
    // One statement for all of them, whatever their number.
    await env.DB.batch([
      bump(env, who.account, items.length),
      env.DB.prepare(
        `INSERT INTO items (account, kind, id, part, t, v, rev)
         SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'),
                (SELECT rev FROM accounts WHERE id = ?1) - ?3 + key + 1
         FROM json_each(?2) WHERE true ${KEEP_LATER}`,
      ).bind(who.account, JSON.stringify(items), items.length),
    ]);
  }
  return json({ now: Date.now(), ok: true });
}

/** GET or PUT /api/item?kind=…&id=…&part=…[&t=…]: one large part, as plain text. */
async function item(request, env, who, url) {
  const q = url.searchParams;
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT t, v FROM items WHERE account = ? AND kind = ? AND id = ? AND part = ?').bind(who.account, q.get('kind'), q.get('id'), q.get('part')).first();
    if (!row) throw new Refusal(404, 'Not there.');
    return new Response(row.v, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Eclipse-T': String(row.t) } });
  }
  if (request.method !== 'PUT') throw new Refusal(405, 'Not that way.');
  const it = checked(q.get('kind'), q.get('id'), q.get('part'), q.get('t'), await request.text());
  await env.DB.batch([
    bump(env, who.account, 1),
    env.DB.prepare(`INSERT INTO items (account, kind, id, part, t, v, rev) VALUES (?1, ?2, ?3, ?4, ?5, ?6, (SELECT rev FROM accounts WHERE id = ?1)) ${KEEP_LATER}`).bind(who.account, ...it),
  ]);
  return json({ now: Date.now(), ok: true });
}

/** Pictures added as covers: GET /api/covers lists them, GET and PUT /api/covers/<name> are one. */
async function covers(request, env, who, name) {
  if (!name) {
    const rows = await env.DB.prepare('SELECT name FROM covers WHERE account = ?').bind(who.account).all();
    return json({ names: rows.results.map((r) => r.name) });
  }
  if (!COVER.test(name)) throw new Refusal(400, 'Not a cover.');
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT bytes FROM covers WHERE account = ? AND name = ?').bind(who.account, name).first();
    if (!row) throw new Refusal(404, 'Not there.');
    return new Response(new Uint8Array(row.bytes), { headers: { 'Content-Type': COVER_TYPES[name.slice(name.lastIndexOf('.') + 1)], 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
  }
  if (request.method !== 'PUT') throw new Refusal(405, 'Not that way.');
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_COVER) throw new Refusal(413, 'That picture is too large to sync.');
  const have = await env.DB.prepare('SELECT COUNT(*) AS n FROM covers WHERE account = ?').bind(who.account).first();
  if (have.n >= MAX_COVERS) throw new Refusal(413, 'This account has as many covers as it can hold.');
  await env.DB.prepare('INSERT OR IGNORE INTO covers (account, name, bytes, added_at) VALUES (?, ?, ?, ?)').bind(who.account, name, bytes, Date.now()).run();
  return json({ ok: true });
}

/** Everything under /api/sync, /api/item and /api/covers, or null when it's none of them. */
export async function data(request, env, url) {
  const path = url.pathname;
  const cover = /^\/api\/covers(?:\/([^/]{1,60}))?$/.exec(path);
  if (path !== '/api/sync' && path !== '/api/item' && !cover) return null;
  const who = await signedIn(request, env, url);
  if (path === '/api/sync') {
    if (request.method === 'GET') return pull(env, who, url);
    if (request.method === 'POST') return push(request, env, who);
    throw new Refusal(405, 'Not that way.');
  }
  if (path === '/api/item') return item(request, env, who, url);
  return covers(request, env, who, cover[1] || '');
}
