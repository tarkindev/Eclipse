'use strict';

// Loads user settings and API keys from config.local.json: in the project root
// when run with `npm start`, next to the library (%APPDATA%\eclipse) in the
// installed app. Keys stay in the main process; the renderer never receives them.

const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

/** Read lazily: userData can be moved by ECLIPSE_DATA_DIR before the first read. */
function configPath() {
  return app.isPackaged
    ? path.join(app.getPath('userData'), 'config.local.json')
    : path.join(__dirname, '..', '..', 'config.local.json');
}

const DEFAULTS = {
  lastfm: { apiKey: '', username: '' },
  discord: { clientId: '' },
  spotify: { clientId: '' },
  shortcuts: {
    playPause: 'Control+Alt+Shift+Space',
    next: 'Control+Alt+Shift+Right',
    previous: 'Control+Alt+Shift+Left',
  },
};

function str(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Read config.local.json fresh on every call so edits apply without a restart
 * (shortcuts excepted; those are registered at launch).
 * @returns {{ config: typeof DEFAULTS, found: boolean, error: string | null }}
 */
function loadConfig() {
  let raw = {};
  let found = false;
  let error = null;
  try {
    // Strip a UTF-8 byte-order mark: Notepad and PowerShell 5.1 often add one.
    raw = JSON.parse(fs.readFileSync(configPath(), 'utf8').replace(/^﻿/, ''));
    found = true;
  } catch (err) {
    if (err.code !== 'ENOENT') error = `config.local.json could not be read: ${err.message}`;
  }
  const lastfm = raw.lastfm || {};
  const shortcuts = raw.shortcuts || {};
  const discord = raw.discord || {};
  const spotify = raw.spotify || {};
  const spotifyId = str(spotify.clientId);
  // A Discord application ID is a numeric snowflake. It must be a quoted string:
  // as a JSON number it is too long to survive parsing intact.
  const clientId = str(discord.clientId);
  return {
    found,
    error,
    config: {
      lastfm: { apiKey: str(lastfm.apiKey), username: str(lastfm.username) },
      discord: { clientId: /^\d{15,25}$/.test(clientId) ? clientId : '' },
      spotify: { clientId: /^[0-9a-f]{32}$/i.test(spotifyId) ? spotifyId : '' },
      shortcuts: {
        playPause: str(shortcuts.playPause) || DEFAULTS.shortcuts.playPause,
        next: str(shortcuts.next) || DEFAULTS.shortcuts.next,
        previous: str(shortcuts.previous) || DEFAULTS.shortcuts.previous,
      },
    },
  };
}

module.exports = { loadConfig, configPath };
