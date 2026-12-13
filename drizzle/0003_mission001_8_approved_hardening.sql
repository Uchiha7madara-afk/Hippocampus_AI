-- =============================================================================
-- Hippocampus AI — Mission 001.8 Approved Security Hardening Migration (0003)
-- =============================================================================
-- Non-destructive incremental migration (preserves all existing production rows):
--   1. Target A (Decision 2): Adds partial unique index `documents_source_type_url_uidx`
--      on `(source_type, source_url) WHERE source_url IS NOT NULL` to eliminate
--      concurrent first-insert duplicates and cross-sourceType collisions.
--      Pre-flight check before production deployment:
--        SELECT source_type, source_url, COUNT(*)
--        FROM documents WHERE source_url IS NOT NULL
--        GROUP BY 1, 2 HAVING COUNT(*) > 1;
--   2. Completes least-privilege `app_user` operational DML + sequence grants on
--      all operational tables while preserving append-only protection on
--      `security_audit_logs` (SELECT, INSERT only; UPDATE/DELETE/TRUNCATE revoked).
-- =============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS "documents_source_type_url_uidx" ON "documents" USING btree ("source_type","source_url") WHERE "documents"."source_url" IS NOT NULL;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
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
      "user_connector_connections",
      "tool_confirmations"
    TO app_user;

    GRANT USAGE, SELECT ON SEQUENCE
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
      "user_connector_connections_id_seq",
      "tool_confirmations_id_seq",
      "security_audit_logs_id_seq"
    TO app_user;

    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM PUBLIC;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "security_audit_logs" FROM app_user;
    GRANT SELECT, INSERT ON TABLE "security_audit_logs" TO app_user;
  END IF;
END
$$;