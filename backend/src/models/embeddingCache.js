'use strict';

const { pool } = require('../db/postgres');

async function getMany(keys, db = pool) {
  if (!keys.length) return new Map();
  const { rows } = await db.query('SELECT key, embedding FROM embedding_cache WHERE key = ANY($1::text[])', [keys]);
  return new Map(rows.map((r) => [r.key, r.embedding.map(Number)]));
}

async function putMany(rows, db = pool) {
  for (const { key, embedding } of rows) {
    await db.query(
      'INSERT INTO embedding_cache (key, embedding) VALUES ($1, $2::real[]) ON CONFLICT (key) DO NOTHING',
      [key, embedding]
    );
  }
}

module.exports = { getMany, putMany };
