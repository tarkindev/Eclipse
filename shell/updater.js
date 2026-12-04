'use strict';

// Checks the signed update manifest (update.json in the latest GitHub release)
// and downloads what's newer:
//  - a code bundle, when only the app code changed: applied on the next launch;
//  - a new installer, when the exe itself changed (Electron, dependencies, this
//    shell): run silently when you restart or quit.
// Nothing runs unless the manifest's Ed25519 signature checks out against the
// public key built into the exe, and every file matches its SHA-256.

const { app, net } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { cmpVersion, extractPack, isVersion, sha256, verifyManifest } = require('./common');

const FIRST_CHECK_MS = 8000;
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const MAX_CODE_BYTES = 64 * 1024 * 1024;
const MAX_INSTALLER_BYTES = 512 * 1024 * 1024;

class Updater extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.busy = false;
    this.installer = null; // { file, version } once downloaded
    this.installing = false;
    this.status = { state: 'idle' };
  }

  set(status) {
    this.status = { ...status, checkedAt: status.checkedAt || this.status.checkedAt || 0 };
    this.emit('status', { ...this.status });
  }

  start() {
    this.cleanDownloads();
    app.on('will-quit', () => this.installOnQuit());
    setTimeout(() => this.check(), FIRST_CHECK_MS);
    setInterval(() => this.check(), CHECK_EVERY_MS).unref();
  }

  api() {
    return Object.freeze({
      status: () => ({ ...this.status }),
      check: () => this.check(),
      restart: () => this.restart(),
      onStatus: (cb) => {
        this.on('status', cb);
        return () => this.off('status', cb);
      },
    });
  }

  async check() {
    if (this.busy || this.status.state === 'ready') return { ...this.status };
    const { manifestUrl, publicKey, shellVersion, codeVersion } = this.opts;
    if (!manifestUrl || !publicKey) {
      this.set({ state: 'off', error: 'Updates are not set up in this build.' });
      return { ...this.status };
    }
    this.busy = true;
    this.set({ state: 'checking' });
    try {
      const res = await net.fetch(manifestUrl, { cache: 'no-store' });
      // No release published yet.
      if (res.status === 404) return this.done({ state: 'current' });
      if (!res.ok) throw new Error(`Update check failed (HTTP ${res.status})`);
      const m = verifyManifest(await res.text(), publicKey);

      const inst = m.installer;
      const code = m.code;
      // A version that already failed to start here is not offered again.
      const codeFits = (shell) => code && isVersion(code.version) && isVersion(code.minShell)
        && cmpVersion(code.minShell, shell) <= 0 && !this.opts.isBlocked(code.version);

      if (inst && isVersion(inst.version) && cmpVersion(inst.version, shellVersion) > 0) {
        // A new exe. Fetch the newest code for it too, so one restart brings everything.
        const file = await this.fetchInstaller(inst);
        if (codeFits(inst.version) && cmpVersion(code.version, inst.version) > 0) await this.fetchCode(code);
        this.installer = { file, version: inst.version };
        const version = codeFits(inst.version) && cmpVersion(code.version, inst.version) > 0 ? code.version : inst.version;
        return this.done({ state: 'ready', kind: 'installer', version });
      }
      if (codeFits(shellVersion) && cmpVersion(code.version, codeVersion) > 0) {
        await this.fetchCode(code);
        return this.done({ state: 'ready', kind: 'code', version: code.version });
      }
      return this.done({ state: 'current' });
    } catch (err) {
      console.error('[eclipse] update:', err.message);
      return this.done({ state: 'error', error: err.message });
    }
  }

  done(status) {
    this.busy = false;
    this.set({ ...status, checkedAt: Date.now() });
    return { ...this.status };
  }

  url(entry) {
    const url = new URL(entry.url, this.opts.manifestUrl);
    if (url.protocol !== 'https:' && !(this.opts.allowHttp && url.protocol === 'http:')) {
      throw new Error(`Refusing to download over ${url.protocol}`);
    }
    return url.href;
  }

  /** Download into memory or a file, checking size and SHA-256. Reports progress. */
  async download(entry, limit, file) {
    if (!/^[0-9a-f]{64}$/.test(entry.sha256 || '') || !(entry.size > 0) || entry.size > limit) {
      throw new Error('Update manifest entry is malformed');
    }
    const res = await net.fetch(this.url(entry), { cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const hash = crypto.createHash('sha256');
    const chunks = [];
    const out = file ? fs.createWriteStream(`${file}.part`) : null;
    let received = 0;
    let lastPct = -1;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > entry.size) throw new Error('Download is larger than expected');
        hash.update(value);
        if (out) {
          if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        } else {
          chunks.push(Buffer.from(value));
        }
        const pct = Math.floor((received / entry.size) * 100);
        if (pct !== lastPct) {
          lastPct = pct;
          this.set({ state: 'downloading', progress: pct, version: this.downloadingVersion });
        }
      }
      if (out) await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
      if (received !== entry.size || hash.digest('hex') !== entry.sha256) throw new Error('Download did not match the update manifest');
    } catch (err) {
      if (out) {
        out.destroy();
        fs.rmSync(`${file}.part`, { force: true });
      }
      throw err;
    }
    if (!file) return Buffer.concat(chunks);
    fs.renameSync(`${file}.part`, file);
    return file;
  }

  async fetchCode(code) {
    const { codeRoot } = this.opts;
    const dest = path.join(codeRoot, code.version);
    if (fs.existsSync(path.join(dest, 'code.json'))) return;
    this.downloadingVersion = code.version;
    const buf = await this.download(code, MAX_CODE_BYTES);
    const tmp = path.join(codeRoot, `.tmp-${code.version}-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(codeRoot, { recursive: true });
    try {
      const meta = extractPack(buf, tmp);
      if (meta.version !== code.version || meta.minShell !== code.minShell) throw new Error('Code bundle does not match the update manifest');
      fs.renameSync(tmp, dest);
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      if (!fs.existsSync(path.join(dest, 'code.json'))) throw err; // another Eclipse window got there first
    }
  }

  async fetchInstaller(inst) {
    const dir = this.opts.downloadDir;
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `Eclipse-Setup-${inst.version}.exe`);
    if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === inst.sha256) return file;
    this.downloadingVersion = inst.version;
    return this.download(inst, MAX_INSTALLER_BYTES, file);
  }

  /** Installers for this version or older are no longer needed. */
  cleanDownloads() {
    try {
      for (const name of fs.readdirSync(this.opts.downloadDir)) {
        const m = /^Eclipse-Setup-(\d+\.\d+\.\d+)\.exe(\.part)?$/.exec(name);
        if (m && (m[2] || cmpVersion(m[1], this.opts.shellVersion) <= 0)) {
          fs.rmSync(path.join(this.opts.downloadDir, name), { force: true });
        }
      }
    } catch {}
  }

  runInstaller(relaunch) {
    if (!this.installer || this.installing) return;
    if (!app.isPackaged) {
      console.log(`[eclipse] would run ${this.installer.file} (skipped: not a packaged build)`);
      return;
    }
    this.installing = true;
    // electron-builder's NSIS installer: /S silent, --updated keeps shortcuts, --force-run reopens Eclipse.
    const args = ['/S', '--updated', ...(relaunch ? ['--force-run'] : [])];
    spawn(this.installer.file, args, { detached: true, stdio: 'ignore' }).unref();
  }

  installOnQuit() {
    this.runInstaller(false);
  }

  restart() {
    if (this.status.state !== 'ready') return false;
    if (this.status.kind === 'installer') {
      this.runInstaller(true);
      if (app.isPackaged) {
        app.quit();
        return true;
      }
    }
    app.relaunch();
    app.quit();
    return true;
  }
}

module.exports = { Updater };
