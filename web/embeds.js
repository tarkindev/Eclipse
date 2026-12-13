'use strict';

// The embedded SoundCloud and YouTube players. A page can't reach into a
// frame from another site (the Windows app does, from outside the page), so
// here they're driven the way both services let a page drive them: by
// messages to the frame. Reports go out in the same shape as the Windows
// app's: { ready, paused, t, d, ended, ad, failed }, in seconds, twice a
// second while a player is loaded.

const YOUTUBE = 'https://www.youtube-nocookie.com';
const SOUNDCLOUD = 'https://w.soundcloud.com';
const POLL_MS = 500;
const SOUNDCLOUD_EVENTS = ['ready', 'play', 'pause', 'finish', 'seek', 'playProgress', 'error'];

const fresh = (frame) => ({
  service: frame.src.startsWith(YOUTUBE) ? 'youtube' : frame.src.startsWith(SOUNDCLOUD) ? 'soundcloud' : '',
  heard: false, ready: false, paused: true, t: 0, d: 0, ended: false, failed: false,
});

class Embeds {
  constructor(onState) {
    this.onState = onState;
    this.frame = null;
    this.s = null;
    this.volume = 1;
    window.addEventListener('message', (e) => this.heard(e));
    setInterval(() => this.tick(), POLL_MS);
  }

  tick() {
    const frame = document.querySelector('iframe.embed-frame');
    if (frame !== this.frame) { this.frame = frame; this.s = frame ? fresh(frame) : null; }
    const s = this.s;
    if (!s || !s.service) return;
    if (s.service === 'youtube') {
      // The player only reports once it's been told someone is listening, and it can't hear that until it has loaded.
      if (!s.heard) this.post({ event: 'listening', id: 1, channel: 'widget' });
    } else if (!s.ready) {
      // Nothing answers until the player has loaded; its "ready" is the first thing it says.
      this.post({ method: 'addEventListener', value: 'ready' });
      this.post({ method: 'getDuration' });
    } else {
      // Asked each time as well as listened for: an event missed while the player loads would never come again.
      if (!s.d) this.post({ method: 'getDuration' });
      this.post({ method: 'isPaused' });
      this.post({ method: 'getPosition' });
    }
    this.onState({ ready: s.ready, paused: s.paused, t: s.t, d: s.d, ended: s.ended, ad: false, failed: s.failed });
  }

  post(message) {
    const s = this.s;
    if (!this.frame || !this.frame.contentWindow || !s) return false;
    try {
      this.frame.contentWindow.postMessage(JSON.stringify(message), s.service === 'youtube' ? YOUTUBE : SOUNDCLOUD);
      return true;
    } catch { return false; }
  }

  heard(e) {
    const s = this.s;
    if (!s || !this.frame || e.source !== this.frame.contentWindow) return;
    if (e.origin !== (s.service === 'youtube' ? YOUTUBE : SOUNDCLOUD)) return;
    let m;
    try { m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
    if (!m || typeof m !== 'object') return;
    s.heard = true;
    if (s.service === 'youtube') this.youtube(s, m); else this.soundcloud(s, m);
  }

  youtube(s, m) {
    if (m.event === 'onError') { s.failed = true; return; }
    if (m.event === 'onReady') s.ready = true;
    const info = m.info && typeof m.info === 'object' ? m.info : m.event === 'onStateChange' ? { playerState: m.info } : null;
    if (!info) return;
    if (Number.isFinite(info.duration) && info.duration > 0) s.d = info.duration;
    if (Number.isFinite(info.currentTime)) s.t = info.currentTime;
    if (Number.isInteger(info.playerState)) {
      // -1 not started, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
      s.ready = true;
      s.paused = !(info.playerState === 1 || info.playerState === 3);
      s.ended = info.playerState === 0;
    }
  }

  soundcloud(s, m) {
    const v = m.value;
    switch (m.method) {
      case 'ready':
      case 'getDuration':
        if (m.method === 'getDuration' && Number.isFinite(v) && v > 0) s.d = v / 1000;
        if (!s.ready) {
          s.ready = true;
          for (const name of SOUNDCLOUD_EVENTS) this.post({ method: 'addEventListener', value: name });
          this.post({ method: 'setVolume', value: Math.round(this.volume * 100) });
        }
        break;
      case 'isPaused': if (typeof v === 'boolean' && !s.ended) s.paused = v; break;
      case 'getPosition': if (Number.isFinite(v)) s.t = v / 1000; break;
      case 'play': s.ready = true; s.paused = false; s.ended = false; break;
      case 'pause': s.paused = true; break;
      case 'finish': s.paused = true; s.ended = true; break;
      case 'playProgress':
      case 'seek':
        if (v && Number.isFinite(v.currentPosition)) s.t = v.currentPosition / 1000;
        if (m.method === 'playProgress') { s.ready = true; s.paused = false; }
        break;
      case 'error': if (!(s.t > 0)) s.failed = true; break;
      default:
    }
  }

  /** play, pause, seek (seconds) or volume (0 to 1). */
  command(action, value) {
    const s = this.s;
    const v = Number(value) || 0;
    if (action === 'volume') this.volume = Math.min(1, Math.max(0, v));
    if (!s || !s.service) return false;
    if (s.service === 'youtube') {
      const call = (func, args = []) => this.post({ event: 'command', func, args, id: 1, channel: 'widget' });
      if (action === 'play') return call('playVideo');
      if (action === 'pause') return call('pauseVideo');
      if (action === 'seek') return call('seekTo', [Math.max(0, v), true]);
      if (action === 'volume') { call('unMute'); return call('setVolume', [Math.round(this.volume * 100)]); }
      return false;
    }
    if (action === 'play') return this.post({ method: 'play' });
    if (action === 'pause') return this.post({ method: 'pause' });
    if (action === 'seek') return this.post({ method: 'seekTo', value: Math.max(0, v) * 1000 });
    if (action === 'volume') return this.post({ method: 'setVolume', value: Math.round(this.volume * 100) });
    return false;
  }
}

/** What a YouTube player's address needs before it will take messages from this page. */
function listening(src) {
  if (!String(src).startsWith(YOUTUBE)) return src;
  const u = new URL(src);
  u.searchParams.set('enablejsapi', '1');
  u.searchParams.set('origin', location.origin);
  return u.toString();
}

module.exports = { Embeds, listening };
