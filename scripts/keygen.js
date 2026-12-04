'use strict';

// Makes the Ed25519 key pair that signs updates. Run once: `npm run keygen`.
//  - The private key goes outside the project (it must never be committed or
//    shared). Back it up: without it you can't publish updates that existing
//    installs will accept.
//  - The public key goes into shell/, so it's built into the exe.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { privateKeyPath } = require('./paths');

const publicFile = path.join(__dirname, '..', 'shell', 'update-public-key.pem');
const privateFile = privateKeyPath();

if (fs.existsSync(privateFile)) {
  console.error(`A signing key already exists at ${privateFile}. Not replacing it.`);
  process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
fs.mkdirSync(path.dirname(privateFile), { recursive: true });
fs.writeFileSync(privateFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
fs.writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }));

console.log(`Private signing key: ${privateFile}`);
console.log('  Keep it secret and back it up. Without it, installed copies will not accept new updates.');
console.log(`Public key (built into the exe): ${publicFile}`);
