-- Up Migration
CREATE TABLE IF NOT EXISTS test_scores (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id            UUID REFERENCES tests(id) ON DELETE CASCADE,
  question_index     INTEGER NOT NULL,
  skill              TEXT NOT NULL,
  question_type      TEXT NOT NULL,
  raw_score          NUMERIC(5,2) NOT NULL,  -- 0-10 scale for all types
  reasoning          TEXT,                   -- short_answer only
  key_points_covered JSONB,                  -- short_answer only
  key_points_missed  JSONB,                  -- short_answer only
  scored_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (test_id, question_index)
);

ALTER TABLE tests ADD COLUMN IF NOT EXISTS overall_score NUMERIC(5,2);

-- Down Migration
ALTER TABLE tests DROP COLUMN IF EXISTS overall_score;
DROP TABLE IF EXISTS test_scores;
