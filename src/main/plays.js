'use strict';

// Listening history, kept on this computer only. Two sources:
//   - the play log (plays.jsonl): what Windows media controls reported while
//     Eclipse was open, one line per play of 30 seconds or more;
//   - imported history (history.json): Spotify's "Extended streaming history".
// Wrapped and the album panel read the two merged. Inside the dates an import
// covers, Spotify's own record replaces what the log heard from the Spotify
// app; plays logged from other apps are always kept.

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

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

/** Plays from one Spotify "Streaming_History_Audio_*.json" file, and the dates it covers. */
function parseSpotifyHistory(file) {
  const stat = fs.statSync(file);
  if (stat.size > MAX_FILE_BYTES) throw new Error(`${path.basename(file)} is too large to import (over 200 MB).`);
  let rows;
  try { rows = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { throw new Error(`${path.basename(file)} could not be read as JSON.`); }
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

class Plays extends EventEmitter {
  constructor(dir) {
    super();
    this.liveFile = path.join(dir, 'plays.jsonl');
    this.historyFile = path.join(dir, 'history.json');
    this.live = [];
    this.imported = [];
    this.ranges = [];
    this.enabled = true;
    this.cur = null;
    this.version = 0;
    this.merged = null;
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
      this.ranges = mergeRanges(Array.isArray(raw.ranges) ? raw.ranges.filter((r) => Array.isArray(r) && r.length === 2) : []);
      for (const row of Array.isArray(raw.plays) ? raw.plays : []) {
        if (Array.isArray(row) && Number.isFinite(row[0]) && row[1] >= MIN_PLAY_MS) this.imported.push(this.fromRow(row));
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`[eclipse] history.json could not be read: ${err.message}`);
    }
  }

  fromRow(row) {
    return { t: row[0], ms: row[1], track: String(row[2]), artist: String(row[3]), album: String(row[4]), app: 'Spotify', imported: true };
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
    const active = this.enabled && state && state.status === 'active' && state.title && state.artist && state.album;
    if (!active) { this.finish(); return; }
    const position = (Number(state.positionMs) || 0) + (state.playing ? Math.max(0, now - (Number(state.receivedAt) || now)) : 0);
    // The same track starting over (repeat, or a second listen) is a new play.
    const restarted = cur && cur.key === state.trackKey && cur.ms >= MIN_PLAY_MS && position < 10_000 && cur.position > position + 20_000;
    if (!cur || cur.key !== state.trackKey || restarted) {
      this.finish();
      this.cur = {
        key: state.trackKey, t: now, at: now, ms: 0, playing: Boolean(state.playing), position,
        track: clean(state.title), artist: clean(state.artist), albumArtist: clean(state.albumArtist), album: clean(state.album),
        app: clean(state.appName, 60) || 'Other', dur: Number(state.durationMs) || 0,
      };
      return;
    }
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
  /** Add Spotify extended streaming history files. Plays already imported are skipped. */
  importFiles(files) {
    const parsed = files.map(parseSpotifyHistory);
    const seen = new Set(this.imported.map((p) => `${p.t}|${p.ms}|${p.track}`));
    let added = 0; let found = 0;
    for (const { plays } of parsed) {
      for (const p of plays) {
        found++;
        const k = `${p.t}|${p.ms}|${p.track}`;
        if (seen.has(k)) continue;
        seen.add(k);
        this.imported.push({ ...p, app: 'Spotify', imported: true });
        added++;
      }
    }
    this.imported.sort((a, b) => a.t - b.t);
    this.ranges = mergeRanges([...this.ranges, ...parsed.map((x) => x.range)]);
    this.saveImported();
    this.touch();
    return { added, found, files: files.length };
  }

  saveImported() {
    const tmp = `${this.historyFile}.tmp`;
    fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, source: 'spotify', ranges: this.ranges, plays: this.imported.map((p) => [p.t, p.ms, p.track, p.artist, p.album]) }));
    fs.renameSync(tmp, this.historyFile);
  }

  clearImported() {
    this.imported = [];
    this.ranges = [];
    try { fs.rmSync(this.historyFile, { force: true }); } catch (err) { console.error('[eclipse] could not remove imported history:', err.message); }
    this.touch();
  }

  covered(t) {
    return this.ranges.some(([from, to]) => t >= from && t <= to);
  }

  /** Every play, oldest first: the import, plus the log minus what the import already covers. */
  all() {
    if (!this.merged) {
      const live = this.ranges.length ? this.live.filter((p) => !(p.app === 'Spotify' && this.covered(p.t))) : this.live;
      this.merged = [...this.imported, ...live].sort((a, b) => a.t - b.t);
    }
    return this.merged;
  }

  status() {
    const span = (list) => (list.length ? { count: list.length, from: list[0].t, to: list[list.length - 1].t } : { count: 0, from: null, to: null });
    return { enabled: this.enabled, log: span(this.live), imported: { ...span(this.imported), ranges: this.ranges } };
  }
}

module.exports = { Plays, MIN_PLAY_MS };
