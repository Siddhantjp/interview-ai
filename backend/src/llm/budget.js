'use strict';

/**
 * A per-user daily allowance of language-model tokens, so one account cannot run up the bill or exhaust the
 * shared provider quota for everyone else. Usage is the sum of tokens (in + out) the ledger recorded for the
 * user over the last 24 hours. A limit of 0 means unlimited. Calls made on nobody's behalf (system work such
 * as corpus ingestion) are never limited.
 *
 * The total is cached briefly and bumped as calls finish, so checking costs no database query per call.
 */

const DAY_MS = 86_400_000;

function createBudget({ limit, used, now = Date.now, ttlMs = 20_000 }) {
  const cache = new Map(); // userId -> { total, at }

  async function total(userId) {
    const hit = cache.get(userId);
    if (hit && now() - hit.at < ttlMs) return hit.total;
    const value = await used(userId, new Date(now() - DAY_MS));
    cache.set(userId, { total: value, at: now() });
    return value;
  }

  return {
    limit,
    enabled: limit > 0,
    /** @returns {{ exceeded: boolean, used: number, limit: number }} */
    async check(userId) {
      if (!(limit > 0) || !userId) return { exceeded: false, used: 0, limit };
      const u = await total(userId);
      return { exceeded: u >= limit, used: u, limit };
    },
    /** Count tokens from a finished call without waiting for the next refresh. */
    record(userId, tokens) {
      const hit = cache.get(userId);
      if (hit) hit.total += tokens;
    },
    async usage(userId) {
      cache.delete(userId);
      const u = await total(userId);
      return { used: u, limit, remaining: limit > 0 ? Math.max(0, limit - u) : null, window_hours: 24 };
    },
  };
}

module.exports = { createBudget };
