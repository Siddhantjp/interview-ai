-- Up Migration
CREATE TABLE IF NOT EXISTS job_descriptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resume_id       UUID REFERENCES resumes(id) ON DELETE CASCADE,
  raw_text        TEXT NOT NULL,
  role_title      TEXT,
  company         TEXT,
  structured_data JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gap_analyses (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resume_id  UUID REFERENCES resumes(id) ON DELETE CASCADE,
  jd_id      UUID REFERENCES job_descriptions(id) ON DELETE CASCADE,
  report     JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Down Migration
DROP TABLE IF EXISTS gap_analyses;
DROP TABLE IF EXISTS job_descriptions;
