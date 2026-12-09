-- Up Migration

-- A system design round: a prompt, the candidate's written design and diagram, and the feedback.
-- Untimed, and drafts are saved as you go.
CREATE TABLE IF NOT EXISTS design_rounds (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  jd_id            UUID REFERENCES job_descriptions(id) ON DELETE SET NULL,
  prompt_slug      TEXT NOT NULL,
  difficulty       TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'evaluated')),
  sections         JSONB NOT NULL DEFAULT '{}'::jsonb,      -- requirements, estimates, api, data_model, scaling, reliability, tradeoffs
  diagram          JSONB NOT NULL DEFAULT '{"nodes":[],"edges":[]}'::jsonb,
  analysis         JSONB,                                    -- deterministic findings from the diagram
  evaluation       JSONB,                                    -- rubric result (criteria judged by the LLM, scores computed in code)
  overall          NUMERIC(4,1),
  consultation_id  UUID REFERENCES graph_consultations(id) ON DELETE SET NULL,
  graph_synced_at  TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at     TIMESTAMPTZ,
  evaluated_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS design_rounds_user_idx ON design_rounds (user_id, created_at DESC);

ALTER TABLE design_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE design_rounds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_isolation ON design_rounds;
CREATE POLICY owner_isolation ON design_rounds
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

-- Down Migration
DROP POLICY IF EXISTS owner_isolation ON design_rounds;
DROP TABLE IF EXISTS design_rounds;
