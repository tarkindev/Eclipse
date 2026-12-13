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

const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const { build } = require('../web/build');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.argv.includes('--port') && process.argv[process.argv.indexOf('--port') + 1]) || 8787;
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false' };

(async () => {
  await build({ offline: process.argv.includes('--worker') });
  console.log('[eclipse] web app built');
  const tables = spawnSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'eclipse', '--local'], { cwd: ROOT, env, stdio: 'inherit' });
  if (tables.status !== 0) process.exit(tables.status || 1);
  const dev = spawn(process.execPath, [WRANGLER, 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--local', '--show-interactive-dev-session=false'], { cwd: ROOT, env, stdio: 'inherit' });
  dev.on('exit', (code) => process.exit(code || 0));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => dev.kill());
})().catch((err) => { console.error(err.message || err); process.exit(1); });
