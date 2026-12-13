'use strict';

// Your Eclipse account: signing in and out, and what becomes of the library
// on this device when you do. The syncing itself is sync.js.
//
// An account lives on Eclipse's site (cloud/). The host says where that is
// and carries the sign-in: in a browser it's a cookie the page never sees, in
// the Windows app a token Windows keeps encrypted. Without a site, or without
// signing in, Eclipse is what it always was: everything on this device.
//
// A device's library belongs to at most one account (sync.js remembers
// which). Signing in where there's already a library that isn't that
// account's asks first: combine the two, or take the account's. Signing out
// asks whether the library stays on the device.

const host = require('./host');
const { EventEmitter } = require('./emitter');
const covers = require('./covers');

const FILE = 'account.json';

/** How a sign-in can come back, in words. */
const DROPPED = 'This device was signed out. Your library is still here; sign in again to keep it in sync.';

const NOTICES = {
  uninvited: 'Eclipse here is invite-only. Open an invite link from whoever runs it, and sign in from there.',
  'invite-used': 'That invite link has been used already. Ask for a new one.',
  declined: 'You weren’t signed in: the sign-in was canceled.',
  failed: 'The sign-in didn’t go through. Try again.',
  expired: 'That sign-in took too long, or was started somewhere else. Try again.',
  unavailable: 'That way of signing in isn’t set up on this site.',
  taken: 'That sign-in already has an Eclipse account of its own, so it can’t be added to this one.',
  added: 'Added. Either sign-in opens this account now.',
  'signed-out': 'Sign in first.',
};

const WAYS = { discord: 'Discord', google: 'Google', dev: 'a test sign-in' };

class Account extends EventEmitter {
  /**
   * @param {{ sync: object, store: object, plays: object, wrapped: object }} deps
   */
  constructor({ sync, store, plays, wrapped }) {
    super();
    Object.assign(this, { sync, store, plays, wrapped });
    // Remembered between starts, so Eclipse knows who is signed in before the site answers (or without it, offline).
    this.data = { account: null, signIns: [], ways: null, leaving: false };
    this.asking = null;  // the library here isn't this account's: { albums, plays, other, accountEmpty }
    this.notice = '';
    this.busy = '';
    this.invites = null;
    try {
      const raw = JSON.parse(host.data.read(FILE) || '{}');
      if (raw && typeof raw === 'object') this.data = { ...this.data, ...raw };
    } catch (err) {
      console.error(`[eclipse] account.json could not be read: ${err.message}`);
    }
    // Being signed out can happen while nobody is looking: it's said until it has been seen.
    if (this.data.dropped) this.notice = DROPPED;
    sync.on('status', () => this.emit('change'));
    sync.on('signed-out', () => { this.dropped(); this.emit('change'); });
  }

  get site() { return (host.account && host.account.site) || ''; }

  save() {
    try { host.data.write(FILE, JSON.stringify(this.data)); } catch (err) { console.error('[eclipse] could not save account.json:', err.message); }
  }

  /** What the window shows. */
  info() {
    return {
      available: Boolean(this.site && this.data.ways),
      web: host.platform === 'web',
      site: this.site,
      ways: (this.data.ways || []).map((id) => ({ id, name: WAYS[id] || id })),
      account: this.data.account,
      signIns: this.data.signIns,
      invited: Boolean(host.account && host.account.invite),
      arrived: (host.account && host.account.arrived) || '',
      asking: this.asking,
      notice: this.notice,
      busy: this.busy,
      sync: this.sync.status(),
      invites: this.invites,
    };
  }

  counts() {
    const { plays } = this;
    return { albums: Object.keys(this.store.data.albums).length, profiles: Object.keys(this.store.data.profiles).length, plays: plays.live.length + plays.imported.length + plays.synced.length };
  }

  api(path, init) { return this.sync.ask(path, init); }

  /** At start: carry on syncing if this device was signed in, then ask the site how things stand. */
  async start() {
    if (!this.site) return;
    const came = host.account.arrived || '';
    if (NOTICES[came]) this.notice = NOTICES[came];
    const a = this.data.account;
    if (a && !this.data.leaving && this.sync.owner === a.id && host.account.has()) this.sync.start(a.id);
    await this.check();
  }

  /** Ask the site who is signed in on this device. */
  async check() {
    try {
      this.data.ways = (await this.api('/api/config')).signIns;
    } catch { /* offline, or a site without accounts: what was known stays */ }
    // A sign-out made offline couldn't be told to the site then.
    if (this.data.leaving) {
      try { await host.account.fetch('/api/auth/signout', { method: 'POST' }); this.data.leaving = false; } catch { this.emit('change'); return; }
    }
    if (!host.account.has()) {
      this.data.account = null;
      this.save();
      this.emit('change');
      return;
    }
    let me;
    try {
      me = await this.api('/api/me');
    } catch { // offline: what was known stays
      this.save();
      this.emit('change');
      return;
    }
    if (!me.account) {
      this.dropped(Boolean(this.data.account));
      this.emit('change');
      return;
    }
    this.data.account = me.account;
    this.data.signIns = me.signIns;
    this.save();
    this.settle(me.rev);
    this.emit('change');
    if (me.account.owner) this.listInvites();
  }

  /** Signed in: sync, unless the library here is somebody else's or would be mixed into an account that has its own. */
  settle(rev) {
    const id = this.data.account.id;
    const mine = this.counts();
    const nothingHere = !mine.albums && !mine.profiles && !mine.plays;
    if (this.sync.owner === id || nothingHere || (!this.sync.owner && !rev)) {
      this.asking = null;
      this.sync.start(id);
      return;
    }
    this.sync.stop();
    this.asking = { albums: mine.albums, plays: mine.plays, other: Boolean(this.sync.owner), accountEmpty: !rev };
  }

  /** The answer to `asking`: 'combine', 'replace' (take the account's library), or anything else to sign out again. */
  async decide(choice) {
    if (!this.asking || !this.data.account) return this.info();
    const id = this.data.account.id;
    if (choice === 'combine' || choice === 'replace') {
      this.asking = null;
      if (choice === 'replace') { this.sync.forget(); this.wipe(); }
      this.sync.start(id);
      this.emit('change');
    } else {
      await this.signOut(true);
    }
    return this.info();
  }

  async signIn(way) {
    if (!(this.data.ways || []).includes(way)) return { ok: false, error: NOTICES.unavailable };
    this.busy = 'in';
    this.notice = '';
    if (this.data.dropped) { this.data.dropped = false; this.save(); }
    this.emit('change');
    try {
      await host.account.begin(way);
      await this.check();
      return { ok: true };
    } catch (err) {
      this.notice = NOTICES[err.code] || err.message;
      return { ok: false, error: this.notice };
    } finally {
      this.busy = '';
      this.emit('change');
    }
  }

  /** Add a second way of signing in to this account. Done on the website. */
  async addSignIn(way) {
    if (!host.account.add) return { ok: false, error: 'Add another sign-in from Eclipse’s website.' };
    await host.account.add(way);
    return { ok: true };
  }

  /** Sign out. `keep`: the library stays on this device; otherwise it's removed from it. It stays in the account either way. */
  async signOut(keep) {
    this.busy = 'out';
    this.emit('change');
    const waiting = await this.sync.finish();
    this.sync.stop();
    let told = true;
    try { await host.account.fetch('/api/auth/signout', { method: 'POST' }); } catch { told = false; }
    host.account.end();
    if (!keep) { this.sync.forget(); this.wipe(); }
    // A browser keeps its sign-in where the page can't reach it: only the site can end it, so it's told when it next answers.
    Object.assign(this.data, { account: null, signIns: [], leaving: !told && host.platform === 'web' });
    this.asking = null;
    this.invites = null;
    this.busy = '';
    this.save();
    this.emit('change');
    return { ok: true, waiting };
  }

  /** The site says this device isn't signed in any more. The library stays. */
  dropped(say = true) {
    this.sync.stop();
    host.account.end();
    this.data.account = null;
    this.data.signIns = [];
    this.asking = null;
    this.invites = null;
    if (say) { this.notice = DROPPED; this.data.dropped = true; }
    this.save();
  }

  /** Delete the account and everything the site holds for it. What's on this device stays, as no account's. */
  async remove() {
    try {
      await this.api('/api/account', { method: 'DELETE' });
    } catch (err) {
      return { ok: false, error: err.offline ? 'The site couldn’t be reached. Your account is still there.' : err.message };
    }
    this.sync.forget();
    host.account.end();
    Object.assign(this.data, { account: null, signIns: [] });
    this.invites = null;
    this.notice = 'Your account is deleted. What’s on this device is still here.';
    this.save();
    this.emit('change');
    return { ok: true };
  }

  async rename(name) {
    try {
      const res = await this.api('/api/account', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      this.data.account = { ...this.data.account, name: res.name };
      this.save();
      this.emit('change');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.offline ? 'The site couldn’t be reached.' : err.message };
    }
  }

  async invitesCall(path, method) {
    try {
      const was = JSON.stringify(this.invites);
      this.invites = (await this.api(path, { method })).invites;
      if (JSON.stringify(this.invites) !== was) this.emit('change');
      return { ok: true, invites: this.invites };
    } catch (err) {
      return { ok: false, error: err.offline ? 'The site couldn’t be reached.' : err.message };
    }
  }

  listInvites() { return this.invitesCall('/api/invites', 'GET'); }
  invite() { return this.invitesCall('/api/invites', 'POST'); }
  uninvite(code) { return this.invitesCall(`/api/invites/${encodeURIComponent(code)}`, 'DELETE'); }

  /** Sync now (the button), or find out again who is signed in when that isn't known. */
  async again() {
    if (this.data.account && !this.asking && this.sync.owner === this.data.account.id) await this.sync.run(); else await this.check();
    return this.info();
  }

  dismiss() {
    this.notice = '';
    if (this.data.dropped) { this.data.dropped = false; this.save(); }
    this.emit('change');
    return this.info();
  }

  /** Empty this device: the library, the listening history, Wrapped, and the pictures and music files kept for them. */
  wipe() {
    this.store.forget();
    this.plays.forget();
    this.wrapped.forget();
    covers.sweep(new Set());
    this.emit('wiped');
  }
}

module.exports = { Account };
