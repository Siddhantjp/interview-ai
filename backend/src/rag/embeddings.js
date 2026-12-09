'use strict';

/**
 * Gemini embeddings client.
 *
 *  - POST {base}/models/{model}:batchEmbedContents  (header x-goog-api-key)
 *    body: { requests: [{ model, content:{parts:[{text}]}, taskType, outputDimensionality }] }
 *  - RETRIEVAL_DOCUMENT for corpus text, RETRIEVAL_QUERY for queries
 *  - gemini-embedding-001 only returns unit-length vectors at 3072 dimensions, so
 *    reduced-dimension vectors are re-normalised here (Google's documented requirement)
 *  - batching, retry with backoff (429/5xx, honours Retry-After), persistent cache
 *  - every response is shape-checked before it can reach the database
 *
 * Dependencies are injected so the logic is testable without the network.
 */

const crypto = require('crypto');
const { AppError } = require('../lib/errors');

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const MAX_CHARS = 7000; // ~1750 tokens: safely under the 2048-token input limit

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

function normalize(vec) {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum);
  if (!(norm > 0)) throw new Error('embedding has zero norm');
  return vec.map((v) => v / norm);
}

function createEmbedder({
  apiKey,
  model = 'gemini-embedding-001',
  dimensions = 768,
  fetchImpl = globalThis.fetch,
  cacheStore = null, // { getMany(keys)->Map<key,number[]>, putMany([{key,embedding}]) }
  sleep = sleepMs,
  batchSize = 50,
  // Per-request token budget (estimated at 4 characters per token). A request bigger than the per-minute
  // token quota can never succeed, however long we wait, so large documents are split into smaller requests.
  batchTokens = 10_000,
  maxRetries = 4,
  maxRateLimitRetries = 10,
  baseUrl = BASE_URL,
  log = console,
} = {}) {
  const cacheKey = (text, task) =>
    crypto.createHash('sha256').update(`${model}|${dimensions}|${task}|${text}`).digest('hex');

  /** Google reports the wait as RetryInfo: "retryDelay": "37s" in the error body. */
  function retryDelaySeconds(detail) {
    const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(detail);
    return m ? Number(m[1]) : 0;
  }

  async function callBatch(texts, taskType) {
    if (!apiKey) {
      throw new AppError(503, 'EMBEDDINGS_NOT_CONFIGURED', 'Embeddings are not configured (GEMINI_API_KEY is missing).');
    }
    const body = JSON.stringify({
      requests: texts.map((t) => ({
        model: `models/${model}`,
        content: { parts: [{ text: t.slice(0, MAX_CHARS) }] },
        taskType,
        outputDimensionality: dimensions,
      })),
    });

    let lastErr;
    let rateLimited = 0;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/models/${model}:batchEmbedContents`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body,
        });
      } catch (err) {
        lastErr = err; // network error: retry
      }

      if (res?.ok) {
        const json = await res.json();
        const embeddings = json.embeddings;
        if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
          throw new Error(`embedding API returned ${embeddings?.length ?? 'no'} vectors for ${texts.length} inputs`);
        }
        return embeddings.map((e, i) => {
          if (!Array.isArray(e?.values) || e.values.length !== dimensions) {
            throw new Error(`embedding ${i} has ${e?.values?.length ?? 0} dimensions, expected ${dimensions}`);
          }
          return normalize(e.values);
        });
      }

      if (res) {
        const retryable = res.status === 429 || res.status >= 500;
        const detail = await res.text().catch(() => '');
        lastErr = new Error(`embedding API ${res.status}: ${detail.slice(0, 200)}`);
        if (!retryable) break; // 400/401/403: retrying cannot help
        if (res.status === 429) {
          // Free-tier quotas are per minute (resets quickly) or per day (does not). Wait as long as the API says.
          // Daily only when the body names a per-day limit and no per-minute one (a body can list several quotas).
          if (/PerDay|per day/i.test(detail) && !/PerMinute|per minute/i.test(detail)) {
            throw new AppError(429, 'EMBEDDING_QUOTA', 'The Gemini embedding quota for today is used up. Try again tomorrow or use a key with billing enabled.', undefined, lastErr);
          }
          if (rateLimited < maxRateLimitRetries) {
            rateLimited += 1;
            attempt -= 1; // a quota wait is not a failed attempt
            const header = Number(res.headers?.get?.('retry-after'));
            const hinted = header > 0 ? header : retryDelaySeconds(detail) + 1; // body hints are rounded down
            const backoff = hinted > 1 ? Math.min(120, hinted) * 1000 : Math.min(60_000, 5000 * 2 ** (rateLimited - 1));
            log.warn?.({ status: 429, waitS: Math.round(backoff / 1000), retry: rateLimited, of: maxRateLimitRetries }, 'embedding quota reached; waiting');
            await sleep(backoff);
            continue;
          }
          break;
        }
        const retryAfter = Number(res.headers?.get?.('retry-after'));
        if (attempt < maxRetries) {
          const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : Math.min(30_000, 500 * 2 ** attempt) * (0.5 + Math.random() / 2);
          log.warn?.({ status: res.status, attempt, backoffMs: Math.round(backoff) }, 'embedding service unavailable; backing off');
          await sleep(backoff);
          continue;
        }
      } else if (attempt < maxRetries) {
        await sleep(Math.min(8000, 400 * 2 ** attempt));
        continue;
      }
    }
    throw new AppError(502, 'EMBEDDINGS_FAILED', 'The embedding service failed. Please try again.', undefined, lastErr);
  }

  /** @returns {Promise<number[][]>} unit vectors, same order as `texts` */
  /** Group items into requests of at most batchSize texts and about batchTokens tokens (one oversize text goes alone). */
  function* batches(items) {
    let cur = [];
    let tokens = 0;
    for (const it of items) {
      if (cur.length && (cur.length >= batchSize || tokens + it.tokens > batchTokens)) {
        yield cur;
        cur = [];
        tokens = 0;
      }
      cur.push(it.i);
      tokens += it.tokens;
    }
    if (cur.length) yield cur;
  }

  async function embed(texts, taskType) {
    if (texts.length === 0) return [];
    const keys = texts.map((t) => cacheKey(t, taskType));
    const cached = cacheStore ? await cacheStore.getMany([...new Set(keys)]) : new Map();

    const out = new Array(texts.length);
    const missIdx = [];
    texts.forEach((_, i) => {
      if (cached.has(keys[i])) out[i] = cached.get(keys[i]);
      else missIdx.push(i);
    });

    // De-duplicate identical misses within this call
    const uniqueMiss = [...new Map(missIdx.map((i) => [keys[i], i])).values()];
    const fresh = new Map();
    for (const slice of batches(uniqueMiss.map((i) => ({ i, tokens: Math.ceil(texts[i].length / 4) })))) {
      const vectors = await callBatch(slice.map((i) => texts[i]), taskType);
      const got = slice.map((i, j) => ({ key: keys[i], embedding: vectors[j] }));
      got.forEach(({ key, embedding }) => fresh.set(key, embedding));
      // Cache each batch as it arrives: if a later batch fails, the next run does not pay for this one again.
      if (cacheStore) await cacheStore.putMany(got).catch(() => {});
    }
    missIdx.forEach((i) => (out[i] = fresh.get(keys[i])));
    return out;
  }

  return {
    model,
    dimensions,
    embedDocuments: (texts) => embed(texts, 'RETRIEVAL_DOCUMENT'),
    embedQuery: async (text) => (await embed([text], 'RETRIEVAL_QUERY'))[0],
  };
}

module.exports = { createEmbedder, normalize };
