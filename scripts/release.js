'use strict';

// Builds and publishes an Eclipse update.
//
//   npm run release -- --bump patch          bump the version, then publish
//   npm run release                          publish the version in package.json
//   npm run release -- --installer           also build a new installer even if not needed
//   npm run release -- --fresh-installer     also build an installer for new downloads only;
//                                            installed copies keep their exe and take the code update
//   npm run release -- --notes "What's new"  release notes on GitHub
//   npm run release -- --notes-file <file>   the same, from a text file (Markdown)
//   npm run release -- --local <dir> --base-url <url>
//                                            write the release to a folder instead of GitHub (for testing)
//   npm run build:win                        only build the installer (dist/Eclipse-Setup-<version>.exe)
//
// Every release has a signed update.json and a code bundle. A new installer is
// built only when something inside the exe changed (Electron, dependencies,
// shell/, the build settings or the icon); otherwise installed copies just
// download the code bundle. GitHub uploads need a token with Contents: read
// and write on the repo: GH_TOKEN if it's set, else the script asks for it.

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { cmpVersion, createPack, sha256, signManifest, verifyManifest } = require('../shell/common');
const { privateKeyPath } = require('./paths');

const ROOT = path.join(__dirname, '..');
const PKG_FILE = path.join(ROOT, 'package.json');
const LOCK_FILE = path.join(ROOT, 'package-lock.json');
const SRC = path.join(ROOT, 'src');
const STAGE = path.join(ROOT, 'out', 'code');
const DIST = path.join(ROOT, 'dist');
const PUBLIC_KEY = path.join(ROOT, 'shell', 'update-public-key.pem');

function parseArgs(argv) {
  const args = { bump: '', installer: false, fresh: false, local: '', baseUrl: '', buildOnly: false, notes: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bump') args.bump = argv[++i];
    else if (a === '--installer') args.installer = true;
    else if (a === '--fresh-installer') args.fresh = true;
    else if (a === '--local') args.local = path.resolve(argv[++i]);
    else if (a === '--base-url') args.baseUrl = String(argv[++i] || '').replace(/\/+$/, '');
    else if (a === '--build-only') args.buildOnly = true;
    else if (a === '--notes') args.notes = argv[++i] || '';
    else if (a === '--notes-file') args.notes = fs.readFileSync(path.resolve(argv[++i] || ''), 'utf8').trim();
    else throw new Error(`Unknown option ${a}`);
  }
  if (args.bump && !['patch', 'minor', 'major'].includes(args.bump)) throw new Error('--bump takes patch, minor or major');
  if (args.local && !args.baseUrl) throw new Error('--local needs --base-url (where the folder will be served from)');
  return args;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);

function bump(kind) {
  const pkg = readJson(PKG_FILE);
  const [maj, min, pat] = pkg.version.split('.').map(Number);
  pkg.version = kind === 'major' ? `${maj + 1}.0.0` : kind === 'minor' ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
  writeJson(PKG_FILE, pkg);
  const lock = readJson(LOCK_FILE);
  lock.version = pkg.version;
  if (lock.packages && lock.packages['']) lock.packages[''].version = pkg.version;
  writeJson(LOCK_FILE, lock);
  console.log(`Version is now ${pkg.version}`);
}

/** A hash of everything that ends up inside the exe, so we know when a new installer is needed. */
function shellFingerprint() {
  const h = crypto.createHash('sha256');
  const addDir = (dir, rel = '') => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) addDir(dir, r);
      else h.update(`${r}\0`).update(fs.readFileSync(path.join(dir, r)));
    }
  };
  addDir(path.join(ROOT, 'shell'));
  const pkg = readJson(PKG_FILE);
  for (const key of ['version', 'scripts', 'description', 'devDependencies']) delete pkg[key];
  h.update(JSON.stringify(pkg));
  // Runtime dependencies and Electron; build-only tools don't change the exe's behavior.
  const lock = readJson(LOCK_FILE);
  const runtime = Object.entries(lock.packages || {})
    .filter(([name, p]) => name && (!p.dev || name === 'node_modules/electron'))
    .map(([name, p]) => `${name}@${p.version}#${p.integrity || ''}`)
    .sort();
  h.update(runtime.join('\n'));
  const icon = readJson(PKG_FILE).build.win.icon;
  h.update(fs.readFileSync(path.join(ROOT, icon)));
  return h.digest('hex');
}

/** Copy src/ to out/code with its code.json: the code built into the installer. */
function stageCode(version, minShell) {
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.cpSync(SRC, STAGE, { recursive: true });
  writeJson(path.join(STAGE, 'code.json'), { version, minShell });
}

async function buildInstaller(version) {
  stageCode(version, version);
  const builder = require('electron-builder');
  await builder.build({ targets: builder.Platform.WINDOWS.createTarget('nsis'), publish: 'never' });
  const file = path.join(DIST, `Eclipse-Setup-${version}.exe`);
  if (!fs.existsSync(file)) throw new Error(`The build did not produce ${file}`);
  return file;
}

async function liveManifest(args, repo, publicKey) {
  let text = null;
  if (args.local) {
    const file = path.join(args.local, 'update.json');
    if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8');
  } else {
    const res = await fetch(`https://github.com/${repo}/releases/latest/download/update.json`, { cache: 'no-store' });
    if (res.ok) text = await res.text();
    else if (res.status !== 404) throw new Error(`Could not read the published update.json (HTTP ${res.status})`);
  }
  return text ? verifyManifest(text, publicKey) : null;
}

async function github(token, method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body && !Buffer.isBuffer(body) ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${url.split('?')[0]} failed (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? null : res.json();
}

/** What's on the clipboard, as text. */
const clipboard = () => String(spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'], { encoding: 'utf8', windowsHide: true }).stdout || '');

/** Ask for a line in the terminal, showing stars for what's typed or pasted. */
function askHidden(question, input = process.stdin, paste = clipboard) {
  return new Promise((resolve, reject) => {
    process.stdout.write(`${question}\n> `);
    const rl = readline.createInterface({ input, output: new Writable({ write: (_chunk, _enc, done) => done() }), terminal: true });
    let answer = null;
    input.on('keypress', (_ch, key) => {
      if (answer !== null) return;
      // Some Windows terminals hand Ctrl+V to the program instead of pasting.
      if (key && key.ctrl && key.name === 'v') rl.write(paste().trim().split(/\s/)[0]);
      process.stdout.write(`\r\x1b[K> ${'*'.repeat(Math.min(rl.line.length, 40))}`);
    });
    rl.on('line', (line) => { answer = line.trim(); rl.close(); });
    rl.on('close', () => { process.stdout.write('\n'); if (answer) resolve(answer); else reject(new Error('No token given. Nothing was changed.')); });
  });
}

/** The GitHub token, checked before anything is changed or built. */
async function githubToken(repo) {
  let token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    if (!process.stdin.isTTY) throw new Error('Set GH_TOKEN to a GitHub token that can write to the repo, then run this again.');
    token = await askHidden('Paste your GitHub token (Ctrl+V or right-click), then press Enter. It shows as stars.');
  }
  try { await github(token, 'GET', `https://api.github.com/repos/${repo}`); } catch (err) {
    throw new Error(/HTTP 401/.test(err.message) ? 'GitHub did not accept that token. Nothing was changed.' : `${err.message}\nNothing was changed.`);
  }
  return token;
}

async function publishGithub(token, repo, version, files, notes) {
  const api = `https://api.github.com/repos/${repo}`;
  // A draft first, so "latest" never points at a release without its update.json.
  const release = await github(token, 'POST', `${api}/releases`, { tag_name: `v${version}`, name: `Eclipse ${version}`, body: notes, draft: true });
  const uploadBase = release.upload_url.replace(/\{.*$/, '');
  for (const file of files) {
    const name = path.basename(file);
    console.log(`Uploading ${name}…`);
    await github(token, 'POST', `${uploadBase}?name=${encodeURIComponent(name)}`, fs.readFileSync(file), { 'Content-Type': 'application/octet-stream' });
  }
  await github(token, 'PATCH', `${api}/releases/${release.id}`, { draft: false, make_latest: 'true' });
  return `https://github.com/${repo}/releases/tag/v${version}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { updates } = readJson(PKG_FILE).eclipse || {};
  const token = !args.local && !args.buildOnly && updates && updates.github ? await githubToken(updates.github) : '';
  if (args.bump) bump(args.bump);
  const pkg = readJson(PKG_FILE);
  const version = pkg.version;

  if (args.buildOnly) {
    const file = await buildInstaller(version);
    console.log(`\nInstaller: ${file}`);
    return;
  }

  const repo = pkg.eclipse && pkg.eclipse.updates && pkg.eclipse.updates.github;
  if (!args.local && !repo) throw new Error('Set eclipse.updates.github in package.json to "owner/repo".');
  if (!fs.existsSync(PUBLIC_KEY)) throw new Error('No update key yet. Run `npm run keygen` first.');
  const keyFile = privateKeyPath();
  if (!fs.existsSync(keyFile)) throw new Error(`The signing key is missing (${keyFile}). Restore it from your backup, or set ECLIPSE_SIGNING_KEY.`);
  const privateKey = fs.readFileSync(keyFile, 'utf8');
  const publicKey = fs.readFileSync(PUBLIC_KEY, 'utf8');
  // Catch a mismatched key pair before anything is published.
  verifyManifest(signManifest({ version: '0.0.0' }, privateKey), publicKey);

  const live = await liveManifest(args, repo, publicKey);
  if (live && cmpVersion(version, live.version) <= 0) {
    throw new Error(`${version} is not newer than the published ${live.version}. Use --bump patch (or minor, major).`);
  }

  const fileUrl = (v, name) => (args.local ? `${args.baseUrl}/v${v}/${name}` : `https://github.com/${repo}/releases/download/v${v}/${name}`);
  const fingerprint = shellFingerprint();
  const needInstaller = args.installer || !live || !live.installer || live.installer.fingerprint !== fingerprint;
  const outDir = path.join(DIST, 'release', `v${version}`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const assets = [];

  let installer = live && live.installer;
  if (needInstaller) {
    console.log(live ? 'Something inside the exe changed: building a new installer.' : 'First release: building the installer.');
    const built = await buildInstaller(version);
    const name = path.basename(built);
    const dest = path.join(outDir, name);
    fs.copyFileSync(built, dest);
    assets.push(dest);
    const buf = fs.readFileSync(dest);
    installer = { version, url: fileUrl(version, name), sha256: sha256(buf), size: buf.length, fingerprint };
  } else {
    console.log(`Code-only update: installed copies keep their exe (installer ${installer.version}).`);
  }

  // What someone new downloads. Usually the installer above; with --fresh-installer a newer one
  // with this version's code built in, which installed copies are never sent.
  let download = !needInstaller && live && live.download ? live.download : null;
  if (!needInstaller && args.fresh) {
    console.log('Building an installer for new downloads.');
    const built = await buildInstaller(version);
    const name = path.basename(built);
    const dest = path.join(outDir, name);
    fs.copyFileSync(built, dest);
    assets.push(dest);
    download = { version, url: fileUrl(version, name) };
  }

  const minShell = installer.version;
  const packName = `eclipse-code-${version}.ecpack`;
  const pack = createPack(SRC, { version, minShell });
  fs.writeFileSync(path.join(outDir, packName), pack);
  assets.push(path.join(outDir, packName));

  const manifest = signManifest({
    version,
    released: new Date().toISOString(),
    code: { version, minShell, url: fileUrl(version, packName), sha256: sha256(pack), size: pack.length },
    installer,
    ...(download ? { download } : {}),
  }, privateKey);
  const manifestFile = path.join(outDir, 'update.json');
  fs.writeFileSync(manifestFile, manifest);
  assets.push(manifestFile);

  if (args.local) {
    const dest = path.join(args.local, `v${version}`);
    fs.mkdirSync(dest, { recursive: true });
    for (const f of assets) fs.copyFileSync(f, path.join(dest, path.basename(f)));
    fs.copyFileSync(manifestFile, path.join(args.local, 'update.json'));
    console.log(`\nWrote release ${version} to ${args.local}`);
    return;
  }

  const notes = [
    args.notes,
    needInstaller
      ? `New installer: **Eclipse-Setup-${version}.exe**.`
      : download && download.version === version
        ? `New here? Download **Eclipse-Setup-${version}.exe** below. Installed copies update themselves; they don't need it.`
        : `Code update: installed copies update themselves. New here? Download [Eclipse-Setup-${(download || installer).version}.exe](${(download || installer).url}); it updates itself on first launch.`,
  ].filter(Boolean).join('\n\n');
  const url = await publishGithub(token, repo, version, assets, notes);
  console.log(`\nPublished Eclipse ${version}: ${url}`);
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exitCode = 1;
});
