'use strict';

// Public links for covers saved on this computer, so the Discord status can
// show them. Discord only shows images from a public https link, so the first
// time a local cover is needed it is uploaded to catbox.moe (anonymous, no
// key). Local covers are named by their content hash, so the link is saved
// against the file name in `discord-covers.json` and a cover is never uploaded
// twice. Anyone with the link can see the image.

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const UPLOAD_URL = 'https://catbox.moe/user/api.php';
const LINK = /^https:\/\/files\.catbox\.moe\/[\w-]+\.(?:jpe?g|png|webp)$/;
const RETRY_MS = 10 * 60_000; // after a failed upload, wait before trying that cover again
const TIMEOUT_MS = 60_000;

class PublicCovers extends EventEmitter {
  /**
   * @param {{ file: string, read: (url: string) => Buffer|null }} opts
   *   `file` is where links are saved; `read` gives the image to upload for an
   *   eclipse-cover: link (already made small), or null.
   */
  constructor({ file, read }) {
    super();
    this.file = file;
    this.read = read;
    this.links = {};
    this.failedAt = {};
    this.busy = null;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(saved || {})) if (LINK.test(v)) this.links[k] = v;
    } catch { /* none saved yet */ }
  }

  static key(url) {
    const m = /^eclipse-cover:\/\/local\/([0-9a-f]{24}\.(?:jpg|png|webp))$/.exec(String(url || ''));
    return m ? m[1] : '';
  }

  /**
   * The public link for a local cover, or '' when there is none yet. Asking
   * starts its upload; 'ready' is emitted when the link arrives.
   */
  get(url) {
    const key = PublicCovers.key(url);
    if (!key) return '';
    if (this.links[key]) return this.links[key];
    if (!this.busy && !(Date.now() - (this.failedAt[key] || 0) < RETRY_MS)) {
      this.busy = this.upload(key, url).finally(() => { this.busy = null; });
    }
    return '';
  }

  async upload(key, url) {
    try {
      const image = this.read(url);
      if (!image || !image.length) throw new Error('the cover file is missing');
      const form = new FormData();
      form.append('reqtype', 'fileupload');
      form.append('fileToUpload', new Blob([image], { type: 'image/jpeg' }), 'cover.jpg');
      const res = await fetch(UPLOAD_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = (await res.text()).trim();
      if (!res.ok || !LINK.test(body)) throw new Error(`catbox.moe answered ${res.status}: ${body.slice(0, 120)}`);
      this.links[key] = body;
      this.save();
      this.emit('ready', key, body);
    } catch (err) {
      this.failedAt[key] = Date.now();
      console.error(`[eclipse] Couldn't upload a cover for the Discord status: ${err.message || err}`);
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.links, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.error(`[eclipse] Couldn't save the Discord cover links: ${err.message || err}`);
    }
  }
}

module.exports = { PublicCovers };
