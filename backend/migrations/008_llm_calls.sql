-- Up Migration
-- Ledger of every LLM call: purpose, model, tokens, latency, outcome.
CREATE TABLE IF NOT EXISTS llm_calls (
  id             BIGSERIAL PRIMARY KEY,
  user_id        UUID REFERENCES users(id) ON DELETE SET NULL,
  purpose        TEXT NOT NULL,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  prompt_version TEXT,
  tokens_in      INTEGER,
  tokens_out     INTEGER,
  latency_ms     INTEGER,
  attempts       INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL CHECK (status IN ('ok', 'invalid_output', 'error')),
  error          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS llm_calls_created_idx ON llm_calls (created_at DESC);
CREATE INDEX IF NOT EXISTS llm_calls_purpose_idx ON llm_calls (purpose, created_at DESC);

-- Down Migration
DROP TABLE IF EXISTS llm_calls;
