// Put in front of every file of the web bundle (see web/build.js): the two
// things the shared code takes for granted that a browser lacks or does
// differently. `Buffer` is Node's; `fetch` goes through web/net.js, which
// knows which sites answer a page and which need Eclipse's proxy.
export { Buffer } from 'buffer';
export { fetch } from './net.js';
