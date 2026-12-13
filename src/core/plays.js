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

const host = require('./host');
const { EventEmitter } = require('./emitter');
const { parseCsv } = require('./importers');
const apple = require('./applemusic');

const SPOTIFY = 'Spotify';

const MIN_PLAY_MS = 30_000;       // shorter than this isn't a play (Spotify's rule too)
const TICK_CAP_MS = 10_000;       // time between two looks at the player that can count as listening
const MAX_FILE_BYTES = 200 * 1024 * 1024;

const clean = (s, max = 300) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

/** The day and the month a time falls in (UTC), as sync files plays: "2026-12-12", "2026-12". */
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const monthOf = (t) => new Date(t).toISOString().slice(0, 7);

function mergeRanges(ranges) {
  const sorted = ranges.filter((r) => r[1] > r[0]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** Plays from one Spotify "Streaming_History_Audio_*.json" file (already parsed), and the dates it covers. */
function parseSpotifyHistory(rows, file) {
  if (!Array.isArray(rows)) throw new Error(`${host.files.name(file)} isn’t a Spotify streaming history file.`);
  if (rows.some((r) => r && r.msPlayed != null && r.endTime) && !rows.some((r) => r && r.ts)) {
    throw new Error('This Spotify history has no album names or exact times. Request “Extended streaming history” from Spotify instead.');
  }
  const plays = [];
  let from = Infinity; let to = -Infinity; let seen = 0;
  for (const r of rows) {
    if (!r || typeof r !== 'object' || !r.ts) continue;
    const end = Date.parse(r.ts);
    const ms = Number(r.ms_played);
    if (!Number.isFinite(end) || !Number.isFinite(ms) || ms < 0) continue;
    seen++;
    from = Math.min(from, end - ms);
    to = Math.max(to, end);
    const track = clean(r.master_metadata_track_name);
    const artist = clean(r.master_metadata_album_artist_name);
    const album = clean(r.master_metadata_album_album_name);
    if (!track || !artist || !album || ms < MIN_PLAY_MS) continue; // podcasts, skips
    plays.push({ t: end - Math.round(ms), ms: Math.round(ms), track, artist, album });
  }
  if (!seen) throw new Error(`${host.files.name(file)} isn’t a Spotify extended streaming history file.`);
  return { plays, range: [from, to] };
}

/**
 * Sort the files someone picked into what they are: Spotify history, Apple
 * Music history (Play Activity, or Daily Tracks), or an Apple Music library
 * (used only to fill in what Apple's history files leave out).
 */
async function readHistoryFiles(files) {
  const out = { spotify: [], activity: [], daily: [], library: [] };
  for (const file of files) {
    const base = host.files.name(file);
    if (await host.files.size(file) > MAX_FILE_BYTES) throw new Error(`${base} is too large to import (over 200 MB).`);
    const text = (await host.files.text(file)).replace(/^﻿/, '');
    if (/^\s*[[{]/.test(text)) {
      let json;
      try { json = JSON.parse(text); } catch { throw new Error(`${base} could not be read as JSON.`); }
      if (apple.isLibrary(json)) out.library.push(...apple.libraryTracks(json));
      else out.spotify.push(parseSpotifyHistory(json, file));
      continue;
    }
    const rows = parseCsv(text);
    const kind = rows.length ? apple.historyKind(rows[0]) : '';
    if (!kind) throw new Error(`${base} isn’t a listening history file Eclipse knows. Choose Spotify’s Streaming_History_Audio files, or Apple Music Play Activity.csv.`);
    out[kind].push({ rows, file });
  }
  return out;
}

/** Plays and the dates they cover, by source, from the files someone picked. */
async function parseHistory(files) {
  const f = await readHistoryFiles(files);
  const sources = [];
  if (f.spotify.length) {
    sources.push({ source: SPOTIFY, plays: f.spotify.flatMap((x) => x.plays), ranges: f.spotify.map((x) => x.range) });
  }
  const notes = [];
  if (f.activity.length || f.daily.length) {
    const lookup = new apple.Lookup(f.library);
    let plays = []; let ranges = []; let missing = 0;
    if (f.activity.length) {
      // Play Activity has exact times; Daily Tracks would count the same plays again.
      for (const { rows } of f.activity) {
        const r = apple.playsFromActivity(rows, lookup);
        plays = plays.concat(r.plays);
        if (r.range) ranges.push(r.range);
        missing += r.noArtist;
      }
    } else {
      for (const { rows } of f.daily) {
        const r = apple.playsFromDaily(rows, lookup);
        plays = plays.concat(r.plays);
        ranges = ranges.concat(r.ranges);
        missing += r.noAlbum;
      }
    }
    if (missing) {
      const n = `${missing.toLocaleString()} play${missing === 1 ? '' : 's'}`;
      notes.push(f.library.length
        ? `${n} of songs not in your library ${missing === 1 ? 'was' : 'were'} left out`
        : `${n} ${missing === 1 ? 'was' : 'were'} left out: choose Apple Music Library Tracks.json with them to fill in their ${f.activity.length ? 'artists' : 'albums'}`);
    }
    sources.push({ source: apple.SOURCE, plays, ranges });
  } else if (f.library.length && !f.spotify.length) {
    throw new Error('That’s your Apple Music library, not your listening history. Choose Apple Music Play Activity.csv too, or import the library for its albums under Import.');
  }
  return { sources, notes };
}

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
    this.merged = null;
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
    this.merged = null;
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
    const cur = this.cur;
    if (cur) {
      if (cur.playing && !stale) cur.ms += Math.min(TICK_CAP_MS, Math.max(0, now - cur.at));
      cur.at = now;
    }
    if (stale) { if (cur) cur.playing = false; return; }
    // Only tracks that name their album are logged, which keeps videos out.
    // An unreleased single in the library is the exception: it has no album to
    // name, and a player's title for it is often a video's, so it is logged
    // under the library's names for it, as a single named after its song.
    const on = this.enabled && state && state.status === 'active' && state.title;
    const claimed = (on && this.claim && this.claim(state)) || null;
    if (!on || !(claimed || (state.artist && state.album))) { this.finish(); return; }
    const names = claimed
      ? { track: clean(claimed.track), artist: clean(claimed.artist), albumArtist: '', album: clean(claimed.album) }
      : { track: clean(state.title), artist: clean(state.artist), albumArtist: clean(state.albumArtist), album: clean(state.album) };
    const position = (Number(state.positionMs) || 0) + (state.playing ? Math.max(0, now - (Number(state.receivedAt) || now)) : 0);
    // The same track starting over (repeat, or a second listen) is a new play.
    const restarted = cur && cur.key === state.trackKey && cur.ms >= MIN_PLAY_MS && position < 10_000 && cur.position > position + 20_000;
    if (!cur || cur.key !== state.trackKey || restarted) {
      this.finish();
      this.cur = {
        key: state.trackKey, t: now, at: now, ms: 0, playing: Boolean(state.playing), position, ...names,
        app: clean(state.appName, 60) || 'Other', dur: Number(state.durationMs) || 0,
      };
      return;
    }
    Object.assign(cur, names); // the song may have been added to the library while it played
    cur.playing = Boolean(state.playing);
    cur.position = position;
    if (state.durationMs) cur.dur = Number(state.durationMs);
  }

  /** Close the play being timed, and keep it if it lasted long enough. */
  finish() {
    const cur = this.cur;
    this.cur = null;
    if (!cur) return;
    const ms = Math.round(cur.dur > 0 ? Math.min(cur.ms, cur.dur + 2000) : cur.ms);
    if (ms < MIN_PLAY_MS) return;
    const play = { t: cur.t, ms, track: cur.track, artist: cur.artist, album: cur.album, app: cur.app };
    if (cur.albumArtist && cur.albumArtist !== cur.artist) play.aa = cur.albumArtist;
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
    const { sources, notes } = await parseHistory(files);
    const seen = new Set(this.imported.map((p) => `${p.t}|${p.ms}|${p.track}`));
    let added = 0; let found = 0;
    for (const { source, plays, ranges } of sources) {
      for (const p of plays) {
        found++;
        const k = `${p.t}|${p.ms}|${p.track}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const play = { ...p, app: source, imported: true };
        if (source === SPOTIFY) play.exact = true;
        this.imported.push(play);
        added++;
      }
      this.ranges[source] = mergeRanges([...(this.ranges[source] || []), ...ranges]);
    }
    this.imported.sort((a, b) => a.t - b.t);
    this.revs.imported++;
    this.saveImported();
    this.touch();
    return { added, found, files: files.length, sources: sources.map((s) => s.source), notes };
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
    this.synced.sort((a, b) => a.t - b.t);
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
    const plays = (Array.isArray(rows) ? rows : []).filter((p) => p && Number.isFinite(p.t) && p.ms >= MIN_PLAY_MS && p.track && p.artist && p.album && dayOf(p.t) === day)
      .map((p) => ({ t: p.t, ms: Number(p.ms), track: clean(p.track), artist: clean(p.artist), album: clean(p.album), app: clean(p.app, 60) || 'Other', ...(p.aa ? { aa: clean(p.aa) } : {}) }));
    if (mine) {
      this.live = [...this.live.filter((p) => dayOf(p.t) !== day), ...plays].sort((a, b) => a.t - b.t);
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
    const plays = (Array.isArray(rows) ? rows : []).filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && r[1] >= MIN_PLAY_MS && monthOf(r[0]) === month)
      .map((r) => this.fromRow([r[0], r[1], clean(r[2]), clean(r[3]), clean(r[4]), source === SPOTIFY ? '' : source, r[6] ? clean(r[6]) : '']));
    this.imported = [...this.imported.filter((p) => !(p.app === source && monthOf(p.t) === month)), ...plays].sort((a, b) => a.t - b.t);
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
    const list = (Array.isArray(rows) ? rows : []).filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && r[1] >= MIN_PLAY_MS && dayOf(r[0]) === day)
      .map((r) => [r[0], Number(r[1]), clean(r[2]), clean(r[3]), clean(r[4])]);
    if (mine) {
      this.synced = [...this.synced.filter((p) => dayOf(p.t) !== day), ...list.map((r) => this.fromSyncRow(r))].sort((a, b) => a.t - b.t);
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

  /** Whether an import from `app` covers the time `t`. */
  covered(t, app) {
    return (this.ranges[app] || []).some(([from, to]) => t >= from && t <= to);
  }

  /**
   * Every play, oldest first: the imports, then synced Spotify plays the
   * extended history doesn't cover, then the log minus what either covers.
   */
  all() {
    if (!this.merged) {
      const everySynced = this.allSynced();
      const ranges = mergeRanges([...this.syncRanges, ...Object.values(this.others.ranges).flat()]);
      const synced = everySynced.filter((p) => !this.covered(p.t, SPOTIFY));
      const bySync = (t) => ranges.some(([from, to]) => t >= from && t <= to);
      const live = this.allLive().filter((p) => !this.covered(p.t, p.app) && !(p.app === SPOTIFY && bySync(p.t)));
      this.merged = [...this.imported, ...synced, ...live].sort((a, b) => a.t - b.t);
    }
    return this.merged;
  }

  /** The play log of every device, oldest first. A play two devices both heard (one playing, one listening in) counts once. */
  allLive() {
    const theirs = Object.entries(this.others.log);
    if (!theirs.length) return this.live;
    const tagged = this.live.map((p) => [p, '']);
    for (const [k, list] of theirs) { const device = k.slice(k.indexOf('/') + 1); for (const p of list) tagged.push([p, device]); }
    const out = [];
    const last = new Map(); // song -> [the last play of it kept, the device that logged it]
    for (const [p, device] of tagged.sort((a, b) => a[0].t - b[0].t)) {
      const k = `${p.track}|${p.artist}`.toLowerCase();
      const prev = last.get(k);
      // The same song starting within a minute on another device is the same listen; on the same device it's a second one.
      if (prev && prev[1] !== device && p.t < prev[0].t + Math.min(prev[0].ms, 60_000)) continue;
      last.set(k, [p, device]);
      out.push(p);
    }
    return out;
  }

  /** Spotify's plays as synced by every device, oldest first. */
  allSynced() {
    const theirs = Object.values(this.others.spotify).flat();
    if (!theirs.length) return this.synced;
    const seen = new Set(this.synced.map((p) => `${p.t}|${p.track}`));
    const out = [...this.synced];
    for (const row of theirs) {
      const k = `${row[0]}|${row[2]}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(this.fromSyncRow(row));
    }
    return out.sort((a, b) => a.t - b.t);
  }

  status() {
    const span = (list) => (list.length ? { count: list.length, from: list[0].t, to: list[list.length - 1].t } : { count: 0, from: null, to: null });
    const sources = {};
    for (const app of new Set([SPOTIFY, apple.SOURCE, ...Object.keys(this.ranges)])) {
      sources[app] = { ...span(this.imported.filter((p) => p.app === app)), ranges: this.ranges[app] || [] };
    }
    return { enabled: this.enabled, log: span(this.allLive()), imported: { ...span(this.imported), sources }, synced: span(this.allSynced()) };
  }
}

module.exports = { Plays, MIN_PLAY_MS, dayOf, monthOf };
