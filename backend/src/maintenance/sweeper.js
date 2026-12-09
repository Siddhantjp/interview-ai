'use strict';

/**
 * Housekeeping that keeps the database tidy. Every rule only removes things nobody can use any more;
 * nothing a user has answered or been scored on is touched.
 *
 *   - spent / expired login and email tokens
 *   - interviews opened but never answered
 *   - assessments created but never answered
 *   - old LLM call-ledger rows
 *
 * Safe to run on every instance: a Postgres advisory lock lets only one sweep run at a time.
 */

const { runAsSystem } = require('../db/rls');

const DAY = 86_400_000;
const LOCK_KEY = 704_201; // arbitrary, unique to this job

const DEFAULTS = {
  tokenGraceDays: 7,
  idleInterviewDays: 7,
  idleTestDays: 30,
  llmLedgerDays: 90,
};

async function sweep(db, opts = {}, now = new Date()) {
  const o = { ...DEFAULTS, ...opts };
  const ago = (days) => new Date(now.getTime() - days * DAY);
  const out = {};
  const run = async (key, sql, params) => {
    out[key] = (await db.query(sql, params)).rowCount;
  };

  await run('refresh_tokens', 'DELETE FROM refresh_tokens WHERE expires_at < $1', [ago(o.tokenGraceDays)]);
  await run('email_tokens', 'DELETE FROM email_tokens WHERE expires_at < $1 OR used_at < $1', [ago(o.tokenGraceDays)]);

  // An interview nobody has spoken in is abandoned; one with answers is left for its owner to finish.
  await run(
    'interviews_abandoned',
    `UPDATE interviews i
        SET status = 'abandoned', completed_at = $1, state = jsonb_set(state, '{awaiting}', '"done"')
      WHERE i.status = 'active' AND i.started_at < $2
        AND NOT EXISTS (SELECT 1 FROM interview_turns t WHERE t.interview_id = i.id AND t.role = 'candidate')`,
    [now, ago(o.idleInterviewDays)]
  );

  await run(
    'tests_removed',
    `DELETE FROM tests t
      WHERE t.status = 'in_progress' AND t.created_at < $1
        AND NOT EXISTS (SELECT 1 FROM test_answers a WHERE a.test_id = t.id)`,
    [ago(o.idleTestDays)]
  );

  await run('llm_calls', 'DELETE FROM llm_calls WHERE created_at < $1', [ago(o.llmLedgerDays)]);
  return out;
}

/** Run one sweep unless another instance is already doing so. Returns null when skipped. */
async function sweepOnce(pool, opts, now, tasks = {}) {
  // Housekeeping spans every user, so it is the one caller that runs as the system.
  return runAsSystem(() => sweepLocked(pool, opts, now, tasks));
}

async function sweepLocked(pool, opts, now, tasks) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS got', [LOCK_KEY]);
    if (!rows[0].got) return null;
    try {
      const out = await sweep(client, opts, now);
      // Extra housekeeping that should also run on one instance at a time (e.g. re-judging questions).
      for (const [name, fn] of Object.entries(tasks)) {
        try {
          out[name] = await fn();
        } catch (err) {
          out[name] = { error: err.message };
        }
      }
      return out;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

function startSweeper({ pool, log = console, intervalMs = 6 * 3600_000, opts, tasks = {} } = {}) {
  const tick = async () => {
    try {
      const r = await sweepOnce(pool, opts, undefined, tasks);
      if (r) log.info?.({ removed: r }, 'maintenance sweep done');
    } catch (err) {
      log.warn?.({ err: err.message }, 'maintenance sweep failed');
    }
  };
  const first = setTimeout(tick, 60_000);
  const timer = setInterval(tick, intervalMs);
  first.unref();
  timer.unref();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

module.exports = { sweep, sweepOnce, startSweeper, DEFAULTS };
