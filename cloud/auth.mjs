// Accounts: signing in with Discord or Google, the signed-in device, invites.
//
// Eclipse keeps no passwords. A sign-in goes to Discord or Google and comes
// back with who it was; Eclipse keeps that service's id for the person, their
// name and their picture, and nothing else of theirs (no e-mail address).
//
// Only invited people get an account. The first account is the owner's, and
// the owner makes the invite links; each lets one person in.

import { Refusal, json, redirect, random, sha256, cookie, setCookie, body, isLocal } from './http.mjs';
import { friendsByInvite, forgetFriends } from './friends.mjs';
import { forgetDiscord } from './discord.mjs';

const SESSION = 'eclipse_session';
const SIGNIN = 'eclipse_signin';
const SESSION_DAYS = 400;
const DAY = 86400e3;
const PENDING_MS = 10 * 60e3;
const GRANT_MS = 2 * 60e3;
const MAX_INVITES = 50;

const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const picture = (url) => (/^https:\/\/[a-z0-9.-]+\//i.test(String(url || '')) ? String(url).slice(0, 500) : '');

async function form(url, fields) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(fields) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

async function withToken(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

/**
 * Each way of signing in: whether it's set up here, the page to send the
 * browser to, and who came back ({ subject, name, picture }).
 */
const PROVIDERS = {
  discord: {
    ready: (env) => Boolean(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET),
    authorize: (env, back, state) => `https://discord.com/oauth2/authorize?${new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, response_type: 'code', redirect_uri: back, scope: 'identify', state, prompt: 'none' })}`,
    async identify(env, code, back) {
      const t = await form('https://discord.com/api/oauth2/token', { client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: back });
      const u = await withToken('https://discord.com/api/users/@me', t.access_token);
      if (!/^\d{5,25}$/.test(String(u.id || ''))) throw new Error('Discord named nobody');
      return { subject: String(u.id), name: u.global_name || u.username, picture: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : '' };
    },
  },
  google: {
    ready: (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    authorize: (env, back, state) => `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, response_type: 'code', redirect_uri: back, scope: 'openid profile', state, prompt: 'select_account' })}`,
    async identify(env, code, back) {
      const t = await form('https://oauth2.googleapis.com/token', { client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: back });
      const u = await withToken('https://openidconnect.googleapis.com/v1/userinfo', t.access_token);
      if (!u.sub) throw new Error('Google named nobody');
      return { subject: String(u.sub), name: u.name || u.given_name, picture: u.picture };
    },
  },
  // For working on Eclipse on this computer: signs in as whoever is named,
  // with no Discord or Google. Only where DEV_SIGNIN is set (.dev.vars, which
  // is never deployed) and only when the site is this computer's own.
  dev: {
    ready: (env, url) => env.DEV_SIGNIN === '1' && isLocal(url),
    authorize: (env, back, state, url) => `${back}?${new URLSearchParams({ code: clean(url.searchParams.get('name'), 40) || 'Tester', state })}`,
    identify: async (env, code) => ({ subject: clean(code, 40).toLowerCase(), name: clean(code, 40), picture: '' }),
  },
};

const callbackOf = (url, provider) => `${url.origin}/api/auth/callback/${provider}`;

/** The Windows app comes back to an address on its own computer, and nowhere else. */
const APP_BACK = /^http:\/\/127\.0\.0\.1:\d{2,5}\/callback$/;

// ---------------------------------------------------------------------------
// The signed-in device
// ---------------------------------------------------------------------------

/** Who is asking: { account, name, picture, owner, rev, hash }, or null. */
export async function whoIs(request, env, url) {
  const bearer = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('Authorization') || '');
  const token = bearer ? bearer[1] : cookie(request, SESSION);
  if (!token) return null;
  // A cookie rides along on its own, so a change must come from Eclipse's own page.
  if (!bearer && request.method !== 'GET' && request.method !== 'HEAD' && request.headers.get('Origin') !== url.origin) return null;
  const hash = await sha256(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    'SELECT s.account, s.seen_at, s.expires_at, a.name, a.picture, a.owner, a.rev FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.token_hash = ?',
  ).bind(hash).first();
  if (!row || row.expires_at < now) return null;
  // Used again: good for another year. Written at most once a day.
  if (now - row.seen_at > DAY) await env.DB.prepare('UPDATE sessions SET seen_at = ?, expires_at = ? WHERE token_hash = ?').bind(now, now + SESSION_DAYS * DAY, hash).run();
  return { account: row.account, name: row.name, picture: row.picture, owner: Boolean(row.owner), rev: row.rev, hash, cookie: !bearer };
}

export async function signedIn(request, env, url) {
  const who = await whoIs(request, env, url);
  if (!who) throw new Refusal(401, 'Not signed in.', 'signed-out');
  return who;
}

async function newSession(env, account, device) {
  const token = random(32);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, account, device, created_at, seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await sha256(token), account, device, now, now, now + SESSION_DAYS * DAY).run();
  return token;
}

// ---------------------------------------------------------------------------
// Signing in
// ---------------------------------------------------------------------------

/** GET /api/auth/start?provider=…[&invite=…][&link=1] or, from the Windows app, [&app=…&challenge=…&state=…] */
async function start(request, env, url) {
  const q = url.searchParams;
  const name = q.get('provider') || '';
  const p = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : null;
  const app = q.get('app') || '';
  if (app && !APP_BACK.test(app)) throw new Refusal(400, 'Not an address the Windows app comes back to.');
  const appState = clean(q.get('state'), 100);
  if (!p || !p.ready(env, url)) return app ? redirect(`${app}?${new URLSearchParams({ error: 'unavailable', state: appState })}`) : redirect('/?signin=unavailable');
  const challenge = q.get('challenge') || '';
  if (app && !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new Refusal(400, 'The Windows app’s sign-in is missing its check.');
  let link = '';
  if (q.get('link') === '1') {
    const who = await whoIs(request, env, url);
    if (!who) return redirect('/?signin=signed-out');
    link = who.account;
  }
  const state = random(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM pending WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM grants WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO pending (state_hash, provider, invite, app, challenge, app_state, link, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(await sha256(state), name, clean(q.get('invite'), 60), app, challenge, appState, link, now + PENDING_MS),
  ]);
  // The browser that leaves is the one that must come back.
  return redirect(p.authorize(env, callbackOf(url, name), state, url), [['Set-Cookie', setCookie(url, SIGNIN, state, PENDING_MS / 1000, '/api/auth')]]);
}

/** GET /api/auth/callback/<provider>?code=…&state=… */
async function callback(request, env, url, name) {
  const q = url.searchParams;
  const state = q.get('state') || '';
  const forget = ['Set-Cookie', setCookie(url, SIGNIN, '', 0, '/api/auth')];
  const p = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : null;
  const row = state && state === cookie(request, SIGNIN)
    ? await env.DB.prepare('DELETE FROM pending WHERE state_hash = ? RETURNING *').bind(await sha256(state)).first()
    : null;
  if (!p || !row || row.provider !== name || row.expires_at < Date.now()) return redirect('/?signin=expired', [forget]);

  const done = (params, headers = []) => redirect(row.app ? `${row.app}?${new URLSearchParams({ ...params, state: row.app_state })}` : `/?${new URLSearchParams(params)}`, [forget, ...headers]);
  const fail = (why) => done(row.app ? { error: why } : { signin: why });
  if (q.get('error') || !q.get('code')) return fail('declined');

  let who;
  try {
    who = await p.identify(env, q.get('code'), callbackOf(url, name));
  } catch (err) {
    console.error(`[eclipse] ${name} sign-in failed: ${err.message}`);
    return fail('failed');
  }
  const now = Date.now();
  const subject = clean(who.subject, 100);
  const display = clean(who.name, 60) || 'Listener';
  const known = await env.DB.prepare('SELECT account FROM identities WHERE provider = ? AND subject = ?').bind(name, subject).first();

  // A second sign-in being added to an account that's already open.
  if (row.link) {
    if (known && known.account !== row.link) return fail('taken');
    if (!known) await env.DB.prepare('INSERT INTO identities (provider, subject, account, name, added_at) VALUES (?, ?, ?, ?, ?)').bind(name, subject, row.link, display, now).run();
    return done({ signin: 'added' });
  }

  let account = known ? known.account : '';
  if (account) {
    await env.DB.prepare('UPDATE identities SET name = ? WHERE provider = ? AND subject = ?').bind(display, name, subject).run();
  } else {
    // Somebody new. The very first account is the owner's; everyone after needs an invite nobody has used.
    account = random(12);
    const first = !(await env.DB.prepare('SELECT 1 AS x FROM accounts LIMIT 1').first());
    if (!first) {
      const claimed = row.invite
        ? await env.DB.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL RETURNING code').bind(account, now, row.invite).first()
        : null;
      if (!claimed) return fail(row.invite ? 'invite-used' : 'uninvited');
    }
    await env.DB.batch([
      env.DB.prepare('INSERT INTO accounts (id, name, picture, owner, rev, created_at) VALUES (?, ?, ?, ?, 0, ?)').bind(account, display, picture(who.picture), first ? 1 : 0, now),
      env.DB.prepare('INSERT INTO identities (provider, subject, account, name, added_at) VALUES (?, ?, ?, ?, ?)').bind(name, subject, account, display, now),
      // Whoever invited them is their first friend.
      ...(first ? [] : friendsByInvite(env, account, row.invite, now)),
    ]);
  }

  if (row.app) {
    // The Windows app gets a code to trade for its token; only the app that started this can trade it.
    const code = random(32);
    await env.DB.prepare('INSERT INTO grants (code_hash, account, challenge, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256(code), account, row.challenge, now + GRANT_MS).run();
    return done({ code });
  }
  const token = await newSession(env, account, 'web');
  return done({ signin: 'ok' }, [['Set-Cookie', setCookie(url, SESSION, token, SESSION_DAYS * 86400)]]);
}

/** POST /api/auth/token { code, verifier }: the Windows app's token. */
async function token(request, env) {
  const b = await body(request, 4096);
  const row = await env.DB.prepare('DELETE FROM grants WHERE code_hash = ? RETURNING *').bind(await sha256(String(b.code || ''))).first();
  if (!row || row.expires_at < Date.now() || (await sha256(String(b.verifier || ''), 'base64url')) !== row.challenge) throw new Refusal(400, 'That sign-in has expired. Start it again from Eclipse.');
  return json({ token: await newSession(env, row.account, 'app') });
}

async function signOut(request, env, url) {
  const who = await whoIs(request, env, url);
  if (who) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(who.hash).run();
  return json({ ok: true }, 200, { 'Set-Cookie': setCookie(url, SESSION, '', 0) });
}

// ---------------------------------------------------------------------------
// The account
// ---------------------------------------------------------------------------

/** GET /api/me: who is signed in on this device, or that nobody is. (Asked at every start, so "nobody" is an answer, not an error.) */
async function me(request, env, url) {
  const who = await whoIs(request, env, url);
  if (!who) return json({ now: Date.now(), account: null });
  const ids = await env.DB.prepare('SELECT provider, name FROM identities WHERE account = ? ORDER BY added_at').bind(who.account).all();
  return json({ now: Date.now(), account: { id: who.account, name: who.name, picture: who.picture, owner: who.owner }, rev: who.rev, signIns: ids.results });
}

async function account(request, env, url) {
  const who = await signedIn(request, env, url);
  if (request.method === 'GET') return me(request, env, url);
  if (request.method === 'POST') {
    const name = clean((await body(request, 4096)).name, 60);
    if (!name) throw new Refusal(400, 'A name can’t be empty.');
    await env.DB.prepare('UPDATE accounts SET name = ? WHERE id = ?').bind(name, who.account).run();
    return json({ ok: true, name });
  }
  if (request.method === 'DELETE') {
    const id = who.account;
    await env.DB.batch([
      ...['items', 'covers', 'identities', 'sessions'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE account = ?`).bind(id)),
      ...forgetFriends(env, id),
      ...forgetDiscord(env, id),
      env.DB.prepare('DELETE FROM invites WHERE created_by = ? AND used_by IS NULL').bind(id),
      env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(id),
      // The owner leaving passes the invites on to whoever has been here longest.
      env.DB.prepare('UPDATE accounts SET owner = 1 WHERE id = (SELECT id FROM accounts ORDER BY created_at LIMIT 1) AND NOT EXISTS (SELECT 1 FROM accounts WHERE owner = 1)'),
    ]);
    return json({ ok: true }, 200, { 'Set-Cookie': setCookie(url, SESSION, '', 0) });
  }
  throw new Refusal(405, 'Not that way.');
}

async function invites(request, env, url, code) {
  const who = await signedIn(request, env, url);
  if (!who.owner) throw new Refusal(403, 'Only the owner of this Eclipse can invite people.');
  if (request.method === 'POST' && !code) {
    const open = await env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE used_by IS NULL').first();
    if (open.n >= MAX_INVITES) throw new Refusal(400, 'There are a lot of unused invites already. Remove some first.');
    await env.DB.prepare('INSERT INTO invites (code, created_by, created_at) VALUES (?, ?, ?)').bind(random(12), who.account, Date.now()).run();
  } else if (request.method === 'DELETE' && code) {
    await env.DB.prepare('DELETE FROM invites WHERE code = ? AND used_by IS NULL').bind(code).run();
  } else if (request.method !== 'GET') {
    throw new Refusal(405, 'Not that way.');
  }
  const list = await env.DB.prepare('SELECT i.code, i.created_at, i.used_at, a.name AS used_by FROM invites i LEFT JOIN accounts a ON a.id = i.used_by ORDER BY i.created_at DESC LIMIT 200').all();
  return json({ invites: list.results.map((i) => ({ code: i.used_at ? '' : i.code, createdAt: i.created_at, usedAt: i.used_at, usedBy: i.used_at ? i.used_by || 'someone who has left' : '' })) });
}

/** Everything under /api/auth, /api/account and /api/invites, or null when it's none of them. */
export function auth(request, env, url) {
  const path = url.pathname;
  const get = request.method === 'GET';
  if (path === '/api/config' && get) return json({ signIns: Object.keys(PROVIDERS).filter((k) => PROVIDERS[k].ready(env, url)) });
  if (path === '/api/auth/start' && get) return start(request, env, url);
  const back = /^\/api\/auth\/callback\/([a-z]+)$/.exec(path);
  if (back && get) return callback(request, env, url, back[1]);
  if (path === '/api/auth/token' && request.method === 'POST') return token(request, env);
  if (path === '/api/auth/signout' && request.method === 'POST') return signOut(request, env, url);
  if (path === '/api/me' && get) return me(request, env, url);
  if (path === '/api/account') return account(request, env, url);
  const inv = /^\/api\/invites(?:\/([A-Za-z0-9_-]{6,60}))?$/.exec(path);
  if (inv) return invites(request, env, url, inv[1] || '');
  return null;
}
