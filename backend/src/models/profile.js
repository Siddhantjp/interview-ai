'use strict';

const { pool } = require('../db/postgres');

const FIELDS = ['target_role', 'timeline_weeks', 'weekly_hours', 'self_level', 'learning_style', 'concerns'];

async function get(userId, db = pool) {
  const { rows } = await db.query('SELECT * FROM profiles WHERE user_id = $1', [userId]);
  return rows[0] || null;
}

/** Create or update the profile. Only the provided fields change; omitted ones are kept. */
async function upsert(userId, partial, db = pool) {
  const values = FIELDS.map((f) => (partial[f] === undefined ? null : partial[f]));
  const provided = FIELDS.map((f) => partial[f] !== undefined);
  const { rows } = await db.query(
    `INSERT INTO profiles (user_id, ${FIELDS.join(', ')})
     VALUES ($1, ${FIELDS.map((_, i) => `$${i + 2}`).join(', ')})
     ON CONFLICT (user_id) DO UPDATE SET
       ${FIELDS.map((f, i) => `${f} = CASE WHEN $${i + 2 + FIELDS.length} THEN EXCLUDED.${f} ELSE profiles.${f} END`).join(',\n       ')},
       updated_at = NOW()
     RETURNING *`,
    [userId, ...values, ...provided]
  );
  return rows[0];
}

async function getRatings(userId, db = pool) {
  const { rows } = await db.query(
    'SELECT skill_name, display_name, level FROM skill_self_ratings WHERE user_id = $1',
    [userId]
  );
  return rows;
}

async function upsertRatings(userId, ratings, db = pool) {
  for (const r of ratings) {
    await db.query(
      `INSERT INTO skill_self_ratings (user_id, skill_name, display_name, level)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, skill_name) DO UPDATE
         SET level = EXCLUDED.level, display_name = EXCLUDED.display_name, updated_at = NOW()`,
      [userId, r.name, r.display, r.level]
    );
  }
}

async function setFollowups(userId, followups, db = pool) {
  await db.query(
    `INSERT INTO profiles (user_id, followups) VALUES ($1, $2::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET followups = EXCLUDED.followups, updated_at = NOW()`,
    [userId, JSON.stringify(followups)]
  );
}

async function markCompleted(userId, db = pool) {
  const { rows } = await db.query(
    `UPDATE profiles SET onboarding_status = 'completed', completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
      WHERE user_id = $1 RETURNING *`,
    [userId]
  );
  return rows[0];
}

module.exports = { get, upsert, getRatings, upsertRatings, setFollowups, markCompleted, FIELDS };
