'use strict';

// Wired gateway singleton: real provider client + Postgres ledger.
const { createGateway } = require('./gateway');
const { getLLMClient } = require('./llmInterface');
const { pool } = require('../db/postgres');
const logger = require('../lib/logger');

const ledger = {
  async record(e) {
    await pool.query(
      `INSERT INTO llm_calls
         (user_id, purpose, provider, model, prompt_version, tokens_in, tokens_out, latency_ms, attempts, status, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        e.userId || null,
        e.purpose,
        e.provider || 'groq',
        e.model,
        e.promptVersion || null,
        e.usage?.in ?? null,
        e.usage?.out ?? null,
        e.latencyMs ?? null,
        e.attempts,
        e.status,
        e.error ? String(e.error).slice(0, 500) : null,
      ]
    );
    logger.debug({ purpose: e.purpose, status: e.status, ms: e.latencyMs }, 'llm call');
  },
};

const config = require('../config/env');
const { createBudget } = require('./budget');

const budget = createBudget({
  limit: config.groq.dailyTokenBudget,
  // The ledger has no row-level security (it is a system table), so this works from any scope.
  used: async (userId, since) => {
    const { rows } = await pool.query('SELECT COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0)::bigint AS n FROM llm_calls WHERE user_id = $1 AND created_at >= $2', [userId, since]);
    return Number(rows[0].n);
  },
});

const gateway = createGateway({ getClient: () => getLLMClient(), ledger, budget });
gateway.budget = budget;
module.exports = gateway;
