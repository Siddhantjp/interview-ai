'use strict';

/**
 * Transcript model — query helpers for the `transcripts` table.
 * Schema:
 *
 *   CREATE TABLE transcripts (
 *     id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 *     session_id  UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 *     role        TEXT NOT NULL,   -- 'user' | 'assistant'
 *     content     TEXT NOT NULL,
 *     turn_index  INTEGER NOT NULL,
 *     created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *   );
 */

const { pool } = require('../db/postgres');

async function findBySessionId(sessionId) {
  const { rows } = await pool.query(
    'SELECT * FROM transcripts WHERE session_id = $1 ORDER BY turn_index ASC',
    [sessionId]
  );
  return rows;
}

async function addTurn({ sessionId, role, content, turnIndex }) {
  const { rows } = await pool.query(
    'INSERT INTO transcripts (session_id, role, content, turn_index) VALUES ($1, $2, $3, $4) RETURNING *',
    [sessionId, role, content, turnIndex]
  );
  return rows[0];
}

module.exports = { findBySessionId, addTurn };
