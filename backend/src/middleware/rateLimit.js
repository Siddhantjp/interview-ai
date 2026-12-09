'use strict';

const rateLimit = require('express-rate-limit');
const config = require('../config/env');

function makeStore(prefix) {
  // Shared store only when Redis is actually in use (multi-instance safe).
  if (config.queue.mode !== 'redis') return undefined;
  const { RedisStore } = require('rate-limit-redis');
  const { getRedis } = require('../lib/redis');
  return new RedisStore({
    prefix: `rl:${prefix}:`,
    sendCommand: (...args) => getRedis().call(...args),
  });
}

function limiter({ name, windowMs, limit, message }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => config.isTest,
    store: makeStore(name),
    handler: (_req, res) =>
      res.status(429).json({ error: { code: 'RATE_LIMITED', message } }),
  });
}

/** Broad per-IP limit for the whole API. */
const apiLimiter = limiter({
  name: 'api',
  windowMs: 60_000,
  limit: 300,
  message: 'Too many requests, please slow down.',
});

/** Strict limit for credential endpoints (login, register, reset). */
const authLimiter = limiter({
  name: 'auth',
  windowMs: 15 * 60_000,
  limit: 30,
  message: 'Too many attempts. Please try again in a few minutes.',
});

/** Limit for endpoints that trigger LLM work. */
const llmLimiter = limiter({
  name: 'llm',
  windowMs: 60_000,
  limit: 20,
  message: 'You are sending requests too quickly. Please wait a moment.',
});

/** Limit for endpoints that execute candidate code (each run uses a sandbox). */
const codeLimiter = limiter({
  name: 'code',
  windowMs: 60_000,
  limit: 30,
  message: 'You are running code too quickly. Please wait a moment.',
});

module.exports = { apiLimiter, authLimiter, llmLimiter, codeLimiter, limiter };
