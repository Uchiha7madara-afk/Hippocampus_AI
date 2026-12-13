-- =============================================================================
-- Hippocampus AI — Verified Rollback Script for Migration 0004
-- =============================================================================
-- Target: Reverts `drizzle/0004_mission001_8_5_cache_generation.sql` back to the
-- exact post-0003 database state:
--   1. Revokes `app_user` DML grants on `semantic_cache_generations` (if role exists).
--   2. Drops `semantic_cache_generations`.
--   3. Preserves all prior tables, indexes, `app_user` operational grants, and
--      append-only immutability triggers/grants on `security_audit_logs`.
--
-- OPERATIONAL WARNING:
--   Roll back application code to a pre-0004 revision BEFORE running this script.
--   Mission 001.8.5 application code requires `semantic_cache_generations` in
--   production and fails closed (`503`) if the table is dropped while running.
--   After rolling back 0004, also clear `semantic_cache` (`DELETE FROM semantic_cache;`)
--   if any document mutation occurred during rollback.
--
-- NEVER drop `security_audit_logs`, `trg_security_audit_logs_append_only`, or
-- `trg_security_audit_logs_no_truncate`.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    IF to_regclass('public.semantic_cache_generations') IS NOT NULL THEN
      REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE "semantic_cache_generations" FROM app_user;
    END IF;
    -- Preserve append-only audit log protections
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM PUBLIC;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM app_user;
    GRANT SELECT, INSERT ON TABLE "security_audit_logs" TO app_user;
  END IF;
END
$$;
--> statement-breakpoint

DROP TABLE IF EXISTS "semantic_cache_generations";
