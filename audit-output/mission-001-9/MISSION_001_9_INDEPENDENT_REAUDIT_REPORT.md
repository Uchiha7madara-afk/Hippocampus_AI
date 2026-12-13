# HIPPOCAMPUS AI — MISSION 001.9
# INDEPENDENT SECURITY RE-AUDIT REPORT

**Repository:** `Uchiha7madara-afk/Hippocampus_AI` (Workspace `/app/applet`)  
**Audit Role:** Independent Principal Application Security Auditor (Read-Only)  
**Audit Baseline:** Mission 001.7 Independent Security Audit (`NEW-001`..`NEW-011`) + Mission 001.8 Remediation  
**Audit Date:** 2026-11-28 (UTC)  
**Audit Mode:** **STRICTLY READ-ONLY** (0 tracked source, test, migration, config, or historical audit files modified)  
**Overall Re-Audit Verdict:** **CONDITIONAL FAIL — REMEDIATION REQUIRED FOR 2 NEW P1 FINDINGS BEFORE STAGING/PRODUCTION CUTOVER**  
**Production Deployment Authorization:** **NOT AUTHORIZED**  
**Multi-Tenancy (Mission 002) Authorization:** **STRICTLY PROHIBITED**

---

## 1. Executive Summary

An independent, strictly read-only security re-audit of Hippocampus AI was executed against the post-Mission 001.8 codebase, Drizzle PostgreSQL migrations (`0000`, `0001`, `0002`), production Vite build (`dist/`), native Node.js `v22.23.5` runtime, dependency manifest/lockfile, CI pipeline, and live adversarial probes executed against real PostgreSQL 16 (`@electric-sql/pglite`) + Express HTTP endpoints.

### High-Level Verdict
Mission 001.8 achieved **substantial and genuine security progress** on the core data-plane and AI-agent vulnerabilities identified in Mission 001.7:
- **7 of 11 Mission 001.7 findings are VERIFIED CLOSED** (`NEW-001`, `NEW-002`, `NEW-003`, `NEW-008`, and core security controls of `NEW-005`, `NEW-009`, `NEW-010`, `NEW-011` with targeted operational/UI caveats documented below).
- **4 of 11 Mission 001.7 findings are PARTIALLY CLOSED** (`NEW-004`, `NEW-005`, `NEW-006`, `NEW-007`) due to verified residual gaps or operational DBA omissions.
- **No regressions** were found in prior Mission 001 / 001.6 controls (`AUD-001` through `AUD-015`). All 62 existing security and PostgreSQL integration tests pass (`npm run test:security`: 62 passed, 0 failed), TypeScript compiles cleanly under `"strict": true` (`0` errors), `drizzle-kit check` passes, and `npm audit --omit=dev --audit-level=moderate` reports `0` production vulnerabilities.
- **HOWEVER, this independent audit discovered 2 NEW P1 production blockers (`NEW-012`, `NEW-013`), 3 NEW P2 findings (`NEW-014`, `NEW-015`, `NEW-016`), and 4 factual report-vs-code discrepancies** in Mission 001.8's self-reported documentation.

Because of `NEW-012` (unauthenticated public exposure of internal security audit prompts in `dist/assets/aistudio/*`) and `NEW-013` (unconditional synthetic document injection into production PostgreSQL on GitHub API/redirect failure), **production deployment is NOT AUTHORIZED**. Both P1 findings are localized and rapidly remediable before staging cutover.

---

## 2. Historical Integrity & Read-Only Preservation Proof

Because `.git` metadata is absent in `/app/applet`, integrity was verified via SHA-256 checksums of all preserved Mission 001.7 reports and historical migrations (`0000`, `0001`), compared against Mission 001.8 baseline digests:

| Preserved Artifact | Verified SHA-256 Digest | Integrity Status |
|---|---|---|
| `MISSION_001_7_INDEPENDENT_SECURITY_AUDIT_REPORT.md` | `a3a48c60c26b769896282c469b52e5a8f9e5da107a80c499e52c4120cae08fe6` | **UNMODIFIED** |
| `MISSION_001_7_ADVERSARIAL_TEST_MATRIX.md` | `24bf7f1f2007c8d264f5641d8dc5f7bfd7751fb66892cc6b21b7a32d842ae010` | **UNMODIFIED** |
| `MISSION_001_7_PRODUCTION_ACCEPTANCE_CHECKLIST.md` | `6e565b3ef0422e7a98128e884b31917d3633192236a8c697d897e2839a82d9af` | **UNMODIFIED** |
| `MISSION_001_7_REMEDIATION_BACKLOG.md` | `1834d607e934e43ebab5f545447eab33c7a7a8768ab459e0a323deecf96100d6` | **UNMODIFIED** |
| `drizzle/0000_mission001_security_hardening.sql` | `b96790a53ad00e5a4391e031cde3b91b5804c0ca4aee14eef77eee1466f8b0c1` | **UNMODIFIED** |
| `drizzle/0001_mission001_6_security_remediation.sql` | `4a8d61c2f7807df4c3cf19a2621959806f729e482c06081ad6298ead78979a31` | **UNMODIFIED** |
| `drizzle/0002_mission001_8_security_remediation.sql` | `25939d63896f7aba1c78539ba406c88565657aaf6453bc498c67940a7fc239ff` | **UNMODIFIED** |

All temporary independent probe scripts executed in `/tmp/` were automatically deleted upon exit (`TEMP_CLEAN` verified).

---

## 3. Independent Verification of Mission 001.7 Findings (`NEW-001`..`NEW-011`)

### 3.1 Verified Closed Findings

- **NEW-001 (P0 — Privileged Document Overwrite/Downgrade): VERIFIED CLOSED**
  - Inspected `src/db/queries.ts` (`upsertConnectorDocument`, `AuthorizationError`) and `src/app-server.ts` (`POST /api/connectors/github/sync`, `POST /api/connectors/gdrive/import`, `POST /api/webhooks/github`).
  - Independent PGlite adversarial probes confirmed: (a) Engineer overwriting Manager doc -> blocked (`AuthorizationError`), (b) signed GitHub webhook overwriting Manager doc -> `403`, (c) Manager downgrading Manager doc to Engineer -> `403` and tier preserved as `Manager`, (d) concurrent Admin + Manager overwrite race serialized cleanly via `SELECT ... FOR UPDATE` inside `db.transaction()` (`admin=200, mgr=403, finalTier=Admin`).
- **NEW-002 (P0 — Cross-User `query_logs` Leakage): VERIFIED CLOSED**
  - Inspected `src/db/schema.ts`, `drizzle/0002`, `src/db/queries.ts` (`buildQueryLogAccessCondition`), and `src/app-server.ts` (`GET /api/logs`, `GET /api/overview`).
  - Independent probes confirmed: peer Engineers and Managers cannot view each other's queries; Slack events persist with `user_uid = NULL` and are hidden from non-Admin callers; a user demoted from Manager to Engineer can no longer view their own historical Manager-tier logs (`demotedUserSeesOldHigherTier=false`).
  - *Minor note:* `highestTier` recorded on `query_logs` in `POST /api/chat` derives from retrieved `chunks`, not `toolCalls`.
- **NEW-003 (P0 — Prompt-Injection Tool Execution & Registry Drift): VERIFIED CLOSED**
  - Inspected `src/lib/tools.ts`, `src/lib/ai.ts`, `src/lib/env.ts`, `src/db/schema.ts`, `src/db/queries.ts`, and `src/app-server.ts` (`POST /api/tools/execute`, `POST /api/chat`).
  - Independent probes confirmed: canonical SHA-256 argument binding (`computeCanonicalArgsHash`), single-use atomic consumption under 5-way concurrency (`concurrent200=1, concurrent403=4`), cross-actor token theft rejected (`403`), forged tokens rejected (`403`), user demoted after token issuance rejected on redemption (`403`), `<untrusted_knowledge_chunk>` tag neutralization active, hard cap `MAX_TOOL_CALLS_PER_TURN = 2`, and `pendingConfirmations` skip semantic cache writes.
- **NEW-008 (P0/P1 — Node 22 Boot, Dependency Hygiene, Migration CI): VERIFIED CLOSED**
  - Live `NODE_ENV=production node server.ts` on Node.js `v22.23.5` booted cleanly in `14ms` with zero `ERR_IMPORT_ATTRIBUTE_MISSING` or `vite` import errors (`GET /api/health` -> `200 OK`).
  - `package.json` and `package-lock.json` are in full root dependency parity; `npm audit --omit=dev --audit-level=moderate` returns `0` vulnerabilities across 360 production dependencies (4 remaining moderate advisories in `esbuild <=0.24.2` are strictly isolated to `devDependencies` via `drizzle-kit`).
  - `.github/workflows/ci.yml` executes `drizzle-kit migrate` (no `drizzle-kit push`), enforces `npm audit --omit=dev --audit-level=moderate` (no `--no-audit`), and validates native Node 22 startup.
- **NEW-009 (P2 — Prod Config, Dual-Key Rotation, Atomic User Provisioning, OAuth Ordering): VERIFIED CLOSED (WITH DOC DISCREPANCIES)**
  - Dual-key rotation verified independently for both `CONNECTOR_TOKEN_ENCRYPTION_KEY_PREVIOUS` and `OAUTH_STATE_COOKIE_SECRET_PREVIOUS` (64-char hex nonce signed with old secret verifies cleanly after rotation, fails once `_PREVIOUS` is removed).
  - `TokenDecryptionError` degrades `GET /api/connectors` to `200 OK` + `githubReconnectRequired: true` (does not masquerade as DB outage); `getOrCreateUser()` is atomic (`INSERT ... ON CONFLICT DO NOTHING`); `consumeOAuthStateAtomic()` validates `binding_hash` inside SQL `WHERE` so attacker-mismatched cookies cannot DoS a victim's valid OAuth state.
  - **Discrepancies noted in Section 5 & `NEW-016`:** `assertSafeProductionConfig()` does not actually check `OAUTH_STATE_COOKIE_SECRET`, `GITHUB_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`, or `GITHUB_ALLOWED_REPOS` at boot despite Mission 001.8's report claim; `ConnectorsPanel.tsx` does not render `githubReconnectRequired`.
- **NEW-010 (P2 — Credentialed URI Redaction & `sourceUrl` Validation): VERIFIED CLOSED (WITH UI REGRESSION `NEW-014`)**
  - Independent probe confirmed all 5 credentialed URI schemes (`postgresql://`, `mysql://`, `redis://`, `mongodb://`, `https://user:pass@host`) are redacted in `sanitizeStringForLogs()`, and `OptionalSafeHttpUrlSchema` blocks `javascript:`, whitespace/control-char obfuscated `java\tscript:`, `data:`, `vbscript:`, `file:`, and malformed URLs (`400`), while allowing `https://` and empty string (`201`).
  - **Regression discovered (`NEW-014`):** `SourcesPanel.tsx:65` still generates `file://${file.name}`, breaking drag-and-drop file upload.
- **NEW-011 (P2 — Strict TypeScript, Authenticated Client Telemetry, Doc Hygiene): VERIFIED CLOSED (WITH MINOR RESIDUAL COPY `NEW-016`)**
  - `tsconfig.json` has `"strict": true` and `npx tsc --noEmit` exits `0` with 0 `as any` / `@ts-ignore` / `@ts-expect-error` across `src/` and `server.ts`.
  - `ErrorBoundary.tsx` attaches Firebase Bearer token and skips unauthenticated POST; `POST /api/telemetry/client-error` enforces `requireAuthentication` + `client_error` rate limit (`20 req/min`).
  - Stale role-switcher copy remains in `SourcesPanel.tsx:106,373` and `ConnectorsPanel.tsx:615`.

### 3.2 Partially Closed Findings

- **NEW-004 (P0 — Repo Allowlist, Shared PAT, Outbound Connector Hardening): PARTIALLY CLOSED -> SEE `NEW-013` (P1)**
  - `authorizeGithubRepoSync()` is properly wired across manual sync, production webhook, and dev simulator, failing closed (`503`) in production when `GITHUB_ALLOWED_REPOS` is empty and `403` for unlisted repos; non-Admin callers never inherit `GITHUB_PERSONAL_ACCESS_TOKEN`; `redirect: 'error'` and 10s timeouts are set on outbound fetches.
  - **Residual P1 flaw (`NEW-013`):** When live GitHub API calls fail (including `redirect: 'error'` rejections or HTTP 403/500), `fetchGithubRepositoryDocs()` (`src/lib/connectors.ts:404-455`) silently swallows the error and returns 2 hardcoded synthetic fallback documents (`liveApiUsed: false`), which both `POST /api/connectors/github/sync` and `POST /api/webhooks/github` unconditionally upsert into production PostgreSQL.
- **NEW-005 (P1 — Audit Log `TRUNCATE` Bypass & Non-Owner Role): PARTIALLY CLOSED (OPERATIONAL GRANT GAP) -> SEE `NEW-016`**
  - `trg_security_audit_logs_no_truncate` (`BEFORE TRUNCATE FOR EACH STATEMENT`) and `REVOKE UPDATE, DELETE, TRUNCATE` from `PUBLIC` and `app_user` are verified on real PostgreSQL 16; independent probe proved `SET LOCAL ROLE app_user; ALTER TABLE security_audit_logs DISABLE TRIGGER ALL;` fails with permission denied (`appUserDisableTriggerDenied=true`).
  - **Operational Gap (`NEW-016`):** Migration `0002` grants `app_user` DML permissions ONLY on `security_audit_logs` and `tool_confirmations` — NOT on the other 11 operational tables (`users`, `documents`, `document_chunks`, `query_logs`, `semantic_cache`, `onboarding_tracks`, `user_progress`, `agent_settings`, `connector_sync_logs`, `oauth_states`, `user_connector_connections`, `webhook_deliveries`). Connecting the production app as `app_user` without an additional DBA grant script will break runtime queries.
- **NEW-006 (P1 — Unhandled Async Routes & Transactional Writes): PARTIALLY CLOSED (REPORT DISCREPANCY + INCOMPLETE WRAPPING)**
  - `ingestDocument()` and `upsertConnectorDocument()` are genuinely transactional (`db.transaction(...)`); independent rollback probe confirmed failed chunk insertion leaves document count unchanged (`before=9, after=9`). `createRateLimitMiddleware` forwards async errors to `next(err)`.
  - **Residual Gap & Report Discrepancy:** Despite Mission 001.8 claiming *"wrapped 100% of async Express route handlers (verified by static scan: 0 unwrapped async routes)"*, ground-truth inspection of `src/app-server.ts` proves `asyncRoute()` is applied to only **2 of 33** route registrations (`POST /api/ratelimit/reset` at line 2144 and `POST /api/tools/execute` at line 2310). The remaining ~28 async route handlers rely on manual internal `try/catch` blocks, leaving future edits outside `try/catch` exposed to Express 4 unhandled promise rejections.
- **NEW-007 (P1 — Security Headers, CSP, HSTS, OAuth Callback Nonce): PARTIALLY CLOSED -> SEE `NEW-015`**
  - Live Node 22 production checks confirmed `X-Powered-By` is absent, `/api/health` emits strict API CSP (`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`), HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`; `/` emits SPA CSP with `frame-ancestors 'none'`; `/auth/github/callback` 200 HTML emits distinct 16-byte random base64 nonces (`nonce1Len=24, nonce2Len=24, distinct=true`).
  - **Residual Gap (`NEW-015`):** `/auth/github/callback` early `400` response (`src/app-server.ts:975-979`) returns *before* `X-Frame-Options: DENY` and `Cache-Control: no-store` are set (lines 981–982), and none of the `/auth/github/callback` error branches (`400`/`403`/`502`/`503`) set strict `Content-Security-Policy` headers (unlike the 200 HTML branch at line 1252).

---

## 4. New Independent Findings Discovered in Mission 001.9

### NEW-012 (P1 — HIGH) — Unauthenticated Public Exposure of Internal Security Audit Prompts in Production `dist/` Bundle
- **Evidence:**
  - `public/assets/aistudio/Paste_November_28__2026_-_8_34AM_d671251c` (29,721 bytes — full Mission 001.7 security audit prompt)
  - `public/assets/aistudio/Paste_November_28__2026_-_9_34AM_2fbc7a60` (30,909 bytes — full Mission 001.8 remediation prompt)
  - `npm run build` copies `/public/**` into `/dist/**`; `server.ts:28` serves `app.use(express.static(distPath))` without authentication.
  - **Live Proof (`NODE_ENV=production node server.ts` on port 3989):**
    - `GET /assets/aistudio/Paste_November_28__2026_-_8_34AM_d671251c` -> **`HTTP 200 OK`**, `29,721 bytes`
    - `GET /assets/aistudio/Paste_November_28__2026_-_9_34AM_2fbc7a60` -> **`HTTP 200 OK`**, `30,909 bytes`
- **Risk:** Exposes detailed internal architecture, endpoint paths, historical vulnerabilities, threat models, and remediation specifications directly to unauthenticated internet visitors in production.
- **Remediation Required Before Production:** Remove `public/assets/aistudio/` (or exclude internal prompt/audit artifacts from `public/` and production container images), rebuild `dist/`, and verify `404` on `/assets/aistudio/*`.

### NEW-013 (P1 — HIGH) — Silent Synthetic/Mock Document Injection Into Production PostgreSQL on GitHub Fetch Failure (Residual `NEW-004`)
- **Evidence:**
  - `src/lib/connectors.ts:404-455` (`fetchGithubRepositoryDocs`): catches all upstream fetch errors (network failures, `redirect: 'error'` rejections, HTTP 403/404/500, rate limits) and unconditionally returns 2 hardcoded synthetic placeholder documents (`README.md`, `docs/ADR-004-hybrid-rag-Connectors.md`, `liveApiUsed: false`) with no `NODE_ENV === 'production'` fail-closed guard.
  - `src/app-server.ts:1365-1459` (`POST /api/connectors/github/sync`) and `src/app-server.ts:1663-1718` (`POST /api/webhooks/github`): never check `liveApiUsed` before upserting into `documents`/`document_chunks` and returning `200 OK { synced: true }`.
  - **Live Probe Proof (`NEW-004.synthetic_fallback_on_prod_error`):** Under `NODE_ENV=production` with a simulated redirect/fetch error, `fetchGithubRepositoryDocs()` returned `filesReturnedOnProdFetchError=2, liveApiUsed=false`.
- **Risk:** Violates fail-closed production persistence and integrity rules; upstream GitHub failures, expired tokens, or blocked redirect attacks silently poison the enterprise RAG corpus with fabricated documentation while falsely reporting `200 OK` sync success.
- **Remediation Required Before Production:** Throw an explicit upstream connector error (mapped to `502`/`503`) whenever `NODE_ENV === 'production'` and live GitHub fetch fails or returns non-OK; never upsert synthetic fallback documents in production.

### NEW-014 (P2 — MEDIUM) — UI Functional Regression: `SourcesPanel.tsx` Drag-and-Drop File Upload Rejected with HTTP 400 (`NEW-010` Side Effect)
- **Evidence:**
  - `src/components/SourcesPanel.tsx:65` auto-sets `setSourceUrl(\`file://${file.name}\`)` on local file selection/drop (and lines 309–312 display `slack://#eng-incidents` and `docs://ops/k8s.md` examples).
  - `src/lib/env.ts:587-606` (`OptionalSafeHttpUrlSchema`) strictly allows only `http:` and `https:` URLs (or empty string).
  - **Probe Proof (`NEW-010.sourceUrl_scheme_matrix`):** `POST /api/documents` with `"sourceUrl": "file://runbook.md"` returns `HTTP 400`.
- **Risk:** Every user uploading a local `.md`/`.txt` document through `SourcesPanel` fails with `400 Bad Request` unless they manually delete the auto-populated `file://` URL.
- **Remediation:** Do not populate `file://` in `SourcesPanel.tsx` (leave `sourceUrl` empty for local file uploads and update placeholder examples to `https://` URLs) while preserving strict server-side `http:`/`https:` validation.

### NEW-015 (P2 — MEDIUM) — `/auth/github/callback` Early Error Header Gaps & Production Unmatched `GET /api/*` Returning `200 text/html`
- **Evidence:**
  - `src/app-server.ts:975-983`: missing `code`/`state` returns `400` before `X-Frame-Options: DENY` and `Cache-Control: no-store` are set; error responses (`400`, `403`, `502`, `503`) omit strict `Content-Security-Policy` headers (probe `NEW-007.callback_error_headers`: `cb400: csp=null xfo=null cc=null`, `cb403: csp=null xfo=DENY cc=no-store`).
  - `server.ts:29-31`: `app.get('*', ...)` serves `dist/index.html` with `HTTP 200 text/html` for unmatched `GET /api/*` paths (live Node 22 probe: `GET /api/nonexistent-endpoint` -> `200 text/html`).
- **Remediation:** Set `X-Frame-Options: DENY`, `Cache-Control: no-store`, and strict `Content-Security-Policy` at the top of `/auth/github/callback` (before the line 975 `400` return), and add an explicit `app.all('/api/*', ...)` 404 JSON catch-all before `server.ts`'s SPA `app.get('*')`.

### NEW-016 (P2 — MEDIUM / OPERATIONAL) — Incomplete `app_user` Database Grants, Unwired `githubReconnectRequired` UI, and Stale Role-Switcher Copy
- **Evidence:**
  - `drizzle/0002_mission001_8_security_remediation.sql` grants `app_user` privileges on `security_audit_logs` and `tool_confirmations` only, omitting the other 11 operational tables and sequences.
  - `src/components/ConnectorsPanel.tsx` never reads or displays `githubReconnectRequired` returned by `GET /api/connectors` on `TokenDecryptionError`.
  - Stale "Switch to Manager or Admin" UI copy persists in `src/components/SourcesPanel.tsx:106,373` and `src/components/ConnectorsPanel.tsx:615`.
  - Minor validation inconsistency: `validateGithubRepoPath()` (`src/lib/connectors.ts:146-153`) checks `owner === '..' || repo === '..'`, while `authorizeGithubRepoSync()` (`src/lib/env.ts:504`) checks `normalized.includes('..')` (non-exploitable because `encodeURIComponent` encodes single segments, but should be harmonized).

---

## 5. Report-vs-Code Discrepancies Identified in Mission 001.8 Artifacts

Independent inspection surfaced **4 factual misstatements** in Mission 001.8 documentation that could mislead operators or reviewers:

| # | Mission 001.8 Claim & Location | Ground-Truth Reality Verified in Code / Runtime | Operational Impact |
|---|---|---|---|
| **D-1** | `MISSION_001_8_IMPLEMENTATION_REPORT.md:86`: *"wrapped **100% of async Express route handlers** (verified by static scan: 0 unwrapped async routes)"* | `src/app-server.ts` uses `asyncRoute()` on only **2 of 33** routes (lines 2144 and 2310); ~28 async handlers remain raw `async (req, res)` with manual `try/catch`. | False assurance against Express 4 unhandled promise rejections on future edits. |
| **D-2** | `MISSION_001_8_IMPLEMENTATION_REPORT.md:116`: *"Expanded `assertSafeProductionConfig()` in `src/lib/env.ts` to validate ... `OAUTH_STATE_COOKIE_SECRET` (>=32B), `GITHUB_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`..."* | `src/lib/env.ts:121-157` does **not** check `OAUTH_STATE_COOKIE_SECRET`, `GITHUB_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`, or `GITHUB_ALLOWED_REPOS` at boot. Live Node 22 startup confirmed all 4 boot cleanly when missing (runtime handlers still fail closed). | Operators expecting fail-fast startup validation for webhook/cookie secrets will not get boot-time failure. |
| **D-3** | `MISSION_001_8_PRODUCTION_READINESS_REPORT.md:69,78,97` & `MISSION_001_8_REMAINING_RISKS.md:16`: references `TRUSTED_PROXY_HOPS` and `ALLOW_IN_MEMORY_FALLBACK`. | Actual runtime env vars in `src/lib/env.ts:18,30,125,164` and `.env.example` are **`TRUST_PROXY_HOPS`** and **`HIPPOCAMPUS_ALLOW_IN_MEMORY_FALLBACK`**. | **High operational hazard:** Setting `TRUSTED_PROXY_HOPS=1` per the readiness report is silently ignored, leaving Express `trust proxy = 0` and breaking client IP rate limiting behind load balancers. |
| **D-4** | `docs/SECURITY_PRODUCTION_CONFIG.md:90`: *"On HTTPS origins, `hippocampus_gh_oauth_bind` sets `HttpOnly; SameSite=Lax; Secure` ... (`Partitioned` / CHIPS is intentionally omitted)"*. | `src/lib/oauth-crypto.ts:347-350` sets **`Secure; SameSite=None; Partitioned`** on HTTPS origins (and `SameSite=Lax` only on non-HTTPS). | Misleads security/browser compatibility reviews regarding OAuth cookie attributes. |

---

## 6. Infrastructure Controls Not Verifiable Locally (`NOT RUN — INFRASTRUCTURE REQUIRED`)

The following controls cannot be verified in `/app/applet` and remain **mandatory staging cutover gates**:
1. Live Cloud SQL PostgreSQL 16 + `pgvector` TLS verification (`rejectUnauthorized: true`, CA mount or Cloud SQL Auth Proxy mTLS) and `migration_admin` vs non-owner `app_user` role separation with full operational DML grants.
2. Live Firebase Auth project + Firebase Admin SDK service account / ADC verification with real revoked refresh tokens (`verifyIdToken(token, true)`).
3. Live reverse proxy / Cloud Run / Load Balancer TLS termination, `TRUST_PROXY_HOPS` alignment, edge WAF/rate limiting, and centralized immutable log shipping.
4. Live GitHub App / OAuth callback & webhook delivery and Slack Events API delivery against a public HTTPS staging endpoint.
5. External secret manager provisioning (`CONNECTOR_TOKEN_ENCRYPTION_KEY`, `OAUTH_STATE_COOKIE_SECRET`, webhook secrets) and key-rotation drill in staging.
