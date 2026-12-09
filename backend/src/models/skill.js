'use strict';

const { pool } = require('../db/postgres');

/** All aliases joined to their canonical skill (used to warm the resolver cache). */
async function loadAll(db = pool) {
  const { rows } = await db.query(
    `SELECT a.alias_key, s.name, s.display_name, s.category
       FROM skill_aliases a JOIN skills s ON s.id = a.skill_id`
  );
  return rows;
}

/**
 * Insert a new (extracted) skill plus its alias key. If another process created
 * the alias or skill first, return the existing canonical row instead.
 */
async function insertSkill({ name, display_name, category }, key, db = pool) {
  const client = db.connect ? await db.connect() : db;
  try {
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO skills (name, display_name, category, source)
       VALUES ($1, $2, $3, 'extracted')
       ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id, name, display_name, category`,
      [name, display_name, category]
    );
    const skill = ins.rows[0];
    await client.query(
      'INSERT INTO skill_aliases (alias_key, skill_id) VALUES ($1, $2) ON CONFLICT (alias_key) DO NOTHING',
      [key, skill.id]
    );
    // If the alias already pointed elsewhere, honour that mapping.
    const { rows } = await client.query(
      `SELECT s.name, s.display_name, s.category
         FROM skill_aliases a JOIN skills s ON s.id = a.skill_id WHERE a.alias_key = $1`,
      [key]
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (client.release) client.release();
  }
}

/** Idempotently load the curated seed ontology. Returns the number of skills upserted. */
async function seed(entries, db = pool) {
  let count = 0;
  for (const { display, category, aliases } of entries) {
    const name = display.toLowerCase();
    const { rows } = await db.query(
      `INSERT INTO skills (name, display_name, category, source)
       VALUES ($1, $2, $3, 'seed')
       ON CONFLICT (name) DO UPDATE
         SET display_name = EXCLUDED.display_name, category = EXCLUDED.category, source = 'seed'
       RETURNING id`,
      [name, display, category]
    );
    const keys = new Set([display, ...aliases].map((a) => require('../services/skills.service').aliasKey(a)));
    for (const key of keys) {
      if (!key) continue;
      await db.query(
        `INSERT INTO skill_aliases (alias_key, skill_id) VALUES ($1, $2)
         ON CONFLICT (alias_key) DO UPDATE SET skill_id = EXCLUDED.skill_id`,
        [key, rows[0].id]
      );
    }
    count++;
  }
  return count;
}

module.exports = { loadAll, insertSkill, seed };
