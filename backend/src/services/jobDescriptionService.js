'use strict';

/**
 * Job Description service — parse JD text, extract skills/requirements,
 * store in Postgres and Neo4j knowledge graph.
 */

async function parseAndStore(_payload) {
  // TODO: use LLM to extract skills/requirements; persist to Postgres + Neo4j
  return { id: null, message: 'parseAndStore not yet implemented' };
}

async function findById(_id) {
  // TODO: query Postgres
  return null;
}

module.exports = { parseAndStore, findById };
