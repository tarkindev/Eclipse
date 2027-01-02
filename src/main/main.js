'use strict';

// The Windows app: the window, and what only a desktop app can do (other
// apps' music through Windows media controls, the Discord status, global
// shortcuts, updates, the embedded players' frames, Wrapped slides as images).
// Eclipse itself is src/core/app.js, shared with the web app; this fills in
// its host (host.js) and carries the window's calls to it.

const { app, BrowserWindow, globalShortcut, ipcMain, protocol } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
// Eclipse's rules (the blood folder) first: everything after this asks them.
require('../core/blood').start(new WebAssembly.Module(fs.readFileSync(path.join(__dirname, '..', 'core', 'eclipse.wasm'))));
const host = require('../core/host');
const { desktopHost, jpeg } = require('./host');
const core = require('../core/app');
const covers = require('../core/covers');
const { MediaService } = require('./media');
const { loadConfig } = require('./config');
const { DiscordPresence, buildActivity, DEFAULT_CLIENT_ID, CLIENT_ID_PATTERN } = require('./discord');
const { PublicCovers } = require('./publiccovers');
const { Embeds } = require('./embeds');
const { AUDIO_SCHEME, handleAudio } = require('./audio');
const { maybeCapture } = require('./capture');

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
  { scheme: AUDIO_SCHEME, privileges: { standard: true, secure: true, stream: true } },
]);

const media = new MediaService();
let win = null;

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

  for (const ev of ['show', 'restore', 'focus']) win.on(ev, () => { media.setVisible(true); core.watch(true); });
  for (const ev of ['hide', 'minimize']) win.on(ev, () => { media.setVisible(false); core.watch(false); });
  win.on('closed', () => { win = null; });
  embeds.attach(win.webContents);

  maybeCapture(win, media, captureCard);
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
        core.mediaCommand(action).then((r) => {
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

Object.assign(host, desktopHost({ window: () => win, media, send, shortcuts: () => shortcutStatus }));

// ---------------------------------------------------------------------------
// Discord status: what's playing when it's in your library (with your rating
// of it), otherwise which view is open. Off until turned on under Settings.
// ---------------------------------------------------------------------------
// Which Discord application to use: one saved in the app, then config.local.json, then Eclipse's own.
function discordApp() {
  const own = core.prefs ? core.prefs.get('discord').clientId : '';
  if (own) return { clientId: own, source: 'app' };
  const fromConfig = loadConfig().config.discord.clientId;
  if (fromConfig) return { clientId: fromConfig, source: 'config' };
  return { clientId: DEFAULT_CLIENT_ID, source: DEFAULT_CLIENT_ID ? 'builtin' : 'none' };
}

const presence = new DiscordPresence({ clientId: () => discordApp().clientId, account: () => core.prefs.get('discord').account });
let publicCovers = null; // links for local covers, which Discord can't show otherwise

/** A local cover as a JPEG at most 512 px wide or tall, for uploading. */
function smallCover(url) {
  const file = covers.readLocal(url);
  return file ? jpeg(file.data, 512, 90) : null;
}
const presenceSince = Date.now();
let presenceView = { name: 'library', comparing: false };

function discordInfo() {
  const appInfo = discordApp();
  return {
    prefs: core.prefs.get('discord'),
    status: presence.status,
    accounts: presence.accounts,
    ready: Boolean(appInfo.clientId),
    app: { source: appInfo.source, clientId: appInfo.source === 'builtin' ? '' : appInfo.clientId },
    hasDefault: Boolean(DEFAULT_CLIENT_ID),
  };
}

function updatePresence() {
  const p = core.prefs.get('discord');
  if (!p.enabled) return;
  const m = core.nowState();
  const claim = m.internal ? null : core.playingClaim(m);
  const album = m.internal ? core.store.data.albums[m.albumId || m.singleId] || null
    : claim && claim.entry;
  let rated = 0;
  for (const a of Object.values(core.store.data.albums)) if (a.rating) rated++;
  // A cover saved on this computer shows through its uploaded copy (the logo until that's ready).
  const shown = album && covers.isLocal(album.image) && p.showListening && publicCovers ? { ...album, image: publicCovers.get(album.image) } : album;
  presence.setActivity(buildActivity({ media: claim && claim.names ? { ...m, ...claim.names } : m, album: shown, view: presenceView, prefs: p, since: presenceSince, rated }));
}

// The embedded players' frames, driven from here: the page can't reach into them.
const embeds = new Embeds((state) => send('playback:embed-state', state));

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

// What the window asks for that only the Windows app answers.
function registerDesktop() {
  core.handle('wrapped:capture', (year, scene) => captureCard(Number(year), String(scene || '')));
  // The slide window says it has drawn (or that it has no such slide).
  ipcMain.handle('wrapped:card-ready', (e, ok) => {
    const done = cardWaiters.get(e.sender.id);
    if (done) done(Boolean(ok));
    return true;
  });
  // The story fills the window, so the native window buttons sit on the haze:
  // while it is open they take the haze's night color instead of the app's own.
  core.handle('wrapped:chrome', (open) => {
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

  core.handle('playback:embed', (action, value) => embeds.command(String(action || ''), Number(value) || 0));

  const updates = eclipseShell && eclipseShell.updates;
  // `current` is the running version; `version` (when present) is the update's.
  const updateInfo = (status) => ({
    ...(status || (updates ? updates.status() : { state: 'off' })),
    current: eclipseShell ? eclipseShell.codeVersion : app.getVersion(),
    available: Boolean(updates),
  });
  core.handle('flight:code', () => fs.promises.readFile(path.join(__dirname, '..', 'core', 'flight.wasm')));

  core.handle('updates:get', () => updateInfo());
  core.handle('updates:check', async () => updateInfo(updates ? await updates.check() : null));
  core.handle('updates:restart', () => Boolean(updates && updates.restart()));
  if (updates) updates.onStatus((s) => send('updates:status', updateInfo(s)));

  core.handle('discord:get', () => {
    presence.configure({ enabled: core.prefs.get('discord').enabled }); // picks up a newly added application ID
    presence.look();
    return discordInfo();
  });
  core.handle('discord:set', (changes) => {
    const { clientId, account, accountName, ...rest } = changes && typeof changes === 'object' ? changes : {};
    const p = core.prefs.set('discord', rest);
    presence.configure({ enabled: p.enabled });
    updatePresence();
    return discordInfo();
  });
  // The Discord account the status shows on, one of those signed in, or '' for the first found.
  core.handle('discord:account', (value) => {
    const id = String(value || '');
    const to = presence.accounts.find((a) => a.id === id);
    if ((id && !to) || id === core.prefs.get('discord').account) return discordInfo();
    core.prefs.set('discord', { account: id, accountName: to ? to.name : '' });
    presence.restart();
    updatePresence();
    return discordInfo();
  });
  // Your own Discord application ID, or '' to go back to Eclipse's.
  core.handle('discord:client-id', (value) => {
    const id = String(value || '').replace(/\s+/g, '');
    if (id && !CLIENT_ID_PATTERN.test(id)) {
      return { ok: false, error: 'That isn’t an application ID. It’s the long number under General Information in the Discord Developer Portal.' };
    }
    const before = discordApp().clientId;
    core.prefs.set('discord', { clientId: id });
    if (discordApp().clientId !== before) presence.restart();
    updatePresence();
    return { ok: true, ...discordInfo() };
  });
  core.handle('discord:view', (name, comparing) => {
    presenceView = { name: String(name || ''), comparing: Boolean(comparing) };
    updatePresence();
    return { ok: true };
  });
  for (const what of ['status', 'accounts']) presence.on(what, () => send('discord:changed', discordInfo()));
}

app.whenReady().then(async () => {
  const { config, error } = loadConfig();
  if (error) console.error('[eclipse]', error);
  core.init();
  protocol.handle(covers.LOCAL_SCHEME, (request) => {
    const file = covers.readLocal(request.url);
    if (!file) return new Response(null, { status: 404 });
    return new Response(file.data, { headers: { 'Content-Type': file.type, 'Cache-Control': 'max-age=31536000, immutable' } });
  });
  protocol.handle(AUDIO_SCHEME, (request) => handleAudio(core.store, request));
  publicCovers = new PublicCovers({ file: host.data.where('discord-covers.json'), read: smallCover });
  publicCovers.on('ready', () => updatePresence());
  core.hooks.presence = updatePresence;
  registerShortcuts(config.shortcuts);
  registerDesktop();
  for (const channel of core.channels()) ipcMain.handle(channel, (_e, ...args) => core.invoke(channel, ...args));
  createWindow();
  core.start();
  presence.configure({ enabled: core.prefs.get('discord').enabled });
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
  const paused = core.takePaused();
  if (!paused) return;
  e.preventDefault();
  Promise.race([media.setPlaying(paused, true), new Promise((done) => setTimeout(done, 4000))]).finally(() => app.quit());
});
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  media.stop();
  presence.stop();
  core.stop();
});
