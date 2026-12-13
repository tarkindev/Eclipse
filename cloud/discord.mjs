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
import { signedIn } from './auth.mjs';
import { playingNow } from './friends.mjs';

const API = 'https://discord.com/api/v10';
const EPHEMERAL = 64;                   // a message only the person who asked can see
const VERSION = 1;                      // of COMMAND: registering again is offered when it changes
const DEVICE = /^[0-9a-f]{8}$/;
const ASK = /^[A-Za-z0-9_-]{10,40}$/;
const SNOWFLAKE = /^\d{5,25}$/;
const HOLD_MS = 22_000;                 // how long a device's question is kept open (its own patience is 30 s)
const LOOK_EVERY = 1500;
const OPEN_MS = 40_000;                 // a device that asked this recently is open
const TAKE_WITHIN = 6000;               // an open device takes a command within this, or the site answers in words
const DRAW_WITHIN = 20_000;             // and has drawn it within this (the device itself gives up sooner: src/core/discordshare.js)
const KEEP_MS = 20 * 60_000;
const IDLE_AGAIN = 300;                 // seconds until a device asks again, for someone who has never used Discord
const MAX_FILE = 1_900_000;             // the database takes 2 MB a row
const FILE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg' };
const FORMATS = ['wide', 'square', 'story'];
const THEMES = ['dark', 'light'];
const RATING_WORDS = ['', 'Awful', 'Bad', 'Poor', 'Weak', 'Okay', 'Decent', 'Good', 'Great', 'Excellent', 'Masterpiece'];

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
  ],
};

const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const https = (s) => (/^https:\/\/[a-z0-9.-]+\//i.test(String(s || '')) ? String(s).slice(0, 600) : '');
const parse = (text) => { try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unhex = (s) => Uint8Array.from(s.match(/../g), (b) => parseInt(b, 16));
/** Words as Discord shows them plainly: its own marks (bold, links and so on) written out. */
const md = (s) => String(s || '').replace(/([\\*_~`|[\]()<>#])/g, '\\$1');
const stars = (r) => '★'.repeat(Math.floor(r / 2)) + (r % 2 ? '½' : '');
const outOf5 = (r) => (r / 2).toFixed(1).replace(/\.0$/, '');
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const folded = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/** An album's name as the library keys it. The same as `normalize` in src/core/musicbrainz.js: change them together. */
const normalize = (s) => folded(s)
  .replace(/\s*[([].*?(deluxe|remaster|edition|expanded|anniversary|version|bonus).*?[)\]]/g, '')
  .replace(/&/g, 'and').replace(/^the\s+/, '').replace(/[^a-z0-9]+/g, '');
const albumKey = (artist, title) => `${normalize(artist)}|${normalize(title)}`;

const ready = (env) => /^[0-9a-f]{64}$/i.test(String(env.DISCORD_PUBLIC_KEY || '')) && SNOWFLAKE.test(String(env.DISCORD_CLIENT_ID || ''));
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
  if (!/^[0-9a-f]{64}$/i.test(key) || !/^[0-9a-f]{128}$/i.test(signature) || !time || time.length > 40) return false;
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
  if (!SNOWFLAKE.test(discordId)) return null;
  const also = standIn(env, url);
  return env.DB.prepare("SELECT i.account, a.name FROM identities i JOIN accounts a ON a.id = i.account WHERE i.subject = ?1 AND i.provider IN ('discord', ?2)").bind(discordId, also).first();
}

// What is read of each part of an album. A picture kept on the person's own devices can't be shown; the one found for the album can.
const READ = {
  info: (o) => ({ title: clean(o.title, 300), artist: clean(o.artist, 300), key: clean(o.key, 400), year: Number(o.year) || null }),
  rating: (o) => ({ rating: Math.max(0, Math.min(10, Math.round(Number(o.rating) || 0))), ratedAt: Number(o.ratedAt) || 0 }),
  genres: (o) => ({ genres: Array.isArray(o.genres) ? o.genres.slice(0, 12).map((g) => clean(g && g.name, 60)).filter(Boolean) : [] }),
  cover: (o) => ({ image: https(o.image) || https(o.autoImage) }),
  review: (o) => ({ review: clean(o.review, 5000) }),
};
/** Parts only the person changes: one of these newer than an album's removal means it is still theirs (as in src/core/sync.js). */
const YOURS = ['rating', 'review', 'songs'];

/** A person's albums as their devices last synced them, by id. `only` is one album's id. */
async function albumsOf(env, account, parts, only = '') {
  const read = parts.map((p) => `'${p}'`).join(', ');
  const rows = await env.DB.prepare(
    `SELECT id, part, t, CASE WHEN part IN (${read}) THEN v END AS v FROM items
     WHERE account = ?1 AND kind = 'album' AND part IN (${read}, 'gone', 'rating', 'review', 'songs') AND (?2 = '' OR id = ?2)`,
  ).bind(account, only).all();
  const seen = new Map();
  for (const r of rows.results) {
    const a = seen.get(r.id) || { album: { id: r.id, genres: [], rating: 0, image: '' }, gone: 0, yours: 0 };
    seen.set(r.id, a);
    if (r.part === 'gone') a.gone = r.t;
    if (YOURS.includes(r.part)) a.yours = Math.max(a.yours, r.t);
    const o = r.v == null ? null : parse(r.v);
    if (o && READ[r.part]) Object.assign(a.album, READ[r.part](o));
  }
  const out = new Map();
  for (const [id, a] of seen) if (a.album.title && a.album.artist && !(a.gone && a.yours <= a.gone)) out.set(id, a.album);
  return out;
}

/** Rated albums whose title or artist has what was typed, the latest rated first. */
async function search(env, account, typed, max) {
  const q = folded(clean(typed, 80));
  // The database narrows it roughly (it sees the album's details as text); the names are then checked here.
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await env.DB.prepare(
    `SELECT i.id, i.v, r.v AS rated FROM items i
     JOIN items r ON r.account = i.account AND r.kind = 'album' AND r.id = i.id AND r.part = 'rating'
     WHERE i.account = ?1 AND i.kind = 'album' AND i.part = 'info' AND (?2 = '%%' OR i.v LIKE ?2 ESCAPE '\\')
       AND NOT EXISTS (SELECT 1 FROM items g WHERE g.account = i.account AND g.kind = 'album' AND g.id = i.id AND g.part = 'gone' AND g.t >= r.t)
     ORDER BY r.t DESC LIMIT 300`,
  ).bind(account, like).all();
  const out = [];
  for (const r of rows.results) {
    const info = parse(r.v);
    const rated = parse(r.rated);
    if (!info || !rated || !(Number(rated.rating) > 0)) continue;
    const a = { id: r.id, ...READ.info(info), ...READ.rating(rated) };
    if (!a.title || !a.artist || (q && !folded(`${a.title} ${a.artist}`).includes(q))) continue;
    out.push(a);
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The answer in words, for when no Eclipse is open to draw the card
// ---------------------------------------------------------------------------

const brand = (extra = '') => ({ text: [extra, 'Eclipse'].filter(Boolean).join(' · ') });
const line = (a) => `${stars(a.rating)} ${md(clip(a.title, 80))}, by ${md(clip(a.artist, 60))}`;

async function albumWords(env, ask, o) {
  const a = (await albumsOf(env, ask.account, ['info', 'rating', 'genres', 'cover', ...(o.review ? ['review'] : [])], o.album)).get(o.album);
  if (!a) throw new Refusal(404, 'That album isn’t in your library any more.');
  if (!a.rating) throw new Refusal(400, `Rate ${clip(a.title, 100)} in Eclipse to share it.`);
  return { message: { embeds: [{
    author: { name: clip(`${ask.name}’s rating`, 250) },
    title: clip(a.title, 250),
    description: [
      `by ${md(clip(a.artist, 300))}`,
      `${stars(a.rating)}  ${RATING_WORDS[a.rating]}, ${outOf5(a.rating)} out of 5`,
      o.review && a.review ? `\n“${md(clip(a.review, 1500))}”` : '',
    ].filter(Boolean).join('\n'),
    ...(a.image ? { thumbnail: { url: a.image } } : {}),
    footer: brand([a.year, ...a.genres.slice(0, 2)].filter(Boolean).join(', ')),
  }] } };
}

async function tasteWords(env, ask, o, title) {
  const rated = [...(await albumsOf(env, ask.account, ['info', 'rating', 'genres', 'cover'])).values()].filter((a) => a.rating);
  if (rated.length < 3) throw new Refusal(400, `Rate at least 3 albums in Eclipse to share your taste${rated.length ? ` (you have ${rated.length})` : ''}.`);
  const counts = new Map();
  for (const a of rated) for (const g of a.genres.slice(0, 4)) counts.set(g, (counts.get(g) || 0) + 1);
  const genres = [...counts].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, 5);
  const best = [...rated].sort((x, y) => y.rating - x.rating || y.ratedAt - x.ratedAt).slice(0, 5);
  const mean = rated.reduce((n, a) => n + a.rating, 0) / rated.length / 2;
  const cover = best.find((a) => a.image);
  return { message: { embeds: [{
    title: clip(title(ask.name), 250),
    description: `**${plural(rated.length, 'album', 'albums')}** rated · **${mean.toFixed(2)}★** on average`,
    fields: [
      ...(genres.length ? [{ name: 'Top genres', value: genres.map(([g, n]) => `${md(g)} (${n})`).join('\n'), inline: true }] : []),
      { name: 'Highest rated', value: clip(best.map(line).join('\n'), 1000), inline: true },
    ],
    ...(cover ? { thumbnail: { url: cover.image } } : {}),
    footer: brand(),
  }] } };
}

async function matchWords(env, ask, o) {
  // Of a friend, only what friends are shown anywhere: albums with ratings (cloud/friends.mjs).
  const [mine, theirs] = await Promise.all([albumsOf(env, ask.account, ['info', 'rating', 'cover']), albumsOf(env, o.friend, ['info', 'rating'])]);
  const byKey = new Map();
  for (const a of theirs.values()) byKey.set(a.key || albumKey(a.artist, a.title), a);
  const shared = [];
  for (const m of mine.values()) { const t = byKey.get(m.key || albumKey(m.artist, m.title)); if (t) shared.push({ m, t }); }
  const both = shared.filter((x) => x.m.rating && x.t.rating).sort((x, y) => (y.m.rating + y.t.rating) - (x.m.rating + x.t.rating));
  const cover = (both[0] || shared[0] || { m: {} }).m.image;
  return { message: { embeds: [{
    title: clip(`${ask.name} & ${o.name}`, 250),
    description: `**${plural(shared.length, 'album', 'albums')}** in common · **${both.length.toLocaleString('en-US')}** rated by both`,
    fields: both.length ? [{ name: 'We both love', value: clip(both.slice(0, 5).map(({ m, t }) => `${md(clip(m.title, 70))}, by ${md(clip(m.artist, 50))}: ${stars(m.rating)} and ${stars(t.rating)}`).join('\n'), 1000) }] : [],
    ...(cover ? { thumbnail: { url: cover } } : {}),
    footer: brand('Taste match'),
  }] } };
}

async function playingWords(env, ask, o) {
  const s = o.song;
  const a = o.album ? (await albumsOf(env, ask.account, ['info', 'rating', 'cover'], o.album)).get(o.album) : null;
  // The song's own picture when any device can load it by its address, then the one the playing device sent, then the album's cover.
  let file = null;
  if (!s.image && o.artKey) {
    const row = await env.DB.prepare('SELECT art FROM playing WHERE account = ? AND device = ? AND art_key = ?').bind(ask.account, o.device, o.artKey).first();
    if (row && row.art) file = { name: 'playing.jpg', type: 'image/jpeg', bytes: new Uint8Array(row.art) };
  }
  const picture = s.image || (file ? 'attachment://playing.jpg' : a ? a.image : '');
  return { file, message: { embeds: [{
    author: { name: clip(`${ask.name} is playing`, 250) },
    title: clip(s.title, 250),
    description: [
      s.artist ? `by ${md(clip(s.artist, 300))}` : '',
      s.album ? `on ${md(clip(s.album, 300))}` : '',
      a && a.rating ? `${stars(a.rating)}  the album, ${outOf5(a.rating)} out of 5` : '',
    ].filter(Boolean).join('\n') || undefined,
    ...(picture ? { thumbnail: { url: picture } } : {}),
    footer: brand(),
  }] } };
}

const WORDS = {
  album: albumWords,
  taste: (env, ask, o) => tasteWords(env, ask, o, (name) => `${name}’s taste`),
  map: (env, ask, o) => tasteWords(env, ask, o, (name) => `${name}’s taste`),
  match: matchWords,
  playing: playingWords,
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
    const typed = clean(opt.album, 120);
    // What was picked from the suggestions is an album's id; anything else is what was typed.
    const picked = /^[\w .:|+@-]{1,100}$/.test(typed) ? (await albumsOf(env, who.account, ['info', 'rating'], typed)).get(typed) : null;
    const a = picked || (typed ? (await search(env, who.account, typed, 1))[0] : null);
    if (!a) throw new Refusal(404, typed ? `No album you’ve rated matches “${clip(typed, 80)}”. Pick one from the suggestions as you type.` : 'Which album?');
    if (!a.rating) throw new Refusal(400, `Rate ${clip(a.title, 100)} in Eclipse to share it.`);
    return { album: a.id, review: opt.review === true };
  },
  async taste() { return {}; },
  async map() { return {}; },
  async match(env, url, who, opt, i, user) {
    const id = String(opt.friend || '');
    const named = (((i.data.resolved || {}).users || {})[id]) || {};
    const name = clean(named.global_name || named.username, 60) || 'They';
    if (id === String(user.id)) throw new Refusal(400, 'Pick a friend to match with, not yourself.');
    const them = await accountOf(env, url, id);
    if (!them) throw new Refusal(404, `${name} isn’t on this Eclipse, or doesn’t sign in to it with Discord.`);
    const friends = await env.DB.prepare('SELECT 1 AS x FROM friends WHERE account = ? AND friend = ?').bind(who.account, them.account).first();
    if (!friends) throw new Refusal(403, `You and ${them.name} aren’t friends on Eclipse yet. Send them your friend link from Import & share.`);
    return { friend: them.account, name: them.name };
  },
  async playing(env, url, who) {
    const p = await playingNow(env, who.account);
    if (!p) throw new Refusal(404, 'Nothing is playing that Eclipse knows of. It sees what you play while it’s open.');
    const key = p.album ? albumKey(p.albumArtist || p.artist, p.album) : '';
    const found = key.length > 1 ? await env.DB.prepare("SELECT id FROM items WHERE account = ? AND kind = 'album' AND part = 'info' AND v LIKE ? LIMIT 1").bind(who.account, `%"key":"${key}"%`).first() : null;
    return { song: { title: p.title, artist: p.artist, album: p.album, image: p.image }, device: p.device, artKey: p.artKey, album: found ? found.id : '' };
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
  const opts = { ...about, format: FORMATS.includes(opt.format) ? opt.format : 'wide', theme: THEMES.includes(opt.theme) ? opt.theme : 'dark' };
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

/** As an album's name is typed: up to 25 of the person's rated albums to pick from. */
async function suggest(i, env, url, user) {
  const who = await accountOf(env, url, String(user.id || ''));
  const sub = ((i.data && i.data.options) || [])[0] || {};
  const typing = (sub.options || []).find((o) => o.focused);
  if (!who || !typing) return json({ type: 8, data: { choices: [] } });
  const found = await search(env, who.account, typing.value, 25);
  return json({ type: 8, data: { choices: found.filter((a) => a.id.length <= 100).map((a) => ({ name: clip(`${a.title} · ${a.artist}`, 100), value: a.id })) } });
}

/** Post was pressed under a preview: the same thing goes to the chat, and the preview goes away. */
async function post(i, env, url, ctx, user) {
  const id = String((i.data && i.data.custom_id) || '').slice(5);
  const who = await accountOf(env, url, String(user.id || ''));
  const row = who && ASK.test(id)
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
  if (!DEVICE.test(device)) throw new Refusal(400, 'Which device?');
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
  const app = SNOWFLAKE.test(String(env.DISCORD_CLIENT_ID || '')) ? String(env.DISCORD_CLIENT_ID) : '';
  return json({
    ready: ready(env) && Number(known.discord_command) === VERSION,
    linked: Boolean(linked.results[0]),
    used: Boolean(me.results[0] && me.results[0].discord_at),
    // Adds it to the person's own Discord account (1), with nothing but its commands.
    add: app ? `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: app, integration_type: '1', scope: 'applications.commands' })}` : '',
    owner: who.owner ? {
      app,
      key: /^[0-9a-f]{64}$/i.test(String(env.DISCORD_PUBLIC_KEY || '')),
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
  if (!SNOWFLAKE.test(String(env.DISCORD_CLIENT_ID || '')) || !env.DISCORD_CLIENT_SECRET) throw new Refusal(400, 'This site has no Discord application yet. Set up signing in with Discord first.');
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
  if (one && isPost && ASK.test(one[1])) return drawn(request, env, who, url, one[1]);
  return null;
}
