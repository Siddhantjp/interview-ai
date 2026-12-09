'use strict';

/**
 * Session model — query helpers for the `sessions` table.
 * Schema:
 *
 *   CREATE TABLE sessions (
 *     id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 *     user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 *     mode        TEXT NOT NULL,         -- 'skill_test' | 'mock_interview'
 *     status      TEXT NOT NULL DEFAULT 'active',
 *     metadata    JSONB,
 *     created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 *     updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
 *   );
 */

const { pool } = require('../db/postgres');

async function findById(id) {
  const { rows } = await pool.query('SELECT * FROM sessions WHERE id = $1', [id]);
  return rows[0] || null;
}

async function findByUserId(userId) {
  const { rows } = await pool.query(
    'SELECT * FROM sessions WHERE user_id = $1 ORDER BY created_at DESC',
    [userId]
  );
  return rows;
}

async function create({ userId, mode, metadata }) {
  const { rows } = await pool.query(
    'INSERT INTO sessions (user_id, mode, metadata) VALUES ($1, $2, $3) RETURNING *',
    [userId, mode, metadata ? JSON.stringify(metadata) : null]
  );
  return rows[0];
}

module.exports = { findById, findByUserId, create };
