'use strict';

const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../core/app');

// Development check: ECLIPSE_CAPTURE=<folder> saves a screenshot of each view,
// then quits. With ECLIPSE_CAPTURE_WRAPPED set it photographs Wrapped instead,
// with ECLIPSE_CAPTURE_CREATED it creates an album and photographs that, and
// with ECLIPSE_CAPTURE_PLAYER it drags records onto the player and plays them,
// and with ECLIPSE_CAPTURE_ACCOUNT it signs in to a site on this computer and syncs.
// With ECLIPSE_CAPTURE_DISCORD=<a Discord account's number> it signs in there as
// that number and stays open a while, drawing the cards the /eclipse command
// asks for (cloud/checks/discord.js says how the site is run for that).
// Used to verify the UI; never active in normal use.
function maybeCapture(win, media, captureCard) {
  const { store, plays, wrapped, nowState, mediaCommand, isOwnSession } = core;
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
      now: core.internal ? { title: core.internal.title, album: core.internal.album, source: core.internal.source, playing: core.internal.playing, at: Math.round(core.internal.positionMs / 100) / 10, of: Math.round(core.internal.durationMs / 100) / 10, next: core.internal.canNext } : nowState().status,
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
      const [, high] = win.getContentSize(); mouse('mouseMove', { x: a.x, y: high - 12 }, true);
      await wait(500); // the dock rises as it's brought down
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
    for (let n = 0; n < 24 && !(core.internal && core.internal.source === 'youtube' && core.internal.positionMs > 0); n++) await wait(500);
    await wait(2500);
    say('the album ended, Up next went on');
    console.log('[eclipse] up next now:', await queue());
    await shot('player-home-youtube');
    await mediaCommand('playPause'); await wait(1500); say('paused the embedded player');
    await mediaCommand('playPause'); await wait(1500); say('resumed it');
    await js('Playback.seek(12000)'); await wait(1500); say('moved it to 0:12');
    await mediaCommand('next');
    for (let n = 0; n < 30 && !(core.internal && core.internal.source === 'soundcloud' && core.internal.positionMs > 0); n++) await wait(500);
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
    await js(`document.querySelector('.bar [data-view="import"]').click()`);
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
    await js(`document.querySelector('.bar [data-view="import"]').click()`);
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
  // Your account: sign in to Eclipse's site running on this computer (node
  // cloud/serve.js, with ECLIPSE_SITE=http://127.0.0.1:8787) by its test
  // sign-in, answer what to do with the library that's here, sync, change
  // something, and sign out. Point ECLIPSE_DATA_DIR at a test folder first.
  const accountShots = async () => {
    const say = (what, value) => console.log(`[eclipse] ${what}: ${JSON.stringify(value)}`);
    const brief = () => js(`eclipse.account.get().then((i) => ({ available: i.available, account: i.account && i.account.name, owner: Boolean(i.account && i.account.owner), asking: i.asking, sync: i.sync.state, waiting: i.sync.waiting, error: i.sync.error, notice: i.notice, albums: App.albums.length }))`);
    const settled = async () => { for (let k = 0; k < 90; k++) { const b = await brief(); if (b.sync !== 'syncing' && !b.waiting) return b; await wait(1000); } return brief(); };
    await js(`document.querySelector('.bar [data-view="import"]').click()`);
    await wait(1200);
    say('to begin with', await brief());
    await shot('account-out');
    say('sign in', await js(`eclipse.account.signIn('dev')`));
    await wait(1500);
    say('signed in', await brief());
    await shot('account-asking');
    await js(`eclipse.account.decide('combine')`);
    await wait(2000);
    say('combined', await settled());
    // Friends: nobody yet on a new site, but a friend link can be made, and the card and the switch are there.
    say('friend link', await js(`eclipse.friends.setLink(true).then((r) => ({ ok: r.ok, link: Boolean(r.link) }))`));
    say('friends', await js(`eclipse.friends.get().then((f) => ({ signedIn: f.signedIn, friends: f.profiles.length, link: Boolean(f.link), share: f.share, card: Boolean(document.querySelector('.friends-card')), toggle: Boolean(document.querySelector('[data-pref="share-playing"]')) }))`));
    await shot('account-in');
    const rated = await js(`(async () => { const a = App.albums.find((x) => !x.rating) || App.albums[0]; await eclipse.albums.rate(a.id, 7); return a.title; })()`);
    await wait(4500); // a change goes up by itself a few seconds later
    say(`rated ${rated}`, await settled());
    say('sign out, keeping the library', await js(`eclipse.account.signOut(true)`));
    await wait(1200);
    say('signed out', await brief());
    await shot('account-signed-out');
  };
  // Eclipse in Discord: signed in, with the window behind others or minimized, a command still gets its card from here.
  const discordShots = async () => {
    const say = (what, value) => console.log(`[eclipse] ${what}: ${JSON.stringify(value)}`);
    say('sign in', await js(`eclipse.account.signIn('dev')`));
    await wait(1500);
    if (await js(`eclipse.account.get().then((i) => Boolean(i.asking))`)) await js(`eclipse.account.decide('combine')`);
    await wait(6000);
    say('library', await js(`App.albums.length`));
    await js(`document.querySelector('.bar [data-view="import"]').click()`);
    await wait(2500);
    say('in Discord', await js(`eclipse.discordShare.get()`));
    await js(`{ const c = document.querySelector('.discord-share-card'); if (c) c.scrollIntoView({ block: 'center' }); }`);
    await shot('discord-card');
    if (process.env.ECLIPSE_CAPTURE_DISCORD_MINIMIZED) win.minimize();
    core.discordShare.on('ask', (ask) => say('asked for', { kind: ask.kind, opts: ask.opts }));
    await wait((Number(process.env.ECLIPSE_CAPTURE_DISCORD_SECONDS) || 45) * 1000);
    say('sign out, keeping the library', await js(`eclipse.account.signOut(true)`));
  };
  win.webContents.once('did-finish-load', async () => {
    await wait(Number(process.env.ECLIPSE_CAPTURE_DELAY) || 3000);
    if (process.env.ECLIPSE_CAPTURE_DISCORD) { await discordShots().catch((err) => console.log('[eclipse] Discord capture failed:', err.stack || err.message)); app.quit(); return; }
    if (process.env.ECLIPSE_CAPTURE_ACCOUNT) { await accountShots().catch((err) => console.log('[eclipse] account capture failed:', err.stack || err.message)); app.quit(); return; }
    if (process.env.ECLIPSE_CAPTURE_WRAPPED) { await wrappedShots(); app.quit(); return; }
    if (process.env.ECLIPSE_CAPTURE_CREATED) { await createdShots().catch((err) => console.log('[eclipse] created capture failed:', err.message)); app.quit(); return; }
    if (process.env.ECLIPSE_CAPTURE_PLAYER) { await playerShots().catch((err) => console.log('[eclipse] player capture failed:', err.stack || err.message)); app.quit(); return; }
    for (const view of ['home', 'library', 'lists', 'map', 'taste', 'import']) {
      await win.webContents.executeJavaScript(`document.querySelector('.bar [data-view="${view}"]').click()`);
      await wait(view === 'map' ? 4000 : 1500); // the map's records fall into orbit first
      await shot(view);
      if (view === 'lists' && await js(`{ const b = document.querySelector('.list-card'); if (b) b.click(); Boolean(b); }`)) { // one of them open, and being arranged
        await wait(1500); await shot('list'); await js(`document.querySelector('.list-actions [data-fk="arrange"]')?.click(); document.querySelector('.list-tools [data-fk="look"]')?.click()`); await wait(2500); await shot('list-arrange');
      }
      if (view === 'map') {
        const compared = await win.webContents.executeJavaScript(
          `{ const b = document.querySelector('.map-controls [data-fk="friends"]'); if (b) b.click(); Boolean(b); }`);
        if (compared) { // the people around your map, one of them, and their albums among yours
          await wait(1800); await shot('map-friends');
          await win.webContents.executeJavaScript(`document.querySelector('.map-person').click()`); await wait(1800); await shot('map-friend');
          await win.webContents.executeJavaScript(`document.querySelector('.map-caption [data-fk="bring"]')?.click()`); await wait(2200); await shot('map-compare');
        }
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
      const subjects = [['album', { id: a && a.id, review: true }], ['profile', {}], ['map', {}], ['compare', { profileId: App.profiles[0] && App.profiles[0].id }], ['list', { id: App.lists[0] && App.lists[0].id }]];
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

/**
 * Goes through a sign-in's pages the way a browser would, without opening
 * one: follows each redirect, keeping the cookies, until it's sent back to
 * this app. For the account check, with the site's test sign-in.
 */
async function walk(url) {
  const jar = new Map();
  // The test sign-in signs in whoever is named: for Eclipse in Discord, a Discord account's number.
  if (process.env.ECLIPSE_CAPTURE_DISCORD) url += `&name=${encodeURIComponent(process.env.ECLIPSE_CAPTURE_DISCORD)}`;
  for (let hop = 0; hop < 10 && url; hop++) {
    const res = await fetch(url, { redirect: 'manual', headers: { Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of res.headers.getSetCookie()) { const pair = c.split(';')[0]; jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)); }
    url = res.status >= 300 && res.status < 400 ? new URL(res.headers.get('location'), url).href : '';
  }
}

module.exports = { maybeCapture, walk };
