-- Up Migration

-- Canonical skill ontology. `name` is the lowercase canonical key and is also the
-- Neo4j Skill node key; `display_name` is what users see ("Node.js").
CREATE TABLE IF NOT EXISTS skills (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  category     TEXT,
  source       TEXT NOT NULL DEFAULT 'seed' CHECK (source IN ('seed', 'extracted')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Every spelling that maps to a skill, stored as a normalized key ("nodejs").
CREATE TABLE IF NOT EXISTS skill_aliases (
  alias_key TEXT PRIMARY KEY,
  skill_id  UUID NOT NULL REFERENCES skills(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS skill_aliases_skill_idx ON skill_aliases (skill_id);

-- Tracks long-running background work so the UI can show progress and results.
CREATE TABLE IF NOT EXISTS processing_jobs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  ref_id      UUID,
  status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  stage       TEXT,
  progress    INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  result      JSONB,
  error       JSONB,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at  TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS processing_jobs_user_idx ON processing_jobs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS processing_jobs_ref_idx  ON processing_jobs (ref_id);

-- Job descriptions can now be processed asynchronously and come from a URL.
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS status     TEXT NOT NULL DEFAULT 'ready'
  CHECK (status IN ('processing', 'ready', 'failed'));
ALTER TABLE job_descriptions ADD COLUMN IF NOT EXISTS source_url TEXT;

-- Down Migration
ALTER TABLE job_descriptions DROP COLUMN IF EXISTS source_url;
ALTER TABLE job_descriptions DROP COLUMN IF EXISTS status;
DROP TABLE IF EXISTS processing_jobs;
DROP TABLE IF EXISTS skill_aliases;
DROP TABLE IF EXISTS skills;
