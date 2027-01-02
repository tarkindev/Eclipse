'use strict';

// Checks of the /eclipse command (cloud/discord.mjs): that only Discord's own
// signed requests are taken, who a Discord account is, what an open device is
// handed and what comes of its card, the answer in words when no device draws
// one, and that nothing reaches a chat before Post. Discord itself is played
// by this script: it signs the commands with a key made for the occasion, and
// listens where the site would otherwise send to Discord.
//
//   node cloud/serve.js --discord-check     (a database of its own, new each time)
//   node cloud/checks/discord.js
//
// It takes about a minute and a half: it waits out a device's open question, and a device that never answers.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const SITE = process.argv[2] || 'http://127.0.0.1:8787';
const APP_BACK = 'http://127.0.0.1:43827/callback';
const told = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '.wrangler', 'discord-check.json'), 'utf8'));
const key = crypto.createPrivateKey(told.privateKey);
const OWNER = '100000000000000001';
const FRIEND = '100000000000000002';
const LONER = '100000000000000003';
const STRANGER = '100000000000000009';

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (buf) => buf.toString('base64url');

// --- Discord's side: what the site sends it ---------------------------------
const got = []; // { method, path, json, file }
const discord = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    const type = req.headers['content-type'] || '';
    const entry = { method: req.method, path: req.url, auth: req.headers.authorization || '', json: null, file: null };
    if (type.startsWith('multipart/form-data')) {
      const text = raw.toString('latin1');
      const payload = /name="payload_json"\r\n(?:[^\r\n]+\r\n)*\r\n([\s\S]*?)\r\n--/.exec(text);
      entry.json = payload ? JSON.parse(Buffer.from(payload[1], 'latin1').toString('utf8')) : null;
      const file = /name="files\[0\]"; filename="([^"]+)"\r\nContent-Type: ([^\r\n]+)\r\n\r\n/.exec(text);
      if (file) entry.file = { name: file[1], type: file[2], png: text.slice(file.index + file[0].length, file.index + file[0].length + 4) === '\x89PNG' };
    } else if (type.startsWith('application/json')) {
      entry.json = JSON.parse(raw.toString('utf8') || 'null');
    } else {
      entry.form = raw.toString('utf8');
    }
    got.push(entry);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/oauth2/token') return res.end(JSON.stringify({ access_token: 'granted', token_type: 'Bearer', expires_in: 600 }));
    if (req.method === 'DELETE') { res.statusCode = 204; return res.end(); }
    return res.end(JSON.stringify({ id: '1' }));
  });
});
/** The next thing the site sends that fits, within a time. */
async function sent(fits, within = 5000) {
  const until = Date.now() + within;
  for (;;) {
    const i = got.findIndex(fits);
    if (i >= 0) return got.splice(i, 1)[0];
    if (Date.now() > until) return null;
    await sleep(100);
  }
}

// --- Discord's side: what it sends the site ---------------------------------
let n = 0;
async function interact(i, { sign = true, tamper = false } = {}) {
  const text = JSON.stringify({ id: String(++n), application_id: told.app, token: `token-${n}`, ...i });
  const time = String(Math.floor(Date.now() / 1000));
  const headers = { 'Content-Type': 'application/json' };
  if (sign) {
    headers['X-Signature-Timestamp'] = time;
    headers['X-Signature-Ed25519'] = crypto.sign(null, Buffer.from(time + (tamper ? `${text} ` : text)), key).toString('hex');
  }
  const res = await fetch(`${SITE}/api/discord/interactions`, { method: 'POST', headers, body: text });
  return { status: res.status, token: `token-${n}`, ...(await res.json().catch(() => ({}))) };
}
const by = (user) => ({ member: { user: { id: user, username: `user${user.slice(-1)}` } } });
const run = (user, sub, options = [], resolved) => interact({ type: 2, ...by(user), data: { name: 'eclipse', options: [{ type: 1, name: sub, options }], ...(resolved ? { resolved } : {}) } });
const press = (user, id) => interact({ type: 3, ...by(user), data: { custom_id: id, component_type: 2 } });
const edited = (token) => (e) => e.method === 'PATCH' && e.path === `/webhooks/${told.app}/${token}/messages/@original`;
const buttonOf = (e) => (e && e.json && e.json.components && e.json.components[0] && e.json.components[0].components[0].custom_id) || '';

// --- Eclipse's own devices ---------------------------------------------------
async function signIn(name, invite = '') {
  const verifier = b64(crypto.randomBytes(32));
  const challenge = b64(crypto.createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({ provider: 'dev', name, app: APP_BACK, challenge, state: 'st' });
  if (invite) q.set('invite', invite);
  const a = await fetch(`${SITE}/api/auth/start?${q}`, { redirect: 'manual' });
  const cookie = (a.headers.get('set-cookie') || '').split(';')[0];
  const b = await fetch(a.headers.get('location'), { redirect: 'manual', headers: { Cookie: cookie } });
  const back = new URL(b.headers.get('location'));
  if (back.searchParams.get('error')) throw new Error(`sign-in as ${name}: ${back.searchParams.get('error')}`);
  const t = await fetch(`${SITE}/api/auth/token`, { method: 'POST', body: JSON.stringify({ code: back.searchParams.get('code'), verifier }) });
  return (await t.json()).token;
}
const as = (token) => async (p, init = {}) => {
  const res = await fetch(`${SITE}${p}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};
const post = (b) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) });
const album = (id, title, artist, rating, extra = {}) => {
  const t = Date.now() - 1000;
  const k = `${artist}|${title}`.toLowerCase().replace(/[^a-z0-9|]+/g, '');
  return [
    ['album', id, 'info', t, JSON.stringify({ title, artist, key: k, year: 1999, type: 'Album' })],
    ...(rating ? [['album', id, 'rating', t, JSON.stringify({ rating, ratedAt: t })]] : []),
    ['album', id, 'genres', t, JSON.stringify({ genres: [{ name: 'dream pop', w: 1 }, { name: 'shoegaze', w: 1 }] })],
    ['album', id, 'cover', t, JSON.stringify({ image: 'eclipse-cover://local/aaaa.jpg', autoImage: `https://covers.example/${id}.jpg` })],
    ...(extra.review ? [['album', id, 'review', t, JSON.stringify({ review: extra.review })]] : []),
  ];
};
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(2000)]);

(async () => {
  await new Promise((r) => discord.listen(Number(new URL(told.api).port), '127.0.0.1', r));

  // Who is who: the owner, a friend of theirs (by invite), someone who is nobody's friend, and a Discord account Eclipse has never seen.
  const owner = as(await signIn(OWNER));
  const me = await owner('/api/me');
  if (!me.account || !me.account.owner) { console.log('This needs a database nobody has signed in to: start the site again with --discord-check.'); process.exit(1); }
  const invite = async () => (await owner('/api/invites', { method: 'POST' })).invites[0].code;
  const friend = as(await signIn(FRIEND, await invite()));
  const loner = as(await signIn(LONER, await invite()));
  const lonerId = (await loner('/api/me')).account.id;
  await owner(`/api/friends/${lonerId}`, { method: 'DELETE' }); // an invite makes friends; this one isn't any more
  await owner('/api/sync', post({ items: [
    ...album('a1', 'Loveless *Deluxe*', 'My Bloody Valentine', 10, { review: 'Still the one.' }),
    ...album('a2', 'Souvlaki', 'Slowdive', 9),
    ...album('a3', 'Heaven or Las Vegas', 'Cocteau Twins', 8),
    ...album('a4', 'Unrated Thing', 'Somebody', 0),
    ...album('a5', 'Gone Record', 'Nobody', 7),
    ['album', 'a5', 'gone', Date.now(), '1'],
  ] }));
  await friend('/api/sync', post({ items: [...album('f1', 'Souvlaki', 'Slowdive', 10), ...album('f2', 'Nowhere', 'Ride', 8)] }));

  // Only Discord's own requests.
  check('a request with no signature is refused', (await interact({ type: 1 }, { sign: false })).status === 401);
  check('a request whose body was changed is refused', (await interact({ type: 1 }, { tamper: true })).status === 401);
  check('a status page is not for everyone', (await fetch(`${SITE}/api/discord`)).status === 401);

  // Setting it up: the owner's, and only the owner's.
  let st = await owner('/api/discord');
  check('before setup: not ready, and the owner is told where Discord should send', st.ready === false && st.owner && st.owner.registered === false && st.owner.reached === 0 && st.owner.endpoint === `${SITE}/api/discord/interactions`, JSON.stringify(st.owner));
  check('a friend sees no setup', (await friend('/api/discord')).owner === null);
  check('a friend can’t register the command', (await friend('/api/discord/setup', post())).status === 403);
  st = await owner('/api/discord/setup', post());
  const grant = await sent((e) => e.path === '/oauth2/token');
  const made = await sent((e) => e.method === 'POST' && e.path === `/applications/${told.app}/commands`);
  check('setup asks Discord as the application, for its commands only', Boolean(grant) && grant.auth === `Basic ${Buffer.from(`${told.app}:check`).toString('base64')}` && /scope=applications\.commands\.update/.test(grant.form));
  check('setup registers /eclipse for a person’s own account, everywhere', Boolean(made) && made.auth === 'Bearer granted' && made.json.name === 'eclipse' && made.json.integration_types.includes(1) && made.json.contexts.join() === '0,1,2' && made.json.options.map((o) => o.name).join() === 'album,taste,map,match,playing,list', made && JSON.stringify(made.json.options.map((o) => o.name)));
  check('after setup: ready', st.ready === true && st.owner.registered === true);
  check('Discord’s check of the address is answered', (await interact({ type: 1 })).type === 1);
  await sleep(300);
  st = await owner('/api/discord');
  check('and noted', st.owner.reached > 0);
  check('the link adds it to a person’s own account', /integration_type=1/.test(st.add) && /scope=applications\.commands/.test(st.add) && st.add.includes(`client_id=${told.app}`), st.add);

  // Who is asking.
  const nobody = await run(STRANGER, 'taste');
  check('a Discord account Eclipse doesn’t know is told so, alone', nobody.type === 4 && nobody.data.flags === 64 && /Sign in to Eclipse/.test(nobody.data.content), JSON.stringify(nobody.data));

  // Picking an album.
  const typing = (value) => interact({ type: 4, ...by(OWNER), data: { name: 'eclipse', options: [{ type: 1, name: 'album', options: [{ type: 3, name: 'album', value, focused: true }] }] } });
  let choices = (await typing('')).data.choices;
  check('suggestions are the rated albums that are still there', choices.map((c) => c.value).sort().join() === 'a1,a2,a3', JSON.stringify(choices));
  choices = (await typing('slow')).data.choices;
  check('typing narrows them, by artist too', choices.length === 1 && choices[0].value === 'a2' && choices[0].name === 'Souvlaki · Slowdive', JSON.stringify(choices));
  check('an unrated album is refused, alone', /Rate Unrated Thing/.test((await run(OWNER, 'album', [{ name: 'album', value: 'a4' }])).data.content));
  check('an album that isn’t there is refused', /No album you’ve rated matches/.test((await run(OWNER, 'album', [{ name: 'album', value: 'zzzz' }])).data.content));

  // No Eclipse open: the answer in words, to the person alone, then Post.
  let r = await run(OWNER, 'album', [{ name: 'album', value: 'a1' }, { name: 'review', value: true }]);
  check('a command is acknowledged to the person alone', r.type === 5 && r.data.flags === 64, JSON.stringify(r));
  let preview = await sent(edited(r.token));
  const e1 = preview && preview.json.embeds && preview.json.embeds[0];
  check('with no Eclipse open it is answered in words', Boolean(e1) && e1.title === 'Loveless *Deluxe*' && /★★★★★ {2}Masterpiece, 5 out of 5/.test(e1.description) && /by My Bloody Valentine/.test(e1.description), e1 && e1.description);
  check('with the review that was asked for, and the cover any device can load', Boolean(e1) && /Still the one\./.test(e1.description) && e1.thumbnail.url === 'https://covers.example/a1.jpg');
  check('the preview says so and carries Post', Boolean(preview) && /Only you can see this/.test(preview.json.content) && /isn’t open/.test(preview.json.content) && buttonOf(preview).startsWith('post:'));
  check('nothing else was sent to Discord', got.length === 0, JSON.stringify(got.map((e) => `${e.method} ${e.path}`)));
  check('someone else pressing Post gets nothing', (await press(FRIEND, buttonOf(preview))).type === 7);
  let p = await press(OWNER, buttonOf(preview));
  let posted = await sent((e) => e.method === 'POST' && e.path === `/webhooks/${told.app}/${p.token}`);
  check('Post puts the same thing in the chat', p.type === 6 && Boolean(posted) && posted.json.embeds[0].title === 'Loveless *Deluxe*' && !posted.json.content && !posted.json.components && !posted.json.flags, posted && JSON.stringify(Object.keys(posted.json)));
  check('and mentions nobody', Boolean(posted) && JSON.stringify(posted.json.allowed_mentions) === '{"parse":[]}');
  check('the preview goes away', Boolean(await sent((e) => e.method === 'DELETE' && e.path === `/webhooks/${told.app}/${p.token}/messages/@original`)));
  check('Post works once', (await press(OWNER, buttonOf(preview))).type === 7);

  r = await run(OWNER, 'album', [{ name: 'album', value: 'heaven' }]);
  preview = await sent(edited(r.token));
  check('an album can be named by typing, and the review stays out unless asked for', Boolean(preview) && preview.json.embeds[0].title === 'Heaven or Las Vegas' && !/“/.test(preview.json.embeds[0].description));

  r = await run(OWNER, 'taste');
  preview = await sent(edited(r.token));
  const taste = preview && preview.json.embeds[0];
  check('taste in words: how many, the average, genres, favorites', Boolean(taste) && /\*\*3 albums\*\* rated · \*\*4\.50★\*\*/.test(taste.description) && taste.fields[0].value.startsWith('dream pop (3)') && taste.fields[1].value.startsWith('★★★★★ Loveless \\*Deluxe\\*'), taste && JSON.stringify(taste));
  r = await run(OWNER, 'map');
  preview = await sent(edited(r.token));
  check('the map says it needs Eclipse open', Boolean(preview) && /only Eclipse can draw/.test(preview.json.content));
  r = await run(FRIEND, 'taste');
  preview = await sent(edited(r.token));
  check('too little rated is said, with nothing to post', Boolean(preview) && /Rate at least 3 albums/.test(preview.json.content) && !preview.json.components, preview && JSON.stringify(preview.json));

  // A match is between friends.
  const users = { users: { [FRIEND]: { id: FRIEND, username: 'friend' }, [LONER]: { id: LONER, username: 'loner' }, [STRANGER]: { id: STRANGER, global_name: 'Stranger' } } };
  check('no match with yourself', /not yourself/.test((await run(OWNER, 'match', [{ name: 'friend', value: OWNER }], users)).data.content));
  check('no match with someone Eclipse doesn’t know', /Stranger isn’t on this Eclipse/.test((await run(OWNER, 'match', [{ name: 'friend', value: STRANGER }], users)).data.content));
  check('no match with someone who isn’t your friend', /aren’t friends on Eclipse yet/.test((await run(OWNER, 'match', [{ name: 'friend', value: LONER }], users)).data.content));
  r = await run(OWNER, 'match', [{ name: 'friend', value: FRIEND }], users);
  preview = await sent(edited(r.token));
  const match = preview && preview.json.embeds && preview.json.embeds[0];
  check('a match with a friend: what you share', Boolean(match) && match.title === `${OWNER} & ${FRIEND}` && /\*\*1 album\*\* in common · \*\*1\*\* rated by both/.test(match.description) && /Souvlaki, by Slowdive: ★★★★½ and ★★★★★/.test(match.fields[0].value), match && JSON.stringify(match));

  // What's playing.
  check('nothing playing is said', /Nothing is playing/.test((await run(OWNER, 'playing')).data.content));
  await owner('/api/live', post({ device: 'bbbbbbbb', sent: Date.now(), playing: { title: 'Alison', artist: 'Slowdive', album: 'Souvlaki', music: true, playing: true, positionMs: 1000, durationMs: 230000, receivedAt: Date.now() } }));
  r = await run(OWNER, 'playing');
  preview = await sent(edited(r.token));
  const song = preview && preview.json.embeds && preview.json.embeds[0];
  check('what’s playing, with the album’s rating and cover', Boolean(song) && song.title === 'Alison' && /by Slowdive\non Souvlaki\n★★★★½ {2}the album, 4\.5 out of 5/.test(song.description) && song.thumbnail.url === 'https://covers.example/a2.jpg', song && JSON.stringify(song));

  const on = (song) => owner('/api/live', post({ device: 'bbbbbbbb', sent: Date.now(), playing: { music: true, playing: true, positionMs: 1000, durationMs: 230000, receivedAt: Date.now(), ...song } }));
  const playingWords = async () => { const e = await sent(edited((await run(OWNER, 'playing')).token)); return (e && e.json.embeds && e.json.embeds[0].description) || ''; };
  await owner('/api/sync', post({ items: [
    ...album('a6', 'Shared Record', 'First Act & Second Act', 8),
    ...album('a0', 'Shared Record', 'First Act', 3), // removed, so it isn't the one playing
    ['album', 'a0', 'gone', Date.now(), '1'],
  ] }));
  await on({ title: 'Duet', artist: 'First Act', album: 'Shared Record (Deluxe)' });
  let words = await playingWords();
  check('an album by two artists, when the player names one', /★★★★ {2}the album, 4 out of 5/.test(words), words);
  await on({ title: 'Duet', artist: 'Third Act', album: 'Shared Record' });
  words = await playingWords();
  check('someone else’s album of the same name isn’t yours', /by Third Act/.test(words) && !/the album/.test(words), words);
  await on({ title: 'Alison', artist: 'Slowdive', album: 'Souvlaki' });

  // One of your lists, shared with friends or not.
  const laid = (id, title, updatedAt, items, more = {}) => ['list', id, 'all', Date.now(), JSON.stringify({ id, title, note: '', createdAt: 1, updatedAt, shared: false, tint: '', backdrop: 'stars', items, ...more })];
  const put = (id, a, title, artist, more = {}) => ({ id, kind: 'album', x: 0, y: 0, r: 0, s: 180, look: 'sleeve', named: false, a: { id: a, key: `${artist}|${title}`.toLowerCase().replace(/[^a-z0-9|]+/g, ''), mbid: '', title, artist, year: 1999, image: '', genres: [{ name: 'dream pop', w: 1 }] }, ...more });
  const askList = (value) => interact({ type: 4, ...by(OWNER), data: { name: 'eclipse', options: [{ type: 1, name: 'list', options: [{ type: 3, name: 'list', value, focused: true }] }] } });
  check('no lists yet is said', /You have no lists/.test((await run(OWNER, 'list', [{ name: 'list', value: 'x' }])).data.content));
  await owner('/api/sync', post({ items: [
    laid('l1', 'Late *drives*', 2000, [
      put('i1', 'a3', 'Heaven or Las Vegas', 'Cocteau Twins'), put('i2', 'a1', 'Loveless *Deluxe*', 'My Bloody Valentine', { s: 300 }), put('i3', 'zz', 'Not Mine', 'Outsider'),
      put('i4', 'a2', 'Souvlaki', 'Slowdive', { kind: 'song', song: { title: 'Alison', artist: '', ms: 1 } }), { id: 'i5', kind: 'text', x: 0, y: 0, r: 0, s: 30, text: 'hello', face: 'display', soft: false }], { note: 'Windows down.' }),
    laid('l2', 'For rain', 3000, [put('i1', 'a2', 'Souvlaki', 'Slowdive')]),
    laid('l3', 'Nothing here', 4000, []),
    ['list', 'l4', 'all', Date.now(), 'null'],
    ['album', 'a2', 'songs', Date.now(), JSON.stringify({ trackRatings: { alison: { r: 6, at: 1 } } })],
  ] }));
  let lists = (await askList('')).data.choices;
  check('suggestions are your lists, latest first, without empty and deleted ones', JSON.stringify(lists) === JSON.stringify([{ name: 'For rain · 1 album', value: 'l2' }, { name: 'Late *drives* · 3 albums, 1 song', value: 'l1' }]), JSON.stringify(lists));
  lists = (await askList('DRIVES')).data.choices;
  check('typing narrows them', lists.length === 1 && lists[0].value === 'l1', JSON.stringify(lists));
  check('a friend’s suggestions are their own lists only', (await interact({ type: 4, ...by(FRIEND), data: { name: 'eclipse', options: [{ type: 1, name: 'list', options: [{ type: 3, name: 'list', value: '', focused: true }] }] } })).data.choices.length === 0);
  check('someone else’s list can’t be named', /You have no lists/.test((await run(FRIEND, 'list', [{ name: 'list', value: 'l1' }])).data.content));
  check('a list that isn’t there is refused', /None of your lists is called “zzzz”/.test((await run(OWNER, 'list', [{ name: 'list', value: 'zzzz' }])).data.content));
  check('so is one that was deleted', /None of your lists/.test((await run(OWNER, 'list', [{ name: 'list', value: 'l4' }])).data.content));
  check('an empty list is refused', /Put something on Nothing here/.test((await run(OWNER, 'list', [{ name: 'list', value: 'l3' }])).data.content));
  r = await run(OWNER, 'list', [{ name: 'list', value: 'l1' }]);
  preview = await sent(edited(r.token));
  const inWords = preview && preview.json.embeds && preview.json.embeds[0];
  check('a list in words: how much, your average, the highest rated first', Boolean(inWords) && inWords.title === 'Late *drives*' && inWords.description === '**3 albums, 1 song** · **4.0★** on average'
    && inWords.fields[0].value === '★★★★★ Loveless \\*Deluxe\\*, by My Bloody Valentine\n★★★★ Heaven or Las Vegas, by Cocteau Twins\n★★★ Alison, by Slowdive\nNot Mine, by Outsider' && inWords.fields[1].value === 'dream pop (4)', inWords && JSON.stringify(inWords));
  check('with a cover from it, and not what you wrote about it', Boolean(inWords) && inWords.thumbnail.url === 'https://covers.example/a1.jpg' && !/Windows down/.test(JSON.stringify(preview.json)) && buttonOf(preview).startsWith('post:'));
  r = await run(OWNER, 'list', [{ name: 'list', value: 'late' }, { name: 'stats', value: false }, { name: 'about', value: true }]);
  preview = await sent(edited(r.token));
  const bare = preview && preview.json.embeds && preview.json.embeds[0];
  check('without stats, and with what you wrote', Boolean(bare) && bare.description === 'Windows down.\n**3 albums, 1 song**' && bare.fields.length === 1 && !/★/.test(JSON.stringify(bare)), bare && JSON.stringify(bare));
  const many = Array.from({ length: 40 }, (_, i) => put(`m${i}`, `n${i}`, `A rather long album title, number ${i}, to fill the room`, `An artist with a long name ${i}`));
  await owner('/api/sync', post({ items: [laid('l5', '', 5000, many)] }));
  r = await run(OWNER, 'list', [{ name: 'list', value: 'l5' }]);
  preview = await sent(edited(r.token));
  const long = preview && preview.json.embeds && preview.json.embeds[0];
  check('a long list says how many more, within what Discord takes', Boolean(long) && long.title === 'Untitled list' && /\nand \d+ more$/.test(long.fields[0].value) && long.fields[0].value.length <= 1024, long && `${long.fields[0].value.length}: ${long.fields[0].value.slice(-60)}`);

  // An open Eclipse draws the card.
  const device = 'aaaaaaaa';
  check('a device with nothing waiting is answered after a while, not at once', await (async () => { const t = Date.now(); const w = await owner(`/api/discord/asks?device=${device}`); return w.asks.length === 0 && w.again === 0 && Date.now() - t > 15000; })());
  let wait = owner(`/api/discord/asks?device=${device}`);
  await sleep(500);
  const t0 = Date.now();
  r = await run(OWNER, 'album', [{ name: 'album', value: 'a2' }, { name: 'format', value: 'square' }, { name: 'theme', value: 'light' }]);
  let handed = await wait;
  const ask = handed.asks && handed.asks[0];
  check('an open device is handed the command within a couple of seconds', Boolean(ask) && Date.now() - t0 < 3500 && ask.kind === 'album' && ask.opts.album === 'a2' && ask.opts.format === 'square' && ask.opts.theme === 'light' && ask.name === OWNER, JSON.stringify(handed));
  const second = owner('/api/discord/asks?device=cccccccc');
  check('it is handed to one device only', (await Promise.race([second, sleep(2500).then(() => ({ asks: [] }))])).asks.length === 0);
  check('another account’s device can’t answer it', (await friend(`/api/discord/asks/${ask.id}?device=${device}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG })).late === true);
  check('nor another device of the same account', (await owner(`/api/discord/asks/${ask.id}?device=cccccccc`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG })).late === true);
  check('nothing is shown while it is being drawn', !(await sent(edited(r.token), 500)));
  const answered = await owner(`/api/discord/asks/${ask.id}?device=${device}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG });
  preview = await sent(edited(r.token));
  check('the card it drew becomes the preview', answered.ok === true && Boolean(preview) && Boolean(preview.file) && preview.file.png && preview.file.type === 'image/png' && preview.json.attachments[0].filename === preview.file.name && !preview.json.embeds && buttonOf(preview) === `post:${ask.id}`, preview && JSON.stringify(preview.json));
  check('a card can’t be sent twice', (await owner(`/api/discord/asks/${ask.id}?device=${device}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG })).late === true);
  p = await press(OWNER, buttonOf(preview));
  posted = await sent((e) => e.method === 'POST' && e.path === `/webhooks/${told.app}/${p.token}`);
  check('Post puts the card in the chat', Boolean(posted) && Boolean(posted.file) && posted.file.png && !posted.json.components);
  await sent((e) => e.method === 'DELETE');
  await second; // that device's question is over before the next command, or it would be handed it

  // A card too busy for a PNG comes as a JPEG.
  wait = owner(`/api/discord/asks?device=${device}`);
  await sleep(300);
  r = await run(OWNER, 'playing', [{ name: 'format', value: 'story' }]);
  handed = await wait;
  check('what’s playing is handed over with the song and its album here', handed.asks[0].kind === 'playing' && handed.asks[0].opts.song.title === 'Alison' && handed.asks[0].opts.album === 'a2' && handed.asks[0].opts.format === 'story', JSON.stringify(handed.asks[0]));
  await owner(`/api/discord/asks/${handed.asks[0].id}?device=${device}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(500)]) });
  preview = await sent(edited(r.token));
  check('a JPEG card is taken too', Boolean(preview) && Boolean(preview.file) && preview.file.type === 'image/jpeg' && preview.file.name.endsWith('.jpg'));
  check('a card too large to keep is refused', (await owner(`/api/discord/asks/${handed.asks[0].id}?device=${device}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.alloc(2_000_000) })).status === 413);

  // A list is handed over by its id: the device has it.
  wait = owner(`/api/discord/asks?device=${device}`);
  await sleep(300);
  r = await run(OWNER, 'list', [{ name: 'list', value: 'l1' }, { name: 'stats', value: false }, { name: 'format', value: 'story' }]);
  handed = await wait;
  check('a list is handed to the open device', handed.asks[0].kind === 'list' && handed.asks[0].opts.list === 'l1' && handed.asks[0].opts.stats === false && handed.asks[0].opts.about === false && handed.asks[0].opts.format === 'story', JSON.stringify(handed.asks[0]));
  await owner(`/api/discord/asks/${handed.asks[0].id}?device=${device}`, post({ fail: true }));
  preview = await sent(edited(r.token), 3000);
  check('and comes in words from one that can’t draw it', Boolean(preview) && preview.json.embeds[0].title === 'Late *drives*');

  // A device that can't draw it, and one that never answers.
  wait = owner(`/api/discord/asks?device=${device}`);
  await sleep(300);
  r = await run(OWNER, 'map');
  handed = await wait;
  await owner(`/api/discord/asks/${handed.asks[0].id}?device=${device}`, post({ fail: true }));
  preview = await sent(edited(r.token), 3000);
  check('a device that can’t draw it: answered in words at once', Boolean(preview) && Boolean(preview.json.embeds) && buttonOf(preview).startsWith('post:'));
  wait = owner(`/api/discord/asks?device=${device}`);
  await sleep(300);
  const t1 = Date.now();
  r = await run(OWNER, 'taste');
  handed = await wait;
  preview = await sent(edited(r.token), 30000);
  check('a device that never answers: answered in words after a wait', Boolean(preview) && Boolean(preview.json.embeds) && Date.now() - t1 > 17000 && Date.now() - t1 < 25000, `${Date.now() - t1} ms`);
  check('and its card, arriving late, is turned away', (await owner(`/api/discord/asks/${handed.asks[0].id}?device=${device}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG })).late === true);

  // A device that has said it is closing isn't waited for.
  await owner(`/api/discord/asks?device=${device}`, { method: 'DELETE' });
  const t2 = Date.now();
  r = await run(OWNER, 'taste');
  preview = await sent(edited(r.token), 4000);
  check('a device that closed isn’t waited for', Boolean(preview) && Date.now() - t2 < 3000, `${Date.now() - t2} ms`);

  // Someone who has never used it: their devices look in rarely.
  const quiet = await loner(`/api/discord/asks?device=${device}`);
  check('someone who never added it: their device is told to look in rarely', quiet.asks.length === 0 && quiet.again >= 60);
  await loner('/api/discord/on', post());
  check('after Add to Discord, their device waits', (await Promise.race([loner(`/api/discord/asks?device=${device}`).then(() => 'answered'), sleep(3000).then(() => 'held')])) === 'held');

  check('nothing unexpected was sent to Discord', got.length === 0, JSON.stringify(got.map((e) => `${e.method} ${e.path}`)));
  discord.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
