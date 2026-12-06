'use strict';

const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, protocol, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { MediaService } = require('./media');
const { loadConfig, configPath } = require('./config');
const { Store, isUnreleased, isCustom, isUnreleasedAlbum } = require('./store');
const mb = require('./musicbrainz');
const { getTopAlbums } = require('./lastfm');
const { parseFile } = require('./importers');
const { openSearch } = require('./spotify');
const share = require('./share');
const covers = require('./covers');
const { DiscordPresence, buildActivity, DEFAULT_CLIENT_ID, CLIENT_ID_PATTERN } = require('./discord');
const { Prefs } = require('./prefs');
const { Plays } = require('./plays');
const { SpotifySync, CLIENT_ID_PATTERN: SPOTIFY_ID_PATTERN } = require('./spotifysync');
const { albumPlays, Resolver, isSingle } = require('./listening');
const links = require('./links');
const musicFiles = require('./files');
const { readTags } = require('./tags');
const { Wrapped } = require('./wrapped');
const previews = require('./previews');
const { PublicCovers } = require('./publiccovers');
const playback = require('./playback');

let pausedApp = ''; // the app whose playback the Wrapped story paused, to start again afterwards
const { nameKey, trackKey } = require('./listening');

// The exe's shell (shell/boot.js): app version, updates. Absent only if main.js is run directly.
const eclipseShell = global.eclipseShell || null;

// Development only: keep test data apart from your real library.
if (process.env.ECLIPSE_DATA_DIR) app.setPath('userData', path.resolve(process.env.ECLIPSE_DATA_DIR));

// Covers you add from a file are served to the window as eclipse-cover://local/<file>.
// Music files the library remembers play in the window as eclipse-audio://track/<album>/<track>.
// The development check runs behind other windows; it still has to draw.
if (process.env.ECLIPSE_CAPTURE) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
protocol.registerSchemesAsPrivileged([
  { scheme: covers.LOCAL_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: playback.AUDIO_SCHEME, privileges: { standard: true, secure: true, stream: true } },
]);

const media = new MediaService();
let store = null;
let prefs = null;
let plays = null;
let spotifySync = null;
let wrapped = null;
let win = null;
let coversDir = '';

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#0d0d0d',
    show: false,
    title: 'Eclipse',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0d0d0d', symbolColor: '#a6a6a6', height: 40 },
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // Capture mode only: keep painting while the window is behind others.
      backgroundThrottling: !process.env.ECLIPSE_CAPTURE,
    },
  });

  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Capture mode opens without taking focus from whatever the user is doing.
  win.once('ready-to-show', () => {
    if (process.env.ECLIPSE_CAPTURE) win.showInactive(); else win.show();
    // This code version started fine, so the shell keeps it rather than falling back.
    if (eclipseShell) eclipseShell.markHealthy();
  });

  // Never open new windows or navigate away from the app.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Surface renderer problems in the terminal that ran `npm start`.
  win.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error') {
      console.error(`[renderer ${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`);
    }
  });
  win.webContents.on('preload-error', (_e, p, err) => console.error('[eclipse] preload error', p, err));
  win.webContents.on('render-process-gone', (_e, d) => console.error('[eclipse] renderer gone', d.reason));

  for (const ev of ['show', 'restore', 'focus']) win.on(ev, () => media.setVisible(true));
  for (const ev of ['hide', 'minimize']) win.on(ev, () => media.setVisible(false));
  win.on('closed', () => { win = null; });
  embeds.attach(win.webContents);

  maybeCapture();
}

// Development check: ECLIPSE_CAPTURE=<folder> saves a screenshot of each view,
// then quits. With ECLIPSE_CAPTURE_WRAPPED set it photographs Wrapped instead,
// with ECLIPSE_CAPTURE_CREATED it creates an album and photographs that, and
// with ECLIPSE_CAPTURE_PLAYER it drags records onto the player and plays them.
// Used to verify the UI; never active in normal use.
function maybeCapture() {
  const dir = process.env.ECLIPSE_CAPTURE;
  if (!dir) return;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => {
    win.webContents.invalidate();
    await wait(500);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
    console.log(`[eclipse] captured ${name}.png`);
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const savePng = (name, url) => {
    fs.writeFileSync(path.join(dir, `${name}.png`), Buffer.from(String(url).split(',')[1], 'base64'));
    console.log(`[eclipse] captured ${name}.png`);
  };
  // The player: records dragged from the Library onto the dock and from Home
  // onto the orbit system, a file album played through, Up next, the embedded
  // players, and what the album panel says each plays from. It expects a test
  // library (see the README) and plays with the sound off.
  const playerShots = async () => {
    // 'sessions' leaves the sound on (the test library's volume is next to nothing) to see how Windows lists Eclipse itself.
    const listen = process.env.ECLIPSE_CAPTURE_PLAYER === 'sessions';
    win.webContents.setAudioMuted(!listen);
    const say = (label) => console.log(`[eclipse] ${label}:`, JSON.stringify({
      now: internal ? { title: internal.title, album: internal.album, source: internal.source, playing: internal.playing, at: Math.round(internal.positionMs / 100) / 10, of: Math.round(internal.durationMs / 100) / 10, next: internal.canNext } : nowState().status,
      log: plays.cur ? `${plays.cur.track} / ${plays.cur.artist} / ${plays.cur.album}` : null,
    }));
    const queue = () => js(`JSON.stringify({ queue: Playback.queue.map((q) => Playback.nameOf(q)), handoff: Playback.handoff && [Playback.handoff.title, Playback.handoff.provider], toast: document.getElementById('toast').textContent })`);
    const idOf = (title) => (Object.values(store.data.albums).find((a) => a.title === title) || {}).id;
    const at = (sel, dx = 0) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2 + r.width / 2 * ${dx}, y: r.top + r.height / 2 }; })()`);
    const mouse = (type, p, held) => win.webContents.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1, modifiers: held ? ['leftButtonDown'] : [] });
    /** Pick up what `from` matches and carry it to `to` (a selector, and how far from its middle toward its right edge). */
    const drag = async (from, to, dx, name) => {
      const a = await at(from);
      if (!a) { console.log(`[eclipse] nothing to drag at ${from}`); return; }
      mouse('mouseMove', a); mouse('mouseDown', a, true);
      for (let i = 1; i <= 4; i++) { mouse('mouseMove', { x: a.x + i * 6, y: a.y + i * 4 }, true); await wait(30); }
      await wait(500); // the dock rises
      const b = await at(to, dx);
      if (!b) { console.log(`[eclipse] nowhere to drop at ${to}`); mouse('mouseUp', a); return; }
      for (let i = 1; i <= 8; i++) { mouse('mouseMove', { x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 }, true); await wait(30); }
      await wait(300);
      await shot(name);
      mouse('mouseUp', b);
      await wait(1500);
    };
    const tape = idOf('Test Tape'); const zoo = idOf('Me at the zoo'); const flick = idOf('Flickermood'); const loosie = idOf('Loosie'); const out = idOf('In Rainbows');
    await wait(1500);
    await shot('player-home-empty');
    await js(`document.querySelector('.nav [data-view="library"]').click()`);
    await wait(1200);
    await drag(`.album-card[data-rec="${tape}"]`, '.dock-orrery', 0, 'player-dock-now');
    say('dropped a file album on the dock’s record');
    await shot('player-library-playing');
    await drag(`.album-card[data-rec="${zoo}"]`, '.dock-orrery', 0.85, 'player-dock-next');
    console.log('[eclipse] dropped a single on the dock’s orbit:', await queue());
    await js(`document.querySelector('.nav [data-view="home"]').click()`);
    await wait(1500);
    await shot('player-home-file');
    if (media.wmc) console.log('[eclipse] media sessions while Eclipse plays:', JSON.stringify((await media.wmc.listSessions()).map((s) => `${s.appId} (${s.playbackStatus})`)), 'current:', media.state.appId, JSON.stringify(media.state.title), 'own:', isOwnSession(media.state), 'shown:', nowState().title);
    if (listen) {
      await wait(3000);
      console.log('[eclipse] a little later:', JSON.stringify((await media.wmc.listSessions()).map((s) => `${s.appId} (${s.playbackStatus})`)), 'current:', media.state.appId, JSON.stringify(media.state.title), 'own:', isOwnSession(media.state));
      await js('Playback.stop()'); await wait(2500);
      console.log('[eclipse] after stopping:', JSON.stringify((await media.wmc.listSessions()).map((s) => `${s.appId} (${s.playbackStatus})`)), 'current:', media.state.appId, 'shown:', nowState().status, nowState().title);
      return;
    }
    await drag(`.rise[data-rec="${flick}"]`, '.orrery', 0.93, 'player-home-drag-next');
    console.log('[eclipse] dropped a single on the rim:', await queue());
    await drag(`.rise[data-rec="${tape}"]`, '.orrery', 0, 'player-home-drag-now');
    say('dropped the album on the record again');
    await js('Playback.seek(4000)'); await wait(900); say('moved to 0:04');
    await mediaCommand('next'); await wait(1200); say('next');
    await mediaCommand('previous'); await wait(1200); say('previous');
    await mediaCommand('playPause'); await wait(800); say('paused');
    await mediaCommand('playPause'); await wait(800); say('resumed');
    await mediaCommand('next'); await wait(800); await mediaCommand('next'); await wait(1200); say('the last song');
    await js('Playback.seek(6500)'); await wait(4500); // it plays out; Up next takes over
    for (let n = 0; n < 24 && !(internal && internal.source === 'youtube' && internal.positionMs > 0); n++) await wait(500);
    await wait(2500);
    say('the album ended, Up next went on');
    console.log('[eclipse] up next now:', await queue());
    await shot('player-home-youtube');
    await mediaCommand('playPause'); await wait(1500); say('paused the embedded player');
    await mediaCommand('playPause'); await wait(1500); say('resumed it');
    await js('Playback.seek(12000)'); await wait(1500); say('moved it to 0:12');
    await mediaCommand('next');
    for (let n = 0; n < 30 && !(internal && internal.source === 'soundcloud' && internal.positionMs > 0); n++) await wait(500);
    await wait(2000);
    say('next: the SoundCloud single');
    await shot('player-home-soundcloud');
    await js(`document.querySelector('.nav [data-view="library"]').click()`);
    await wait(1000);
    say('on another screen, the embedded player hidden');
    await js(`Drawer.open(${JSON.stringify(tape)})`); await wait(900); await shot('player-drawer-files');
    await js(`Drawer.open(${JSON.stringify(zoo)})`); await wait(900); await shot('player-drawer-link');
    await js(`Playback.play({ id: ${JSON.stringify(loosie)} })`); await wait(1200);
    console.log('[eclipse] played a single with nothing to play from:', await queue());
    await shot('player-drawer-nothing');
    await js(`Playback.play({ id: ${JSON.stringify(out)} })`); await wait(2500);
    say('played an album that’s out');
    console.log('[eclipse] handed off:', await queue());
    await js('Drawer.close()');
    await js(`document.querySelector('.nav [data-view="home"]').click()`);
    await wait(1200);
    await shot('player-home-handoff');
    await js(`document.querySelector('.nav [data-view="import"]').click()`);
    await wait(1500);
    await js(`document.querySelector('[aria-label="Playing music"]').scrollIntoView({ block: 'start' })`);
    await shot('player-settings');
  };

  // Wrapped: the banner, every slide of the newest year, a few share cards,
  // then the tags and track lists it leaves in the library.
  const wrappedShots = async () => {
    let year = 0;
    for (let n = 0; n < 150 && !year; n++) { // a first build can have albums to look up
      year = await js(`(() => { const y = Wrapped.status.years.find((x) => x.state === 'ready'); return y ? y.year : 0; })()`);
      if (!year) await wait(1000);
    }
    if (!year) { console.log('[eclipse] no Wrapped to capture:', JSON.stringify(await js('Wrapped.status'))); return; }
    await js(`document.querySelector('.nav [data-view="library"]').click()`);
    await wait(1500);
    await shot('wrapped-banner');
    await js(`Wrapped.open(${year})`);
    await wait(4500);
    const ids = await js(`[...document.querySelector('.wrapped-host').shadowRoot.querySelectorAll('.scene')].map((x) => x.dataset.scene)`);
    console.log(`[eclipse] Wrapped ${year} slides: ${ids.join(', ')}`);
    for (let i = 0; i < (process.env.ECLIPSE_CAPTURE_WRAPPED === 'brief' ? 1 : ids.length); i++) {
      // Each slide's song: wait for it to start (or to be given up on), then name it.
      let sound = null;
      for (let n = 0; n < 40; n++) { sound = await js('Wrapped.sound'); if (sound.settled) break; await wait(500); }
      console.log(`[eclipse] ${ids[i]}: ${sound.playing ? `${sound.playing.title} · ${sound.playing.artist} (${sound.playing.source})` : sound.on ? 'no song' : 'sound off'}`);
      // Eclipse's own sound must stay out of Windows' media sessions.
      if (i === 1 && media.wmc) console.log('[eclipse] media sessions while a song plays:', JSON.stringify((await media.wmc.listSessions()).map((s) => `${s.appId} (${s.playbackStatus})`)));
      await shot(`wrapped-${String(i + 1).padStart(2, '0')}-${ids[i]}`);
      if (i < ids.length - 1) { await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`); await wait(3200); }
    }
    // The speaker button: off stops the song, on starts the slide's song again.
    await js(`document.querySelector('.wrapped-sound').click()`);
    await wait(400);
    const off = await js('Wrapped.sound');
    await js(`document.querySelector('.wrapped-sound').click()`);
    let on = null;
    for (let n = 0; n < 40; n++) { await wait(500); on = await js('Wrapped.sound'); if (on.settled) break; }
    console.log(`[eclipse] music off: ${!off.on && !off.playing ? 'quiet' : 'STILL PLAYING'}; back on: ${on.playing ? on.playing.title : 'no song'}`);
    await js(`document.querySelector('.wrapped-share').click()`);
    await wait(6000);
    await shot('wrapped-share');
    await js(`document.querySelector('.share-sheet').close()`);
    const want = (process.env.ECLIPSE_CAPTURE_CARDS || 'intro,rated,persona,summary,topalbum,totality,reveal,minutes').split(',');
    for (const id of ids.filter((x) => want.includes(x))) {
      const res = await captureCard(year, id).catch((err) => ({ ok: false, error: err.message }));
      if (res.ok) savePng(`wrapped-card-${id}`, res.dataUrl); else console.log(`[eclipse] card ${id} failed: ${res.error}`);
    }
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await js(`{ const s = document.querySelector('#view-library .select'); s.value = 'rating'; s.dispatchEvent(new Event('change')); document.querySelector('#view-library').scrollTop = 260; }`);
    await wait(1500);
    await shot('wrapped-library-tags');
    await js(`{ const tagged = App.albums.filter((x) => Wrapped.tagsFor(x.id).length).sort((x, y) => Wrapped.tagsFor(x.id)[0].rank - Wrapped.tagsFor(y.id)[0].rank);
       const a = tagged.find((x) => x.tracks.length) || tagged[0] || App.albums.find((x) => x.tracks.length); if (a) Drawer.open(a.id); }`);
    await wait(2500);
    await shot('wrapped-drawer');
    await js(`{ const d = document.querySelector('#drawer'); d.scrollTop = 520; }`);
    await wait(400);
    await shot('wrapped-drawer-tracks');
    await js(`Drawer.close(); document.querySelector('.nav [data-view="taste"]').click()`);
    await wait(1200);
    await shot('wrapped-taste');
    await js(`document.querySelector('.nav [data-view="import"]').click()`);
    await wait(1500);
    await js(`{ const c = document.querySelector('[aria-label="Listening history"]'); if (c) c.scrollIntoView({ block: 'center' }); }`);
    await wait(400);
    await shot('wrapped-import');
  };
  // Albums you create: make a compilation, show it in the Library and its panel,
  // edit it, and look for its release. Point ECLIPSE_DATA_DIR at a test folder first.
  const createdShots = async () => {
    const say = (what, value) => console.log(`[eclipse] ${what}: ${JSON.stringify(value)}`);
    const made = await js(`eclipse.created.create({ title: 'Capture Mix', artist: 'Various Artists', year: '2024', type: 'Album · Compilation · Unreleased',
      tracks: [{ title: 'Stronger', ms: 311000, artist: 'Kanye West' }, { title: 'Pyramids', ms: 593000, artist: 'Frank Ocean' }, { title: 'Untitled Demo', ms: 0, artist: '' }] })`);
    say('created', made);
    const songs = await js(`eclipse.created.songs('stronger kanye west')`);
    say('song search', songs.ok ? songs.results.slice(0, 2) : songs);
    const found = await js(`eclipse.albums.search('graduation kanye west', 'album')`);
    const copied = found.ok && found.results[0] ? await js(`eclipse.created.album({ mbid: ${JSON.stringify(found.results[0].mbid)} })`) : found;
    say('an album to start from', copied.ok ? { title: found.results[0].title, songs: copied.tracks.length, first: copied.tracks[0] } : copied);
    await js(`document.querySelector('.nav [data-view="library"]').click()`);
    await wait(1500);
    await shot('created-library');
    await js(`Drawer.open(${JSON.stringify(made.id)})`);
    await wait(1500);
    await shot('created-drawer');
    await js(`document.querySelector('#drawer').scrollTop = 600`);
    await wait(400);
    await shot('created-drawer-tracks');
    say('its songs', await js(`eclipse.created.album({ id: ${JSON.stringify(made.id)} })`));
    // A covered window stops its animations: finish them, so a sheet isn't photographed mid-fade.
    const settle = () => js(`document.getAnimations().forEach((a) => { try { a.finish(); } catch { /* one that never ends */ } }); ({ open: document.querySelector('.create-sheet').open, seen: document.visibilityState })`);
    await js(`Created.open({ edit: ${JSON.stringify(made.id)} })`);
    await wait(1500);
    say('edit sheet', await settle());
    await shot('created-edit');
    await js(`document.querySelector('.create-sheet').close()`);
    say('updated', await js(`eclipse.created.update(${JSON.stringify(made.id)}, { title: 'Capture Mix', artist: 'Various Artists', year: '2025', type: 'Album · Compilation · Unreleased',
      tracks: [{ title: 'Stronger', ms: 311000, artist: 'Kanye West' }, { title: 'Pyramids (Demo)', ms: 593000, artist: 'Frank Ocean', from: 'Pyramids' }] })`));
    await wait(800);
    say('now', await js(`(() => { const a = App.byId.get(${JSON.stringify(made.id)}); return a && { type: a.type, year: a.year, custom: a.custom, genres: a.genres.length, tracks: a.tracks.map((t) => [t.title, t.artist || '']) }; })()`));
    say('its release', await js(`eclipse.albums.findRelease(${JSON.stringify(made.id)})`));
    say('unmarked', await js(`eclipse.albums.release(${JSON.stringify(made.id)}, null)`));
    await wait(800);
    say('type', await js(`App.byId.get(${JSON.stringify(made.id)}).type`));
    await js(`Drawer.close(); Created.open()`);
    await wait(1500);
    await settle();
    await shot('created-new');
  };
  win.webContents.once('did-finish-load', async () => {
    await wait(Number(process.env.ECLIPSE_CAPTURE_DELAY) || 3000);
    if (process.env.ECLIPSE_CAPTURE_WRAPPED) { await wrappedShots(); app.quit(); return; }
    if (process.env.ECLIPSE_CAPTURE_CREATED) { await createdShots().catch((err) => console.log('[eclipse] created capture failed:', err.message)); app.quit(); return; }
    if (process.env.ECLIPSE_CAPTURE_PLAYER) { await playerShots().catch((err) => console.log('[eclipse] player capture failed:', err.stack || err.message)); app.quit(); return; }
    for (const view of ['home', 'library', 'map', 'taste', 'import']) {
      await win.webContents.executeJavaScript(`document.querySelector('.nav [data-view="${view}"]').click()`);
      await wait(1500);
      await shot(view);
      if (view === 'map') {
        const compared = await win.webContents.executeJavaScript(
          `{ const s = document.querySelector('.map-controls select');
             if (s && s.options[1]) { s.value = s.options[1].value; s.dispatchEvent(new Event('change')); }
             Boolean(s && s.options[1]); }`);
        if (compared) { await wait(800); await shot('map-compare'); }
      }
    }
    await win.webContents.executeJavaScript(`document.querySelector('.nav [data-view="library"]').click(); document.querySelector('.album-card') && document.querySelector('.album-card').click()`);
    await wait(1200);
    await shot('drawer');
    // The cover picker: Apple Music results, then adding your own image.
    await win.webContents.executeJavaScript(
      `{ const a = App.albums.find((x) => x.mbid) || App.albums[0]; if (a) { Drawer.open(a.id); Covers.open(a.id, 'itunes'); } }`);
    await wait(5000);
    await shot('cover-picker');
    await win.webContents.executeJavaScript(`document.querySelectorAll('.cover-tabs .seg-item')[3].click()`);
    await wait(600);
    await shot('cover-picker-own');
    await win.webContents.executeJavaScript(`Covers.close()`);
    // Share sheets, then every share card in each format and theme.
    await win.webContents.executeJavaScript(
      `{ const a = App.albums.filter((x) => x.rating && x.image).sort((x, y) => y.rating - x.rating)[0];
         if (a) { Drawer.open(a.id); Share.open('album', { id: a.id }); } }`);
    await wait(3000);
    await shot('share-album');
    await win.webContents.executeJavaScript(`document.querySelector('.share-sheet').close(); Share.open('profile')`);
    await wait(3000);
    await shot('share-profile');
    const cards = await win.webContents.executeJavaScript(`(async () => {
      document.querySelector('.share-sheet').close();
      const out = {};
      const a = App.albums.filter((x) => x.rating && x.image).sort((x, y) => y.rating - x.rating)[0];
      const subjects = [['album', { id: a && a.id, review: true }], ['profile', {}], ['map', {}], ['compare', { profileId: App.profiles[0] && App.profiles[0].id }]];
      for (const [kind, opts] of subjects) {
        if (Share.unavailable(kind, opts)) continue;
        for (const f of Object.keys(Share.FORMATS)) {
          for (const t of Object.keys(Share.THEMES)) {
            const card = await Share.render(kind, opts, f, t);
            if (card) out['card-' + kind + '-' + f + '-' + t] = card.canvas.toDataURL('image/png');
          }
        }
      }
      return out;
    })()`);
    for (const [name, url] of Object.entries(cards)) {
      fs.writeFileSync(path.join(dir, `${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
      console.log(`[eclipse] captured ${name}.png`);
    }
    // Search MusicBrainz, add the top result and rate it 4.5 stars.
    await win.webContents.executeJavaScript(
      `document.querySelector('#drawer .icon-button')?.click();
       { const i = document.getElementById('find'); i.value = 'kid a radiohead'; i.dispatchEvent(new Event('input')); }`);
    await wait(4500);
    await shot('search');
    await win.webContents.executeJavaScript(`document.querySelector('.result') && document.querySelector('.result').click()`);
    await wait(1500);
    await win.webContents.executeJavaScript(
      `{ const s = document.querySelector('#drawer .stars-input'); if (s) for (let k = 0; k < 9; k++) s.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); }`);
    await wait(5000);
    await shot('added');
    app.quit();
  });
}

// System-wide media shortcuts (Ctrl+Alt+Shift by default; see config.local.json).
let shortcutStatus = [];

function registerShortcuts(shortcuts) {
  const labels = { playPause: 'Play/Pause', next: 'Next', previous: 'Previous' };
  shortcutStatus = Object.entries(labels).map(([action, label]) => {
    const accelerator = shortcuts[action];
    let registered = false;
    try {
      registered = globalShortcut.register(accelerator, () => {
        mediaCommand(action).then((r) => {
          if (!r.ok) console.error(`[eclipse] ${action} failed: ${r.error}`);
        });
      });
    } catch (err) {
      console.error(`[eclipse] invalid shortcut "${accelerator}": ${err.message}`);
    }
    if (!registered) console.error(`[eclipse] could not register ${accelerator} (${label}); another app may be using it`);
    return { action, label, accelerator, registered };
  });
}

// ---------------------------------------------------------------------------
// Discord status: what's playing when it's in your library (with your rating
// of it), otherwise which view is open. Off until turned on under Import & share.
// ---------------------------------------------------------------------------
// Which Discord application to use: one saved in the app, then config.local.json, then Eclipse's own.
function discordApp() {
  const own = prefs ? prefs.get('discord').clientId : '';
  if (own) return { clientId: own, source: 'app' };
  const fromConfig = loadConfig().config.discord.clientId;
  if (fromConfig) return { clientId: fromConfig, source: 'config' };
  return { clientId: DEFAULT_CLIENT_ID, source: DEFAULT_CLIENT_ID ? 'builtin' : 'none' };
}

const presence = new DiscordPresence({ clientId: () => discordApp().clientId });
let publicCovers = null; // links for local covers, which Discord can't show otherwise

/** A local cover as a JPEG at most 512 px wide or tall, for uploading. */
function smallCover(url) {
  const file = covers.readLocal(coversDir, url);
  const img = file ? nativeImage.createFromBuffer(file.data) : null;
  if (!img || img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const scale = Math.min(1, 512 / Math.max(width, height));
  const sized = scale < 1 ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : img;
  return sized.toJPEG(90);
}
const presenceSince = Date.now();
let presenceView = { name: 'library', comparing: false };

function discordInfo() {
  const appInfo = discordApp();
  return {
    prefs: prefs.get('discord'),
    status: presence.status,
    ready: Boolean(appInfo.clientId),
    app: { source: appInfo.source, clientId: appInfo.source === 'builtin' ? '' : appInfo.clientId },
    hasDefault: Boolean(DEFAULT_CLIENT_ID),
  };
}

// ---------------------------------------------------------------------------
// Unreleased singles: a playing track that is one in the library. The window
// gets its id with the player's state (`singleId`), and the play log files the
// play under the library's names for the song.
// ---------------------------------------------------------------------------
function playingSingle(s) {
  return s && s.status === 'active' && s.title ? store.claimUnreleased({ track: s.title, artist: s.artist, album: s.album }) : null;
}

// A playing track that is on an album you created: { album, track }. A video's
// title is read the way an unreleased single's is, since it rarely is just the song's.
function playingCreated(s) {
  if (!s || s.status !== 'active' || !s.title) return null;
  const hit = store.claimCreated({ track: s.title, artist: s.artist, album: s.album });
  if (hit || s.album) return hit;
  const guess = links.guessSong(String(s.title).slice(0, 500), String(s.artist || '').slice(0, 300), false);
  return guess && guess.song ? store.claimCreated({ track: guess.song, artist: guess.artist || s.artist, album: '' }) : null;
}

// A playing single (one you added, or the release the player names) whose song
// is on an album in the library: that album, which it shows as instead.
function playingSingleOnAlbum(s, claimed) {
  if (!s || s.status !== 'active' || !s.title) return null;
  const named = (artist) => (artist && s.album ? store.find({ artist, title: s.album }) : null);
  const single = claimed || named(s.artist) || named(s.albumArtist);
  return single && isSingle(single) ? store.albumOfSingle(single, [s.title, single.title]) : null;
}

// What a playing track is in the library when only the main process can tell:
// an album its single's song is on, an unreleased single, or an album you created.
function playingClaim(s) {
  const single = playingSingle(s);
  const album = playingSingleOnAlbum(s, single);
  // An unreleased single known by a name the player gives it (a video's title) plays under the single's own names.
  const names = single ? { title: single.title, artist: single.artist } : null;
  if (album) return { key: `a:${album.id}`, albumId: album.id, entry: album, names };
  if (single) return { key: `s:${single.id}`, singleId: single.id, entry: single, names };
  const created = playingCreated(s);
  return created ? { key: `a:${created.album.id}`, albumId: created.album.id, entry: created.album } : null;
}

// ---------------------------------------------------------------------------
// What Eclipse plays itself: a music file, or an unreleased single's page in
// its embedded player. The window does the playing and reports it here
// (`playback:report`); while it has something loaded, that is what's playing,
// to the window, the play log and Discord alike, in the same shape as what
// Windows media controls report. Controls go back to the window.
// ---------------------------------------------------------------------------
const EMPTY_MEDIA = Object.freeze({ status: 'empty' });
let internal = null;
let internalAt = 0;        // when Eclipse's own playback last started something
let lastOutside = EMPTY_MEDIA;
const embeds = new playback.Embeds((state) => send('playback:embed-state', state));
const INTERNAL_PAUSED = 'eclipse:own'; // what the Wrapped story remembers pausing, when it was Eclipse itself

/**
 * Whether a Windows media session is Eclipse's own audio. Windows names it
 * after the app; failing that, it is the one carrying the song Eclipse has on,
 * and the name it went by is remembered from then on.
 */
let ownAppId = '';
function isOwnSession(s) {
  if (!s || !s.appId) return false;
  if (s.appId === ownAppId || /eclipse|electron/i.test(s.appId)) return true;
  const same = (x, y) => Boolean(x) && String(x).trim().toLowerCase() === String(y || '').trim().toLowerCase();
  if (internal && same(internal.title, s.title) && same(internal.artist, s.artist)) { ownAppId = s.appId; return true; }
  return false;
}

/** What's playing: Eclipse's own playback when it has some, otherwise what Windows media controls report from other apps. */
function nowState() {
  if (internal) return internal;
  const s = media.state;
  return s.status === 'active' && isOwnSession(s) ? EMPTY_MEDIA : s;
}

/** The window's report of its own playback, checked against the library: { id, track, turn, source, playing, positionMs, durationMs, canNext, ad }. */
function cleanInternal(raw) {
  const r = raw && typeof raw === 'object' ? raw : null;
  const a = r ? store.data.albums[String(r.id)] : null;
  const i = r ? Number(r.track) : -1;
  const t = a ? a.tracks[i] : null;
  if (!a || !t) return null;
  const single = isUnreleased(a);
  const artist = t.artist || a.artist;
  const durationMs = Math.max(0, Math.round(Number(r.durationMs) || 0));
  const positionMs = Math.max(0, Math.round(Number(r.positionMs) || 0));
  return {
    status: 'active', internal: true, source: ['file', 'youtube', 'soundcloud'].includes(r.source) ? r.source : 'file',
    trackKey: ['eclipse', a.id, i, String(r.turn || '').slice(0, 20)].join('\u0001'),
    appId: 'eclipse', appName: 'Eclipse',
    title: single ? a.title : t.title, artist, albumArtist: a.artist, album: single ? '' : a.title,
    playing: Boolean(r.playing), positionMs: durationMs ? Math.min(durationMs, positionMs) : positionMs, durationMs, receivedAt: Date.now(),
    canPlayPause: true, canNext: Boolean(r.canNext), canPrevious: true, canSeek: durationMs > 0, ad: Boolean(r.ad),
    ...(single ? { singleId: a.id } : { albumId: a.id }), trackIndex: i,
    // The play log files it under the library's own names.
    log: { track: single ? a.title : t.title, artist, album: a.title },
  };
}

/** Pause another app's music when Eclipse starts its own. */
function quietOthers() {
  const s = media.state;
  internalAt = Date.now();
  if (s.status === 'active' && s.playing && s.appId && !isOwnSession(s)) media.setPlaying(s.appId, false);
}

/** Send what's playing to the window, Discord and the play log. */
function pushNow() {
  const s = nowState();
  send('media:state', mediaForWindow(s));
  updatePresence();
  plays.observe(s);
}

/** Play/pause, next and previous go to Eclipse's own playback when that's what's on, otherwise to the app Windows names. */
async function mediaCommand(action) {
  if (internal) { send('playback:command', { action }); return { ok: true }; }
  return media.command(action);
}

const playerPrefs = () => {
  const p = prefs.get('player');
  return { provider: playback.PROVIDERS[p.provider] ? p.provider : 'spotify', volume: Math.min(1, Math.max(0, p.volume)) };
};

// The files behind the tracks last read for an album you're creating, by song,
// so the album can play them once it's made: the window only ever sees names.
const recentFileTracks = new Map();
function rememberFileTracks(tracks) {
  for (const t of tracks) if (t && t.title && t.file) recentFileTracks.set(trackKey(t.title), t.file);
  while (recentFileTracks.size > 2000) recentFileTracks.delete(recentFileTracks.keys().next().value);
}
function attachRecentFiles(id) {
  const a = store.data.albums[id];
  if (!a || !recentFileTracks.size) return;
  store.setFiles(id, a.tracks.filter((t) => recentFileTracks.has(trackKey(t.title)) && !store.sourceOf(a, t)).map((t) => ({ title: t.title, file: recentFileTracks.get(trackKey(t.title)) })));
}

/**
 * Remember music files as an album's songs. A one-song entry takes the first
 * file whatever it's called; an album's files are matched to its tracks by
 * title, then by track number. An album with no track list takes the files as
 * its list. Returns { ok, matched, total, files }.
 */
async function attachFiles(a, paths) {
  const { files: found } = await musicFiles.collect((Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).slice(0, 2000));
  if (!found.length) return { ok: false, error: 'There are no music files there.' };
  if (a.tracks.length === 1) {
    store.setFiles(a.id, [{ title: a.tracks[0].title, file: found[0] }]);
    return { ok: true, matched: 1, total: 1, files: found.length };
  }
  const list = found.slice(0, 400);
  const described = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < list.length) { const i = next++; described[i] = await musicFiles.describe(list[i]); }
  }));
  if (!a.tracks.length) {
    const sorted = [...described].sort((x, y) => (x.disc || 1) - (y.disc || 1) || (x.track || 1e6) - (y.track || 1e6) || x.file.localeCompare(y.file, undefined, { numeric: true }));
    store.editTracks(a.id, sorted.map((t) => ({ title: t.title, ms: t.ms || 0, own: true })));
    const n = store.setFiles(a.id, sorted.map((t) => ({ title: t.title, file: t.file })));
    return { ok: true, matched: n, total: store.data.albums[a.id].tracks.length, files: found.length };
  }
  const pairs = new Map(); // track index -> file
  const left = [];
  for (const d of described) {
    const k = trackKey(d.title);
    let i = a.tracks.findIndex((t, j) => !pairs.has(j) && trackKey(t.title) === k);
    if (i === -1) i = a.tracks.findIndex((t, j) => !pairs.has(j) && k.length > 3 && (trackKey(t.title).startsWith(k) || k.startsWith(trackKey(t.title))) && trackKey(t.title).length > 3);
    if (i === -1) left.push(d); else pairs.set(i, d.file);
  }
  // What the titles didn't place goes by track number, when the album has that many tracks.
  for (const d of left) if (d.track > 0 && a.tracks[d.track - 1] && !pairs.has(d.track - 1)) pairs.set(d.track - 1, d.file);
  if (!pairs.size) return { ok: false, error: `None of those files are songs on ${a.title}. Eclipse matches them by the titles in their tags.` };
  store.setFiles(a.id, [...pairs].map(([i, file]) => ({ title: a.tracks[i].title, file })));
  return { ok: true, matched: pairs.size, total: a.tracks.length, files: found.length };
}

// The window gets the claimed entry's id with the player's state: `singleId`, or `albumId`.
let sentClaim = '';
function mediaForWindow(s) {
  if (s && s.internal) { sentClaim = ''; return s; } // Eclipse's own playback already says what it is
  const c = playingClaim(s);
  sentClaim = c ? c.key : '';
  return c ? { ...s, ...c.names, ...(c.singleId ? { singleId: c.singleId } : { albumId: c.albumId }) } : s;
}
const claimOf = (s) => { if (s && s.internal) return ''; const c = playingClaim(s); return c ? c.key : ''; };

function updatePresence() {
  const p = prefs.get('discord');
  if (!p.enabled) return;
  const m = nowState();
  const claim = m.internal ? null : playingClaim(m);
  const album = m.internal ? store.data.albums[m.albumId || m.singleId] || null
    : (claim && claim.entry) || (m.status === 'active' && m.artist && m.album ? store.find({ artist: m.artist, title: m.album }) : null);
  let rated = 0;
  for (const a of Object.values(store.data.albums)) if (a.rating) rated++;
  // A cover saved on this computer shows through its uploaded copy (the logo until that's ready).
  const shown = album && covers.isLocal(album.image) && p.showListening && publicCovers ? { ...album, image: publicCovers.get(album.image) } : album;
  presence.setActivity(buildActivity({ media: claim && claim.names ? { ...m, ...claim.names } : m, album: shown, view: presenceView, prefs: p, since: presenceSince, rated }));
}

// ---------------------------------------------------------------------------
// Music files: the files you chose or dropped, read and grouped into albums
// and songs, wait here while the window shows what each would be added as.
// Covers show up and lookups finish one by one (`files:item`); nothing is
// added until you say so. Only the latest set is kept.
// ---------------------------------------------------------------------------
let fileBatch = null; // { id, cancelled, failures, items: Map<id, item> }
let fileBatchSeq = 0;
const FILE_COVER_SIDE = 1200;
const FILE_THUMB_SIDE = 96;
const fileText = (s) => String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300);

/** The cover inside a music file as a JPEG data: URL at most `side` pixels wide or tall, or ''. */
async function fileArt(file, side, quality) {
  if (!file) return '';
  try {
    const { art } = await readTags(file);
    const img = art ? nativeImage.createFromBuffer(art) : null;
    if (!img || img.isEmpty()) return '';
    const { width, height } = img.getSize();
    const scale = Math.min(1, side / Math.max(width, height));
    const sized = scale < 1 ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : img;
    return `data:image/jpeg;base64,${sized.toJPEG(quality).toString('base64')}`;
  } catch {
    return '';
  }
}

/** An item as the window shows it: no file paths beyond a name, and which choices are already in the library. */
function fileItemForWindow(it) {
  return {
    id: it.id, kind: it.kind, title: it.title, artist: it.artist, count: it.files.length, file: path.basename(it.files[0]),
    thumb: it.thumb, status: it.status, failed: it.failed,
    choices: it.choices.map((c) => {
      const mine = c.title && c.artist ? store.find(c) : null;
      return { role: c.role, title: c.title, artist: c.artist, year: c.year || null, type: c.type || '', image: /^https:/.test(c.image || '') ? c.image : '', mine: mine ? mine.id : '' };
    }),
  };
}

const sendFileItem = (batch, it) => { if (!batch.cancelled) send('files:item', { batch: batch.id, item: fileItemForWindow(it) }); };

async function lookUpFileItem(batch, it) {
  const turn = ++it.turn;
  it.status = 'looking';
  let choices;
  let failed = false;
  try {
    if (batch.failures >= 2) throw new Error('MusicBrainz isn’t answering');
    try {
      choices = await musicFiles.lookUp(it, mb);
    } catch {
      // A slow moment at MusicBrainz is common: one more try before giving up on it.
      await new Promise((r) => setTimeout(r, 2500));
      choices = await musicFiles.lookUp(it, mb);
    }
    batch.failures = 0;
  } catch (err) {
    console.error(`[eclipse] music files: couldn’t look up “${it.title}” (${err.message})`);
    batch.failures++;
    choices = [musicFiles.asNamed(it)];
    failed = true;
  }
  if (turn !== it.turn) return; // renamed meanwhile: that lookup answers instead
  // A song whose release is already in the library isn't offered again as unreleased.
  choices = choices.filter((c) => {
    if (c.role !== 'unreleased' || choices.length === 1) return true;
    const mine = store.find(c);
    return !mine || isUnreleased(mine);
  });
  Object.assign(it, { choices, failed, status: 'done' });
  sendFileItem(batch, it);
}

async function runFileBatch(batch) {
  // Covers first: they're quick, and the list looks right while the lookups go on.
  for (const it of batch.items.values()) {
    if (batch.cancelled) return;
    if (!it.artFile) continue;
    it.thumb = await fileArt(it.artFile, FILE_THUMB_SIDE, 82);
    if (it.thumb) sendFileItem(batch, it);
  }
  for (const it of batch.items.values()) {
    if (batch.cancelled) return;
    if (!it.turn) await lookUpFileItem(batch, it);
  }
}

async function openFiles(paths) {
  const chosen = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).slice(0, 2000);
  const { files: found, capped, other } = await musicFiles.collect(chosen);
  if (!found.length) {
    return { ok: false, error: other ? 'Those aren’t music files. Eclipse reads MP3, FLAC, M4A, Ogg, Opus, WAV, AIFF and WMA.' : 'There are no music files there.' };
  }
  const tracks = new Array(found.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < found.length) { const i = next++; tracks[i] = await musicFiles.describe(found[i]); }
  }));
  if (fileBatch) fileBatch.cancelled = true;
  const batch = { id: `b${++fileBatchSeq}`, cancelled: false, failures: 0, items: new Map() };
  musicFiles.group(tracks).forEach((it, i) => batch.items.set(`f${i}`, { ...it, id: `f${i}`, status: 'looking', choices: [], thumb: '', failed: false, turn: 0 }));
  fileBatch = batch;
  runFileBatch(batch).catch((err) => console.error(`[eclipse] music files: ${err.message}`));
  return { ok: true, batch: batch.id, files: found.length, capped, items: [...batch.items.values()].map(fileItemForWindow) };
}

/** Add one item as the chosen thing. Returns { id, existing } or null. */
async function addFileItem(it, c) {
  const cover = async () => {
    const art = await fileArt(it.artFile, FILE_COVER_SIDE, 90);
    try { return art ? covers.saveLocal(coversDir, art) : ''; } catch { return ''; }
  };
  // Never out: an unreleased single, known by the names a player will read from the file.
  if (c.role === 'unreleased') {
    const res = store.addUnreleased({ title: c.title, artist: c.artist, heard: it.heard }, 'files');
    if (res && !res.existing) { const url = await cover(); if (url) store.setCustomCover(res.id, url, true); }
    // The file is where the single plays from.
    const single = res && store.data.albums[res.id];
    if (single && single.tracks[0] && !store.sourceOf(single, single.tracks[0])) store.setFiles(res.id, [{ title: single.tracks[0].title, file: it.files[0] }]);
    return res;
  }
  // An album MusicBrainz doesn't list: as the files name it, with them as its track list.
  if (c.role === 'files') {
    const before = store.find({ artist: c.artist, title: c.title });
    const id = store.add({ title: c.title, artist: c.artist, year: c.year, type: c.type }, 'files');
    if (id && !before) {
      store.editTracks(id, it.tracks);
      const url = await cover();
      if (url) store.setCustomCover(id, url);
    }
    if (id) store.setFiles(id, it.tracks.map((t, i) => ({ title: t.title, file: it.files[i] })));
    return id ? { id, existing: Boolean(before) } : null;
  }
  const before = store.find(c);
  const id = store.add(c, 'files');
  // The release's track list comes from MusicBrainz; the files are remembered by the songs their tags name.
  if (id) store.setFiles(id, it.tracks.map((t, i) => ({ title: t.title, file: it.files[i] })));
  return id ? { id, existing: Boolean(before) } : null;
}

// ---------------------------------------------------------------------------
// Genre tagging: albums without genres are matched on MusicBrainz in the
// background, one request per second.
// ---------------------------------------------------------------------------
let enrichRunning = false;
let enrichRetry = null;

function enrichStatus() {
  return { pending: store.pendingCount(), running: enrichRunning, covers: store.coverPendingCount(coverProvider()), tracks: store.tracksPendingCount() };
}

function sendEnrich() {
  send('enrich:status', enrichStatus());
}

async function runEnrichment() {
  if (enrichRunning) return;
  enrichRunning = true;
  clearTimeout(enrichRetry);
  try {
    for (;;) {
      const target = store.nextPending();
      if (!target) break;
      sendEnrich();
      // An unreleased single isn't on MusicBrainz, but its artist usually is.
      if (target.kind === 'album' && (isUnreleased(target.album) || isCustom(target.album))) {
        try {
          // An album you created is never matched to a release: it would be taken for the album it's an edition of.
          const various = /^various(\s+artists)?$/i.test(target.album.artist.trim());
          store.applyArtistGenres(target.id, various ? [] : await mb.artistGenres(target.album.artist));
        } catch (err) {
          console.error(`[eclipse] genre tagging paused: ${err.message}`);
          enrichRetry = setTimeout(runEnrichment, 60_000);
          break;
        }
        continue;
      }
      const known = store.known(target.album.key);
      if (known) {
        const image = typeof known.autoImage === 'string' ? known.autoImage : known.image;
        store.applyEnrichment(target, { mbid: known.mbid, year: known.year, image, genres: known.genres });
        continue;
      }
      let found;
      try {
        found = target.album.mbid
          ? await mb.lookupAlbum(target.album.mbid)
          : await mb.findAlbum(target.album.artist, target.album.title);
      } catch (err) {
        console.error(`[eclipse] genre tagging paused: ${err.message}`);
        enrichRetry = setTimeout(runEnrichment, 60_000);
        break;
      }
      // An album from your files that MusicBrainz doesn't list: its artist's genres, as for an unreleased single.
      if (!found && target.kind === 'album' && target.album.source === 'files') {
        let genres = [];
        try { genres = await mb.artistGenres(target.album.artist); } catch { /* it goes without genres */ }
        store.applyArtistGenres(target.id, genres);
        continue;
      }
      store.applyEnrichment(target, found);
    }
  } finally {
    enrichRunning = false;
    sendEnrich();
  }
}

// ---------------------------------------------------------------------------
// Automatic covers: each album's cover is looked up on the default provider
// (then the others) in the background. Covers you picked are left alone.
// ---------------------------------------------------------------------------
let coverRunning = false;
let coverRetry = null;

const coverProvider = () => prefs.get('covers').provider;

async function runCovers() {
  if (coverRunning) return;
  coverRunning = true;
  clearTimeout(coverRetry);
  coverRetry = null;
  try {
    for (;;) {
      const provider = coverProvider();
      const album = store.nextCoverPending(provider);
      if (!album) break;
      sendEnrich();
      let found;
      try {
        found = await covers.autoCover(album, provider);
      } catch (err) {
        console.error(`[eclipse] cover lookup paused: ${err.message}`);
        coverRetry = setTimeout(runCovers, 60_000);
        break;
      }
      store.setAutoCover(album.id, found, provider);
    }
  } finally {
    coverRunning = false;
    sendEnrich();
  }
}

// ---------------------------------------------------------------------------
// Track lists: each matched album's original edition is fetched from
// MusicBrainz in the background, after its genres.
// ---------------------------------------------------------------------------
let tracksRunning = false;
let tracksRetry = null;
const tracksAsked = new Set(); // albums whose list is being fetched ahead of the queue

async function runTracks() {
  if (tracksRunning) return;
  tracksRunning = true;
  clearTimeout(tracksRetry);
  tracksRetry = null;
  try {
    for (;;) {
      const album = store.nextTracksPending();
      if (!album) break;
      sendEnrich();
      let list;
      try {
        list = await mb.trackList(album.mbid);
      } catch (err) {
        console.error(`[eclipse] track lists paused: ${err.message}`);
        tracksRetry = setTimeout(runTracks, 60_000);
        break;
      }
      store.setTracks(album.id, list ? list.tracks : null);
    }
  } finally {
    tracksRunning = false;
    sendEnrich();
  }
}

/** Fetch one album's track list now (its panel is open), ahead of the background queue. */
async function fetchTracksNow(album) {
  if (!album.mbid || album.trackState !== 'pending' || album.enrich === 'pending' || tracksAsked.has(album.id)) return;
  tracksAsked.add(album.id);
  try {
    const list = await mb.trackList(album.mbid, true);
    if (store.data.albums[album.id] && album.trackState === 'pending') store.setTracks(album.id, list ? list.tracks : null);
  } catch (err) {
    console.error(`[eclipse] couldn’t fetch the track list of ${album.title}: ${err.message}`);
  } finally {
    tracksAsked.delete(album.id);
  }
}

// ---------------------------------------------------------------------------
// Listening history (the play log and imported Spotify and Apple Music history) and Wrapped.
// ---------------------------------------------------------------------------
function listeningInfo() {
  return { ...plays.status(), dir: app.getPath('userData'), spotify: spotifySync.info(), remind: prefs.get('listening').remind, reminder: reminderInfo() };
}

let listeningTimer = null;
function sendListening() {
  clearTimeout(listeningTimer);
  listeningTimer = setTimeout(() => send('listening:changed', listeningInfo()), 400);
}
function listeningChanged() {
  wrapped.touch();
  sendListening();
}

// Spotify sync: your own Spotify app's Client ID, saved in the app, then config.local.json.
function spotifyClientId() {
  return (prefs && prefs.get('spotify').clientId) || loadConfig().config.spotify.clientId;
}

// The November reminder: Wrapped comes out on December 1, and the Spotify and
// Apple Music exports take days to arrive, so ask for them in November. Only
// services you seem to use are named (both when there's no sign of either),
// and one whose import already reaches November is left out.
const REMIND_SERVICES = ['Spotify', 'Apple Music'];
function reminderInfo(now = new Date()) {
  const p = prefs.get('listening');
  const year = now.getFullYear();
  if (now.getMonth() !== 10 || !p.remind || p.reminderHidden === year) return null;
  const used = new Set([...plays.live, ...plays.imported, ...plays.synced].map((x) => x.app));
  let services = REMIND_SERVICES.filter((s) => used.has(s));
  if (!services.length) services = REMIND_SERVICES.slice();
  const november = new Date(year, 10, 1).getTime();
  services = services.filter((s) => !(plays.ranges[s] || []).some(([, to]) => to >= november));
  return services.length ? { year, services } : null;
}

// A Wrapped slide as a 1080 × 1920 image: the slide is laid out in a hidden
// window at three times the story's size and photographed.
const CARD = { width: 1080, height: 1920 };
const cardWaiters = new Map();
let cardQueue = Promise.resolve();

function captureCard(year, scene) {
  const job = cardQueue.then(() => shootCard(year, scene));
  cardQueue = job.catch(() => {});
  return job;
}

async function shootCard(year, scene) {
  const card = new BrowserWindow({
    show: false, frame: false, useContentSize: true, enableLargerThanScreen: true, ...CARD,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false,
      offscreen: true, backgroundThrottling: false,
    },
  });
  const id = card.webContents.id;
  try {
    card.setContentSize(CARD.width, CARD.height);
    card.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    card.webContents.on('will-navigate', (e) => e.preventDefault());
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The slide took too long to draw.')), 30_000);
      cardWaiters.set(id, (ok) => { clearTimeout(timer); if (ok) resolve(); else reject(new Error('That slide isn’t in this Wrapped.')); });
    });
    await card.loadFile(path.join(__dirname, '..', 'renderer', 'wrapped-card.html'), { query: { year: String(year), scene: String(scene) } });
    await ready;
    await new Promise((r) => setTimeout(r, 250)); // a few frames, so the haze and the last images are painted
    let img = await card.webContents.capturePage();
    const size = img.getSize();
    if (size.width >= CARD.width && size.height >= CARD.height && size.width <= CARD.width + 2) img = img.crop({ x: 0, y: 0, ...CARD });
    else img = img.resize({ ...CARD, quality: 'best' });
    return { ok: true, dataUrl: `data:image/png;base64,${img.toPNG().toString('base64')}` };
  } finally {
    cardWaiters.delete(id);
    if (!card.isDestroyed()) card.destroy();
  }
}

// Saved cover files no album uses any more are deleted a moment after a change.
let sweepTimer = null;
function sweepCovers() {
  clearTimeout(sweepTimer);
  sweepTimer = setTimeout(() => covers.sweep(coversDir, store.localCoversInUse()), 2000);
}

// ---------------------------------------------------------------------------
// Imports are parsed first and previewed; nothing changes until committed.
// ---------------------------------------------------------------------------
const pendingImports = new Map();
let importSeq = 0;

function preview(parsed) {
  const token = `imp${++importSeq}`;
  pendingImports.set(token, parsed);
  const { albums } = parsed;
  return {
    ok: true,
    token,
    format: parsed.format,
    name: parsed.name,
    total: albums.length,
    rated: albums.filter((a) => Number(a.rating) > 0).length,
    withPlays: albums.filter((a) => Number(a.plays) > 0).length,
    sample: albums.slice(0, 6).map((a) => ({ title: String(a.title), artist: String(a.artist), rating: a.rating || null, plays: a.plays || 0 })),
  };
}

function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, async (_e, ...args) => {
    try { return await fn(...args); } catch (err) {
      console.error(`[eclipse] ${channel}: ${err.message}`);
      return { ok: false, error: err.message };
    }
  });

  handle('library:get', () => store.snapshot());
  store.on('change', () => {
    send('library:changed', store.snapshot());
    // A song added (or removed) while it plays changes what the player's state means.
    // Something Eclipse was playing itself may be gone from the library.
    if (internal && !store.data.albums[internal.albumId || internal.singleId]) { internal = null; send('playback:command', { action: 'stop' }); pushNow(); }
    if (!internal && claimOf(nowState()) !== sentClaim) { const s = nowState(); send('media:state', mediaForWindow(s)); plays.observe(s); }
    updatePresence();
    if (!enrichRunning && store.pendingCount()) runEnrichment();
    if (!coverRunning && !coverRetry && store.coverPendingCount(coverProvider())) runCovers();
    if (!tracksRunning && !tracksRetry && store.tracksPendingCount()) runTracks();
    wrapped.touch();
  });

  handle('albums:search', async (query, kind) => {
    try {
      return { ok: true, results: await mb.searchAlbums(query, ['album', 'single', 'all'].includes(kind) ? kind : 'album') };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  handle('albums:from-link', (text) => links.resolve(String(text || '').slice(0, 2000), { spotify: spotifySync }));
  handle('albums:add', (album) => ({ ok: true, id: store.add(album || {}, 'search') }));
  // An unreleased single, from what's playing or a SoundCloud or YouTube link:
  // { title, artist, image, link, heard (the player's names for it), art (the
  // player's picture, a data: URL) }.
  handle('albums:add-unreleased', (raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const res = store.addUnreleased(r, r.heard ? 'now-playing' : 'link');
    if (!res) return { ok: false, error: 'An unreleased single needs an artist and a title.' };
    if (!res.existing && typeof r.art === 'string' && r.art && !store.data.albums[res.id].image) {
      try { store.setCustomCover(res.id, covers.saveLocal(coversDir, r.art), true); } catch { /* it goes without a cover */ }
    }
    return { ok: true, ...res };
  });
  // The artist and song a player's or a page's title most likely names.
  handle('albums:guess-song', (title, artist, tagged) => links.guessSong(String(title || '').slice(0, 500), String(artist || '').slice(0, 300), Boolean(tagged)));
  // An unreleased single that came out: its single and the album it's on, as MusicBrainz lists them now.
  handle('albums:find-release', async (id) => {
    const a = store.data.albums[String(id)];
    if (isUnreleasedAlbum(a)) {
      try {
        const n = a.tracks.length;
        const kind = /^ep\b/i.test(a.type) ? 'ep' : n && n <= 3 ? 'single' : 'album';
        return { ok: true, single: null, album: await mb.findAlbum(a.artist, a.title, true, kind) };
      } catch (err) {
        return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
      }
    }
    if (!a || !isUnreleased(a)) return { ok: false, error: 'That isn’t an unreleased single.' };
    try {
      const found = await mb.findSong(a.artist, a.title);
      return { ok: true, single: found.single, album: found.album };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  // Make it that release, or with none just stop marking it unreleased.
  handle('albums:release', (id, found) => {
    const now = store.release(String(id), found && typeof found === 'object' ? found : null);
    sweepCovers();
    return now ? { ok: true, id: now } : { ok: false, error: 'That isn’t marked unreleased.' };
  });
  // Music files: choose them (or a folder) in a dialog, or hand over dropped paths.
  handle('files:choose', async (kind) => {
    const pick = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: 'Add a folder of music', properties: ['openDirectory', 'multiSelections'] }
      : {
        title: 'Add music files',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Music files', extensions: musicFiles.EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
      });
    if (pick.canceled || !pick.filePaths.length) return { ok: false, cancelled: true };
    return openFiles(pick.filePaths);
  });
  handle('files:open', (paths) => openFiles(paths));
  // New names for an item ({ title, artist }): looked up again under them.
  handle('files:rename', async (batchId, itemId, names) => {
    const it = fileBatch && fileBatch.id === String(batchId) ? fileBatch.items.get(String(itemId)) : null;
    if (!it) return { ok: false, error: 'Those files are no longer open. Choose them again.' };
    it.title = fileText(names && names.title);
    it.artist = fileText(names && names.artist);
    if (it.kind === 'song') it.tracks = [{ title: it.title, ms: it.tracks[0].ms }];
    fileBatch.failures = 0;
    await lookUpFileItem(fileBatch, it);
    return { ok: true, item: fileItemForWindow(it) };
  });
  // Add the chosen items: [{ id, pick }], `pick` an index into the item's choices.
  handle('files:add', async (batchId, picks) => {
    const batch = fileBatch && fileBatch.id === String(batchId) ? fileBatch : null;
    if (!batch) return { ok: false, error: 'Those files are no longer open. Choose them again.' };
    const ids = [];
    let added = 0;
    for (const p of Array.isArray(picks) ? picks : []) {
      const it = batch.items.get(String(p && p.id));
      const c = it && it.status === 'done' ? it.choices[Number(p.pick) || 0] : null;
      if (!c || !c.title || !c.artist) continue;
      const res = await addFileItem(it, c);
      if (!res || !res.id) continue;
      if (!ids.includes(res.id)) ids.push(res.id);
      if (!res.existing) added++;
    }
    batch.cancelled = true;
    fileBatch = null;
    return { ok: true, ids, added };
  });
  handle('files:close', (batchId) => {
    if (fileBatch && fileBatch.id === String(batchId)) { fileBatch.cancelled = true; fileBatch = null; }
    return { ok: true };
  });
  // Albums you create yourself. `cover` is { dataUrl } (an image from this
  // computer), { url } (an https link) or { from } (a library album whose cover to start with).
  const setCreatedCover = async (id, cover) => {
    const c = cover && typeof cover === 'object' ? cover : {};
    if (typeof c.dataUrl === 'string' && c.dataUrl) { store.setCustomCover(id, covers.saveLocal(coversDir, c.dataUrl)); return; }
    const from = c.from ? store.data.albums[String(c.from)] : null;
    const url = typeof c.url === 'string' && c.url ? c.url : from ? from.image : '';
    if (!url) return;
    // A cover saved on this computer is shared as it is; a link is the album's starting cover.
    if (covers.isLocal(url)) { if (from) store.setCustomCover(id, url); return; }
    if (from) { store.setStartCover(id, url); return; }
    const res = await share.fetchImage(url);
    if (res.ok) store.setCustomCover(id, new URL(String(url)).toString());
  };
  const createdTracks = (list) => (Array.isArray(list) ? list : []).slice(0, 400).map((t) => ({
    title: fileText(t && t.title), ms: Number(t && t.ms) || 0, artist: fileText(t && t.artist), from: fileText(t && t.from),
  }));
  handle('created:create', async (raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const blended = store.blendGenres(r.sources);
    const res = store.createAlbum({ title: r.title, artist: r.artist, year: r.year, type: r.type, tracks: createdTracks(r.tracks), genres: blended.length ? blended : r.genres });
    if (res.error) return { ok: false, error: res.error };
    if (!res.existing) { try { await setCreatedCover(res.id, r.cover); } catch { /* it goes without a cover */ } }
    attachRecentFiles(res.id);
    return { ok: true, ...res };
  });
  handle('created:update', async (id, raw) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    const res = store.updateAlbum(String(id), { title: r.title, artist: r.artist, year: r.year, type: r.type, tracks: Array.isArray(r.tracks) ? createdTracks(r.tracks) : null });
    if (res.error) return { ok: false, error: res.error };
    attachRecentFiles(res.id);
    if (r.cover) { try { await setCreatedCover(res.id, r.cover); sweepCovers(); } catch (err) { return { ok: true, id: res.id, note: `The cover couldn’t be saved (${err.message}).` }; } }
    return { ok: true, id: res.id };
  });
  // Released songs by name, to put on an album you're creating.
  handle('created:songs', async (query) => {
    try {
      return { ok: true, results: await mb.searchSongs(String(query || '').slice(0, 200)) };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  // An album's details and track list, to start from: one in the library ({ id }) or on MusicBrainz ({ mbid }).
  handle('created:album', async (ref) => {
    const r = ref && typeof ref === 'object' ? ref : {};
    const mine = r.id ? store.data.albums[String(r.id)] : null;
    const mbid = mine ? mine.mbid : /^[0-9a-f-]{36}$/i.test(r.mbid || '') ? String(r.mbid) : '';
    if (!mine && !mbid) return { ok: false, error: 'That album can’t be read.' };
    let tracks = mine && mine.tracks.length ? mine.tracks : null;
    if (!tracks && mbid) {
      try {
        const list = await mb.trackList(mbid, true);
        tracks = list ? list.tracks : [];
        if (mine && mine.trackState === 'pending' && store.data.albums[mine.id]) store.setTracks(mine.id, tracks.length ? tracks : null);
      } catch (err) {
        return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t fetch its track list (${err.message}).` };
      }
    }
    return { ok: true, id: mine ? mine.id : '', tracks: (tracks || []).map((t) => ({ title: t.title, ms: t.ms || 0, artist: t.artist || '' })) };
  });
  // Music files as tracks: their tags in album order, and the first cover among them.
  const filesAsTracks = async (paths) => {
    const chosen = (Array.isArray(paths) ? paths : []).filter((p) => typeof p === 'string' && p).slice(0, 2000);
    const { files: found, other } = await musicFiles.collect(chosen);
    if (!found.length) return { ok: false, error: other ? 'Those aren’t music files. Eclipse reads MP3, FLAC, M4A, Ogg, Opus, WAV, AIFF and WMA.' : 'There are no music files there.' };
    const list = found.slice(0, 400);
    const tracks = new Array(list.length);
    let next = 0;
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < list.length) { const i = next++; tracks[i] = await musicFiles.describe(list[i]); }
    }));
    // In album order when the files say so; otherwise as they were found (by name).
    const numbered = tracks.every((t) => t.track > 0);
    const sorted = numbered ? [...tracks].sort((a, b) => (a.disc || 1) - (b.disc || 1) || a.track - b.track) : tracks;
    const most = (key) => { const n = new Map(); for (const t of sorted) if (t[key]) n.set(t[key], (n.get(t[key]) || 0) + 1); return ([...n].sort((a, b) => b[1] - a[1])[0] || [''])[0]; };
    const withArt = sorted.find((t) => t.hasArt);
    rememberFileTracks(sorted);
    return {
      ok: true, capped: found.length > list.length,
      album: most('album'), artist: most('albumArtist') || most('artist'), year: most('year') || null,
      art: withArt ? await fileArt(withArt.file, FILE_COVER_SIDE, 90) : '',
      tracks: sorted.map((t) => ({ title: t.title, artist: t.artist || '', ms: t.ms || 0 })),
    };
  };
  handle('created:files', async (kind) => {
    const pick = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: 'Add a folder’s songs', properties: ['openDirectory'] }
      : { title: 'Add songs from music files', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Music files', extensions: musicFiles.EXTENSIONS }, { name: 'All files', extensions: ['*'] }] });
    if (pick.canceled || !pick.filePaths.length) return { ok: false, cancelled: true };
    return filesAsTracks(pick.filePaths);
  });
  handle('created:files-open', (paths) => filesAsTracks(paths));
  handle('albums:rate', (id, rating) => ({ ok: store.rate(String(id), rating) }));
  handle('albums:review', (id, text) => ({ ok: store.review(String(id), text) }));
  handle('albums:genres', (id, names) => ({ ok: store.setGenres(String(id), Array.isArray(names) ? names : []) }));
  handle('albums:tracks', (id, tracks) => ({ ok: store.editTracks(String(id), tracks) }));
  handle('albums:rate-track', (id, title, rating) => ({ ok: store.rateTrack(String(id), String(title || ''), rating) }));
  handle('albums:reset-tracks', (id) => ({ ok: store.resetTracks(String(id)) }));
  handle('albums:remove', (id) => {
    const ok = store.remove(String(id));
    sweepCovers();
    return { ok };
  });
  handle('albums:retag', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    a.enrich = 'pending';
    if (!a.tracksEdited) a.trackState = 'pending'; // fetch the track list again too, unless it's your own
    a.genresEdited = false;
    a.autoFor = ''; // look the automatic cover up again once matched
    store.changed();
    return { ok: true };
  });
  handle('albums:from-playing', async (track) => {
    const artist = String((track && track.artist) || '').trim();
    const title = String((track && track.album) || '').trim();
    if (!artist || !title) return { ok: false, error: 'The current track has no album name.' };
    const created = store.claimCreated({ track: String((track && track.track) || title), artist, album: title });
    if (created) return { ok: true, id: created.album.id };
    const existing = store.find({ artist, title });
    if (existing) return { ok: true, id: existing.id };
    const found = await mb.findAlbum(artist, title, true);
    return { ok: true, id: store.add(found ? { ...found, enriched: true } : { artist, title }, 'now-playing') };
  });

  // What Home is built from besides the library: how often each album has been
  // played, the albums you've played that aren't in the library, and the last play.
  handle('listening:home', () => {
    const all = plays.all();
    const resolver = new Resolver(Object.values(store.data.albums), all);
    const lib = {};            // album id -> [plays, last played]
    const outside = new Map(); // key -> { artist, title, plays, last }
    let last = null;
    for (const p of all) {
      const hit = resolver.resolve(p);
      if (hit.lib) {
        const e = lib[hit.lib.id] || (lib[hit.lib.id] = [0, 0]);
        e[0]++; e[1] = p.t;
      } else {
        // (Below: a song that's also on an album you created counts for that album too.)
        const e = outside.get(hit.key) || { artist: hit.artist, title: hit.title, plays: 0, last: 0 };
        e.plays++; e.last = p.t;
        outside.set(hit.key, e);
      }
      for (const a of resolver.also(p, hit)) {
        const e = lib[a.id] || (lib[a.id] = [0, 0]);
        e[0]++; e[1] = p.t;
      }
      last = { track: p.track, artist: p.artist, album: p.album, t: p.t, id: hit.lib ? hit.lib.id : null };
    }
    // Two plays or more: one play of an album is usually a single song from a playlist.
    const strangers = [...outside.values()].filter((e) => e.plays >= 2).sort((a, b) => b.last - a.last);
    return { ok: true, lib, strangers: strangers.slice(0, 40), strangerCount: strangers.length, last };
  });

  // An album's plays per track, for its panel. Also hurries its track list along.
  handle('albums:listening', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    fetchTracksNow(a);
    return { ok: true, ...albumPlays(a, plays.all(), Object.values(store.data.albums)) };
  });

  handle('covers:search', async (provider, album, query) => {
    if (!covers.PROVIDERS[provider]) return { ok: false, error: 'Unknown cover source' };
    const a = album && typeof album === 'object' ? album : {};
    const info = { artist: String(a.artist || ''), title: String(a.title || ''), mbid: /^[0-9a-f-]{36}$/i.test(a.mbid || '') ? String(a.mbid) : '' };
    try {
      return { ok: true, ...(await covers.search(provider, info, String(query || ''))) };
    } catch (err) {
      const name = covers.PROVIDERS[provider];
      return { ok: false, error: err.name === 'TimeoutError' ? `${name} didn’t respond in time.` : `Couldn’t search ${name} (${err.message}).` };
    }
  });
  handle('covers:set-url', async (id, url) => {
    if (!store.data.albums[String(id)]) return { ok: false, error: 'That album isn’t in your library' };
    // Check it really is an image Eclipse can show before using it.
    const res = await share.fetchImage(url);
    if (!res.ok) return { ok: false, error: `That link didn’t give an image (${res.error}).` };
    const clean = new URL(String(url)).toString();
    store.setCustomCover(String(id), clean);
    sweepCovers();
    return { ok: true, image: clean };
  });
  handle('covers:set-file', (id, dataUrl) => {
    if (!store.data.albums[String(id)]) return { ok: false, error: 'That album isn’t in your library' };
    const url = covers.saveLocal(coversDir, dataUrl);
    store.setCustomCover(String(id), url);
    sweepCovers();
    return { ok: true, image: url };
  });
  handle('covers:reset', (id) => {
    const ok = store.resetCover(String(id));
    sweepCovers();
    return { ok };
  });
  handle('covers:prefs', () => ({ provider: coverProvider(), providers: covers.PROVIDERS }));
  handle('covers:provider', (provider) => {
    if (!covers.PROVIDERS[provider]) return { ok: false, error: 'Unknown cover source' };
    prefs.set('covers', { provider });
    runCovers();
    sendEnrich();
    return { ok: true, provider, providers: covers.PROVIDERS };
  });

  handle('import:file', async (hint) => {
    const pick = await dialog.showOpenDialog(win, {
      title: hint === 'apple' ? 'Import Apple Music library or play activity' : 'Import taste profile',
      properties: ['openFile'],
      filters: [
        { name: 'Taste data', extensions: ['json', 'csv', 'txt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false, canceled: true };
    return preview(parseFile(pick.filePaths[0], hint === 'aoty' ? 'aoty' : ''));
  });
  handle('import:lastfm', async (username) => {
    const { config, error } = loadConfig();
    if (error) return { ok: false, error };
    const { albums, username: user } = await getTopAlbums(config.lastfm.apiKey, username);
    if (!albums.length) return { ok: false, error: `${user} has no albums with 3 or more plays yet.` };
    return preview({ format: 'Last.fm', name: user, albums });
  });
  handle('import:commit', (token, mode, name) => {
    const parsed = pendingImports.get(String(token));
    if (!parsed) return { ok: false, error: 'This import expired. Choose the file again.' };
    pendingImports.delete(String(token));
    if (mode === 'profile') {
      const { id, count } = store.addProfile(name || parsed.name, parsed.format, parsed.albums);
      return { ok: true, mode, id, count };
    }
    return { ok: true, mode, ...store.merge(parsed.albums, parsed.format) };
  });
  handle('import:cancel', (token) => { pendingImports.delete(String(token)); return { ok: true }; });
  handle('profiles:remove', (id) => ({ ok: store.removeProfile(String(id)) }));
  handle('export:profile', async (name) => {
    const res = await dialog.showSaveDialog(win, {
      title: 'Export taste profile',
      defaultPath: `${String(name || 'my-taste').replace(/[^\w\- ]+/g, '').trim() || 'my-taste'}.eclipse.json`,
      filters: [{ name: 'Eclipse profile', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, JSON.stringify(store.exportProfile(name), null, 2));
    return { ok: true, path: res.filePath };
  });
  handle('settings:get', () => {
    const { config } = loadConfig();
    return { lastfmReady: Boolean(config.lastfm.apiKey), lastfmUser: config.lastfm.username, dataFile: store.file, configFile: configPath(), shortcuts: shortcutStatus };
  });
  handle('enrich:get', () => enrichStatus());

  handle('listening:get', () => listeningInfo());
  handle('listening:log', (on) => {
    const p = prefs.set('listening', { log: Boolean(on) });
    if (!p.log) plays.finish(); // keep the play in progress up to now
    plays.setEnabled(p.log);
    return listeningInfo();
  });
  handle('listening:clear-log', () => { plays.clearLive(); return listeningInfo(); });
  handle('listening:clear-import', (source) => { plays.clearImported(String(source || '')); return listeningInfo(); });
  handle('listening:import', async (source) => {
    const isApple = source === 'apple';
    const pick = await dialog.showOpenDialog(win, {
      title: isApple ? 'Import Apple Music play activity' : 'Import Spotify extended streaming history',
      properties: ['openFile', 'multiSelections'],
      filters: isApple
        ? [{ name: 'Apple Music history and library', extensions: ['csv', 'json'] }]
        : [{ name: 'Spotify streaming history', extensions: ['json'] }],
    });
    if (pick.canceled || !pick.filePaths.length) return { ok: false, canceled: true };
    return { ok: true, ...plays.importFiles(pick.filePaths), info: listeningInfo() };
  });
  plays.on('change', listeningChanged);
  handle('listening:remind', (on) => { prefs.set('listening', { remind: Boolean(on) }); sendListening(); return listeningInfo(); });
  handle('listening:hide-reminder', () => { prefs.set('listening', { reminderHidden: new Date().getFullYear() }); sendListening(); return listeningInfo(); });

  // Spotify sync
  handle('spotify:client-id', (value) => {
    const id = String(value || '').replace(/\s+/g, '');
    if (id && !SPOTIFY_ID_PATTERN.test(id)) {
      return { ok: false, error: 'That isn’t a Client ID. It’s the 32 letters and numbers under Basic Information in your Spotify app’s settings.' };
    }
    const before = spotifyClientId();
    prefs.set('spotify', { clientId: id });
    // A different app can't use the old app's sign-in.
    if (spotifyClientId() !== before && spotifySync.connected()) spotifySync.disconnect();
    return { ok: true, info: listeningInfo() };
  });
  handle('spotify:connect', async () => {
    await spotifySync.connect();
    return { ok: true, info: listeningInfo() };
  });
  handle('spotify:disconnect', (removePlays) => {
    spotifySync.disconnect({ removePlays: Boolean(removePlays) });
    return { ok: true, info: listeningInfo() };
  });
  handle('spotify:sync', async () => {
    const res = await spotifySync.syncNow();
    return { ok: true, added: res.added, info: listeningInfo() };
  });
  spotifySync.on('status', sendListening);

  handle('wrapped:status', () => wrapped.status());
  handle('wrapped:get', async (year) => {
    const data = await wrapped.get(Number(year));
    return data ? { ok: true, data } : { ok: false, error: 'That Wrapped isn’t out yet.' };
  });
  handle('wrapped:seen', (year) => { wrapped.setSeen(Number(year)); return wrapped.status(); });
  handle('wrapped:hide', (year, hidden) => { wrapped.setHidden(Number(year), hidden); return wrapped.status(); });
  // Rate an album from a slide. One that isn't in the library yet is added first.
  handle('wrapped:rate', async (album, stars) => {
    const a = album && typeof album === 'object' ? album : {};
    const rating = Math.min(5, Math.max(1, Math.round(Number(stars) || 0))) * 2;
    let id = store.data.albums[String(a.id)] ? String(a.id) : null;
    if (!id) {
      const artist = String(a.artist || '').trim();
      const title = String(a.title || '').trim();
      if (!artist || !title) return { ok: false, error: 'That album can’t be added.' };
      const existing = store.find({ artist, title });
      if (existing) id = existing.id;
      else {
        let found = null;
        try { found = await mb.findAlbum(artist, title, true); } catch { /* offline: add it as it is */ }
        id = store.add(found ? { ...found, enriched: true } : { artist, title }, 'wrapped');
      }
    }
    return { ok: Boolean(id) && store.rate(id, rating), id };
  });
  // The song a slide plays, as a 30-second preview. `ahead` gets one ready
  // before its slide: 'find' looks it up, 'fetch' downloads it too. A track
  // that neither service has falls back to another track of the same album,
  // one no other slide plays.
  handle('wrapped:song', async (year, scene, ahead) => {
    const all = wrapped.songs(Number(year));
    const want = all[String(scene || '')];
    if (!want) return { ok: false };
    const how = { warm: Boolean(ahead), findOnly: ahead === 'find' };
    let hit = await previews.get(want, how);
    if (!hit && want.track && !want.exact) {
      const taken = new Set(Object.values(all).filter((s) => s.track && nameKey(s.artist) === nameKey(want.artist)).map((s) => trackKey(s.track)));
      hit = await previews.get({ artist: want.artist, album: want.album }, { ...how, avoid: taken });
    }
    if (!hit) return { ok: false };
    return {
      ok: true, title: hit.title, artist: hit.artist, album: hit.album, source: hit.source,
      data: ahead ? null : hit.data,
      quiet: Boolean(process.env.ECLIPSE_CAPTURE), // the development check plays too softly to hear
    };
  });
  // While the story plays its songs, whatever was playing waits. Only an app
  // that Eclipse paused is started again, and only if it is still paused.
  handle('wrapped:player', async (pause) => {
    if (process.env.ECLIPSE_CAPTURE) return false; // the development check leaves the player alone
    if (pause) {
      if (!pausedApp && internal && internal.playing) { send('playback:command', { action: 'pause' }); pausedApp = INTERNAL_PAUSED; return true; }
      const s = media.state;
      if (pausedApp || s.status !== 'active' || !s.playing || !s.appId) return Boolean(pausedApp);
      if (await media.setPlaying(s.appId, false)) pausedApp = s.appId;
      return Boolean(pausedApp);
    }
    const app = pausedApp;
    pausedApp = '';
    if (!app) return false;
    const s = nowState();
    if (s.status === 'active' && s.playing) return false; // something is playing again already
    if (app === INTERNAL_PAUSED) { if (internal) send('playback:command', { action: 'play' }); return Boolean(internal); }
    return media.setPlaying(app, true);
  });
  handle('wrapped:capture', (year, scene) => captureCard(Number(year), String(scene || '')));
  // The slide window says it has drawn (or that it has no such slide).
  ipcMain.handle('wrapped:card-ready', (e, ok) => {
    const done = cardWaiters.get(e.sender.id);
    if (done) done(Boolean(ok));
    return true;
  });
  // The story fills the window, so the native window buttons sit on the haze:
  // while it is open they take the haze's night color instead of the app's own.
  handle('wrapped:chrome', (open) => {
    if (!win || win.isDestroyed()) return false;
    try {
      win.setTitleBarOverlay(open
        ? { color: '#07060d', symbolColor: '#f5f2ff', height: 40 }
        : { color: '#0d0d0d', symbolColor: '#a6a6a6', height: 40 });
    } catch (err) {
      console.error('[eclipse] title bar overlay:', err.message);
    }
    return true;
  });
  wrapped.on('change', () => send('wrapped:changed', wrapped.status()));
  wrapped.on('progress', () => send('wrapped:changed', wrapped.status()));

  handle('media:get', () => ({
    state: internal || (media.hasPolled ? mediaForWindow(nowState()) : null),
    artwork: internal ? { trackKey: internal.trackKey, dataUrl: '' } : media.artwork,
  }));
  handle('media:command', (action) => mediaCommand(action));

  // Playing music from Eclipse. How a record plays, track by track: a file, an embedded page, or nothing Eclipse can play itself.
  handle('playback:resolve', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false, error: 'That isn’t in your library any more.' };
    const index = store.sourceIndex();
    const tracks = a.tracks.map((t, i) => {
      const base = { i, n: t.n, title: t.title, artist: t.artist || a.artist, ms: t.ms || 0, kind: '' };
      const src = store.sourceOf(a, t, index);
      if (!src) return base;
      if (src.kind === 'file') return { ...base, kind: 'file', url: `${playback.AUDIO_SCHEME}://track/${a.id}/${i}` };
      const e = playback.embedOf(src.link);
      return e ? { ...base, kind: e.service, src: e.src, link: src.link } : base;
    });
    return {
      ok: true, id: a.id, title: a.title, artist: a.artist, tracks,
      released: !(isUnreleased(a) || isUnreleasedAlbum(a)),
      provider: playback.PROVIDERS[playerPrefs().provider],
    };
  });
  // Music that's out opens in the service you chose: the album, or one song of it.
  handle('playback:open', async (id, track) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false, error: 'That isn’t in your library any more.' };
    const t = Number.isInteger(track) ? a.tracks[track] : null;
    const provider = playerPrefs().provider;
    const name = playback.PROVIDERS[provider];
    const found = await playback.target(provider, a, t ? { title: t.title, artist: t.artist || a.artist } : null, { spotify: spotifySync });
    // The development check finds the record but leaves the other app alone.
    if (process.env.ECLIPSE_CAPTURE) { console.log(`[eclipse] would open ${found.url} (${found.exact ? 'exact' : 'a search'})`); return { ok: true, provider: name, exact: found.exact }; }
    try {
      await shell.openExternal(found.url);
    } catch (err) {
      if (!found.web) return { ok: false, error: `Couldn’t open ${name} (${err.message})` };
      await shell.openExternal(found.web);
    }
    return { ok: true, provider: name, exact: found.exact };
  });
  handle('playback:report', (raw) => {
    const was = internal;
    internal = cleanInternal(raw);
    const changed = Boolean(internal) && (!was || was.trackKey !== internal.trackKey);
    if (changed) internalAt = Date.now();
    if (internal && internal.playing && !(was && was.playing)) quietOthers();
    pushNow();
    if (changed) send('media:artwork', { trackKey: internal.trackKey, dataUrl: '' });
    if (!internal && was) send('media:artwork', media.artwork);
    return { ok: true };
  });
  handle('playback:embed', (action, value) => embeds.command(String(action || ''), Number(value) || 0));
  const playbackInfo = () => ({ ok: true, ...playerPrefs(), providers: playback.PROVIDERS });
  handle('playback:prefs', () => playbackInfo());
  handle('playback:set-prefs', (changes) => {
    const c = changes && typeof changes === 'object' ? changes : {};
    const next = {};
    if (typeof c.provider === 'string' && playback.PROVIDERS[c.provider]) next.provider = c.provider;
    if (typeof c.volume === 'number' && Number.isFinite(c.volume)) next.volume = Math.min(1, Math.max(0, c.volume));
    prefs.set('player', next);
    return playbackInfo();
  });
  // Where a record plays from: music files for its songs, or a SoundCloud or YouTube page for an unreleased single.
  handle('playback:attach-files', async (id, kind) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false, error: 'That isn’t in your library any more.' };
    const one = a.tracks.length === 1;
    const pick = await dialog.showOpenDialog(win, {
      title: one ? `The file for ${a.title}` : `The files for ${a.title}`,
      properties: kind === 'folder' && !one ? ['openDirectory'] : one ? ['openFile'] : ['openFile', 'multiSelections'],
      filters: kind === 'folder' && !one ? undefined : [{ name: 'Music files', extensions: musicFiles.EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
    });
    if (pick.canceled || !pick.filePaths.length) return { ok: false, cancelled: true };
    return attachFiles(a, pick.filePaths);
  });
  handle('playback:attach-link', async (id, text) => {
    const a = store.data.albums[String(id)];
    if (!a || !isUnreleased(a)) return { ok: false, error: 'Only an unreleased single plays from a link.' };
    let link = links.parseLink(String(text || '').trim().slice(0, 2000));
    if (link && link.short) {
      try { link = links.parseLink((await fetch(link.short, { redirect: 'follow', signal: AbortSignal.timeout(15_000) })).url); } catch { link = null; }
    }
    const url = link && link.service === 'youtube' ? `https://www.youtube.com/watch?v=${link.id}` : link && link.service === 'soundcloud' ? link.id : '';
    if (!url || !store.setLink(a.id, url)) return { ok: false, error: 'Paste a link to the song on SoundCloud or YouTube.' };
    return { ok: true };
  });
  handle('playback:detach', (id, what) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    return { ok: what === 'link' ? store.setLink(a.id, '') : store.clearFiles(a.id) };
  });
  handle('spotify:open-search', (query) => openSearch(query));
  handle('share:image', (url) => {
    if (!covers.isLocal(url)) return share.fetchImage(url);
    const file = covers.readLocal(coversDir, url);
    return file ? { ok: true, dataUrl: `data:${file.type};base64,${file.data.toString('base64')}` } : { ok: false, error: 'Cover file missing' };
  });
  handle('share:save', (dataUrl, name) => share.savePng(win, dataUrl, name));
  const updates = eclipseShell && eclipseShell.updates;
  // `current` is the running version; `version` (when present) is the update's.
  const updateInfo = (status) => ({
    ...(status || (updates ? updates.status() : { state: 'off' })),
    current: eclipseShell ? eclipseShell.codeVersion : app.getVersion(),
    available: Boolean(updates),
  });
  handle('updates:get', () => updateInfo());
  handle('updates:check', async () => updateInfo(updates ? await updates.check() : null));
  handle('updates:restart', () => Boolean(updates && updates.restart()));
  if (updates) updates.onStatus((s) => send('updates:status', updateInfo(s)));

  handle('app:open-external', (url) => {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'https:') return false;
      shell.openExternal(u.toString());
      return true;
    } catch {
      return false;
    }
  });
  handle('discord:get', () => {
    presence.configure({ enabled: prefs.get('discord').enabled }); // picks up a newly added application ID
    return discordInfo();
  });
  handle('discord:set', (changes) => {
    const { clientId, ...rest } = changes && typeof changes === 'object' ? changes : {};
    const p = prefs.set('discord', rest);
    presence.configure({ enabled: p.enabled });
    updatePresence();
    return discordInfo();
  });
  // Your own Discord application ID, or '' to go back to Eclipse's.
  handle('discord:client-id', (value) => {
    const id = String(value || '').replace(/\s+/g, '');
    if (id && !CLIENT_ID_PATTERN.test(id)) {
      return { ok: false, error: 'That isn’t an application ID. It’s the long number under General Information in the Discord Developer Portal.' };
    }
    const before = discordApp().clientId;
    prefs.set('discord', { clientId: id });
    if (discordApp().clientId !== before) presence.restart();
    updatePresence();
    return { ok: true, ...discordInfo() };
  });
  handle('discord:view', (name, comparing) => {
    presenceView = { name: String(name || ''), comparing: Boolean(comparing) };
    updatePresence();
    return { ok: true };
  });
  presence.on('status', (s) => send('discord:status', s));
  media.on('state', (s) => {
    const was = lastOutside;
    lastOutside = s;
    if (internal) {
      // Another app started playing while Eclipse had something on: Eclipse gives way to it.
      const started = s.status === 'active' && s.playing && !isOwnSession(s) && (!(was.status === 'active' && was.playing) || was.trackKey !== s.trackKey);
      if (started && Date.now() - internalAt > 4000) send('playback:command', { action: 'yield' });
      return;
    }
    pushNow();
  });
  // Between changes, look again every few seconds so listening time adds up.
  // If the player couldn't be read lately, the time isn't counted.
  setInterval(() => {
    const fresh = Boolean(media.polledAt) && Date.now() - media.polledAt < 15_000;
    plays.observe(nowState(), Date.now(), internal ? false : !fresh);
  }, 5000);
  media.on('artwork', (a) => { if (!internal) send('media:artwork', a); });
}

app.whenReady().then(async () => {
  const { config, error } = loadConfig();
  if (error) console.error('[eclipse]', error);
  store = new Store(app.getPath('userData'));
  store.load();
  prefs = new Prefs(app.getPath('userData'));
  plays = new Plays(app.getPath('userData'));
  plays.load();
  plays.setEnabled(prefs.get('listening').log);
  plays.claim = (state) => {
    if (state && state.internal) return state.log; // what Eclipse plays itself is already named by the library
    const a = playingSingle(state);
    if (a) return { track: a.title, artist: a.artist, album: a.title };
    // A song of an album you created, playing somewhere that names no album: logged as that album's track.
    const c = state && !state.album ? playingCreated(state) : null;
    return c && c.track ? { track: c.track.title, artist: c.track.artist || c.album.artist, album: c.album.title } : null;
  };
  spotifySync = new SpotifySync({
    dir: app.getPath('userData'), prefs, plays, clientId: spotifyClientId, safeStorage,
    openExternal: (url) => shell.openExternal(url),
  });
  wrapped = new Wrapped({ dir: app.getPath('userData'), store, plays, mb, covers, provider: coverProvider });
  coversDir = path.join(app.getPath('userData'), 'covers');
  protocol.handle(covers.LOCAL_SCHEME, (request) => {
    const file = covers.readLocal(coversDir, request.url);
    if (!file) return new Response(null, { status: 404 });
    return new Response(file.data, { headers: { 'Content-Type': file.type, 'Cache-Control': 'max-age=31536000, immutable' } });
  });
  protocol.handle(playback.AUDIO_SCHEME, (request) => playback.handleAudio(store, request));
  covers.sweep(coversDir, store.localCoversInUse());
  publicCovers = new PublicCovers({ file: path.join(app.getPath('userData'), 'discord-covers.json'), read: smallCover });
  publicCovers.on('ready', () => updatePresence());
  registerShortcuts(config.shortcuts);
  registerIpc();
  createWindow();
  runEnrichment();
  runCovers();
  runTracks();
  wrapped.warm();
  spotifySync.start();
  presence.configure({ enabled: prefs.get('discord').enabled });
  updatePresence();
  try {
    await media.start();
  } catch (err) {
    console.error('[eclipse] media service failed to start:', err.message);
  }
});

app.on('window-all-closed', () => app.quit());
// Quitting with the Wrapped story open: start the player it paused before going.
app.on('before-quit', (e) => {
  if (!pausedApp) return;
  const app_ = pausedApp;
  pausedApp = '';
  e.preventDefault();
  Promise.race([media.setPlaying(app_, true), new Promise((done) => setTimeout(done, 4000))]).finally(() => app.quit());
});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  media.stop();
  presence.stop();
  if (spotifySync) spotifySync.stop();
  if (plays) plays.finish();
  if (store) store.flush();
});
