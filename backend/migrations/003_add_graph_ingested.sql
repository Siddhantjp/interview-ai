-- Up Migration
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS graph_ingested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS graph_ingested_at TIMESTAMPTZ;

-- Down Migration
ALTER TABLE resumes DROP COLUMN IF EXISTS graph_ingested_at;
ALTER TABLE resumes DROP COLUMN IF EXISTS graph_ingested;
