'use strict';

// Builds the web app into out/web: the window's files as they are
// (src/renderer), Eclipse's rules and its flying (src/core/*.wasm), one script holding the shared code and the browser's side
// of it (eclipse.js, bundled from web/main.js), and the page with the
// browser's rules in place of the Windows app's.
//
//   node web/build.js            build once
//   node web/build.js --minify   as it is deployed: small, and kept on the device to open offline
//   node web/build.js --worker   kept on the device too, without the shrinking

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const esbuild = require('esbuild');
const { icons } = require('./icons');

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
const OUT = path.join(ROOT, 'out', 'web');
const { version } = require('../package.json');

// The page says nothing of where it is when it asks other sites for covers
// (some refuse pictures to pages they don't know), like the Windows app; only
// the embedded players are told, which YouTube insists on (src/renderer/engine.js).
//
// What the page may load and reach. Scripts and styles only from the site
// itself, and what's written in Blood (*.wasm). Pictures from anywhere (covers). Requests to any https site, since
// album details, covers and previews come from several; pages from other
// sites are only the two embedded players (and the app's own hidden frame
// for drawing a Wrapped slide to share).
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  "connect-src 'self' https:",
  "media-src 'self' blob:",
  "frame-src 'self' https://www.youtube-nocookie.com https://w.soundcloud.com",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Replace exactly one place in a page, or stop: a page that changed shape shouldn't build quietly wrong. */
function swap(html, name, pattern, to) {
  const found = html.match(pattern);
  if (!found) throw new Error(`web/build.js: ${name} has no ${pattern}`);
  return html.replace(pattern, to);
}

function page(name, edit) {
  const file = path.join(OUT, name);
  let html = fs.readFileSync(file, 'utf8');
  html = swap(html, name, /<meta http-equiv="Content-Security-Policy"\s+content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="${CSP}">\n  <meta name="referrer" content="no-referrer">`);
  fs.writeFileSync(file, edit ? edit(html) : html);
}

// What makes the page an app on a phone's home screen: its name and icon (the manifest, and Apple's own tags), drawn edge to edge.
const INSTALL = [
  '<link rel="icon" href="icon-192.png">',
  '<link rel="manifest" href="manifest.webmanifest">',
  '<link rel="apple-touch-icon" href="icon-180.png">',
  '<meta name="theme-color" content="#0d0d0d">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-title" content="Eclipse">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
].map((tag) => `\n  ${tag}`).join('');

/** Every file under a folder, as paths from it. */
const filesIn = (dir, at = '') => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name), `${at}${e.name}/`) : [`${at}${e.name}`]));

/** The service worker, told which files are the app and given a version that changes when any of them does. */
function worker() {
  const files = filesIn(OUT).filter((f) => f !== 'sw.js' && !f.endsWith('.map')).sort();
  const hash = crypto.createHash('sha256');
  for (const f of files) hash.update(f).update(fs.readFileSync(path.join(OUT, f)));
  const body = fs.readFileSync(path.join(__dirname, 'worker.js'), 'utf8');
  fs.writeFileSync(path.join(OUT, 'sw.js'), `const VERSION = ${JSON.stringify(`${version}-${hash.digest('hex').slice(0, 12)}`)};\nconst FILES = ${JSON.stringify(files)};\n${body}`);
}

async function build({ minify = false, offline = minify } = {}) {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.cpSync(RENDERER, OUT, { recursive: true });
  for (const name of fs.readdirSync(path.join(__dirname, 'page'))) fs.copyFileSync(path.join(__dirname, 'page', name), path.join(OUT, name));
  for (const name of ['eclipse.wasm', 'flight.wasm']) fs.copyFileSync(path.join(ROOT, 'src', 'core', name), path.join(OUT, name));

  page('index.html', (html) => {
    let out = swap(html, 'index.html', /(<link rel="stylesheet" href="wrapped-base\.css">)/, `$1\n  <link rel="stylesheet" href="web.css">${INSTALL}`);
    // Before the window's scripts: they expect `eclipse` to be there already.
    out = swap(out, 'index.html', /(\s*)(<script src="genres\.js"><\/script>)/, '$1<script src="eclipse.js"></script>$1$2');
    return out;
  });
  // The slide's page is a frame of the app's page here, and gets `eclipse` from it.
  page('wrapped-card.html', (html) => swap(html, 'wrapped-card.html', /(\s*)(<script src="wrapped-haze\.js"><\/script>)/, '$1<script src="card-frame.js"></script>$1$2'));

  icons(path.join(ROOT, 'assets', 'eclipse-icon.png'), path.join(OUT, 'icon-'), [180, 192, 512]);

  await esbuild.build({
    entryPoints: [path.join(__dirname, 'main.js')],
    outfile: path.join(OUT, 'eclipse.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    charset: 'utf8',
    inject: [path.join(__dirname, 'shim.js')],
    alias: { electron: path.join(__dirname, 'electron.js') },
    define: { ECLIPSE_VERSION: JSON.stringify(version), ECLIPSE_WORKER: JSON.stringify(Boolean(offline)), global: 'globalThis' },
    minify,
    sourcemap: minify ? false : 'linked',
    logLevel: 'warning',
  });
  if (offline) worker();
  return OUT;
}

module.exports = { build, OUT, sources: [RENDERER, path.join(ROOT, 'src', 'core'), path.join(ROOT, 'src', 'preload.js'), __dirname] };

if (require.main === module) {
  build({ minify: process.argv.includes('--minify'), offline: process.argv.includes('--minify') || process.argv.includes('--worker') })
    .then((out) => console.log(`[eclipse] web app built in ${out}`))
    .catch((err) => { console.error(err.message || err); process.exit(1); });
}
