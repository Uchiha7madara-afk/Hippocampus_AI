-- =============================================================================
-- Hippocampus AI — Verified Rollback Script for Migration 0003
-- =============================================================================
-- Target: Reverts `drizzle/0003_mission001_8_approved_hardening.sql` back to the
-- exact migration-defined pre-0003 state (post-0002):
--   1. Drops partial unique index `documents_source_type_url_uidx`.
--   2. Revokes operational DML & sequence grants added to `app_user` by 0003
--      (preserving migration 0001/0002 grants on `tool_confirmations` and
--      `security_audit_logs` plus append-only immutability triggers).
--
-- OPERATIONAL WARNING:
--   If production `app_user` held out-of-band DBA grants on the 12 operational
--   tables BEFORE 0003 was applied, capture a pre-migration grant snapshot first:
--     SELECT grantee, table_name, privilege_type
--     FROM information_schema.role_table_grants
--     WHERE grantee = 'app_user' AND table_schema = 'public'
--     ORDER BY table_name, privilege_type;
--   Skip or replay that snapshot instead of revoking out-of-band DBA grants.
--
-- NEVER drop `security_audit_logs`, `trg_security_audit_logs_append_only`, or
-- `trg_security_audit_logs_no_truncate`.
-- =============================================================================

DROP INDEX IF EXISTS "documents_source_type_url_uidx";
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE
      "users",
      "documents",
      "document_chunks",
      "query_logs",
      "semantic_cache",
      "agent_settings",
      "onboarding_tracks",
      "user_progress",
      "connector_sync_logs",
      "webhook_deliveries",
      "oauth_states",
      "user_connector_connections"
    FROM app_user;

    REVOKE USAGE, SELECT ON SEQUENCE
      "users_id_seq",
      "documents_id_seq",
      "document_chunks_id_seq",
      "query_logs_id_seq",
      "semantic_cache_id_seq",
      "agent_settings_id_seq",
      "onboarding_tracks_id_seq",
      "user_progress_id_seq",
      "connector_sync_logs_id_seq",
      "webhook_deliveries_id_seq",
      "oauth_states_id_seq",
      "user_connector_connections_id_seq"
    FROM app_user;

    -- Preserve migration 0001/0002 grants and append-only audit log protections
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "tool_confirmations" TO app_user;
    GRANT USAGE, SELECT ON SEQUENCE "tool_confirmations_id_seq" TO app_user;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM PUBLIC;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM app_user;
    GRANT SELECT, INSERT ON TABLE "security_audit_logs" TO app_user;
    GRANT USAGE, SELECT ON SEQUENCE "security_audit_logs_id_seq" TO app_user;
  END IF;
END
$$;
