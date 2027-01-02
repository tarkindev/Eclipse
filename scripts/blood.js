'use strict';

// Builds what Eclipse has in Blood: its rules (the blood folder) into
// src/core/eclipse.wasm, and flying (the flight folder) into flight.wasm.
// Needs Blood 0.0.26 (https://github.com/anomalyco/blood/releases) and LLVM 21
// on PATH, or in BLOOD_HOME and LLVM_HOME. `--check` only checks them.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PACKAGES = { blood: 'eclipse.wasm', flight: 'flight.wasm' };
const homes = [
  process.env.BLOOD_HOME || path.join(os.homedir(), 'blood', '0.0.26', 'bin'),
  process.env.LLVM_HOME || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'LLVM', 'bin'),
];
const env = { ...process.env, PATH: [...homes.filter((d) => fs.existsSync(d)), process.env.PATH || process.env.Path].join(path.delimiter) };
delete env.Path;

function blood(folder, ...args) {
  const res = spawnSync('blood', args, { cwd: path.join(ROOT, folder), env, stdio: 'inherit' });
  if (res.error) { console.error(`Couldn’t run Blood: ${res.error.message}`); process.exit(1); }
  if (res.status) process.exit(res.status);
}

const dev = process.argv.includes('--dev');
for (const [folder, file] of Object.entries(PACKAGES)) {
  blood(folder, 'check');
  if (process.argv.includes('--check')) continue;
  const out = path.join(ROOT, 'src', 'core', file);
  blood(folder, 'build', '-o', out, '--emit', 'cdylib', '--target', 'wasm32-unknown-unknown', ...(dev ? ['--opt', '1'] : ['--opt', '3', '--lto', 'full']));
  console.log(`${path.relative(ROOT, out)}: ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}
