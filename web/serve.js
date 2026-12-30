'use strict';

// The web app on this computer, for working on it: builds it (again whenever
// a source file has changed and the page is reloaded), serves it, and runs
// Eclipse's proxy beside it. Only this computer can reach it.
//
//   node web/serve.js                 http://127.0.0.1:4174
//   node web/serve.js --port 5000
//   node web/serve.js --seed <folder> also serves that folder at /seed, for
//                                     filling a test browser with a library
//   node web/serve.js --worker        keeps the app on the device as the deployed
//                                     site does (see web/worker.js); without it
//                                     a reload always shows the newest build

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Readable } = require('node:stream');
const { build, OUT, sources } = require('./build');
const { proxy } = require('./proxy');

const PORT = Number(process.argv.includes('--port') && process.argv[process.argv.indexOf('--port') + 1]) || Number(process.env.PORT) || 4174;
const OFFLINE = process.argv.includes('--worker');
const SEED = process.argv.includes('--seed') ? path.resolve(process.argv[process.argv.indexOf('--seed') + 1] || '.') : '';
const TYPES = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', wasm: 'application/wasm', jpg: 'image/jpeg', ico: 'image/x-icon', webmanifest: 'application/manifest+json',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
};

/** When any source file last changed. */
function newest(target) {
  const st = fs.statSync(target);
  if (!st.isDirectory()) return st.mtimeMs;
  let latest = 0;
  for (const name of fs.readdirSync(target)) latest = Math.max(latest, newest(path.join(target, name)));
  return latest;
}

let builtAt = 0;
let building = null;
function upToDate() {
  if (building) return building;
  const changed = Math.max(...sources.map(newest));
  if (changed <= builtAt) return Promise.resolve();
  building = build({ offline: OFFLINE }).then(() => { builtAt = changed; console.log('[eclipse] web app built'); })
    .finally(() => { building = null; });
  return building;
}

async function answer(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (url.pathname === '/proxy') {
    const got = await proxy(new Request(url, { method: req.method, headers: req.headers }));
    res.writeHead(got.status, Object.fromEntries(got.headers));
    if (got.body) Readable.fromWeb(got.body).on('error', () => res.destroy()).pipe(res); else res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  if (SEED && (url.pathname === '/seed' || url.pathname.startsWith('/seed/'))) { seed(url.pathname.slice(6), res); return; }
  const name = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  if (name === 'index.html') await upToDate();
  const file = path.resolve(OUT, name);
  if (!file.startsWith(OUT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
}

/** A test library's files: /seed lists them, /seed/<name> is one. */
function seed(name, res) {
  const all = (dir, at = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(dir, e.name), `${at}${e.name}/`) : [`${at}${e.name}`]));
  if (!name) { res.writeHead(200, { 'Content-Type': TYPES.json, 'Cache-Control': 'no-store' }); res.end(JSON.stringify(all(SEED))); return; }
  const file = path.resolve(SEED, decodeURIComponent(name));
  if (!file.startsWith(SEED + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}

http.createServer((req, res) => {
  answer(req, res).catch((err) => {
    console.error(`[eclipse] ${req.url}: ${err.message}`);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(err.message || err));
  });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`[eclipse] web app at http://127.0.0.1:${PORT}`);
  upToDate().catch((err) => console.error(err.message || err));
});
