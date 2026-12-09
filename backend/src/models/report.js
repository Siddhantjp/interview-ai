'use strict';

/** Data access for final reports, plus the read-only evidence queries a report is built from. */

const { pool } = require('../db/postgres');

async function insert(r, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO reports (user_id, resume_id, jd_id, consultation_id, readiness, verdict, confidence, data)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id, created_at`,
    [r.userId, r.resumeId, r.jdId, r.consultationId, r.readiness, r.verdict, r.confidence, JSON.stringify(r.data)]
  );
  return rows[0];
}

async function findForUser(id, userId, db = pool) {
  const { rows } = await db.query('SELECT * FROM reports WHERE id = $1 AND user_id = $2', [id, userId]);
  return rows[0] || null;
}

async function listForUser(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT r.id, r.jd_id, r.readiness, r.verdict, r.confidence, r.created_at, j.role_title, j.company
       FROM reports r LEFT JOIN job_descriptions j ON j.id = r.jd_id
      WHERE r.user_id = $1 ORDER BY r.created_at DESC LIMIT 50`,
    [userId]
  );
  return rows;
}

/** The report before `before` for the same user and job description (for progress comparison). */
async function previousFor(userId, jdId, before, db = pool) {
  const { rows } = await db.query(
    `SELECT id, readiness, data, created_at FROM reports
      WHERE user_id = $1 AND jd_id IS NOT DISTINCT FROM $2 AND created_at < $3
      ORDER BY created_at DESC LIMIT 1`,
    [userId, jdId, before]
  );
  return rows[0] || null;
}

// ── Evidence ─────────────────────────────────────────────────────────────────

/** Completed assessments for this job description, newest first, with per-skill averages. */
async function completedTests(userId, jdId, db = pool) {
  const { rows } = await db.query(
    `SELECT t.id, t.mode, t.overall_score, t.completed_at,
            COALESCE(jsonb_agg(jsonb_build_object('skill', s.skill, 'score', s.raw_score)) FILTER (WHERE s.id IS NOT NULL), '[]'::jsonb) AS scores
       FROM tests t LEFT JOIN test_scores s ON s.test_id = t.id
      WHERE t.user_id = $1 AND t.jd_id IS NOT DISTINCT FROM $2 AND t.status = 'completed'
      GROUP BY t.id ORDER BY t.completed_at DESC LIMIT 30`,
    [userId, jdId]
  );
  return rows.map((r) => ({ ...r, overall_score: r.overall_score == null ? null : Number(r.overall_score) }));
}

/** The most recent completed interview for this job description. */
async function latestInterview(userId, jdId, db = pool) {
  const { rows } = await db.query(
    `SELECT id, overall_score, results, completed_at FROM interviews
      WHERE user_id = $1 AND jd_id IS NOT DISTINCT FROM $2 AND status = 'completed' AND results IS NOT NULL
      ORDER BY completed_at DESC LIMIT 1`,
    [userId, jdId]
  );
  return rows[0] || null;
}

async function reviewDue(userId, db = pool) {
  const { rows } = await db.query(
    'SELECT COUNT(*)::int AS due FROM review_items WHERE user_id = $1 AND due_at <= NOW()',
    [userId]
  );
  return rows[0]?.due ?? 0;
}

module.exports = { insert, findForUser, listForUser, previousFor, completedTests, latestInterview, reviewDue };
