-- Up Migration
CREATE TABLE IF NOT EXISTS tests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resume_id       UUID REFERENCES resumes(id) ON DELETE CASCADE,
  jd_id           UUID REFERENCES job_descriptions(id) ON DELETE CASCADE,
  questions       JSONB NOT NULL,
  correct_answers JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed')),
  score           NUMERIC(5,2),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS test_answers (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id        UUID REFERENCES tests(id) ON DELETE CASCADE,
  question_index INTEGER NOT NULL,
  user_answer    TEXT,
  is_correct     BOOLEAN,
  score          NUMERIC(5,2),
  submitted_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (test_id, question_index)
);

-- Down Migration
DROP TABLE IF EXISTS test_answers;
DROP TABLE IF EXISTS tests;
