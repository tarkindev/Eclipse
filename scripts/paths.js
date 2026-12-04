'use strict';

const os = require('node:os');
const path = require('node:path');

/** Where the update signing key lives: ECLIPSE_SIGNING_KEY, or ~/.eclipse-release/update-signing-key.pem. */
function privateKeyPath() {
  return process.env.ECLIPSE_SIGNING_KEY
    ? path.resolve(process.env.ECLIPSE_SIGNING_KEY)
    : path.join(os.homedir(), '.eclipse-release', 'update-signing-key.pem');
}

module.exports = { privateKeyPath };
