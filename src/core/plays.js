'use strict';

// Listening history, kept on this computer only. Two sources:
//   - the play log (plays.jsonl): what Windows media controls reported while
//     Eclipse was open, one line per play of 30 seconds or more;
//   - imported history (history.json): Spotify's "Extended streaming history"
//     and Apple Music's Play Activity, from each service's data export;
//   - Spotify sync (spotify-sync.json), when it's on: Spotify's recently played
//     tracks from any device, fetched while Eclipse is open (spotifysync.js).
// Wrapped and the album panel read them merged. Inside the dates an import
// covers, the service's own record replaces what the log heard from that
// service's app; plays logged from other apps are always kept. Spotify's
// extended history beats the sync, and the sync beats the log's Spotify plays.
//
// With an account, all of it syncs (sync.js). The log and the Spotify sync of
// your other devices are kept beside this one's (devices.json), each device's
// own, and read merged with them.
//
// How plays are timed, imported and merged are rules (blood/plays.blood). The
// merged list is kept on the rules' side, and `ask` puts questions to it.

const host = require('./host');
const { EventEmitter } = require('./emitter');
const blood = require('./blood');

const SPOTIFY = 'Spotify';

const MIN_PLAY_MS = 30_000;       // shorter than this isn't a play (Spotify's rule too)
const MAX_FILE_BYTES = 200 * 1024 * 1024;

/** The day and the month a time falls in (UTC), as sync files plays: "2026-12-12", "2026-12". */
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const monthOf = (t) => new Date(t).toISOString().slice(0, 7);
const mergeRanges = (ranges) => blood.call('plays.ranges', ranges);
const byTime = (a, b) => a.t - b.t;

class Plays extends EventEmitter {
  constructor() {
    super();
    this.liveFile = 'plays.jsonl';
    this.historyFile = 'history.json';
    this.syncFile = 'spotify-sync.json';
    this.devicesFile = 'devices.json';
    // What your other devices logged and synced: { log, spotify }, each "<day>/<device>" -> plays, and ranges: device -> [[from, to]].
    this.others = { log: {}, spotify: {}, ranges: {} };
    this.revs = { live: 0, imported: 0, synced: 0, others: 0 }; // each counts the changes to its part, for sync.js
    this.live = [];
    this.synced = [];
    this.syncRanges = [];
    this.imported = [];
    this.ranges = {}; // source -> [[from, to]] the imports of that source cover
    this.enabled = true;
    this.cur = null;
    this.version = 0;
    this.held = null; // the merged list on the rules' side: { at, era, version }
    this.changedBySync = new Set();
    // Set by the app: (state) => { track, artist, album } for a playing track
    // the library names itself (an unreleased single), or null.
    this.claim = null;
  }

  load() {
    try {
      for (const line of (host.data.read(this.liveFile) || '').split('\n')) {
        if (!line.trim()) continue;
        try {
          const p = JSON.parse(line);
          if (p && Number.isFinite(p.t) && p.ms >= MIN_PLAY_MS && p.track && p.artist && p.album) this.live.push(p);
        } catch { /* a line cut short by a crash */ }
      }
    } catch (err) {
      console.error(`[eclipse] plays.jsonl could not be read: ${err.message}`);
    }
    try {
      const raw = JSON.parse(host.data.read(this.historyFile) || '{}');
      // Version 1 kept one list of ranges, all Spotify's.
      const byApp = Array.isArray(raw.ranges) ? { [SPOTIFY]: raw.ranges } : (raw.ranges && typeof raw.ranges === 'object' ? raw.ranges : {});
      this.ranges = {};
      for (const [app, list] of Object.entries(byApp)) {
        if (Array.isArray(list)) this.ranges[app] = mergeRanges(list.filter((r) => Array.isArray(r) && r.length === 2));
      }
      for (const row of Array.isArray(raw.plays) ? raw.plays : []) {
        if (Array.isArray(row) && Number.isFinite(row[0]) && row[1] >= MIN_PLAY_MS) this.imported.push(this.fromRow(row));
      }
    } catch (err) {
      console.error(`[eclipse] history.json could not be read: ${err.message}`);
    }
    try {
      const raw = JSON.parse(host.data.read(this.syncFile) || '{}');
      this.syncRanges = mergeRanges(Array.isArray(raw.ranges) ? raw.ranges.filter((r) => Array.isArray(r) && r.length === 2) : []);
      for (const row of Array.isArray(raw.plays) ? raw.plays : []) {
        if (Array.isArray(row) && Number.isFinite(row[0]) && row[1] >= MIN_PLAY_MS) this.synced.push(this.fromSyncRow(row));
      }
    } catch (err) {
      console.error(`[eclipse] spotify-sync.json could not be read: ${err.message}`);
    }
    try {
      const raw = JSON.parse(host.data.read(this.devicesFile) || '{}');
      for (const part of ['log', 'spotify', 'ranges']) if (raw[part] && typeof raw[part] === 'object') this.others[part] = raw[part];
    } catch (err) {
      console.error(`[eclipse] devices.json could not be read: ${err.message}`);
    }
  }

  // A synced play is stored as [t, ms, track, artist, album]; the artist is the album's.
  fromSyncRow(row) {
    return { t: row[0], ms: row[1], track: String(row[2]), artist: String(row[3]), album: String(row[4]), app: SPOTIFY, imported: true, synced: true, exact: true };
  }

  // An imported play is stored as [t, ms, track, artist, album, source?, albumArtist?]; no source is Spotify.
  fromRow(row) {
    const app = row[5] ? String(row[5]) : SPOTIFY;
    const p = { t: row[0], ms: row[1], track: String(row[2]), artist: String(row[3]), album: String(row[4]), app, imported: true };
    if (app === SPOTIFY) p.exact = true; // Spotify names the album's artist exactly
    if (row[6]) p.aa = String(row[6]);
    return p;
  }

  toRow(p) {
    const row = [p.t, p.ms, p.track, p.artist, p.album];
    if (p.app !== SPOTIFY) row.push(p.app);
    if (p.aa) { if (row.length === 5) row.push(''); row.push(p.aa); }
    return row;
  }

  touch() {
    this.version++;
    this.emit('change');
  }

  // -------------------------------------------------------------------------
  // The play log
  // -------------------------------------------------------------------------
  setEnabled(on) {
    this.enabled = Boolean(on);
    if (!this.enabled) this.cur = null;
  }

  /**
   * Look at the player. Called whenever its state changes and every few
   * seconds in between; the time since the last look counts as listening when
   * the track was playing. `stale` means the player couldn't be read lately.
   */
  observe(state, now = Date.now(), stale = false) {
    // Only tracks that name their album are logged, which keeps videos out.
    // An unreleased single in the library is the exception: it has no album to
    // name, and a player's title for it is often a video's, so it is logged
    // under the library's names for it, as a single named after its song.
    const on = Boolean(this.enabled && state && state.status === 'active' && state.title);
    const claimed = (on && !stale && this.claim && this.claim(state)) || null;
    const { cur, play } = blood.call('plays.observe', this.cur, on, state, claimed, now, stale);
    this.cur = cur;
    if (play) this.keep(play);
  }

  /** Close the play being timed, and keep it if it lasted long enough. */
  finish() {
    const cur = this.cur;
    this.cur = null;
    const play = cur && blood.call('plays.finish', cur);
    if (play) this.keep(play);
  }

  keep(play) {
    this.live.push(play);
    this.revs.live++;
    try {
      host.data.append(this.liveFile, `${JSON.stringify(play)}\n`);
    } catch (err) {
      console.error('[eclipse] could not save the play log:', err.message);
    }
    this.touch();
  }

  /** Empty the play log: this device's, and with an account your other devices' too. */
  clearLive() {
    this.cur = null;
    this.live = [];
    this.others.log = {};
    this.revs.live++;
    this.revs.others++;
    try { host.data.remove(this.liveFile); } catch (err) { console.error('[eclipse] could not clear the play log:', err.message); }
    this.saveOthers();
    this.touch();
  }

  saveLive() {
    try {
      if (this.live.length) host.data.write(this.liveFile, this.live.map((p) => `${JSON.stringify(p)}\n`).join(''));
      else host.data.remove(this.liveFile);
    } catch (err) { console.error('[eclipse] could not save the play log:', err.message); }
  }

  saveOthers() {
    try {
      const o = this.others;
      if (Object.keys(o.log).length || Object.keys(o.spotify).length || Object.keys(o.ranges).length) host.data.write(this.devicesFile, JSON.stringify(o));
      else host.data.remove(this.devicesFile);
    } catch (err) { console.error('[eclipse] could not save your other devices’ plays:', err.message); }
  }

  // -------------------------------------------------------------------------
  // Imported history
  // -------------------------------------------------------------------------
  /**
   * Add history files: Spotify's extended streaming history, or Apple Music's
   * Play Activity (with Library Tracks to fill in artists). Plays already imported are skipped.
   */
  async importFiles(files) {
    const import_ = blood.call('history.open');
    const at = blood.era();
    let got;
    blood.hold();
    try {
      try {
        for (const file of files) {
          const base = host.files.name(file);
          if (await host.files.size(file) > MAX_FILE_BYTES) throw new Error(`${base} is too large to import (over 200 MB).`);
          const text = await host.files.text(file);
          if (blood.era() !== at) throw new Error('The import was interrupted. Try it again.');
          blood.say('history.add', `${import_}\u0001${base}\u0001${text}`);
        }
      } catch (err) {
        if (blood.era() === at) blood.call('history.drop', import_);
        throw err;
      }
      got = blood.call('history.done', import_, this.imported.map((p) => [p.t, p.ms, p.track]), this.ranges); // which also drops it
    } finally { blood.letGo(); }
    let added = 0;
    for (const { source, plays, ranges } of got.sources) {
      this.imported = this.imported.concat(plays);
      added += plays.length;
      this.ranges[source] = ranges;
    }
    this.imported.sort(byTime);
    this.revs.imported++;
    this.saveImported();
    this.touch();
    return { added, found: got.found, files: files.length, sources: got.sources.map((s) => s.source), notes: got.note ? [got.note.replace('#', got.missing.toLocaleString())] : [] };
  }

  saveImported() {
    host.data.write(this.historyFile, JSON.stringify({ version: 2, ranges: this.ranges, plays: this.imported.map((p) => this.toRow(p)) }));
  }

  /** Remove imported history: one source's, or all of it. */
  clearImported(source = '') {
    if (source) {
      this.imported = this.imported.filter((p) => p.app !== source);
      delete this.ranges[source];
    } else {
      this.imported = [];
      this.ranges = {};
    }
    this.revs.imported++;
    try {
      if (this.imported.length) this.saveImported();
      else host.data.remove(this.historyFile);
    } catch (err) { console.error('[eclipse] could not remove imported history:', err.message); }
    this.touch();
  }

  // -------------------------------------------------------------------------
  // Spotify sync
  // -------------------------------------------------------------------------
  /** Add plays from Spotify's recently played list, and the time that list fully covers. */
  addSynced(plays, range) {
    const seen = new Set(this.synced.map((p) => `${p.t}|${p.track}`));
    let added = 0;
    for (const p of plays) {
      const k = `${p.t}|${p.track}`;
      if (seen.has(k)) continue;
      seen.add(k);
      this.synced.push({ ...p, app: SPOTIFY, imported: true, synced: true, exact: true });
      added++;
    }
    const before = JSON.stringify(this.syncRanges);
    if (range) this.syncRanges = mergeRanges([...this.syncRanges, range]);
    if (!added && JSON.stringify(this.syncRanges) === before) return 0;
    this.synced.sort(byTime);
    this.revs.synced++;
    this.saveSynced();
    this.touch();
    return added;
  }

  saveSynced() {
    try {
      host.data.write(this.syncFile, JSON.stringify({ version: 1, ranges: this.syncRanges, plays: this.synced.map((p) => [p.t, p.ms, p.track, p.artist, p.album]) }));
    } catch (err) {
      console.error('[eclipse] could not save synced Spotify plays:', err.message);
    }
  }

  clearSynced() {
    this.synced = [];
    this.syncRanges = [];
    this.others.spotify = {};
    this.others.ranges = {};
    this.revs.synced++;
    this.revs.others++;
    try { host.data.remove(this.syncFile); } catch (err) { console.error('[eclipse] could not remove synced Spotify plays:', err.message); }
    this.saveOthers();
    this.touch();
  }

  // -------------------------------------------------------------------------
  // From your account (sync.js). Each piece arrives whole and replaces what's
  // here for that day, month or device. Call `taken()` after a round of them.
  // -------------------------------------------------------------------------
  /** One day of a device's play log. `mine`: this device's own (emptied from another one). */
  putLog(day, device, rows, mine) {
    const plays = blood.call('plays.log', day, rows);
    if (mine) {
      this.live = [...this.live.filter((p) => dayOf(p.t) !== day), ...plays].sort(byTime);
      this.revs.live++;
      this.changedBySync.add('live');
    } else {
      if (plays.length) this.others.log[`${day}/${device}`] = plays; else delete this.others.log[`${day}/${device}`];
      this.revs.others++;
      this.changedBySync.add('others');
    }
  }

  /** One month of one service's imported history, as stored rows. */
  putHistory(source, month, rows) {
    const plays = blood.call('plays.history', source, month, rows);
    this.imported = [...this.imported.filter((p) => !(p.app === source && monthOf(p.t) === month)), ...plays].sort(byTime);
    this.revs.imported++;
    this.changedBySync.add('imported');
  }

  /** The dates one service's imports cover. */
  putHistoryRanges(source, ranges) {
    const list = mergeRanges((Array.isArray(ranges) ? ranges : []).filter((r) => Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1])));
    if (list.length) this.ranges[source] = list; else delete this.ranges[source];
    this.revs.imported++;
    this.changedBySync.add('imported');
  }

  /** One day of the Spotify plays a device synced, as stored rows. */
  putSpotify(day, device, rows, mine) {
    const list = blood.call('plays.spotify', day, rows);
    if (mine) {
      this.synced = [...this.synced.filter((p) => dayOf(p.t) !== day), ...list.map((r) => this.fromSyncRow(r))].sort(byTime);
      this.revs.synced++;
      this.changedBySync.add('synced');
    } else {
      if (list.length) this.others.spotify[`${day}/${device}`] = list; else delete this.others.spotify[`${day}/${device}`];
      this.revs.others++;
      this.changedBySync.add('others');
    }
  }

  /** The time a device's Spotify sync fully covers. */
  putSpotifyRanges(device, ranges, mine) {
    const list = mergeRanges((Array.isArray(ranges) ? ranges : []).filter((r) => Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1])));
    if (mine) {
      this.syncRanges = list;
      this.revs.synced++;
      this.changedBySync.add('synced');
    } else {
      if (list.length) this.others.ranges[device] = list; else delete this.others.ranges[device];
      this.revs.others++;
      this.changedBySync.add('others');
    }
  }

  /** Save what a round of sync changed, and say so once. */
  taken() {
    const changed = this.changedBySync;
    if (!changed.size) return;
    this.changedBySync = new Set();
    if (changed.has('live')) this.saveLive();
    if (changed.has('others')) this.saveOthers();
    if (changed.has('synced')) { if (this.synced.length || this.syncRanges.length) this.saveSynced(); else { try { host.data.remove(this.syncFile); } catch { /* gone */ } } }
    if (changed.has('imported')) {
      try { if (this.imported.length || Object.keys(this.ranges).length) this.saveImported(); else host.data.remove(this.historyFile); } catch (err) { console.error('[eclipse] could not save imported history:', err.message); }
    }
    this.touch();
  }

  /** Forget all listening history on this device (signing out without keeping it). Nothing is said to the account. */
  forget() {
    this.cur = null;
    this.live = []; this.imported = []; this.ranges = {}; this.synced = []; this.syncRanges = [];
    this.others = { log: {}, spotify: {}, ranges: {} };
    for (const k of Object.keys(this.revs)) this.revs[k]++;
    for (const file of [this.liveFile, this.historyFile, this.syncFile, this.devicesFile]) { try { host.data.remove(file); } catch { /* gone */ } }
    this.touch();
  }

  /**
   * Put a question to every play, oldest first: the imports, then synced
   * Spotify plays the extended history doesn't cover, then the log minus what
   * either covers.
   */
  ask(rule, ...args) {
    const h = this.held;
    if (!h || h.version !== this.version || h.era !== blood.era()) {
      this.held = null;
      if (h && h.era === blood.era()) blood.call('plays.drop', h.at);
      const { imported, synced, live, ranges, syncRanges, others } = this;
      const at = blood.say('plays.hold', JSON.stringify({ imported, synced, live, ranges, syncRanges, theirRanges: others.ranges, theirLog: others.log, theirSync: others.spotify }));
      this.held = { at, era: blood.era(), version: this.version };
    }
    return blood.call(rule, this.held.at, ...args);
  }

  /** The apps some play came from. */
  apps() { return new Set([...this.live, ...this.imported, ...this.synced].map((p) => p.app)); }

  status() { return { enabled: this.enabled, ...this.ask('plays.status') }; }
}

module.exports = { Plays, MIN_PLAY_MS, dayOf, monthOf };
