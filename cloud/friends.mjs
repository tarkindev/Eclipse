// Friends, and what's playing.
//
// Friends see each other's albums with their ratings and genres, and, while
// it's shared, the song the other has on. They never see reviews, song
// ratings, listening history or anything else: what a friend is sent is picked
// out here, field by field, from the parts that person's devices sync.
//
// What's playing is said by each device as it changes (`POST /api/live`) and
// read by the person's other devices and by their friends (`GET /api/live`),
// which is also where a device learns who its friends are and whether any of
// them has changed something.

import { Refusal, json, body, random } from './http.mjs';
import { signedIn } from './auth.mjs';

const MAX_FRIENDS = 100;
const LIST_ROWS = 300;
const DEVICE = /^[0-9a-f]{8}$/;
const CODE = /^[A-Za-z0-9_-]{10,40}$/;
const ACCOUNT = /^[A-Za-z0-9_-]{8,40}$/;
const ART_KEY = /^[0-9a-z]{1,24}$/;
// A song's picture is named to others only once the site has it: before that there is nothing to fetch.
const ART_READY = "CASE WHEN art IS NOT NULL THEN art_key ELSE '' END AS art_key";
const MAX_ART = 90_000;                 // a song's picture, small: it is shown a few times and replaced
const MINUTE = 60_000;
const QUIET_AFTER = 15 * MINUTE;        // a song with no length, or one paused, is forgotten this long after it was last said
const PAST_END = 2 * MINUTE;            // one with a length: this long after it would have ended

const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const https = (s) => (/^https:\/\/[a-z0-9.-]+\//i.test(String(s || '')) ? String(s).slice(0, 600) : '');
const whole = (n, max) => Math.max(0, Math.min(max, Math.round(Number(n) || 0)));
const parse = (text) => { try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch { return null; } };

// ---------------------------------------------------------------------------
// What's playing
// ---------------------------------------------------------------------------

/** A device's report, kept as it will be shown. `at` is when the position was true, by this site's clock. */
function song(p, sent, now) {
  if (!p || typeof p !== 'object') return null;
  const title = clean(p.title, 300);
  if (!title) return null;
  const durationMs = whole(p.durationMs, 24 * 60 * MINUTE);
  const age = Math.max(0, Math.min(24 * 60 * MINUTE, (Number(sent) || 0) - (Number(p.receivedAt) || Number(sent) || 0)));
  return {
    title, artist: clean(p.artist, 300), album: clean(p.album, 300), albumArtist: clean(p.albumArtist, 300),
    app: clean(p.app, 60), image: https(p.image),
    // Whether the device knows it for music (it names an album, or the library has it): a video in a browser isn't friends' business.
    music: Boolean(p.music),
    playing: Boolean(p.playing), positionMs: durationMs ? Math.min(durationMs, whole(p.positionMs, durationMs)) : whole(p.positionMs, 24 * 60 * MINUTE), durationMs,
    at: now - age,
  };
}

/** Whether a report still stands: nothing says a device stopped when it is simply switched off. */
function current(s, t, now) {
  if (!s) return false;
  if (s.playing && s.durationMs) return now < s.at + (s.durationMs - s.positionMs) + PAST_END;
  return now - t < QUIET_AFTER;
}

/** Of a person's devices, the one to show: one that is playing before one that is paused, then the latest. */
function pick(rows, now) {
  let best = null;
  for (const r of rows) {
    const s = parse(r.v);
    if (!current(s, r.t, now)) continue;
    if (!best || (s.playing && !best.song.playing) || (s.playing === best.song.playing && r.t > best.t)) best = { song: s, t: r.t, device: r.device, artKey: r.art_key };
  }
  return best && { ...best.song, device: best.device, artKey: best.artKey };
}

/** What a person has on right now, on whichever of their devices: music that is playing, or null. For their own use (cloud/discord.mjs). */
export async function playingNow(env, account) {
  const rows = await env.DB.prepare(`SELECT device, t, v, ${ART_READY} FROM playing WHERE account = ?`).bind(account).all();
  return pick(rows.results.filter((r) => { const s = parse(r.v); return s && s.playing && s.music; }), Date.now());
}

/** GET /api/live?device=…: what my other devices are playing, my friends, and what they are playing. */
async function live(env, who, url) {
  const device = url.searchParams.get('device') || '';
  const now = Date.now();
  const [me, link, mine, friends, theirs] = await env.DB.batch([
    env.DB.prepare('SELECT share_playing FROM accounts WHERE id = ?').bind(who.account),
    env.DB.prepare('SELECT code FROM friend_links WHERE account = ?').bind(who.account),
    env.DB.prepare(`SELECT device, t, v, ${ART_READY} FROM playing WHERE account = ? AND device != ?`).bind(who.account, device),
    env.DB.prepare('SELECT f.friend AS id, f.since, a.name, a.picture, a.rev, a.share_playing FROM friends f JOIN accounts a ON a.id = f.friend WHERE f.account = ? ORDER BY f.since, f.friend').bind(who.account),
    env.DB.prepare(`SELECT p.account, p.device, p.t, p.v, ${ART_READY} FROM playing p JOIN friends f ON f.friend = p.account WHERE f.account = ?`).bind(who.account),
  ]);
  const byFriend = new Map();
  for (const r of theirs.results) byFriend.set(r.account, [...(byFriend.get(r.account) || []), r]);
  return json({
    now,
    share: Boolean(me.results[0] && me.results[0].share_playing),
    link: link.results[0] ? link.results[0].code : '',
    playing: pick(mine.results, now),
    friends: friends.results.map((f) => {
      // A friend's song only while it plays, only while they share it, and only when it is known to be music.
      const p = f.share_playing ? pick((byFriend.get(f.id) || []).filter((r) => { const s = parse(r.v); return s && s.playing && s.music; }), now) : null;
      return {
        id: f.id, name: f.name, picture: f.picture, since: f.since, rev: f.rev,
        playing: p ? { title: p.title, artist: p.artist, album: p.album, image: p.image, device: p.device, artKey: p.artKey } : null,
      };
    }),
  });
}

/** POST /api/live { device, sent, playing: {…} | null, artKey, art }: what this device is playing now. */
async function say(request, env, who) {
  const b = await body(request, 200 * 1024);
  if (!DEVICE.test(String(b.device))) throw new Refusal(400, 'Which device?');
  const now = Date.now();
  const s = song(b.playing, b.sent, now);
  if (!s) {
    await env.DB.prepare('DELETE FROM playing WHERE account = ? AND device = ?').bind(who.account, b.device).run();
    return json({ ok: true });
  }
  const artKey = ART_KEY.test(String(b.artKey || '')) ? String(b.artKey) : '';
  let art = null;
  const sentArt = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(typeof b.art === 'string' && b.art.length < MAX_ART * 1.4 ? b.art : '');
  if (artKey && sentArt) {
    const bytes = Uint8Array.from(atob(sentArt[1]), (c) => c.charCodeAt(0));
    if (bytes.length <= MAX_ART) art = bytes.buffer;
  }
  // The picture is kept while the song is the same, replaced when one is sent, and dropped when the song changes without one.
  const row = await env.DB.prepare(
    `INSERT INTO playing (account, device, t, v, art_key, art) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (account, device) DO UPDATE SET t = excluded.t, v = excluded.v,
       art = CASE WHEN excluded.art IS NOT NULL THEN excluded.art WHEN playing.art_key = excluded.art_key THEN playing.art ELSE NULL END,
       art_key = excluded.art_key
     RETURNING art IS NOT NULL AS has`,
  ).bind(who.account, b.device, now, JSON.stringify(s), artKey, art).first();
  return json({ ok: true, wantArt: Boolean(artKey) && !(row && row.has) });
}

/** GET /api/live/art?of=<account>&device=…&key=…: the picture of what that device has on. Mine, or a friend's who shares. */
async function art(env, who, url) {
  const of = url.searchParams.get('of') || who.account;
  const device = url.searchParams.get('device') || '';
  if (of !== who.account) {
    const ok = await env.DB.prepare('SELECT 1 AS x FROM friends f JOIN accounts a ON a.id = f.friend WHERE f.account = ? AND f.friend = ? AND a.share_playing = 1').bind(who.account, of).first();
    if (!ok) throw new Refusal(404, 'No picture.');
  }
  const row = await env.DB.prepare('SELECT art, art_key FROM playing WHERE account = ? AND device = ?').bind(of, device).first();
  if (!row || !row.art || row.art_key !== (url.searchParams.get('key') || '')) throw new Refusal(404, 'No picture.');
  return new Response(new Uint8Array(row.art), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
}

// ---------------------------------------------------------------------------
// Friends
// ---------------------------------------------------------------------------

const pair = (env, a, b, now) => [
  env.DB.prepare('INSERT OR IGNORE INTO friends (account, friend, since) VALUES (?, ?, ?)').bind(a, b, now),
  env.DB.prepare('INSERT OR IGNORE INTO friends (account, friend, since) VALUES (?, ?, ?)').bind(b, a, now),
];

/** Someone who joined with an invite is friends with whoever made it. Statements for the batch that makes their account. */
export const friendsByInvite = (env, account, invite, now) => [
  env.DB.prepare('INSERT OR IGNORE INTO friends (account, friend, since) SELECT ?1, created_by, ?3 FROM invites WHERE code = ?2 AND created_by != ?1').bind(account, invite, now),
  env.DB.prepare('INSERT OR IGNORE INTO friends (account, friend, since) SELECT created_by, ?1, ?3 FROM invites WHERE code = ?2 AND created_by != ?1').bind(account, invite, now),
];

/** What goes with an account when it is deleted. */
export const forgetFriends = (env, account) => [
  env.DB.prepare('DELETE FROM friends WHERE account = ?1 OR friend = ?1').bind(account),
  env.DB.prepare('DELETE FROM friend_links WHERE account = ?').bind(account),
  env.DB.prepare('DELETE FROM playing WHERE account = ?').bind(account),
];

/** POST /api/friends/link: my friend link, a new one (the old stops working). DELETE: none. */
async function link(request, env, who) {
  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM friend_links WHERE account = ?').bind(who.account).run();
    return json({ ok: true, link: '' });
  }
  if (request.method !== 'POST') throw new Refusal(405, 'Not that way.');
  const code = random(12);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM friend_links WHERE account = ?').bind(who.account),
    env.DB.prepare('INSERT INTO friend_links (code, account, created_at) VALUES (?, ?, ?)').bind(code, who.account, Date.now()),
  ]);
  return json({ ok: true, link: code });
}

/** Whose link a code is. */
async function owner(env, code) {
  const row = CODE.test(code) ? await env.DB.prepare('SELECT a.id, a.name, a.picture FROM friend_links l JOIN accounts a ON a.id = l.account WHERE l.code = ?').bind(code).first() : null;
  if (!row) throw new Refusal(404, 'That friend link doesn’t work any more. Ask them for a new one.', 'no-link');
  return row;
}

/** GET /api/friends/link/<code>: who it would make me friends with. */
async function whose(env, who, code) {
  const them = await owner(env, code);
  const already = await env.DB.prepare('SELECT 1 AS x FROM friends WHERE account = ? AND friend = ?').bind(who.account, them.id).first();
  return json({ id: them.id, name: them.name, picture: them.picture, self: them.id === who.account, already: Boolean(already) });
}

/** POST /api/friends { code }: become friends with whoever's link that is. */
async function befriend(request, env, who) {
  const them = await owner(env, String((await body(request, 4096)).code || ''));
  if (them.id === who.account) throw new Refusal(400, 'That’s your own friend link. Send it to a friend.', 'own-link');
  const counts = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM friends WHERE account = ?1) AS mine, (SELECT COUNT(*) FROM friends WHERE account = ?2) AS theirs').bind(who.account, them.id).first();
  if (counts.mine >= MAX_FRIENDS || counts.theirs >= MAX_FRIENDS) throw new Refusal(400, `That would be more than ${MAX_FRIENDS} friends.`);
  await env.DB.batch(pair(env, who.account, them.id, Date.now()));
  return json({ ok: true, friend: { id: them.id, name: them.name, picture: them.picture } });
}

/** DELETE /api/friends/<id>: no longer friends, either way round. */
async function unfriend(env, who, id) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM friends WHERE account = ? AND friend = ?').bind(who.account, id),
    env.DB.prepare('DELETE FROM friends WHERE account = ? AND friend = ?').bind(id, who.account),
  ]);
  return json({ ok: true });
}

/** POST /api/friends/share { on }: whether my friends see what I'm playing. */
async function share(request, env, who) {
  const on = Boolean((await body(request, 4096)).on);
  await env.DB.prepare('UPDATE accounts SET share_playing = ? WHERE id = ?').bind(on ? 1 : 0, who.account).run();
  return json({ ok: true, share: on });
}

// What a friend is shown of each part of an album. Anything not named here stays with its owner.
const SHOWN = {
  info: (o) => ({ title: clean(o.title, 300), artist: clean(o.artist, 300), year: Number(o.year) || null, type: clean(o.type, 60), mbid: /^[0-9a-f-]{36}$/i.test(o.mbid || '') ? o.mbid : '' }),
  rating: (o) => ({ rating: Number(o.rating) || null, ratedAt: Number(o.ratedAt) || null }),
  genres: (o) => ({ genres: Array.isArray(o.genres) ? o.genres.slice(0, 12).map((g) => ({ name: clean(g && g.name, 60), w: Number(g && g.w) || 1 })).filter((g) => g.name) : [] }),
  // A picture kept on their own devices can't be shown; the one found for the album can.
  cover: (o) => ({ image: https(o.image) || https(o.autoImage) }),
  gone: () => ({}),
};

/**
 * GET /api/friends/<id>/albums?after=<rev>: what changed in a friend's albums
 * since then, as [album, part, when, what], with the number to ask after next.
 */
async function albums(env, who, id, url) {
  const after = whole(url.searchParams.get('after'), Number.MAX_SAFE_INTEGER);
  const [friend, rows] = await env.DB.batch([
    env.DB.prepare('SELECT a.rev FROM friends f JOIN accounts a ON a.id = f.friend WHERE f.account = ? AND f.friend = ?').bind(who.account, id),
    env.DB.prepare(
      `SELECT id, part, t, v, rev FROM items WHERE account = ? AND rev > ? AND kind = 'album' AND part IN ('info', 'rating', 'genres', 'cover', 'gone')
       ORDER BY rev LIMIT ${LIST_ROWS + 1}`,
    ).bind(id, after),
  ]);
  if (!friend.results[0]) throw new Refusal(404, 'Not a friend of yours.', 'not-friends');
  const list = rows.results.slice(0, LIST_ROWS);
  const more = rows.results.length > LIST_ROWS;
  const items = [];
  for (const r of list) {
    const o = r.part === 'gone' ? {} : parse(r.v);
    if (o) items.push([r.id, r.part, r.t, SHOWN[r.part](o)]);
  }
  // With nothing more to send, the friend's own count is where to ask from next, however much else of theirs changed meanwhile.
  const rev = more ? list[list.length - 1].rev : Math.max(friend.results[0].rev, list.length ? list[list.length - 1].rev : 0, after);
  return json({ rev, more, items });
}

/** Everything under /api/live and /api/friends, or null when it's neither. */
export async function friends(request, env, url) {
  const path = url.pathname;
  if (!path.startsWith('/api/live') && !path.startsWith('/api/friends')) return null;
  const who = await signedIn(request, env, url);
  const get = request.method === 'GET';
  const post = request.method === 'POST';
  if (path === '/api/live') return get ? live(env, who, url) : post ? say(request, env, who) : null;
  if (path === '/api/live/art' && get) return art(env, who, url);
  if (path === '/api/friends' && post) return befriend(request, env, who);
  if (path === '/api/friends/share' && post) return share(request, env, who);
  if (path === '/api/friends/link') return link(request, env, who);
  const linked = /^\/api\/friends\/link\/([^/]{1,60})$/.exec(path);
  if (linked && get) return whose(env, who, linked[1]);
  const one = /^\/api\/friends\/([A-Za-z0-9_-]{8,40})(\/albums)?$/.exec(path);
  if (one && ACCOUNT.test(one[1])) {
    if (one[2] && get) return albums(env, who, one[1], url);
    if (!one[2] && request.method === 'DELETE') return unfriend(env, who, one[1]);
  }
  return null;
}
