-- Up Migration

-- One assessment engine, several modes.
ALTER TABLE tests ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'test'
  CHECK (mode IN ('quiz', 'test', 'exam', 'adaptive', 'review'));
ALTER TABLE tests ADD COLUMN IF NOT EXISTS config JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE tests ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Rubric grading detail per question.
ALTER TABLE test_scores ADD COLUMN IF NOT EXISTS criteria JSONB;      -- [{ point, status, evidence }]
ALTER TABLE test_scores ADD COLUMN IF NOT EXISTS feedback TEXT;
ALTER TABLE test_scores ADD COLUMN IF NOT EXISTS graded_by TEXT;      -- deterministic | llm | llm-x2
ALTER TABLE test_scores ADD COLUMN IF NOT EXISTS low_confidence BOOLEAN NOT NULL DEFAULT FALSE;

-- A question the user has been shown and checked can no longer be edited.
ALTER TABLE test_answers ADD COLUMN IF NOT EXISTS locked BOOLEAN NOT NULL DEFAULT FALSE;

-- Integrity signals during exams (informational, never punitive).
CREATE TABLE IF NOT EXISTS test_events (
  id             BIGSERIAL PRIMARY KEY,
  test_id        UUID NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('blur', 'hidden', 'visible', 'paste', 'copy')),
  question_index INTEGER,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS test_events_test_idx ON test_events (test_id);

-- Spaced repetition: questions the user missed come back on a growing schedule.
CREATE TABLE IF NOT EXISTS review_items (
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id   UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  skill_name    TEXT NOT NULL,
  due_at        TIMESTAMPTZ NOT NULL,
  interval_days NUMERIC NOT NULL DEFAULT 1,
  ease          NUMERIC NOT NULL DEFAULT 2.5,
  repetitions   INTEGER NOT NULL DEFAULT 0,
  last_score    NUMERIC,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, question_id)
);
CREATE INDEX IF NOT EXISTS review_items_due_idx ON review_items (user_id, due_at);

-- Down Migration
DROP TABLE IF EXISTS review_items;
DROP TABLE IF EXISTS test_events;
ALTER TABLE test_answers DROP COLUMN IF EXISTS locked;
ALTER TABLE test_scores DROP COLUMN IF EXISTS low_confidence;
ALTER TABLE test_scores DROP COLUMN IF EXISTS graded_by;
ALTER TABLE test_scores DROP COLUMN IF EXISTS feedback;
ALTER TABLE test_scores DROP COLUMN IF EXISTS criteria;
ALTER TABLE tests DROP COLUMN IF EXISTS started_at;
ALTER TABLE tests DROP COLUMN IF EXISTS config;
ALTER TABLE tests DROP COLUMN IF EXISTS mode;
