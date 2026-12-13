# Hippocampus AI — Mission 001.8 Recovery File-Level Comparison (`07167c0` vs Local Workspace)

**Base Remote Commit:** `07167c0ec698d1d949916ec560461270bdbcc8f0` (`origin/main`)  
**Recovery Branch:** `recovery/mission-001-8-hardening`  
**Generated:** `2026-12-08 (UTC)`  
**Preservation Policy:** 100% of existing local work was preserved intact when attaching `.git` from `origin/main` at `07167c0`.

---

## 1. Complete File-Level Comparison Summary (30 Modified, 13 Local-Only Added)

| File Path | Status vs `07167c0` | Diff Stat | Recovery Review & Disposition |
|---|---|---|---|
| `src/db/schema.ts` | Modified | `+87 / -?` | **Reviewed & Retained + Hardened (Stage 2):** Keeps `query_logs.user_uid`, `tool_confirmations`; Stage 2 adds composite uniqueness index in `0003`. |
| `src/db/queries.ts` | Modified | `+905 / -?` | **Reviewed & Retained + Hardened (Stage 2):** Keeps transactional `upsertConnectorDocument`, `buildQueryLogAccessCondition`, `tool_confirmations`; Stage 2 enforces owner-only Manager updates, audited Admin overrides, `isSystemWebhook` checks, and Admin redacted-by-default + break-glass query logs. |
| `src/db/index.ts` | Modified | `+9` | **Reviewed & Retained:** Structured idle pool error redaction (`sanitizeStringForLogs`). |
| `src/app-server.ts` | Modified | `+581 / -?` | **Reviewed & Retained + Hardened (Stages 2–3):** Keeps RBAC, nonce CSP, tool route, allowlist wiring; Stages 2–3 add break-glass route, remove client `githubToken`, fix `requiredRole` on cache/tool hits, add tool rate limiter, tighten CSP `img-src`, and add API 404 JSON catch-all. |
| `src/lib/tools.ts` | Added (Local) | New file | **Reviewed & Retained + Hardened (Stage 3):** Keeps `TOOL_POLICY_REGISTRY` & confirmation flow; Stage 3 adds explicit `simulated: true` disclosure, disables `pingOnCallEngineer` in production, enforces `maxPerTurn`, and adds pre-execution audit intent. |
| `src/lib/ai.ts` | Modified | `502` lines | **Reviewed & Retained + Hardened (Stage 3):** Keeps `<untrusted_knowledge_chunk>` framing; Stage 3 escapes `chunk.documentTitle`, removes `tools` from 2nd synthesis turn, enforces per-tool `maxPerTurn`. |
| `src/lib/connectors.ts` | Modified | `+262` | **Reviewed & Retained + Hardened (Stage 3):** Keeps path/host validation & `redirect: 'error'`; Stage 3 removes production synthetic fallback (`UpstreamConnectorError`) and harmonizes `..` validation. |
| `src/lib/env.ts` | Modified | `+193` | **Reviewed & Retained + Hardened (Stage 3):** Keeps `authorizeGithubRepoSync`, `SafeHttpUrlSchema`, `assertSafeProductionConfig`; Stage 3 removes `githubToken` from `GithubSyncRequestSchema` and rejects malformed `GITHUB_ALLOWED_REPOS` entries. |
| `src/lib/google-scopes.ts` | Added (Local) | New file | **Reviewed & Retained:** Decouples server from browser `firebase.ts` for Node 22 boot. |
| `src/lib/firebase-admin.ts` | Modified | `+17` | **Reviewed & Retained:** Uses `fs.readFileSync` instead of bare JSON import for Node 22 ESM compatibility. |
| `src/lib/firebase.ts` | Modified | `+6` | **Reviewed & Retained:** Imports `GOOGLE_WORKSPACE_SCOPES` from `google-scopes.ts`. |
| `src/lib/logger.ts` | Modified | `+29` | **Reviewed & Retained:** Credentialed URI and nested array redaction. |
| `src/lib/oauth-crypto.ts` | Modified | `+143` | **Reviewed & Retained:** Dual-key rotation ring & `TokenDecryptionError`. |
| `src/lib/resilience.ts` | Modified | `97` lines | **Reviewed & Retained + Hardened (Stage 3):** Adds `tools` rate-limit scope alongside `client_error`. |
| `server.ts` | Modified | `+2` | **Reviewed & Retained + Hardened (Stage 3):** Dynamic `import('vite')` in non-prod; Stage 3 ensures unmatched `/api/*` never falls through to SPA HTML. |
| `drizzle/0002_mission001_8_security_remediation.sql` | Added (Local) | New file | **Reviewed & Retained (Unmodified):** Preserved intact; additive hardening placed in `drizzle/0003_mission001_8_approved_hardening.sql`. |
| `drizzle/meta/0002_snapshot.json` & `_journal.json` | Added / Modified | `+7` | **Reviewed & Retained:** Validated by `drizzle-kit check`. |
| `package.json` & `package-lock.json` | Modified / Added | `+16` | **Reviewed & Hardened (Stage 1):** Dev packages moved to `devDependencies`; Stage 1 adds patched overrides (`websocket-driver`, `ws`, `fast-xml-parser`) and standardizes on npm + `package-lock.json`. |
| `bun.lock` | Modified | `+14` | **Superseded (Stage 1):** Removed from root in favor of single npm + `package-lock.json` lockfile strategy (preserved permanently in Git commit `07167c0`). |
| `.github/workflows/ci.yml` | Modified | `+46` | **Reviewed & Hardened (Stage 1):** Uses `npm ci`, `npm audit --omit=dev --audit-level=moderate`, `drizzle-kit migrate`, Node 22 smoke test. |
| `tsconfig.json` | Modified | `+2` | **Reviewed & Retained:** `"strict": true`. |
| `.env.example` & `docs/SECURITY_PRODUCTION_CONFIG.md` | Modified | `+7` / `+69` | **Reviewed & Retained + Updated (Stage 4):** Aligned with approved policies and accurate env var names. |
| `src/App.tsx`, `src/types/app.ts`, `src/components/{ErrorBoundary,OnboardingPanel,PlaygroundPanel,QueryLogsPanel,SourcesPanel}.tsx` | Modified | Various | **Reviewed & Retained + Hardened (Stages 2–3):** Authenticated telemetry, tool confirmation UI, redacted query-log display + break-glass UX, safe Markdown rendering (`disallowedElements={['img']}`), no `file://` auto-fill. |
| `tests/postgres-integration.test.ts`, `tests/security.test.ts` | Modified | `+1164` / `+59` | **Reviewed & Retained + Expanded (Stage 4):** Keeps all 62 existing security tests + adds regression tests for every approved Decision (1–6). |
| `benchmarks/ablation_table.csv`, `benchmarks/results.json` | Modified | `+24` / `+86` | **Reviewed & Retained.** |
| `public/assets/aistudio/Paste_November_28__2026_-_8_34AM_d671251c` & `Paste_November_28__2026_-_9_34AM_2fbc7a60` | Shared / Added | 29.7 KB / 30.9 KB | **Archived & Removed from Public Assets (Stage 1):** Preserved in `docs/audit-archive/aistudio-prompts/` and removed from `public/assets/aistudio/` so Vite never exposes them in `dist/`. |
| `MISSION_001_8_*.md` (7 files) & `audit-output/mission-001-9/*` (5 files) | Added (Local) | Audit reports | **Preserved Unmodified.** |
