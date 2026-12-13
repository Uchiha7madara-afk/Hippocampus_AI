-- =============================================================================
-- Hippocampus AI — Mission 001.8 Safe Incremental Security Remediation Migration
-- =============================================================================
-- Remediates:
--   - NEW-002: Adds immutable `user_uid` + composite indexes to `query_logs`
--              (preserving all existing rows; legacy NULL rows remain hidden
--              from Engineer and Manager queries via data-plane SQL policy).
--   - NEW-003: Adds persistent single-use `tool_confirmations` table for
--              actor-bound confirmation of side-effecting agentic tools.
--   - NEW-005: Adds statement-level BEFORE TRUNCATE trigger on
--              `security_audit_logs` and revokes UPDATE/DELETE/TRUNCATE from
--              PUBLIC and `app_user`.
-- =============================================================================

CREATE TABLE IF NOT EXISTS "tool_confirmations" (
	"id" serial PRIMARY KEY NOT NULL,
	"confirmation_id" text NOT NULL,
	"actor_uid" text NOT NULL,
	"actor_role" text NOT NULL,
	"tool_name" text NOT NULL,
	"args_hash" text NOT NULL,
	"validated_args" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp NOT NULL,
	"consumed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "tool_confirmations_confirmation_id_unique" UNIQUE("confirmation_id")
);
--> statement-breakpoint
ALTER TABLE "query_logs" ADD COLUMN IF NOT EXISTS "user_uid" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tool_confirmations_expires_at_idx" ON "tool_confirmations" USING btree ("expires_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tool_confirmations_actor_uid_idx" ON "tool_confirmations" USING btree ("actor_uid");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "query_logs_user_uid_created_at_idx" ON "query_logs" USING btree ("user_uid","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "query_logs_required_role_created_at_idx" ON "query_logs" USING btree ("required_role","created_at");
--> statement-breakpoint

-- NEW-005: Block TRUNCATE on security_audit_logs via statement-level trigger
-- and revoke mutating privileges from PUBLIC and app_user.
CREATE OR REPLACE FUNCTION prevent_security_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'security_audit_logs is append-only; % operations are prohibited', TG_OP
    USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_security_audit_logs_no_truncate ON "security_audit_logs";
--> statement-breakpoint

CREATE TRIGGER trg_security_audit_logs_no_truncate
BEFORE TRUNCATE ON "security_audit_logs"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_security_audit_log_mutation();
--> statement-breakpoint

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM PUBLIC;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM app_user;
    GRANT SELECT, INSERT ON TABLE "security_audit_logs" TO app_user;
    GRANT USAGE, SELECT ON SEQUENCE "security_audit_logs_id_seq" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "tool_confirmations" TO app_user;
    GRANT USAGE, SELECT ON SEQUENCE "tool_confirmations_id_seq" TO app_user;
  END IF;
END
$$;