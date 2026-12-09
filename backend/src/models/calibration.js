'use strict';

/** Data access for question attempts, statistics and moderation. Cross-user reads run as the system (see db/rls.js). */

const { pool } = require('../db/postgres');

/**
 * The answered bank questions of a finished test, with each person's average on the OTHER answers.
 * Questions that were left blank are not evidence of difficulty and are skipped.
 */
async function attemptsForTest(testId, db = pool) {
  const { rows: t } = await db.query('SELECT user_id, questions FROM tests WHERE id = $1', [testId]);
  if (!t[0]) return { userId: null, attempts: [] };
  const byIndex = new Map((t[0].questions || []).filter((q) => q.question_id).map((q) => [q.index, q]));
  const { rows: scores } = await db.query('SELECT question_index, raw_score, low_confidence FROM test_scores WHERE test_id = $1', [testId]);
  const { rows: answers } = await db.query('SELECT question_index, user_answer FROM test_answers WHERE test_id = $1', [testId]);
  const answered = new Set(answers.filter((a) => a.user_answer != null && String(a.user_answer).trim() !== '').map((a) => a.question_index));

  const usable = scores.filter((s) => answered.has(s.question_index));
  const total = usable.reduce((a, s) => a + Number(s.raw_score), 0);
  const attempts = usable
    .filter((s) => byIndex.has(s.question_index))
    .map((s) => ({
      questionId: byIndex.get(s.question_index).question_id,
      score: Number(s.raw_score),
      restAvg: usable.length >= 3 ? (total - Number(s.raw_score)) / (usable.length - 1) : null,
      lowConfidence: !!s.low_confidence,
      servedAs: byIndex.get(s.question_index).difficulty || null,
    }));
  return { userId: t[0].user_id, attempts };
}

async function insertAttempts(userId, testId, attempts, db = pool) {
  const ids = [];
  for (const a of attempts) {
    const { rowCount } = await db.query(
      `INSERT INTO question_attempts (question_id, user_id, test_id, score, rest_avg, low_confidence, served_as)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (test_id, question_id) DO NOTHING`,
      [a.questionId, userId, testId, a.score, a.restAvg, a.lowConfidence, a.servedAs]
    );
    if (rowCount) ids.push(a.questionId);
  }
  return ids;
}

/** Everything the policy needs for these questions. */
async function evidenceFor(ids, db = pool) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT q.id, q.difficulty, q.calibrated_difficulty, q.status, q.status_source, q.moderator_locked,
            COALESCE(a.attempts, 0)::int AS attempts, a.pass_rate, a.mean_gap, a.discrimination,
            COALESCE(x.exposures, 0)::int AS exposures
       FROM questions q
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE NOT low_confidence) AS attempts,
                avg((score >= 6)::int) FILTER (WHERE NOT low_confidence) AS pass_rate,
                avg(score / 10.0 - least(0.95, greatest(0.05, rest_avg / 10.0))) FILTER (WHERE NOT low_confidence AND rest_avg IS NOT NULL) AS mean_gap,
                CASE WHEN count(*) FILTER (WHERE NOT low_confidence AND rest_avg IS NOT NULL) >= 12
                     THEN corr(score, rest_avg) FILTER (WHERE NOT low_confidence AND rest_avg IS NOT NULL) END AS discrimination
           FROM question_attempts WHERE question_id = q.id
       ) a ON TRUE
       LEFT JOIN LATERAL (SELECT count(*) AS exposures FROM question_exposure WHERE question_id = q.id) x ON TRUE
      WHERE q.id = ANY($1::uuid[])`,
    [ids]
  );
  const reports = await reportCounts(ids, db);
  return rows.map((r) => ({
    id: r.id,
    label: r.difficulty,
    current: { status: r.status, source: r.status_source, locked: r.moderator_locked, calibrated: r.calibrated_difficulty },
    attempts: r.attempts,
    passRate: r.pass_rate == null ? null : Number(r.pass_rate),
    meanGap: r.mean_gap == null ? null : Number(r.mean_gap),
    discrimination: r.discrimination == null ? null : Number(r.discrimination),
    exposures: r.exposures,
    reports: reports.get(r.id) || {},
  }));
}

async function reportCounts(ids, db = pool) {
  const { rows } = await db.query(
    'SELECT question_id, reason, count(DISTINCT user_id)::int AS n FROM question_reports WHERE question_id = ANY($1::uuid[]) GROUP BY question_id, reason',
    [ids]
  );
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.question_id)) out.set(r.question_id, {});
    out.get(r.question_id)[r.reason] = r.n;
  }
  return out;
}

/** Persist a decision; logs a moderation row when the status changed. Returns true if it changed. */
async function applyDecision(e, decision, db = pool) {
  const changed = decision.status !== e.current.status;
  await db.query(
    `UPDATE questions
        SET calibrated_difficulty = $2, relative_gap = $3, pass_rate = $4, discrimination = $5, calibrated_at = NOW(),
            status = $6,
            status_source = $7,
            status_reason = CASE WHEN $8::boolean THEN $9 ELSE status_reason END
      WHERE id = $1`,
    [e.id, decision.calibrated, decision.gap, e.passRate, e.discrimination, decision.status, decision.source, changed, decision.reason]
  );
  if (changed) {
    await db.query(
      `INSERT INTO question_moderation (question_id, from_status, to_status, source, reason, evidence) VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
      [e.id, e.current.status, decision.status, decision.source || 'stats', decision.reason,
        JSON.stringify({ attempts: e.attempts, pass_rate: e.passRate, discrimination: e.discrimination, reports: e.reports, exposures: e.exposures })]
    );
  }
  return changed;
}

/** A moderator's decision. Locks the question so automatic rules leave it alone. */
async function moderate(id, status, note, actor, db = pool) {
  const { rows } = await db.query('SELECT status FROM questions WHERE id = $1', [id]);
  if (!rows[0]) return null;
  await db.query(
    `UPDATE questions SET status = $2, status_source = 'moderator', status_reason = $3, moderator_locked = TRUE WHERE id = $1`,
    [id, status, note || null]
  );
  await db.query(
    `INSERT INTO question_moderation (question_id, from_status, to_status, source, reason, actor) VALUES ($1,$2,$3,'moderator',$4,$5)`,
    [id, rows[0].status, status, note || null, actor || null]
  );
  return { from: rows[0].status, to: status };
}

async function unlock(id, db = pool) {
  await db.query('UPDATE questions SET moderator_locked = FALSE WHERE id = $1', [id]);
}

/** Questions with new attempts or reports since they were last calibrated. */
async function staleIds(limit = 500, db = pool) {
  const { rows } = await db.query(
    `SELECT q.id FROM questions q
      WHERE q.calibrated_at IS NULL AND (EXISTS (SELECT 1 FROM question_attempts a WHERE a.question_id = q.id) OR q.report_count > 0)
         OR EXISTS (SELECT 1 FROM question_attempts a WHERE a.question_id = q.id AND a.created_at > q.calibrated_at)
         OR EXISTS (SELECT 1 FROM question_reports r WHERE r.question_id = q.id AND r.created_at > q.calibrated_at)
      LIMIT $1`,
    [limit]
  );
  return rows.map((r) => r.id);
}

async function listByStatus(status, limit = 100, db = pool) {
  const { rows } = await db.query(
    `SELECT id, skill_name, type, difficulty, calibrated_difficulty, question_text, status, status_source, status_reason,
            moderator_locked, attempts, pass_rate, discrimination, report_count, calibrated_at, created_at
       FROM questions WHERE status = $1 ORDER BY report_count DESC, created_at DESC LIMIT $2`,
    [status, Math.min(Math.max(limit, 1), 500)]
  );
  return rows;
}

async function history(id, db = pool) {
  const { rows } = await db.query(
    'SELECT from_status, to_status, source, reason, evidence, actor, created_at FROM question_moderation WHERE question_id = $1 ORDER BY created_at DESC LIMIT 50',
    [id]
  );
  return rows;
}

async function difficultyDrift(db = pool) {
  const { rows } = await db.query(
    `SELECT difficulty AS label, calibrated_difficulty AS observed, count(*)::int AS n
       FROM questions WHERE calibrated_difficulty IS NOT NULL AND status = 'active' GROUP BY 1, 2 ORDER BY 1, 2`
  );
  return rows;
}

module.exports = { attemptsForTest, insertAttempts, evidenceFor, applyDecision, moderate, unlock, staleIds, listByStatus, history, reportCounts, difficultyDrift };
