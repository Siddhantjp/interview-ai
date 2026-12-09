-- Up Migration

-- A link that lets someone without an account read ONE report. Only a hash of the token is stored, so the
-- link cannot be recovered from the database; the owner can revoke it at any time and it expires.
CREATE TABLE IF NOT EXISTS report_shares (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id    UUID NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  include_name BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  views        INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS report_shares_report_idx ON report_shares (report_id);

ALTER TABLE report_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_shares FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner_isolation ON report_shares;
CREATE POLICY owner_isolation ON report_shares
  USING (user_id = app_user_id() OR app_is_system())
  WITH CHECK (user_id = app_user_id() OR app_is_system());

-- Study reminders (spaced repetition): opt-out, and at most one e-mail a day.
ALTER TABLE users ADD COLUMN IF NOT EXISTS reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_reminder_at TIMESTAMPTZ;

-- Down Migration
ALTER TABLE users DROP COLUMN IF EXISTS last_reminder_at;
ALTER TABLE users DROP COLUMN IF EXISTS reminders_enabled;
DROP POLICY IF EXISTS owner_isolation ON report_shares;
DROP TABLE IF EXISTS report_shares;
