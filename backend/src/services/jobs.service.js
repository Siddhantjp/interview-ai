'use strict';

const { AppError } = require('../lib/errors');
const { runAsSystem, runAsUser } = require('../db/rls');

const GENERIC_ERROR = 'Something went wrong while processing. Please try again.';

/** AppErrors below 500 are the user's/data's fault: retrying cannot help. */
const isPermanent = (err) => err instanceof AppError && err.status < 500 && err.status !== 429;

/**
 * Tracked background-job runner.
 *
 * A handler is `async (ctx) => result`, where ctx = { job, progress(stage, pct) }.
 * The runner persists status/stage/progress (the UI reads these), classifies
 * failures as permanent vs transient, and only rethrows transient ones so the
 * queue retries them with backoff.
 *
 * @param {object} deps { jobs: processingJob model, log }
 */
function createJobRunner({ jobs, log = console }) {
  /**
   * @param {string} jobId       processing_jobs.id
   * @param {object} queueJob    BullMQ job (attemptsMade, opts.attempts) — optional (inline mode)
   * @param {(ctx) => Promise<object>} handler
   */
  async function run(jobId, queueJob, handler) {
    // A worker has no logged-in user: look the job up as the system, then do the work as its owner.
    const row = await runAsSystem(() => jobs.findById(jobId));
    if (!row) {
      log.error?.({ jobId }, 'processing job row not found');
      return;
    }
    if (row.status === 'succeeded') return; // duplicate delivery
    return runAsUser(row.user_id, () => execute(row, jobId, queueJob, handler));
  }

  async function execute(row, jobId, queueJob, handler) {
    await jobs.markRunning(jobId);
    // Progress reporting is best-effort: it must never fail the job itself.
    const progress = async (stage, pct) => {
      try {
        await jobs.setProgress(jobId, stage, pct);
      } catch {
        /* ignore */
      }
    };

    try {
      const result = await handler({ job: row, progress });
      await jobs.markSucceeded(jobId, result);
    } catch (err) {
      const permanent = isPermanent(err);
      const maxAttempts = queueJob?.opts?.attempts ?? 1;
      const attemptsMade = (queueJob?.attemptsMade ?? 0) + 1;
      const willRetry = !permanent && attemptsMade < maxAttempts;

      const error = {
        code: err instanceof AppError ? err.code : 'PROCESSING_FAILED',
        message: err instanceof AppError && err.expose ? err.message : GENERIC_ERROR,
      };
      log.error?.({ err, jobId, kind: row.kind, attemptsMade, permanent }, 'job failed');

      if (willRetry) {
        await jobs.markRetrying(jobId, error);
        throw err; // let the queue back off and retry
      }
      await jobs.markFailed(jobId, error);
      // Terminal: don't rethrow, or the queue would retry a job we've declared dead.
    }
  }

  return { run };
}

module.exports = { createJobRunner, isPermanent, GENERIC_ERROR };
