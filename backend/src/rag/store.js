'use strict';

/**
 * Postgres access for the RAG corpus: documents, chunks, dense + sparse search.
 *
 * Dense search uses pgvector's HNSW index when the extension is installed, and an
 * exact cosine computed in SQL otherwise (embeddings are stored unit-length in
 * real[], so cosine == dot product). Both return the same ranking; the fallback
 * is just slower, which is fine for a curated corpus of a few thousand chunks.
 */

const { pool } = require('../db/postgres');
const config = require('../config/env');

let vectorReady; // memoised: is pgvector installed AND indexed for our dimension?

async function hasPgvector(db = pool) {
  if (vectorReady === undefined) {
    const { rows } = await db.query("SELECT 1 FROM pg_indexes WHERE indexname = 'corpus_chunks_embedding_hnsw'");
    vectorReady = rows.length > 0 && config.gemini.dimensions === 768; // the index is built for 768 dims
  }
  return vectorReady;
}
const resetVectorDetection = () => {
  vectorReady = undefined;
};

const skillFilter = (param) => `($${param}::text[] IS NULL OR c.skills && $${param}::text[])`;

/** @returns {Promise<Array<{ id:string, score:number }>>} best first */
async function denseSearch(queryVec, { skills = null, limit = 30 } = {}, db = pool) {
  const skillArg = skills && skills.length ? skills : null;
  if (await hasPgvector(db)) {
    const lit = `[${queryVec.join(',')}]`;
    const { rows } = await db.query(
      `SELECT c.id, 1 - (c.embedding::vector(768) <=> $1::vector) AS score
         FROM corpus_chunks c
        WHERE c.embedding IS NOT NULL AND ${skillFilter(3)}
        ORDER BY c.embedding::vector(768) <=> $1::vector
        LIMIT $2`,
      [lit, limit, skillArg]
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }
  const { rows } = await db.query(
    `SELECT c.id, (SELECT coalesce(sum(a * b), 0) FROM unnest(c.embedding, $1::real[]) AS t(a, b)) AS score
       FROM corpus_chunks c
      WHERE c.embedding IS NOT NULL AND ${skillFilter(3)}
      ORDER BY score DESC
      LIMIT $2`,
    [queryVec, limit, skillArg]
  );
  return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
}

/** OR-of-terms full-text query built from safe tokens only. */
function toTsQuery(text) {
  const tokens = [...new Set((String(text).toLowerCase().match(/[a-z0-9]{3,}/g) || []))].slice(0, 24);
  return tokens.join(' | ');
}

async function sparseSearch(queryText, { skills = null, limit = 30 } = {}, db = pool) {
  const q = toTsQuery(queryText);
  if (!q) return [];
  const skillArg = skills && skills.length ? skills : null;
  const { rows } = await db.query(
    `SELECT c.id, ts_rank_cd(c.tsv, query) AS score
       FROM corpus_chunks c, to_tsquery('english', $1) query
      WHERE c.tsv @@ query AND ${skillFilter(3)}
      ORDER BY score DESC
      LIMIT $2`,
    [q, limit, skillArg]
  );
  return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
}

/** Chunks with their citation info (and optionally the embedding, for MMR). */
async function getChunks(ids, { withEmbedding = false } = {}, db = pool) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT c.id, c.text, c.heading_path, c.skills, ${withEmbedding ? 'c.embedding,' : ''}
            d.url, d.title AS document_title, s.id AS source_id, s.title AS source_title,
            s.license, s.license_url, s.attribution
       FROM corpus_chunks c
       JOIN corpus_documents d ON d.id = c.document_id
       JOIN corpus_sources s ON s.id = d.source_id
      WHERE c.id = ANY($1::uuid[])`,
    [ids]
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean); // preserve caller's order
}

async function findDocument(url, db = pool) {
  const { rows } = await db.query(
    `SELECT d.*, (SELECT c.embedding_model FROM corpus_chunks c WHERE c.document_id = d.id LIMIT 1) AS embedding_model
       FROM corpus_documents d WHERE d.url = $1`,
    [url]
  );
  return rows[0] || null;
}

const sameSet = (a = [], b = []) => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Bring an unchanged document's skill tags up to date (the manifest's tags or the skill catalogue changed),
 * without re-embedding: text and vectors stay, so questions grounded in its passages stay valid.
 * @param {(text:string)=>string[]} chunkSkills  the skills a chunk should carry
 * @returns {Promise<number>} how many rows changed
 */
async function retagDocument({ documentId, docSkills, docSkillsBefore, chunkSkills }, db = pool) {
  let changed = 0;
  if (!sameSet(docSkills, docSkillsBefore || [])) {
    await db.query('UPDATE corpus_documents SET skills = $2 WHERE id = $1', [documentId, docSkills]);
    changed += 1;
  }
  const { rows } = await db.query('SELECT id, text, skills FROM corpus_chunks WHERE document_id = $1', [documentId]);
  for (const c of rows) {
    const want = chunkSkills(c.text);
    if (sameSet(want, c.skills || [])) continue;
    await db.query('UPDATE corpus_chunks SET skills = $2 WHERE id = $1', [c.id, want]);
    changed += 1;
  }
  return changed;
}

/**
 * Replace a document's chunks atomically. Returns the ids of the chunks that were
 * removed so dependants (questions grounded in them) can be retired.
 */
async function replaceDocument({ source, url, title, contentHash, skills, chunks }, db = pool) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO corpus_sources (id, title, license, license_url, attribution, homepage)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, license = EXCLUDED.license,
         license_url = EXCLUDED.license_url, attribution = EXCLUDED.attribution, homepage = EXCLUDED.homepage`,
      [source.id, source.title, source.license, source.license_url || null, source.attribution, source.homepage || null]
    );
    const existing = await client.query('SELECT id FROM corpus_documents WHERE url = $1', [url]);
    let removed = [];
    if (existing.rows[0]) {
      removed = (await client.query('DELETE FROM corpus_chunks WHERE document_id = $1 RETURNING id', [existing.rows[0].id])).rows.map((r) => r.id);
    }
    const doc = (
      await client.query(
        `INSERT INTO corpus_documents (source_id, url, title, content_hash, skills, chunk_count, fetched_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (url) DO UPDATE SET source_id = EXCLUDED.source_id, title = EXCLUDED.title,
           content_hash = EXCLUDED.content_hash, skills = EXCLUDED.skills,
           chunk_count = EXCLUDED.chunk_count, fetched_at = NOW()
         RETURNING id`,
        [source.id, url, title, contentHash, skills, chunks.length]
      )
    ).rows[0];

    for (const c of chunks) {
      await client.query(
        `INSERT INTO corpus_chunks (document_id, ordinal, heading_path, text, token_estimate, skills, content_hash, embedding, embedding_model)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::real[], $9)`,
        [doc.id, c.ordinal, c.headingPath || null, c.text, c.tokenEstimate, c.skills, c.contentHash, c.embedding, c.embeddingModel]
      );
    }
    await client.query('COMMIT');
    return { documentId: doc.id, removedChunkIds: removed };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function stats(db = pool) {
  const { rows } = await db.query(
    `SELECT (SELECT count(*)::int FROM corpus_sources) AS sources,
            (SELECT count(*)::int FROM corpus_documents) AS documents,
            (SELECT count(*)::int FROM corpus_chunks) AS chunks,
            (SELECT count(*)::int FROM corpus_chunks WHERE embedding IS NULL) AS unembedded`
  );
  return rows[0];
}

/** How many chunks are tagged with each skill (used to know where grounding is possible). */
async function coverageBySkill(db = pool) {
  const { rows } = await db.query(
    'SELECT skill, count(*)::int AS chunks FROM corpus_chunks, unnest(skills) AS skill GROUP BY skill ORDER BY chunks DESC'
  );
  return rows;
}

/**
 * Remove documents whose url is not in `keepUrls` (they left the manifest, e.g. moved upstream), with their
 * chunks. Refuses (returns { refused }) when that would remove more than `maxShare` of the corpus: a truncated
 * or broken manifest must never wipe it. Returns removed urls and chunk ids so dependants can be retired.
 */
async function removeDocumentsNotIn(keepUrls, { maxShare = 0.25 } = {}, db = pool) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const total = (await client.query('SELECT count(*)::int AS n FROM corpus_documents')).rows[0].n;
    const gone = (await client.query('SELECT id, url FROM corpus_documents WHERE NOT (url = ANY($1::text[]))', [keepUrls])).rows;
    if (gone.length === 0 || gone.length > total * maxShare) {
      await client.query('ROLLBACK');
      return { urls: [], removedChunkIds: [], refused: gone.length > 0 ? { wouldRemove: gone.length, of: total } : null };
    }
    const ids = gone.map((r) => r.id);
    const removedChunkIds = (await client.query('DELETE FROM corpus_chunks WHERE document_id = ANY($1::uuid[]) RETURNING id', [ids])).rows.map((r) => r.id);
    await client.query('DELETE FROM corpus_documents WHERE id = ANY($1::uuid[])', [ids]);
    await client.query('COMMIT');
    return { urls: gone.map((r) => r.url), removedChunkIds, refused: null };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  removeDocumentsNotIn,
  retagDocument,
  denseSearch,
  sparseSearch,
  getChunks,
  findDocument,
  replaceDocument,
  stats,
  coverageBySkill,
  toTsQuery,
  hasPgvector,
  resetVectorDetection,
};
