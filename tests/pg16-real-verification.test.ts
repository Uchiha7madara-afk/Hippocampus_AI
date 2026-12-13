/**
 * Genuine PostgreSQL 16 + pgvector Verification Suite (Mission 001.8.1 Phase 5)
 *
 * STRICTLY uses real `pg.Pool` against an isolated PostgreSQL 16 test service
 * (NEVER PGlite, NEVER staging or production).
 *
 * Required environment variable:
 *   PG16_TEST_DATABASE_URL=postgresql://postgres:<pw>@localhost:5432/hippocampus_pg16_verify
 *
 * When PG16_TEST_DATABASE_URL is not configured (e.g., local containers without
 * PostgreSQL 16 / Docker), this suite skips cleanly with an explicit NOT RUN notice.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Pool } from 'pg';

const PG16_URL = process.env.PG16_TEST_DATABASE_URL?.trim() || '';
const APP_USER_PASSWORD =
  process.env.PG16_APP_USER_PASSWORD?.trim() || 'ci_app_user_ephemeral_pw_001';

const MIGRATION_0000 = fs.readFileSync(
  path.resolve(process.cwd(), 'drizzle/0000_mission001_security_hardening.sql'),
  'utf8'
);
const MIGRATION_0001 = fs.readFileSync(
  path.resolve(
    process.cwd(),
    'drizzle/0001_mission001_6_security_remediation.sql'
  ),
  'utf8'
);
const MIGRATION_0002 = fs.readFileSync(
  path.resolve(
    process.cwd(),
    'drizzle/0002_mission001_8_security_remediation.sql'
  ),
  'utf8'
);
const MIGRATION_0003 = fs.readFileSync(
  path.resolve(
    process.cwd(),
    'drizzle/0003_mission001_8_approved_hardening.sql'
  ),
  'utf8'
);
const MIGRATION_0003_ROLLBACK = fs.readFileSync(
  path.resolve(process.cwd(), 'docs/MIGRATION_0003_ROLLBACK.sql'),
  'utf8'
);
const MIGRATION_0004 = fs.readFileSync(
  path.resolve(
    process.cwd(),
    'drizzle/0004_mission001_8_5_cache_generation.sql'
  ),
  'utf8'
);
const MIGRATION_0004_ROLLBACK = fs.readFileSync(
  path.resolve(process.cwd(), 'docs/MIGRATION_0004_ROLLBACK.sql'),
  'utf8'
);

const ALL_SEQUENCES = [
  'users_id_seq',
  'documents_id_seq',
  'document_chunks_id_seq',
  'query_logs_id_seq',
  'semantic_cache_id_seq',
  'agent_settings_id_seq',
  'onboarding_tracks_id_seq',
  'user_progress_id_seq',
  'connector_sync_logs_id_seq',
  'webhook_deliveries_id_seq',
  'oauth_states_id_seq',
  'user_connector_connections_id_seq',
  'tool_confirmations_id_seq',
  'security_audit_logs_id_seq',
];

async function applySqlFile(pool: Pool, sqlText: string): Promise<void> {
  const statements = sqlText
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const stmt of statements) {
      await client.query(stmt);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

describe('Mission 001.8.1 Phase 5 — Genuine PostgreSQL 16 + pgvector Verification (Real pg.Pool)', () => {
  it(
    'verifies PG 16 + pgvector, duplicate preflight, migration 0003, partial unique index, app_user privileges, audit-log immutability, concurrent FOR UPDATE locking, and rollback',
    {
      skip: !PG16_URL
        ? 'NOT RUN: PG16_TEST_DATABASE_URL is not configured (no isolated PostgreSQL 16 test service in this environment)'
        : false,
    },
    async () => {
      // Safety guard: refuse non-local/non-test URLs accidentally pointing at shared/prod DBs
      const parsed = new URL(PG16_URL);
      const isLocalHost = ['localhost', '127.0.0.1', '::1', 'postgres'].includes(
        parsed.hostname
      );
      assert.equal(
        isLocalHost,
        true,
        `Refusing to run destructive test verification against non-local host: ${parsed.hostname}`
      );

      const adminPool = new Pool({
        connectionString: PG16_URL,
        max: 5,
        connectionTimeoutMillis: 5000,
      });
      let appUserPool: Pool | null = null;

      try {
        // 1. Assert genuine PostgreSQL 16 (never PGlite) and enable pgvector
        const versionRes = await adminPool.query<{ version: string }>(
          'SELECT version();'
        );
        const versionText = versionRes.rows[0].version;
        assert.match(
          versionText,
          /PostgreSQL 16\./,
          `Expected genuine PostgreSQL 16, got: ${versionText}`
        );
        assert.equal(
          /PGlite/i.test(versionText),
          false,
          'PGlite must never substitute for genuine PostgreSQL 16'
        );

        await adminPool.query('CREATE EXTENSION IF NOT EXISTS vector;');
        const extRes = await adminPool.query<{ extname: string }>(
          `SELECT extname FROM pg_extension WHERE extname = 'vector';`
        );
        assert.equal(extRes.rows.length, 1);

        // 2. Provision non-owner app_user role and clean baseline schema (0000 -> 0002)
        await adminPool.query(
          `DO $$
           BEGIN
             IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
               CREATE ROLE app_user LOGIN PASSWORD '${APP_USER_PASSWORD.replace(/'/g, "''")}';
             ELSE
               ALTER ROLE app_user WITH LOGIN PASSWORD '${APP_USER_PASSWORD.replace(/'/g, "''")}';
             END IF;
           END $$;`
        );
        await adminPool.query('GRANT USAGE ON SCHEMA public TO app_user;');

        await applySqlFile(adminPool, MIGRATION_0000);
        await applySqlFile(adminPool, MIGRATION_0001);
        await applySqlFile(adminPool, MIGRATION_0002);

        const capturePrivileges = async () => {
          const tableGrants = await adminPool.query<{
            table_name: string;
            privilege_type: string;
          }>(
            `SELECT table_name, privilege_type
             FROM information_schema.role_table_grants
             WHERE grantee = 'app_user' AND table_schema = 'public'
             ORDER BY table_name, privilege_type;`
          );
          const seqGrants: Record<string, { usage: boolean; select: boolean }> =
            {};
          for (const seq of ALL_SEQUENCES) {
            const r = await adminPool.query<{ u: boolean; s: boolean }>(
              `SELECT has_sequence_privilege('app_user', $1, 'USAGE') AS u,
                      has_sequence_privilege('app_user', $1, 'SELECT') AS s;`,
              [seq]
            );
            seqGrants[seq] = { usage: r.rows[0].u, select: r.rows[0].s };
          }
          return {
            tables: tableGrants.rows.map(
              (r) => `${r.table_name}:${r.privilege_type}`
            ),
            sequences: seqGrants,
          };
        };

        const baselinePrivileges = await capturePrivileges();
        assert.deepEqual(baselinePrivileges.tables, [
          'security_audit_logs:INSERT',
          'security_audit_logs:SELECT',
          'tool_confirmations:DELETE',
          'tool_confirmations:INSERT',
          'tool_confirmations:SELECT',
          'tool_confirmations:UPDATE',
        ]);

        // 3. Duplicate-source preflight blocks 0003 until resolved
        const dupUrl = 'https://github.com/org/pg16-dup/blob/main/README.md';
        await adminPool.query(
          `INSERT INTO documents (title, source_type, source_url, access_level, status, chunk_count, content_preview)
           VALUES ('PG16 Dup 1', 'github', $1, 'Engineer', 'Indexed', 0, 'Preview 1'),
                  ('PG16 Dup 2', 'github', $1, 'Engineer', 'Indexed', 0, 'Preview 2');`,
          [dupUrl]
        );
        const dupCheck = await adminPool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM documents
           WHERE source_url IS NOT NULL
           GROUP BY source_type, source_url
           HAVING COUNT(*) > 1;`
        );
        assert.equal(dupCheck.rows.length, 1);

        await assert.rejects(
          () => applySqlFile(adminPool, MIGRATION_0003),
          (err: unknown) => (err as { code?: string })?.code === '23505'
        );

        await adminPool.query(
          `DELETE FROM documents WHERE id = (SELECT MAX(id) FROM documents WHERE source_url = $1);`,
          [dupUrl]
        );

        // 4. Apply 0003 and verify partial unique index + constraint behavior
        await applySqlFile(adminPool, MIGRATION_0003);

        // Multiple NULL source_url rows allowed
        await adminPool.query(
          `INSERT INTO documents (title, source_type, source_url, access_level, status, chunk_count, content_preview)
           VALUES ('Null URL 1', 'file', NULL, 'Engineer', 'Indexed', 0, 'A'),
                  ('Null URL 2', 'file', NULL, 'Engineer', 'Indexed', 0, 'B');`
        );
        // Same URL under different source_type allowed
        await adminPool.query(
          `INSERT INTO documents (title, source_type, source_url, access_level, status, chunk_count, content_preview)
           VALUES ('Cross Type URL', 'url', $1, 'Engineer', 'Indexed', 0, 'C');`,
          [dupUrl]
        );
        // Duplicate (source_type, source_url) rejected with 23505
        await assert.rejects(
          () =>
            adminPool.query(
              `INSERT INTO documents (title, source_type, source_url, access_level, status, chunk_count, content_preview)
               VALUES ('Dup Rejected', 'github', $1, 'Engineer', 'Indexed', 0, 'D');`,
              [dupUrl]
            ),
          (err: unknown) => (err as { code?: string })?.code === '23505'
        );

        // 5. Verify app_user privileges and real separate pg.Pool authenticated as app_user
        const post0003Privileges = await capturePrivileges();
        assert.equal(post0003Privileges.tables.length, 54);

        const appUserUrl = new URL(PG16_URL);
        appUserUrl.username = 'app_user';
        appUserUrl.password = APP_USER_PASSWORD;
        appUserPool = new Pool({
          connectionString: appUserUrl.toString(),
          max: 4,
          connectionTimeoutMillis: 5000,
        });

        // Operational DML as app_user succeeds
        const insertedAsAppUser = await appUserPool.query<{ id: number }>(
          `INSERT INTO documents (user_id, title, source_type, source_url, access_level, status, chunk_count, content_preview)
           VALUES ('uid-pg16-mgr', 'AppUser Lock Target', 'github', 'https://github.com/org/lock/blob/main/a.md', 'Engineer', 'Indexed', 0, 'Lock test')
           RETURNING id;`
        );
        const lockTargetId = insertedAsAppUser.rows[0].id;
        assert.ok(lockTargetId > 0);

        // 6. Audit-log immutability as app_user (INSERT/SELECT allowed; UPDATE/DELETE/TRUNCATE rejected with 42501)
        const auditInsert = await appUserPool.query<{ id: number }>(
          `INSERT INTO security_audit_logs (actor_uid, actor_role, action, target_resource, outcome)
           VALUES ('uid-pg16', 'Admin', 'pg16.audit_sentinel', 'security_audit_logs', 'success')
           RETURNING id;`
        );
        assert.ok(auditInsert.rows[0].id > 0);
        await assert.rejects(
          () =>
            appUserPool!.query(
              `UPDATE security_audit_logs SET outcome = 'tampered' WHERE id = $1;`,
              [auditInsert.rows[0].id]
            ),
          (err: unknown) => (err as { code?: string })?.code === '42501'
        );
        await assert.rejects(
          () =>
            appUserPool!.query(
              `DELETE FROM security_audit_logs WHERE id = $1;`,
              [auditInsert.rows[0].id]
            ),
          (err: unknown) => (err as { code?: string })?.code === '42501'
        );
        await assert.rejects(
          () => appUserPool!.query('TRUNCATE security_audit_logs;'),
          (err: unknown) => (err as { code?: string })?.code === '42501'
        );

        // 7. Real concurrent row-level locking (FOR UPDATE vs FOR UPDATE NOWAIT) & concurrent unique-insert race
        const c1 = await appUserPool.connect();
        const c2 = await appUserPool.connect();
        try {
          await c1.query('BEGIN');
          await c1.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE;', [
            lockTargetId,
          ]);

          await c2.query('BEGIN');
          await assert.rejects(
            () =>
              c2.query(
                'SELECT id FROM documents WHERE id = $1 FOR UPDATE NOWAIT;',
                [lockTargetId]
              ),
            (err: unknown) => (err as { code?: string })?.code === '55P03'
          );
          await c2.query('ROLLBACK');
          await c1.query('COMMIT');
        } finally {
          c1.release();
          c2.release();
        }

        const raceUrl = 'https://github.com/org/pg16-race/blob/main/doc.md';
        const raceResults = await Promise.allSettled([
          appUserPool.query(
            `INSERT INTO documents (user_id, title, source_type, source_url, access_level, status, chunk_count, content_preview)
             VALUES ('uid-a', 'Race A', 'github', $1, 'Engineer', 'Indexed', 0, 'A');`,
            [raceUrl]
          ),
          appUserPool.query(
            `INSERT INTO documents (user_id, title, source_type, source_url, access_level, status, chunk_count, content_preview)
             VALUES ('uid-b', 'Race B', 'github', $1, 'Engineer', 'Indexed', 0, 'B');`,
            [raceUrl]
          ),
        ]);
        const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
        const rejected = raceResults.filter(
          (r): r is PromiseRejectedResult => r.status === 'rejected'
        );
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal((rejected[0].reason as { code?: string })?.code, '23505');

        // 7b. Apply migration 0004, verify app_user DML + FOR SHARE vs FOR UPDATE NOWAIT locking on semantic_cache_generations, and verify 0004 rollback
        await applySqlFile(adminPool, MIGRATION_0004);
        const post0004Privileges = await capturePrivileges();
        assert.ok(
          post0004Privileges.tables.includes('semantic_cache_generations:SELECT') &&
            post0004Privileges.tables.includes('semantic_cache_generations:UPDATE'),
          'Migration 0004 must grant app_user DML on semantic_cache_generations'
        );

        const g1 = await appUserPool.connect();
        const g2 = await appUserPool.connect();
        try {
          await g1.query('BEGIN');
          await g1.query(
            `SELECT generation FROM semantic_cache_generations WHERE scope = 'global' FOR SHARE;`
          );
          await g2.query('BEGIN');
          await assert.rejects(
            () =>
              g2.query(
                `SELECT generation FROM semantic_cache_generations WHERE scope = 'global' FOR UPDATE NOWAIT;`
              ),
            (err: unknown) => (err as { code?: string })?.code === '55P03'
          );
          await g2.query('ROLLBACK');
          await g1.query('COMMIT');
        } finally {
          g1.release();
          g2.release();
        }

        await applySqlFile(adminPool, MIGRATION_0004_ROLLBACK);
        const after0004RollbackPrivileges = await capturePrivileges();
        assert.deepEqual(after0004RollbackPrivileges.tables, post0003Privileges.tables);

        // 8. Execute verified rollback script and confirm exact restoration of pre-0003 baseline privileges
        await applySqlFile(adminPool, MIGRATION_0003_ROLLBACK);
        const afterRollbackPrivileges = await capturePrivileges();
        assert.deepEqual(afterRollbackPrivileges.tables, baselinePrivileges.tables);
        assert.deepEqual(
          afterRollbackPrivileges.sequences,
          baselinePrivileges.sequences
        );

        // Audit sentinel & immutability still intact after rollback
        const sentinel = await adminPool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM security_audit_logs WHERE action = 'pg16.audit_sentinel';`
        );
        assert.equal(sentinel.rows[0].cnt, '1');
      } finally {
        if (appUserPool) {
          await appUserPool.end();
        }
        await adminPool.end();
      }
    }
  );
});
