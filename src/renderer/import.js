'use strict';

/* global eclipse, App, Drawer, Share, Wrapped, Friends, h, $, fill, toast, starRow, WEB, HERE, PHONE, TOUCH, Playback, Updates, Account, DiscordShare */

// Settings, behind your picture in the title bar: your account and friends,
// bringing ratings and listening history in from elsewhere, where music plays,
// sharing, and covers. (It was a section called Import & share, and is still
// 'import' to the rest of the app.)
(() => {
  const view = $('view-import');
  let pending = null;   // preview of a parsed import awaiting confirmation
  let busy = '';
  let lastfmUser = '';
  let discord = null;   // { prefs, status, accounts, ready } from the main process
  let coverPrefs = null; // { provider, providers } from the main process
  let playerPrefs = null; // { provider, providers, volume } from the main process
  let coversLeft = 0;
  let listening = null; // { enabled, log, imported } from the main process
  let historyBusy = false;
  let reveal = ''; // the part to scroll to once the view has loaded
  let spotifyBusy = '';  // 'connect', 'sync' or 'id' while waiting on the main process
  let spotifyIdError = '';
  let spotifyIdDraft = '';

  async function run(label, fn) {
    if (busy) return;
    busy = label;
    update(true);
    try {
      const res = await fn();
      if (res && res.ok) { pending = res; }
      else if (res && !res.canceled) toast(res.error || 'That import didn’t work');
    } finally {
      busy = '';
      update(true);
      const preview = pending && view.querySelector('.import-preview'); // what it found, and what to do with it
      if (preview) preview.scrollIntoView({ block: 'nearest' });
    }
  }

  async function commit(mode, name) {
    const p = pending;
    const res = await eclipse.imports.commit(p.token, mode, name);
    pending = null;
    if (!res.ok) { toast(res.error); update(true); return; }
    if (mode === 'profile') {
      toast(`Added ${name} (${res.count.toLocaleString()} albums). You’ll find them around your map.`);
    } else {
      const parts = [`${res.added.toLocaleString()} added`];
      if (res.rated) parts.push(`${res.rated.toLocaleString()} ratings imported`);
      if (res.kept) parts.push(`${res.kept.toLocaleString()} kept your existing rating`);
      toast(parts.join(', '));
    }
    update(true);
  }

  function previewPanel() {
    const p = pending;
    const nameInput = h('input', { class: 'text-input', value: p.name, maxlength: '80', 'aria-label': 'Profile name' });
    const what = [
      `${p.total.toLocaleString()} albums`,
      p.rated ? `${p.rated.toLocaleString()} with ratings` : '',
      p.withPlays ? `${p.withPlays.toLocaleString()} with play counts` : '',
    ].filter(Boolean).join(', ');
    return h('section', { class: 'card import-preview', 'aria-label': 'Import preview' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: `${p.format}: ${p.name}` }), h('span', { class: 'muted', text: what })),
      h('ul', { class: 'mini-list' }, p.sample.map((a) => h('li', { class: 'mini-album' },
        h('span', { class: 'result-text' }, h('span', { class: 'result-title', text: a.title }), h('span', { class: 'result-sub', text: a.artist })),
        h('span', { class: 'result-meta' }, a.rating ? starRow(a.rating, 'stars-sm') : a.plays ? `${a.plays.toLocaleString()} plays` : '')))),
      p.total > p.sample.length && h('p', { class: 'muted', text: `…and ${(p.total - p.sample.length).toLocaleString()} more.` }),
      h('div', { class: 'import-choices' },
        h('div', { class: 'choice' },
          h('h3', { text: 'Add to my library' }),
          h('p', { class: 'muted', text: 'These become your albums and ratings. Ratings you’ve already given are never overwritten.' }),
          h('button', { class: 'button button-primary', onclick: () => commit('merge') }, 'Add to my library')),
        h('div', { class: 'choice' },
          h('h3', { text: 'Keep as a profile to compare' }),
          h('p', { class: 'muted', text: 'For a friend’s taste. It stays separate and appears as rings on your map.' }),
          h('label', { class: 'field' }, h('span', { class: 'label', text: 'Name' }), nameInput),
          h('button', { class: 'button', onclick: () => commit('profile', nameInput.value.trim() || p.name) }, 'Save profile'))),
      h('div', { class: 'drawer-actions' },
        h('button', { class: 'button button-quiet', onclick: () => { eclipse.imports.cancel(p.token); pending = null; update(true); } }, 'Cancel')));
  }

  const DISCORD_STATUS = {
    off: 'Off.',
    'no-client-id': 'Needs a Discord application ID. Paste one below.',
    connecting: 'Connecting to Discord…',
    'not-running': 'Discord isn’t open. Eclipse connects when it is.',
    rejected: 'Discord didn’t accept this application ID. Check it below.',
  };

  /** Which of the Discord accounts signed in on this computer the status shows on. */
  function discordAccountField(d) {
    const { account, accountName } = d.prefs;
    if (!account && d.accounts.length < 2) return null; // nothing to choose between
    const away = account && !d.accounts.some((a) => a.id === account);
    const option = (value, text) => h('option', { value, selected: value === account, text });
    const pick = h('select', { class: 'select', id: 'discord-account' },
      option('', 'The first one Eclipse finds'),
      d.accounts.map((a) => option(a.id, a.username && a.username !== a.name ? `${a.name} (${a.username})` : a.name)),
      away && option(account, `${accountName || 'Chosen account'} (not signed in)`));
    pick.addEventListener('change', async () => {
      discord = await eclipse.discord.setAccount(pick.value);
      update(true);
      const el = $('discord-account');
      if (el) el.focus();
    });
    return h('div', { class: 'field discord-app' },
      h('label', { class: 'label', for: 'discord-account', text: 'Show on' }), pick);
  }

  const DISCORD_APP_NOTES = {
    builtin: 'Uses Eclipse’s own Discord app. To show a different name or artwork, paste the Application ID of an app you made in the Discord Developer Portal.',
    app: 'Uses your own Discord app. Its name and artwork show in your status.',
    config: 'Uses the application ID from config.local.json. One saved here takes its place.',
    none: 'Paste the Application ID of an app you made in the Discord Developer Portal. The README explains how.',
  };
  let discordIdError = '';
  let discordIdDraft = ''; // what you typed, kept when it can't be saved

  /** Your own Discord application ID, or Eclipse's. */
  function discordAppField(d) {
    const app = d.app || { source: 'none', clientId: '' };
    const input = h('input', {
      class: 'text-input', id: 'discord-client-id', inputmode: 'numeric', maxlength: '32', spellcheck: 'false',
      value: discordIdError ? discordIdDraft : app.source === 'app' ? app.clientId : '',
      placeholder: app.source === 'builtin' ? 'Eclipse’s app' : app.source === 'config' ? app.clientId : 'Application ID',
      'aria-label': 'Discord application ID', 'aria-describedby': 'discord-app-note',
    });
    const save = async (value) => {
      const res = await eclipse.discord.setClientId(value);
      if (res && res.ok) { discord = res; discordIdError = ''; } else { discordIdError = (res && res.error) || 'Couldn’t save the application ID.'; discordIdDraft = value; }
      update(true);
      const el = $('discord-client-id');
      if (el) el.focus();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(input.value); });
    return h('div', { class: 'field discord-app' },
      h('span', { class: 'label', text: 'Discord application' }),
      h('div', { class: 'inline-form' }, input,
        h('button', { class: 'button', onclick: () => save(input.value) }, 'Save'),
        app.source === 'app' && d.hasDefault && h('button', { class: 'button button-quiet', onclick: () => save('') }, 'Use Eclipse’s')),
      h('p', { class: 'source-how', id: 'discord-app-note', role: discordIdError ? 'alert' : null, text: discordIdError || DISCORD_APP_NOTES[app.source] || '' }));
  }

  // The web app on a home screen: Chrome and Edge offer it through an event, Safari only through its Share menu.
  let installOffer = null;
  if (WEB) {
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installOffer = e; update(true); });
    window.addEventListener('appinstalled', () => { installOffer = null; update(true); });
  }
  function installCard() {
    if (!WEB || window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) return null; // not a page, or already installed
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!installOffer && !TOUCH.matches) return null; // a computer's browser that hasn't offered: nothing to point at
    const gain = 'Eclipse then opens from its own icon, full screen, and works without a connection.';
    const how = installOffer ? gain.replace('then ', '')
      : apple ? `In Safari, tap the Share button, then “Add to Home Screen”. ${gain} It also keeps your library safe: Safari can clear what a site has saved after a week without a visit, but not an app on the home screen.`
        : `In your browser’s menu, choose “Install app” or “Add to Home screen”. ${gain}`;
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: TOUCH.matches ? 'Add Eclipse to your home screen' : 'Install Eclipse' })),
      h('p', { class: 'muted', text: how }),
      installOffer && h('div', { class: 'drawer-actions' }, h('button', {
        class: 'button button-primary',
        onclick: async () => { const offer = installOffer; installOffer = null; offer.prompt(); await offer.userChoice.catch(() => {}); update(true); },
      }, 'Install')));
  }

  function discordCard() {
    const d = discord;
    // The status is set through the Discord app on a computer, which a page can't reach.
    if (!d || WEB) return null;
    const { prefs, status } = d;
    const set = async (key, value) => {
      discord = await eclipse.discord.set({ [key]: value });
      update(true);
      const box = view.querySelector(`[data-pref="${key}"]`);
      if (box) box.focus();
    };
    const check = (key, label, hint, disabled) => {
      const box = h('input', { type: 'checkbox', 'data-pref': key, checked: prefs[key], disabled });
      box.addEventListener('change', () => set(key, box.checked));
      return h('label', { class: 'share-check' }, box,
        h('span', {}, h('span', { text: label }), h('span', { class: 'share-hint', text: hint })));
    };
    const statusText = status.state === 'connected'
      ? `Connected${status.user ? ` as ${status.user}` : ''}. Your status shows on your Discord profile.`
      : status.state === 'no-account'
        ? `${prefs.accountName || 'The account you chose'} isn’t signed in to Discord on this computer. Your status waits until it is, and doesn’t show on another account.`
        : DISCORD_STATUS[status.state] || '';
    return h('section', { class: 'card discord-status-card', 'aria-label': 'Discord status' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Discord status' })),
      h('p', { class: 'muted', text: 'Show what you’re listening to, or what you’re doing in Eclipse, on your Discord profile. Needs the Discord desktop app.' }),
      h('div', { class: 'check-list' },
        check('enabled', 'Show Eclipse on my Discord profile', 'Off until you turn it on. Turning it off clears your status.', !d.ready && !prefs.enabled),
        check('showListening', 'Show what’s playing', 'The track from Windows media controls, from Spotify, a browser or Media Player, when its album or the song is in your library. Otherwise your status shows the view you have open.', !prefs.enabled),
        check('showRatings', 'Show my rating', 'Your stars for the album that’s playing, if you’ve rated it.', !prefs.enabled || !prefs.showListening)),
      h('p', { class: 'muted', role: 'status', text: statusText }),
      discordAccountField(d),
      discordAppField(d));
  }

  const COVER_NOTES = {
    caa: 'From MusicBrainz’s archive. Matches the exact album, but some have no art.',
    itunes: 'Sharp, up to 1200 px, and covers most albums in the Apple Music store.',
    deezer: 'Up to 1000 px and covers most albums on Deezer.',
  };

  function coversCard() {
    if (!coverPrefs) return null;
    const { provider, providers } = coverPrefs;
    const entries = Object.entries(providers);
    const pick = async (key) => {
      if (key === coverPrefs.provider) return;
      const res = await eclipse.covers.setProvider(key);
      if (res && res.ok) coverPrefs = res;
      update(true);
      const btn = view.querySelector(`.covers-choice[data-key="${key}"]`);
      if (btn) btn.focus();
    };
    const group = h('div', { class: 'share-choices covers-choices', role: 'radiogroup', 'aria-label': 'Get covers from' },
      entries.map(([key, label]) => h('button', {
        class: 'share-choice covers-choice', role: 'radio', 'data-key': key,
        'aria-checked': key === provider ? 'true' : 'false', tabindex: key === provider ? '0' : '-1',
        onclick: () => pick(key),
      }, h('span', { class: 'share-choice-name', text: label }), h('span', { class: 'share-choice-note', text: COVER_NOTES[key] || '' }))));
    group.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = entries.findIndex(([key]) => key === coverPrefs.provider);
      pick(entries[(i + step + entries.length) % entries.length][0]);
    });
    return h('section', { class: 'card', 'aria-label': 'Album covers' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Album covers' }),
        coversLeft > 0 && h('span', { class: 'muted', text: `Updating ${coversLeft.toLocaleString()} cover${coversLeft === 1 ? '' : 's'}…` })),
      h('p', { class: 'muted', text: 'Where Eclipse gets covers for your albums. When this source has none, the others are tried. Covers you picked yourself never change. To change one album’s cover, open it and click Change cover.' }),
      group);
  }

  // Where music that's out plays when you drop a record on the player.
  const PLAYER_NOTES = {
    spotify: 'Opens the album or song in the Spotify app. With Spotify sync connected, Eclipse finds the exact one.',
    apple: 'Opens the album or song in Apple Music.',
    deezer: 'Opens the album or song on Deezer.',
    youtube: 'Opens the album when MusicBrainz links it, otherwise a search.',
  };
  function playerCard() {
    if (!playerPrefs) return null;
    const entries = Object.entries(playerPrefs.providers);
    const pick = async (key) => {
      if (key === playerPrefs.provider) return;
      const res = await eclipse.playback.setPrefs({ provider: key });
      if (res && res.ok) { playerPrefs = res; Playback.provider = res.providers[res.provider]; }
      update(true);
      Drawer.refresh(true);
      const btn = view.querySelector(`.player-choice[data-key="${key}"]`);
      if (btn) btn.focus();
    };
    const group = h('div', { class: 'share-choices covers-choices', role: 'radiogroup', 'aria-label': 'Play released music in' },
      entries.map(([key, label]) => h('button', {
        class: 'share-choice player-choice', role: 'radio', 'data-key': key,
        'aria-checked': key === playerPrefs.provider ? 'true' : 'false', tabindex: key === playerPrefs.provider ? '0' : '-1',
        onclick: () => pick(key),
      }, h('span', { class: 'share-choice-name', text: label }), h('span', { class: 'share-choice-note', text: PLAYER_NOTES[key] || '' }))));
    group.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = entries.findIndex(([key]) => key === playerPrefs.provider);
      pick(entries[(i + step + entries.length) % entries.length][0]);
    });
    return h('section', { class: 'card', 'aria-label': 'Playing music' },
      h('p', { class: 'muted', text: `${TOUCH.matches ? 'Hold a record, then drop it on the player' : 'Drag a record onto the player'} to play it. Music that’s out plays in the service you choose here${WEB ? '' : ', and Eclipse follows along'}. Songs you have files for play in Eclipse itself, and so does an unreleased single added from SoundCloud or YouTube.` }),
      group);
  }

  const day = (t) => new Date(t).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  const took = (info) => { if (info && info.log) listening = info; };

  /** A button that asks for a second click before it does something that can't be undone. */
  function armed(label, onConfirm) {
    let ready = false;
    const btn = h('button', {
      class: 'button button-quiet',
      onclick: () => {
        if (!ready) { ready = true; btn.textContent = 'Click again to confirm'; return; }
        onConfirm();
      },
    }, label);
    return btn;
  }

  // Imported histories, by the source name the main process files them under.
  const HISTORY_SOURCES = [
    {
      id: 'spotify', name: 'Spotify', title: 'Spotify extended streaming history',
      desc: 'Every play with its date, back to when your account began. It fills in the months before the log started.',
      how: 'On spotify.com: Account → Privacy → Download your data → “Extended streaming history”. Spotify emails it within a few days. Choose all the Streaming_History_Audio files at once.',
      none: 'No plays in those files. Choose the Streaming_History_Audio files from Spotify’s extended streaming history.',
    },
    {
      id: 'apple', name: 'Apple Music', title: 'Apple Music play activity',
      desc: 'Every play with its date and time, from Apple’s copy of your data. It fills in the months before the log started.',
      how: 'On privacy.apple.com, sign in → Request a copy of your data → “Apple Media Services information”. Apple emails a link within about a week. In the Apple Music Activity folder, choose Apple Music Play Activity.csv together with Apple Music Library Tracks.json, which fills in artists the activity file leaves out.',
      none: 'No plays in those files. Choose Apple Music Play Activity.csv and Apple Music Library Tracks.json from the Apple Music Activity folder.',
    },
  ];

  const when = (t) => new Date(t).toLocaleString('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  /** Spotify sync: recently played tracks from any device, while Eclipse is open. Optional; off until connected. */
  function spotifySyncPart(l) {
    const sp = l.spotify || {};
    const syncedCount = (l.synced && l.synced.count) || 0;
    const act = async (label, fn) => {
      if (spotifyBusy) return;
      spotifyBusy = label;
      update(true);
      try {
        const res = await fn();
        if (res && res.info) took(res.info);
        return res;
      } finally {
        spotifyBusy = '';
        update(true);
      }
    };
    const saveId = async (value) => {
      const res = await act('id', () => eclipse.listening.spotifyClientId(value));
      if (res && res.ok) { spotifyIdError = ''; spotifyIdDraft = ''; } else { spotifyIdError = (res && res.error) || 'Couldn’t save the Client ID.'; spotifyIdDraft = value; }
      update(true);
    };
    const connect = async () => {
      const res = await act('connect', () => eclipse.listening.spotifyConnect());
      if (res && res.ok) toast('Spotify connected');
      else if (res && res.error && !/canceled/i.test(res.error)) toast(res.error);
    };
    const children = [
      h('h3', { class: 'source-title', text: 'Spotify sync' }),
      h('p', { class: 'muted', text: 'Adds what you play on Spotify on any device, your phone included, while Eclipse is open: when it starts and every 15 minutes. Spotify only shares your last 50 plays, so open Eclipse at least once a day to catch everything, and use the extended streaming history below for the rest. Each play counts as the whole track.' }),
    ];
    if (!sp.connected) {
      const input = h('input', {
        class: 'text-input', id: 'spotify-client-id', maxlength: '40', spellcheck: 'false',
        value: spotifyIdError ? spotifyIdDraft : '', placeholder: sp.hasClientId ? 'Client ID saved' : 'Client ID',
        'aria-label': 'Spotify Client ID', 'aria-describedby': 'spotify-id-note',
      });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveId(input.value); });
      children.push(
        h('p', { class: 'source-how', text: `Spotify needs an app of your own to sign in to, which is free. In the Spotify Developer Dashboard, click Create app. Add ${sp.redirectUri || 'http://127.0.0.1:43827/callback'} as a Redirect URI and tick Web API. Then copy the Client ID from the app’s settings and paste it here. If someone else made the app, they add you under User Management.` }),
        h('div', { class: 'inline-form' }, input,
          h('button', { class: 'button', disabled: Boolean(spotifyBusy), onclick: () => saveId(input.value) }, 'Save'),
          h('button', { class: 'button button-quiet', onclick: () => eclipse.openExternal('https://developer.spotify.com/dashboard') }, 'Open dashboard')),
        spotifyIdError && h('p', { class: 'source-how', id: 'spotify-id-note', role: 'alert', text: spotifyIdError }),
        h('div', { class: 'history-row' },
          h('button', { class: 'button button-primary', disabled: !sp.hasClientId || (Boolean(spotifyBusy) && spotifyBusy !== 'connect'), onclick: connect },
            sp.status === 'signing-in' ? 'Open the sign-in again' : 'Connect Spotify…'),
          sp.status === 'signing-in' && h('p', { class: 'muted', role: 'status', text: WEB ? 'Finish signing in to Spotify in the window that opened.' : 'Finish signing in to Spotify in your browser.' }),
          syncedCount > 0 && h('p', { class: 'muted', text: `${syncedCount.toLocaleString()} synced plays kept.` }),
          syncedCount > 0 && armed('Remove synced plays', async () => { await act('remove', () => eclipse.listening.spotifyDisconnect(true)); toast('Synced Spotify plays removed'); })));
    } else {
      const parts = [
        sp.user ? `Connected as ${sp.user}.` : 'Connected.',
        sp.status === 'syncing' ? 'Syncing…' : sp.lastSync ? `Last synced ${when(sp.lastSync)}.` : '',
        syncedCount ? `${syncedCount.toLocaleString()} plays synced since ${day(l.synced.from)}.` : '',
      ].filter(Boolean).join(' ');
      // The web app can show what the account is playing right now. A sign-in from before it could has to be made again.
      if (sp.showsPlaying === 'yes') children.push(h('p', { class: 'source-how', text: 'Home also shows what your Spotify account is playing right now, on any device, while Eclipse is open. It only shows it: to pause or skip, use Spotify.' }));
      if (sp.showsPlaying === 'reconnect') {
        children.push(h('div', { class: 'history-row' },
          h('p', { class: 'muted', text: 'Eclipse can also show what your Spotify account is playing right now. Spotify has to be asked for that once more.' }),
          h('button', { class: 'button', disabled: Boolean(spotifyBusy) && spotifyBusy !== 'connect', onclick: connect }, 'Connect again…')));
      }
      children.push(
        h('div', { class: 'history-row' },
          h('p', { class: 'muted', role: 'status', text: parts }),
          h('button', { class: 'button', disabled: Boolean(spotifyBusy) || sp.status === 'syncing', onclick: async () => {
            const res = await act('sync', () => eclipse.listening.spotifySync());
            if (res && res.ok) toast(res.added ? `${res.added.toLocaleString()} new plays from Spotify` : 'Nothing new from Spotify');
            else if (res && res.error) toast(res.error);
          } }, spotifyBusy === 'sync' ? 'Syncing…' : 'Sync now'),
          armed('Disconnect', async () => { await act('off', () => eclipse.listening.spotifyDisconnect(false)); toast('Spotify disconnected. Synced plays are kept.'); }),
          armed('Disconnect and remove plays', async () => { await act('off', () => eclipse.listening.spotifyDisconnect(true)); toast('Spotify disconnected and synced plays removed'); })),
        sp.gapFrom > 0 && h('p', { class: 'source-how', text: `More than 50 plays happened between ${when(sp.gapFrom)} and ${when(sp.gapTo)} while Eclipse was closed, so some may be missing. Importing your extended streaming history fills them in.` }));
    }
    if (sp.error) children.push(h('p', { class: 'source-how', role: 'alert', text: sp.error }));
    return h('div', { class: 'history-import' }, children);
  }

  /** The play log and imported Spotify and Apple Music history: what Wrapped's listening slides and per-track play counts are built from. */
  function listeningCard() {
    const l = listening;
    if (!l) return null;
    const box = h('input', { type: 'checkbox', 'data-pref': 'listening-log', checked: l.enabled });
    box.addEventListener('change', async () => {
      took(await eclipse.listening.setLog(box.checked));
      update(true);
      const again = view.querySelector('[data-pref="listening-log"]');
      if (again) again.focus();
    });
    const importHistory = async (src) => {
      if (historyBusy) return;
      historyBusy = src.id;
      update(true);
      try {
        const res = await eclipse.listening.importHistory(src.id);
        if (res && res.ok) {
          took(res.info);
          const said = !res.found ? src.none
            : res.added ? `${res.added.toLocaleString()} plays imported`
              : 'Those plays were already imported.';
          toast([said, ...(res.notes || [])].join('. '));
        } else if (res && !res.canceled) toast(res.error || 'That history couldn’t be read');
      } finally {
        historyBusy = false;
        update(true);
      }
    };
    const remindBox = h('input', { type: 'checkbox', 'data-pref': 'listening-remind', checked: l.remind !== false });
    remindBox.addEventListener('change', async () => {
      took(await eclipse.listening.setRemind(remindBox.checked));
      update(true);
      const again = view.querySelector('[data-pref="listening-remind"]');
      if (again) again.focus();
    });
    const sources = (l.imported && l.imported.sources) || {};
    const historyImport = (src) => {
      const imp = sources[src.name] || { count: 0 };
      return h('div', { class: 'history-import' },
        h('h3', { class: 'source-title', text: src.title }),
        h('p', { class: 'muted', text: src.desc }),
        h('p', { class: 'source-how', text: `${src.how} Inside the dates an import covers, ${src.name} plays come from the import; plays logged from other apps are kept.` }),
        h('div', { class: 'history-row' },
          h('button', { class: 'button', disabled: Boolean(historyBusy), onclick: () => importHistory(src) }, historyBusy === src.id ? 'Reading…' : imp.count ? 'Add more files…' : 'Choose files…'),
          imp.count > 0 && h('p', { class: 'muted', text: `${imp.count.toLocaleString()} plays, ${day(imp.from)} to ${day(imp.to)}.` }),
          imp.count > 0 && armed('Remove', async () => { took(await eclipse.listening.clearImport(src.name)); update(true); toast(`Imported ${src.name} history removed`); })));
    };
    const logLine = l.log.count
      ? `${l.log.count.toLocaleString()} play${l.log.count === 1 ? '' : 's'} logged since ${day(l.log.from)}.`
      : l.enabled ? 'Nothing logged yet.' : 'Nothing logged.';
    return h('section', { class: 'card', 'aria-label': 'Listening history' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Listening history' }), h('span', { class: 'muted', text: `Stays on ${HERE}` })),
      h('p', { class: 'muted', text: 'What you play is what your Wrapped’s listening slides, and the play counts beside each album’s tracks, are made from. Eclipse can keep its own log and can read your Spotify and Apple Music history.' }),
      h('div', { class: 'check-list' },
        h('label', { class: 'share-check' }, box,
          h('span', {}, h('span', { text: 'Keep a log of what I play' }),
            h('span', { class: 'share-hint', text: WEB ? 'Saves the track, artist, album and how long you listened, for what you play in Eclipse. A play counts after 30 seconds. Turning this off stops new entries and keeps the ones you have.'
              : 'Saves the track, artist, album, app and how long you listened, for anything that shows in Windows media controls. A play counts after 30 seconds. Turning this off stops new entries and keeps the ones you have.' })))),
      h('div', { class: 'history-row' },
        h('p', { class: 'muted', role: 'status', text: logLine }),
        l.log.count > 0 && armed('Clear log', async () => { took(await eclipse.listening.clearLog()); update(true); toast('Play log cleared'); })),
      spotifySyncPart(l),
      HISTORY_SOURCES.map(historyImport),
      h('div', { class: 'history-import' },
        h('label', { class: 'share-check' }, remindBox,
          h('span', {}, h('span', { text: 'Remind me in November' }),
            h('span', { class: 'share-hint', text: 'A note in the Library to request your Spotify and Apple Music history, which take days to arrive, in time for Wrapped on December 1.' })))));
  }

  function sourceCard(title, desc, how, action) {
    return h('section', { class: 'source' },
      h('h3', { class: 'source-title', text: title }),
      h('p', { class: 'muted', text: desc }),
      how && h('p', { class: 'source-how', text: how }),
      action);
  }

  /** Profiles you imported, to compare with. */
  function savedCard() {
    if (!App.saved.length) return null;
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Saved profiles' }), h('span', { class: 'muted', text: 'Find them around your map' })),
      h('ul', { class: 'profile-list' }, App.saved.map((p) => {
        const rated = p.albums.filter((a) => a.rating).length;
        const pendingTags = p.albums.filter((a) => a.enrich === 'pending').length;
        let armed = false;
        const remove = h('button', {
          class: 'button button-quiet',
          onclick: () => {
            if (!armed) { armed = true; remove.textContent = 'Click again to remove'; return; }
            eclipse.imports.removeProfile(p.id);
          },
        }, 'Remove');
        return h('li', { class: 'profile-row' },
          h('div', { class: 'result-text' },
            h('span', { class: 'result-title', text: p.name }),
            h('span', { class: 'result-sub', text: [p.source, `${p.albums.length.toLocaleString()} albums`, rated ? `${rated.toLocaleString()} rated` : '', pendingTags ? `tagging ${pendingTags.toLocaleString()}` : ''].filter(Boolean).join(', ') })),
          remove);
      })));
  }

  // ---- The page: its parts down the side, and the way back out ----------------
  const index = h('nav', { class: 'set-index', 'aria-label': 'Parts of Settings' });
  const body = h('div', { class: 'set-body' });
  const frame = h('div', { class: 'set' },
    h('header', { class: 'set-head' }, h('h1', { class: 'view-title', text: 'Settings' }), h('button', { class: 'button', onclick: () => close() }, 'Close')),
    index, body);
  /** Back to the section it was opened over. */
  function close() { App.show(App.from || 'home'); $('me').focus({ preventScroll: true }); }
  function goTo(id) { const el = view.querySelector(`#set-${id}`); if (!el) return; el.scrollIntoView({ block: 'start' }); el.querySelector('.set-title').focus({ preventScroll: true }); mark(id); }
  /** Say which part is being read: the last whose top has gone by, or `at`. */
  function mark(at) {
    const top = view.getBoundingClientRect().top + 120; const all = [...body.querySelectorAll('.set-part')]; const end = view.scrollTop + view.clientHeight >= view.scrollHeight - 4;
    const on = at || (all.filter((el, i) => !i || el.getBoundingClientRect().top <= top || (end && el === all[all.length - 1])).pop() || { id: '' }).id.slice(4);
    for (const b of index.children) {
      if (b.dataset.part !== on) { b.removeAttribute('aria-current'); continue; }
      b.setAttribute('aria-current', 'true');
      if (PHONE.matches) index.scrollLeft = b.offsetLeft - (index.clientWidth - b.offsetWidth) / 2; // the line of parts slides along with the page
    }
  }
  let marked = 0;
  view.addEventListener('scroll', () => { if (!marked) marked = requestAnimationFrame(() => { marked = 0; mark(); }); }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || App.active !== 'import' || Drawer.isOpen || Wrapped.isOpen || document.querySelector('dialog[open]') || e.target.closest('input, textarea, select')) return;
    close();
  }, true);

  function update(force = false) {
    // Library changes arrive every few seconds while genres are tagged; don't
    // rebuild the form under someone typing a username or profile name.
    const typing = view.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    if (typing && force !== true) return;
    const s = App.settings || {};
    if (!lastfmUser && s.lastfmUser) lastfmUser = s.lastfmUser;
    const userInput = h('input', { class: 'text-input', placeholder: 'Last.fm username', value: lastfmUser, maxlength: '64', 'aria-label': 'Last.fm username' });
    userInput.addEventListener('input', () => { lastfmUser = userInput.value; });
    const goLastfm = () => run('lastfm', () => eclipse.imports.lastfm(userInput.value));
    userInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') goLastfm(); });
    // The Windows app reads the Last.fm key from config.local.json; the web app has no such file, so it's typed in here.
    const keyInput = h('input', { class: 'text-input', placeholder: 'Last.fm API key', maxlength: '32', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Last.fm API key' });
    const saveKey = async (key) => {
      const res = await eclipse.settings.setLastfmKey(key);
      if (!res || !res.ok) { toast((res && res.error) || 'Couldn’t save the key.'); return; }
      App.settings = await eclipse.settings.get();
      toast(key.trim() ? 'Last.fm key saved' : 'Last.fm key removed');
      update(true);
    };
    keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(keyInput.value); });

    // The hint tells the parser which source the user picked (AOTY's 0–100 scale).
    const fileButton = (label, hint = '') => h('button', {
      class: 'button', disabled: Boolean(busy),
      onclick: () => run(`file:${hint}:${label}`, () => eclipse.imports.file(hint)),
    }, busy === `file:${hint}:${label}` ? 'Reading…' : label);

    const parts = [];
    /** One of the parts Settings is in. One with nothing in it here isn't shown. */
    const part = (id, title, ...cards) => { const has = cards.filter(Boolean); if (has.length) parts.push({ id, title, el: h('section', { class: 'set-part', id: `set-${id}`, 'aria-labelledby': `set-${id}-title` }, h('h2', { class: 'set-title', id: `set-${id}-title`, tabindex: '-1', text: title }), has) }); };

    part('account', 'Account and friends', Account.card(), Friends.card(), savedCard());
    part('music', 'Bring music in',
      pending ? previewPanel() : null,
      h('div', { class: 'sources' },
        sourceCard('Last.fm', 'Your most-played albums (or a friend’s), with play counts. Good for seeding the map with what you actually listen to.',
          `${s.lastfmReady ? '' : WEB ? 'Needs a Last.fm API key: paste yours here and it’s kept in this browser. ' : 'Needs a Last.fm API key in config.local.json. '}Last.fm only allows this for keys owned by a Pro member.`,
          WEB && !s.lastfmReady
            ? h('div', { class: 'inline-form' }, keyInput, h('button', { class: 'button', onclick: () => saveKey(keyInput.value) }, 'Save key'))
            : h('div', { class: 'inline-form' }, userInput,
              h('button', { class: 'button', disabled: Boolean(busy) || !s.lastfmReady, onclick: goLastfm }, busy === 'lastfm' ? 'Loading…' : 'Import'),
              WEB && h('button', { class: 'button button-quiet', onclick: () => saveKey('') }, 'Remove key'))),
        sourceCard('RateYourMusic', 'Every rating and review from your RYM export, on the same half-star scale.',
          'On RYM: your profile → “Export your data” → download the CSV.', fileButton('Choose CSV…')),
        sourceCard('Album of the Year', 'Your AOTY ratings and reviews. The 0–100 scores become half stars: 85 is 4½★, 100 is 5★.',
          'On albumoftheyear.org, sign in, open Settings and export your ratings as a CSV.', fileButton('Choose CSV…', 'aoty')),
        sourceCard('Spotify', 'Saved albums from “Your Library”, or play counts per album from your streaming history.',
          'spotify.com → Account → Privacy settings → Download your data. Choose YourLibrary.json or a Streaming_History_Audio file.', fileButton('Choose JSON…')),
        sourceCard('Apple Music', 'The albums in your Apple Music library, with your play counts, or play counts per album from your play activity.',
          'privacy.apple.com → Request a copy of your data → “Apple Media Services information”. In the Apple Music Activity folder, choose Apple Music Library Tracks.json or Apple Music Play Activity.csv.', fileButton('Choose file…', 'apple')),
        sourceCard('Spreadsheet', 'Any CSV with artist and album columns. Rating, score, year and play-count columns are picked up too. 5-star, 10-point and 100-point scales all work.',
          'A scrobble or listening-history CSV (one row per play, with a track column) becomes play counts per album.', fileButton('Choose CSV…')),
        sourceCard('Eclipse profile', `A taste profile a friend exported from Eclipse. Import it to compare, or to move your library to another ${WEB ? 'device' : 'computer'}.`,
          null, fileButton('Choose profile…'))));
    part('playing', 'Playing music', playerCard());
    part('sharing', 'Sharing and Discord',
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Share your taste' })),
        h('p', { class: 'muted', text: 'Make an image card to post or send: Story, Square or Wide, in dark or light. Albums have their own Share button in the album panel.' }),
        h('div', { class: 'share-row' },
          Share.button('profile', {}, 'Taste profile card'),
          Share.button('map', {}, 'Taste map card'),
          App.profiles.length > 0 && Share.button('compare', { profileId: App.profiles[0].id }, 'Taste match card')),
        h('p', { class: 'muted', text: `Or export your ${App.albums.length.toLocaleString()} albums, ratings and genres as an Eclipse profile file. Send it to a friend so they can compare with you on their map. Reviews stay private and aren’t included.` }),
        h('div', { class: 'drawer-actions' },
          h('button', {
            class: 'button button-primary', disabled: !App.albums.length,
            onclick: async () => {
              const res = await eclipse.imports.exportProfile('My taste');
              if (res.ok) toast('Profile exported');
              else if (!res.canceled) toast(res.error || 'Export failed');
            },
          }, 'Export profile…'))),
      DiscordShare.card(),
      discordCard());
    part('covers', 'Covers and listening history', coversCard(), listeningCard());

    fill(index, parts.map((p) => h('button', { 'data-part': p.id, onclick: () => goTo(p.id) }, p.title)));
    fill(body, parts.map((p) => p.el),
      installCard(),
      h('p', { class: 'footnote' }, WEB
        ? 'Your library is saved in this browser, on this device, with your play log and Wrapped beside it. Clearing this site’s data in the browser removes it. Album details and genres come from MusicBrainz; cover art from the Cover Art Archive, Apple Music or Deezer.'
        : `Your library is saved on this computer at ${s.dataFile || 'your app data folder'}, with your play log and Wrapped beside it. Settings and keys go in ${s.configFile || 'config.local.json'}. Album details and genres come from MusicBrainz; cover art from the Cover Art Archive, Apple Music or Deezer.`),
      Updates.line());
    if (!frame.isConnected) fill(view, frame);
    mark();
  }

  App.register('import', {
    update: () => update(false),
    async activate() {
      view.scrollTop = 0;
      let status;
      [App.settings, discord, coverPrefs, status, listening, playerPrefs] = await Promise.all([eclipse.settings.get(), eclipse.discord.get(), eclipse.covers.prefs(), eclipse.enrich.get(), eclipse.listening.get(), eclipse.playback.prefs()]);
      coversLeft = (status && status.covers) || 0;
      update(true);
      DiscordShare.look(); // the owner may have set Discord up meanwhile: its card redraws when the site answers
      const el = reveal && view.querySelector(reveal); reveal = '';
      if (el) el.scrollIntoView({ block: 'start' });
    },
    close,
    /** Open Settings at one of its parts: account, music, playing, sharing or covers. */
    open(part) { reveal = `#set-${part}`; App.show('import'); },
    /** Open this view at Listening history (from the November reminder). */
    showListening() {
      reveal = '[aria-label="Listening history"]';
      App.show('import');
    },
  });

  eclipse.enrich.onStatus((s) => {
    const left = (s && s.covers) || 0;
    if (left === coversLeft) return;
    coversLeft = left;
    if (App.active === 'import') update();
  });

  eclipse.listening.onChange((info) => {
    const was = listening;
    listening = info;
    // A new play only moves a count; redraw when someone is looking, and not under a half-clicked button.
    if (App.active !== 'import' || historyBusy) return;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (was && was.log.count === info.log.count && was.imported.count === info.imported.count && was.enabled === info.enabled
      && same(was.spotify, info.spotify) && same(was.synced, info.synced)) return;
    if (view.querySelector('.history-row .button-quiet:focus')) return;
    update();
  });

  // Sync says how it's doing every few minutes: only the account's own card is redrawn, and not under someone typing in it.
  const redrawCard = (cls, make) => (force) => {
    if (App.active !== 'import') return;
    const old = view.querySelector(cls);
    if (!old) { if (make()) update(force === true); return; }
    if (force !== true && old.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'checkbox') return;
    const next = make();
    // A button that was in use keeps the keyboard's place.
    const at = old.contains(document.activeElement) ? [...old.querySelectorAll('button, input, select')].indexOf(document.activeElement) : -1;
    if (next) old.replaceWith(next); else { old.remove(); update(); }
    if (next && at >= 0) { const again = next.querySelectorAll('button, input, select')[at]; if (again) again.focus({ preventScroll: true }); }
  };
  const redrawDiscord = redrawCard('.discord-status-card', () => discordCard());
  eclipse.discord.onChange((info) => { discord = info; redrawDiscord(); });
  // Back from Discord, maybe with another account signed in there.
  window.addEventListener('focus', () => { if (App.active === 'import' && !WEB) eclipse.discord.get(); });
  Account.onChange(redrawCard('.account-card', () => Account.card()));
  // Friends come and go, and put songs on: only their card is redrawn.
  Friends.onChange(redrawCard('.friends-card', () => Friends.card()));
  DiscordShare.onChange(redrawCard('.discord-share-card', () => DiscordShare.card()));
})();
