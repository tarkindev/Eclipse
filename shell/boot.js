'use strict';

// The exe's entry point. It stays the same between code updates: it picks the
// newest app code that fits this exe (built in, or downloaded by the updater
// into %APPDATA%\eclipse\code), runs it, and keeps checking for updates.
// Anything in shell/ ships inside the installer; changing it needs a new one.

const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { cmpVersion, isVersion } = require('./common');
const { Updater } = require('./updater');

const pkg = require('../package.json');

// Keep test data apart from your real library (also read by src/main/main.js).
if (process.env.ECLIPSE_DATA_DIR) app.setPath('userData', path.resolve(process.env.ECLIPSE_DATA_DIR));

const SHELL_API = 1;
const shellVersion = app.isPackaged ? app.getVersion() : pkg.version;
const codeRoot = path.join(app.getPath('userData'), 'code');
const stateFile = path.join(codeRoot, 'state.json');

function readMeta(dir) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'code.json'), 'utf8'));
    return isVersion(meta.version) && isVersion(meta.minShell) ? meta : null;
  } catch {
    return null;
  }
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return { pending: s.pending || null, blocked: Array.isArray(s.blocked) ? s.blocked : [] };
  } catch {
    return { pending: null, blocked: [] };
  }
}

function writeState(state) {
  try {
    fs.mkdirSync(codeRoot, { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  } catch (err) {
    console.error('[eclipse] could not save update state:', err.message);
  }
}

function block(version) {
  const state = readState();
  if (!state.blocked.includes(version)) state.blocked.push(version);
  state.pending = null;
  writeState(state);
  console.error(`[eclipse] code ${version} failed to start; using the previous version instead`);
}

/** The newest code that runs on this exe. A downloaded version that failed to start twice is skipped. */
function chooseCode() {
  if (!app.isPackaged) return { dir: path.join(__dirname, '..', 'src'), version: pkg.version, source: 'dev' };

  const builtinDir = path.join(process.resourcesPath, 'code');
  const builtin = readMeta(builtinDir);
  let best = { dir: builtinDir, version: builtin ? builtin.version : shellVersion, source: 'builtin' };
  const state = readState();
  let entries = [];
  try {
    entries = fs.readdirSync(codeRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {}
  for (const d of entries) {
    if (!isVersion(d.name) || state.blocked.includes(d.name)) continue;
    const dir = path.join(codeRoot, d.name);
    const meta = readMeta(dir);
    if (!meta || meta.version !== d.name || cmpVersion(meta.minShell, shellVersion) > 0) continue;
    if (cmpVersion(meta.version, best.version) > 0) best = { dir, version: meta.version, source: 'downloaded' };
  }

  if (best.source === 'downloaded') {
    const same = state.pending && state.pending.version === best.version;
    if (same && state.pending.attempts >= 2) {
      block(best.version);
      return chooseCode();
    }
    state.pending = { version: best.version, attempts: same ? state.pending.attempts + 1 : 1 };
    writeState(state);
  }

  // Remove downloaded code that is older than what runs now, and leftovers.
  for (const d of entries) {
    const old = isVersion(d.name) && cmpVersion(d.name, best.version) < 0;
    if (old || d.name.startsWith('.tmp-') || state.blocked.includes(d.name)) {
      fs.rm(path.join(codeRoot, d.name), { recursive: true, force: true }, () => {});
    }
  }
  return best;
}

/** Resolve a dependency bundled with the exe to a real file (unpacked from app.asar). */
const shellRequire = createRequire(path.join(app.getAppPath(), 'package.json'));
function resolveDependency(name) {
  return shellRequire.resolve(name).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

function readPublicKey() {
  try {
    return fs.readFileSync(path.join(__dirname, 'update-public-key.pem'), 'utf8');
  } catch {
    return '';
  }
}

function manifestUrl() {
  if (process.env.ECLIPSE_UPDATE_URL) return process.env.ECLIPSE_UPDATE_URL;
  const repo = pkg.eclipse && pkg.eclipse.updates && pkg.eclipse.updates.github;
  return repo ? `https://github.com/${repo}/releases/latest/download/update.json` : '';
}

const code = chooseCode();
const updatesOn = app.isPackaged || Boolean(process.env.ECLIPSE_UPDATE_URL);
const updater = updatesOn
  ? new Updater({
      manifestUrl: manifestUrl(),
      allowHttp: Boolean(process.env.ECLIPSE_UPDATE_URL),
      publicKey: readPublicKey(),
      shellVersion,
      codeVersion: code.version,
      codeRoot,
      isBlocked: (version) => readState().blocked.includes(version),
      downloadDir: path.join(app.getPath('userData'), 'updates'),
    })
  : null;

global.eclipseShell = Object.freeze({
  api: SHELL_API,
  version: shellVersion,
  codeVersion: code.version,
  codeSource: code.source,
  packaged: app.isPackaged,
  resolveDependency,
  /** Called by the app once its window has shown, so this code version counts as working. */
  markHealthy() {
    if (code.source !== 'downloaded') return;
    const state = readState();
    if (state.pending && state.pending.version === code.version) {
      state.pending = null;
      writeState(state);
    }
  },
  updates: updater ? updater.api() : null,
});

if (updater) app.whenReady().then(() => updater.start());

try {
  require(path.join(code.dir, 'main', 'main.js'));
} catch (err) {
  if (code.source !== 'downloaded') throw err;
  console.error('[eclipse] code failed to load:', err);
  block(code.version);
  app.relaunch();
  app.exit(1);
}
