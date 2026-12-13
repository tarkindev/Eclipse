'use strict';

// The Windows app's side of src/core/host.js: files on disk, Electron's
// dialogs and the rest of what the shared code asks of where it runs.

const { app, dialog, nativeImage, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadConfig, configPath } = require('./config');
const signIn = require('./signin');
const { desktopAccount } = require('./account');
const { AUDIO_SCHEME } = require('./audio');

/** Read lazily: the data folder can be moved by ECLIPSE_DATA_DIR before the first read. */
const dataDir = () => app.getPath('userData');
const at = (name) => path.join(dataDir(), ...String(name || '').split('/').filter(Boolean));

/** Replace a file whole: written beside it, then moved into place. */
function replace(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

function readOrNull(file, encoding) {
  try {
    return fs.readFileSync(file, encoding);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

const data = {
  read: (name) => readOrNull(at(name), 'utf8'),
  write: (name, text) => replace(at(name), text),
  append(name, text) {
    const file = at(name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, text);
  },
  remove: (name) => fs.rmSync(at(name), { force: true }),
  readBytes: (name) => readOrNull(at(name)),
  writeBytes: (name, buf) => replace(at(name), buf),
  has: (name) => fs.existsSync(at(name)),
  list(folder) {
    try { return fs.readdirSync(at(folder)); } catch { return []; }
  },
  keepAside(name) {
    const aside = `${at(name)}.broken-${Date.now()}`;
    try { fs.renameSync(at(name), aside); } catch { /* ignore */ }
    return aside;
  },
  where: (name) => at(name),
};

const files = {
  clean(ref) {
    const s = typeof ref === 'string' ? ref.trim() : '';
    return s && s.length < 1000 && path.isAbsolute(s) ? path.normalize(s) : '';
  },
  resolve: (ref) => path.resolve(String(ref)),
  join: (folder, name) => path.join(folder, name),
  name: (ref) => path.basename(ref),
  folder: (ref) => path.dirname(ref),
  async kind(ref) {
    try {
      const st = await fsp.stat(ref);
      return st.isDirectory() ? 'folder' : st.isFile() ? 'file' : '';
    } catch {
      return '';
    }
  },
  list: (ref) => fsp.readdir(ref),
  size: async (ref) => (await fsp.stat(ref)).size,
  text: (ref) => fsp.readFile(ref, 'utf8'),
  async open(ref) {
    const fh = await fsp.open(ref, 'r');
    const { size } = await fh.stat();
    return {
      size,
      async read(pos, len) {
        const buf = Buffer.alloc(Math.max(0, len));
        if (!buf.length) return buf;
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        return bytesRead < buf.length ? buf.subarray(0, bytesRead) : buf;
      },
      close: () => fh.close(),
    };
  },
};

/** A picture as a JPEG at most `side` pixels wide or tall, or null when it isn't one. */
function jpeg(buf, side, quality) {
  const img = buf ? nativeImage.createFromBuffer(buf) : null;
  if (!img || img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const scale = Math.min(1, side / Math.max(width, height));
  const sized = scale < 1 ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : img;
  return sized.toJPEG(quality);
}

// Sign-ins are encrypted by Windows for this user, one file each.
const secretFile = (name) => at(`${name}.bin`);
const secrets = {
  available: () => safeStorage.isEncryptionAvailable(),
  read(name) {
    try {
      const buf = fs.readFileSync(secretFile(name));
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : '';
    } catch { return ''; }
  },
  write: (name, value) => replace(secretFile(name), safeStorage.encryptString(value)),
  remove: (name) => fs.rmSync(secretFile(name), { force: true }),
};

/**
 * The desktop host. `extra` holds what only main.js knows: the window to open
 * dialogs over (`window()`), `media`, `send` and the shortcuts' status.
 */
function desktopHost(extra) {
  const openExternal = (url) => shell.openExternal(url);
  return {
    platform: 'desktop',
    capture: Boolean(process.env.ECLIPSE_CAPTURE),
    data,
    files,
    random: (n) => crypto.randomBytes(n),
    sha256: (content) => crypto.createHash('sha256').update(content).digest(),
    image: { jpeg },
    secrets,
    signIn: {
      redirectUri: signIn.REDIRECT_URI,
      waitForCode: (url, state) => signIn.waitForCode(url, state, openExternal),
      cancel: () => signIn.cancel(),
    },
    // The account check signs in without opening the browser (capture.js).
    account: desktopAccount({ secrets, openExternal: process.env.ECLIPSE_CAPTURE_ACCOUNT || process.env.ECLIPSE_CAPTURE_DISCORD ? (url) => require('./capture').walk(url) : openExternal }),
    openExternal,
    async pick({ title, folder = false, multiple = false, filters } = {}) {
      const pick = await dialog.showOpenDialog(extra.window(), {
        title,
        properties: [folder ? 'openDirectory' : 'openFile', ...(multiple ? ['multiSelections'] : [])],
        filters,
      });
      return pick.canceled || !pick.filePaths.length ? null : pick.filePaths;
    },
    async save({ title, name, filters, data: content }) {
      const res = await dialog.showSaveDialog(extra.window(), { title, defaultPath: name, filters });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, typeof content === 'function' ? content() : content);
      return { ok: true, path: res.filePath };
    },
    config: () => loadConfig(),
    info: () => ({ configFile: configPath(), shortcuts: extra.shortcuts() }),
    audioUrl: (albumId, trackIndex) => `${AUDIO_SCHEME}://track/${albumId}/${trackIndex}`,
    media: extra.media,
    send: extra.send,
  };
}

module.exports = { desktopHost, jpeg };
