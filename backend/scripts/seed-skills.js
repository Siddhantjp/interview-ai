'use strict';

/**
 * Load the curated skill ontology (src/data/skills.seed.json) into Postgres.
 * Idempotent. Runs automatically after `npm run migrate`; also: `npm run seed:skills`.
 */

const seedData = require('../src/data/skills.seed.json');

function flatten(data = seedData) {
  const entries = [];
  for (const [category, items] of Object.entries(data)) {
    for (const [display, aliases] of items) entries.push({ display, category, aliases });
  }
  return entries;
}

async function run() {
  const { pool } = require('../src/db/postgres');
  const skillModel = require('../src/models/skill');
  const count = await skillModel.seed(flatten());
  console.log(`[seed] ${count} canonical skills upserted.`);
  await pool.end();
}

if (require.main === module) {
  run().catch((err) => {
    console.error('[seed] failed:', err.message);
    process.exit(1);
  });
}

module.exports = { flatten, run };
