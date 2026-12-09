-- Up Migration

-- pgvector is OPTIONAL. If the extension is installed we add an ANN index (HNSW);
-- if not, dense search falls back to exact cosine in SQL (fine for a few thousand chunks).
-- Embeddings are stored as real[] either way, so nothing here depends on the extension.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS vector;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgvector is not available (%): dense search will use the exact-SQL fallback', SQLERRM;
END $$;

-- ---- Reference corpus (licensed, attributable sources) ----
CREATE TABLE IF NOT EXISTS corpus_sources (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  license     TEXT NOT NULL,
  license_url TEXT,
  attribution TEXT NOT NULL,
  homepage    TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS corpus_documents (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id    TEXT NOT NULL REFERENCES corpus_sources(id) ON DELETE CASCADE,
  url          TEXT NOT NULL UNIQUE,
  title        TEXT,
  content_hash TEXT NOT NULL,
  skills       TEXT[] NOT NULL DEFAULT '{}',
  chunk_count  INTEGER NOT NULL DEFAULT 0,
  fetched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS corpus_chunks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id     UUID NOT NULL REFERENCES corpus_documents(id) ON DELETE CASCADE,
  ordinal         INTEGER NOT NULL,
  heading_path    TEXT,
  text            TEXT NOT NULL,
  token_estimate  INTEGER NOT NULL,
  skills          TEXT[] NOT NULL DEFAULT '{}',
  content_hash    TEXT NOT NULL,
  embedding       REAL[],
  embedding_model TEXT,
  tsv             TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', coalesce(heading_path, '') || ' ' || text)) STORED,
  UNIQUE (document_id, ordinal)
);
CREATE INDEX IF NOT EXISTS corpus_chunks_tsv_idx    ON corpus_chunks USING GIN (tsv);
CREATE INDEX IF NOT EXISTS corpus_chunks_skills_idx ON corpus_chunks USING GIN (skills);

-- ANN index only when pgvector exists (768 = default EMBEDDING_DIMENSIONS).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS corpus_chunks_embedding_hnsw
             ON corpus_chunks USING hnsw ((embedding::vector(768)) vector_cosine_ops)';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'could not create HNSW index (%): continuing without it', SQLERRM;
END $$;

-- Embedding cache: identical text+model+task is never embedded twice.
CREATE TABLE IF NOT EXISTS embedding_cache (
  key        TEXT PRIMARY KEY,
  embedding  REAL[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---- Question bank ----
CREATE TABLE IF NOT EXISTS questions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  skill_name       TEXT NOT NULL,
  type             TEXT NOT NULL CHECK (type IN ('multiple_choice', 'short_answer')),
  difficulty       TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  question_text    TEXT NOT NULL,
  options          JSONB,
  correct_answer   TEXT NOT NULL,
  explanation      TEXT,
  key_points       JSONB,
  grounded         BOOLEAN NOT NULL,
  source_chunk_ids UUID[] NOT NULL DEFAULT '{}',
  -- Denormalised citations so provenance survives re-ingestion: [{ title, url, license, attribution }]
  sources          JSONB NOT NULL DEFAULT '[]'::jsonb,
  verification     JSONB,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'flagged', 'retired')),
  prompt_version   TEXT,
  model            TEXT,
  text_hash        TEXT NOT NULL,
  attempts         INTEGER NOT NULL DEFAULT 0,
  score_sum        NUMERIC NOT NULL DEFAULT 0,
  report_count     INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (skill_name, type, difficulty, text_hash)
);
CREATE INDEX IF NOT EXISTS questions_pick_idx ON questions (skill_name, type, difficulty) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS questions_chunks_idx ON questions USING GIN (source_chunk_ids);

-- A user is never served the same bank question twice.
CREATE TABLE IF NOT EXISTS question_exposure (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  test_id     UUID REFERENCES tests(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, question_id)
);

CREATE TABLE IF NOT EXISTS question_reports (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT NOT NULL CHECK (reason IN ('incorrect', 'ambiguous', 'off_topic', 'too_easy', 'too_hard', 'other')),
  detail      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (question_id, user_id)
);

-- Down Migration
DROP TABLE IF EXISTS question_reports;
DROP TABLE IF EXISTS question_exposure;
DROP TABLE IF EXISTS questions;
DROP TABLE IF EXISTS embedding_cache;
DROP TABLE IF EXISTS corpus_chunks;
DROP TABLE IF EXISTS corpus_documents;
DROP TABLE IF EXISTS corpus_sources;
