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

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { parseCsv } = require('./importers');
const apple = require('./applemusic');

const SPOTIFY = 'Spotify';

const MIN_PLAY_MS = 30_000;       // shorter than this isn't a play (Spotify's rule too)
const TICK_CAP_MS = 10_000;       // time between two looks at the player that can count as listening
const MAX_FILE_BYTES = 200 * 1024 * 1024;

const clean = (s, max = 300) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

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
  if (!Array.isArray(rows)) throw new Error(`${path.basename(file)} isn’t a Spotify streaming history file.`);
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
  if (!seen) throw new Error(`${path.basename(file)} isn’t a Spotify extended streaming history file.`);
  return { plays, range: [from, to] };
}

/**
 * Sort the files someone picked into what they are: Spotify history, Apple
 * Music history (Play Activity, or Daily Tracks), or an Apple Music library
 * (used only to fill in what Apple's history files leave out).
 */
function readHistoryFiles(files) {
  const out = { spotify: [], activity: [], daily: [], library: [] };
  for (const file of files) {
    const base = path.basename(file);
    if (fs.statSync(file).size > MAX_FILE_BYTES) throw new Error(`${base} is too large to import (over 200 MB).`);
    const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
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
function parseHistory(files) {
  const f = readHistoryFiles(files);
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
  constructor(dir) {
    super();
    this.liveFile = path.join(dir, 'plays.jsonl');
    this.historyFile = path.join(dir, 'history.json');
    this.syncFile = path.join(dir, 'spotify-sync.json');
    this.live = [];
    this.synced = [];
    this.syncRanges = [];
    this.imported = [];
    this.ranges = {}; // source -> [[from, to]] the imports of that source cover
    this.enabled = true;
    this.cur = null;
    this.version = 0;
    this.merged = null;
    // Set by the app: (state) => { track, artist, album } for a playing track
    // the library names itself (an unreleased single), or null.
    this.claim = null;
  }

  load() {
    try {
      for (const line of fs.readFileSync(this.liveFile, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const p = JSON.parse(line);
          if (p && Number.isFinite(p.t) && p.ms >= MIN_PLAY_MS && p.track && p.artist && p.album) this.live.push(p);
        } catch { /* a line cut short by a crash */ }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`[eclipse] plays.jsonl could not be read: ${err.message}`);
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.historyFile, 'utf8'));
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
      if (err.code !== 'ENOENT') console.error(`[eclipse] history.json could not be read: ${err.message}`);
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.syncFile, 'utf8'));
      this.syncRanges = mergeRanges(Array.isArray(raw.ranges) ? raw.ranges.filter((r) => Array.isArray(r) && r.length === 2) : []);
      for (const row of Array.isArray(raw.plays) ? raw.plays : []) {
        if (Array.isArray(row) && Number.isFinite(row[0]) && row[1] >= MIN_PLAY_MS) this.synced.push(this.fromSyncRow(row));
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`[eclipse] spotify-sync.json could not be read: ${err.message}`);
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
    try {
      fs.mkdirSync(path.dirname(this.liveFile), { recursive: true });
      fs.appendFileSync(this.liveFile, `${JSON.stringify(play)}\n`);
    } catch (err) {
      console.error('[eclipse] could not save the play log:', err.message);
    }
    this.touch();
  }

  clearLive() {
    this.cur = null;
    this.live = [];
    try { fs.rmSync(this.liveFile, { force: true }); } catch (err) { console.error('[eclipse] could not clear the play log:', err.message); }
    this.touch();
  }

  // -------------------------------------------------------------------------
  // Imported history
  // -------------------------------------------------------------------------
  /**
   * Add history files: Spotify's extended streaming history, or Apple Music's
   * Play Activity (with Library Tracks to fill in artists). Plays already imported are skipped.
   */
  importFiles(files) {
    const { sources, notes } = parseHistory(files);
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
    this.saveImported();
    this.touch();
    return { added, found, files: files.length, sources: sources.map((s) => s.source), notes };
  }

  saveImported() {
    const tmp = `${this.historyFile}.tmp`;
    fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, ranges: this.ranges, plays: this.imported.map((p) => this.toRow(p)) }));
    fs.renameSync(tmp, this.historyFile);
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
    try {
      if (this.imported.length) this.saveImported();
      else fs.rmSync(this.historyFile, { force: true });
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
    this.saveSynced();
    this.touch();
    return added;
  }

  saveSynced() {
    try {
      const tmp = `${this.syncFile}.tmp`;
      fs.mkdirSync(path.dirname(this.syncFile), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, ranges: this.syncRanges, plays: this.synced.map((p) => [p.t, p.ms, p.track, p.artist, p.album]) }));
      fs.renameSync(tmp, this.syncFile);
    } catch (err) {
      console.error('[eclipse] could not save synced Spotify plays:', err.message);
    }
  }

  clearSynced() {
    this.synced = [];
    this.syncRanges = [];
    try { fs.rmSync(this.syncFile, { force: true }); } catch (err) { console.error('[eclipse] could not remove synced Spotify plays:', err.message); }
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
      const synced = this.synced.filter((p) => !this.covered(p.t, SPOTIFY));
      const bySync = (t) => this.syncRanges.some(([from, to]) => t >= from && t <= to);
      const live = this.live.filter((p) => !this.covered(p.t, p.app) && !(p.app === SPOTIFY && bySync(p.t)));
      this.merged = [...this.imported, ...synced, ...live].sort((a, b) => a.t - b.t);
    }
    return this.merged;
  }

  status() {
    const span = (list) => (list.length ? { count: list.length, from: list[0].t, to: list[list.length - 1].t } : { count: 0, from: null, to: null });
    const sources = {};
    for (const app of new Set([SPOTIFY, apple.SOURCE, ...Object.keys(this.ranges)])) {
      sources[app] = { ...span(this.imported.filter((p) => p.app === app)), ranges: this.ranges[app] || [] };
    }
    return { enabled: this.enabled, log: span(this.live), imported: { ...span(this.imported), sources }, synced: span(this.synced) };
  }
}

module.exports = { Plays, MIN_PLAY_MS };
