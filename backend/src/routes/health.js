'use strict';

const express = require('express');
const router = express.Router();
const { testConnection: pgTest } = require('../db/postgres');
const { testConnection: neo4jTest } = require('../db/neo4j');

/**
 * GET /api/health
 * Confirms Postgres and Neo4j connections are alive.
 */
router.get('/', async (_req, res) => {
  const result = {
    status: 'ok',
    timestamp: new Date().toISOString(),
    postgres: 'unknown',
    neo4j: 'unknown',
  };

  try {
    await pgTest();
    result.postgres = 'connected';
  } catch (err) {
    result.postgres = `error: ${err.message}`;
    result.status = 'degraded';
  }

  try {
    await neo4jTest();
    result.neo4j = 'connected';
  } catch (err) {
    result.neo4j = `error: ${err.message}`;
    result.status = 'degraded';
  }

  const httpStatus = result.status === 'ok' ? 200 : 503;
  res.status(httpStatus).json(result);
  return;
});

module.exports = router;
