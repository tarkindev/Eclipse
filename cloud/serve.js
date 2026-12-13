'use strict';

// The whole site on this computer, for working on accounts and sync: builds
// the web app, sets up a database kept in .wrangler/, and runs the Worker
// with Cloudflare's own tool. Nothing here reaches Cloudflare, and no
// Cloudflare account is needed.
//
//   node cloud/serve.js              http://127.0.0.1:8787 (and http://localhost:8787)
//   node cloud/serve.js --port 9000
//
// Signing in here: .dev.vars holds what the Worker is told on this computer.
// With DEV_SIGNIN=1 in it, /api/auth/start?provider=dev&name=Someone signs in
// as Someone with no Discord or Google. Put DISCORD_CLIENT_ID and the rest
// there to try the real ones (see the README). .dev.vars is never committed.
//
//   node cloud/serve.js --discord-check
// runs it for cloud/checks/discord.js: the /eclipse command is then signed
// with a key made for the occasion (kept in .wrangler/), what the site would
// send to Discord goes to that check instead, and the database is a new, empty
// one of its own (.wrangler/discord-check), so the usual one is left alone.

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('../web/build');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.argv.includes('--port') && process.argv[process.argv.indexOf('--port') + 1]) || 8787;
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };
const DISCORD_CHECK = { key: path.join(ROOT, '.wrangler', 'discord-check.json'), state: path.join(ROOT, '.wrangler', 'discord-check'), api: 'http://127.0.0.1:8799', app: '100000000000000000' };

/** What the Worker is told for cloud/checks/discord.js: a signing key of its own, and where "Discord" is. */
function discordCheck() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(DISCORD_CHECK.key), { recursive: true });
  fs.writeFileSync(DISCORD_CHECK.key, JSON.stringify({ privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), api: DISCORD_CHECK.api, app: DISCORD_CHECK.app }));
  const told = { DISCORD_PUBLIC_KEY: Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex'), DISCORD_API: DISCORD_CHECK.api, DISCORD_CLIENT_ID: DISCORD_CHECK.app, DISCORD_CLIENT_SECRET: 'check', DEV_SIGNIN: '1' };
  fs.rmSync(DISCORD_CHECK.state, { recursive: true, force: true });
  return ['--persist-to', DISCORD_CHECK.state, ...Object.entries(told).flatMap(([k, v]) => ['--var', `${k}:${v}`])];
}

(async () => {
  await build({ offline: process.argv.includes('--worker') });
  console.log('[eclipse] web app built');
  const vars = process.argv.includes('--discord-check') ? discordCheck() : [];
  const tables = spawnSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'eclipse', '--local', ...vars.slice(0, 2)], { cwd: ROOT, env, stdio: 'inherit' });
  if (tables.status !== 0) process.exit(tables.status || 1);
  const dev = spawn(process.execPath, [WRANGLER, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--show-interactive-dev-session=false', ...vars], { cwd: ROOT, env, stdio: 'inherit' });
  dev.on('exit', (code) => process.exit(code || 0));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => dev.kill());
})().catch((err) => { console.error(err.message || err); process.exit(1); });
