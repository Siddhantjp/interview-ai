'use strict';

const IORedis = require('ioredis');
const config = require('../config/env');
const logger = require('./logger');

let client;

/**
 * Shared ioredis connection (lazy). `maxRetriesPerRequest: null` is required by BullMQ.
 */
function getRedis() {
  if (!client) {
    client = new IORedis(config.redis.url, { maxRetriesPerRequest: null, lazyConnect: false });
    client.on('error', (err) => logger.error({ err: err.message }, '[Redis] connection error'));
  }
  return client;
}

async function closeRedis() {
  if (client) {
    await client.quit().catch(() => {});
    client = null;
  }
}

module.exports = { getRedis, closeRedis };
