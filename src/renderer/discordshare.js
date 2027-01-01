'use strict';

/* global eclipse, App, Share, h, toast */

// Eclipse in Discord: the /eclipse command, used from your own Discord
// account in any server or chat. Two things happen here. A command that
// Discord sent for you arrives (through Eclipse's site) and this window draws
// its share card, the same card the Share buttons make, and hands it back for
// your preview in Discord. And the card on Settings: adding Eclipse to
// Discord, the switch for this device, and, for whoever runs the site, the
// two steps that set the command up.
// eslint-disable-next-line no-unused-vars
const DiscordShare = (() => {
  let info = { signedIn: false, owner: false, draw: true, waiting: false, state: null };
  let waitingOn = '';
  const listeners = new Set();
  const MAX_PNG = 1_800_000; // the site keeps a card in one database row, between your preview and your post

  // -------------------------------------------------------------------------
  // Drawing a card Discord asked for
  // -------------------------------------------------------------------------

  /** What a command is about, as the share card it becomes: [kind, opts], or null when this device can't draw it. */
  const CARDS = {
    album: (o) => ['album', { id: o.album, review: Boolean(o.review) }],
    taste: (o, name) => ['profile', { name }],
    map: () => ['map', { alone: true }], // a friend you've brought closer stays off a card for a chat
    // A friend is a profile here once this device has their albums; before that, the site answers in words.
    match: (o, name) => (App.profiles.some((p) => p.id === `friend:${o.friend}`) ? ['compare', { profileId: `friend:${o.friend}`, name }] : null),
    playing: (o) => ['playing', { song: o.song, id: o.album }],
    // A list this device doesn't have yet is answered in words too.
    list: (o) => ['list', { id: o.list, plain: o.stats === false, note: Boolean(o.about) }],
  };

  const blobOf = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  async function draw(ask) {
    try {
      const o = ask.opts || {};
      const made = Object.hasOwn(CARDS, ask.kind) ? CARDS[ask.kind](o, Share.name() || ask.name) : null;
      if (!made || Share.unavailable(made[0], made[1])) { await eclipse.discordShare.fail(ask.id); return; }
      const card = await Share.render(made[0], made[1], o.format, o.theme);
      if (!card) { await eclipse.discordShare.fail(ask.id); return; }
      let blob = await blobOf(card.canvas, 'image/png');
      // A busy cover can make a PNG too large to keep: the same card as a JPEG is a fraction of it.
      if (!blob || blob.size > MAX_PNG) blob = await blobOf(card.canvas, 'image/jpeg', 0.9);
      if (!blob || blob.size > MAX_PNG) { await eclipse.discordShare.fail(ask.id); return; }
      await eclipse.discordShare.answer(ask.id, new Uint8Array(await blob.arrayBuffer()), blob.type);
    } catch (err) {
      console.error('[discord] card failed', err);
      eclipse.discordShare.fail(ask.id).catch(() => {});
    }
  }

  // -------------------------------------------------------------------------
  // The card on Settings
  // -------------------------------------------------------------------------
  function changed(force) { for (const fn of listeners) fn(force); }

  function take(next) {
    if (!next) return;
    info = next;
    changed();
  }

  /** Run a call from a button, showing which one is busy and saying what went wrong. */
  async function act(name, fn, done = '') {
    if (waitingOn) return null;
    waitingOn = name;
    changed(true);
    let res = null;
    try {
      res = await fn();
      if (res && res.ok === false) toast(res.error || 'That didn’t work.'); else if (done) toast(done);
    } catch {
      toast('That didn’t work.');
    } finally {
      waitingOn = '';
      changed(true);
    }
    return res;
  }

  const day = (t) => new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

  /** For whoever runs this Eclipse: telling Discord about the command, and telling Discord where Eclipse is. */
  function ownerPart(o) {
    if (!o) return null;
    if (!o.app || !o.secret) {
      return [
        h('h3', { class: 'label', text: 'Setting it up' }),
        h('p', { class: 'muted', text: 'You run this Eclipse. Its command in Discord uses the same Discord application people sign in with: set up signing in with Discord first (the README says how), then come back here.' })];
    }
    if (!o.key) {
      return [
        h('h3', { class: 'label', text: 'Setting it up' }),
        h('p', { class: 'muted', text: 'You run this Eclipse. The site doesn’t have the Discord application’s Public Key yet: put it in wrangler.jsonc as DISCORD_PUBLIC_KEY and deploy (the README says how).' })];
    }
    const field = h('input', { class: 'text-input', readonly: 'readonly', value: o.endpoint, 'aria-label': 'Interactions Endpoint URL', onfocus: (e) => e.currentTarget.select() });
    return [
      h('h3', { class: 'label', text: 'Setting it up' }),
      h('p', { class: 'muted', text: 'You run this Eclipse, so these two steps are yours, once. Everyone with an account here can then add it to their own Discord.' }),
      h('p', { class: 'share-hint', text: o.registered
        ? '1. The /eclipse command is registered with Discord.'
        : o.outdated ? '1. The /eclipse command has changed since it was registered with Discord. Register it again.'
          : '1. Register the /eclipse command with Discord. The site does it, as the application itself.' }),
      h('div', { class: 'drawer-actions' },
        h('button', { class: o.registered ? 'button button-quiet' : 'button button-primary', disabled: Boolean(waitingOn), onclick: () => act('setup', () => eclipse.discordShare.setup(), 'Registered with Discord') },
          waitingOn === 'setup' ? 'Registering…' : o.registered ? 'Register again' : 'Register the command')),
      h('p', { class: 'share-hint', text: '2. In the Discord Developer Portal, open the application. Under General Information, paste this as the Interactions Endpoint URL and save. Under Installation, User Install has to be ticked.' }),
      h('div', { class: 'invite' }, field,
        h('button', { class: 'button', onclick: async () => { try { await navigator.clipboard.writeText(o.endpoint); toast('Address copied'); } catch { field.focus(); toast('Copy the address from the box'); } } }, 'Copy')),
      h('p', { class: 'muted', role: 'status', text: o.reached ? `Discord last checked this address on ${day(o.reached)}: it’s connected.` : 'Discord hasn’t reached this address yet. It does as soon as you save it there.' })];
  }

  function card() {
    const s = info.state;
    // No account, or a site without it: nothing to show. (Whoever runs the site still sees how to set it up.)
    if (!info.signedIn || !s || (!s.ready && !s.owner)) return null;
    const head = h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Eclipse in Discord' }));
    if (!s.ready) return h('section', { class: 'card discord-share-card', 'aria-label': 'Eclipse in Discord' }, head, ownerPart(s.owner));
    if (!s.linked) {
      return h('section', { class: 'card discord-share-card', 'aria-label': 'Eclipse in Discord' }, head,
        h('p', { class: 'muted', text: 'Share from Discord itself with the /eclipse command. It knows you by the Discord account you sign in to Eclipse with, and this account has none: add Discord as a sign-in under Your account on Eclipse’s website, then come back here.' }),
        ownerPart(s.owner));
    }
    const box = h('input', { type: 'checkbox', 'data-pref': 'discord-draw', checked: info.draw });
    box.addEventListener('change', async () => { take(await eclipse.discordShare.setDraw(box.checked)); });
    return h('section', { class: 'card discord-share-card', 'aria-label': 'Eclipse in Discord' }, head,
      h('p', { class: 'muted', text: 'Add Eclipse to your own Discord account and share from any server or chat. Type /eclipse and choose album, taste, map, match, playing or list. You see each one first, alone; Post puts it in the chat.' }),
      h('div', { class: 'drawer-actions' },
        h('button', {
          class: s.used ? 'button' : 'button button-primary',
          disabled: !s.add,
          // The page opens during the click (a browser blocks one that opens later); the account is told alongside.
          onclick: () => { eclipse.openExternal(s.add); eclipse.discordShare.added().catch(() => {}); },
        }, 'Add to Discord')),
      h('div', { class: 'check-list' },
        h('label', { class: 'share-check' }, box,
          h('span', {}, h('span', { text: 'Draw the cards on this device' }),
            h('span', { class: 'share-hint', text: 'While Eclipse is open here, a command gets the full share card, drawn here. Switched off, or with Eclipse closed on all your devices, Discord gets a short version in words from what your account has synced.' })))),
      h('p', { class: 'muted', role: 'status', text: !info.draw ? 'This device isn’t drawing cards for Discord.'
        : info.waiting && s.used ? 'Ready. A command in Discord gets its card from this device while Eclipse is open.'
          : 'Add it to Discord, and this device starts drawing its cards.' }),
      ownerPart(s.owner));
  }

  eclipse.discordShare.onAsk(draw);
  eclipse.discordShare.onChange(take);
  eclipse.discordShare.get().then(take).catch(() => {});

  return {
    card,
    /** Settings is being opened: ask again how things stand (the answer comes through onChange). */
    look() { eclipse.discordShare.get().then(take).catch(() => {}); },
    /** Call `fn(force)` when the card would look different. */
    onChange(fn) { listeners.add(fn); },
  };
})();
