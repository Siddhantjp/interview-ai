-- Up Migration
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS file_key  TEXT;
ALTER TABLE resumes ADD COLUMN IF NOT EXISTS file_hash TEXT;
CREATE INDEX IF NOT EXISTS resumes_user_hash_idx ON resumes (user_id, file_hash);

-- Down Migration
DROP INDEX IF EXISTS resumes_user_hash_idx;
ALTER TABLE resumes DROP COLUMN IF EXISTS file_hash;
ALTER TABLE resumes DROP COLUMN IF EXISTS file_key;
