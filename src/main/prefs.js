'use strict';

// App preferences the main process needs: the Discord status switches, where
// automatic album covers come from, the play log, the November reminder and Spotify sync. Stored next to the library as
// prefs.json in the userData folder.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  discord: { enabled: false, showListening: true, showRatings: true, clientId: '' },
  covers: { provider: 'caa' },
  listening: { log: true, remind: true, reminderHidden: 0 }, // reminderHidden: the year its banner was closed
  spotify: { enabled: false, clientId: '', lastSync: 0, gapFrom: 0, gapTo: 0 },
  player: { provider: 'spotify', volume: 1 }, // where music that's out plays, and how loud Eclipse's own playback is
};

class Prefs {
  constructor(dir) {
    this.file = path.join(dir, 'prefs.json');
    this.data = {};
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') this.data = raw;
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`[eclipse] prefs.json could not be read: ${err.message}`);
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
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    return next;
  }
}

module.exports = { Prefs };
