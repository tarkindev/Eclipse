'use strict';

// This browser's sign-in to Eclipse's site (the same site the page came
// from). Signing in leaves the page for Discord or Google and comes back to
// it; the site then keeps the sign-in in a cookie the page's scripts can't
// read, so all the page ever knows is what the site tells it.

const INVITE = 'eclipse.invite';
const FRIEND = 'eclipse.friend';

// A sign-in comes back as /?signin=<how it went>, an invite link is
// /?invite=<code>. Both are read once and taken out of the address.
const q = new URLSearchParams(location.search);
const arrived = (q.get('signin') || '').slice(0, 40);
if (q.get('invite')) { try { sessionStorage.setItem(INVITE, q.get('invite').slice(0, 60)); } catch { /* no storage: the invite lasts until the page reloads */ } }
let invite = (q.get('invite') || '').slice(0, 60);
try { invite = sessionStorage.getItem(INVITE) || invite; } catch { /* as above */ }
// A friend link is /?friend=<code>. It is kept through signing in, until it has been answered.
if (q.get('friend')) { try { sessionStorage.setItem(FRIEND, q.get('friend').slice(0, 60)); } catch { /* it lasts until the page reloads */ } }
let friend = (q.get('friend') || '').slice(0, 60);
try { friend = sessionStorage.getItem(FRIEND) || friend; } catch { /* as above */ }
// An invite that has let its person in, or that someone else used first, is done with.
if (arrived === 'ok' || arrived === 'invite-used') { invite = ''; try { sessionStorage.removeItem(INVITE); } catch { /* nothing kept */ } }
if (q.has('signin') || q.has('invite') || q.has('friend')) history.replaceState(null, '', location.pathname);

/**
 * @param {() => Promise<void>} save everything written down, before the page is left
 */
function webAccount(save) {
  const leave = async (params) => {
    await save();
    location.assign(`/api/auth/start?${new URLSearchParams(params)}`);
    return new Promise(() => {}); // the page is going away
  };
  return {
    site: location.origin,
    has: () => true,
    fetch: (path, init = {}) => window.fetch(path, { ...init, credentials: 'same-origin', signal: AbortSignal.timeout(30_000) }),
    begin: (way) => leave({ provider: way, ...(invite ? { invite } : {}) }),
    add: (way) => leave({ provider: way, link: '1' }),
    end() {}, // the sign-in is the site's cookie, which the site ends
    arrived,
    invite,
    friend,
    forgetFriend() { try { sessionStorage.removeItem(FRIEND); } catch { /* nothing kept */ } },
  };
}

module.exports = { webAccount };
