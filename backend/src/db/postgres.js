'use strict';

const { Pool } = require('pg');
const config = require('../config/env');

/** Singleton connection pool — reuse across the entire application. */
const pool = new Pool({
  host: config.postgres.host,
  port: config.postgres.port,
  user: config.postgres.user,
  password: config.postgres.password,
  database: config.postgres.database,
  ssl: config.postgres.ssl,
  // Sensible pool defaults
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

require('./rls').install(pool, { unscoped: config.rls.unscoped });

pool.on('error', (err) => {
  console.error('[Postgres] Unexpected pool error:', err.message);
});

/**
 * Test the connection by running a trivial query.
 * @returns {Promise<void>}
 */
async function testConnection() {
  const client = await pool.connect();
  try {
    await client.query('SELECT 1');
    console.log('[Postgres] Connection verified.');
    const { rows } = await client.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    if (rows[0]?.rolsuper || rows[0]?.rolbypassrls) {
      console.warn('[Postgres] WARNING: this database role bypasses row-level security (superuser or BYPASSRLS). Connect as an ordinary role in production.');
    }
  } finally {
    client.release();
  }
}

module.exports = { pool, testConnection };
