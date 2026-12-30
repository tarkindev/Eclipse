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

const blood = require('./blood');
const { EventEmitter } = require('./emitter');

const EMPTY = Object.freeze({ status: 'empty' });
const WHILE_PLAYING_MS = 5000;
const WHILE_QUIET_MS = 15_000;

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
    this.sig = ''; // the same while what's shown looks the same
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

  /** Show whichever of the two is playing, or was put on later (blood/services.blood). */
  choose() {
    const { state: next, sig } = blood.call('elsewhere', this.friends.relay, this.onSpotify);
    this.polledAt = Date.now();
    const changed = sig !== this.sig;
    this.state = next;
    this.sig = sig;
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
