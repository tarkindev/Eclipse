'use strict';

// Where a sign-in comes back to (see web/signin.js). The answer is in this
// page's address: it goes to the Eclipse tab that asked, is taken out of the
// address, and this window closes.
(() => {
  const answer = location.search.slice(1);
  history.replaceState(null, '', location.pathname);
  const q = new URLSearchParams(answer);
  const title = document.getElementById('title');
  const text = document.getElementById('text');
  if (!q.get('state')) {
    title.textContent = 'Nothing to do here';
    text.textContent = 'This page is where a sign-in comes back to. Start one from Eclipse.';
    return;
  }
  const channel = new BroadcastChannel('eclipse-signin');
  channel.postMessage(answer);
  channel.close();
  const ok = Boolean(q.get('code')) && !q.get('error');
  title.textContent = ok ? 'Spotify connected' : 'Not connected';
  text.textContent = ok ? 'You can close this window and go back to Eclipse.' : 'Spotify wasn’t connected. You can close this window.';
  setTimeout(() => window.close(), ok ? 600 : 2500);
})();
