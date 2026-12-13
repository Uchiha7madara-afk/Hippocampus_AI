# Hippocampus AI — Production Security Configuration & Operations Guide

> **Deployment Architecture Boundary (Single-Organization Only — AUD-005):**  
> Hippocampus AI (Mission 001.8 baseline) is designed and verified strictly for **single-organization deployments** where all authenticated users belong to one organization and access is governed by single-org RBAC tiers (`Engineer`, `Manager`, `Admin`) plus per-user isolation on `query_logs`, `user_progress`, `user_connector_connections`, and `tool_confirmations`. **Do NOT deploy this release as a shared multi-tenant SaaS** across mutually untrusted customer organizations; tenant isolation is deferred to Mission 002.

## 1. Required Production Environment Variables

Configure all secrets exclusively in your cloud secret manager (e.g., Google Secret Manager / Cloud Run Secrets). Never commit real values into `.env`, `.env.example`, source code, or test fixtures.

| Variable | Required in Production | Purpose |
|---|---|---|
| `NODE_ENV` | **Yes** (`production`) | Disables dev-only simulator endpoints (`/api/dev/*`), enables static bundle serving without `vite`, enforces fail-closed PostgreSQL persistence (`503`), HSTS, strict CSP + `frame-ancestors 'none'`, strict CORS allowlist, and error redaction. |
| `PORT` | Optional (`3000`) | HTTP listen port (`0.0.0.0:$PORT`). |
| `APP_URL` | **Yes** (HTTPS) | Canonical `https://` URL of the deployed application (used for OAuth redirect URI and CORS allowlist). **Production refuses to boot if missing or non-HTTPS.** `req.get('host')` is never trusted for OAuth redirects in production. |
| `ALLOWED_ORIGINS` | **Yes** (or derived from `APP_URL`) | Comma-separated explicit browser origins allowed to call `/api/*` (e.g., `https://hippocampus.company.com`). Wildcards (`*`) and spoofed `Host`/`X-Forwarded-Proto` origins are strictly rejected in production. |
| `TRUST_PROXY_HOPS` | **Yes** (`1` on Cloud Run / single LB) | Exact count of trusted reverse proxies in front of Express (`app.set('trust proxy', N)`). Governs `req.ip` for rate limiting without blindly trusting spoofed `X-Forwarded-For` headers. |
| `FIREBASE_PROJECT_ID` | **Yes** | Firebase project ID for server-side ID token verification via Firebase Admin SDK. |
| `GOOGLE_APPLICATION_CREDENTIALS` or `FIREBASE_SERVICE_ACCOUNT_JSON` | **Yes** (unless Cloud Run ADC IAM is bound) | Firebase Admin SDK credentials for verifying ID tokens and revocation state (`verifyIdToken(token, true)`). |
| `DATABASE_URL` or (`SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`) | **Yes** | Cloud SQL PostgreSQL + `pgvector` credentials using a **non-owner runtime role (`app_user`)**. **Production refuses to start without explicit DB config**, and any DB outage fails closed (`HTTP 503`) with zero silent in-memory fallback. |
| `SQL_SSL_CA_PATH` | Optional (TCP with private CA) | Path to PEM root CA certificate for verified TLS (`rejectUnauthorized: true`) when connecting over TCP to PostgreSQL outside Cloud SQL Auth Proxy Unix sockets. |
| `HIPPOCAMPUS_ALLOW_IN_MEMORY_FALLBACK` | Must be unset or `false` | Server **refuses to boot** if set to `true` when `NODE_ENV=production`. |
| `CONNECTOR_TOKEN_ENCRYPTION_KEY` | **Yes** (mandatory at boot) | 32-byte hex/base64 key (`openssl rand -hex 32`) for AES-256-GCM authenticated encryption at rest of per-user OAuth access/refresh tokens and PKCE verifiers. **Production refuses to boot if missing or weak.** |
| `CONNECTOR_TOKEN_ENCRYPTION_KEY_PREVIOUS` | Optional (during key rotation) | Previous 32-byte key accepted exclusively for decryption during zero-downtime key rotation. New encryptions always use `CONNECTOR_TOKEN_ENCRYPTION_KEY`. |
| `OAUTH_STATE_COOKIE_SECRET` | **Yes** (or derived from encryption key) | High-entropy secret (`>= 32` chars) signing the `HttpOnly` OAuth browser-binding cookie (`hippocampus_gh_oauth_bind`). |
| `OAUTH_STATE_COOKIE_SECRET_PREVIOUS` | Optional (during key rotation) | Previous cookie signing secret accepted during short in-flight OAuth rotation windows. |
| `DEFAULT_RBAC_ROLE` | Optional (`Engineer`) | Enforced strictly as `Engineer` for newly onboarded verified users. Unauthenticated requests never receive a role. |
| `BOOTSTRAP_ADMIN_EMAILS` / `BOOTSTRAP_ADMIN_UIDS` | Initial provisioning only | Comma-separated verified emails or Firebase UIDs granted `Admin` ONLY on initial `/api/auth/sync` creation when `email_verified === true`. Never re-elevates existing/demoted users. Remove after initial setup. |
| `GITHUB_WEBHOOK_SECRET` | **Yes** (for GitHub webhooks) | Minimum 32-byte random secret used for mandatory `X-Hub-Signature-256` HMAC-SHA256 verification over exact raw request bytes. Missing secret fails closed (`503`). |
| `GITHUB_ALLOWED_REPOS` | **Yes** (for GitHub sync/webhooks) | Comma-separated `owner/repo` allowlist enforced identically on manual sync (`POST /api/connectors/github/sync`), production webhooks (`POST /api/webhooks/github`), and dev simulator. **Fails closed (`503`) in production when unset or empty, and fails closed (`503`, `github_allowed_repos_malformed`) in all environments if any entry is malformed.** |
| `GITHUB_PERSONAL_ACCESS_TOKEN` | Optional (Admin/webhook only) | Server-level service PAT used only for signed webhooks and Admin-initiated syncs. Never accessible to `Manager` or `Engineer` manual syncs. Client-supplied `githubToken` fields in request bodies are strictly rejected (`400`), and upstream GitHub failures in production fail closed (`502`) with zero synthetic fallback documents. |
| `SLACK_SIGNING_SECRET` | **Yes** (for Slack Events API) | Slack app signing secret used for mandatory `X-Slack-Signature` HMAC-SHA256 verification over exact raw bytes with strict 10-digit timestamp (`±300s`). Missing secret fails closed (`503`). |
| `GEMINI_API_KEY` | Recommended | Server-side Google GenAI SDK key for embeddings and RAG synthesis. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Optional (must be paired) | GitHub OAuth App credentials. **Production refuses to boot if only one of the pair is configured.** Simulated handshake is strictly blocked in production. |

---

## 2. Database Transport Security & Runtime Least Privilege (Cloud SQL vs. Direct TCP)

- **Cloud SQL Auth Proxy / Cloud Run Unix Socket (`/cloudsql/<project>:<region>:<instance>`)**: Transport encryption and identity verification are enforced automatically via IAM-authenticated mTLS by the Cloud SQL Auth Proxy.
- **Direct TCP PostgreSQL Connections in Production**: `src/db/index.ts` and `src/db/drizzle.config.ts` enforce verified TLS (`rejectUnauthorized: true`). If connecting to a managed PostgreSQL instance with a private CA, mount the CA bundle and set `SQL_SSL_CA_PATH=/etc/ssl/certs/cloudsql-ca.pem`. Hardcoded default passwords are completely removed.
- **Mandatory Non-Owner Runtime Role (`app_user`)**: Run the production Node.js service with a non-superuser, non-table-owner PostgreSQL role (`app_user`) separate from the migration/DBA owner role (`migration_admin`). Because table owners can bypass `REVOKE` or drop triggers, running the application as `app_user` ensures database-enforced immutability on `security_audit_logs`.

---

## 3. Proxy & Ingress Topology (`TRUST_PROXY_HOPS`)

- **Cloud Run / GKE Ingress / Single Load Balancer**: Set `TRUST_PROXY_HOPS=1`. Express strips exactly 1 proxy hop when deriving `req.ip` and `req.protocol`.
- **Direct / Localhost (no reverse proxy)**: Set `TRUST_PROXY_HOPS=0`.
- **Multi-tier Proxy (CDN -> Cloud Load Balancer -> Cloud Run)**: Set `TRUST_PROXY_HOPS=2` (exact number of trusted proxies). Never enable blanket `trust proxy = true`, and never derive CORS origins from raw `Host` or `X-Forwarded-Proto` headers in production.

---

## 4. Initial Administrator Provisioning & Existing Admin Audit

Hippocampus never defaults unauthenticated callers or newly registered users to `Admin`.

1. Configure `BOOTSTRAP_ADMIN_EMAILS="security-lead@company.com"` (or `BOOTSTRAP_ADMIN_UIDS="<firebase-uid>"`) in Cloud Run Secrets for initial deployment.
2. Have the designated administrator sign in with Google/Firebase (must have `email_verified === true`) and trigger `POST /api/auth/sync`.
3. Verify the `user.provisioned` event in `GET /api/audit-logs` confirms `bootstrapAdmin: true` and `assignedRole: "Admin"`.
4. **Remove `BOOTSTRAP_ADMIN_EMAILS` / `BOOTSTRAP_ADMIN_UIDS`** on the next revision. Existing users (including any Admin later demoted via `PATCH /api/auth/role`) will NEVER re-elevate on subsequent `/api/auth/sync` calls.

### Mandatory Existing Admin Audit Query (Pre- and Post-Migration)
Before and after applying migrations in production, run this read-only audit query to verify every account holding `Admin` or `Manager` privileges:

```sql
SELECT uid, email, display_name, role, created_at
FROM users
WHERE role IN ('Admin', 'Manager')
ORDER BY role ASC, created_at ASC;
```

Demote any unintended accounts via `PATCH /api/auth/role` (from an authorized Admin) so every role change is recorded in the append-only `security_audit_logs` table.

---

## 5. OAuth Encryption Key Provisioning, Zero-Downtime Rotation & Browser Cookies

1. **Generate keys**:
   ```bash
   openssl rand -hex 32   # -> CONNECTOR_TOKEN_ENCRYPTION_KEY
   openssl rand -hex 32   # -> OAUTH_STATE_COOKIE_SECRET
   ```
2. **Store in Secret Manager** and bind to the runtime environment. Never log or expose these keys.
3. **Zero-Downtime Key Rotation**:
   - Move the outgoing key to `CONNECTOR_TOKEN_ENCRYPTION_KEY_PREVIOUS` (or `OAUTH_STATE_COOKIE_SECRET_PREVIOUS`) and set the newly generated key in `CONNECTOR_TOKEN_ENCRYPTION_KEY` (or `OAUTH_STATE_COOKIE_SECRET`).
   - Deploy the revision. Existing ciphertexts decrypt seamlessly via the previous key while new writes encrypt under the primary key.
   - Re-encrypt existing rows offline or let users reconnect; once complete, remove the `*_PREVIOUS` variable.
   - If a stored token cannot be decrypted after a forced rotation, `GET /api/connectors` degrades gracefully (`200 OK` with `githubReconnectRequired: true`) rather than returning `503`.
4. **Browser Cookie Compatibility Note**:
   - On HTTPS origins, `hippocampus_gh_oauth_bind` sets `HttpOnly; SameSite=Lax; Secure; Path=/auth/github/callback`. Avoid opening the GitHub OAuth flow inside third-party cross-site iframes where browsers restrict unpartitioned cookies (`Partitioned` / CHIPS is intentionally omitted for standard top-level popup redirects).

---

## 6. Append-Only Security Audit Log Enforcement (`UPDATE`, `DELETE`, `TRUNCATE`)

Migrations `0001_mission001_6_security_remediation.sql` and `0002_mission001_8_security_remediation.sql` enforce append-only immutability on `security_audit_logs`:
- `trg_security_audit_logs_append_only` (`BEFORE UPDATE OR DELETE FOR EACH ROW`) raises PostgreSQL `insufficient_privilege` (`SQLSTATE 42501`).
- `trg_security_audit_logs_no_truncate` (`BEFORE TRUNCATE FOR EACH STATEMENT`) raises PostgreSQL `insufficient_privilege` (`SQLSTATE 42501`).
- `REVOKE UPDATE, DELETE, TRUNCATE ON TABLE security_audit_logs FROM PUBLIC` and `app_user` ensures least-privilege enforcement at both privilege and trigger layers.
- **Application runtime role (`app_user`)** holds only `INSERT, SELECT` on `security_audit_logs` (plus sequence `USAGE`). Migration `0003_mission001_8_approved_hardening.sql` ensures `app_user` also holds operational DML (`SELECT, INSERT, UPDATE, DELETE`) and sequence `USAGE` on all other application tables without ever granting `UPDATE`, `DELETE`, or `TRUNCATE` on `security_audit_logs`.
- **Maintenance/DBA retention archival** must be executed only under a separate audited DBA role after exporting sealed audit snapshots to immutable WORM storage (e.g., GCS Bucket Lock).

### Query Log Privacy (Manager Option 1 & Admin Option B)
- **Engineers and Managers** can view only their own personal query logs (`user_uid = caller.uid`).
- **Admins** receive redacted query metadata by default on `GET /api/logs` and `GET /api/overview` (non-self and legacy/Slack query text and answers are replaced with `[Redacted — Admin break-glass required to inspect non-self or legacy/Slack query]` and `[Redacted — Admin break-glass required to inspect non-self or legacy/Slack response]`).
- To inspect unredacted cross-user or legacy query logs for incident response, an Admin must invoke `POST /api/logs/break-glass` with an explicit justification (`>= 10` characters). A fail-closed `audit.query_logs_break_glass` event is persisted to `security_audit_logs` **before** unredacted entries are returned.

### Agentic Tools & Production Kill-Switch
- All four built-in tools (`fetchJiraTicket`, `inspectGithubPullRequest`, `checkServiceHealth`, `pingOnCallEngineer`) are explicitly disclosed as simulated demo integrations (`simulated: true`, `simulationNotice`).
- **`pingOnCallEngineer` is hard-disabled when `NODE_ENV=production`** (`HTTP 503`, `tool_disabled_in_production`, audited as `tool.execution_denied`, and omitted from Gemini tool declarations) until a genuine, tested external paging integration exists.
- Side-effecting tools emit a pre-execution `tool.execution_started` audit event, and `POST /api/tools/execute` is dedicatedly rate-limited (`20 req / 60s`).

### Package Manager, Runtime (`Node >=24.12.0`), Caching & Dependency Hygiene
- **Node.js Runtime Contract (`engines.node: ">=24.12.0"`):** `package.json` declares `"engines": { "node": ">=24.12.0" }` and all `.github/workflows/ci.yml` jobs execute on `node-version: '24'`. This aligns native TypeScript execution (`"start": "node server.ts"`) with the 13 `@firebase/*` packages declaring `node >=24.12.0` (`firebase@13.4.0`).
  - **Required Hosting / Deployment Changes:** No `Dockerfile`, `cloudbuild.yaml`, `app.yaml`, or `apphosting.yaml` is committed in this repository; any container image or Cloud Run runtime configuration created for deployment MUST use Node `>=24.12.0` (e.g., `FROM node:24-slim`).
  - **Local Node 22 Compatibility Notice:** Environments running Node `22.23.5` (such as local dev sandboxes) emit `EBADENGINE` warnings during `npm ci` for `package.json` and `@firebase/*`, though `node server.ts` runs natively on Node `>=22.18.0` because `firebase` client SDK is browser-bundled by Vite while the server uses `firebase-admin@14.5.1` (`>=22`). Node `<22.18.0` cannot run `node server.ts` without flags and is unsupported.
- **Multi-Instance Semantic Cache Safety (L1 Disabled in Production + Transaction-Atomic Generation Tracking):** Process-local `memorySemanticCache` (L1) is strictly disabled when `NODE_ENV=production` (`isProcessLocalL1CacheEnabled() === false`). All horizontally scaled replicas share PostgreSQL L2 (`semantic_cache`) coordinated by a dedicated `semantic_cache_generations` table (migration `0004`, stored outside `semantic_cache` so it never appears in similarity queries). Before retrieval and synthesis, `/api/chat` and Slack processing capture the `'global'` generation via `getSemanticCacheGeneration()`. Every document mutation (`ingestDocument`, `deleteDocumentById`, `upsertConnectorDocument`) executes `purgeSemanticCacheInTx(tx)` **inside the exact same PostgreSQL transaction** as the document write/delete (acquiring an exclusive row lock on `semantic_cache_generations(scope='global')`, incrementing `generation`, and deleting all `semantic_cache` rows atomically so a rolled-back mutation cannot advance generation or purge valid cache entries, and a committed mutation cannot leave stale cache rows behind). Manual purges (`DELETE /api/cache`) execute the same helper inside a transaction. `storeInSemanticCache()` requires a positive integer `expectedGeneration` (rejecting missing/invalid/stale generations fail-closed), acquires `SELECT ... FOR SHARE` on `'global'`, and aborts the write without inserting if `currentGeneration !== expectedGeneration`. In production, failure to read or lock `semantic_cache_generations` fails closed (`503`).
- **Connector Ingestion Controls, Rate Limiting & Sync Atomicity:** `POST /api/documents` rejects `sourceType: 'github'` and `'gdrive'` (`403 Forbidden`, audited `authz.denied`), and `ingestDocument()` unconditionally rejects `sourceType === 'github' || sourceType === 'gdrive'` at the data layer regardless of caller or actor role so all connector writes flow exclusively through `/api/connectors/github/sync`, `/api/connectors/gdrive/import`, or `/api/webhooks/github` backed by `upsertConnectorDocument()`. `POST /api/connectors/gdrive/import` and `GET /api/connectors/gdrive/files` require verified Firebase + database actor email binding (`email_verified === true` and exact match), layer a pre-auth IP abuse shield (`gdrive_files_ip`, `gdrive_import_ip`) before authentication with per-user UID quotas (`gdrive_files`, `gdrive_import`) after authentication (preventing shared-NAT cross-user starvation), enforce streaming byte/character ceilings (`413`), upstream timeouts (`502`), explicit `canDownload === true`, strict post-response Drive file filtering (`ownedByMe === true` for non-Admins, non-trashed, valid ID, allowed MIME), mandatory verified `documentId` matching (`403`, `google_id_mismatch`), and strict `X-Google-Access-Token` scoping in the browser client (`src/lib/google-scopes.ts`). Rate limiting uses Upstash Redis with `AbortController` timeouts (`2000ms`) when configured; when unconfigured or unavailable, it falls back explicitly to a bounded process-local sliding-window store (`maxMemoryBuckets = 10_000` with expiry sweep + LRU eviction), emitting `ratelimit.upstash_unavailable_fallback` warnings and setting `X-RateLimit-Distributed: false` so non-distributed operation is never silent. Multi-file GitHub syncs (`POST /api/connectors/github/sync`) and webhooks (`POST /api/webhooks/github`) commit atomically **per file**; on **any** failure class (`403` authorization, `409` conflict, `502` upstream, `503` persistence, `500` processing), previously committed files remain indexed and responses, `security_audit_logs`, and `connector_sync_logs` (`PartialFailure`/`Failed`) consistently report exact partial-commit state (`syncAtomicity: 'per_file'`, `partialCommit`, `committedFiles`, `totalFetchedFiles`, `totalAttemptedFiles`, `failureCategory`; webhook HTTP responses omit internal DB document IDs). Duplicate `(source_type, source_url)` conflicts return `409 Conflict` (`DocumentConflictError`) rather than unhandled `500` errors.
- **Server-Side Output Sanitization (F-05):** `synthesizeRagAnswer()` (`src/lib/ai.ts`) runs `sanitizeGeneratedMarkdown()` (CommonMark AST parsing via `mdast-util-from-markdown` and canonical re-serialization via `mdast-util-to-markdown`) on **both** live Gemini responses and deterministic fallback responses (which also wrap tool JSON using dynamic backtick fences via `formatSafeJsonCodeFence()`) **before** returning to `/api/chat`, writing to `semantic_cache`, persisting to `query_logs`, or replying via Slack. Slack welcome messages (`buildWelcomeMessage()` in `src/lib/slack.ts`) strictly sanitize channel names via `sanitizeSlackChannelName()`. Remote images, raw HTML, reference definitions, code-fence breakouts, and unsafe URL schemes are neutralized server-side across every sink while preserving headings, lists, inline code, fenced code blocks, and safe `http:`/`https:`/`mailto:` links.
- **Package Manager & Linting:** This repository uses **`npm` and `package-lock.json` exclusively** (`bun.lock` is untracked and listed in `.gitignore`). CI installs dependencies via `npm ci --no-fund`. `npm run typecheck` runs `tsc --noEmit`, and `npm run lint` runs ESLint (`eslint.config.mjs`) with 0 errors and 0 warnings.
- **Dependency Audit Transparency (F-10):** `npm audit --omit=dev` verifies **0 production runtime vulnerabilities**. Full `npm audit` (including `devDependencies`) reports **4 moderate dev-only advisories** (`GHSA-67mh-4wv8-2f99`, `esbuild <=0.24.2`) inside the `drizzle-kit` -> `@esbuild-kit/esm-loader` -> `@esbuild-kit/core-utils` -> `esbuild` CLI chain; these packages are never shipped or executed in production and are tracked separately from runtime hardening until an upstream `drizzle-kit` major release upgrades `@esbuild-kit/*`.
- **Database Verification Boundary:** Local integration tests (`npm run test:security`, `npm run test:integration`) run on `@electric-sql/pglite@0.6.1` (`PostgreSQL 19.0 WASM, 32-bit`), which is an embedded emulator distinct from external PostgreSQL 16. Genuine PostgreSQL 16 + `pgvector` verification (`npm run test:pg16` -> `tests/pg16-real-verification.test.ts` using real `pg.Pool`) runs in CI's `pgvector/pgvector:pg16` service container and explicitly reports `NOT RUN` when executed in environments without an isolated PostgreSQL 16 service.

---

## 7. Secret Rotation & Emergency Access Revocation

### Webhook Secret Rotation (GitHub & Slack)
1. Generate a new 32-byte secret (`openssl rand -hex 32`) or regenerate in Slack App Management.
2. Update Secret Manager, deploy a new revision, and update the webhook configuration on GitHub/Slack.
3. Verify delivery via GitHub `ping` (with `X-GitHub-Delivery`) or Slack `url_verification`.

### Emergency User Revocation
1. **Demote Role**: An `Admin` calls `PATCH /api/auth/role` (`{ "targetUid": "<uid>", "role": "Engineer" }`).
2. **Revoke Tokens**: Call `adminAuth.revokeRefreshTokens(uid)` or disable the account in Firebase Auth. `verifyIdToken(token, true)` rejects revoked sessions immediately with `401 Unauthorized`.
3. **Revoke Connector Tokens**: Delete the user's rows in `user_connector_connections` (or have the user call `POST /api/connectors/github/disconnect`).

---

## 8. Database Migrations & Safe Rollback Strategy

### Forward Migration (Non-Destructive, Preserves Production Data)
Before applying migration `0003` to staging or production, run this read-only pre-flight check to confirm there are no duplicate `(source_type, source_url)` pairs in `documents`:

```sql
SELECT source_type, source_url, COUNT(*) AS duplicate_count
FROM documents
WHERE source_url IS NOT NULL
GROUP BY source_type, source_url
HAVING COUNT(*) > 1;
```

If duplicates exist, resolve or archive them prior to migration. Then apply all incremental Drizzle migrations in strict sequential order (`0000`, `0001`, `0002`, `0003`, `0004`):

```bash
npx drizzle-kit check --config=src/db/drizzle.config.ts
npx drizzle-kit migrate --config=src/db/drizzle.config.ts
```

Migration `0002_mission001_8_security_remediation.sql`:
- Adds nullable `query_logs.user_uid` with composite indexes (`query_logs_user_uid_created_at_idx`, `query_logs_required_role_created_at_idx`) while preserving all existing historical rows (legacy rows with `user_uid IS NULL` remain Admin-only).
- Creates `tool_confirmations` for single-use, actor-bound, argument-hash-bound confirmation tokens on side-effecting agentic tools.
- Installs `trg_security_audit_logs_no_truncate` (`BEFORE TRUNCATE`) and revokes `UPDATE, DELETE, TRUNCATE` on `security_audit_logs` from `PUBLIC` and `app_user`.

Migration `0003_mission001_8_approved_hardening.sql`:
- Adds partial unique index `documents_source_type_url_uidx` on `documents (source_type, source_url) WHERE source_url IS NOT NULL` to prevent cross-`source_type` collisions and concurrent duplicate connector inserts.
- Grants `app_user` complete operational DML (`SELECT, INSERT, UPDATE, DELETE`) and sequence `USAGE, SELECT` on all 13 operational tables and 14 sequences while preserving `security_audit_logs` as strictly `SELECT, INSERT` only.

Migration `0004_mission001_8_5_cache_generation.sql`:
- Creates the dedicated `semantic_cache_generations` table (`scope TEXT PRIMARY KEY`, `generation BIGINT NOT NULL DEFAULT 1`, `updated_at TIMESTAMP NOT NULL DEFAULT NOW()`) outside `semantic_cache`.
- Seeds the `'global'` row idempotently (`ON CONFLICT DO NOTHING`) and grants `SELECT, INSERT, UPDATE, DELETE` on `semantic_cache_generations` to `app_user` while preserving `security_audit_logs` append-only protections.
- **Locking & Deployment Order:** Creates a brand-new table (zero locks on existing tables). Apply `0004` BEFORE deploying Mission 001.8.5 application revisions (expand-and-contract order). Under runtime load, `storeInSemanticCache` holds a brief `FOR SHARE` row lock on `'global'` (non-blocking across concurrent cache writes) and `purgeSemanticCache` acquires a brief row-level `UPDATE` lock on `'global'` plus `DELETE FROM semantic_cache` in one transaction.

#### Locking, Downtime & Pre-Migration Privilege Snapshot
- **Index Lock Impact (`0003`):** Because `drizzle-kit migrate` runs SQL migration files inside a transaction, `CREATE UNIQUE INDEX IF NOT EXISTS "documents_source_type_url_uidx"` cannot use `CONCURRENTLY` inside `0003` itself and acquires a `SHARE` lock on `documents` during index build (blocking concurrent `INSERT`/`UPDATE`/`DELETE` on `documents` while allowing `SELECT`).
- **Zero-Downtime Option for Large Production Tables:** After confirming 0 duplicate rows via the preflight query above, DBAs may pre-create the index online outside a transaction before running `drizzle-kit migrate`:
  ```sql
  CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "documents_source_type_url_uidx"
  ON "documents" USING btree ("source_type", "source_url")
  WHERE "documents"."source_url" IS NOT NULL;
  ```
  `drizzle-kit migrate` will then cleanly no-op on `IF NOT EXISTS` without blocking writes.
- **Pre-Migration Privilege Snapshot:** Capture existing `app_user` grants before applying `0003`/`0004` so rollback restores exact environment-specific privileges:
  ```sql
  SELECT grantee, table_name, privilege_type
  FROM information_schema.role_table_grants
  WHERE grantee = 'app_user' AND table_schema = 'public'
  ORDER BY table_name, privilege_type;
  ```

### Safe Rollback Procedure
**CRITICAL: Never drop `security_audit_logs` during rollback** — audit history must remain intact for compliance and forensics.

- **Migration `0004` rollback:** Roll back application revisions to pre-`0004` first, then run `docs/MIGRATION_0004_ROLLBACK.sql` (revokes `app_user` grants on `semantic_cache_generations` and drops `semantic_cache_generations` while preserving all prior tables, grants, and `security_audit_logs` append-only protections). Clear `semantic_cache` if mutations occurred during rollback.
- **Migration `0003` rollback:** The complete verified rollback SQL script for migration `0003` (dropping `documents_source_type_url_uidx` and restoring exact migration-defined pre-`0003` privileges on `app_user` while retaining `0001`/`0002` grants and append-only triggers on `security_audit_logs`) is maintained in `docs/MIGRATION_0003_ROLLBACK.sql` and continuously verified against disposable PGlite instances in `tests/postgres-integration.test.ts`.


