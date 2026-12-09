'use strict';

/**
 * Hybrid retrieval:
 *   dense (embeddings) + sparse (full-text) → reciprocal-rank fusion
 *   → optional LLM rerank → MMR diversity → top-k passages.
 * Searches are filtered by skill tags; if that finds too little, the filter is
 * widened with related skills supplied by the caller (from the knowledge graph).
 */

const { rrf, mmr } = require('./fusion');

function createRetriever({
  store,
  embedder,
  reranker = null,
  candidates = 30,
  fuseTop = 12,
  rerankTop = 10,
  finalK = 4,
  minHits = 3,
  log = console,
}) {
  /**
   * @param {object} p
   * @param {string} p.query        what to find passages about
   * @param {string[]} p.skills     canonical skills the passages must be tagged with
   * @param {string[]} [p.widen]    extra skills to allow if the strict filter finds too little
   * @param {number} [p.k]
   * @returns {Promise<{ chunks: object[], diagnostics: object }>}
   */
  async function retrieve({ query, skills, widen = [], k = finalK, context = null }) {
    // `context` (for example the target role and duties) steers which passages are closest in meaning,
    // without constraining the keyword search.
    const qvec = await embedder.embedQuery(context ? `${query}\n${context}` : query);

    const search = async (filter) => {
      const [dense, sparse] = await Promise.all([
        store.denseSearch(qvec, { skills: filter, limit: candidates }),
        store.sparseSearch(query, { skills: filter, limit: candidates }),
      ]);
      return { dense, sparse };
    };

    let filter = skills;
    let { dense, sparse } = await search(filter);
    let widened = false;
    const distinct = () => new Set([...dense, ...sparse].map((x) => x.id)).size;
    if (distinct() < minHits && widen.length) {
      filter = [...new Set([...skills, ...widen])];
      ({ dense, sparse } = await search(filter));
      widened = true;
    }

    const fused = rrf([dense.map((d) => d.id), sparse.map((s) => s.id)]).slice(0, fuseTop);
    const diagnostics = { dense: dense.length, sparse: sparse.length, fused: fused.length, widened, filter };
    if (fused.length === 0) return { chunks: [], diagnostics };

    let ordered = await store.getChunks(fused.map((f) => f.id), { withEmbedding: true });

    if (reranker && ordered.length > 1) {
      try {
        ordered = await reranker.rerank(query, ordered.slice(0, rerankTop));
        diagnostics.reranked = true;
      } catch (err) {
        log.warn?.({ err: err.message }, 'rerank failed; using fused order');
      }
    }

    const chosenIds = mmr(ordered.map((c) => ({ id: c.id, vec: c.embedding })), k);
    const byId = new Map(ordered.map((c) => [c.id, c]));
    const chunks = chosenIds.map((id) => {
      const rest = { ...byId.get(id) };
      delete rest.embedding; // vectors never leave the retriever
      return rest;
    });
    return { chunks, diagnostics };
  }

  return { retrieve };
}

module.exports = { createRetriever };
