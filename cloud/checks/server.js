'use strict';

// Checks of Eclipse's account server: signing in, invites, what is stored and
// who may read it. Run against the site on this computer, with a database
// nobody has signed in to yet (the first check is that the first account
// becomes the owner):
//
//   delete .wrangler/state, then: npm run cloud
//   node cloud/checks/server.js
//
// It ends by naming the owner it made, which cloud/checks/sync.js asks for.
const crypto = require('node:crypto');
const SITE = process.argv[2] || 'http://127.0.0.1:8787';
const APP = 'http://127.0.0.1:43827/callback';
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const b64 = (buf) => buf.toString('base64url');

async function appSignIn(name, invite = '') {
  const verifier = b64(crypto.randomBytes(32));
  const challenge = b64(crypto.createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({ provider: 'dev', name, app: APP, challenge, state: 'st' });
  if (invite) q.set('invite', invite);
  const a = await fetch(`${SITE}/api/auth/start?${q}`, { redirect: 'manual' });
  const cookie = (a.headers.get('set-cookie') || '').split(';')[0];
  const b = await fetch(a.headers.get('location'), { redirect: 'manual', headers: { Cookie: cookie } });
  const back = new URL(b.headers.get('location'));
  if (back.searchParams.get('error')) return { error: back.searchParams.get('error') };
  const t = await fetch(`${SITE}/api/auth/token`, { method: 'POST', body: JSON.stringify({ code: back.searchParams.get('code'), verifier }) });
  return { ...(await t.json()), code: back.searchParams.get('code'), verifier, origin: back.origin + back.pathname, state: back.searchParams.get('state') };
}
const as = (token) => (path, init = {}) => fetch(`${SITE}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
const jsonOf = async (res) => ({ status: res.status, ...(await res.json().catch(() => ({}))) });

(async () => {
  const run = crypto.randomBytes(3).toString('hex');
  check('config lists the dev sign-in', (await (await fetch(`${SITE}/api/config`)).json()).signIns.includes('dev'));
  check('not signed in is 401', (await fetch(`${SITE}/api/account`)).status === 401);

  const owner = await appSignIn(`Owner-${run}`);
  check('first account signs in with no invite', Boolean(owner.token), owner.error || '');
  check('comes back to the app’s own address with its state', owner.origin === APP && owner.state === 'st');
  const o = as(owner.token);
  const me = await jsonOf(await o('/api/account'));
  check('the first account is the owner', me.account && me.account.owner === true && me.account.name === `Owner-${run}`, JSON.stringify(me.account));
  check('a used code can’t be traded twice', (await fetch(`${SITE}/api/auth/token`, { method: 'POST', body: JSON.stringify({ code: owner.code, verifier: owner.verifier }) })).status === 400);

  check('a stranger without an invite is turned away', (await appSignIn(`Stranger-${run}`)).error === 'uninvited');
  check('a made-up invite is turned away', (await appSignIn(`Stranger-${run}`, 'nonsense-code')).error === 'invite-used');
  const inv = await jsonOf(await o('/api/invites', { method: 'POST' }));
  const code = inv.invites && inv.invites[0].code;
  check('the owner makes an invite', Boolean(code));
  const friend = await appSignIn(`Friend-${run}`, code);
  check('an invited friend gets an account', Boolean(friend.token), friend.error || '');
  check('the invite works once', (await appSignIn(`Other-${run}`, code)).error === 'invite-used');
  const f = as(friend.token);
  check('a friend can’t invite', (await f('/api/invites', { method: 'POST' })).status === 403);
  const list = await jsonOf(await o('/api/invites'));
  check('the owner sees who used it', list.invites[0].usedBy === `Friend-${run}` && list.invites[0].code === '');
  const again = await appSignIn(`Friend-${run}`);
  check('signing in again needs no invite', Boolean(again.token));

  // Sync
  const push = (who, items) => who('/api/sync', { method: 'POST', body: JSON.stringify({ items }) }).then(jsonOf);
  const pull = (who, since = 0) => who(`/api/sync?since=${since}`).then(jsonOf);
  const now = Date.now();
  check('push', (await push(o, [['album', 'a1', 'rating', now - 5000, '{"rating":8}'], ['album', 'a1', 'review', now - 5000, '{"review":"good"}']])).ok === true);
  let got = await pull(o);
  check('pull gives both parts', got.items.length === 2 && got.rev === 2 && got.more === false, JSON.stringify(got).slice(0, 200));
  await push(o, [['album', 'a1', 'rating', now - 9000, '{"rating":2}']]);
  got = await pull(o, 2);
  check('an older change loses', got.items.length === 0);
  await push(o, [['album', 'a1', 'rating', now - 1000, '{"rating":10}']]);
  got = await pull(o, 2);
  check('a newer change wins', got.items.length === 1 && got.items[0][4] === '{"rating":10}' && got.items[0][3] === now - 1000);
  const future = await push(o, [['album', 'a2', 'rating', now + 86400e3, '{"rating":4}']]);
  got = await pull(o, got.rev);
  check('a clock a day ahead is pulled back', future.ok && got.items[0][3] < now + 120e3);
  check('a friend sees none of it', (await pull(f)).items.length === 0);
  check('an unknown kind is refused', (await push(o, [['secrets', 'x', 'y', now, 'z']])).status === 400);
  check('a change with no time is refused', (await push(o, [['album', 'x', 'y', 0, 'z']])).status === 400);

  // A large part goes and comes one at a time
  const big = JSON.stringify({ plays: 'x'.repeat(200000) });
  const put = await jsonOf(await o(`/api/item?${new URLSearchParams({ kind: 'history', id: 'Spotify|2024-05', part: 'plays', t: now })}`, { method: 'PUT', body: big }));
  check('a large part is stored', put.ok === true, JSON.stringify(put));
  got = await pull(o, got.rev);
  check('a large part is listed without its text', got.items.length === 1 && got.items[0][4] === null);
  const one = await o(`/api/item?${new URLSearchParams({ kind: 'history', id: 'Spotify|2024-05', part: 'plays' })}`);
  check('and fetched by name', (await one.text()) === big && one.headers.get('x-eclipse-t') === String(now));

  // Paging
  const many = []; for (let i = 0; i < 950; i++) many.push(['album', `p${i}`, 'info', now, JSON.stringify({ title: `Album ${i}`, pad: 'y'.repeat(300) })]);
  check('950 parts in one push', (await push(f, many)).ok === true);
  let since = 0; let count = 0; let pages = 0; const seen = new Set();
  for (;;) { const page = await pull(f, since); pages++; for (const it of page.items) seen.add(it[1]); count += page.items.length; since = page.rev; if (!page.more) break; }
  check('pulled back in pages, none missing', count === 950 && seen.size === 950 && pages > 1, `${count} in ${pages} pages`);

  // Covers
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(5000)]);
  const name = `${crypto.createHash('sha256').update(jpg).digest('hex').slice(0, 24)}.jpg`;
  check('a cover uploads', (await o(`/api/covers/${name}`, { method: 'PUT', body: jpg })).status === 200);
  check('it is listed', (await jsonOf(await o('/api/covers'))).names.includes(name));
  const back = Buffer.from(await (await o(`/api/covers/${name}`)).arrayBuffer());
  check('and comes back the same', back.equals(jpg));
  check('a friend can’t fetch it', (await f(`/api/covers/${name}`)).status === 404);
  check('a bad cover name is refused', (await o('/api/covers/..%2Fx', { method: 'PUT', body: jpg })).status === 400);

  // The website's own sign-in: a cookie, and only Eclipse's page may change things with it
  const a = await fetch(`${SITE}/api/auth/start?provider=dev&name=Owner-${run}`, { redirect: 'manual' });
  const b = await fetch(a.headers.get('location'), { redirect: 'manual', headers: { Cookie: a.headers.get('set-cookie').split(';')[0] } });
  const session = (b.headers.getSetCookie().find((c) => c.startsWith('eclipse_session=')) || '').split(';')[0];
  check('the website gets a cookie', b.headers.get('location') === '/?signin=ok' && session.length > 30 && /HttpOnly; SameSite=Lax/.test(b.headers.getSetCookie().join()));
  check('the cookie opens the account', (await jsonOf(await fetch(`${SITE}/api/account`, { headers: { Cookie: session } }))).account.name === `Owner-${run}`);
  check('a change from another site is refused', (await fetch(`${SITE}/api/sync`, { method: 'POST', headers: { Cookie: session, Origin: 'https://elsewhere.example' }, body: '{"items":[]}' })).status === 401);
  check('a change from Eclipse’s page is taken', (await fetch(`${SITE}/api/sync`, { method: 'POST', headers: { Cookie: session, Origin: SITE }, body: '{"items":[]}' })).status === 200);
  check('a sign-in can’t be finished by another browser', (await fetch((await fetch(`${SITE}/api/auth/start?provider=dev&name=X`, { redirect: 'manual' })).headers.get('location'), { redirect: 'manual' })).headers.get('location') === '/?signin=expired');
  check('the Windows app can only come back to this computer', (await fetch(`${SITE}/api/auth/start?provider=dev&name=X&app=${encodeURIComponent('https://evil.example/callback')}&challenge=${'a'.repeat(43)}`, { redirect: 'manual' })).status === 400);
  check('signing out ends the session', (await fetch(`${SITE}/api/auth/signout`, { method: 'POST', headers: { Cookie: session, Origin: SITE } })).status === 200 && (await fetch(`${SITE}/api/account`, { headers: { Cookie: session } })).status === 401);

  // Friends: what they see of each other, friend links, and what's playing
  const send = (who, path, b) => who(path, { method: 'POST', body: JSON.stringify(b) });
  const fid = (await jsonOf(await f('/api/account'))).account.id;
  const oid = me.account.id;
  let lv = await jsonOf(await o('/api/live?device=00000000'));
  check('someone who joined with an invite is the inviter’s friend', lv.friends.length === 1 && lv.friends[0].id === fid && lv.friends[0].name === `Friend-${run}`, JSON.stringify(lv.friends));
  check('and the other way round', (await jsonOf(await f('/api/live?device=00000000'))).friends.some((x) => x.id === oid));
  const t0 = Date.now() - 5000;
  await send(f, '/api/sync', { items: [
    ['album', 'fa1', 'info', t0, JSON.stringify({ title: 'Shown', artist: 'Someone', year: 2020, mbid: '', plays: 41, source: 'Last.fm', link: 'https://private.example/x' })],
    ['album', 'fa1', 'rating', t0, JSON.stringify({ rating: 9, ratedAt: t0, ratingLog: [[t0, 9]] })],
    ['album', 'fa1', 'review', t0, JSON.stringify({ review: 'for my eyes only', reviewedAt: t0 })],
    ['album', 'fa1', 'genres', t0, JSON.stringify({ genres: [{ name: 'trap', w: 1 }], genresEdited: true })],
    ['album', 'fa1', 'cover', t0, JSON.stringify({ image: 'eclipse-cover://local/aaaaaaaaaaaaaaaaaaaaaaaa.jpg', customImage: 'eclipse-cover://local/aaaaaaaaaaaaaaaaaaaaaaaa.jpg', autoImage: 'https://covers.example/a.jpg' })],
    ['album', 'fa1', 'songs', t0, JSON.stringify({ trackRatings: { 0: { score: 8, at: t0 } } })],
    ['album', 'fa1', 'tracks', t0, JSON.stringify({ tracks: [{ title: 'One' }] })],
    ['log', '2026-12-01', 'aaaaaaaa', t0, '[]'],
  ] });
  // Everything changed in a friend's albums after a point, however many answers it takes.
  const albumsOf = async (who, id, after) => {
    const all = { items: [], rev: after, asks: 0 };
    for (let more = true; more;) {
      const got = await jsonOf(await who(`/api/friends/${id}/albums?after=${all.rev}`));
      all.items.push(...(got.items || []));
      all.rev = got.rev;
      all.asks++;
      more = Boolean(got.more);
    }
    return all;
  };
  const shown = await albumsOf(o, fid, 0);
  const mine = shown.items.filter((it) => it[0] === 'fa1');
  const partOf = (name) => mine.find((it) => it[1] === name);
  check('a friend’s whole library comes, a few hundred parts at a time', shown.asks > 1 && shown.items.filter((it) => it[1] === 'info').length === 951, `${shown.asks} asks, ${shown.items.length} parts`);
  check('a friend sees the album, its rating and its genres', partOf('info') && partOf('info')[3].title === 'Shown' && partOf('rating')[3].rating === 9 && partOf('genres')[3].genres[0].name === 'trap', JSON.stringify(mine));
  check('but not the review, song ratings, songs or listening history', mine.length === 4 && !/eyes only|trackRatings|"One"|Last\.fm|private\.example|:41|ratingLog|2026-12-01/.test(JSON.stringify(shown.items)), JSON.stringify(mine));
  check('a picture kept on their devices is left out for the one found for the album', partOf('cover') && partOf('cover')[3].image === 'https://covers.example/a.jpg');
  check('asked again, there is nothing new', (await albumsOf(o, fid, shown.rev)).items.length === 0);
  await send(f, '/api/sync', { items: [['album', 'fa1', 'rating', Date.now(), JSON.stringify({ rating: 7, ratedAt: Date.now() })], ['album', 'fa1', 'review', Date.now(), JSON.stringify({ review: 'still private' })]] });
  const newer = await albumsOf(o, fid, shown.rev);
  check('a changed rating comes alone', newer.items.length === 1 && newer.items[0][1] === 'rating' && newer.items[0][3].rating === 7 && newer.rev > shown.rev, JSON.stringify(newer));

  // Lists: private until they're shared, and then only what a list is
  const aList = (shared, more = {}) => JSON.stringify({ id: 'l1', title: 'Night drives', note: 'for the road', shared, tint: '#AABBCC', secret: 'x', items: [
    { id: 'i1', kind: 'album', x: 10, y: 20, s: 200, r: 5, look: 'record', named: true, rating: 9, a: { id: 'fa1', title: 'Shown', artist: 'Someone', year: 2020, image: 'eclipse-cover://local/aaaaaaaaaaaaaaaaaaaaaaaa.jpg', review: 'for my eyes only', genres: [{ name: 'trap', w: 1 }] } },
    { id: 'i2', kind: 'text', x: 0, y: 0, s: 30, text: 'two\nlines' },
    { id: 'i3', kind: 'script', x: 0, y: 0 }], ...more });
  const listsOf = async (who) => (await jsonOf(await who(`/api/friends/${fid}/albums?after=${newer.rev}`))).lists;
  await send(f, '/api/sync', { items: [['list', 'l1', 'all', Date.now(), aList(false)], ['list', 'l2', 'all', Date.now(), 'not even json'], ['list', 'l3', 'all', Date.now(), 'null']] });
  const hidden = await o(`/api/friends/${fid}/albums?after=0`);
  check('a friend isn’t told of a list that isn’t shared', (await listsOf(o)).length === 0 && !/Night drives|l1/.test(await hidden.text()) && (await o(`/api/friends/${fid}/lists/l1`)).status === 404);
  await send(f, '/api/sync', { items: [['list', 'l1', 'all', Date.now() + 5, aList(true)]] });
  const index = await listsOf(o);
  const got1 = await jsonOf(await o(`/api/friends/${fid}/lists/l1`));
  check('shared, they are', index.length === 1 && index[0][0] === 'l1' && got1.rev === index[0][1] && got1.list.title === 'Night drives' && got1.list.tint === '#aabbcc' && got1.list.items.length === 2 && got1.list.items[1].text === 'two\nlines', JSON.stringify(got1));
  check('with nothing but what a list is', !/eyes only|secret|rating|eclipse-cover|shared/.test(JSON.stringify(got1)) && got1.list.items[0].a.genres[0].name === 'trap');
  await send(f, '/api/sync', { items: [['list', 'l1', 'all', Date.now() + 10, aList(false)]] });
  check('and not once it’s private again', (await listsOf(o)).length === 0 && (await o(`/api/friends/${fid}/lists/l1`)).status === 404);
  await send(f, '/api/sync', { items: [['list', 'l1', 'all', Date.now() + 15, aList(true)]] });

  const inv2 = (await jsonOf(await o('/api/invites', { method: 'POST' }))).invites.find((i) => i.code).code;
  const third = await appSignIn(`Third-${run}`, inv2);
  const th = as(third.token);
  const tid = (await jsonOf(await th('/api/account'))).account.id;
  check('someone who isn’t their friend sees nothing of them', (await th(`/api/friends/${fid}/albums?after=0`)).status === 404);
  check('nor any list of theirs', (await th(`/api/friends/${fid}/lists/l1`)).status === 404);
  const link1 = (await jsonOf(await send(th, '/api/friends/link', {}))).link;
  check('anyone can make a friend link', typeof link1 === 'string' && link1.length >= 10);
  const whoseLink = await jsonOf(await f(`/api/friends/link/${link1}`));
  check('the link says whose it is', whoseLink.name === `Third-${run}` && whoseLink.already === false && whoseLink.self === false, JSON.stringify(whoseLink));
  check('your own link doesn’t befriend you', (await send(th, '/api/friends', { code: link1 })).status === 400);
  check('a made-up link is refused', (await send(f, '/api/friends', { code: 'not-a-real-link' })).status === 404);
  check('opening it makes them friends', (await send(f, '/api/friends', { code: link1 })).status === 200
    && (await jsonOf(await th('/api/live?device=00000000'))).friends.some((x) => x.id === fid)
    && (await th(`/api/friends/${fid}/albums?after=0`)).status === 200);
  const link2 = (await jsonOf(await send(th, '/api/friends/link', {}))).link;
  check('a new link ends the old one', link2 !== link1 && (await f(`/api/friends/link/${link1}`)).status === 404 && (await f(`/api/friends/link/${link2}`)).status === 200);
  check('the link can be turned off', (await th('/api/friends/link', { method: 'DELETE' })).status === 200 && (await f(`/api/friends/link/${link2}`)).status === 404 && (await jsonOf(await th('/api/live?device=00000000'))).link === '');
  check('either can end it, for both', (await th(`/api/friends/${fid}`, { method: 'DELETE' })).status === 200
    && !(await jsonOf(await f('/api/live?device=00000000'))).friends.some((x) => x.id === tid)
    && (await th(`/api/friends/${fid}/albums?after=0`)).status === 404);

  const JPEG = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]).toString('base64');
  const song = { title: 'A Song', artist: 'A Singer', album: 'An Album', app: 'Spotify', music: true, playing: true, positionMs: 30_000, durationMs: 200_000, receivedAt: Date.now() - 2000, secret: 'x' };
  const said = await jsonOf(await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: song, artKey: 'k1' }));
  check('a device says what it is playing, and is asked for the picture', said.ok === true && said.wantArt === true, JSON.stringify(said));
  check('until the picture comes, nobody is told of one', (await jsonOf(await f('/api/live?device=bbbbbbbb'))).playing.artKey === '');
  check('the picture is taken', (await jsonOf(await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: song, artKey: 'k1', art: JPEG }))).wantArt === false);
  check('and kept while the song is the same', (await jsonOf(await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: song, artKey: 'k1' }))).wantArt === false);
  const theirs = await jsonOf(await f('/api/live?device=bbbbbbbb'));
  check('their other device sees it, with where it is in the song', theirs.playing && theirs.playing.title === 'A Song' && theirs.playing.device === 'aaaaaaaa' && theirs.playing.playing === true && Math.abs(theirs.now - theirs.playing.at - 2000) < 1500 && theirs.playing.secret === undefined, JSON.stringify(theirs.playing));
  check('the device itself isn’t told its own', (await jsonOf(await f('/api/live?device=aaaaaaaa'))).playing === null);
  lv = await jsonOf(await o('/api/live?device=00000000'));
  const fp = lv.friends.find((x) => x.id === fid).playing;
  check('a friend sees the song', fp && fp.title === 'A Song' && fp.artist === 'A Singer' && fp.artKey === 'k1' && fp.positionMs === undefined, JSON.stringify(fp));
  const picture = await o(`/api/live/art?of=${fid}&device=aaaaaaaa&key=k1`);
  check('and its picture', picture.status === 200 && picture.headers.get('content-type') === 'image/jpeg' && Buffer.from(await picture.arrayBuffer()).length === 10);
  check('someone who isn’t a friend gets neither', (await th(`/api/live/art?of=${fid}&device=aaaaaaaa&key=k1`)).status === 404 && !(await jsonOf(await th('/api/live?device=00000000'))).friends.some((x) => x.id === fid));
  check('sharing can be switched off', (await jsonOf(await send(f, '/api/friends/share', { on: false }))).share === false
    && (await jsonOf(await o('/api/live?device=00000000'))).friends.find((x) => x.id === fid).playing === null
    && (await o(`/api/live/art?of=${fid}&device=aaaaaaaa&key=k1`)).status === 404
    && (await jsonOf(await f('/api/live?device=bbbbbbbb'))).share === false);
  check('their own devices still see it', (await jsonOf(await f('/api/live?device=bbbbbbbb'))).playing.title === 'A Song');
  await send(f, '/api/friends/share', { on: true });
  await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: { ...song, playing: false }, artKey: 'k1' });
  check('a paused song is shown to their devices, not to friends', (await jsonOf(await f('/api/live?device=bbbbbbbb'))).playing.playing === false
    && (await jsonOf(await o('/api/live?device=00000000'))).friends.find((x) => x.id === fid).playing === null);
  await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: { ...song, title: 'A Video', album: '', music: false }, artKey: 'k1' });
  check('something not known to be music is shown to their devices, not to friends', (await jsonOf(await f('/api/live?device=bbbbbbbb'))).playing.title === 'A Video'
    && (await jsonOf(await o('/api/live?device=00000000'))).friends.find((x) => x.id === fid).playing === null);
  await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: { ...song, title: 'Next Song' }, artKey: 'k2' });
  check('a new song drops the old picture', (await o(`/api/live/art?of=${fid}&device=aaaaaaaa&key=k1`)).status === 404 && (await o(`/api/live/art?of=${fid}&device=aaaaaaaa&key=k2`)).status === 404);
  await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: { ...song, positionMs: 199_000, receivedAt: Date.now() - 10 * 60_000 }, artKey: 'k2' });
  check('a song that would have ended long ago is forgotten', (await jsonOf(await f('/api/live?device=bbbbbbbb'))).playing === null);
  await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: song, artKey: 'k2' });
  await send(f, '/api/live', { device: 'aaaaaaaa', sent: Date.now(), playing: null });
  check('and one that stopped is gone', (await jsonOf(await f('/api/live?device=bbbbbbbb'))).playing === null);
  check('what’s playing needs a device', (await send(f, '/api/live', { device: 'nope', playing: song })).status === 400);
  await th('/api/account', { method: 'DELETE' });

  // Leaving
  check('renaming', (await jsonOf(await f('/api/account', { method: 'POST', body: JSON.stringify({ name: '  New   name ' }) }))).name === 'New   name');
  check('a friend deletes their account', (await f('/api/account', { method: 'DELETE' })).status === 200 && (await f('/api/account')).status === 401);
  check('the owner’s data is untouched', (await pull(o)).items.length === 4);
  check('and they are nobody’s friend any more', (await jsonOf(await o('/api/live?device=00000000'))).friends.length === 0);
  console.log(failed ? `\n${failed} FAILED` : `\nall passed. The owner is Owner-${run}`);
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
