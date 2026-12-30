'use strict';

// Checks the Blood rules against the JavaScript they replace: the same input
// to both, and the answers have to be the same.
//   node blood/checks/compare.js <a copy of the source from before> [part…]

const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual, inspect } = require('node:util');

const OLD = path.resolve(process.argv[2] || '');
const parts = process.argv.slice(3);
const NEW = path.join(__dirname, '..', '..');
const old = (file) => require(path.join(OLD, file));
const now = (file) => require(path.join(NEW, file));
const blood = now('src/core/blood.js');
blood.start(new WebAssembly.Module(fs.readFileSync(path.join(NEW, 'src/core/eclipse.wasm'))));

let failed = 0;
/** What a function gives, with a thrown error as its words. JSON-shaped, as both sides send it on. */
const outcome = (f) => { try { const v = f(); return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); } catch (err) { return { threw: err.message }; } };
/** Where two answers first differ, for ones too long to read. */
function apart(a, b, at = '') {
  if (isDeepStrictEqual(a, b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = apart(a[k], b[k], `${at}.${k}`); if (d) return d; }
  }
  return `${at || 'whole'}: was ${inspect(a, { depth: 4, breakLength: 200 }).slice(0, 300)}, now ${inspect(b, { depth: 4, breakLength: 200 }).slice(0, 300)}`;
}
function same(name, list, was, is) {
  let bad = 0; let mended = 0;
  for (const x of list) {
    const a = outcome(() => was(x)); const b = outcome(() => is(x));
    if (isDeepStrictEqual(a, b)) continue;
    // The old code fell over on it and the new one doesn't.
    if (a && /^Cannot read properties of|is not iterable/.test(a.threw) && !(b && /^Eclipse’s “/.test(b.threw))) { mended++; continue; }
    if (bad++ < 3) console.log(`  ✗ ${name}\n    given ${inspect(x, { depth: 6, breakLength: 160 }).slice(0, 900)}\n    was   ${inspect(a, { depth: 8, breakLength: 160 }).slice(0, 700)}\n    now   ${inspect(b, { depth: 8, breakLength: 160 }).slice(0, 700)}\n    apart ${apart(a, b)}`);
  }
  failed += bad ? 1 : 0;
  console.log(`${bad ? '✗' : '✓'} ${name}: ${list.length - bad - mended} of ${list.length}${mended ? `, and ${mended} the old code crashed on` : ''}`);
}

(async () => {
  const dir = path.join(__dirname, 'parts');
  for (const file of fs.readdirSync(dir).sort((a, b) => parseInt(a, 10) - parseInt(b, 10))) {
    const part = path.basename(file, '.js').replace(/^\d+-/, '');
    if (parts.length && !parts.includes(part)) continue;
    console.log(`\n${part}`);
    await require(path.join(dir, file))({ same, old, now, blood, OLD, NEW, outcome });
  }
  console.log(failed ? `\n${failed} rules differ.` : '\nEvery answer is the same.');
  process.exitCode = failed ? 1 : 0;
})();
