'use strict';

const { pool } = require('../db/postgres');

async function findReport(id, userId, db = pool) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return null;
  const { rows } = await db.query('SELECT id FROM reports WHERE id = $1 AND user_id = $2', [id, userId]);
  return rows[0] || null;
}

async function findReportById(id, db = pool) {
  const { rows } = await db.query('SELECT id, created_at, data FROM reports WHERE id = $1', [id]);
  return rows[0] || null;
}

async function insert(s, db = pool) {
  const { rows } = await db.query(
    'INSERT INTO report_shares (report_id, user_id, token_hash, include_name, expires_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [s.reportId, s.userId, s.tokenHash, s.includeName, s.expiresAt]
  );
  return rows[0];
}

async function listForReport(reportId, userId, db = pool) {
  const { rows } = await db.query('SELECT * FROM report_shares WHERE report_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 50', [reportId, userId]);
  return rows;
}

async function revoke(id, userId, db = pool) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id))) return false;
  const { rowCount } = await db.query('UPDATE report_shares SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1 AND user_id = $2', [id, userId]);
  return rowCount === 1;
}

async function findByHash(tokenHash, db = pool) {
  const { rows } = await db.query('SELECT * FROM report_shares WHERE token_hash = $1', [tokenHash]);
  return rows[0] || null;
}

async function touch(id, db = pool) {
  await db.query('UPDATE report_shares SET views = views + 1, last_viewed_at = NOW() WHERE id = $1', [id]);
}

module.exports = { findReport, findReportById, insert, listForReport, revoke, findByHash, touch };
