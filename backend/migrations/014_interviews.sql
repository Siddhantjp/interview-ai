-- Up Migration

-- A mock interview: a panel of AI interviewers talking to the candidate (text only).
CREATE TABLE IF NOT EXISTS interviews (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resume_id        UUID REFERENCES resumes(id) ON DELETE SET NULL,
  jd_id            UUID REFERENCES job_descriptions(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'abandoned')),
  config           JSONB NOT NULL DEFAULT '{}'::jsonb,   -- { max_questions }
  plan             JSONB NOT NULL DEFAULT '[]'::jsonb,   -- [{ key, speaker, quota }]
  state            JSONB NOT NULL DEFAULT '{}'::jsonb,   -- orchestrator state (phase, quota used, topic, whose turn)
  consultation_id  UUID REFERENCES graph_consultations(id) ON DELETE SET NULL,
  overall_score    NUMERIC(4,1),
  results          JSONB,                                 -- aggregated results once completed
  graph_synced_at  TIMESTAMPTZ,                           -- when scores were written to the knowledge graph
  started_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS interviews_user_idx ON interviews (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS interview_turns (
  id           BIGSERIAL PRIMARY KEY,
  interview_id UUID NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  idx          INTEGER NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('panelist', 'candidate')),
  speaker      TEXT NOT NULL,                             -- moderator | hr | technical | behavioural | hiring_manager | candidate
  phase        TEXT NOT NULL,
  content      TEXT NOT NULL,
  meta         JSONB NOT NULL DEFAULT '{}'::jsonb,        -- intent, topic, latency, client signals ...
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (interview_id, idx)
);

-- Silent evaluation of each candidate answer.
CREATE TABLE IF NOT EXISTS interview_evaluations (
  turn_id      BIGINT PRIMARY KEY REFERENCES interview_turns(id) ON DELETE CASCADE,
  interview_id UUID NOT NULL REFERENCES interviews(id) ON DELETE CASCADE,
  phase        TEXT NOT NULL,
  topic        JSONB,
  status       TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'pending')),
  scores       JSONB,                                     -- relevance, correctness, depth, structure, clarity
  composite    NUMERIC(4,1),
  strengths    JSONB,
  gaps         JSONB,
  evidence     JSONB,
  flags        JSONB,
  signals      JSONB NOT NULL DEFAULT '{}'::jsonb,        -- text-based communication indicators
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS interview_evaluations_interview_idx ON interview_evaluations (interview_id);

-- Down Migration
DROP TABLE IF EXISTS interview_evaluations;
DROP TABLE IF EXISTS interview_turns;
DROP TABLE IF EXISTS interviews;
