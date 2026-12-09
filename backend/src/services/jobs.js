'use strict';

// Wired singleton: tracked-job runner + helper to create-and-enqueue a job.
const logger = require('../lib/logger');
const jobs = require('../models/processingJob');
const { enqueue } = require('../lib/queue');
const { createJobRunner } = require('./jobs.service');

const runner = createJobRunner({ jobs, log: logger });

/** Create the tracking row, then enqueue the work. Returns the job row. */
async function start({ userId, kind, refId }) {
  const row = await jobs.create({ userId, kind, refId });
  try {
    await enqueue(kind, { jobId: row.id }, { jobId: row.id });
  } catch (err) {
    // Never leave a row that says "queued" for work nobody will do: callers dedupe on it.
    await jobs.markFailed(row.id, { code: 'ENQUEUE_FAILED', message: 'Could not start this job. Please try again.' }).catch(() => {});
    throw err;
  }
  return row;
}

module.exports = { run: runner.run, start, jobs };
