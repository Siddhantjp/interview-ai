'use strict';

/**
 * Score model — query helpers for the `scores` table.
 * Schema:
 *
 *   CREATE TABLE scores (
 *     id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 *     session_id  UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 *     category    TEXT NOT NULL,   -- e.g. 'communication', 'technical', 'problem_solving'
 *     score       NUMERIC(5, 2),
 *     feedback    TEXT,
 *     created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *   );
 */

const { pool } = require('../db/postgres');

async function findBySessionId(sessionId) {
  const { rows } = await pool.query(
    'SELECT * FROM scores WHERE session_id = $1 ORDER BY category ASC',
    [sessionId]
  );
  return rows;
}

async function upsert({ sessionId, category, score, feedback }) {
  const { rows } = await pool.query(
    `INSERT INTO scores (session_id, category, score, feedback)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (session_id, category) DO UPDATE
       SET score = EXCLUDED.score, feedback = EXCLUDED.feedback
     RETURNING *`,
    [sessionId, category, score, feedback]
  );
  return rows[0];
}

module.exports = { findBySessionId, upsert };
