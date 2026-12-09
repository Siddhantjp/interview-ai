'use strict';

/**
 * Test service — manages skill test sessions.
 */

async function startTest(_payload) {
  // TODO: create session in Postgres, generate questions via LLM
  return { id: null, message: 'startTest not yet implemented' };
}

async function submitAnswer(_sessionId, _payload) {
  // TODO: evaluate answer, update score
  return { correct: false, message: 'submitAnswer not yet implemented' };
}

async function getResults(_sessionId) {
  // TODO: aggregate scores for the session
  return null;
}

module.exports = { startTest, submitAnswer, getResults };
