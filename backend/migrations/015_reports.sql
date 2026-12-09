-- Up Migration

-- A final readiness report. Each report is an immutable snapshot, so a user can compare
-- reports over time (progress) and a PDF always matches what was shown.
CREATE TABLE IF NOT EXISTS reports (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resume_id        UUID REFERENCES resumes(id) ON DELETE SET NULL,
  jd_id            UUID REFERENCES job_descriptions(id) ON DELETE SET NULL,
  consultation_id  UUID REFERENCES graph_consultations(id) ON DELETE SET NULL,
  readiness        SMALLINT CHECK (readiness BETWEEN 0 AND 100),
  verdict          TEXT,
  confidence       TEXT CHECK (confidence IN ('low', 'medium', 'high')),
  data             JSONB NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS reports_user_idx ON reports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS reports_user_jd_idx ON reports (user_id, jd_id, created_at DESC);

-- Down Migration
DROP TABLE IF EXISTS reports;
