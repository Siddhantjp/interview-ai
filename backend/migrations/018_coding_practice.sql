-- Up Migration

-- Coding practice problems (Python functions and SQL queries) that are checked by really running the
-- candidate's code in a sandbox against hidden test cases.
CREATE TABLE IF NOT EXISTS coding_problems (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind               TEXT NOT NULL CHECK (kind IN ('python', 'sql')),
  slug               TEXT,                                  -- stable id for authored problems
  skill_name         TEXT NOT NULL,                         -- the skill a pass is evidence of
  difficulty         TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  title              TEXT NOT NULL,
  statement          TEXT NOT NULL,                         -- markdown
  starter_code       TEXT NOT NULL DEFAULT '',
  entrypoint         TEXT,                                  -- python: name of the function to call
  schema_sql         TEXT,                                  -- sql: CREATE TABLE statements shown to the candidate
  reference_solution TEXT NOT NULL,                         -- never sent to clients
  tests              JSONB NOT NULL,                        -- { cases: [{ name, visible, ... }] }
  hints              JSONB NOT NULL DEFAULT '[]'::jsonb,
  explanation        TEXT,
  source             TEXT NOT NULL CHECK (source IN ('authored', 'generated')),
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'flagged', 'retired')),
  verification       JSONB,                                 -- how it was checked before being served
  text_hash          TEXT NOT NULL,
  attempts           INTEGER NOT NULL DEFAULT 0,
  solved             INTEGER NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (kind, text_hash)
);
CREATE UNIQUE INDEX IF NOT EXISTS coding_problems_slug_uq ON coding_problems (slug) WHERE slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS coding_problems_pick_idx ON coding_problems (kind, skill_name, difficulty) WHERE status = 'active';

-- A submitted solution (only submissions are kept, not practice runs).
CREATE TABLE IF NOT EXISTS coding_attempts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  problem_id  UUID NOT NULL REFERENCES coding_problems(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'error', 'timeout')),
  passed      INTEGER NOT NULL,
  total       INTEGER NOT NULL,
  results     JSONB NOT NULL,                           -- per test: { name, visible, passed, message }
  runtime_ms  INTEGER,
  graph_sync  TEXT NOT NULL DEFAULT 'none' CHECK (graph_sync IN ('none', 'pending', 'done')),  -- first pass of a problem is written to the knowledge graph once
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS coding_attempts_user_idx ON coding_attempts (user_id, problem_id, created_at DESC);

ALTER TABLE coding_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE coding_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_isolation ON coding_attempts;
CREATE POLICY owner_isolation ON coding_attempts
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

-- Down Migration
DROP POLICY IF EXISTS owner_isolation ON coding_attempts;
DROP TABLE IF EXISTS coding_attempts;
DROP TABLE IF EXISTS coding_problems;
