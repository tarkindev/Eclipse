'use strict';

// App preferences the main process needs: the Discord status switches, where
// automatic album covers come from, the play log, the November reminder and Spotify sync. Stored next to the library as
// prefs.json.

const host = require('./host');

const DEFAULTS = {
  // account: the ID of the Discord account the status shows on ('' for the first found); its name, for when it isn't signed in
  discord: { enabled: false, showListening: true, showRatings: true, clientId: '', account: '', accountName: '' },
  covers: { provider: 'caa' },
  listening: { log: true, remind: true, reminderHidden: 0 }, // reminderHidden: the year its banner was closed
  spotify: { enabled: false, clientId: '', lastSync: 0, gapFrom: 0, gapTo: 0, scope: '' }, // scope: what the sign-in was allowed to read
  player: { provider: 'spotify', volume: 1 }, // where music that's out plays, and how loud Eclipse's own playback is
  discordShare: { draw: true }, // whether this device draws share cards for the /eclipse command in Discord
};

class Prefs {
  constructor() {
    this.name = 'prefs.json';
    this.data = {};
    try {
      const text = host.data.read(this.name);
      const raw = text == null ? null : JSON.parse(text);
      if (raw && typeof raw === 'object') this.data = raw;
    } catch (err) {
      console.error(`[eclipse] prefs.json could not be read: ${err.message}`);
    }
  }

  /** A section with defaults filled in. Only keys from DEFAULTS, with their types, are kept. */
  get(section) {
    const defaults = DEFAULTS[section] || {};
    const saved = this.data[section] || {};
    const out = {};
    for (const [key, value] of Object.entries(defaults)) {
      out[key] = typeof saved[key] === typeof value ? saved[key] : value;
    }
    return out;
  }

  set(section, changes) {
    const next = this.get(section);
    for (const key of Object.keys(next)) {
      if (changes && typeof changes[key] === typeof next[key]) next[key] = changes[key];
    }
    this.data[section] = next;
    host.data.write(this.name, JSON.stringify(this.data, null, 2));
    return next;
  }
}

module.exports = { Prefs };
