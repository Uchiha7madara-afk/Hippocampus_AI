# HIPPOCAMPUS AI — MISSION 001.8
# REMAINING RISKS, LIMITATIONS & INFRASTRUCTURE BLOCKERS

**Date Recorded:** 2026-11-28 (UTC)  
**Disclosure Policy:** Every unresolved, partially constrained, dev-only, or infrastructure-blocked item is transparently documented below. No live-infrastructure control is claimed as verified.

---

## 1. Infrastructure-Blocked Controls (Cannot Be Verified Locally — Required Before Production Cutover)

| Risk ID | Area | Description | Required Action Before Production Approval |
|---|---|---|---|
| **INFRA-001** | PostgreSQL Non-Owner Runtime Role (`NEW-005`) | Local verification proved `SET LOCAL ROLE app_user` against PostgreSQL 16 (`PGlite`), but production Cloud SQL / RDS role creation, ownership separation (`migration_owner` vs `app_user`), and `NOSUPERUSER` / `NOBYPASSRLS` enforcement cannot be inspected locally. | Provision `migration_owner` and non-owner `app_user` in staging/production; configure `DATABASE_URL` exclusively with `app_user` credentials; verify `42501` rejection on `UPDATE`/`DELETE`/`TRUNCATE` in staging. |
| **INFRA-002** | Staging Migration Cutover & Backup Verification (`NEW-002`, `NEW-003`, `NEW-005`) | Ordered migrations `0000` -> `0001` -> `0002` passed on fresh and populated local PostgreSQL 16 instances, but have not been run against a live staging snapshot of production data. | Take verified staging backup/snapshot; execute `npx drizzle-kit migrate --config=src/db/drizzle.config.ts` as `migration_owner`; validate row preservation and indexes. |
| **INFRA-003** | Production Secret Management & Rotation Dry-Run (`NEW-009`) | Fail-fast config validation and dual-key rotation ring (`*_PREVIOUS`) are verified in tests, but live secret generation, Secret Manager IAM scoping, and a live rotation rehearsal have not been executed. | Provision high-entropy secrets in Secret Manager (`CONNECTOR_TOKEN_ENCRYPTION_KEY`, `OAUTH_STATE_COOKIE_SECRET`, `GITHUB_WEBHOOK_SECRET`, `SLACK_SIGNING_SECRET`, `GITHUB_ALLOWED_REPOS`) and rehearse zero-downtime key rotation in staging. |
| **INFRA-004** | Reverse Proxy, TLS Termination, WAF & Distributed Rate Limiting (`NEW-007`, `NEW-011`) | Application emits HSTS, CSP, `X-Frame-Options: DENY`, and enforces per-instance sliding-window rate limits, but live TLS termination, `TRUSTED_PROXY_HOPS` alignment, edge WAF/DDoS protection, and centralized log shipping require staging/prod infrastructure verification. | Validate `TRUSTED_PROXY_HOPS` behind production load balancer; confirm edge HTTPS redirection + HSTS; enable centralized immutable log retention; evaluate Redis-backed rate limiting if horizontally scaling beyond one instance. |
| **INFRA-005** | Remote CI Pipeline Execution (`NEW-008`) | `.github/workflows/ci.yml` was updated and every step was verified locally, but remote GitHub Actions execution against the GitHub repository awaits commit/push. | Push changes to a branch and verify all GitHub Actions jobs (`tsc`, `npm audit --omit=dev`, `drizzle-kit migrate`, `test:security`, `build`, Node 22 smoke test) pass green. |

---

## 2. Residual Application & Tooling Risks (Accepted / Tracked)

| Risk ID | Severity | Area | Description & Mitigation Status |
|---|---|---|---|
| **RES-001** | Low (Dev-Only) | Dev Dependency Advisory (`drizzle-kit` -> `esbuild`) | `npm audit --omit=dev --audit-level=moderate` reports **0 production vulnerabilities**. Full `npm audit` (including `devDependencies`) still reports 4 moderate advisories inside `drizzle-kit`'s transitive `@esbuild-kit/*` -> `esbuild` dev tooling chain. Never installed in production; monitor `drizzle-kit` upstream releases to upgrade cleanly when available. |
| **RES-002** | Low | SPA `style-src 'unsafe-inline'` (`NEW-007`) | Production SPA HTML CSP uses `script-src 'self' https://apis.google.com https://accounts.google.com` (zero `'unsafe-inline'` for scripts) and `frame-ancestors 'none'`, while retaining `'unsafe-inline'` on `style-src` for Tailwind/Vite runtime style attributes. API responses use `default-src 'none'` and `/auth/github/callback` uses strict per-response nonce CSP for both `script-src` and `style-src`. |
| **RES-003** | Low | Single-Instance In-Memory Sliding-Window Rate Limiter | `src/lib/resilience.ts` enforces sliding-window rate limits per process instance. Adequate for single-instance deployment; horizontal multi-replica scaling should migrate rate-limit counters to shared Redis/PostgreSQL or edge WAF rate limiting. |
| **RES-004** | Low | Legacy Pre-`0002` `query_logs` Rows (`user_uid IS NULL`) | Pre-existing `query_logs` rows prior to migration `0002` have `user_uid = NULL` and are strictly visible only to `Admin` actors (hidden from `Engineer`/`Manager`). This is intentional fail-closed behavior to prevent misattribution. |
| **RES-005** | Operational | Local Workspace `.git` Metadata Absent | The `/app/applet` container workspace does not include `.git`, so starting/final commit SHAs could not be read locally (tracked via SHA-256 checksums instead). Record commit SHAs when committing to `Uchiha7madara-afk/Hippocampus_AI`. |
| **RES-006** | Scope Boundary | Single-Organization Deployment Constraint (Mission 002 Prohibited) | Hippocampus AI remains strictly **single-organization**. Multi-tenant SaaS deployment (`tenant_id` isolation, PostgreSQL RLS, cross-org IAM) is **strictly prohibited** until Mission 001.9 independent audit passes, staging acceptance completes, and Mission 002 is engineered and independently audited. |
