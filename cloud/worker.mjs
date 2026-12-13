// Eclipse's site, as a Cloudflare Worker. The web app itself is files
// (out/web), served without running this. This answers what a file can't:
//
//   /api/…    accounts and sync (cloud/auth.mjs, cloud/data.mjs), friends and
//             what's playing (cloud/friends.mjs), the /eclipse command in
//             Discord (cloud/discord.mjs), kept in the site's database
//   /proxy    reading from the music sites that don't answer pages (web/proxy.js)

import proxying from '../web/proxy.js';
import { Refusal, json } from './http.mjs';
import { auth } from './auth.mjs';
import { data } from './data.mjs';
import { friends } from './friends.mjs';
import { discord } from './discord.mjs';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/proxy') return await proxying.proxy(request);
      if (url.pathname.startsWith('/api/')) {
        const answer = (await auth(request, env, url)) || (await friends(request, env, url)) || (await discord(request, env, url, ctx)) || (await data(request, env, url));
        return answer || json({ error: 'Not something this site answers.' }, 404);
      }
    } catch (err) {
      if (err instanceof Refusal) return json({ error: err.message, code: err.code }, err.status);
      console.error(`[eclipse] ${request.method} ${url.pathname}: ${err && err.stack ? err.stack : err}`);
      return json({ error: 'Eclipse’s site had a problem. Try again in a moment.' }, 500);
    }
    return env.ASSETS.fetch(request);
  },
};
