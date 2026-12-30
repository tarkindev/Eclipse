'use strict';

/* global eclipse, App, Friends, h, toast, WEB */

// Your account: the card at the top of Settings (signing in, how sync
// is doing, the owner's invite links), and the two questions that come with
// it: what to do with a library that's already on a device you sign in on,
// and whether it stays when you sign out.
// eslint-disable-next-line no-unused-vars
const Account = (() => {
  let info = null;
  let renaming = false;
  let waitingOn = '';   // the button whose answer is on its way
  let greeted = false;
  let pointed = false;  // Settings has been opened for an invite or a sign-in that went wrong
  let invitesAt = 0;    // when the invite list was last asked for
  const listeners = new Set();

  const sheet = h('dialog', { class: 'song-sheet account-sheet', 'aria-labelledby': 'account-sheet-title' });
  document.body.append(sheet);
  let mustAnswer = false; // the question can't be closed without choosing
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  sheet.addEventListener('cancel', (e) => { if (mustAnswer) e.preventDefault(); });
  sheet.addEventListener('click', (e) => { if (e.target === sheet && !mustAnswer) sheet.close(); });
  sheet.addEventListener('close', () => { sheet.replaceChildren(); sheet.dataset.for = ''; });

  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '');
  const day = (t) => new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

  function ago(t) {
    const min = Math.round((Date.now() - t) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${plural(min, 'minute', 'minutes')} ago`;
    return new Date(t).toLocaleString('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function syncLine(s) {
    if (s.state === 'syncing') return 'Syncing…';
    if (s.state === 'offline') return s.waiting ? 'Offline. What you’ve changed here syncs when Eclipse’s site can be reached.' : 'Offline. Nothing here is waiting to sync.';
    if (s.state === 'error') return `Couldn’t sync: ${s.error} Eclipse will try again.`;
    return s.at ? `In sync. Last checked ${ago(s.at)}.` : 'Not synced yet.';
  }

  /** Run an account call from a button, showing which one is busy and saying what went wrong. */
  async function act(name, fn, done = '') {
    if (waitingOn) return null;
    waitingOn = name;
    changed();
    try {
      const res = await fn();
      if (res && res.ok === false) toast(res.error || 'That didn’t work.');
      else if (done) toast(done);
      return res;
    } catch (err) {
      toast('That didn’t work.');
      return null;
    } finally {
      waitingOn = '';
      changed();
    }
  }

  /** A button that asks for a second click before it does something that can't be undone. */
  function armed(label, confirm, onConfirm, cls = 'button button-quiet') {
    let ready = false;
    const btn = h('button', { class: cls, onclick: () => { if (!ready) { ready = true; btn.textContent = confirm; return; } onConfirm(); } }, label);
    return btn;
  }

  const choice = (button, hint) => h('div', { class: 'account-choice' }, button, h('p', { class: 'muted', text: hint }));
  const sheetTop = (title, closable) => h('div', { class: 'share-top' },
    h('h2', { class: 'share-title', id: 'account-sheet-title', text: title }),
    closable && h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: () => sheet.close() },
      h('svg', { viewBox: '0 0 24 24', width: '18', height: '18', 'aria-hidden': 'true' },
        h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }))));

  /** Signed in where there's already a library that isn't this account's. */
  function ask() {
    const a = info.asking;
    const name = info.account.name;
    const here = a.albums ? plural(a.albums, 'album', 'albums') : 'listening history';
    const decide = (what) => async () => { sheet.close(); await eclipse.account.decide(what); };
    mustAnswer = true;
    sheet.dataset.for = 'asking';
    sheet.replaceChildren(
      sheetTop('This device already has a library', false),
      h('p', { class: 'muted', text: `You’re signed in as ${name}. There ${a.albums === 1 ? 'is' : 'are'} ${here} on this device${a.other ? ' that came from another account' : ''}, and ${a.accountEmpty ? 'your account has nothing in it yet' : 'your account has a library of its own'}.` }),
      h('div', { class: 'account-choices' },
        choice(h('button', { class: 'button button-primary', onclick: decide('combine') }, 'Combine them'),
          'Everything from both ends up in your account and on this device. An album that’s in both keeps its newer rating and review.'),
        choice(armed('Use my account’s library', 'Click again to replace what’s here', decide('replace'), 'button'),
          `What’s on this device is removed, and your account’s library takes its place.${WEB ? ' Music files copied into this browser go too.' : ''}`),
        choice(h('button', { class: 'button button-quiet', onclick: decide('cancel') }, 'Sign out'),
          'Nothing changes on this device or in your account.')));
    if (!sheet.open) sheet.showModal();
  }

  /** Sign out: does the library stay on this device? */
  function askSignOut() {
    const s = info.sync;
    const out = (keep) => async () => {
      sheet.close();
      const res = await act('out', () => eclipse.account.signOut(keep));
      if (res && res.ok) toast(keep ? 'Signed out. Your library is still on this device.' : 'Signed out. This device is empty; your library is in your account.');
    };
    mustAnswer = false;
    sheet.dataset.for = 'signout';
    sheet.replaceChildren(...[
      sheetTop('Sign out', true),
      h('p', { class: 'muted', text: 'Your library stays in your account either way. Should it stay on this device too?' }),
      s.waiting > 0 && s.state !== 'syncing' && h('p', { class: 'account-warn', text: 'Some of what you changed on this device hasn’t reached your account yet. Eclipse tries once more as you sign out; removing the library here loses whatever still hasn’t gone.' }),
      h('div', { class: 'account-choices' },
        choice(h('button', { class: 'button button-primary', onclick: out(true) }, 'Keep it on this device'),
          'Eclipse carries on here without syncing. Sign in again and it picks up where it left off.'),
        choice(armed('Remove it from this device', 'Click again to remove', out(false), 'button'),
          `This device goes back to an empty library${WEB ? ', and music files copied into this browser go too' : ''}. Right for a device that isn’t yours.`)),
    ].filter(Boolean));
    sheet.showModal();
  }

  function face(a) {
    const letter = h('span', { class: 'account-face', 'aria-hidden': 'true', text: (a.name || '?').trim().charAt(0).toUpperCase() });
    if (!a.picture) return letter;
    const img = h('img', { class: 'account-face', src: a.picture, alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.replaceWith(letter));
    return img;
  }

  function invitesPart() {
    // Who has joined is only known by asking: ask when the list is looked at, now and then.
    if (Date.now() - invitesAt > 30_000) { invitesAt = Date.now(); eclipse.account.invites().catch(() => {}); }
    const invites = info.invites || [];
    const open = invites.filter((i) => i.code);
    const used = invites.filter((i) => !i.code);
    return h('div', { class: 'account-invites' },
      h('h3', { class: 'label', text: 'Invite a friend' }),
      h('p', { class: 'muted', text: 'Only people you invite can make an account here. Each link lets one person in: send it to them, and they sign in from it with Discord or Google.' }),
      h('ul', { class: 'invite-list' },
        open.map((i) => {
          const link = `${info.site}/?invite=${i.code}`;
          const field = h('input', { class: 'text-input', readonly: 'readonly', value: link, 'aria-label': 'Invite link', onfocus: (e) => e.target.select() });
          return h('li', { class: 'invite' }, field,
            h('button', { class: 'button', onclick: async () => { try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { field.focus(); toast('Copy the link from the box'); } } }, 'Copy'),
            h('button', { class: 'button button-quiet', disabled: Boolean(waitingOn), onclick: () => act('uninvite', () => eclipse.account.uninvite(i.code)) }, 'Remove'));
        }),
        used.map((i) => h('li', { class: 'invite invite-used muted', text: `${i.usedBy} joined with an invite on ${day(i.usedAt)}.` }))),
      h('div', { class: 'drawer-actions' },
        h('button', { class: 'button', disabled: Boolean(waitingOn), onclick: () => act('invite', () => eclipse.account.invite()) }, waitingOn === 'invite' ? 'Making…' : 'Make an invite link')));
  }

  /** The card for Settings, or null where this Eclipse has no accounts. */
  function card() {
    if (!info || !info.available) return null;
    const a = info.account;
    const notice = info.notice && h('p', { class: 'account-notice', role: 'status' }, h('span', { text: info.notice }),
      h('button', { class: 'button button-quiet', onclick: () => eclipse.account.dismiss() }, 'OK'));

    if (!a) {
      const ways = info.ways;
      const waiting = info.busy === 'in' || waitingOn.startsWith('in:');
      return h('section', { class: 'card account-card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: info.invited ? 'You’re invited to Eclipse' : 'Your account' })),
        h('p', { class: 'muted', text: `${info.invited ? 'Sign in to make your account.' : 'Sign in to an Eclipse account.'} Your library, ratings, reviews, listening history and Wrapped are then the same on every device you sign in on${WEB ? '' : ', and on Eclipse’s website'}. Without an account, everything stays on this device, as it does now.` }),
        notice,
        ways.length
          ? h('div', { class: 'drawer-actions' }, ways.map((w) => h('button', {
            class: 'button button-primary', disabled: waiting,
            onclick: () => act(`in:${w.id}`, () => eclipse.account.signIn(w.id)),
          }, `Sign in with ${w.name}`)))
          : h('p', { class: 'muted', text: 'Signing in isn’t set up on this site yet.' }),
        waiting && !WEB && h('p', { class: 'muted', role: 'status', text: 'Finish signing in in your browser, then come back here.' }));
    }

    const s = info.sync;
    const signIns = info.signIns.map((x) => (info.ways.find((w) => w.id === x.provider) || { name: x.provider }).name);
    const toAdd = WEB ? info.ways.filter((w) => !info.signIns.some((x) => x.provider === w.id)) : [];
    const nameInput = h('input', { class: 'text-input', value: a.name, maxlength: '60', 'aria-label': 'Your name', autocomplete: 'off' });
    const saveName = async () => { const res = await act('rename', () => eclipse.account.rename(nameInput.value)); if (res && res.ok) { renaming = false; changed(true); } };
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveName(); if (e.key === 'Escape') { renaming = false; changed(true); } });

    return h('section', { class: 'card account-card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Your account' })),
      h('div', { class: 'account-who' }, face(a),
        h('div', { class: 'account-lines' },
          renaming
            ? h('div', { class: 'inline-form' }, nameInput, h('button', { class: 'button', onclick: saveName }, 'Save'))
            : h('div', { class: 'account-name' }, h('span', { text: a.name }), h('button', { class: 'button button-quiet', onclick: () => { renaming = true; changed(true); } }, 'Rename')),
          h('p', { class: 'muted', role: 'status', text: info.asking ? 'Signed in. Not syncing until you’ve chosen what to do with the library on this device.' : syncLine(s) }),
          h('p', { class: 'muted', text: `Signed in with ${list(signIns)}.${a.owner ? ' You run this Eclipse: the invites are yours.' : ''}` }))),
      notice,
      h('div', { class: 'drawer-actions' },
        info.asking
          ? h('button', { class: 'button button-primary', onclick: ask }, 'Choose…')
          : h('button', { class: 'button', disabled: s.state === 'syncing' || Boolean(waitingOn), onclick: () => act('sync', () => eclipse.account.again()) }, s.state === 'syncing' ? 'Syncing…' : 'Sync now'),
        toAdd.map((w) => h('button', { class: 'button', onclick: () => eclipse.account.addSignIn(w.id) }, `Add ${w.name} sign-in`)),
        h('button', { class: 'button', disabled: Boolean(waitingOn), onclick: askSignOut }, waitingOn === 'out' || info.busy === 'out' ? 'Signing out…' : 'Sign out…'),
        armed('Delete account…', 'Click again to delete it everywhere', async () => { await act('delete', () => eclipse.account.remove()); })),
      Friends.shareSwitch(),
      h('p', { class: 'share-hint', text: 'Where your music files are stays with each device, and nothing of them is uploaded. Deleting the account removes everything Eclipse’s site holds for you; what’s on this device stays.' }),
      a.owner && invitesPart());
  }

  function changed(force = false) {
    for (const fn of listeners) fn(force);
  }

  /** Your picture (or initial) on the Settings button, once you're signed in. */
  const button = document.getElementById('me'); const plain = [...button.childNodes]; let worn = '';
  function wear() {
    const a = info.account; const now = a ? `${a.picture || ''}|${a.name}` : ''; if (now === worn) return;
    worn = now; button.replaceChildren(...(a ? [face(a)] : plain)); button.title = a ? `Settings, signed in as ${a.name}` : 'Settings';
  }

  function take(next) {
    const was = info;
    info = next;
    wear();
    if (info.asking && sheet.dataset.for !== 'asking') ask();
    else if (!info.asking && sheet.dataset.for === 'asking') sheet.close();
    // Just signed in: say so. (The web app comes back from signing in as a fresh page.)
    if (info.account && (WEB ? !greeted && info.arrived === 'ok' : was && !was.account)) toast(`Signed in as ${info.account.name}`);
    if (info.account) greeted = true;
    // Arriving by an invite link, or back from a sign-in that didn't work: open the screen where signing in is.
    if (!pointed && info.available && !info.account && (info.invited || info.notice)) {
      pointed = true;
      if (App.started) App.views.import.open('account'); else App.first = 'import'; // before the first screen is up, it becomes the first
    }
    changed();
  }

  // The switch in the card is the friends' side's to say.
  Friends.onChange(() => changed());
  eclipse.account.onChange(take);
  eclipse.account.get().then(take).catch(() => {});

  return {
    card,
    /** Call `fn(force)` when the card would look different. `force`: even while someone is typing in the view. */
    onChange(fn) { listeners.add(fn); },
  };
})();
