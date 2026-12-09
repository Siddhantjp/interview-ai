-- Up Migration
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS structured_data JSONB;

-- Down Migration
ALTER TABLE resumes DROP COLUMN IF EXISTS structured_data;
