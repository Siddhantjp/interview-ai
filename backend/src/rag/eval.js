'use strict';

/**
 * Retrieval quality metrics over a golden set. Each case names the documents (by URL)
 * that SHOULD be retrieved for a query; we measure how highly they are ranked.
 *
 *   recall@k : fraction of cases where at least one expected document is in the top k
 *   MRR      : mean of 1 / rank of the first expected document (0 if absent)
 */

/** 1-based rank of the first retrieved URL that is expected, or null. */
function firstHitRank(retrievedUrls, expectedUrls) {
  const expected = new Set(expectedUrls);
  const i = retrievedUrls.findIndex((u) => expected.has(u));
  return i === -1 ? null : i + 1;
}

/**
 * @param {Array<{ query:string, ranks:(number|null) }>} results rank of the first expected doc per case
 * @param {number[]} [ks]
 */
function summarize(results, ks = [1, 3, 5]) {
  const n = results.length;
  if (n === 0) return { cases: 0, mrr: 0, recall: Object.fromEntries(ks.map((k) => [k, 0])) };
  const recall = {};
  for (const k of ks) recall[k] = results.filter((r) => r.rank != null && r.rank <= k).length / n;
  const mrr = results.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / n;
  return { cases: n, mrr, recall };
}

module.exports = { firstHitRank, summarize };
