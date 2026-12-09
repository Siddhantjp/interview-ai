'use strict';

const neo4j = require('neo4j-driver');
const config = require('../config/env');

/** Singleton Neo4j driver — reuse across the entire application. */
const driver = neo4j.driver(
  config.neo4j.uri,
  neo4j.auth.basic(config.neo4j.user, config.neo4j.password),
  {
    maxConnectionPoolSize: 50,
    connectionAcquisitionTimeout: 5000,
  }
);

/**
 * Verify Neo4j connectivity by running a trivial Cypher query.
 * @returns {Promise<void>}
 */
async function testConnection() {
  const session = driver.session({ database: 'neo4j' });
  try {
    await session.run('RETURN 1 AS ok');
    console.log('[Neo4j] Connection verified.');
  } finally {
    await session.close();
  }
}

/**
 * Gracefully close the driver (call on process exit).
 * @returns {Promise<void>}
 */
async function close() {
  await driver.close();
}

module.exports = { driver, testConnection, close };
