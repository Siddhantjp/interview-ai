-- Up Migration

-- Row-level security: a database session only sees rows owned by the user it is acting for.
-- The application announces who that is with set_config('app.user_id', ...) on every connection
-- (src/db/rls.js). Cross-user housekeeping sets app.system = 'on'.
--
-- NOTE: RLS does not apply to superusers or roles with BYPASSRLS. The application must connect as
-- an ordinary role. FORCE ROW LEVEL SECURITY makes the policies apply to the table owner as well.

CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app_is_system() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.system', true), '') = 'on' $$;

-- Tables that carry the owner directly.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'resumes', 'job_descriptions', 'gap_analyses', 'tests', 'processing_jobs', 'profiles',
    'skill_self_ratings', 'graph_consultations', 'question_exposure', 'question_reports',
    'review_items', 'interviews', 'reports'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS owner_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY owner_isolation ON %I USING (user_id = app_user_id() OR app_is_system()) WITH CHECK (user_id = app_user_id() OR app_is_system())',
      t
    );
  END LOOP;
END $$;

-- Child tables inherit visibility from their parent row (the parent's own policy applies inside the EXISTS).
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('test_answers', 'tests', 'test_id'),
    ('test_scores', 'tests', 'test_id'),
    ('test_events', 'tests', 'test_id'),
    ('interview_turns', 'interviews', 'interview_id'),
    ('interview_evaluations', 'interviews', 'interview_id')
  ) AS v(child, parent, fk) LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', c.child);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', c.child);
    EXECUTE format('DROP POLICY IF EXISTS owner_isolation ON %I', c.child);
    EXECUTE format(
      'CREATE POLICY owner_isolation ON %I USING (app_is_system() OR EXISTS (SELECT 1 FROM %I p WHERE p.id = %I)) WITH CHECK (app_is_system() OR EXISTS (SELECT 1 FROM %I p WHERE p.id = %I))',
      c.child, c.parent, c.fk, c.parent, c.fk
    );
  END LOOP;
END $$;

-- Down Migration
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'resumes', 'job_descriptions', 'gap_analyses', 'tests', 'processing_jobs', 'profiles',
    'skill_self_ratings', 'graph_consultations', 'question_exposure', 'question_reports',
    'review_items', 'interviews', 'reports', 'test_answers', 'test_scores', 'test_events',
    'interview_turns', 'interview_evaluations'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS owner_isolation ON %I', t);
    EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS app_is_system();
DROP FUNCTION IF EXISTS app_user_id();
