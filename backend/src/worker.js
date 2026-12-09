'use strict';

// Background worker process: `npm run worker` (requires QUEUE_MODE=redis).
const config = require('./config/env');
const logger = require('./lib/logger');
require('./workers/handlers');
const { startWorker, closeQueue } = require('./lib/queue');
const { closeRedis } = require('./lib/redis');
const { pool } = require('./db/postgres');
const { close: neo4jClose } = require('./db/neo4j');

startWorker({ concurrency: 5 });
logger.info({ mode: config.queue.mode }, '[Worker] started');

async function shutdown(signal) {
  logger.info(`[Worker] ${signal} received — draining`);
  await closeQueue();
  await closeRedis();
  await pool.end().catch(() => {});
  await neo4jClose().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
