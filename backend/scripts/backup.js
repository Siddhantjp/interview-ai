'use strict';

/**
 * PostgreSQL backup / restore using the standard client tools (pg_dump, pg_restore).
 *
 *   npm run backup                      -> backups/interviewai-<timestamp>.dump
 *   npm run backup:restore -- <file>    -> restores into the configured database (asks you to pass --yes)
 *
 * Custom-format dumps are compressed and can be restored selectively. The tools must be on PATH.
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const config = require('../src/config/env');

const pg = config.postgres;
// libpq reads these, so the password never appears on a command line.
const pgEnv = { ...process.env, PGHOST: pg.host, PGPORT: String(pg.port), PGUSER: pg.user, PGPASSWORD: pg.password, PGDATABASE: pg.database };

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: pgEnv });
  if (r.error) {
    console.error(`Could not run ${cmd}: ${r.error.message}. Is the PostgreSQL client installed and on PATH?`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status || 1);
};

const [mode, file] = process.argv.slice(2).filter((a) => a !== '--yes');
if (mode === 'restore') {
  if (!file || !fs.existsSync(file)) {
    console.error('Usage: npm run backup:restore -- <file.dump> --yes');
    process.exit(1);
  }
  if (!process.argv.includes('--yes')) {
    console.error('Restoring replaces existing objects in the target database. Re-run with --yes to confirm.');
    process.exit(1);
  }
  run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--dbname', pg.database, file]);
  console.log('Restore complete. Run `npm run migrate` to apply any newer migrations.');
} else {
  const dir = path.resolve(__dirname, '../../backups');
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `interviewai-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
  run('pg_dump', ['--format=custom', '--no-owner', '--file', out]);
  console.log(`Backup written: ${out}`);
}
