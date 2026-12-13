# HIPPOCAMPUS AI — MISSION 001.8
# PHASE 0 — REPOSITORY BASELINE REPORT

**Timestamp:** 2026-11-28 (UTC)  
**Target Repository:** `Uchiha7madara-afk/Hippocampus_AI` (Workspace `/app/applet`)  
**Audit Baseline:** Mission 001.7 Independent Security Audit (`MISSION_001_7_*.md`, preserved unmodified)  
**Pre-Change Verification Policy:** All baseline metrics below were captured prior to any Mission 001.8 source, schema, migration, manifest, or test edits.

---

## 1. Git & Working-Tree Status

| Field | Baseline Observation |
|---|---|
| Git Repository Metadata | `.git` directory is absent in `/app/applet` (`git status` -> `fatal: not a git repository`). Baseline commit SHA and branch name cannot be read locally; SHA-256 digests of baseline files are recorded below for deterministic change tracking. |
| Mission 001.7 Historical Evidence | Preserved intact: `MISSION_001_7_INDEPENDENT_SECURITY_AUDIT_REPORT.md`, `MISSION_001_7_ADVERSARIAL_TEST_MATRIX.md`, `MISSION_001_7_PRODUCTION_ACCEPTANCE_CHECKLIST.md`, `MISSION_001_7_REMEDIATION_BACKLOG.md`. |
| Runtime Versions | Node.js `v22.23.5`, npm `10.9.9`, Bun `1.4.4`, Vite `6.4.6`, PGlite `0.6.1`, Drizzle Kit `0.31.11`, Express `4.21.x`. |

### Baseline SHA-256 Digests
- `drizzle/0000_mission001_security_hardening.sql`: `b96790a53ad00e5a4391e031cde3b91b5804c0ca4aee14eef77eee1466f8b0c1`
- `drizzle/0001_mission001_6_security_remediation.sql`: `4a8d61c2f7807df4c3cf19a2621959806f729e482c06081ad6298ead78979a31`
- `drizzle/meta/_journal.json`: `f82eb53c513d58050e2373591e176c52d4a085f3c4c7d095c2bf9cfb4f03dea0`
- `package.json`: `9cf970ec80b3d19bc4b9d781b2f80c07f5f6ef30e20a7703f44f8a37a8da4d27`
- `bun.lock`: `dd98a7765fc2155ab91867ceb3a59c857e95814a1b04674a4caaf413891bb31e`

---

## 2. Baseline Verification & Test Results

| Check | Command | Exit Code | Baseline Result |
|---|---|---|---|
| Security & PG Integration Suite | `npm run test:security` | `0` | 52 passed, 0 failed, 0 skipped (11 suites) |
| Playwright E2E Suite | `npx playwright test --reporter=list` | `0` | 4 passed, 0 failed (dev server mode) |
| Drizzle Schema Integrity | `npx drizzle-kit check --config=src/db/drizzle.config.ts` | `0` | `Everything's fine` |
| TypeScript Check | `npx tsc --noEmit` | `0` | 0 errors (`"strict": true` NOT enabled; only `"strictNullChecks": true`) |
| Production Bundle Build | `npm run build` | `0` | Succeeded (`dist/index.html`, `dist/assets/index-*.js`, zero source maps) |
| Dependency Audit | `bun audit` | `1` | 1 moderate advisory: `esbuild@0.18.20` (`GHSA-67mh-4wv8-2f99`) via `drizzle-kit` currently in `dependencies` |
| Production Node 22 Boot | `node -e "import('./src/app-server.ts')"` | **`1` (FAIL)** | `ERR_IMPORT_ATTRIBUTE_MISSING` at `src/lib/firebase-admin.ts:3` (`firebase-applet-config.json` import lacks attribute) |

---

## 3. Existing Migration Inventory

1. `drizzle/0000_mission001_security_hardening.sql` (tag: `0000_mission001_security_hardening`) — **Immutable / Never Edit**
2. `drizzle/0001_mission001_6_security_remediation.sql` (tag: `0001_mission001_6_security_remediation`) — **Immutable / Never Edit**
3. Planned Mission 001.8 Migration: `drizzle/0002_mission001_8_security_remediation.sql` (generated/verified with Drizzle metadata snapshots so `drizzle-kit check` passes cleanly).

---

## 4. Additional Pre-Implementation Findings Discovered During Phase 0 Inspection

1. **Secondary Unscoped `query_logs` Read Path in `getOverviewPayload()` (`src/db/queries.ts:1875-1895`, `src/app-server.ts:1827`):** `GET /api/overview` independently queries `query_logs` using only `inArray(queryLogs.requiredRole, allowedTiers)` without `user_uid` ownership scoping. Must be remediated alongside `getRecentQueryLogs()` under **`NEW-002`**.
2. **Top-Level Static `vite` Import in `server.ts:2`:** `import { createServer as createViteServer } from 'vite';` executes unconditionally even in `NODE_ENV=production`. Must be converted to a conditional dynamic `await import('vite')` inside `if (process.env.NODE_ENV !== 'production')` so moving `vite` to `devDependencies` (`NEW-008`) never breaks production startup.
3. **Existing PKCE Implementation Confirmed:** `src/lib/oauth-crypto.ts:108-123` (`generatePkcePair`) and `src/app-server.ts:793, 830-831, 966` already generate and send RFC 7636 PKCE (`S256`) `code_challenge` / `code_verifier` encrypted at rest in `oauth_states.code_verifier_enc`. However, `/auth/github/callback` (`src/app-server.ts:891-925`) still consumes the OAuth state atomically *before* verifying that the signed binding cookie matches `stateRecord.bindingHash` — this ordering will be fixed under **`NEW-009`**.
4. **In-Memory `upsertConnectorDocument` Fallback Consistency:** Even in non-production dev/test fallback, `upsertConnectorDocument` should respect the same `AuthorizationError` semantics and rethrow `AuthorizationError` without falling through to `handlePersistenceFailure()`.

---

## 5. Findings-to-Files Remediation Map

| Finding | Priority | Primary Target Files |
|---|---|---|
| `NEW-001` | P0 | `src/db/queries.ts`, `src/app-server.ts` |
| `NEW-002` | P0 | `src/db/schema.ts`, `src/db/queries.ts`, `src/app-server.ts`, `drizzle/0002_*.sql`, `src/components/QueryLogsPanel.tsx`, `src/types/app.ts` |
| `NEW-003` | P0 | `src/lib/tools.ts` (new centralized tool policy registry), `src/lib/ai.ts`, `src/lib/env.ts`, `src/app-server.ts`, `src/components/PlaygroundPanel.tsx`, `src/App.tsx`, `src/types/app.ts` |
| `NEW-004` | P0 | `src/lib/env.ts`, `src/lib/connectors.ts`, `src/app-server.ts` |
| `NEW-005` | P1 | `drizzle/0002_*.sql`, `docs/SECURITY_PRODUCTION_CONFIG.md` |
| `NEW-006` | P1 | `src/app-server.ts`, `src/db/queries.ts`, `src/middleware/auth.ts` |
| `NEW-007` | P1 | `src/app-server.ts` |
| `NEW-008` | P0/P1 | `src/lib/firebase-admin.ts`, `server.ts`, `package.json`, `bun.lock`, `.github/workflows/ci.yml` |
| `NEW-009` | P2 | `src/lib/env.ts`, `src/lib/oauth-crypto.ts`, `src/db/queries.ts`, `src/app-server.ts` |
| `NEW-010` | P2 | `src/lib/logger.ts`, `src/lib/env.ts` |
| `NEW-011` | P2 | `tsconfig.json`, `src/components/ErrorBoundary.tsx`, `src/components/OnboardingPanel.tsx`, `src/lib/resilience.ts`, `src/app-server.ts`, `docs/SECURITY_PRODUCTION_CONFIG.md` |
