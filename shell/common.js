'use strict';

// Shared by the shell (inside the exe) and scripts/release.js: version
// comparison, the code bundle format and the update manifest's signature.
// This file ships inside the installer, so changing it needs a new installer.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const PACK_FORMAT = 1;
const MANIFEST_FORMAT = 1;

/** Compare "1.2.3" versions. Returns <0, 0 or >0. Anything unparsable sorts lowest. */
function cmpVersion(a, b) {
  const parse = (v) => (/^\d+\.\d+\.\d+$/.test(String(v)) ? String(v).split('.').map(Number) : [-1, -1, -1]);
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

const isVersion = (v) => /^\d+\.\d+\.\d+$/.test(String(v));

/** A relative path that stays inside the folder it is written to. */
function safeRelative(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) return false;
  const norm = path.posix.normalize(rel.replace(/\\/g, '/'));
  return !norm.startsWith('../') && norm !== '..' && !path.posix.isAbsolute(norm) && !/^[a-z]:/i.test(norm);
}

/**
 * Pack a folder into a code bundle: gzip of JSON { format, version, minShell, files }.
 * @param {string} dir
 * @param {{ version: string, minShell: string }} meta
 */
function createPack(dir, meta) {
  const files = {};
  const walk = (sub) => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) files[rel] = fs.readFileSync(path.join(dir, rel)).toString('base64');
    }
  };
  walk('');
  const body = JSON.stringify({ format: PACK_FORMAT, version: meta.version, minShell: meta.minShell, files });
  return zlib.gzipSync(body, { level: 9 });
}

/** Unpack a code bundle into `dest`, which must not exist yet. Returns its meta. */
function extractPack(buffer, dest) {
  const pack = JSON.parse(zlib.gunzipSync(buffer).toString('utf8'));
  if (!pack || pack.format !== PACK_FORMAT || !isVersion(pack.version) || !isVersion(pack.minShell)) {
    throw new Error('Not an Eclipse code bundle');
  }
  const names = Object.keys(pack.files || {});
  if (!names.includes('main/main.js')) throw new Error('Code bundle has no main/main.js');
  for (const rel of names) {
    if (!safeRelative(rel)) throw new Error(`Code bundle has an unsafe path: ${rel}`);
  }
  for (const rel of names) {
    const file = path.join(dest, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(pack.files[rel], 'base64'));
  }
  const meta = { version: pack.version, minShell: pack.minShell };
  fs.writeFileSync(path.join(dest, 'code.json'), JSON.stringify(meta, null, 2));
  return meta;
}

/** Sign a manifest payload with an Ed25519 private key (PEM). */
function signManifest(payload, privateKeyPem) {
  const signed = JSON.stringify({ format: MANIFEST_FORMAT, ...payload });
  const sig = crypto.sign(null, Buffer.from(signed, 'utf8'), privateKeyPem).toString('base64');
  return JSON.stringify({ signed, sig }, null, 2);
}

/** Verify a manifest file's text against the public key. Returns the payload or throws. */
function verifyManifest(text, publicKeyPem) {
  const outer = JSON.parse(text);
  if (!outer || typeof outer.signed !== 'string' || typeof outer.sig !== 'string') throw new Error('Update manifest is malformed');
  const ok = crypto.verify(null, Buffer.from(outer.signed, 'utf8'), publicKeyPem, Buffer.from(outer.sig, 'base64'));
  if (!ok) throw new Error('Update manifest signature is not valid');
  const payload = JSON.parse(outer.signed);
  if (payload.format !== MANIFEST_FORMAT || !isVersion(payload.version)) throw new Error('Update manifest format is not supported');
  return payload;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

module.exports = { cmpVersion, isVersion, createPack, extractPack, signManifest, verifyManifest, sha256, safeRelative };
