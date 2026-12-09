'use strict';

/** Data access for assessments (the `tests` table and its answers, scores, events, review schedule). */

const { pool } = require('../db/postgres');

// ── Tests ─────────────────────────────────────────────────────────────────────

async function create(t, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO tests (user_id, resume_id, jd_id, questions, correct_answers, status, consultation_id,
                        mode, config)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,'in_progress',$6,$7,$8::jsonb)
     RETURNING *`,
    [
      t.userId, t.resumeId, t.jdId, JSON.stringify(t.questions), JSON.stringify(t.correctAnswers),
      t.consultationId, t.mode, JSON.stringify(t.config),
    ]
  );
  return rows[0];
}

async function findForUser(testId, userId, db = pool) {
  const { rows } = await db.query('SELECT * FROM tests WHERE id = $1 AND user_id = $2', [testId, userId]);
  return rows[0] || null;
}

/**
 * Append a question (adaptive mode). Succeeds only if the test still has exactly `expectedLength`
 * questions, so two racing "next" calls cannot both append.
 * @returns {Promise<boolean>} true if this call appended
 */
async function appendQuestion(testId, expectedLength, question, answerKey, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE tests
        SET questions = questions || $3::jsonb, correct_answers = correct_answers || $4::jsonb
      WHERE id = $1 AND status = 'in_progress' AND jsonb_array_length(questions) = $2`,
    [testId, expectedLength, JSON.stringify([question]), JSON.stringify([answerKey])]
  );
  return rowCount === 1;
}

/** Atomically complete a test. Returns false if someone else already did. */
async function complete(testId, overall10, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE tests
        SET status = 'completed', completed_at = NOW(), overall_score = $2, score = $3
      WHERE id = $1 AND status = 'in_progress'`,
    [testId, overall10, Math.round(overall10 * 10)]
  );
  return rowCount === 1;
}

// ── Answers ───────────────────────────────────────────────────────────────────

async function getAnswers(testId, db = pool) {
  const { rows } = await db.query('SELECT question_index, user_answer, locked FROM test_answers WHERE test_id = $1', [testId]);
  return new Map(rows.map((r) => [r.question_index, r]));
}

/** @returns {Promise<boolean>} false if the answer was locked (already checked) */
async function saveAnswer(testId, index, answer, db = pool) {
  const { rowCount } = await db.query(
    `INSERT INTO test_answers (test_id, question_index, user_answer)
     VALUES ($1, $2, $3)
     ON CONFLICT (test_id, question_index)
     DO UPDATE SET user_answer = EXCLUDED.user_answer, submitted_at = NOW()
     WHERE test_answers.locked = FALSE`,
    [testId, index, answer]
  );
  return rowCount === 1;
}

async function lockAnswer(testId, index, db = pool) {
  await db.query('UPDATE test_answers SET locked = TRUE WHERE test_id = $1 AND question_index = $2', [testId, index]);
}

async function recordGradedAnswer(testId, index, userAnswer, isCorrect, score10, db = pool) {
  await db.query(
    `INSERT INTO test_answers (test_id, question_index, user_answer, is_correct, score)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (test_id, question_index) DO UPDATE SET is_correct = $4, score = $5`,
    [testId, index, userAnswer, isCorrect, score10 / 10]
  );
}

// ── Scores ────────────────────────────────────────────────────────────────────

async function getScores(testId, db = pool) {
  const { rows } = await db.query('SELECT * FROM test_scores WHERE test_id = $1 ORDER BY question_index', [testId]);
  return rows;
}

async function upsertScore(testId, s, db = pool) {
  const covered = s.criteria ? s.criteria.filter((c) => c.status === 'yes' || c.status === 'partial').map((c) => c.point) : null;
  const missed = s.criteria ? s.criteria.filter((c) => c.status === 'no' || c.status === 'partial').map((c) => c.point) : null;
  await db.query(
    `INSERT INTO test_scores
       (test_id, question_index, skill, question_type, raw_score, reasoning, key_points_covered, key_points_missed,
        criteria, feedback, graded_by, low_confidence)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12)
     ON CONFLICT (test_id, question_index) DO UPDATE SET
       raw_score = EXCLUDED.raw_score, reasoning = EXCLUDED.reasoning,
       key_points_covered = EXCLUDED.key_points_covered, key_points_missed = EXCLUDED.key_points_missed,
       criteria = EXCLUDED.criteria, feedback = EXCLUDED.feedback, graded_by = EXCLUDED.graded_by,
       low_confidence = EXCLUDED.low_confidence, scored_at = NOW()`,
    [
      testId, s.index, s.skill, s.type, s.score, s.feedback ?? null,
      covered ? JSON.stringify(covered) : null, missed ? JSON.stringify(missed) : null,
      s.criteria ? JSON.stringify(s.criteria) : null, s.feedback ?? null, s.gradedBy, s.lowConfidence ?? false,
    ]
  );
}

// ── Events (integrity signals) ────────────────────────────────────────────────

const MAX_EVENTS = 500;

async function addEvent(testId, type, questionIndex, db = pool) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM test_events WHERE test_id = $1', [testId]);
  if (rows[0].n >= MAX_EVENTS) return false;
  await db.query('INSERT INTO test_events (test_id, type, question_index) VALUES ($1, $2, $3)', [testId, type, questionIndex ?? null]);
  return true;
}

async function eventSummary(testId, db = pool) {
  const { rows } = await db.query('SELECT type, count(*)::int AS n FROM test_events WHERE test_id = $1 GROUP BY type', [testId]);
  const out = { blur: 0, hidden: 0, visible: 0, paste: 0, copy: 0 };
  for (const r of rows) out[r.type] = r.n;
  return out;
}

// ── Spaced repetition ─────────────────────────────────────────────────────────

async function reviewItem(userId, questionId, db = pool) {
  const { rows } = await db.query('SELECT * FROM review_items WHERE user_id = $1 AND question_id = $2', [userId, questionId]);
  return rows[0] || null;
}

async function upsertReview(userId, questionId, skillName, next, lastScore, db = pool) {
  await db.query(
    `INSERT INTO review_items (user_id, question_id, skill_name, due_at, interval_days, ease, repetitions, last_score)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (user_id, question_id) DO UPDATE SET
       due_at = EXCLUDED.due_at, interval_days = EXCLUDED.interval_days, ease = EXCLUDED.ease,
       repetitions = EXCLUDED.repetitions, last_score = EXCLUDED.last_score, updated_at = NOW()`,
    [userId, questionId, skillName, next.due_at, next.interval_days, next.ease, next.repetitions, lastScore]
  );
}

async function dropReview(userId, questionId, db = pool) {
  await db.query('DELETE FROM review_items WHERE user_id = $1 AND question_id = $2', [userId, questionId]);
}

/** Due review questions (still-active bank questions only), most overdue first. */
async function dueReviewQuestions(userId, limit, db = pool) {
  const { rows } = await db.query(
    `SELECT q.*, r.due_at, r.repetitions
       FROM review_items r JOIN questions q ON q.id = r.question_id
      WHERE r.user_id = $1 AND r.due_at <= NOW() AND q.status = 'active'
      ORDER BY r.due_at ASC LIMIT $2`,
    [userId, limit]
  );
  return rows;
}

async function reviewSummary(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS scheduled,
            count(*) FILTER (WHERE r.due_at <= NOW())::int AS due,
            min(r.due_at) FILTER (WHERE r.due_at > NOW()) AS next_due_at
       FROM review_items r JOIN questions q ON q.id = r.question_id
      WHERE r.user_id = $1 AND q.status = 'active'`,
    [userId]
  );
  const bySkill = await db.query(
    `SELECT r.skill_name AS skill, count(*)::int AS due
       FROM review_items r JOIN questions q ON q.id = r.question_id
      WHERE r.user_id = $1 AND r.due_at <= NOW() AND q.status = 'active'
      GROUP BY r.skill_name ORDER BY due DESC`,
    [userId]
  );
  return { ...rows[0], by_skill: bySkill.rows };
}

module.exports = {
  create, findForUser, appendQuestion, complete,
  getAnswers, saveAnswer, lockAnswer, recordGradedAnswer,
  getScores, upsertScore,
  addEvent, eventSummary,
  reviewItem, upsertReview, dropReview, dueReviewQuestions, reviewSummary,
  MAX_EVENTS,
};
