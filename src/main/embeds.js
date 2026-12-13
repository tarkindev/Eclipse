'use strict';

// The embedded SoundCloud and YouTube players sit in the window as a frame.
// The page can't reach into a frame from another site, so this does: it finds
// the frame's media element and plays, pauses and seeks it.

const EMBED_HOSTS = /^(www\.youtube-nocookie\.com|w\.soundcloud\.com)$/i;
const POLL_MS = 500;

// Run inside the embedded player's frame. The first keeps hold of whatever
// media element the player starts (SoundCloud's is never put in the page);
// the second reports on it; the third acts on it.
const HOOK = `(() => {
  if (window.__eclipse) return;
  window.__eclipse = { el: null };
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { window.__eclipse.el = this; return play.apply(this, arguments); };
})()`;
const READ = `(() => {
  const m = (window.__eclipse && window.__eclipse.el) || document.querySelector('video, audio');
  const failed = Boolean(document.querySelector('.ytp-error, .errorPage, .blockedTrack'));
  const ad = Boolean(document.querySelector('.ad-showing, .ad-interrupting'));
  if (!m) return { ready: false, failed };
  const d = Number.isFinite(m.duration) ? m.duration : 0;
  return { ready: true, paused: m.paused, t: m.currentTime || 0, d, ended: m.ended || (d > 0 && m.paused && m.currentTime >= d - 0.4), ad, failed: failed && !(m.currentTime > 0) };
})()`;
const act = (action, value) => `(() => {
  const m = (window.__eclipse && window.__eclipse.el) || document.querySelector('video, audio');
  if (!m) return false;
  const a = ${JSON.stringify(action)}; const v = ${Number(value) || 0};
  if (a === 'play') { const p = m.play(); if (p && p.catch) p.catch(() => {}); }
  else if (a === 'pause') m.pause();
  else if (a === 'seek') m.currentTime = Math.max(0, v);
  else if (a === 'volume') m.volume = Math.min(1, Math.max(0, v));
  return true;
})()`;

/**
 * Drives the embedded player in a window: `onState` gets what its media
 * element is doing, twice a second while one is loaded, as
 * { ready, paused, t, d, ended, ad, failed } (seconds).
 */
class Embeds {
  constructor(onState) {
    this.onState = onState;
    this.contents = null;
    this.timer = null;
    this.volume = 1;
  }

  attach(contents) {
    this.contents = contents;
    // YouTube refuses to play in a page that doesn't say where it's embedded, and a page opened from a file says nothing.
    contents.session.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/*', 'https://www.youtube.com/*'] }, (details, done) => {
      const headers = details.requestHeaders;
      if (!headers.Referer && !headers.referer) headers.Referer = 'https://eclipse.invalid/';
      done({ requestHeaders: headers });
    });
    contents.on('did-frame-navigate', (_e, url, _code, _text, isMainFrame) => {
      if (isMainFrame || !this.isEmbed(url)) return;
      const f = this.frame();
      if (f) f.executeJavaScript(HOOK).catch(() => {});
      this.watch();
    });
  }

  isEmbed(url) { try { return EMBED_HOSTS.test(new URL(url).hostname); } catch { return false; } }

  frame() {
    const c = this.contents;
    if (!c || c.isDestroyed()) return null;
    try { return c.mainFrame.framesInSubtree.find((f) => f !== c.mainFrame && this.isEmbed(f.url)) || null; } catch { return null; }
  }

  watch() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.poll(), POLL_MS);
  }

  async poll() {
    const f = this.frame();
    if (!f) { clearInterval(this.timer); this.timer = null; return; }
    try { this.onState(await f.executeJavaScript(READ)); } catch { /* the frame is between pages */ }
  }

  async command(action, value) {
    if (action === 'volume') this.volume = Number(value) || 0;
    const f = this.frame();
    if (!f) return false;
    try { return Boolean(await f.executeJavaScript(act(action, value))); } catch { return false; }
  }

  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Embeds };
