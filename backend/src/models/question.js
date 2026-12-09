'use strict';

const crypto = require('crypto');
const { pool } = require('../db/postgres');

/** Stable hash of the question wording (case/punctuation-insensitive) for de-duplication. */
const textHash = (text) =>
  crypto.createHash('sha256').update(String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()).digest('hex');

/**
 * Active bank questions for a slot that this user has not seen, best first:
 * grounded before ungrounded, then least-used, then random.
 */
async function findCandidates({ skill, type, difficulty, userId, groundedOnly = false, exclude = [], limit = 5 }, db = pool) {
  const { rows } = await db.query(
    `SELECT q.*
       FROM questions q
      WHERE q.skill_name = $1 AND q.type = $2 AND COALESCE(q.calibrated_difficulty, q.difficulty) = $3 AND q.status = 'active'
        AND ($4::boolean = FALSE OR q.grounded)
        AND NOT (q.id = ANY($5::uuid[]))
        AND NOT EXISTS (SELECT 1 FROM question_exposure e WHERE e.user_id = $6 AND e.question_id = q.id)
      ORDER BY q.grounded DESC, q.attempts ASC, random()
      LIMIT $7`,
    [skill, type, difficulty, groundedOnly, exclude, userId, limit]
  );
  return rows;
}

/** Insert a question; if the same wording already exists for the skill, return the existing row. */
async function insert(q, db = pool) {
  const hash = textHash(q.questionText);
  const { rows } = await db.query(
    `INSERT INTO questions
       (skill_name, type, difficulty, question_text, options, correct_answer, explanation, key_points,
        grounded, source_chunk_ids, sources, verification, prompt_version, model, text_hash)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9,$10::uuid[],$11::jsonb,$12::jsonb,$13,$14,$15)
     ON CONFLICT (skill_name, type, difficulty, text_hash) DO NOTHING
     RETURNING *`,
    [
      q.skill, q.type, q.difficulty, q.questionText,
      q.options ? JSON.stringify(q.options) : null,
      q.correctAnswer, q.explanation || null,
      q.keyPoints ? JSON.stringify(q.keyPoints) : null,
      q.grounded, q.sourceChunkIds || [], JSON.stringify(q.sources || []),
      q.verification ? JSON.stringify(q.verification) : null,
      q.promptVersion || null, q.model || null, hash,
    ]
  );
  if (rows[0]) return { question: rows[0], created: true };
  const existing = await db.query(
    'SELECT * FROM questions WHERE skill_name = $1 AND type = $2 AND difficulty = $3 AND text_hash = $4',
    [q.skill, q.type, q.difficulty, hash]
  );
  return { question: existing.rows[0], created: false };
}

async function markExposure(userId, questionIds, testId, db = pool) {
  for (const id of questionIds) {
    await db.query(
      `INSERT INTO question_exposure (user_id, question_id, test_id) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, question_id) DO UPDATE SET test_id = EXCLUDED.test_id`,
      [userId, id, testId]
    );
  }
}

/** Fold a scored attempt into the question's statistics. @param {{questionId:string, score:number}[]} results score 0–10 */
async function recordResults(results, db = pool) {
  for (const r of results) {
    await db.query('UPDATE questions SET attempts = attempts + 1, score_sum = score_sum + $2 WHERE id = $1', [r.questionId, r.score]);
  }
}

/**
 * Record a user's report (one per user per question, changing it replaces it). Whether the question
 * should be flagged or retired is decided afterwards from ALL the evidence by the calibration policy.
 */
async function report({ questionId, userId, reason, detail }, db = pool) {
  const ins = await db.query(
    `INSERT INTO question_reports (question_id, user_id, reason, detail) VALUES ($1,$2,$3,$4)
     ON CONFLICT (question_id, user_id) DO UPDATE SET reason = EXCLUDED.reason, detail = EXCLUDED.detail
     RETURNING (xmax = 0) AS inserted`,
    [questionId, userId, reason, detail || null]
  );
  if (ins.rows[0].inserted) {
    await db.query('UPDATE questions SET report_count = report_count + 1 WHERE id = $1', [questionId]);
  }
  return { inserted: ins.rows[0].inserted };
}

/** Retire questions grounded in passages that no longer exist (the source changed). */
async function retireByChunks(chunkIds, db = pool) {
  if (!chunkIds.length) return 0;
  const { rowCount } = await db.query(
    "UPDATE questions SET status = 'retired', status_source = 'source', status_reason = 'the passage it was written from changed or was removed' WHERE source_chunk_ids && $1::uuid[] AND status <> 'retired'",
    [chunkIds]
  );
  return rowCount;
}

async function hasSeen(userId, questionId, db = pool) {
  const { rowCount } = await db.query('SELECT 1 FROM question_exposure WHERE user_id = $1 AND question_id = $2', [userId, questionId]);
  return rowCount > 0;
}

async function findMany(ids, db = pool) {
  if (!ids.length) return new Map();
  const { rows } = await db.query('SELECT * FROM questions WHERE id = ANY($1::uuid[])', [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}

async function findById(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM questions WHERE id = $1', [id]);
  return rows[0] || null;
}

async function bankStats(db = pool) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'active')::int AS active,
            count(*) FILTER (WHERE status = 'active' AND grounded)::int AS grounded_active,
            count(*) FILTER (WHERE status = 'flagged')::int AS flagged,
            count(*) FILTER (WHERE status = 'retired')::int AS retired
       FROM questions`
  );
  return rows[0];
}

module.exports = { textHash, findCandidates, insert, markExposure, recordResults, report, retireByChunks, hasSeen, findMany, findById, bankStats };
