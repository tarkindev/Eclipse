'use strict';
// Checks of what the web app shows of music playing somewhere it can't look
// (src/core/elsewhere.js): what the Spotify account is playing, and what your
// other devices say they are, with stand-ins for both. It needs no site.
//
//   node cloud/checks/elsewhere.js
const path = require('node:path');
const CORE = path.join(__dirname, '..', '..', 'src', 'core') + path.sep;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? `  (${detail})` : ''}`); };
require(CORE + 'blood').start(new WebAssembly.Module(require('node:fs').readFileSync(CORE + 'eclipse.wasm'))); // Eclipse's rules
const host = require(CORE + 'host');
const mem = new Map();
Object.assign(host, {
  platform: 'web',
  data: { read: (n) => (mem.has(n) ? mem.get(n) : null), write: (n, t) => mem.set(n, String(t)), remove: (n) => mem.delete(n) },
  secrets: { available: () => true, read: (n) => mem.get('secret:' + n) || '', write: (n, v) => mem.set('secret:' + n, v), remove: (n) => mem.delete('secret:' + n) },
  signIn: { redirectUri: 'http://x/callback', cancel() {}, waitForCode: async () => 'code' },
  random: (n) => Buffer.alloc(n, 7), sha256: (c) => Buffer.from(String(c)),
});
const { Prefs } = require(CORE + 'prefs');
const { SpotifySync } = require(CORE + 'spotifysync');
const { Elsewhere } = require(CORE + 'elsewhere');
const { EventEmitter } = require(CORE + 'emitter');

let answer = null; // what "Spotify" says next
const asked = [];
global.fetch = async (url, init) => {
  asked.push(String(url));
  if (String(url).includes('/api/token')) return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 'user-read-recently-played user-read-currently-playing' }), { status: 200 });
  if (String(url).includes('currently-playing')) return answer();
  if (String(url).endsWith('/v1/me')) return new Response(JSON.stringify({ display_name: 'Someone' }), { status: 200 });
  return new Response(JSON.stringify({ items: [] }), { status: 200 });
};
const track = (over = {}) => new Response(JSON.stringify({
  is_playing: true, progress_ms: 61000, currently_playing_type: 'track',
  item: { id: 'abc', name: 'EARFQUAKE', duration_ms: 190000, artists: [{ name: 'Tyler, The Creator' }, { name: 'Playboi Carti' }],
    album: { name: 'IGOR', artists: [{ name: 'Tyler, The Creator' }], images: [{ url: 'https://i.example/640.jpg', width: 640 }, { url: 'https://i.example/300.jpg', width: 300 }, { url: 'https://i.example/64.jpg', width: 64 }] } },
  ...over,
}), { status: 200 });

(async () => {
  const prefs = new Prefs();
  const plays = { clearSynced() {}, addSynced: () => 0, on() {} };
  const sp = new SpotifySync({ prefs, plays, clientId: () => '0123456789abcdef0123456789abcdef' });
  check('before connecting, nothing is asked of Spotify', sp.seesPlaying() === false && sp.info().showsPlaying === 'reconnect');
  check('the web sign-in asks to read what is playing, too', sp.scope() === 'user-read-recently-played user-read-currently-playing');

  // A connection from before: no scope remembered.
  host.secrets.write('spotify-token', 'r');
  prefs.set('spotify', { enabled: true });
  check('an older connection has to be made again', sp.seesPlaying() === false && sp.info().showsPlaying === 'reconnect');
  prefs.set('spotify', { enabled: true, scope: 'user-read-recently-played user-read-currently-playing' });
  check('a new one can', sp.seesPlaying() === true && sp.info().showsPlaying === 'yes');

  answer = () => track();
  const s = await sp.nowPlaying();
  check('a song comes as a player’s state', s && s.status === 'active' && s.remote === 'spotify' && s.title === 'EARFQUAKE' && s.artist === 'Tyler, The Creator, Playboi Carti'
    && s.albumArtist === 'Tyler, The Creator' && s.album === 'IGOR' && s.playing === true && s.positionMs === 61000 && s.durationMs === 190000 && s.appName === 'Spotify', JSON.stringify(s));
  check('with no controls, and the middle picture', s.canPlayPause === false && s.canNext === false && s.canPrevious === false && s.image === 'https://i.example/300.jpg');
  answer = () => new Response(null, { status: 204 });
  check('nothing playing is nothing', (await sp.nowPlaying()) === null);
  answer = () => track({ currently_playing_type: 'episode' });
  check('a podcast isn’t shown', (await sp.nowPlaying()) === null);
  answer = () => track({ currently_playing_type: 'ad', item: null });
  check('nor an advert', (await sp.nowPlaying()) === null);
  answer = () => new Response('{}', { status: 429, headers: { 'Retry-After': '7' } });
  const slow = await sp.nowPlaying().catch((e) => e);
  check('told to slow down, it says for how long', slow instanceof Error && slow.retryAfter === 7);
  answer = () => new Response('{}', { status: 403 });
  await sp.nowPlaying().catch(() => {});
  check('refused, it stops asking until connected again', sp.seesPlaying() === false && sp.info().showsPlaying === 'reconnect');
  prefs.set('spotify', { enabled: true, scope: 'user-read-recently-played user-read-currently-playing' });

  // Elsewhere: Spotify and other devices together.
  const friends = Object.assign(new EventEmitter(), { relay: null, artOf: (me, p) => (p ? 'data:image/jpeg;base64,AAAA' : '') });
  const el = new Elsewhere({ spotify: sp, friends, me: () => 'me' });
  const states = [];
  const arts = [];
  el.on('state', (x) => states.push(x));
  el.on('artwork', (x) => arts.push(x));
  check('it starts with nothing, like a player with nothing on', el.state.status === 'empty' && el.hasPolled === true);

  el.visible = false; // no timers in this check
  answer = () => new Response(null, { status: 204 });
  await el.look();
  check('nothing on Spotify, nothing shown', el.state.status === 'empty' && states.length === 0);

  const now = Date.now();
  friends.relay = { device: 'bbbbbbbb', title: 'Nights', artist: 'Frank Ocean', album: 'Blonde', albumArtist: 'Frank Ocean', app: 'Eclipse', playing: true, positionMs: 30000, durationMs: 300000, receivedAt: now, artKey: 'k' };
  friends.emit('relay');
  check('another device’s song shows, to look at only', el.state.remote === 'device' && el.state.title === 'Nights' && el.state.appName === 'Eclipse on another device' && el.state.canPlayPause === false && states.length === 1, JSON.stringify(el.state));
  check('with its picture', arts.length === 1 && arts[0].dataUrl.startsWith('data:image/jpeg') && arts[0].trackKey === el.state.trackKey);
  check('it can’t be paused from here', (await el.command('playPause')).ok === false && (await el.setPlaying('x', false)) === false);
  friends.relay = { ...friends.relay, positionMs: 31000, receivedAt: now + 1000 };
  friends.emit('relay');
  check('a song moving along isn’t news', states.length === 1);
  friends.relay = { ...friends.relay, positionMs: 200000, receivedAt: now + 2000 };
  friends.emit('relay');
  check('a jump in it is', states.length === 2 && el.state.positionMs === 200000);

  // Spotify says the same song: Spotify's word is used. A different one, put on later: that one.
  answer = () => track({ progress_ms: 1000, item: { id: 'n', name: 'Nights', duration_ms: 300000, artists: [{ name: 'Frank Ocean' }], album: { name: 'Blonde', artists: [{ name: 'Frank Ocean' }], images: [{ url: 'https://i.example/300.jpg', width: 300 }] } } });
  await el.look();
  check('the same song on both: Spotify’s own word', el.state.remote === 'spotify' && el.state.title === 'Nights' && el.artwork.dataUrl === 'https://i.example/300.jpg');
  answer = () => track({ progress_ms: 500 });
  await el.look();
  check('two different songs: the one put on later', el.state.remote === 'spotify' && el.state.title === 'EARFQUAKE');
  answer = () => track({ is_playing: false });
  await el.look();
  check('one paused, one playing: the one playing', el.state.remote === 'device' && el.state.title === 'Nights');
  friends.relay = null;
  friends.emit('relay');
  check('the device stops: Spotify’s paused song is what’s left', el.state.remote === 'spotify' && el.state.playing === false);
  answer = () => new Response(null, { status: 204 });
  await el.look();
  check('and then nothing', el.state.status === 'empty' && el.artwork.trackKey === null && el.artwork.dataUrl === '');
  answer = () => { throw new TypeError('fetch failed'); };
  await el.look();
  check('offline, nothing is shown and nothing breaks', el.state.status === 'empty');

  console.log(failed ? `${failed} FAILED` : 'all passed');
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
