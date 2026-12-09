-- Up Migration

-- Every answered bank question, one row per (test, question): the raw material for calibration.
-- rest_avg is the same person's average score on the OTHER answered questions of that test, so a
-- question can be judged against how strong the people who met it were, not just their raw marks.
CREATE TABLE IF NOT EXISTS question_attempts (
  id             BIGSERIAL PRIMARY KEY,
  question_id    UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  test_id        UUID NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  score          NUMERIC(4,1) NOT NULL,          -- 0-10
  rest_avg       NUMERIC(4,2),                   -- 0-10; NULL when fewer than two other answers
  low_confidence BOOLEAN NOT NULL DEFAULT FALSE, -- the grader was unsure; kept but not used for statistics
  served_as      TEXT,                           -- difficulty label the question carried when it was served
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (test_id, question_id)
);
CREATE INDEX IF NOT EXISTS question_attempts_question_idx ON question_attempts (question_id);

ALTER TABLE questions ADD COLUMN IF NOT EXISTS calibrated_difficulty TEXT CHECK (calibrated_difficulty IN ('easy', 'medium', 'hard'));
ALTER TABLE questions ADD COLUMN IF NOT EXISTS pass_rate NUMERIC(5,4);
ALTER TABLE questions ADD COLUMN IF NOT EXISTS relative_gap NUMERIC(6,4);
ALTER TABLE questions ADD COLUMN IF NOT EXISTS discrimination NUMERIC(6,4);
ALTER TABLE questions ADD COLUMN IF NOT EXISTS status_reason TEXT;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS status_source TEXT CHECK (status_source IN ('reports', 'stats', 'moderator', 'source'));
ALTER TABLE questions ADD COLUMN IF NOT EXISTS moderator_locked BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS calibrated_at TIMESTAMPTZ;

-- Selection uses the observed difficulty when there is one.
DROP INDEX IF EXISTS questions_pick_idx;
CREATE INDEX IF NOT EXISTS questions_pick_idx ON questions (skill_name, type, (COALESCE(calibrated_difficulty, difficulty))) WHERE status = 'active';

-- Why a question changed state, and who decided. Never deleted.
CREATE TABLE IF NOT EXISTS question_moderation (
  id          BIGSERIAL PRIMARY KEY,
  question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  from_status TEXT NOT NULL,
  to_status   TEXT NOT NULL,
  source      TEXT NOT NULL,                     -- reports | stats | moderator | source
  reason      TEXT,
  evidence    JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS question_moderation_question_idx ON question_moderation (question_id, created_at DESC);

-- Attempts belong to a user like every other user-owned table.
ALTER TABLE question_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE question_attempts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_isolation ON question_attempts;
CREATE POLICY owner_isolation ON question_attempts
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

-- Down Migration
DROP POLICY IF EXISTS owner_isolation ON question_attempts;
DROP TABLE IF EXISTS question_moderation;
DROP TABLE IF EXISTS question_attempts;
DROP INDEX IF EXISTS questions_pick_idx;
CREATE INDEX IF NOT EXISTS questions_pick_idx ON questions (skill_name, type, difficulty) WHERE status = 'active';
ALTER TABLE questions DROP COLUMN IF EXISTS calibrated_at;
ALTER TABLE questions DROP COLUMN IF EXISTS moderator_locked;
ALTER TABLE questions DROP COLUMN IF EXISTS status_source;
ALTER TABLE questions DROP COLUMN IF EXISTS status_reason;
ALTER TABLE questions DROP COLUMN IF EXISTS discrimination;
ALTER TABLE questions DROP COLUMN IF EXISTS relative_gap;
ALTER TABLE questions DROP COLUMN IF EXISTS pass_rate;
ALTER TABLE questions DROP COLUMN IF EXISTS calibrated_difficulty;
