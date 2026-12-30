'use strict';

// Eclipse's rules are written in Blood (the blood folder) and run here as
// WebAssembly (eclipse.wasm): matching, imports, the merged play list, Wrapped,
// tags, links and sync. This file starts them and carries each question over
// and each answer back. `npm run blood` builds eclipse.wasm.
//
// The rules ask back only for what the platform knows: Unicode's tables (the
// library's saved keys were made with these), the order names sort in, the
// time zone, and how a date is read.

const utf8 = new TextEncoder();
const text = new TextDecoder('utf-8', { ignoreBOM: true });
const PAGE = 1 << 16; // answers longer than this are fetched in a second step
const ROOM = 8;       // reading a file takes up to about this many times its size
const PLENTY = 256 * 1024 * 1024; // more memory than this is given back once nothing needs it

let compiled = null;
let rules = null;   // the running instance's exports
let buf = null;     // its memory as bytes
let out = 0;        // where short answers are written
let held = 0;       // where the number of a longer one is
let room = 0;       // the most memory set aside for one question so far
let holding = 0;    // imports and files being read piece by piece, which live in the instance
let era = 0;        // counts instances: what one of them holds is gone in the next

const bytes = () => { if (buf === null || buf.length === 0 || buf.buffer !== rules.memory.buffer) buf = new Uint8Array(rules.memory.buffer); return buf; };
const read = (p, n) => text.decode(bytes().subarray(p, p + n));
const LETTER = /[\p{L}\p{N}]/u;

const env = {
  host_fold(kind, p, n, to, room) {
    let s = read(p >>> 0, Number(n)).toLowerCase();
    if (kind === 1) s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    const made = utf8.encode(s);
    if (made.length <= Number(room)) bytes().set(made, to >>> 0);
    return made.length;
  },
  host_letter: (c) => (LETTER.test(String.fromCodePoint(c)) ? 1 : 0),
  host_compare: (a, an, b, bn, numeric) => read(a >>> 0, Number(an)).localeCompare(read(b >>> 0, Number(bn)), undefined, numeric ? { numeric: true } : undefined),
  host_parse_date: (p, n) => Date.parse(read(p >>> 0, Number(n))),
  host_local: (t) => { const d = new Date(t); return ((d.getFullYear() * 100 + d.getMonth()) * 100 + d.getDate()) * 100 + d.getHours(); },
  host_midnight: (y, m, d) => new Date(y, m, d).getTime(),
  host_now: () => Date.now(),
};

function run() {
  rules = new WebAssembly.Instance(compiled, { env }).exports;
  buf = null;
  rules.__wasm_call_ctors();
  out = rules.blood_alloc(PAGE, 16) >>> 0;
  held = rules.blood_alloc(8, 16) >>> 0;
  room = 0;
  era++;
}

/** Start the rules from eclipse.wasm, compiled. The host does this before anything else runs. */
function start(wasm) {
  compiled = wasm;
  run();
}

function ask(name, given) {
  if (!rules) throw new Error('Eclipse’s rules haven’t started.');
  const what = utf8.encode(name);
  const arg = given instanceof Uint8Array ? given : utf8.encode(given);
  // Memory grows a little at a time, slowly: asking for it all at once makes a large file many times faster.
  if (arg.length * ROOM > Math.max(room, 1 << 20)) {
    room = arg.length * ROOM;
    const some = rules.blood_alloc(room, 16) >>> 0;
    if (some) rules.blood_free(some, room);
  }
  const p = rules.blood_alloc(what.length + arg.length + 1, 16) >>> 0;
  bytes().set(what, p);
  bytes().set(arg, p + what.length);
  const n = rules.eclipse_call(p, what.length, p + what.length, arg.length, out, PAGE, held) >>> 0;
  rules.blood_free(p, what.length + arg.length + 1);
  if (n <= PAGE) return read(out, n);
  const at = rules.blood_alloc(n, 16) >>> 0;
  rules.eclipse_take(new DataView(rules.memory.buffer).getBigUint64(held, true), at, n);
  const s = read(at, n);
  rules.blood_free(at, n);
  return s;
}

/** Which of the rules' functions stopped, from the record Blood leaves: " in eclipse.resolve, 146 (kind 4)". */
function where() {
  try {
    const [kind, expr, p, n] = new Int32Array(rules.memory.buffer, rules.__blood_last_trap_ptr(), 4);
    return n > 0 && n < 500 ? ` in ${read(p >>> 0, n)}, ${expr} (kind ${kind})` : ` (kind ${kind})`;
  } catch { return ''; }
}

function answer(name, given) {
  let s;
  try {
    s = ask(name, given);
  } catch (err) {
    // A rule that stopped midway leaves its instance in doubt: the next question gets a new one.
    if (err instanceof WebAssembly.RuntimeError) { const at = where(); run(); throw new Error(`Eclipse’s “${name}” rule stopped${at} (${err.message}).`); }
    throw err;
  }
  switch (s[0]) {
    case 'j': return JSON.parse(s.slice(1));
    case 't': return s.slice(1);
    case 'e': throw new Error(s.slice(1));
    default: return undefined;
  }
}

/** Ask a rule about a list of values. */
const call = (name, ...args) => answer(name, JSON.stringify(args));
/** Ask a rule about a piece of text (or a file's bytes). */
const say = (name, s) => answer(name, s instanceof Uint8Array ? s : String(s ?? ''));

/** WebAssembly's memory only ever grows. After a large file, begin again with a small one. */
function tidy() { if (!holding && rules && rules.memory.buffer.byteLength > PLENTY) run(); }
/** Something is kept in the rules between questions, and mustn't be tidied away… */
const hold = () => { holding++; };
/** …until here. */
const letGo = () => { holding--; tidy(); };

module.exports = { start, call, say, tidy, hold, letGo, era: () => era };
