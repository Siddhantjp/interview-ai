// Spins up a throwaway real PostgreSQL (embedded binaries) on a scratch port in a
// temp directory — fully isolated from any developer database.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });

const USER = 'it_user';
const PASSWORD = 'it_pass';
const DB = 'it_db';
const APP_USER = 'it_app';
const APP_PASSWORD = 'it_app_pass';

export async function startEmbeddedPg() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const PORT = await freePort();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interviewai-pg-'));
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port: PORT,
    user: USER,
    password: PASSWORD,
    persistent: false,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase(DB);

  // The application connects as an ordinary role (like production), so row-level security really applies.
  // Migrations run as the superuser (databaseUrl below); tables it creates are granted to the app role.
  const { default: pgmod } = await import('pg');
  const admin = new pgmod.Client({ host: '127.0.0.1', port: PORT, user: USER, password: PASSWORD, database: DB });
  await admin.connect();
  await admin.query(`CREATE ROLE ${APP_USER} LOGIN PASSWORD '${APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS`);
  await admin.query(`GRANT ALL ON SCHEMA public TO ${APP_USER}`);
  await admin.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${USER} IN SCHEMA public GRANT ALL ON TABLES TO ${APP_USER}`);
  await admin.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${USER} IN SCHEMA public GRANT ALL ON SEQUENCES TO ${APP_USER}`);
  await admin.end();

  return {
    // Queries outside a user scope act as the system here so tests can insert fixtures; rls.test.js turns that off.
    env: { POSTGRES_HOST: '127.0.0.1', POSTGRES_PORT: String(PORT), POSTGRES_USER: APP_USER, POSTGRES_PASSWORD: APP_PASSWORD, POSTGRES_DB: DB, RLS_UNSCOPED: 'system' },
    databaseUrl: { host: '127.0.0.1', port: PORT, user: USER, password: PASSWORD, database: DB },
    async stop() {
      await pg.stop().catch(() => {});
      // Windows can hold the directory for a moment after Postgres exits; cleanup must never fail a run.
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {
        /* left in the OS temp folder; harmless */
      }
    },
  };
}

export async function migrate(databaseUrl, direction = 'up', count = Infinity) {
  const { runner } = await import('node-pg-migrate');
  return runner({
    databaseUrl,
    dir: path.resolve(import.meta.dirname, '../../migrations'),
    migrationsTable: 'pgmigrations',
    direction,
    count,
    checkOrder: true,
    log: () => {},
  });
}
