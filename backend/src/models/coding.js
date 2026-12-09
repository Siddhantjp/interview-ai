'use strict';

/** Data access for coding practice problems and attempts. */

const crypto = require('crypto');
const { pool } = require('../db/postgres');

const textHash = (s) => crypto.createHash('sha256').update(String(s).toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex');

/** Everything a client may see about a problem (never the reference solution or hidden tests). */
const PUBLIC_COLUMNS = 'id, kind, skill_name, difficulty, title, statement, starter_code, entrypoint, schema_sql, hints, source, status';

async function findById(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM coding_problems WHERE id = $1', [id]);
  return rows[0] || null;
}

async function findBySlug(slug, db = pool) {
  const { rows } = await db.query('SELECT * FROM coding_problems WHERE slug = $1', [slug]);
  return rows[0] || null;
}

async function insert(p, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO coding_problems (kind, slug, skill_name, difficulty, title, statement, starter_code, entrypoint, schema_sql,
                                  reference_solution, tests, hints, explanation, source, status, verification, text_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16::jsonb,$17)
     ON CONFLICT (kind, text_hash) DO NOTHING
     RETURNING *`,
    [p.kind, p.slug || null, p.skill, p.difficulty, p.title, p.statement, p.starterCode || '', p.entrypoint || null, p.schemaSql || null,
      p.referenceSolution, JSON.stringify(p.tests), JSON.stringify(p.hints || []), p.explanation || null, p.source, p.status,
      JSON.stringify(p.verification || null), p.textHash || textHash(p.statement)]
  );
  return rows[0] || null;
}

async function update(id, p, db = pool) {
  const { rows } = await db.query(
    `UPDATE coding_problems SET title = $2, statement = $3, starter_code = $4, entrypoint = $5, schema_sql = $6, reference_solution = $7,
            tests = $8::jsonb, hints = $9::jsonb, explanation = $10, status = $11, verification = $12::jsonb, text_hash = $13, skill_name = $14, difficulty = $15
      WHERE id = $1 RETURNING *`,
    [id, p.title, p.statement, p.starterCode || '', p.entrypoint || null, p.schemaSql || null, p.referenceSolution, JSON.stringify(p.tests),
      JSON.stringify(p.hints || []), p.explanation || null, p.status, JSON.stringify(p.verification || null), p.textHash || textHash(p.statement), p.skill, p.difficulty]
  );
  return rows[0] || null;
}

async function setStatus(id, status, db = pool) {
  await db.query('UPDATE coding_problems SET status = $2 WHERE id = $1', [id, status]);
}

async function drafts(db = pool) {
  const { rows } = await db.query("SELECT * FROM coding_problems WHERE status = 'draft'");
  return rows;
}

/** The catalogue for one user: active problems, each with that user's best result so far. */
async function catalogue(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT p.id, p.kind, p.skill_name, p.difficulty, p.title, p.source,
            COALESCE(a.attempts, 0)::int AS my_attempts, COALESCE(a.passed, FALSE) AS my_passed
       FROM coding_problems p
       LEFT JOIN (SELECT problem_id, count(*) AS attempts, bool_or(status = 'passed') AS passed
                    FROM coding_attempts WHERE user_id = $1 GROUP BY problem_id) a ON a.problem_id = p.id
      WHERE p.status = 'active'
      ORDER BY p.kind, CASE p.difficulty WHEN 'easy' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, p.title`,
    [userId]
  );
  return rows;
}

/** Active problems of a kind and skill that this user has not passed, nearest difficulty first. */
async function candidates({ userId, kind, skill = null, limit = 20 }, db = pool) {
  const { rows } = await db.query(
    `SELECT p.id, p.kind, p.skill_name, p.difficulty, p.title,
            COALESCE((SELECT count(*) FROM coding_attempts a WHERE a.user_id = $1 AND a.problem_id = p.id), 0)::int AS my_attempts
       FROM coding_problems p
      WHERE p.status = 'active' AND p.kind = $2 AND ($3::text IS NULL OR p.skill_name = $3)
        AND NOT EXISTS (SELECT 1 FROM coding_attempts a WHERE a.user_id = $1 AND a.problem_id = p.id AND a.status = 'passed')
      ORDER BY my_attempts ASC, random()
      LIMIT $4`,
    [userId, kind, skill, limit]
  );
  return rows;
}

async function attemptStats(userId, problemId, db = pool) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS attempts, count(*) FILTER (WHERE status = 'passed')::int AS passes, max(passed)::int AS best_passed
       FROM coding_attempts WHERE user_id = $1 AND problem_id = $2`,
    [userId, problemId]
  );
  return rows[0];
}

async function insertAttempt(a, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO coding_attempts (user_id, problem_id, code, status, passed, total, results, runtime_ms, graph_sync)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) RETURNING id, created_at`,
    [a.userId, a.problemId, a.code, a.status, a.passed, a.total, JSON.stringify(a.results), a.runtimeMs, a.graphSync || 'none']
  );
  await db.query('UPDATE coding_problems SET attempts = attempts + 1, solved = solved + $2 WHERE id = $1', [a.problemId, a.status === 'passed' ? 1 : 0]);
  return rows[0];
}

async function setGraphSync(attemptId, state, db = pool) {
  await db.query('UPDATE coding_attempts SET graph_sync = $2 WHERE id = $1', [attemptId, state]);
}

async function pendingGraphSync(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT a.id, a.passed, a.total, a.problem_id, p.skill_name, p.difficulty,
            (SELECT count(*) FROM coding_attempts b WHERE b.user_id = a.user_id AND b.problem_id = a.problem_id AND b.created_at <= a.created_at)::int AS attempt_no
       FROM coding_attempts a JOIN coding_problems p ON p.id = a.problem_id
      WHERE a.user_id = $1 AND a.graph_sync = 'pending'`,
    [userId]
  );
  return rows;
}

async function history(userId, problemId, limit = 10, db = pool) {
  const { rows } = await db.query(
    'SELECT id, status, passed, total, runtime_ms, created_at FROM coding_attempts WHERE user_id = $1 AND problem_id = $2 ORDER BY created_at DESC LIMIT $3',
    [userId, problemId, limit]
  );
  return rows;
}

async function lastCode(userId, problemId, db = pool) {
  const { rows } = await db.query('SELECT code FROM coding_attempts WHERE user_id = $1 AND problem_id = $2 ORDER BY created_at DESC LIMIT 1', [userId, problemId]);
  return rows[0]?.code ?? null;
}

module.exports = {
  textHash, PUBLIC_COLUMNS, findById, findBySlug, insert, update, setStatus, drafts, catalogue, candidates, attemptStats,
  insertAttempt, setGraphSync, pendingGraphSync, history, lastCode,
};
