'use strict';

/**
 * Migration runner (node-pg-migrate, programmatic API).
 *   npm run migrate            → apply all pending migrations
 *   npm run migrate -- down    → roll back one migration
 *   npm run migrate -- status  → list applied migrations
 */

const path = require('path');
const config = require('../src/config/env');

async function main() {
  const { runner } = await import('node-pg-migrate');
  const direction = process.argv[2] === 'down' ? 'down' : 'up';
  const { host, port, user, password, database, ssl } = config.postgres;

  const base = {
    databaseUrl: { host, port, user, password, database, ssl },
    dir: path.resolve(__dirname, '../migrations'),
    migrationsTable: 'pgmigrations',
    // Migrations are plain SQL with "-- Up Migration" / "-- Down Migration" markers.
    checkOrder: true,
    log: (msg) => console.log(`[migrate] ${msg}`),
  };

  if (process.argv[2] === 'status') {
    const done = await runner({ ...base, direction: 'up', dryRun: true });
    console.log(done.length ? `Pending: ${done.map((m) => m.name).join(', ')}` : 'Up to date.');
    return;
  }

  const applied = await runner({
    ...base,
    direction,
    count: direction === 'down' ? 1 : Infinity,
  });
  console.log(`[migrate] ${direction}: ${applied.length} migration(s) applied.`);

  if (direction === 'up') await require('./seed-skills').run();
}

main().catch((err) => {
  console.error('[migrate] failed:', err.message);
  process.exit(1);
});
