'use strict';

/**
 * LLM gateway — the single entry point for features that need structured output.
 *
 *  - Validates every response against a Zod schema (LLM output is untrusted).
 *  - On invalid output, retries with the validation error fed back to the model.
 *  - Circuit breaker: stops hammering the provider after consecutive failures.
 *  - Records every call (purpose, model, tokens, latency, outcome) in `llm_calls`.
 *
 * The client and ledger are injectable, so the logic is unit-testable offline.
 */

const { AppError } = require('../lib/errors');

class LlmOutputError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'LlmOutputError';
    this.cause = cause;
  }
}

/** Strip markdown fences and surrounding prose, then parse the first JSON object. */
function parseJsonLoose(raw) {
  const text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '');
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    throw new LlmOutputError(`Response was not valid JSON: ${text.slice(0, 120)}`);
  }
}

function createGateway({ getClient, ledger, now = Date.now, breaker = {}, budget = null }) {
  const maxFailures = breaker.maxFailures ?? 5;
  const cooldownMs = breaker.cooldownMs ?? 30_000;
  let consecutiveFailures = 0;
  let openUntil = 0;

  function assertCircuitClosed() {
    if (now() < openUntil) {
      throw new AppError(503, 'LLM_UNAVAILABLE', 'The AI service is temporarily unavailable. Please retry shortly.');
    }
  }

  function recordProviderResult(ok) {
    if (ok) {
      consecutiveFailures = 0;
      return;
    }
    consecutiveFailures += 1;
    if (consecutiveFailures >= maxFailures) {
      openUntil = now() + cooldownMs;
      consecutiveFailures = 0;
    }
  }

  async function log(entry) {
    // Count the tokens against the user's allowance straight away (the ledger total is only re-read now and then).
    if (budget && entry.userId && entry.usage) budget.record(entry.userId, (entry.usage.in || 0) + (entry.usage.out || 0));
    try {
      await ledger?.record(entry);
    } catch {
      /* the ledger must never break a user request */
    }
  }

  /**
   * @param {object} p
   * @param {string} p.purpose          short stable label, e.g. "resume.extract"
   * @param {import('zod').ZodTypeAny} p.schema
   * @param {string} p.prompt
   * @param {string} [p.system]
   * @param {string} [p.promptVersion]
   * @param {string} [p.model]          override the provider's default model
   * @param {number} [p.maxTokens]
   * @param {number} [p.temperature]
   * @param {number} [p.maxAttempts=2]
   * @param {string} [p.userId]
   * @returns {Promise<{ data: any, attempts: number, usage: {in:number,out:number} }>}
   */
  async function generateJson(p) {
    const { purpose, schema, prompt, system, promptVersion, model: requestedModel, maxTokens = 2048, temperature = 0.2, maxAttempts = 2, userId } = p;
    if (budget && userId) {
      const b = await budget.check(userId);
      if (b.exceeded) {
        throw new AppError(429, 'LLM_BUDGET_EXCEEDED', 'You have used your AI allowance for the last 24 hours. It refills gradually, so please try again later.', { used: b.used, limit: b.limit });
      }
    }
    const client = getClient();
    const started = now();
    const usage = { in: 0, out: 0 };
    let lastError;
    let model = 'unknown';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      assertCircuitClosed();
      const attemptPrompt = lastError
        ? `${prompt}\n\nYour previous reply was rejected: ${lastError.message}\nReturn ONLY a corrected, valid JSON object.`
        : prompt;

      let result;
      try {
        result = await client.completeDetailed(attemptPrompt, {
          systemPrompt: system,
          model: requestedModel,
          maxTokens,
          temperature,
          json: true,
        });
        recordProviderResult(true);
      } catch (err) {
        recordProviderResult(false);
        // The provider rejected the output itself (invalid or cut-off JSON): one more try, asking for brevity.
        if (attempt < maxAttempts && err.status === 400 && /json_validate_failed/.test(String(err.message))) {
          lastError = new Error('the reply was cut off or was not valid JSON; keep it short and return only the JSON object');
          continue;
        }
        await log({ userId, purpose, provider: client.provider, model, promptVersion, usage, latencyMs: now() - started, attempts: attempt, status: 'error', error: err.message });
        throw new AppError(502, 'LLM_ERROR', 'The AI service failed to respond. Please try again.');
      }

      model = result.model;
      usage.in += result.usage.in;
      usage.out += result.usage.out;

      try {
        const parsed = schema.safeParse(parseJsonLoose(result.text));
        if (!parsed.success) {
          const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
          throw new LlmOutputError(`Schema validation failed: ${issues}`);
        }
        await log({ userId, purpose, provider: client.provider, model, promptVersion, usage, latencyMs: now() - started, attempts: attempt, status: 'ok' });
        return { data: parsed.data, attempts: attempt, usage };
      } catch (err) {
        if (!(err instanceof LlmOutputError)) throw err;
        lastError = err;
      }
    }

    await log({ userId, purpose, provider: client.provider, model, promptVersion, usage, latencyMs: now() - started, attempts: maxAttempts, status: 'invalid_output', error: lastError.message });
    throw new AppError(422, 'LLM_INVALID_OUTPUT', `AI output could not be validated after ${maxAttempts} attempts.`, { reason: String(lastError.message).slice(0, 400) });
  }

  return { generateJson };
}

module.exports = { createGateway, parseJsonLoose, LlmOutputError };
