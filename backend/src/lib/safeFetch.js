'use strict';

/**
 * Fetch a user-supplied URL without becoming an SSRF proxy.
 *
 *  - http/https on ports 80/443 only
 *  - the destination IP is validated AT CONNECT TIME (custom `lookup`), which also
 *    defeats DNS-rebinding; private, loopback, link-local and metadata ranges are refused
 *  - redirects are followed manually (max 3) and each hop is re-validated
 *  - hard timeout and response-size cap
 */

const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const { badRequest, unprocessable } = require('./errors');

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const blocked = new net.BlockList();
for (const [net4, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(net4, prefix, 'ipv4');
for (const [net6, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  blocked.addSubnet(net6, prefix, 'ipv6');
}

function isBlockedAddress(address) {
  const family = net.isIPv6(address) ? 'ipv6' : 'ipv4';
  // IPv4-mapped IPv6 (::ffff:127.0.0.1) must be judged as the IPv4 address
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return blocked.check(mapped[1], 'ipv4');
  return blocked.check(address, family);
}

function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIPv6(addresses) ? 6 : 4 }];
    const ok = list.filter((a) => !isBlockedAddress(a.address));
    if (ok.length === 0) return callback(Object.assign(new Error('Destination is not allowed'), { code: 'EBLOCKED' }));
    if (options.all) return callback(null, ok);
    return callback(null, ok[0].address, ok[0].family);
  });
}

function parseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('That does not look like a valid URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw badRequest('Only http(s) URLs are supported.');
  if (url.username || url.password) throw badRequest('URLs with embedded credentials are not allowed.');
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  if (!['80', '443'].includes(port)) throw badRequest('Only standard web ports are allowed.');
  // A literal IP skips DNS, so check it directly.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedAddress(host)) throw badRequest('That address is not allowed.');
  return url;
}

function requestOnce(url) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(
      url,
      {
        method: 'GET',
        lookup: guardedLookup,
        timeout: TIMEOUT_MS,
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; InterviewAIBot/1.0)',
          accept: 'text/html,text/plain;q=0.9,*/*;q=0.1',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ redirect: new URL(res.headers.location, url).toString() });
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy(Object.assign(new Error('Response too large'), { code: 'ETOOBIG' }));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () =>
          resolve({ status, contentType: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks) })
        );
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end();
  });
}

/** @returns {Promise<{ body: Buffer, contentType: string, finalUrl: string }>} */
async function safeFetch(rawUrl) {
  let url = parseUrl(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let res;
    try {
      res = await requestOnce(url);
    } catch (err) {
      if (err.code === 'EBLOCKED') throw badRequest('That address is not allowed.');
      if (err.code === 'ETOOBIG') throw unprocessable('That page is too large to import.');
      if (err.code === 'ETIMEDOUT') throw unprocessable('The site took too long to respond.');
      throw unprocessable('Could not reach that URL.');
    }
    if (res.redirect) {
      url = parseUrl(res.redirect);
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      throw unprocessable(`The site responded with status ${res.status}. Try pasting the job description instead.`);
    }
    return { body: res.body, contentType: res.contentType, finalUrl: url.toString() };
  }
  throw unprocessable('Too many redirects.');
}

module.exports = { safeFetch, isBlockedAddress, parseUrl };
