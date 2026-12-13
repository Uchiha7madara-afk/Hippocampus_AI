-- =============================================================================
-- Hippocampus AI — Mission 001.8.5 Semantic Cache Generation Migration (0004)
-- =============================================================================
-- Non-destructive incremental migration (preserves all existing production rows):
--   1. Creates dedicated `semantic_cache_generations` table outside `semantic_cache`
--      so generation tracking can never appear in semantic similarity lookups.
--   2. Seeds the initial `'global'` scope row at generation 1 (`ON CONFLICT DO NOTHING`).
--   3. Grants least-privilege operational DML (`SELECT, INSERT, UPDATE, DELETE`)
--      on `semantic_cache_generations` to `app_user` (if the role exists) while
--      preserving append-only immutability on `security_audit_logs`.
--
-- Locking impact:
--   - `CREATE TABLE IF NOT EXISTS` creates a brand-new table and does not lock
--     any existing production table (`documents`, `semantic_cache`, etc.).
--   - Deploy migration 0004 BEFORE deploying application revisions that require
--     `semantic_cache_generations` (expand-and-contract order).
-- =============================================================================

CREATE TABLE IF NOT EXISTS "semantic_cache_generations" (
	"scope" text PRIMARY KEY NOT NULL,
	"generation" bigint DEFAULT 1 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint

INSERT INTO "semantic_cache_generations" ("scope", "generation", "updated_at")
VALUES ('global', 1, now())
ON CONFLICT ("scope") DO NOTHING;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "semantic_cache_generations" TO app_user;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM PUBLIC;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM app_user;
    GRANT SELECT, INSERT ON TABLE "security_audit_logs" TO app_user;
  END IF;
END
$$;
