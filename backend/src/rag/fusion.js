'use strict';

/** Reciprocal Rank Fusion: merges several ranked id lists without comparing their (incomparable) scores. */
function rrf(lists, k = 60) {
  const score = new Map();
  for (const list of lists) {
    list.forEach((id, rank) => score.set(id, (score.get(id) || 0) + 1 / (k + rank + 1)));
  }
  return [...score].sort((a, b) => b[1] - a[1]).map(([id, s]) => ({ id, score: s }));
}

const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

/**
 * Maximal Marginal Relevance: choose `k` items balancing relevance (input order,
 * best first) against redundancy with what is already chosen, so one passage's
 * near-duplicates don't crowd out everything else. Vectors must be unit length.
 *
 * @param {Array<{ id:string, vec:number[]|null }>} ranked best first
 * @param {number} k
 * @param {number} [lambda=0.7] 1 = pure relevance, 0 = pure diversity
 */
function mmr(ranked, k, lambda = 0.7) {
  if (ranked.length <= k) return ranked.map((r) => r.id);
  const n = ranked.length;
  const relevance = (i) => 1 - i / n; // rank-based, scale-free
  const chosen = [0];
  const rest = new Set(Array.from({ length: n - 1 }, (_, i) => i + 1));

  while (chosen.length < k && rest.size) {
    let best = null;
    let bestScore = -Infinity;
    for (const i of rest) {
      const redundancy = Math.max(
        ...chosen.map((j) => (ranked[i].vec && ranked[j].vec ? dot(ranked[i].vec, ranked[j].vec) : 0))
      );
      const s = lambda * relevance(i) - (1 - lambda) * redundancy;
      if (s > bestScore) {
        bestScore = s;
        best = i;
      }
    }
    chosen.push(best);
    rest.delete(best);
  }
  return chosen.map((i) => ranked[i].id);
}

module.exports = { rrf, mmr, dot };
