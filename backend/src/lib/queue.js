'use strict';

/**
 * Job queue abstraction.
 *
 *   QUEUE_MODE=redis  → BullMQ: durable, retried with backoff, processed by `npm run worker`.
 *   QUEUE_MODE=inline → jobs run in-process (development without Redis only).
 *
 * Feature code only ever calls `enqueue(name, data)`; handlers are registered in
 * workers/handlers.js, so switching modes needs no call-site changes.
 */

const config = require('../config/env');
const logger = require('./logger');

const QUEUE_NAME = 'interviewai';
const handlers = new Map();
let queue;
let worker;

function registerHandler(name, fn) {
  handlers.set(name, fn);
}

function getQueue() {
  if (!queue) {
    const { Queue } = require('bullmq');
    const { getRedis } = require('./redis');
    queue = new Queue(QUEUE_NAME, {
      connection: getRedis(),
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 3600, count: 1000 },
        removeOnFail: { age: 7 * 86400 },
      },
    });
  }
  return queue;
}

/**
 * Enqueue a job.
 * @param {string} name   registered handler name, e.g. "resume.extract"
 * @param {object} data   JSON-serializable payload
 * @param {{ jobId?: string, delayMs?: number }} [opts] jobId makes the enqueue idempotent
 * @returns {Promise<{ id: string }>}
 */
async function enqueue(name, data, opts = {}) {
  if (config.queue.mode === 'redis') {
    const job = await getQueue().add(name, data, { jobId: opts.jobId, delay: opts.delayMs });
    return { id: job.id };
  }

  if (!handlers.has(name)) throw new Error(`No handler registered for job "${name}"`);
  const id = opts.jobId || `inline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  setTimeout(async () => {
    try {
      await handlers.get(name)(data, { id, name, attemptsMade: 0 });
    } catch (err) {
      logger.error({ err, job: name, id }, 'inline job failed');
    }
  }, opts.delayMs || 0);
  return { id };
}

/** Start the BullMQ worker (call from the worker process). */
function startWorker({ concurrency = 5 } = {}) {
  if (config.queue.mode !== 'redis') {
    throw new Error('Worker requires QUEUE_MODE=redis');
  }
  const { Worker } = require('bullmq');
  const { getRedis } = require('./redis');
  worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const fn = handlers.get(job.name);
      if (!fn) throw new Error(`No handler registered for job "${job.name}"`);
      return fn(job.data, job);
    },
    { connection: getRedis(), concurrency }
  );
  worker.on('failed', (job, err) =>
    logger.error({ err: err.message, job: job?.name, id: job?.id, attempt: job?.attemptsMade }, 'job failed')
  );
  worker.on('completed', (job) => logger.info({ job: job.name, id: job.id }, 'job completed'));
  return worker;
}

async function closeQueue() {
  await worker?.close();
  await queue?.close();
}

module.exports = { registerHandler, enqueue, startWorker, closeQueue, QUEUE_NAME };
