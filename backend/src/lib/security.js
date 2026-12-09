'use strict';

const crypto = require('crypto');
const argon2 = require('@node-rs/argon2');
const config = require('../config/env');

// argon2id with OWASP-recommended minimums (19 MiB, t=2, p=1)
const ARGON_OPTS = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

const hashPassword = (password) => argon2.hash(password, ARGON_OPTS);

async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/** Opaque random token (sent to the client / emailed). */
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/** Keyed hash for storing tokens: a DB leak alone can't be replayed. */
const hashToken = (token) =>
  crypto.createHmac('sha256', config.auth.refreshPepper).update(token).digest('hex');

// Hash of a throwaway password — verified against when the account doesn't exist,
// so login latency doesn't reveal which emails are registered.
let dummyHashPromise;
const dummyHash = () => (dummyHashPromise ||= hashPassword(randomToken(16)));

module.exports = { hashPassword, verifyPassword, randomToken, hashToken, dummyHash };
