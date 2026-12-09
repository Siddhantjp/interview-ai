-- Up Migration
DO $$ BEGIN
  CREATE TYPE resume_status AS ENUM ('uploaded', 'parsed', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS resumes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  original_filename TEXT NOT NULL,
  raw_text TEXT,
  status resume_status NOT NULL DEFAULT 'uploaded',
  upload_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Down Migration
DROP TABLE IF EXISTS resumes;
DROP TYPE IF EXISTS resume_status;
