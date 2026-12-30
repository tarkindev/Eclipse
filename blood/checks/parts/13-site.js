'use strict';

// Eclipse's site, whole: the old Worker and the new one, each with a database
// of its own (SQLite, as Cloudflare's is), are sent the same requests in the
// same order. Every answer, everything sent to Discord or Google, and what the
// databases hold is compared. The clock, chance and the network are made up.

const f = require('../fuzz');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '../../..');
const ORIGIN = 'http://127.0.0.1:8787';
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');

registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.wasm')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: `import fs from 'node:fs'; export default new WebAssembly.Module(fs.readFileSync(new URL(${JSON.stringify(url)})));` };
  },
});

let clock = 0;
let chance = 1;
let sent = [];
let provider = null; // who Discord or Google says is signing in

function database() {
  const db = new DatabaseSync(':memory:');
  const dir = path.join(ROOT, 'cloud/migrations');
  for (const name of fs.readdirSync(dir).sort()) db.exec(fs.readFileSync(path.join(dir, name), 'utf8'));
  const value = (v) => (typeof v === 'boolean' ? Number(v) : v instanceof ArrayBuffer ? new Uint8Array(v) : v);
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...given) => { if (given.includes(undefined)) throw new TypeError('undefined can’t be bound'); return statement(sql, given.map(value)); },
    run1() { return { results: db.prepare(sql).all(...args) }; },
    async all() { return this.run1(); },
    async run() { return this.run1(); },
    async first() { return this.run1().results[0] || null; },
  });
  return {
    db,
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec('BEGIN');
      try { const out = list.map((x) => x.run1()); db.exec('COMMIT'); return out; } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
  };
}

const TABLES = ['accounts', 'identities', 'sessions', 'invites', 'items', 'covers', 'pending', 'grants', 'friends', 'friend_links', 'playing', 'discord_asks', 'discord_open', 'site'];
const kept = (site) => JSON.stringify(TABLES.map((t) => [t, site.DB.db.prepare(`SELECT * FROM ${t}`).all().map((r) => JSON.stringify(r)).sort()]));

const env = (over) => ({
  DB: database(), ASSETS: { fetch: async () => new Response('a file') }, DEV_SIGNIN: '1',
  DISCORD_PUBLIC_KEY: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex'), DISCORD_CLIENT_ID: '100000000000000000', DISCORD_CLIENT_SECRET: 'secret',
  GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 's', ...over,
});

const PICTURES = ['https://a.test/1.jpg', 'HTTPS://A.TEST/x', 'http://a.test/2', 'https://a.test', 'https:///x', '', undefined, null, `https://a.test/${'x'.repeat(700)}`, 'https://a_b.test/1', 'data:image/png;base64,xx', 12];
const SAID = ['Kid A', 'Tab\tand\nline', '\u0000x\u0007', ' spaced ', '', undefined, null, 7, 'a*b_c ~d~ `e` [f](g) <@1> #h | \\', '✨'.repeat(120), 'x'.repeat(400), 'é'.repeat(299) + '  yz', '👑'.repeat(160)];
const words = () => f.pick([f.title(), f.title(), f.title(), f.artist(), f.mess(), f.pick(SAID)]);
const PEOPLE = ['11111111', '22222222', '33333333', '44444444', '5555'];
const stamp = () => f.pick([clock - f.int(9e8), clock - f.int(9000), clock, clock + 30_000, clock + 9e7]);

const part = {
  info: () => ({ title: f.maybe(0.9, f.title, words), artist: f.maybe(0.9, f.artist, words), key: f.pick([undefined, '', 'same|key', 'x']), year: f.pick([1999, 2016, null, '2007', 'x', undefined, 0]), type: f.pick(['Album', '', undefined, 'EP']), mbid: f.pick(['aaaaaaaa-1111-2222-3333-444444444444', 'x', undefined, 5]) }),
  rating: () => ({ rating: f.pick([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 8, 9, 10, 0, null, 11, '7', 7.5, -1, undefined]), ratedAt: f.pick([clock - f.int(9e8), 5, null, undefined, '12']) }),
  genres: () => ({ genres: f.pick([undefined, 'x', [], f.many(f.int(15), () => f.pick([{ name: f.pick(['rap', 'idm', 'art_pop', 'Hip Hop', ' x ', '']), w: f.pick([1, 0.5, 0, undefined, '3', -1]) }, { name: words() }, 'rap', null, {}]))]) }),
  cover: () => ({ image: f.pick(PICTURES), autoImage: f.pick(PICTURES) }),
  review: () => ({ review: f.maybe(0.5, words, () => f.many(f.int(60), words).join(' ')) }),
  songs: () => ({ a: 8 }),
  gone: () => ({}),
};
const partText = (p) => f.maybe(0.97, () => JSON.stringify(part[p]()), () => f.pick(['null', '3', '[]', 'x{', '"a"', '', '{"title":"\\ud83d","artist":"x\\udc51y"}']));
const ALBUMS = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'mbid:x.1|b', 'long' + 'g'.repeat(110)];
const change = () => { const p = f.pick(['info', 'info', 'info', 'rating', 'rating', 'genres', 'cover', 'review', 'songs', 'gone']); return ['album', f.pick(ALBUMS), p, stamp(), partText(p)]; };
const badChange = () => f.pick([null, 5, [], 'x', ['album', 'a1'], ['nope', 'a', 'b', 1, 'x'], ['album', '', 'info', 1, 'x'], ['album', 'é', 'info', 1, 'x'], ['album', 'a', 'x'.repeat(121), 1, 'x'], ['album', 'a1', 'info', 'soon', '{}'], ['album', 'a1', 'info', -4, '{}'], ['album', 'a1', 'info', 5, {}], ['album', 'a1', 'info', 0.4, '{}'], ['pref', 7, 'theme', '1700000000000', '"\u{1f451}"'], [['album'], 'a1', 'info', 5, '{}'], ['album', 'a\n', 'info', 5, '{}'], ['log', '2024-01', 'x', 1.5, 'é\u2028']]);

const playing = () => f.pick([null, undefined, 'x', [], {}, ...f.many(9, () => ({
  title: f.maybe(0.85, f.title, words), artist: f.maybe(0.85, f.artist, words), album: words(), albumArtist: f.pick([undefined, '', f.artist()]), app: f.pick(['Spotify', words()]), image: f.pick(PICTURES),
  music: f.pick([true, true, true, false, 1]), playing: f.pick([true, true, true, false, undefined]), positionMs: f.pick([0, 1000, 90_000.4, -5, '7', 9e9, undefined, null]), durationMs: f.pick([0, 200_000, 180_000.6, undefined, 9e9, -2]), receivedAt: f.pick([clock, clock - 5000, 0, undefined, clock + 9000, 'x']),
}))]);

function option(name) {
  const look = [{ name: 'format', value: f.pick(['wide', 'square', 'story', 'round', 3]) }, { name: 'theme', value: f.pick(['dark', 'light', 'pink']) }].filter(() => f.rnd() < 0.4);
  if (name === 'album') return [{ name: 'album', value: f.pick([f.pick(ALBUMS), f.pick(ALBUMS), f.title(), 'a', '%', '_', '\\', 'THE ', 'é', '', words(), 'nothing like it']), focused: true }, ...f.maybe(0.6, () => [{ name: 'review', value: f.pick([true, true, false, 'yes']) }], []), ...look];
  if (name === 'match') return [{ name: 'friend', value: f.pick([...PEOPLE, ...PEOPLE, '99999999', undefined]) }, ...look];
  return look;
}
function interaction(who) {
  const user = f.maybe(0.7, () => ({ user: { id: who } }), () => ({ member: { user: { id: who } } }));
  const kind = f.pick(['album', 'album', 'taste', 'map', 'match', 'match', 'playing', 'playing', 'nope', 'constructor']);
  const options = option(kind);
  const friend = (options.find((o) => o.name === 'friend') || {}).value;
  const base = { ...user, application_id: '100000000000000000', token: 'tok', data: { name: f.maybe(0.98, 'eclipse', 'other'), options: [{ name: kind, options }], resolved: { users: f.pick([undefined, { [friend]: { global_name: words(), username: 'someone' } }, { [friend]: { username: 'some\none' } }]) } } };
  return f.pick([{ type: 2, ...base }, { type: 2, ...base }, { type: 2, ...base }, { type: 2, ...base }, { type: 4, ...base, data: { ...base.data, options: [{ name: 'album', options: option('album') }] } }, { type: 4, ...base, data: { ...base.data, options: [{ name: 'album', options: option('album') }] } }, { type: 1 }, { type: 9 }]);
}

module.exports = async ({ same: compare, OLD }) => {
  const pairs = new Map(); // what was asked -> [the old answer, the new one, the request]
  // Half an emoji (JavaScript cuts a text there) is left out by the new one, and one that arrives is a "\ufffd".
  const whole = (t) => t.replace(/\\+u[dD][89a-fA-F][0-9a-fA-F]{2}|\ufffd/g, '');
  const check = (name, now1, was1, about) => { const [is, was] = [whole(now1), whole(was1)];  if (!pairs.has(name)) pairs.set(name, []); pairs.get(name).push(is === was ? [1, 1] : [JSON.parse(was), JSON.parse(is), about()]); };
  const runs = Number(process.env.RUNS) || 60;
  const real = { now: Date.now, setTimeout: globalThis.setTimeout, fetch: globalThis.fetch, random: globalThis.crypto.getRandomValues, error: console.error };
  const before = (await import(pathToFileURL(path.join(OLD, 'cloud/worker.mjs')))).default;
  const after = (await import(pathToFileURL(path.join(ROOT, 'cloud/worker.mjs')))).default;
  const quiet = [];
  Date.now = () => clock;
  globalThis.setTimeout = (go, ms) => { clock += ms || 0; return setImmediate(go); };
  globalThis.crypto.getRandomValues = (a) => { for (let i = 0; i < a.length; i++) a[i] = (chance = (Math.imul(chance, 1103515245) + 12345) >>> 0) >>> 16; return a; };
  console.error = (...a) => quiet.push(a.join(' '));
  globalThis.fetch = async (to, init = {}) => {
    let said = init.body == null ? '' : String(init.body);
    if (init.body instanceof FormData) said = JSON.stringify(await Promise.all([...init.body].map(async ([k, v]) => [k, typeof v === 'string' ? v : [v.name, v.type, Buffer.from(await v.arrayBuffer()).toString('hex')]])));
    const m = /"embeds":\[\{(?:"author":\{"name"|"title"):"((?:[^"\\]|\\.)*)"/.exec(said) || /"content":"([^"]{0,30})/.exec(said);
    if (m) { const k = (/’s rating$|’s taste$| & | is playing$/.exec(m[1]) || [m[1].slice(0, 30)])[0]; told[k] = (told[k] || 0) + 1; }
    sent.push(`${init.method || 'GET'} ${to} ${said}`);
    if (/token$/.test(to)) return Response.json({ access_token: 't' });
    if (/@me$|userinfo$/.test(to)) return Response.json(provider);
    return Response.json({});
  };

  /** One request, to one of the two sites, from the same moment and the same chance. */
  async function ask(worker, site, q, at, luck) {
    clock = at; chance = luck; sent = []; quiet.length = 0;
    const waits = [];
    const res = await worker.fetch(new Request(ORIGIN + q.path, { method: q.method || 'GET', headers: q.headers || {}, body: q.body }), site, { waitUntil: (p) => waits.push(p) });
    const body = Buffer.from(await res.arrayBuffer());
    await Promise.all(waits);
    return { status: res.status, headers: [...res.headers].map((h) => h.join(': ')).sort(), body: /json|text/.test(res.headers.get('content-type') || '') ? body.toString() : body.toString('hex'), sent, clock, chance, error: quiet.join('\n') };
  }

  const stats = {};
  const told = {}; // what kinds of answer Discord was sent
  let crashed = 0;
  let mended = 0;
  for (let run = 0; run < runs; run++) {
    f.reseed(9000 + run);
    const over = f.maybe(0.06, () => f.pick([{ DISCORD_PUBLIC_KEY: 'zz' }, { DISCORD_CLIENT_ID: 'x' }, { GOOGLE_CLIENT_ID: '' }]), {});
    const sites = [[before, env(over)], [after, env(over)]];
    let now = 1_760_000_000_000 + run * 1e7;
    let luck = 1 + run;
    const story = [];
    /** Ask both, and compare. The new one's answer is what the story goes on with. */
    const both = async (what, q) => {
      const [a, b] = [await ask(...sites[0], q, now, luck), await ask(...sites[1], q, now, luck)];
      stats[`${what} ${b.status}`] = (stats[`${what} ${b.status}`] || 0) + 1;
      story.push(`${q.method || 'GET'} ${q.path} ${String(q.body || '').slice(0, 300)}`);
      if (a.status === 500 && b.status !== 500) { mended++; luck = b.chance; now = b.clock; return b; } // the old one fell over; what the new one says is counted, not compared
      if (a.status === 500) crashed++;
      const same = (x) => JSON.stringify([x.status, x.headers, x.body, x.sent, x.clock]);
      check(what, same(b), same(a), () => `${story.slice(-1)[0]}\n${b.error}`);
      luck = b.chance; now = b.clock + 1 + f.int(20_000);
      clock = now;
      return b;
    };
    clock = now;
    const tokens = [];
    const get = (who, p, init = {}) => ({ path: p, ...init, headers: { Authorization: `Bearer ${tokens[who]}`, ...(init.headers || {}) } });
    const send = (who, p, body, method = 'POST') => get(who, p, { method, body: JSON.stringify(body) });
    const signIn = async (name, invite, how = 'dev') => {
      const verifier = `v${f.int(1e9)}`;
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const app = f.pick(['http://127.0.0.1:4000/callback', 'http://127.0.0.1:4000/callback', 'http://127.0.0.1:4000/callback', '']);
      const start = await both('starting to sign in', { path: `/api/auth/start?${new URLSearchParams({ provider: how, name, invite, ...(app ? { app, challenge, state: f.pick(['s', words() || '']) } : {}) })}` });
      const to = (start.headers.find((h) => h.startsWith('location: ')) || '').slice(10);
      const cookie = (start.headers.find((h) => h.startsWith('set-cookie: ')) || '').slice(12).split(';')[0];
      if (!cookie) return '';
      const back = how === 'dev' ? to.slice(ORIGIN.length) : `/api/auth/callback/${how}?code=c&state=${new URL(to).searchParams.get('state')}`;
      const done = await both('coming back from signing in', { path: back, headers: { Cookie: f.pick([cookie, `a=b; ${cookie}; c`, ` x=1;${cookie} `, `=;${cookie}`]) } });
      const web = done.headers.find((h) => h.startsWith('set-cookie: eclipse_session='));
      if (web) return web.slice(28).split(';')[0];
      const code = new URL((done.headers.find((h) => h.startsWith('location: ')) || '').slice(10), ORIGIN).searchParams.get('code');
      if (!code) return '';
      return JSON.parse((await both('trading the code', { path: '/api/auth/token', method: 'POST', body: JSON.stringify({ code, verifier }) })).body).token;
    };
    for (let i = 0; i < 4; i++) {
      let invite = '';
      if (i) invite = JSON.parse((await both('an invite', send(0, '/api/invites', {}))).body).invites[0].code;
      tokens.push(await signIn(PEOPLE[i], invite));
    }
    // Through Discord and Google, as whoever they say.
    for (const how of ['discord', 'google']) {
      provider = how === 'discord' ? { id: f.pick(['77777777', 'x', undefined, 88888888]), username: words(), global_name: f.pick([undefined, null, words()]), avatar: f.pick([undefined, null, 'abc']) } : { sub: f.pick(['g1', undefined]), name: words(), given_name: words(), picture: f.pick(PICTURES) };
      const inv = JSON.parse((await both('an invite', send(0, '/api/invites', {}))).body).invites[0].code;
      const t = await signIn('x', inv, how);
      if (t) { tokens.push(t); await both('who am I', get(tokens.length - 1, '/api/me')); }
    }
    const ids = [];
    for (let i = 0; i < tokens.length; i++) ids.push((JSON.parse((await both('who am I', get(i, '/api/me'))).body).account || {}).id);
    const N = tokens.length;
    const links = [];
    // A library each, and most of them friends.
    for (let i = 0; i < N; i++) await both('sending changes', send(i, '/api/sync', { items: ALBUMS.flatMap((id) => ['info', 'rating', 'genres', 'cover', 'review'].filter(() => f.rnd() < 0.85).map((p) => ['album', id, p, stamp(), partText(p)])) }));
    for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) if (f.rnd() < 0.8) {
      const { link } = JSON.parse((await both('a friend link', send(i, '/api/friends/link', {}))).body);
      await both('becoming friends', send(j, '/api/friends', { code: link }));
    }
    const steps = 90;
    for (let k = 0; k < steps; k++) {
      const me = f.int(N);
      const other = f.int(N);
      const x = f.int(100);
      const device = f.pick(['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'bbbbbbbb', 'aaaaaaaa', 'ABCDEF01', 'x', '']);
      if (x < 24) await both('sending changes', send(me, '/api/sync', { items: f.maybe(0.9, () => f.many(f.int(30), change), () => f.pick([null, 'x', {}, [...f.many(3, change), badChange()], [badChange()], [badChange()], [badChange()], f.many(2001, () => 1)])) }));
      else if (x < 25) await both('sending nonsense', get(me, '/api/sync', { method: 'POST', body: f.pick(['', 'x', '{"items":[', 'null', '3', '[]', '{}', 'a'.repeat(700_000), '{"items":[]} x']) }));
      else if (x < 31) await both('asking for changes', get(me, `/api/sync?since=${f.pick([0, 0, 5, 60, -3, 'x', '', 2.5, '1e3', 99999])}`));
      else if (x < 33) await both('one thing whole', get(me, `/api/sync?kind=album&id=${encodeURIComponent(f.pick(ALBUMS))}`));
      else if (x < 36) await both('a large part', f.maybe(0.6, () => get(me, `/api/item?${new URLSearchParams({ kind: f.pick(['album', 'nope']), id: f.pick(ALBUMS), part: f.pick(['info', 'review', '']), t: f.pick([String(stamp()), 'x', '']) })}`, { method: 'PUT', body: f.maybe(0.8, () => partText('review'), () => f.pick(['é'.repeat(40_000), 'x'.repeat(1_800_001), 'a'.repeat(200_000)])) }), () => get(me, `/api/item?kind=album&id=${f.pick(['a1', 'a2'])}&part=${f.pick(['info', 'review'])}`)));
      else if (x < 38) await both('covers', get(me, `/api/covers${f.pick(['', `/${'0a'.repeat(12)}.jpg`, `/${'0a'.repeat(12)}.webp`, `/${'0A'.repeat(12)}.png`, `/${'0a'.repeat(12)}.gif`, '/x.jpg', `/${'0a'.repeat(13)}.jpg`])}`, f.maybe(0.5, () => ({ method: 'PUT', body: f.pick(['picture', '']) }), {})));
      else if (x < 42) { const got = await both('a friend link', f.maybe(0.9, () => send(me, '/api/friends/link', {}), () => get(me, '/api/friends/link', { method: 'DELETE' }))); if (got.status === 200) links.push(JSON.parse(got.body).link); }
      else if (x < 48) await both('becoming friends', send(me, '/api/friends', { code: f.pick([f.pick([...links, 'x']), f.pick([...links, 'x']), 'nonsense-code', '', undefined, null, 5]) }));
      else if (x < 49) await both('whose link', get(me, `/api/friends/link/${f.pick([...links.filter(Boolean), 'nonsense-code', 'x%20y'])}`));
      else if (x < 50) await both('no longer friends', get(me, `/api/friends/${ids[other]}`, { method: 'DELETE' }));
      else if (x < 52) await both('sharing', send(me, '/api/friends/share', { on: f.maybe(0.7, true, false) }));
      else if (x < 62) await both('saying what plays', send(me, '/api/live', { device: device || undefined, sent: f.pick([clock, clock, clock - 900, undefined, 'x']), playing: playing(), artKey: f.pick(['abc123', 'abc123', 'zz', 'ABC', '', undefined, 'x'.repeat(25)]), art: f.pick([undefined, undefined, 'data:image/jpeg;base64,AAECAw==', 'data:image/png;base64,AAEC', 'x']) }));
      else if (x < 70) await both('who and what', get(me, `/api/live?device=${device}`));
      else if (x < 71) await both('a playing picture', get(me, `/api/live/art?of=${ids[other]}&device=${device}&key=abc123`));
      else if (x < 78) await both('a friend’s albums', get(me, `/api/friends/${ids[other]}/albums?after=${f.pick([0, 0, 0, 10, 'x', -1, 1e9])}`));
      else if (x < 95) {
        const text = f.maybe(0.99, () => JSON.stringify(interaction(f.pick([...PEOPLE, ...PEOPLE.slice(0, 4), '77777777', '1', undefined]))), 'x');
        const time = String(clock);
        const signature = f.maybe(0.97, () => crypto.sign(null, Buffer.from(time + text), privateKey).toString('hex'), () => f.pick(['', 'ab', '00'.repeat(64)]));
        await both('from Discord', { path: '/api/discord/interactions', method: 'POST', headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': time }, body: text });
        const ask1 = sites[1][1].DB.db.prepare("SELECT id FROM discord_asks WHERE state = 'shown' LIMIT 1").get();
        if (ask1 && f.rnd() < 0.3) {
          const press = JSON.stringify({ type: 3, user: { id: f.pick(PEOPLE) }, application_id: '100000000000000000', token: 'tok2', data: { custom_id: `post:${f.pick([ask1.id, ask1.id, 'x', ''])}` } });
          await both('pressing Post', { path: '/api/discord/interactions', method: 'POST', headers: { 'X-Signature-Ed25519': crypto.sign(null, Buffer.from(time + press), privateKey).toString('hex'), 'X-Signature-Timestamp': time }, body: press });
        }
      } else if (x < 96) await both('waiting on Discord', get(me, `/api/discord/asks?device=${device}`));
      else if (x < 97) await both('how Discord stands', get(me, '/api/discord'));
      else if (x < 98) await both('setting Discord up', send(me, '/api/discord/setup', {}));
      else if (x < 99) await both('a new name', send(me, '/api/account', { name: words() }));
      else await both('odd ways in', f.pick([{ path: '/api/me', headers: { Authorization: 'Bearer short' } }, { path: '/api/me', headers: { Cookie: `eclipse_session=${tokens[me]}` } }, { path: '/api/account', method: 'POST', body: '{"name":"x"}', headers: { Cookie: `eclipse_session=${tokens[me]}` } }, { path: '/api/account', method: 'POST', body: '{"name":"x"}', headers: { Cookie: `eclipse_session=${tokens[me]}`, Origin: ORIGIN } }, { path: `/api/auth/start?provider=dev&app=${encodeURIComponent(f.pick(['http://127.0.0.1:1/callback', 'http://127.0.0.1:123456/callback', 'http://evil.test:4000/callback', 'http://127.0.0.1:4000/callback']))}&challenge=${'x'.repeat(f.pick([43, 42]))}` }, { path: '/api/auth/start?provider=toString' }, { path: '/api/config' }, { path: '/api/nothing' }]));
    }
    check('what the database holds', kept(sites[1][1]), kept(sites[0][1]), () => `story ${run}`);
  }
  Object.assign(Date, { now: real.now });
  Object.assign(globalThis, { setTimeout: real.setTimeout, fetch: real.fetch });
  globalThis.crypto.getRandomValues = real.random;
  console.error = real.error;
  for (const [name, list] of [...pairs].sort()) compare(name, list, (p) => p[0], (p) => p[1]);
  if (process.env.SHOW) console.log(`    ${JSON.stringify(told)}`);
  if (process.env.SHOW) console.log(`    ${Object.entries(stats).sort().map(([k, n]) => `${k}: ${n}`).join(', ')}`);
  console.log(`    both failed on ${crashed}; only the old one failed on ${mended}`);
};
