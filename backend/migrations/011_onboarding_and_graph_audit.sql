-- Up Migration

-- One profile per user: goals and preferences gathered during onboarding.
CREATE TABLE IF NOT EXISTS profiles (
  user_id           UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  target_role       TEXT,
  timeline_weeks    INTEGER CHECK (timeline_weeks BETWEEN 1 AND 104),
  weekly_hours      INTEGER CHECK (weekly_hours BETWEEN 1 AND 80),
  self_level        TEXT CHECK (self_level IN ('student', 'junior', 'mid', 'senior', 'lead')),
  learning_style    TEXT CHECK (learning_style IN ('reading', 'practice', 'video', 'mixed')),
  concerns          TEXT,
  -- Graph-derived clarifying questions and the user's answers:
  -- [{ id, skill, kind, reason, question, answer }]
  followups         JSONB NOT NULL DEFAULT '[]'::jsonb,
  onboarding_status TEXT NOT NULL DEFAULT 'in_progress' CHECK (onboarding_status IN ('in_progress', 'completed')),
  completed_at      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- System of record for self-ratings (mirrored into Neo4j as SELF_RATED edges).
CREATE TABLE IF NOT EXISTS skill_self_ratings (
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_name   TEXT NOT NULL,
  display_name TEXT NOT NULL,
  level        SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 5),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, skill_name)
);

-- Audit trail: every time a question is asked or a report is produced, the
-- knowledge graph is consulted and a compact snapshot of what it said is stored.
CREATE TABLE IF NOT EXISTS graph_consultations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose      TEXT NOT NULL,
  ref_id       UUID,
  target_jd_id UUID,
  snapshot     JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS graph_consultations_user_idx ON graph_consultations (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS graph_consultations_ref_idx  ON graph_consultations (ref_id);

-- Link artefacts to the consultation that produced them.
ALTER TABLE tests        ADD COLUMN IF NOT EXISTS consultation_id UUID REFERENCES graph_consultations(id) ON DELETE SET NULL;
ALTER TABLE gap_analyses ADD COLUMN IF NOT EXISTS consultation_id UUID REFERENCES graph_consultations(id) ON DELETE SET NULL;

-- When this test's results were written to the knowledge graph (NULL = still owed).
ALTER TABLE tests        ADD COLUMN IF NOT EXISTS graph_synced_at TIMESTAMPTZ;

-- Down Migration
ALTER TABLE tests        DROP COLUMN IF EXISTS graph_synced_at;
ALTER TABLE gap_analyses DROP COLUMN IF EXISTS consultation_id;
ALTER TABLE tests        DROP COLUMN IF EXISTS consultation_id;
DROP TABLE IF EXISTS graph_consultations;
DROP TABLE IF EXISTS skill_self_ratings;
DROP TABLE IF EXISTS profiles;
