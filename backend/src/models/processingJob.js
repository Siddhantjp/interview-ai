'use strict';

const { pool } = require('../db/postgres');

async function create({ userId, kind, refId = null }, db = pool) {
  const { rows } = await db.query(
    'INSERT INTO processing_jobs (user_id, kind, ref_id) VALUES ($1, $2, $3) RETURNING *',
    [userId, kind, refId]
  );
  return rows[0];
}

async function findById(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM processing_jobs WHERE id = $1', [id]);
  return rows[0] || null;
}

async function findByIdForUser(id, userId, db = pool) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const { rows } = await db.query('SELECT * FROM processing_jobs WHERE id = $1 AND user_id = $2', [id, userId]);
  return rows[0] || null;
}

async function markRunning(id, db = pool) {
  await db.query(
    `UPDATE processing_jobs
        SET status = 'running', attempts = attempts + 1, started_at = COALESCE(started_at, NOW()),
            error = NULL, updated_at = NOW()
      WHERE id = $1`,
    [id]
  );
}

async function setProgress(id, stage, progress, db = pool) {
  await db.query(
    'UPDATE processing_jobs SET stage = $2, progress = $3, updated_at = NOW() WHERE id = $1',
    [id, stage, Math.max(0, Math.min(100, Math.round(progress)))]
  );
}

async function markSucceeded(id, result, db = pool) {
  await db.query(
    `UPDATE processing_jobs
        SET status = 'succeeded', stage = 'done', progress = 100, result = $2::jsonb,
            error = NULL, finished_at = NOW(), updated_at = NOW()
      WHERE id = $1`,
    [id, JSON.stringify(result ?? {})]
  );
}

async function markFailed(id, error, db = pool) {
  await db.query(
    `UPDATE processing_jobs
        SET status = 'failed', error = $2::jsonb, finished_at = NOW(), updated_at = NOW()
      WHERE id = $1`,
    [id, JSON.stringify(error)]
  );
}

/** A transient failure that will be retried: back to queued, keep the error visible. */
async function markRetrying(id, error, db = pool) {
  await db.query(
    `UPDATE processing_jobs SET status = 'queued', stage = 'retrying', error = $2::jsonb, updated_at = NOW()
      WHERE id = $1`,
    [id, JSON.stringify(error)]
  );
}

/** The newest job of a kind for a user (and optionally a ref), or null. */
async function findLatest({ userId, kind, refId = null }, db = pool) {
  const { rows } = await db.query(
    `SELECT * FROM processing_jobs
      WHERE user_id = $1 AND kind = $2 AND ($3::uuid IS NULL OR ref_id = $3)
      ORDER BY created_at DESC LIMIT 1`,
    [userId, kind, refId]
  );
  return rows[0] || null;
}

module.exports = { create, findById, findByIdForUser, findLatest, markRunning, setProgress, markSucceeded, markFailed, markRetrying };
