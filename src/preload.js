'use strict';

const { contextBridge, ipcRenderer } = require('electron');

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
    search: (query) => invoke('albums:search', String(query || '')),
    add: (album) => invoke('albums:add', album),
    rate: (id, rating) => invoke('albums:rate', id, rating),
    review: (id, text) => invoke('albums:review', id, String(text || '')),
    setGenres: (id, names) => invoke('albums:genres', id, names),
    retag: (id) => invoke('albums:retag', id),
    remove: (id) => invoke('albums:remove', id),
    fromPlaying: (track) => invoke('albums:from-playing', track),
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
  media: {
    get: () => invoke('media:get'),
    command: (action) => invoke('media:command', action),
    onState: (cb) => subscribe('media:state', cb),
    onArtwork: (cb) => subscribe('media:artwork', cb),
  },
  share: {
    image: (url) => invoke('share:image', String(url || '')),
    save: (dataUrl, name) => invoke('share:save', String(dataUrl || ''), String(name || '')),
  },
  discord: {
    get: () => invoke('discord:get'),
    set: (changes) => invoke('discord:set', changes),
    setClientId: (id) => invoke('discord:client-id', String(id || '')),
    setView: (name, comparing) => invoke('discord:view', String(name || ''), Boolean(comparing)),
    onStatus: (cb) => subscribe('discord:status', cb),
  },
  updates: {
    get: () => invoke('updates:get'),
    check: () => invoke('updates:check'),
    restart: () => invoke('updates:restart'),
    onStatus: (cb) => subscribe('updates:status', cb),
  },
  openInSpotify: (query) => invoke('spotify:open-search', String(query || '')),
  openExternal: (url) => invoke('app:open-external', url),
});
