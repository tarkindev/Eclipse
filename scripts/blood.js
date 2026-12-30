'use strict';

// Builds Eclipse's rules (the blood folder) into src/core/eclipse.wasm.
// Needs Blood 0.0.26 (https://github.com/anomalyco/blood/releases) and LLVM 21
// on PATH, or in BLOOD_HOME and LLVM_HOME. `--check` only checks them.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'src', 'core', 'eclipse.wasm');
const homes = [
  process.env.BLOOD_HOME || path.join(os.homedir(), 'blood', '0.0.26', 'bin'),
  process.env.LLVM_HOME || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LLVM', 'bin'),
];
const env = { ...process.env, PATH: [...homes.filter((d) => fs.existsSync(d)), process.env.PATH || process.env.Path].join(path.delimiter) };
delete env.Path;

function blood(...args) {
  const res = spawnSync('blood', args, { cwd: path.join(ROOT, 'blood'), env, stdio: 'inherit' });
  if (res.error) { console.error(`Couldn’t run Blood: ${res.error.message}`); process.exit(1); }
  if (res.status) process.exit(res.status);
}

blood('check');
if (!process.argv.includes('--check')) {
  const dev = process.argv.includes('--dev');
  blood('build', '-o', OUT, '--emit', 'cdylib', '--target', 'wasm32-unknown-unknown', ...(dev ? ['--opt', '1'] : ['--opt', '3', '--lto', 'full']));
  console.log(`${path.relative(ROOT, OUT)}: ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
}
