'use strict';

const { pool } = require('../db/postgres');

async function create({ userId, resumeId, rawText = '', roleTitle = null, company = null, sourceUrl = null }, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO job_descriptions (user_id, resume_id, raw_text, role_title, company, source_url, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'processing') RETURNING *`,
    [userId, resumeId, rawText, roleTitle, company, sourceUrl]
  );
  return rows[0];
}

/** The user's job descriptions, newest first (for choosing which to compare). */
async function listForUser(userId, db = pool) {
  const { rows } = await db.query(
    "SELECT id, role_title, company, status, created_at FROM job_descriptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
    [userId]
  );
  return rows;
}

async function findById(id, db = pool) {
  const { rows } = await db.query('SELECT * FROM job_descriptions WHERE id = $1', [id]);
  return rows[0] || null;
}

async function setRawText(id, rawText, db = pool) {
  await db.query('UPDATE job_descriptions SET raw_text = $2 WHERE id = $1', [id, rawText]);
}

async function setReady(id, structuredData, roleTitle, db = pool) {
  const { rows } = await db.query(
    `UPDATE job_descriptions
        SET structured_data = $2::jsonb, role_title = COALESCE($3, role_title), status = 'ready'
      WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(structuredData), roleTitle || null]
  );
  return rows[0];
}

async function setFailed(id, db = pool) {
  await db.query("UPDATE job_descriptions SET status = 'failed' WHERE id = $1", [id]);
}

module.exports = { create, listForUser, findById, setRawText, setReady, setFailed };
