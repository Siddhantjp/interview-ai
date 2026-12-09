'use strict';

/** Data access for system design rounds. */

const { pool } = require('../db/postgres');

async function create(r, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO design_rounds (user_id, jd_id, prompt_slug, difficulty, consultation_id) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [r.userId, r.jdId, r.promptSlug, r.difficulty, r.consultationId]
  );
  return rows[0];
}

async function findForUser(id, userId, db = pool) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const { rows } = await db.query('SELECT * FROM design_rounds WHERE id = $1 AND user_id = $2', [id, userId]);
  return rows[0] || null;
}

async function listForUser(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT id, prompt_slug, difficulty, status, overall, created_at, submitted_at, evaluated_at
       FROM design_rounds WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [userId]
  );
  return rows.map((r) => ({ ...r, overall: r.overall == null ? null : Number(r.overall) }));
}

async function completedSlugs(userId, db = pool) {
  const { rows } = await db.query("SELECT prompt_slug, max(evaluated_at) AS last FROM design_rounds WHERE user_id = $1 AND status = 'evaluated' GROUP BY 1", [userId]);
  return new Map(rows.map((r) => [r.prompt_slug, r.last]));
}

/** Save a draft. Only while the round is still a draft. @returns {Promise<boolean>} */
async function saveDraft(id, userId, { sections, diagram }, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE design_rounds SET sections = $3::jsonb, diagram = $4::jsonb, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'draft'`,
    [id, userId, JSON.stringify(sections), JSON.stringify(diagram)]
  );
  return rowCount === 1;
}

/** draft -> submitted, atomically. @returns {Promise<boolean>} false if it was already submitted */
async function claimSubmit(id, userId, { sections, diagram, analysis }, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE design_rounds SET status = 'submitted', sections = $3::jsonb, diagram = $4::jsonb, analysis = $5::jsonb, submitted_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'draft'`,
    [id, userId, JSON.stringify(sections), JSON.stringify(diagram), JSON.stringify(analysis)]
  );
  return rowCount === 1;
}

/** submitted -> evaluated. @returns {Promise<boolean>} false if somebody else finished it first */
async function complete(id, evaluation, overall, db = pool) {
  const { rowCount } = await db.query(
    `UPDATE design_rounds SET status = 'evaluated', evaluation = $2::jsonb, overall = $3, evaluated_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND status = 'submitted'`,
    [id, JSON.stringify(evaluation), overall]
  );
  return rowCount === 1;
}

/** Exactly-once claim of the knowledge-graph write. */
async function claimGraphSync(id, db = pool) {
  const { rowCount } = await db.query('UPDATE design_rounds SET graph_synced_at = NOW() WHERE id = $1 AND graph_synced_at IS NULL', [id]);
  return rowCount === 1;
}

async function releaseGraphSync(id, db = pool) {
  await db.query('UPDATE design_rounds SET graph_synced_at = NULL WHERE id = $1', [id]);
}

module.exports = { create, findForUser, listForUser, completedSlugs, saveDraft, claimSubmit, complete, claimGraphSync, releaseGraphSync };
