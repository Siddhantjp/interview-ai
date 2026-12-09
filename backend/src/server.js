'use strict';

// Load and validate env vars first — throws if misconfigured
const config = require('./config/env');
const logger = require('./lib/logger');

require('./workers/handlers'); // register job handlers (needed for inline queue mode)
const app = require('./app');
const { pool, testConnection: pgTest } = require('./db/postgres');
const { testConnection: neo4jTest, close: neo4jClose } = require('./db/neo4j');
const { closeQueue } = require('./lib/queue');
const { closeRedis } = require('./lib/redis');

async function start() {
  logger.info('[Server] Verifying database connections...');
  await pgTest();

  // Neo4j is optional at startup — warn but don't crash if it's not running
  try {
    await neo4jTest();
    // Keep the shared skill-prerequisite ontology in the graph up to date
    await require('./graph').ensureOntology();
  } catch (err) {
    logger.warn(`[Server] Neo4j unavailable — ${err.message}. Graph writes will fail until it is up.`);
  }

  if (config.queue.mode === 'inline') {
    logger.warn('[Server] QUEUE_MODE=inline — background jobs run inside the API process (dev only).');
  } else if (config.queue.inProcessWorker) {
    // One small host (e.g. a free web service with no separate worker): the API also consumes the Redis queue.
    require('./lib/queue').startWorker({ concurrency: config.queue.concurrency });
    logger.info({ concurrency: config.queue.concurrency }, '[Server] background worker running in this process');
  }

  // Add or refresh the hand-written coding problems (each is run against its own tests before it is served).
  require('./coding')
    .seedAuthored(require('./coding/problems.seed'))
    .then((s) => logger.info(s, 'coding problems seeded'))
    .catch((err) => logger.warn({ err: err.message }, 'coding problems could not be seeded'));

  const stopSweeper = require('./maintenance/sweeper').startSweeper({
    pool,
    log: logger,
    // Re-judge questions that have new answers or reports since they were last judged.
    tasks: {
      questions_recalibrated: () => require('./calibration').recalibrateStale(),
      reminders: () => require('./reminders').sendDue(),
    },
  });

  const server = app.listen(config.port, () => {
    logger.info(`[Server] ${config.env} mode on http://localhost:${config.port}`);
  });

  // ── Graceful Shutdown ──────────────────────────────────────────────────────
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[Server] ${signal} received — shutting down gracefully...`);
    // Hard stop if connections refuse to drain
    setTimeout(() => process.exit(1), 15_000).unref();
    stopSweeper();
    server.close(async () => {
      await closeQueue().catch(() => {});
      await closeRedis().catch(() => {});
      await neo4jClose().catch(() => {});
      await pool.end().catch(() => {});
      logger.info('[Server] Clean exit.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => logger.error({ err: reason }, 'unhandledRejection'));

start().catch((err) => {
  logger.error({ err }, '[Server] Failed to start');
  process.exit(1);
});
