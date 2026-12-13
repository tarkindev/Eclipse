'use strict';

// What's playing somewhere a page can't look: on your Spotify account
// (Spotify says, when sync is connected), and on your other devices (each
// says what it plays; see friends.js). The web app uses this where the
// Windows app has Windows' media controls, and it speaks the same way
// (`state`, `artwork`, 'state' and 'artwork' events), so the rest of Eclipse
// shows it like any other player's music. It only shows: nothing here can
// pause or skip what another device is playing, and none of it is added to
// the play log (the device that plays it logs it, and Spotify sync brings
// Spotify's plays).

const { EventEmitter } = require('./emitter');

const EMPTY = Object.freeze({ status: 'empty' });
const NO_CONTROLS = { canPlayPause: false, canNext: false, canPrevious: false };
const SEEK_MS = 3000;
const WHILE_PLAYING_MS = 5000;
const WHILE_QUIET_MS = 15_000;

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
/** What makes two states the same to someone looking: the song, whether it plays, and where in it (give or take). */
const sig = (s) => (s.status === 'active' ? [s.trackKey, s.playing, s.durationMs, s.appName, Math.round((s.receivedAt - s.positionMs) / SEEK_MS)].join('\u0001') : '');

class Elsewhere extends EventEmitter {
  /**
   * @param {object} deps
   *   `spotify`: Spotify sync, for what the account is playing.
   *   `friends`: for what your other devices say they are playing.
   *   `me()`: the signed-in account's id, or ''.
   */
  constructor({ spotify, friends, me }) {
    super();
    this.spotify = spotify;
    this.friends = friends;
    this.me = me;
    this.state = EMPTY;
    this.artwork = { trackKey: null, dataUrl: '' };
    this.hasPolled = true;
    this.polledAt = 0;
    this.visible = true;
    this.timer = null;
    this.onSpotify = EMPTY;
    this.asking = false;
    friends.on('relay', () => this.choose());
    friends.on('relay-art', () => this.choose());
    spotify.on('status', () => { if (!this.timer && !this.asking) this.look(); });
  }

  start() { this.look(); }

  /** Whether the page is in front. Behind, nothing is asked. */
  watch(visible) {
    const was = this.visible;
    this.visible = Boolean(visible);
    clearTimeout(this.timer);
    this.timer = null;
    if (this.visible && !was) this.look();
  }

  /** Ask Spotify what the account is playing, and again in a while. */
  async look() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.asking) return;
    let wait = 0;
    if (this.spotify.seesPlaying()) {
      this.asking = true;
      try {
        this.onSpotify = (await this.spotify.nowPlaying()) || EMPTY;
      } catch (err) {
        this.onSpotify = EMPTY;
        wait = Number(err.retryAfter) > 0 ? Math.min(600, Number(err.retryAfter)) * 1000 : 60_000;
      } finally {
        this.asking = false;
      }
    } else {
      this.onSpotify = EMPTY;
    }
    this.choose();
    if (this.visible && this.spotify.seesPlaying()) {
      this.timer = setTimeout(() => this.look(), wait || (this.onSpotify.status === 'active' && this.onSpotify.playing ? WHILE_PLAYING_MS : WHILE_QUIET_MS));
    }
  }

  /** What another of your devices is playing, as a player's state. */
  relayed() {
    const p = this.friends.relay;
    if (!p) return EMPTY;
    return {
      status: 'active', remote: 'device', trackKey: ['device', p.device, p.title, p.artist, p.album].join('\u0001'),
      appId: 'another-device', appName: p.app && !/^eclipse$/i.test(p.app) ? `${p.app} on another device` : 'Eclipse on another device',
      title: p.title, artist: p.artist, albumArtist: p.albumArtist || '', album: p.album,
      playing: p.playing, positionMs: p.positionMs, durationMs: p.durationMs, receivedAt: p.receivedAt, ...NO_CONTROLS,
    };
  }

  /** Of the two, the one to show: the one that's playing; when both are, the one put on later (Spotify's own word for a song both name). */
  choose() {
    const d = this.relayed();
    const s = this.onSpotify;
    let next = d.status === 'active' ? d : s;
    if (d.status === 'active' && s.status === 'active') {
      if (d.playing !== s.playing) next = d.playing ? d : s;
      else if (same(d.title, s.title) && same(d.artist.split(',')[0], s.artist.split(',')[0])) next = s;
      else next = d.receivedAt - d.positionMs >= s.receivedAt - s.positionMs ? d : s;
    }
    this.polledAt = Date.now();
    const changed = sig(next) !== sig(this.state);
    this.state = next;
    if (changed) this.emit('state', next);
    const dataUrl = next.status !== 'active' ? '' : next.remote === 'spotify' ? next.image || '' : this.friends.artOf(this.me(), this.friends.relay);
    const trackKey = next.status === 'active' ? next.trackKey : null;
    if (trackKey !== this.artwork.trackKey || dataUrl !== this.artwork.dataUrl) {
      this.artwork = { trackKey, dataUrl };
      this.emit('artwork', this.artwork);
    }
  }

  async command() { return { ok: false, error: 'That’s playing on another device. Eclipse here only shows it.' }; }

  async setPlaying() { return false; }
}

module.exports = { Elsewhere };
