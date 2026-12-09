'use strict';

const { pool } = require('../db/postgres');

/** Persist one consultation of the knowledge graph. Returns its id. */
async function record({ userId, purpose, refId = null, jdId = null, snapshot }, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO graph_consultations (user_id, purpose, ref_id, target_jd_id, snapshot)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
    [userId, purpose, refId, jdId, JSON.stringify(snapshot)]
  );
  return rows[0].id;
}

/** Attach the artefact (test, report, …) that the consultation produced. */
async function linkRef(id, refId, db = pool) {
  await db.query('UPDATE graph_consultations SET ref_id = $2 WHERE id = $1 AND ref_id IS NULL', [id, refId]);
}

async function listForUser(userId, { limit = 50, purpose } = {}, db = pool) {
  const { rows } = await db.query(
    `SELECT id, purpose, ref_id, target_jd_id, snapshot, created_at
       FROM graph_consultations
      WHERE user_id = $1 AND ($3::text IS NULL OR purpose = $3)
      ORDER BY created_at DESC LIMIT $2`,
    [userId, Math.min(Math.max(limit, 1), 200), purpose || null]
  );
  return rows;
}

module.exports = { record, linkRef, listForUser };
