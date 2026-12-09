'use strict';

const { pool } = require('../db/postgres');
const { notFound } = require('./errors');

// Table names are interpolated into SQL, so only allow this fixed set.
const OWNED_TABLES = new Set(['resumes', 'job_descriptions', 'gap_analyses', 'tests']);

/**
 * Assert that `id` exists in `table` AND belongs to `userId`.
 * Missing and foreign rows both yield 404, so other users' IDs can't be probed.
 */
async function assertOwns(table, id, userId) {
  if (!OWNED_TABLES.has(table)) throw new Error(`assertOwns: unsupported table "${table}"`);
  // A malformed UUID would make Postgres throw; treat it as "not found".
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const { rowCount } = await pool.query(
    `SELECT 1 FROM ${table} WHERE id = $1 AND user_id = $2`,
    [id, userId]
  );
  if (rowCount === 0) throw notFound();
}

module.exports = { assertOwns };
