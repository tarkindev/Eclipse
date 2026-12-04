'use strict';

const { app, BrowserWindow, dialog, globalShortcut, ipcMain, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { MediaService } = require('./media');
const { loadConfig, configPath } = require('./config');
const { Store } = require('./store');
const mb = require('./musicbrainz');
const { getTopAlbums } = require('./lastfm');
const { parseFile } = require('./importers');
const { openSearch } = require('./spotify');
const share = require('./share');
const covers = require('./covers');
const { DiscordPresence, buildActivity, DEFAULT_CLIENT_ID, CLIENT_ID_PATTERN } = require('./discord');
const { Prefs } = require('./prefs');

// The exe's shell (shell/boot.js): app version, updates. Absent only if main.js is run directly.
const eclipseShell = global.eclipseShell || null;

// Development only: keep test data apart from your real library.
if (process.env.ECLIPSE_DATA_DIR) app.setPath('userData', path.resolve(process.env.ECLIPSE_DATA_DIR));

// Covers you add from a file are served to the window as eclipse-cover://local/<file>.
protocol.registerSchemesAsPrivileged([{ scheme: covers.LOCAL_SCHEME, privileges: { standard: true, secure: true } }]);

const media = new MediaService();
let store = null;
let prefs = null;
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
    backgroundColor: '#000000',
    show: false,
    title: 'Eclipse',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#000000', symbolColor: '#a1a1a6', height: 40 },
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

  maybeCapture();
}

// Development check: ECLIPSE_CAPTURE=<folder> saves a screenshot of each view,
// then quits. Used to verify the UI; never active in normal use.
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
  win.webContents.once('did-finish-load', async () => {
    await wait(Number(process.env.ECLIPSE_CAPTURE_DELAY) || 3000);
    for (const view of ['library', 'map', 'taste', 'import']) {
      await win.webContents.executeJavaScript(`document.querySelector('[data-view="${view}"]').click()`);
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
    await win.webContents.executeJavaScript(`document.querySelector('[data-view="library"]').click(); document.querySelector('.album-card') && document.querySelector('.album-card').click()`);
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
       { const i = document.querySelector('.search-input'); i.value = 'kid a radiohead'; i.dispatchEvent(new Event('input')); }`);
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
        media.command(action).then((r) => {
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
// Discord status: what's playing (with your rating of its album) or which
// view is open. Off until turned on under Import & share.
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

function updatePresence() {
  const p = prefs.get('discord');
  if (!p.enabled) return;
  const m = media.state;
  const album = m.status === 'active' && m.artist && m.album ? store.find({ artist: m.artist, title: m.album }) : null;
  let rated = 0;
  for (const a of Object.values(store.data.albums)) if (a.rating) rated++;
  presence.setActivity(buildActivity({ media: m, album, view: presenceView, prefs: p, since: presenceSince, rated }));
}

// ---------------------------------------------------------------------------
// Genre tagging: albums without genres are matched on MusicBrainz in the
// background, one request per second.
// ---------------------------------------------------------------------------
let enrichRunning = false;
let enrichRetry = null;

function enrichStatus() {
  return { pending: store.pendingCount(), running: enrichRunning, covers: store.coverPendingCount(coverProvider()) };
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
    updatePresence();
    if (!enrichRunning && store.pendingCount()) runEnrichment();
    if (!coverRunning && !coverRetry && store.coverPendingCount(coverProvider())) runCovers();
  });

  handle('albums:search', async (query) => {
    try {
      return { ok: true, results: await mb.searchAlbums(query) };
    } catch (err) {
      return { ok: false, error: err.name === 'TimeoutError' ? 'MusicBrainz didn’t respond in time.' : `Couldn’t search MusicBrainz (${err.message}).` };
    }
  });
  handle('albums:add', (album) => ({ ok: true, id: store.add(album || {}, 'search') }));
  handle('albums:rate', (id, rating) => ({ ok: store.rate(String(id), rating) }));
  handle('albums:review', (id, text) => ({ ok: store.review(String(id), text) }));
  handle('albums:genres', (id, names) => ({ ok: store.setGenres(String(id), Array.isArray(names) ? names : []) }));
  handle('albums:remove', (id) => {
    const ok = store.remove(String(id));
    sweepCovers();
    return { ok };
  });
  handle('albums:retag', (id) => {
    const a = store.data.albums[String(id)];
    if (!a) return { ok: false };
    a.enrich = 'pending';
    a.genresEdited = false;
    a.autoFor = ''; // look the automatic cover up again once matched
    store.changed();
    return { ok: true };
  });
  handle('albums:from-playing', async (track) => {
    const artist = String((track && track.artist) || '').trim();
    const title = String((track && track.album) || '').trim();
    if (!artist || !title) return { ok: false, error: 'The current track has no album name.' };
    const existing = store.find({ artist, title });
    if (existing) return { ok: true, id: existing.id };
    const found = await mb.findAlbum(artist, title, true);
    return { ok: true, id: store.add(found ? { ...found, enriched: true } : { artist, title }, 'now-playing') };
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
      title: 'Import taste profile',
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

  handle('media:get', () => ({ state: media.hasPolled ? media.state : null, artwork: media.artwork }));
  handle('media:command', (action) => media.command(action));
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
  media.on('state', (s) => { send('media:state', s); updatePresence(); });
  media.on('artwork', (a) => send('media:artwork', a));
}

app.whenReady().then(async () => {
  const { config, error } = loadConfig();
  if (error) console.error('[eclipse]', error);
  store = new Store(app.getPath('userData'));
  store.load();
  prefs = new Prefs(app.getPath('userData'));
  coversDir = path.join(app.getPath('userData'), 'covers');
  protocol.handle(covers.LOCAL_SCHEME, (request) => {
    const file = covers.readLocal(coversDir, request.url);
    if (!file) return new Response(null, { status: 404 });
    return new Response(file.data, { headers: { 'Content-Type': file.type, 'Cache-Control': 'max-age=31536000, immutable' } });
  });
  covers.sweep(coversDir, store.localCoversInUse());
  registerShortcuts(config.shortcuts);
  registerIpc();
  createWindow();
  runEnrichment();
  runCovers();
  presence.configure({ enabled: prefs.get('discord').enabled });
  updatePresence();
  try {
    await media.start();
  } catch (err) {
    console.error('[eclipse] media service failed to start:', err.message);
  }
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  media.stop();
  presence.stop();
  if (store) store.flush();
});
