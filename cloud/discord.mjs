// Eclipse in Discord: the /eclipse command.
//
// The same Discord application that signs people in can be added to a
// person's own Discord account, and then used in any server or chat. Discord
// sends each use here (`POST /api/discord/interactions`), signed. Who is
// asking is the Discord account they sign in to Eclipse with.
//
// A share card is a picture, and the pictures are drawn by Eclipse itself, in
// its window. So a command is handed to one of the person's open devices
// (each keeps a question open here: `GET /api/discord/asks`), which draws the
// card and sends it back. With no Eclipse open, or one that doesn't answer in
// time, the site answers in words from what the account has synced.
//
// Either way the person sees it first, alone; Post puts it in the chat.
// Nothing reaches a chat without that press. A card is kept here only between
// the two, and for 20 minutes at most.

import { Refusal, json, body, random, isLocal } from './http.mjs';
import { rule, is } from './blood.mjs';
import { signedIn } from './auth.mjs';
import { playingNow } from './friends.mjs';

const API = 'https://discord.com/api/v10';
const EPHEMERAL = 64;                   // a message only the person who asked can see
const VERSION = 2;                      // of COMMAND: registering again is offered when it changes (2: list)
const HOLD_MS = 22_000;                 // how long a device's question is kept open (its own patience is 30 s)
const LOOK_EVERY = 1500;
const OPEN_MS = 40_000;                 // a device that asked this recently is open
const TAKE_WITHIN = 6000;               // an open device takes a command within this, or the site answers in words
const DRAW_WITHIN = 20_000;             // and has drawn it within this (the device itself gives up sooner: src/core/discordshare.js)
const KEEP_MS = 20 * 60_000;
const IDLE_AGAIN = 300;                 // seconds until a device asks again, for someone who has never used Discord
const MAX_FILE = 1_900_000;             // the database takes 2 MB a row
const FILE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg' };

const FORMAT = { type: 3, name: 'format', description: 'The card’s shape (wide unless you say)', choices: [{ name: 'Wide', value: 'wide' }, { name: 'Square', value: 'square' }, { name: 'Story (tall)', value: 'story' }] };
const THEME = { type: 3, name: 'theme', description: 'Dark or light (dark unless you say)', choices: [{ name: 'Dark', value: 'dark' }, { name: 'Light', value: 'light' }] };

/** The one command, with a part for each thing to share. Usable from a person's own account (1) and in a server that added it (0), everywhere (0, 1, 2). */
const COMMAND = {
  type: 1,
  name: 'eclipse',
  description: 'Share your music taste from Eclipse',
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    { type: 1, name: 'album', description: 'Share your rating of an album', options: [
      { type: 3, name: 'album', description: 'An album you’ve rated', required: true, autocomplete: true },
      { type: 5, name: 'review', description: 'Include your review' }, FORMAT, THEME] },
    { type: 1, name: 'taste', description: 'Share your taste profile', options: [FORMAT, THEME] },
    { type: 1, name: 'map', description: 'Share your taste map', options: [FORMAT, THEME] },
    { type: 1, name: 'match', description: 'Share how your taste matches a friend’s', options: [
      { type: 6, name: 'friend', description: 'Someone who is your friend on Eclipse', required: true }, FORMAT, THEME] },
    { type: 1, name: 'playing', description: 'Share what you’re playing right now', options: [FORMAT, THEME] },
    { type: 1, name: 'list', description: 'Share one of your lists', options: [
      { type: 3, name: 'list', description: 'One of your lists', required: true, autocomplete: true },
      { type: 5, name: 'stats', description: 'Include its stats (yes unless you say)' },
      { type: 5, name: 'about', description: 'Include what you wrote about it' }, FORMAT, THEME] },
  ],
};

const parse = (text) => { try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unhex = (s) => Uint8Array.from(s.match(/../g), (b) => parseInt(b, 16));
const ready = (env) => is('key', env.DISCORD_PUBLIC_KEY) && is('discord', env.DISCORD_CLIENT_ID);
/** Discord itself, or (only for the site running on this computer) something standing in for it. */
const apiOf = (env, url) => (env.DISCORD_API && isLocal(url) ? String(env.DISCORD_API).replace(/\/+$/, '') : API);

// ---------------------------------------------------------------------------
// Talking to Discord
// ---------------------------------------------------------------------------

/** Whether a request is Discord's: signed with the application's key, over its time and its body. */
async function genuine(request, env, text) {
  const key = String(env.DISCORD_PUBLIC_KEY || '');
  const signature = request.headers.get('X-Signature-Ed25519') || '';
  const time = request.headers.get('X-Signature-Timestamp') || '';
  if (!is('key', key) || !is('signature', signature) || !time || time.length > 40) return false;
  try {
    const k = await crypto.subtle.importKey('raw', unhex(key), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify('Ed25519', k, unhex(signature), new TextEncoder().encode(time + text));
  } catch {
    return false;
  }
}

/** Send or change a message through a command's own address at Discord, with a picture when there is one. */
async function tell(method, to, message, file) {
  const payload = { allowed_mentions: { parse: [] }, ...message };
  let init;
  if (file) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ ...payload, attachments: [{ id: 0, filename: file.name }] }));
    form.append('files[0]', new Blob([file.bytes], { type: file.type }), file.name);
    init = { method, body: form };
  } else {
    init = { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
  }
  const res = await fetch(to, init);
  if (!res.ok) throw new Error(`Discord answered ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
}

const original = (env, url, app, token) => `${apiOf(env, url)}/webhooks/${app}/${token}/messages/@original`;
const postButton = (id) => [{ type: 1, components: [{ type: 2, style: 1, label: 'Post', custom_id: `post:${id}` }] }];
/** An answer only the person who asked sees. */
const whisper = (content) => json({ type: 4, data: { flags: EPHEMERAL, content, allowed_mentions: { parse: [] } } });

// ---------------------------------------------------------------------------
// What the account has
// ---------------------------------------------------------------------------

/** The Eclipse account a Discord account signs in to: { account, name }, or null. */
// On this computer a test sign-in stands in for a Discord sign-in, when it is named with a Discord account's number.
const standIn = (env, url) => (env.DEV_SIGNIN === '1' && isLocal(url) ? 'dev' : 'discord');

async function accountOf(env, url, discordId) {
  if (!is('discord', discordId)) return null;
  const also = standIn(env, url);
  return env.DB.prepare("SELECT i.account, a.name FROM identities i JOIN accounts a ON a.id = i.account WHERE i.subject = ?1 AND i.provider IN ('discord', ?2)").bind(discordId, also).first();
}

/** The parts of a person's albums as their devices last synced them, for the rules to read. `only` is one album's id. */
async function partsOf(env, account, parts, only = '') {
  const read = parts.map((p) => `'${p}'`).join(', ');
  const rows = await env.DB.prepare(
    `SELECT id, part, t, CASE WHEN part IN (${read}) THEN v END AS v FROM items
     WHERE account = ?1 AND kind = 'album' AND part IN (${read}, 'gone', 'rating', 'review', 'songs') AND (?2 = '' OR id = ?2)`,
  ).bind(account, only).all();
  return rows.results;
}

/** Rated albums that may have what was typed, the latest rated first. */
async function search(env, account, typed) {
  // The database narrows it roughly (it sees the album's details as text); the names are then checked by the rule that gets the rows.
  const like = rule('discord.like', typed);
  const rows = await env.DB.prepare(
    `SELECT i.id, i.v, r.v AS rated FROM items i
     JOIN items r ON r.account = i.account AND r.kind = 'album' AND r.id = i.id AND r.part = 'rating'
     WHERE i.account = ?1 AND i.kind = 'album' AND i.part = 'info' AND (?2 = '%%' OR i.v LIKE ?2 ESCAPE '\\')
       AND NOT EXISTS (SELECT 1 FROM items g WHERE g.account = i.account AND g.kind = 'album' AND g.id = i.id AND g.part = 'gone' AND g.t >= r.t)
     ORDER BY r.t DESC LIMIT 300`,
  ).bind(account, like).all();
  return rows.results;
}

/** The albums still in a person's library whose key ends as `mark` does: the title's part of it. The rule that gets the rows checks the names. */
async function named(env, account, mark) {
  const rows = await env.DB.prepare(
    `SELECT i.id, i.v FROM items i WHERE i.account = ?1 AND i.kind = 'album' AND i.part = 'info' AND instr(i.v, ?2) > 0
       AND NOT EXISTS (SELECT 1 FROM items g WHERE g.account = i.account AND g.kind = 'album' AND g.id = i.id AND g.part = 'gone'
         AND NOT EXISTS (SELECT 1 FROM items y WHERE y.account = i.account AND y.kind = 'album' AND y.id = i.id AND y.part IN ('rating', 'review', 'songs') AND y.t > g.t))
     LIMIT 50`,
  ).bind(account, mark).all();
  return rows.results;
}

/** A person's lists, the latest changed first. One that was deleted says "null". Shared with friends or not: they are the person's own to post. */
async function listsOf(env, account) {
  const on = (kind) => `(SELECT COUNT(*) FROM json_each(items.v, '$.items') AS e WHERE json_extract(e.value, '$.kind') = '${kind}')`;
  const rows = await env.DB.prepare(
    `SELECT id, json_extract(v, '$.title') AS title, json_array_length(v, '$.items') AS things, ${on('album')} AS albums, ${on('song')} AS songs FROM items
     WHERE account = ? AND kind = 'list' AND part = 'all' AND CASE WHEN json_valid(v) THEN json_type(v) END = 'object'
     ORDER BY json_extract(v, '$.updatedAt') DESC LIMIT 200`,
  ).bind(account).all();
  return rows.results;
}

// ---------------------------------------------------------------------------
// The answer in words, for when no Eclipse is open to draw the card
// ---------------------------------------------------------------------------

const taste = async (env, ask) => ({ message: rule('discord.tasteWords', ask.name, await partsOf(env, ask.account, ['info', 'rating', 'genres', 'cover'])) });

const WORDS = {
  async album(env, ask, o) {
    const parts = await partsOf(env, ask.account, ['info', 'rating', 'genres', 'cover', ...(o.review ? ['review'] : [])], o.album);
    return { message: rule('discord.albumWords', ask.name, o.album, Boolean(o.review), parts) };
  },
  taste,
  map: taste,
  async match(env, ask, o) {
    // Of a friend, only what friends are shown anywhere: albums with ratings (cloud/friends.mjs).
    const [mine, theirs] = await Promise.all([partsOf(env, ask.account, ['info', 'rating', 'cover']), partsOf(env, o.friend, ['info', 'rating'])]);
    return { message: rule('discord.matchWords', ask.name, o.name, mine, theirs) };
  },
  async list(env, ask, o) {
    const [row, parts] = await Promise.all([
      env.DB.prepare("SELECT v FROM items WHERE account = ? AND kind = 'list' AND id = ? AND part = 'all'").bind(ask.account, o.list).first(),
      partsOf(env, ask.account, ['info', 'rating', 'cover', 'songs']),
    ]);
    return { message: rule('discord.listWords', ask.name, o.list, o.stats !== false, Boolean(o.about), row ? row.v : null, parts) };
  },
  async playing(env, ask, o) {
    const parts = o.album ? await partsOf(env, ask.account, ['info', 'rating', 'cover'], o.album) : [];
    // The picture the playing device sent, for a song with none that any device can load by its address.
    let file = null;
    if (!o.song.image && o.artKey) {
      const row = await env.DB.prepare('SELECT art FROM playing WHERE account = ? AND device = ? AND art_key = ?').bind(ask.account, o.device, o.artKey).first();
      if (row && row.art) file = { name: 'playing.jpg', type: 'image/jpeg', bytes: new Uint8Array(row.art) };
    }
    return { file, message: rule('discord.playingWords', ask.name, o.song, o.album, parts, file ? 'attachment://playing.jpg' : '') };
  },
};

const SEEN_FIRST = 'Only you can see this so far. **Post** puts it in the chat.';
const NOTES = {
  card: SEEN_FIRST,
  words: `${SEEN_FIRST}\nEclipse isn’t open on any of your devices, so this is the short version. Open it and ask again for the full card.`,
  map: `${SEEN_FIRST}\nThe map is a picture only Eclipse can draw, and it isn’t open on any of your devices: this is your taste in words. Open it and ask again for the map.`,
};

/**
 * Answer in words, unless the card got there first. Whichever of the two
 * changes the row from waiting to shown is the one that answers.
 */
async function inWords(env, url, ask) {
  let made = null;
  let refusal = '';
  try {
    made = await WORDS[ask.kind](env, ask, ask.opts);
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    refusal = err.message;
  }
  const to = original(env, url, ask.app, ask.token);
  if (!made) {
    const mine = await env.DB.prepare("DELETE FROM discord_asks WHERE id = ? AND state IN ('waiting', 'drawing') RETURNING id").bind(ask.id).first();
    if (mine) await tell('PATCH', to, { content: refusal });
    return;
  }
  const file = made.file || null;
  const mine = await env.DB.prepare(
    "UPDATE discord_asks SET state = 'shown', message = ?2, file_name = ?3, file_type = ?4, bytes = ?5 WHERE id = ?1 AND state IN ('waiting', 'drawing') RETURNING id",
  ).bind(ask.id, JSON.stringify(made.message), file ? file.name : '', file ? file.type : '', file ? file.bytes : null).first();
  if (!mine) return;
  await tell('PATCH', to, { content: ask.kind === 'map' ? NOTES.map : NOTES.words, ...made.message, components: postButton(ask.id) }, file);
}

/** After a command went to the person's open devices: if none takes it, or the one that did doesn't finish, answer in words. */
async function settle(env, url, ask, open) {
  try {
    if (open) {
      await sleep(TAKE_WITHIN);
      const row = await env.DB.prepare('SELECT state FROM discord_asks WHERE id = ?').bind(ask.id).first();
      if (!row || (row.state !== 'waiting' && row.state !== 'drawing')) return;
      if (row.state === 'drawing') await sleep(DRAW_WITHIN - TAKE_WITHIN);
    }
    await inWords(env, url, ask);
  } catch (err) {
    console.error(`[eclipse] Discord ${ask.kind}: ${err && err.stack ? err.stack : err}`);
    await tell('PATCH', original(env, url, ask.app, ask.token), { content: 'Eclipse’s site had a problem with that. Try again in a moment.' }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// What Discord sends
// ---------------------------------------------------------------------------

/** What a command is about, checked: throws a Refusal with the words to answer instead. */
const ABOUT = {
  async album(env, url, who, opt) {
    const typed = rule('site.clean', opt.album, 120);
    // What was picked from the suggestions is an album's id; anything else is what was typed.
    const picked = is('id', typed) ? await partsOf(env, who.account, ['info', 'rating'], typed) : [];
    const found = typed && !picked.length ? await search(env, who.account, typed) : [];
    return { album: rule('discord.album', typed, picked, found).id, review: opt.review === true };
  },
  async taste() { return {}; },
  async map() { return {}; },
  async match(env, url, who, opt, i, user) {
    const id = String(opt.friend || '');
    const named = (((i.data.resolved || {}).users || {})[id]) || {};
    const name = rule('site.clean', named.global_name || named.username, 60) || 'They';
    if (id === String(user.id)) throw new Refusal(400, 'Pick a friend to match with, not yourself.');
    const them = await accountOf(env, url, id);
    if (!them) throw new Refusal(404, `${name} isn’t on this Eclipse, or doesn’t sign in to it with Discord.`);
    const friends = await env.DB.prepare('SELECT 1 AS x FROM friends WHERE account = ? AND friend = ?').bind(who.account, them.account).first();
    if (!friends) throw new Refusal(403, `You and ${them.name} aren’t friends on Eclipse yet. Send them your friend link from Import & share.`);
    return { friend: them.account, name: them.name };
  },
  async list(env, url, who, opt) {
    const found = rule('discord.list', rule('site.clean', opt.list, 120), await listsOf(env, who.account));
    return { list: found.id, stats: opt.stats !== false, about: opt.about === true };
  },
  async playing(env, url, who) {
    const p = await playingNow(env, who.account);
    if (!p) throw new Refusal(404, 'Nothing is playing that Eclipse knows of. It sees what you play while it’s open.');
    const mark = rule('discord.titleMark', p);
    const album = mark ? rule('discord.albumPlaying', p, await named(env, who.account, mark)) : null;
    return { song: { title: p.title, artist: p.artist, album: p.album, image: p.image }, device: p.device, artKey: p.artKey, album: album || '' };
  },
};

async function command(i, env, url, ctx, user) {
  const sub = ((i.data && i.data.options) || [])[0] || {};
  const kind = String(sub.name || '');
  if (i.data.name !== COMMAND.name || !Object.hasOwn(ABOUT, kind)) return whisper('Eclipse doesn’t know that command. It may have changed: try again in a minute.');
  const who = await accountOf(env, url, String(user.id || ''));
  if (!who) return whisper(`This Discord account doesn’t open an Eclipse account yet. Sign in to Eclipse with Discord at ${url.origin} (or add Discord as a sign-in to your account there), then try again.`);
  const opt = Object.fromEntries((sub.options || []).map((o) => [o.name, o.value]));
  let about;
  try {
    about = await ABOUT[kind](env, url, who, opt, i, user);
  } catch (err) {
    if (err instanceof Refusal) return whisper(err.message);
    throw err;
  }
  const opts = { ...about, ...rule('discord.look', opt.format, opt.theme) };
  const ask = { id: random(12), account: who.account, name: who.name, kind, opts, app: String(i.application_id), token: String(i.token) };
  const now = Date.now();
  const done = await env.DB.batch([
    env.DB.prepare('DELETE FROM discord_asks WHERE created_at < ?').bind(now - KEEP_MS),
    env.DB.prepare('DELETE FROM discord_open WHERE t < ?').bind(now - 86400e3),
    // From now on this person's open devices wait for Discord.
    env.DB.prepare('UPDATE accounts SET discord_at = ? WHERE id = ? AND discord_at = 0').bind(now, who.account),
    env.DB.prepare('INSERT INTO discord_asks (id, account, kind, opts, app, token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(ask.id, ask.account, kind, JSON.stringify(opts), ask.app, ask.token, now),
    env.DB.prepare('SELECT COUNT(*) AS n FROM discord_open WHERE account = ? AND t > ?').bind(who.account, now - OPEN_MS),
  ]);
  ctx.waitUntil(settle(env, url, ask, done[4].results[0].n > 0));
  // "Eclipse is thinking…", to the person alone: the card (or the words) replaces it.
  return json({ type: 5, data: { flags: EPHEMERAL } });
}

/** As a name is typed: up to 25 of the person's rated albums, or of their lists, to pick from. */
async function suggest(i, env, url, user) {
  const who = await accountOf(env, url, String(user.id || ''));
  const sub = ((i.data && i.data.options) || [])[0] || {};
  const typing = (sub.options || []).find((o) => o.focused);
  if (!who || !typing) return json({ type: 8, data: { choices: [] } });
  if (sub.name === 'list') return json({ type: 8, data: { choices: rule('discord.listChoices', await listsOf(env, who.account), typing.value) } });
  return json({ type: 8, data: { choices: rule('discord.choices', await search(env, who.account, typing.value), typing.value) } });
}

/** Post was pressed under a preview: the same thing goes to the chat, and the preview goes away. */
async function post(i, env, url, ctx, user) {
  const id = String((i.data && i.data.custom_id) || '').slice(5);
  const who = await accountOf(env, url, String(user.id || ''));
  const row = who && is('code', id)
    ? await env.DB.prepare("UPDATE discord_asks SET state = 'posting' WHERE id = ? AND account = ? AND state = 'shown' RETURNING message, file_name, file_type, bytes").bind(id, who.account).first()
    : null;
  if (!row) return json({ type: 7, data: { content: 'This preview has run out, or is already posted. Ask again for a new one.', components: [] } });
  const mine = `${apiOf(env, url)}/webhooks/${i.application_id}/${i.token}`;
  ctx.waitUntil((async () => {
    try {
      const file = row.bytes ? { name: row.file_name, type: row.file_type, bytes: new Uint8Array(row.bytes) } : null;
      await tell('POST', mine, parse(row.message) || {}, file);
      await env.DB.prepare('DELETE FROM discord_asks WHERE id = ?').bind(id).run();
      await fetch(`${mine}/messages/@original`, { method: 'DELETE' }).catch(() => {});
    } catch (err) {
      console.error(`[eclipse] Discord post: ${err && err.message ? err.message : err}`);
      await env.DB.prepare("UPDATE discord_asks SET state = 'shown' WHERE id = ? AND state = 'posting'").bind(id).run();
      await tell('PATCH', `${mine}/messages/@original`, { content: 'Discord didn’t take that. Press **Post** to try again.' }).catch(() => {});
    }
  })());
  return json({ type: 6 }); // nothing to show yet: the post follows
}

/** POST /api/discord/interactions: everything Discord sends. */
async function interactions(request, env, url, ctx) {
  const text = await request.text();
  if (text.length > 512 * 1024 || !(await genuine(request, env, text))) return new Response('invalid request signature', { status: 401 });
  const i = parse(text);
  if (!i) return new Response('expected JSON', { status: 400 });
  if (i.type === 1) {
    // Discord checking the address is Eclipse's: it asks when the address is saved, and now and then after.
    ctx.waitUntil(env.DB.prepare("INSERT INTO site (k, v) VALUES ('discord_reached', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(String(Date.now())).run().catch(() => {}));
    return json({ type: 1 });
  }
  const user = (i.member && i.member.user) || i.user || {};
  if (i.type === 2) return command(i, env, url, ctx, user);
  if (i.type === 4) return suggest(i, env, url, user);
  if (i.type === 3 && String((i.data && i.data.custom_id) || '').startsWith('post:')) return post(i, env, url, ctx, user);
  return whisper('Eclipse doesn’t know what to do with that.');
}

// ---------------------------------------------------------------------------
// What Eclipse's own devices ask
// ---------------------------------------------------------------------------

/**
 * GET /api/discord/asks?device=…: the commands waiting for this person, each
 * handed to one device only. With none, the question is kept open a while, so
 * a command reaches an open Eclipse within a second or two without it asking
 * over and over. `again` is how many seconds to leave before asking again.
 */
async function waiting(env, who, url) {
  const device = url.searchParams.get('device') || '';
  if (!is('device', device)) throw new Refusal(400, 'Which device?');
  const me = await env.DB.prepare('SELECT discord_at FROM accounts WHERE id = ?').bind(who.account).first();
  // Someone who has never added Eclipse to Discord: nothing can be waiting, so their devices look in rarely.
  if (!ready(env) || !me || !me.discord_at) return json({ asks: [], again: IDLE_AGAIN });
  const until = Date.now() + HOLD_MS;
  await env.DB.prepare('INSERT INTO discord_open (account, device, t) VALUES (?1, ?2, ?3) ON CONFLICT (account, device) DO UPDATE SET t = excluded.t').bind(who.account, device, Date.now()).run();
  for (;;) {
    const any = await env.DB.prepare("SELECT 1 AS x FROM discord_asks WHERE account = ? AND state = 'waiting' LIMIT 1").bind(who.account).first();
    if (any) {
      const took = await env.DB.prepare("UPDATE discord_asks SET state = 'drawing', device = ?2 WHERE account = ?1 AND state = 'waiting' RETURNING id, kind, opts").bind(who.account, device).all();
      if (took.results.length) return json({ asks: took.results.map((r) => ({ id: r.id, kind: r.kind, opts: parse(r.opts) || {}, name: who.name })), again: 0 });
    }
    if (Date.now() + LOOK_EVERY > until) return json({ asks: [], again: 0 });
    await sleep(LOOK_EVERY);
  }
}

/** DELETE /api/discord/asks?device=…: this device is closing, or no longer draws for Discord. */
async function closed(env, who, url) {
  await env.DB.prepare('DELETE FROM discord_open WHERE account = ? AND device = ?').bind(who.account, url.searchParams.get('device') || '').run();
  return json({ ok: true });
}

/**
 * POST /api/discord/asks/<id>?device=…: the card a device drew (the picture
 * itself, as the request's body), or { fail } when it couldn't, which is
 * answered in words instead.
 */
async function drawn(request, env, who, url, id) {
  const device = url.searchParams.get('device') || '';
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (!FILE_TYPES[type]) {
    await body(request, 4096);
    const row = await env.DB.prepare("SELECT id, account, kind, opts, app, token, (SELECT name FROM accounts WHERE id = discord_asks.account) AS name FROM discord_asks WHERE id = ? AND account = ? AND device = ? AND state = 'drawing'").bind(id, who.account, device).first();
    if (row) await inWords(env, url, { ...row, opts: parse(row.opts) || {} });
    return json({ ok: true });
  }
  const bytes = await request.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_FILE) throw new Refusal(413, 'That card is too large to send.');
  const name = `eclipse-${id.slice(0, 6)}.${FILE_TYPES[type]}`;
  const row = await env.DB.prepare(
    "UPDATE discord_asks SET state = 'shown', message = '{}', file_name = ?4, file_type = ?5, bytes = ?6 WHERE id = ?1 AND account = ?2 AND device = ?3 AND state = 'drawing' RETURNING app, token",
  ).bind(id, who.account, device, name, type, bytes).first();
  // Too late (it was answered in words meanwhile), or not this device's to draw.
  if (!row) return json({ ok: false, late: true });
  try {
    await tell('PATCH', original(env, url, row.app, row.token), { content: NOTES.card, components: postButton(id) }, { name, type, bytes });
  } catch (err) {
    console.error(`[eclipse] Discord preview: ${err.message}`);
    throw new Refusal(502, 'Discord didn’t take the card.');
  }
  return json({ ok: true });
}

/** GET /api/discord: how Eclipse in Discord stands for this person (and, for the owner, for the site). */
async function status(env, who, url) {
  const [me, linked, site] = await env.DB.batch([
    env.DB.prepare('SELECT discord_at FROM accounts WHERE id = ?').bind(who.account),
    env.DB.prepare("SELECT 1 AS x FROM identities WHERE account = ?1 AND provider IN ('discord', ?2) LIMIT 1").bind(who.account, standIn(env, url)),
    env.DB.prepare("SELECT k, v FROM site WHERE k IN ('discord_command', 'discord_reached')"),
  ]);
  const known = Object.fromEntries(site.results.map((r) => [r.k, r.v]));
  const app = is('discord', env.DISCORD_CLIENT_ID) ? String(env.DISCORD_CLIENT_ID) : '';
  return json({
    // A command registered before the last change still works, without what's new in it, until the owner registers it again.
    ready: ready(env) && Number(known.discord_command) > 0,
    linked: Boolean(linked.results[0]),
    used: Boolean(me.results[0] && me.results[0].discord_at),
    // Adds it to the person's own Discord account (1), with nothing but its commands.
    add: app ? `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: app, integration_type: '1', scope: 'applications.commands' })}` : '',
    owner: who.owner ? {
      app,
      key: is('key', env.DISCORD_PUBLIC_KEY),
      secret: Boolean(env.DISCORD_CLIENT_SECRET),
      registered: Number(known.discord_command) === VERSION,
      outdated: Boolean(known.discord_command) && Number(known.discord_command) !== VERSION,
      reached: Number(known.discord_reached) || 0,
      endpoint: `${url.origin}/api/discord/interactions`,
    } : null,
  });
}

/** POST /api/discord/on: this person is adding Eclipse to Discord, so their open devices start waiting for it. */
async function on(env, who) {
  await env.DB.prepare('UPDATE accounts SET discord_at = ? WHERE id = ? AND discord_at = 0').bind(Date.now(), who.account).run();
  return json({ ok: true });
}

/**
 * POST /api/discord/setup (the owner): tell Discord about the /eclipse
 * command. The site asks as the application itself, with the same ID and
 * secret it signs people in with; only this one command is touched.
 */
async function setup(env, who, url) {
  if (!who.owner) throw new Refusal(403, 'Only the owner of this Eclipse can set up Discord.');
  if (!is('discord', env.DISCORD_CLIENT_ID) || !env.DISCORD_CLIENT_SECRET) throw new Refusal(400, 'This site has no Discord application yet. Set up signing in with Discord first.');
  const api = apiOf(env, url);
  const asked = await fetch(`${api}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${btoa(`${env.DISCORD_CLIENT_ID}:${env.DISCORD_CLIENT_SECRET}`)}` },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'applications.commands.update' }),
  });
  const grant = asked.ok ? await asked.json().catch(() => null) : null;
  if (!grant || !grant.access_token) {
    console.error(`[eclipse] Discord setup: the token request answered ${asked.status}`);
    throw new Refusal(502, `Discord didn’t let the site in (it answered ${asked.status}). Check the application’s ID and secret.`);
  }
  const made = await fetch(`${api}/applications/${env.DISCORD_CLIENT_ID}/commands`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${grant.access_token}` },
    body: JSON.stringify(COMMAND),
  });
  if (!made.ok) {
    const why = (await made.text().catch(() => '')).slice(0, 300);
    console.error(`[eclipse] Discord setup: registering answered ${made.status}: ${why}`);
    throw new Refusal(502, `Discord didn’t take the command (it answered ${made.status}).`);
  }
  await env.DB.prepare("INSERT INTO site (k, v) VALUES ('discord_command', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v").bind(String(VERSION)).run();
  return status(env, who, url);
}

/** What goes with an account when it is deleted. */
export const forgetDiscord = (env, account) => [
  env.DB.prepare('DELETE FROM discord_asks WHERE account = ?').bind(account),
  env.DB.prepare('DELETE FROM discord_open WHERE account = ?').bind(account),
];

/** Everything under /api/discord, or null when it's something else. */
export async function discord(request, env, url, ctx) {
  const path = url.pathname;
  if (path !== '/api/discord' && !path.startsWith('/api/discord/')) return null;
  const get = request.method === 'GET';
  const isPost = request.method === 'POST';
  if (path === '/api/discord/interactions') return isPost ? interactions(request, env, url, ctx) : null;
  const who = await signedIn(request, env, url);
  if (path === '/api/discord' && get) return status(env, who, url);
  if (path === '/api/discord/on' && isPost) return on(env, who);
  if (path === '/api/discord/setup' && isPost) return setup(env, who, url);
  if (path === '/api/discord/asks') return get ? waiting(env, who, url) : request.method === 'DELETE' ? closed(env, who, url) : null;
  const one = /^\/api\/discord\/asks\/([^/]{1,60})$/.exec(path);
  if (one && isPost && is('code', one[1])) return drawn(request, env, who, url, one[1]);
  return null;
}
