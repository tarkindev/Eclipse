'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('eclipse', {
  library: {
    get: () => invoke('library:get'),
    onChange: (cb) => subscribe('library:changed', cb),
  },
  albums: {
    search: (query, kind) => invoke('albums:search', String(query || ''), String(kind || 'album')),
    fromLink: (text) => invoke('albums:from-link', String(text || '')),
    add: (album) => invoke('albums:add', album),
    addUnreleased: (song) => invoke('albums:add-unreleased', song),
    guessSong: (title, artist, tagged) => invoke('albums:guess-song', String(title || ''), String(artist || ''), Boolean(tagged)),
    findRelease: (id) => invoke('albums:find-release', id),
    release: (id, found) => invoke('albums:release', id, found || null),
    rate: (id, rating) => invoke('albums:rate', id, rating),
    undoRating: (id) => invoke('albums:undo-rating', id),
    past: (by) => invoke('albums:past', String(by || '')),
    route: (albums, from, to, without) => invoke('albums:route', albums, String(from), String(to), without || []),
    review: (id, text) => invoke('albums:review', id, String(text || '')),
    setGenres: (id, names) => invoke('albums:genres', id, names),
    setTracks: (id, tracks) => invoke('albums:tracks', id, tracks),
    resetTracks: (id) => invoke('albums:reset-tracks', id),
    rateTrack: (id, title, rating) => invoke('albums:rate-track', id, String(title || ''), rating),
    retag: (id) => invoke('albums:retag', id),
    remove: (id) => invoke('albums:remove', id),
    fromPlaying: (track) => invoke('albums:from-playing', track),
    listening: (id) => invoke('albums:listening', id),
  },
  // Lists: canvases of albums and songs. `of`: the friend whose list it is, or '' for yours.
  lists: {
    save: (list) => invoke('lists:save', list),
    remove: (id) => invoke('lists:remove', String(id || '')),
    stats: (id, of) => invoke('lists:stats', String(id || ''), String(of || '')),
  },
  // Albums you create yourself: unreleased albums, deluxe editions, compilations.
  created: {
    create: (album) => invoke('created:create', album),
    update: (id, album) => invoke('created:update', String(id), album),
    songs: (query) => invoke('created:songs', String(query || '')),
    album: (ref) => invoke('created:album', ref),
    files: (kind) => invoke('created:files', kind === 'folder' ? 'folder' : 'files'),
    filesOpen: (paths) => invoke('created:files-open', (Array.isArray(paths) ? paths : []).map(String)),
  },
  // Music files from this computer, to add to the library.
  files: {
    choose: (kind) => invoke('files:choose', kind === 'folder' ? 'folder' : 'files'),
    open: (paths) => invoke('files:open', (Array.isArray(paths) ? paths : []).map(String)),
    /** Where a dropped file or folder is on this computer, or ''. */
    pathOf: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
    rename: (batch, id, names) => invoke('files:rename', String(batch), String(id), { title: String((names && names.title) || ''), artist: String((names && names.artist) || '') }),
    add: (batch, picks) => invoke('files:add', String(batch), picks),
    close: (batch) => invoke('files:close', String(batch)),
    onItem: (cb) => subscribe('files:item', cb),
  },
  covers: {
    search: (provider, album, query) => invoke('covers:search', String(provider || ''), album, String(query || '')),
    setUrl: (id, url) => invoke('covers:set-url', id, String(url || '')),
    setFile: (id, dataUrl) => invoke('covers:set-file', id, String(dataUrl || '')),
    reset: (id) => invoke('covers:reset', id),
    prefs: () => invoke('covers:prefs'),
    setProvider: (provider) => invoke('covers:provider', String(provider || '')),
  },
  imports: {
    file: (hint) => invoke('import:file', String(hint || '')),
    lastfm: (username) => invoke('import:lastfm', String(username || '')),
    commit: (token, mode, name) => invoke('import:commit', token, mode, name),
    cancel: (token) => invoke('import:cancel', token),
    removeProfile: (id) => invoke('profiles:remove', id),
    exportProfile: (name) => invoke('export:profile', name),
  },
  enrich: {
    get: () => invoke('enrich:get'),
    onStatus: (cb) => subscribe('enrich:status', cb),
  },
  settings: { get: () => invoke('settings:get') },
  listening: {
    get: () => invoke('listening:get'),
    setLog: (on) => invoke('listening:log', Boolean(on)),
    clearLog: () => invoke('listening:clear-log'),
    importHistory: (source) => invoke('listening:import', String(source || '')),
    clearImport: (source) => invoke('listening:clear-import', String(source || '')),
    setRemind: (on) => invoke('listening:remind', Boolean(on)),
    hideReminder: () => invoke('listening:hide-reminder'),
    home: () => invoke('listening:home'),
    spotifyClientId: (id) => invoke('spotify:client-id', String(id || '')),
    spotifyConnect: () => invoke('spotify:connect'),
    spotifyDisconnect: (removePlays) => invoke('spotify:disconnect', Boolean(removePlays)),
    spotifySync: () => invoke('spotify:sync'),
    onChange: (cb) => subscribe('listening:changed', cb),
  },
  wrapped: {
    status: () => invoke('wrapped:status'),
    get: (year) => invoke('wrapped:get', Number(year)),
    seen: (year) => invoke('wrapped:seen', Number(year)),
    hide: (year, hidden) => invoke('wrapped:hide', Number(year), Boolean(hidden)),
    rate: (album, stars) => invoke('wrapped:rate', album, Number(stars)),
    capture: (year, scene) => invoke('wrapped:capture', Number(year), String(scene || '')),
    cardReady: (ok) => invoke('wrapped:card-ready', Boolean(ok)),
    chrome: (open) => invoke('wrapped:chrome', Boolean(open)),
    song: (year, scene, ahead) => invoke('wrapped:song', Number(year), String(scene || ''), String(ahead || '')),
    player: (pause) => invoke('wrapped:player', Boolean(pause)),
    onChange: (cb) => subscribe('wrapped:changed', cb),
  },
  media: {
    get: () => invoke('media:get'),
    command: (action) => invoke('media:command', action),
    onState: (cb) => subscribe('media:state', cb),
    onArtwork: (cb) => subscribe('media:artwork', cb),
  },
  // Playing music from Eclipse: files, embedded pages, and handing music that's out to the service you chose.
  playback: {
    resolve: (id) => invoke('playback:resolve', String(id || '')),
    open: (id, track) => invoke('playback:open', String(id || ''), Number.isInteger(track) ? track : null),
    report: (state) => invoke('playback:report', state || null),
    embed: (action, value) => invoke('playback:embed', String(action || ''), Number(value) || 0),
    prefs: () => invoke('playback:prefs'),
    setPrefs: (changes) => invoke('playback:set-prefs', changes),
    attachFiles: (id, kind) => invoke('playback:attach-files', String(id || ''), kind === 'folder' ? 'folder' : 'files'),
    attachLink: (id, url) => invoke('playback:attach-link', String(id || ''), String(url || '')),
    detach: (id, what) => invoke('playback:detach', String(id || ''), what === 'link' ? 'link' : 'files'),
    onCommand: (cb) => subscribe('playback:command', cb),
    onEmbed: (cb) => subscribe('playback:embed-state', cb),
  },
  // A song's lyrics. `song`: { title, artist, album, ms, id, track }.
  lyrics: {
    get: (song, again) => invoke('lyrics:get', song, Boolean(again)),
    all: (song) => invoke('lyrics:all', song),
    choose: (song, id) => invoke('lyrics:choose', song, String(id || '')),
    put: (song, given) => invoke('lyrics:put', song, Array.isArray(given) ? given : String(given || '')),
    nudge: (song, ms) => invoke('lyrics:nudge', song, Number(ms) || 0),
    open: () => invoke('lyrics:open'),
    text: (lines) => invoke('lyrics:text', lines),
  },
  share: {
    image: (url) => invoke('share:image', String(url || '')),
    save: (dataUrl, name) => invoke('share:save', String(dataUrl || ''), String(name || '')),
  },
  discord: {
    get: () => invoke('discord:get'),
    set: (changes) => invoke('discord:set', changes),
    setAccount: (id) => invoke('discord:account', String(id || '')),
    setClientId: (id) => invoke('discord:client-id', String(id || '')),
    setView: (name, comparing) => invoke('discord:view', String(name || ''), Boolean(comparing)),
    onChange: (cb) => subscribe('discord:changed', cb),
  },
  // Your Eclipse account, and keeping this device the same as it.
  account: {
    get: () => invoke('account:get'),
    signIn: (way) => invoke('account:sign-in', String(way || '')),
    addSignIn: (way) => invoke('account:add-sign-in', String(way || '')),
    decide: (choice) => invoke('account:decide', String(choice || '')),
    signOut: (keep) => invoke('account:sign-out', Boolean(keep)),
    remove: () => invoke('account:delete'),
    rename: (name) => invoke('account:rename', String(name || '')),
    invite: () => invoke('account:invite'),
    uninvite: (code) => invoke('account:uninvite', String(code || '')),
    invites: () => invoke('account:invites'),
    again: () => invoke('account:again'),
    dismiss: () => invoke('account:dismiss'),
    onChange: (cb) => subscribe('account:changed', cb),
  },
  // Friends: their albums with ratings and genres, the lists they share, what they're playing, friend links.
  friends: {
    get: () => invoke('friends:get'),
    setLink: (on) => invoke('friends:link', Boolean(on)),
    setShare: (on) => invoke('friends:share', Boolean(on)),
    look: (link) => invoke('friends:look', String(link || '')),
    answer: (yes) => invoke('friends:answer', Boolean(yes)),
    remove: (id) => invoke('friends:remove', String(id || '')),
    onChange: (cb) => subscribe('friends:changed', cb),
  },
  // Eclipse in Discord: the /eclipse command, whose cards this window draws.
  discordShare: {
    get: () => invoke('discord-share:get'),
    setDraw: (on) => invoke('discord-share:draw', Boolean(on)),
    added: () => invoke('discord-share:added'),
    setup: () => invoke('discord-share:setup'),
    answer: (id, bytes, type) => invoke('discord-share:answer', String(id || ''), bytes, String(type || '')),
    fail: (id) => invoke('discord-share:fail', String(id || '')),
    onChange: (cb) => subscribe('discord-share:changed', cb),
    onAsk: (cb) => subscribe('discord-share:ask', cb),
  },
  updates: {
    get: () => invoke('updates:get'),
    check: () => invoke('updates:check'),
    restart: () => invoke('updates:restart'),
    onStatus: (cb) => subscribe('updates:status', cb),
  },
  /** What flying is worked out with (src/core/flight.wasm), which runs in the window: a frame can't wait for an answer from here. */
  flight: () => invoke('flight:code'),
  openInSpotify: (query) => invoke('spotify:open-search', String(query || '')),
  openExternal: (url) => invoke('app:open-external', url),
});
