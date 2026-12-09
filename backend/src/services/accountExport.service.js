'use strict';

const { pool } = require('../db/postgres');

/**
 * Everything we hold about a user, as one JSON document (data portability).
 * Excludes credentials, tokens and the uploaded files themselves.
 */
async function exportUserData(userId, db = pool) {
  const q = async (sql, params = [userId]) => (await db.query(sql, params)).rows;

  const [user] = await q('SELECT id, email, name, role, email_verified_at, created_at FROM users WHERE id = $1');
  const tests = await q(
    `SELECT t.id, t.mode, t.status, t.jd_id, t.overall_score, t.created_at, t.completed_at, t.questions,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('question_index', s.question_index, 'skill', s.skill, 'score', s.raw_score, 'feedback', s.feedback))
                        FROM test_scores s WHERE s.test_id = t.id), '[]'::jsonb) AS scores,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('question_index', a.question_index, 'answer', a.user_answer))
                        FROM test_answers a WHERE a.test_id = t.id), '[]'::jsonb) AS answers
       FROM tests t WHERE t.user_id = $1 ORDER BY t.created_at`
  );
  const interviews = await q(
    `SELECT i.id, i.jd_id, i.status, i.overall_score, i.results, i.started_at, i.completed_at,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('idx', t.idx, 'speaker', t.speaker, 'phase', t.phase, 'content', t.content) ORDER BY t.idx)
                        FROM interview_turns t WHERE t.interview_id = i.id), '[]'::jsonb) AS transcript
       FROM interviews i WHERE i.user_id = $1 ORDER BY i.started_at`
  );

  return {
    exported_at: new Date().toISOString(),
    user,
    profile: (await q('SELECT * FROM profiles WHERE user_id = $1'))[0] || null,
    self_ratings: await q('SELECT skill_name, display_name, level, updated_at FROM skill_self_ratings WHERE user_id = $1'),
    resumes: await q('SELECT id, original_filename, status, structured_data, upload_timestamp AS created_at FROM resumes WHERE user_id = $1 ORDER BY upload_timestamp'),
    job_descriptions: await q('SELECT id, role_title, company, source_url, structured_data, status, created_at FROM job_descriptions WHERE user_id = $1 ORDER BY created_at'),
    tests,
    interviews,
    reports: await q('SELECT id, jd_id, readiness, verdict, confidence, data, created_at FROM reports WHERE user_id = $1 ORDER BY created_at'),
    review_schedule: await q('SELECT question_id, skill_name, due_at, last_score FROM review_items WHERE user_id = $1'),
    graph_consultations: await q('SELECT id, purpose, ref_id, created_at FROM graph_consultations WHERE user_id = $1 ORDER BY created_at'),
  };
}

module.exports = { exportUserData };
