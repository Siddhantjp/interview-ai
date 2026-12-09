'use strict';

// Wired singleton: real Neo4j reads + Postgres audit trail.
const logger = require('../lib/logger');
const queries = require('./queries');
const consultations = require('../models/graphConsultation');
const { createGraphService } = require('./service');
const { createOntologySync } = require('./ontology');

const ensureOntology = createOntologySync(queries.syncOntology);

const service = createGraphService({
  fetchRows: queries.fetchRows,
  audit: consultations,
  ensureOntology,
  log: logger,
});

module.exports = { ...service, ensureOntology, queries, consultations };
