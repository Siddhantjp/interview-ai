-- Give the app an ordinary database role on Neon, so row-level security is enforced.
--
-- Why: Neon's default role (neondb_owner) has BYPASSRLS, which skips every row-level security policy. The app must
-- connect as a role that cannot bypass them. The new role also becomes the owner of the app's tables, so future
-- migrations (which run as the app's role) can still alter them. Every policy-protected table uses FORCE ROW LEVEL
-- SECURITY, so owning a table does not exempt the role from its policies.
--
-- How: in the Neon console, open SQL Editor (database neondb), connected as neondb_owner.
--   1. Run step 1 alone and copy the password it prints.
--   2. Paste it in place of PASTE_PASSWORD_HERE in step 2, then run step 2.
--   3. In Render, set POSTGRES_USER=interviewai_app and POSTGRES_PASSWORD=<that password>.

-- ── Step 1: a strong random password ──────────────────────────────────────────
SELECT replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') AS new_password;

-- ── Step 2: the role, its rights, and ownership of the app's objects ──────────
CREATE ROLE interviewai_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD 'PASTE_PASSWORD_HERE';
-- Postgres 16+: handing objects to a role requires being able to act as it, which CREATE ROLE does not grant.
GRANT interviewai_app TO neondb_owner;
GRANT CONNECT ON DATABASE neondb TO interviewai_app;
GRANT USAGE, CREATE ON SCHEMA public TO interviewai_app;

DO $$
DECLARE r record;
BEGIN
  -- Tables, views and stand-alone sequences (a SERIAL column's sequence follows its table automatically).
  FOR r IN
    SELECT c.oid, c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S') AND c.relowner = 'neondb_owner'::regrole
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
      AND NOT (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')))
    ORDER BY c.relkind DESC
  LOOP
    EXECUTE format('ALTER %s public.%I OWNER TO interviewai_app',
      CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, r.relname);
  END LOOP;

  -- Functions (not those belonging to extensions such as pgvector).
  FOR r IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proowner = 'neondb_owner'::regrole
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO interviewai_app', r.sig);
  END LOOP;

  -- Stand-alone types (enums etc.; not table row types, array types or extension types).
  FOR r IN
    SELECT t.typname, t.typtype FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typowner = 'neondb_owner'::regrole AND t.typrelid = 0 AND t.typelem = 0
      AND t.typtype IN ('e', 'd', 'r', 'c')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s public.%I OWNER TO interviewai_app', CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, r.typname);
  END LOOP;
END $$;

-- Check: expect bypasses_rls = false and owned_by_neondb_owner = 0.
SELECT rolname, rolbypassrls AS bypasses_rls, rolsuper AS superuser,
       (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relowner = 'neondb_owner'::regrole) AS owned_by_neondb_owner
FROM pg_roles WHERE rolname = 'interviewai_app';
