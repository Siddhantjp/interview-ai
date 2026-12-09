'use strict';

const { pool } = require('../db/postgres');

/**
 * Resume model — query helpers for the `resumes` table.
 */

async function create({ userId, originalFilename, rawText, status = 'uploaded', fileKey = null, fileHash = null }) {
  const { rows } = await pool.query(
    `INSERT INTO resumes (user_id, original_filename, raw_text, status, file_key, file_hash)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [userId, originalFilename, rawText, status, fileKey, fileHash]
  );
  return rows[0];
}

async function findById(id) {
  const { rows } = await pool.query('SELECT * FROM resumes WHERE id = $1', [id]);
  return rows[0] || null;
}

/**
 * Update the structured_data JSONB column and status for a resume.
 * Uses ::jsonb explicit cast and returns structured_data to verify the write.
 * @param {string} id - Resume UUID
 * @param {object} structuredData - The validated structured JSON object
 * @param {string} status - New status ('parsed' | 'failed')
 * @returns {Promise<object>} The updated row including structured_data
 */
async function updateStructuredData(id, structuredData, status) {
  const { rows } = await pool.query(
    `UPDATE resumes
        SET structured_data = $1::jsonb,
            status          = $2
      WHERE id = $3
  RETURNING id, status, structured_data`,
    [JSON.stringify(structuredData), status, id]
  );

  if (!rows[0]) {
    throw new Error(`updateStructuredData: no row found for id ${id} — UPDATE matched 0 rows`);
  }

  return rows[0];
}

/**
 * Fetch only the structured_data and status for a resume.
 * @param {string} id - Resume UUID
 */
async function findStructuredById(id) {
  const { rows } = await pool.query(
    'SELECT id, status, structured_data, upload_timestamp FROM resumes WHERE id = $1',
    [id]
  );
  return rows[0] || null;
}

async function setRawText(id, rawText) {
  await pool.query('UPDATE resumes SET raw_text = $2 WHERE id = $1', [id, rawText]);
}

/** Latest resume of this user with identical file content, if any. */
async function findByHash(userId, fileHash) {
  const { rows } = await pool.query(
    `SELECT * FROM resumes WHERE user_id = $1 AND file_hash = $2 AND structured_data IS NOT NULL
        AND NOT (structured_data ? '_extraction_error')
      ORDER BY upload_timestamp DESC LIMIT 1`,
    [userId, fileHash]
  );
  return rows[0] || null;
}

/** Clear derived data so the pipeline recomputes it from the stored file. */
async function resetDerived(id) {
  await pool.query(
    `UPDATE resumes SET raw_text = NULL, structured_data = NULL, graph_ingested = FALSE,
            status = 'uploaded' WHERE id = $1`,
    [id]
  );
}

/** The user's resume currently reflected in their knowledge graph. */
async function findActive(userId) {
  const { rows } = await pool.query(
    'SELECT * FROM resumes WHERE user_id = $1 AND graph_ingested = TRUE ORDER BY graph_ingested_at DESC LIMIT 1',
    [userId]
  );
  return rows[0] || null;
}

module.exports = { findActive, setRawText, findByHash, resetDerived, create, findById, updateStructuredData, findStructuredById };

