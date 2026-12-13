# Hippocampus AI — Mission 001.8 Recovery & Security Hardening Traceability Matrix

**Branch:** `recovery/mission-001-8-hardening`
**Base Commit (`origin/main`):** `07167c0ec698d1d949916ec560461270bdbcc8f0` (`07167c0`)
**Execution Scope:** Controlled local implementation of all 6 human-approved Mission 001.8 security/recovery decisions plus the Phase A–E remediation pass.
**Production Operations:** NONE executed (no push, no production DB migration, no deployment, no secret rotation).

---

## 1. Decision-to-Implementation-to-Test Traceability Matrix

| Approved Decision / Audit Target | Exact Files Modified / Added / Removed | Key Behavioral & Security Enforcements | Regression Tests & Verification |
|---|---|---|---|
| **Decision 1 — Repository Recovery & Lockfile Hygiene (Phase A)** | `docs/MISSION_001_8_RECOVERY_DIFF.md`, `.gitignore`, `.github/workflows/ci.yml`, `package.json`, `package-lock.json`, `eslint.config.mjs`, `tests/postgres-integration.test.ts` | Branched from `origin/main` (`07167c0`); preserved all historical audit reports (`MISSION_001_6_*`, `MISSION_001_7_*`, `MISSION_001_8_*`, `audit-output/mission-001-9/*`, `drizzle/0000..0002`); single committed `npm` + `package-lock.json` policy (`bun.lock` untracked and ignored in `.gitignore` because the host sandbox runtime invokes Bun 1.4.5). | `npm ci --no-fund`; `git ls-files bun.lock` empty; `tests/postgres-integration.test.ts` Suite 5 (`Decision 6 & Target E`) |
| **Decision 2 (Target A) — Connector Ownership, Admin Override & Migration `0003` (Phase E)** | `src/db/schema.ts`, `drizzle/0003_mission001_8_approved_hardening.sql`, `drizzle/meta/0003_snapshot.json`, `drizzle/meta/_journal.json`, `docs/MIGRATION_0003_ROLLBACK.sql`, `src/db/queries.ts`, `src/app-server.ts`, `tests/postgres-integration.test.ts`, `tests/security.test.ts` | Partial unique index `documents_source_type_url_uidx` on `(source_type, source_url) WHERE source_url IS NOT NULL`; transactional `FOR UPDATE` + single `23505` retry; Manager updates strictly owner-only (`403` on cross-user/Admin/unowned overwrites); audited Admin overrides (`authz.document_admin_override`, `authz.document_reclassified`) preserving `userId` provenance; `isSystemWebhook` restricted to webhook/unowned non-Admin docs; `0003` operational grants for `app_user` with verified privilege-restoring rollback script. | `tests/postgres-integration.test.ts` Suite 4 (`NEW-001`), Suite 5 (`Decision 2 (Target A)`), Suite 6 (`Phase E: Migration 0003 & Rollback`); `tests/security.test.ts` (`AUD-004`); `npx drizzle-kit check` |
| **Decision 3 (Target B) — Query Log Privacy (Manager Option 1 & Admin Option B)** | `src/db/queries.ts`, `src/lib/env.ts`, `src/types/app.ts`, `src/app-server.ts`, `src/components/QueryLogsPanel.tsx`, `src/App.tsx`, `tests/postgres-integration.test.ts` | **Manager Option 1:** Managers see only personal `query_logs` (`user_uid = caller.uid`) and receive `403` on break-glass. **Admin Option B:** `GET /api/logs` and `GET /api/overview` return redacted metadata by default; `POST /api/logs/break-glass` (`requirePermission('audit:read')`, justification `>= 10` chars) writes fail-closed `audit.query_logs_break_glass` BEFORE returning unredacted entries. Accurate `requiredRole` floor on cache hits/tools; explicit `userUid: null` on Slack callsites. | `tests/postgres-integration.test.ts` Suite 4 (`NEW-002`) & Suite 5 (`Decision 3 (Target B)`) |
| **Decision 4 (Target C) — GitHub Token Rejection, Allowlist Fail-Closed & Upstream Failure** | `src/lib/env.ts`, `src/lib/connectors.ts`, `src/app-server.ts`, `tests/postgres-integration.test.ts` | Client-supplied `githubToken` removed from `GithubSyncRequestSchema` and rejected (`400`, `.strict()`); `parseAllowedGithubRepos()` fails closed (`503`, `github_allowed_repos_malformed`) on malformed `GITHUB_ALLOWED_REPOS`; `..` validation harmonized across `env.ts` and `connectors.ts`; `fetchGithubRepositoryDocs()` throws `UpstreamConnectorError` (`502`) on upstream GitHub failure in `NODE_ENV=production` with zero synthetic fallback docs. | `tests/postgres-integration.test.ts` Suite 4 (`NEW-004`) & Suite 5 (`Decision 4 (Target C)`) |
| **Decision 5 (Target D) — Simulated Tools Disclosure & Production Kill-Switch** | `src/lib/tools.ts`, `src/lib/ai.ts`, `src/lib/resilience.ts`, `src/app-server.ts`, `tests/postgres-integration.test.ts` | All 4 tools declare `[SIMULATED]` and return `{ simulated: true, simulationNotice }` (`pingOnCallEngineer`: `dispatched: false, simulatedDispatch: true`). `pingOnCallEngineer` disabled in production (`503`, `tool_disabled_in_production`, audited `tool.execution_denied`, omitted from `getActiveToolDeclarations()`). Pre-execution `tool.execution_started` audit event; per-tool `maxPerTurn` & `MAX_TOOL_CALLS_PER_TURN = 2`; `POST /api/tools/execute` rate-limited (`20 req / 60s`). | `tests/postgres-integration.test.ts` Suite 4 (`NEW-003`), Suite 5 (`Decision 5 (Target D)`), Suite 6 (`Phase D: Isolated Gemini Request-Path Prompt Injection & Per-Tool Limits`) |
| **Decision 6 & Target E — Public Assets, RAG Prompt Separation & Markdown Safety (Phase B)** | `docs/audit-archive/aistudio-prompts/*`, removed `public/assets/aistudio/*`, `src/lib/markdown-safety.ts`, `src/components/SafeMarkdown.tsx`, `src/components/{PlaygroundPanel,QueryLogsPanel,SlackSimulatorPanel,SourcesPanel}.tsx`, `src/lib/ai.ts`, `src/app-server.ts`, `eslint.config.mjs`, `tests/postgres-integration.test.ts` | Prompt dumps archived with verified SHA-256 and removed from `public/assets/aistudio/`. Structured JSON prompt separation (`buildGroundedRagPromptPayload`) separates trusted `systemInstruction`, JSON-serialized untrusted retrieval data, and user question; deterministic fallback uses `formatSafeTitleForMarkdown` & `formatUntrustedExcerptForMarkdown`; all 3 React Markdown surfaces (`PlaygroundPanel`, `QueryLogsPanel`, `SlackSimulatorPanel`) share `<SafeMarkdown>` disabling `img`/unsafe URLs (`javascript:`, `data:`, `file:`, `//`), enforced via ESLint `no-restricted-imports`; 2nd Gemini turn omits `tools`; tool/denied turns skip `semantic_cache`; CSP `img-src 'self' data:`; OAuth early `400` strict headers; `/api/*` JSON `404`. | `tests/postgres-integration.test.ts` Suite 5 (`Decision 6 & Target E`) & Suite 6 (`Phase B: RAG & Markdown Safety Across All Surfaces`); `npm run lint`; `npm audit --omit=dev` |

---

## 2. Verification Environment Accuracy & Separation of Test Claims

1. **Embedded Database Engine Used Locally (PGlite — NOT External PostgreSQL 16):**
   - Local integration tests (`npm run test:security`, `npm run test:integration`) execute against `@electric-sql/pglite@0.6.1`, which reports:
     `PostgreSQL 19.0 (PGlite 0.6.1) on wasm32-unknown-emscripten, compiled by emcc ... 6.0.13, 32-bit`.
   - External PostgreSQL 16 with `pgvector` (`pgvector/pgvector:pg16` service container configured in `.github/workflows/ci.yml`) and Cloud SQL IAM proxy connectivity are **NOT RUN** in this local container (no external `postgres`/`psql` server binary is installed on `PATH`).
2. **Live External Gemini API Prompt-Injection Testing (`NOT RUN`):**
   - `GEMINI_API_KEY` is not provisioned in this container. Isolated Gemini SDK request-path tests (verifying JSON prompt payload structure, tool declarations, per-tool `maxPerTurn`, 2nd-turn tool omission, and server-side RBAC/confirmation enforcement when Gemini returns a prompt-injected function call) **ARE EXECUTED** using an injected SDK client mock. Live remote calls to Google's Gemini API are explicitly **NOT RUN**.
3. **Static Analysis vs. Type Checking:**
   - `npm run typecheck` runs `tsc --noEmit` (strict TypeScript typecheck).
   - `npm run lint` runs ESLint (`eslint src tests server.ts` using `eslint.config.mjs`, enforcing `no-eval`, `no-implied-eval`, `no-new-func`, `no-script-url`, and restricting `react-markdown` imports to `SafeMarkdown.tsx`).
4. **Dependency Security Audit (Production vs. Full Tree):**
   - **Production runtime (`npm audit --omit=dev`):** `0 vulnerabilities`.
   - **Full dependency tree (`npm audit`, including `devDependencies`):** **4 moderate severity vulnerabilities** (all tied to dev-only migration CLI tooling, never bundled or executed in production):
     - `esbuild <=0.24.2` — GHSA-67mh-4wv8-2f99 (*esbuild dev server cross-origin request exposure*)
     - Dependency chain: `drizzle-kit@0.31.11` -> `@esbuild-kit/esm-loader` -> `@esbuild-kit/core-utils` -> `esbuild@0.18.20` (4 packages flagged in the chain; `npm audit fix --force` would downgrade `drizzle-kit` to breaking `0.18.1`).
5. **Historical vs. Fresh Results:**
   - Pre-existing root `MISSION_001_6_*.md`, `MISSION_001_7_*.md`, `MISSION_001_8_*.md`, and `audit-output/mission-001-9/*` files are preserved unmodified as historical records and must not be conflated with fresh execution results on `recovery/mission-001-8-hardening`.

---

## 3. Remaining Security Risks & Pre-Production Prerequisites

1. **Single-Organization Boundary (Mission 002 Deferred):** No cross-organization tenant partitioning (`org_id` / RLS). Do not deploy as multi-tenant SaaS.
2. **External PostgreSQL 16 + `pgvector` + Cloud SQL Proxy Verification Required in CI/Staging (`NOT RUN` Locally):** Local integration tests run on PGlite (`PostgreSQL 19.0 WASM`). Genuine PostgreSQL 16 verification (`tests/pg16-real-verification.test.ts` via `npm run test:pg16`) is wired into `.github/workflows/ci.yml` (`pgvector/pgvector:pg16`) and must pass in CI/staging before any production rollout.
3. **Migration `0003` Locking & Duplicate Precondition:** `CREATE UNIQUE INDEX IF NOT EXISTS` in `0003` runs without `CONCURRENTLY`, acquiring a `SHARE` lock on `documents` that blocks concurrent writes while building. Run the preflight duplicate query and consider pre-creating `documents_source_type_url_uidx` with `CONCURRENTLY` before running `drizzle-kit migrate` on large production tables.
4. **Prompt Injection Defense Boundary:** JSON serialization, CommonMark AST Markdown sanitization (`mdast-util-from-markdown` + `mdast-util-to-markdown`), and confirmation-summary escaping are defense-in-depth only; they do not make LLMs immune to prompt injection. Hard authorization depends strictly on server-side `authorizeAndExecuteTool()`, RBAC, confirmation tokens, and CSP.
5. **Simulated Tools & Production Kill-Switch:** Read-only demo tools remain simulated (`simulated: true`); `pingOnCallEngineer` remains disabled (`503`) in production until a genuine tested integration exists.
6. **Node `>=24.12.0` Runtime Alignment & Dev Advisories:** `package.json` declares `"engines": { "node": ">=24.12.0" }` and all CI jobs target `node-version: '24'`, aligning with `@firebase/*` (`>=24.12.0`) and native `node server.ts` type-stripping. Local sandboxes running Node `22.23.5` emit `EBADENGINE` warnings during `npm ci`. Production hosting/containers must run Node `>=24.12.0` (e.g., `node:24-slim`). Four moderate dev-only `esbuild` advisories persist under `drizzle-kit` until upstream updates `@esbuild-kit/core-utils` (production `npm audit --omit=dev` has `0 vulnerabilities`).

---

## 4. Git History & Provenance Record (Mission 001.8.1)

No Git history was rewritten or deleted during Mission 001.8.1.

- **Upstream Base (`origin/main`):** `07167c0` (`chore: update dependencies and configure project`).
- **Original Lost Stage 1–4 Commits (Unrecoverable Locally):**
  - `d96772a`
  - `f73e55f`
  - `0e8da95`
  - `4ebf681`
  - *Cause:* A prior sandbox container recycle stripped the local `.git` object store while preserving working-tree files. Verified via `git cat-file`, `git reflog --all`, and `git fsck --full --unreachable`: all four commit objects are permanently unrecoverable locally, and original per-stage commit provenance cannot be reconstructed.
- **Reconstructed Squashed Baseline:** `830eb04` (`baseline: restore Stage 1-4 recovery tree on recovery/mission-001-8-hardening after container recycle`; `55 files changed, 17,200 insertions(+), 2,414 deletions(-)` vs `07167c0`). Explicitly accepted by human reviewer **for local development only** (does not authorize pushing, merging, or deployment).
- **Mission 001.8 Phase A–E Remediation Commits:**
  - `5964213` — `phase-a: ignore transient host bun.lock and validate committed lockfile policy in repo state`
  - `d6884fa` — `phase-b: harden RAG JSON prompt boundaries, deterministic fallback, and SafeMarkdown across all UI surfaces`
  - `4bdf4f1` — `phase-c: add genuine ESLint linter, separate typecheck, correct PGlite PG 19.0 docs, document dev advisories and 0003 rollback`
  - `02f7449` — `phase-d-e: add regression tests for RAG/Markdown safety, isolated Gemini request path, and migration 0003 rollback privilege restoration`
- **Mission 001.8.1 Blocker Remediation Commits:**
  - `e7dbd09` — `m001.8.1-p1: block connector registration on generic /api/documents and map 23505 duplicates to 409`
  - `a586665` — `m001.8.1-p2: disable process-local L1 semantic cache in production and add two-instance shared-DB invalidation tests`
  - `3b5f49f` — `m001.8.1-p4: switch Markdown sanitization to CommonMark AST, escape confirmation summaries, fix isPlaceholder, and clear all ESLint warnings`
  - `0ffb0e1` — `m001.8.1-p3-p5: declare Node >=24.12.0 engine contract, align CI to Node 24, and add real PostgreSQL 16 verification suite`
  - *(Plus subsequent documentation commit recording provenance and runtime/hosting requirements.)*

---

## 5. Mission 001.8.3 / 001.8.5 / 001.8.6 / 001.8.7 Remediation & Workspace Provenance

### 5.1 Workspace Git Provenance Limitation (CRITICAL)
- In the current workspace environment, the `.git/` metadata directory is **not present** (`UNVERIFIED` Git state).
- Any prior reconstructed snapshot commits (`830eb04`, `b4472f8`, or reported HEADs such as `3955842` / `fb96fc0`) **cannot be verified locally** in this workspace and must **never** be represented as authentic historical commit ancestry when `.git` metadata is missing or reconstructed from a remote baseline.
- Before any push, merge, or release tag, a human engineer must reconcile the on-disk file diff against the verified remote baseline (`origin/main` at `07167c0`) in a clean Git repository and verify commit lineage independently.

### 5.2 Mission 001.8.7 Bounded Remediation Matrix

| Mission 001.8.6 Finding | Remediation Implemented (Mission 001.8.7) | Exact Files Changed | Regression Test Coverage |
|---|---|---|---|
| **F-04 — Transaction-Atomic Cache Invalidation & Required `expectedGeneration`** | Extracted `purgeSemanticCacheInTx(tx)` + post-commit `finalizeSemanticCachePurge()` and moved cache generation increment + L2 `DELETE` **inside the same DB transaction** for all three document mutations (`ingestDocument`, `deleteDocumentById`, `upsertConnectorDocument`). Made `expectedGeneration: number` strictly required on `storeInSemanticCache()` and `createSemanticCacheClient().store()` with fail-closed validation rejecting missing/non-positive/non-integer/stale generations. | `src/db/queries.ts`, `tests/postgres-integration.test.ts` | `M001.8.7 F-04` (PGlite): verifies mid-transaction rollback preserves generation & L2 rows, atomic generation bump on ingest/delete/upsert, and fail-closed rejection of `undefined`/`0`/`-3`/`NaN`/stale `expectedGeneration`. |
| **F-09 — Multi-File GitHub Partial-Failure Accounting** | Preserved explicit per-file atomicity (`syncAtomicity: 'per_file'`) and added consistent failure classification (`authorization_denied`, `document_conflict`, `validation_error`, `upstream_network_error`, `persistence_unavailable`, `embedding_or_processing_error`), structured `partialSync` HTTP response metadata, best-effort `security_audit_logs`, and `PartialFailure`/`Failed` `connector_sync_logs` entries across **both** `POST /api/connectors/github/sync` and `POST /api/webhooks/github` (omitting internal DB IDs from webhook HTTP responses while logging full metadata internally). | `src/app-server.ts`, `tests/postgres-integration.test.ts` | `M001.8.7 F-09` (PGlite): exercises all 5 failure classes (`403`, `409`, `502`, `503`, `500`) on file 2 after file 1 commits across both manual sync and webhook routes. |
| **F-02 — Rate-Limit Resilience & Pre-Auth/Per-UID Partitioning** | Bounded in-memory `memoryBuckets` with expiry sweeping + LRU capacity eviction (`maxMemoryBuckets = 10_000`), added `AbortController` timeouts (`2000ms`) on Upstash `INCR`/`EXPIRE`, surfaced explicit non-distributed fallback headers (`X-RateLimit-Distributed`, `X-RateLimit-Backend`) + structured `ratelimit.upstash_unavailable_fallback` warnings + `RateLimitStatusSnapshot` fields, and layered pre-auth IP shields (`gdrive_files_ip`, `gdrive_import_ip`) before `requireAuthentication` with post-auth per-UID quotas (`gdrive_files`, `gdrive_import`) after `requireAuthentication`. | `src/lib/resilience.ts`, `src/lib/env.ts`, `src/app-server.ts`, `tests/security.test.ts`, `tests/postgres-integration.test.ts` | `M001.8.7 F-02` (unit + PGlite): verifies LRU eviction, expiry sweep, Upstash timeout & HTTP 503 fallback observability, pre-auth IP 429 shield, and shared-NAT per-UID isolation without cross-user starvation. |
| **F-05 — Deterministic Output & Slack Welcome Sanitization** | Added `formatSafeJsonCodeFence()` (dynamic backtick fence length > max internal run + `<untrusted_*>` stripping) and `sanitizeSlackChannelName()` in `src/lib/markdown-safety.ts`; wired `formatSafeJsonCodeFence()` and full-response `sanitizeGeneratedMarkdown()` into the deterministic fallback in `src/lib/ai.ts`; sanitized `channelName` in `buildWelcomeMessage()` (`src/lib/slack.ts`). | `src/lib/markdown-safety.ts`, `src/lib/ai.ts`, `src/lib/slack.ts`, `tests/security.test.ts`, `tests/postgres-integration.test.ts` | `M001.8.7 F-05` (unit + PGlite): verifies dynamic code-fence breakout defense, Slack welcome channel sanitization, and deterministic fallback sanitization across `/api/chat`, `semantic_cache`, `query_logs`, `SafeMarkdown` SSR, and Slack simulator. |
| **F-06 — Google Drive Ownership Defense-in-Depth** | Added post-response filtering in `listGoogleDriveDocuments()` validating file `id`, allowed `mimeType`, `trashed !== true`, and strict `ownedByMe === true` when `requireOwnership` is enabled (rejecting missing/false `ownedByMe`). Tightened `pullGoogleDriveDocumentAsMarkdown()` to fail closed (`403`, `google_id_mismatch`) if `docJson.documentId` is missing, malformed, or mismatched. | `src/lib/connectors.ts`, `tests/postgres-integration.test.ts` | `M001.8.7 F-06` (PGlite): verifies Manager Drive listing strips unowned, missing-`ownedByMe`, trashed, malformed-ID, and unsupported-MIME items; verifies import fails closed when Docs API omits `documentId`. |

### 5.3 Migration `0004` Status & Prerequisites
- **Status:** `drizzle/0004_mission001_8_5_cache_generation.sql` has **NOT** been applied to any shared, staging, or production database during Mission 001.8.5–001.8.7. It is verified locally only against ephemeral in-memory PGlite instances and static `drizzle-kit check`.
- **Prerequisites before applying `0004` to staging/production:**
  1. Separate human approval for database migration execution.
  2. Passing real PostgreSQL 16 + `pgvector` test suite (`npm run test:pg16` with live `PG16_TEST_DATABASE_URL`, including real multi-connection `FOR SHARE` / `UPDATE` concurrency verification).
  3. Captured pre-migration `app_user` privilege snapshot and verified rollback path (`docs/MIGRATION_0004_ROLLBACK.sql`).
  4. Expand-and-contract deployment order: apply `0004` **before** deploying application revisions that require `semantic_cache_generations`.

### 5.4 Dependency Advisories (Unchanged, Dev-Only)
- `npm audit --omit=dev`: **0 vulnerabilities** in production runtime dependencies.
- `npm audit` (full tree): **4 moderate dev-only advisories** (`GHSA-67mh-4wv8-2f99`, `esbuild <=0.24.2`) under `drizzle-kit` -> `@esbuild-kit/esm-loader` -> `@esbuild-kit/core-utils` -> `esbuild`. No unrelated dependency upgrades were performed during Mission 001.8.7.


