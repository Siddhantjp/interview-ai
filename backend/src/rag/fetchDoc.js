'use strict';

/**
 * Where corpus documents come from: https pages (through the SSRF-hardened fetch) or files written
 * for this project and kept under backend/corpus/ (url "corpus://authored/<file>.md").
 */

const fs = require('fs');
const path = require('path');

const CORPUS_DIR = path.resolve(__dirname, '../../corpus');
const LOCAL = /^corpus:\/\/([A-Za-z0-9_\-/]+\.(?:md|txt))$/;

/** Resolve a corpus:// URL to a file inside CORPUS_DIR, or null if it is malformed or escapes it. */
function localPath(url) {
  const m = LOCAL.exec(url);
  if (!m || m[1].split('/').includes('..')) return null;
  const full = path.resolve(CORPUS_DIR, m[1]);
  return full.startsWith(CORPUS_DIR + path.sep) ? full : null;
}

const isLocal = (url) => typeof url === 'string' && url.startsWith('corpus://');

function createFetchDoc(remoteFetch) {
  return async function fetchDoc(url) {
    if (!isLocal(url)) return remoteFetch(url);
    const file = localPath(url);
    if (!file) throw new Error(`invalid corpus path: ${url}`);
    return { body: fs.readFileSync(file) };
  };
}

module.exports = { createFetchDoc, localPath, isLocal, CORPUS_DIR };
