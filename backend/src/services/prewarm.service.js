'use strict';

/**
 * Starting and reporting question pre-generation (see assessment/prewarm.js).
 *
 * Started after onboarding completes and after a job description is analysed (once onboarding is
 * done), and by the test page if nothing has been prepared yet. One job per user and job description
 * at a time; a finished job can be run again cheaply, because slots the bank already covers cost no
 * model calls.
 */

const KIND = 'questions.prewarm';
const RETRY_AFTER_MS = 24 * 3600 * 1000;

function createPrewarmService({ jobs, startJob, missing, jdModel, profileModel, log = console, now = () => Date.now() }) {
  const isActive = (row) => row && (row.status === 'queued' || row.status === 'running');

  /**
   * Start a prewarm for this user and job description, unless one is already queued or running, or the
   * bank already holds every question their next test needs. Returns the job row, or null if none is needed.
   */
  async function start({ userId, jdId }) {
    const latest = await jobs.findLatest({ userId, kind: KIND, refId: jdId });
    if (isActive(latest)) return latest;
    const gap = await missing({ userId, jdId });
    if (gap === 0) return null;
    // Some topics have no study material yet, so their slots can never be grounded. Once a recent run has
    // tried, don't try again until the gap grows (the user took a test) or a day has passed (the corpus refreshed).
    if (latest?.status === 'succeeded' && latest.result && now() - new Date(latest.finished_at).getTime() < RETRY_AFTER_MS) {
      const unfillable = (latest.result.ungrounded || 0) + (latest.result.failed || 0);
      if (gap <= unfillable) return null;
    }
    return startJob({ userId, kind: KIND, refId: jdId });
  }

  /** Never fails the caller: preparing questions early is an optimisation, not a requirement. */
  async function startQuietly({ userId, jdId }) {
    try {
      return await start({ userId, jdId });
    } catch (err) {
      log.warn?.({ err: err.message, userId, jdId }, 'could not start question prewarm');
      return null;
    }
  }

  /** After onboarding: prepare for the newest analysed job description, if there is one. */
  async function afterOnboarding(userId) {
    const jds = await jdModel.listForUser(userId);
    const jd = jds.find((j) => j.status === 'ready');
    return jd ? startQuietly({ userId, jdId: jd.id }) : null;
  }

  /** After a job description is analysed: prepare for it, if onboarding is already done. */
  async function afterJobDescription(userId, jdId) {
    const profile = await profileModel.get(userId);
    if (profile?.onboarding_status !== 'completed') return null;
    return startQuietly({ userId, jdId });
  }

  /** What the test page shows: { status: 'none'|'queued'|'running'|'succeeded'|'failed', progress, result }. */
  async function status({ userId, jdId }) {
    const row = await jobs.findLatest({ userId, kind: KIND, refId: jdId });
    return view(row);
  }

  const view = (row) =>
    row
      ? { status: row.status, progress: row.progress, job_id: row.id, result: row.result || null }
      : { status: 'none', progress: 0, job_id: null, result: null };

  /** The page's "start if needed" call: { status: 'ready' } when nothing has to be written. */
  async function ensure({ userId, jdId }) {
    const row = await start({ userId, jdId });
    return row ? view(row) : { status: 'ready', progress: 100, job_id: null, result: null };
  }

  return { start, ensure, startQuietly, afterOnboarding, afterJobDescription, status, KIND };
}

module.exports = { createPrewarmService, KIND };
