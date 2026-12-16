# Hippocampus AI — Live Readiness & Pitch-to-Production Test Report

**Audit Date:** 2026-12-16  
**Runtime:** Node `v22.24.0` (native TypeScript execution) · npm `10.9.9` · Vite `6.4.6`  
**Package:** `hippocampus-ai@1.0.0`

---

## 1. Executive Verdict

| Readiness Gate | Verdict | Evidence Summary |
| :--- | :--- | :--- |
| **Local / Container Pitch Demo & Pitch Alignment** | **GO** | `typecheck`, `lint`, `vite build`, deterministic `test:security` (**88 pass / 0 fail / 1 skip**), live `Phase D` Gemini security test (**1 pass**), `benchmark` (`100.0%` Recall@5, `0.917` MRR@5, `0.0%` OOD FP, `0.0%` RBAC leak), Playwright E2E (**4/4 passed**), and production `node server.ts` HTTP boot (`/api/health` 200, `/` 200) all pass against updated code. |
| **Public Cutover at `https://hippocampus-ai-lemon.vercel.app/`** | **NO-GO (Static Preview Only)** | `GET /` returns `200` serving stale bundle `/assets/index-Ds0850Ab.js` (still showing `$79`, `$290`, `SOC 2`, `Okta SSO`, `Veloce Financial`), and `GET /api/health` returns `404`. Static Vercel hosting does **not** run the Express + PostgreSQL 16 backend; container deployment to Cloud Run (or Railway/Render) + Cloud SQL Postgres 16 is required. |
| **Real PostgreSQL 16 (`pgvector`) Verification in This Container** | **NOT RUN (Skipped)** | `npm run test:pg16` skipped (`exit 0`, `1 skipped`) because `PG16_TEST_DATABASE_URL` is not provisioned in this workspace; PostgreSQL integration tests inside `test:security` verified against PGlite (`PG 19 WASM`). |

---

## 2. Full 8-Check Verification Matrix

| # | Check | Command | Exit Code | Counts / Result | Key Empirical Evidence |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **1** | TypeScript strict check | `npm run typecheck` | `0` | **PASS** (`0` errors) | Full strict `tsc --noEmit` across `src/`, `tests/`, `server.ts`, `benchmarks/`. |
| **2** | Static linter | `npm run lint` | `0` | **PASS** (`0` errors, `0` warnings) | ESLint flat config over `src`, `tests`, `server.ts`. |
| **3** | Production build & bundle hygiene | `npm run build` + `dist/` scan | `0` | **PASS** | `dist/index.html` (`1.61 kB`), `dist/assets/index-Cbwit9cc.css` (`44.30 kB`), `dist/assets/index-B113dwFb.js` (`1,036.59 kB`). Verified `₹4,999`, `₹14,999`, `100.0%`, `0.917` present; `LandingView` copy `$79`, `$290`, `SOC 2`, `Veloce Financial`, `Priya Nair` absent. No `dist/assets/aistudio/`, no `public/`, no `GEMINI_API_KEY`, no system prompt leakage (`AIzaSy...` present only as public Firebase Web SDK `apiKey`). |
| **4** | Adversarial security & PGlite suite | `env -u GEMINI_API_KEY npm run test:security` + targeted `Phase D` with `GEMINI_API_KEY` | `0` | **88 pass / 0 fail / 1 skip** (deterministic CI mode) + **1 pass** (`Phase D` live Gemini) | Covers Mission 001 through 001.9 RBAC, OAuth crypto, Google Drive & GitHub checks, Slack HMAC + live `chat.postMessage` + `bot_id` suppression, configurable Gemini models. *(Note: running full `test:security` without unsetting `GEMINI_API_KEY` causes multiple suites without mocked `ragAiClient` to issue live `gemini-3.8-flash` calls, exceeding 6 minutes and occasionally hitting upstream `503` high-demand responses.)* |
| **5** | Genuine PostgreSQL 16 verification | `npm run test:pg16` | `0` | **0 pass / 0 fail / 1 skipped** (`NOT RUN`) | Skipped cleanly because `PG16_TEST_DATABASE_URL` is unset in this sandbox. Must run against a real PostgreSQL 16 + `pgvector` instance in CI or pre-release staging. |
| **6** | RAG & RBAC ablation benchmark | `env -u GEMINI_API_KEY npm run benchmark` | `0` | **PASS** (`52` docs, `50` queries) | `hybrid_rrf @ 512/100`: **100.0% Recall@5** (Exact `100%`, Conceptual `100%`), **0.917 MRR@5**, **0.0% OOD hallucination** (`tau_conf = 0.26`), **0.0% RBAC leakage**, `p50 = 30.27–30.81 ms` / `p95 = 33.58–39.93 ms` retrieval, `1.09–1.10 s` E2E synthesis. |
| **7** | E2E Playwright, Rendered UI, Prod Boot & API Smoke | `npx playwright test` + Chromium DOM audit + `NODE_ENV=production PORT=3099 K_SERVICE=hippocampus-test node server.ts` + HTTP API smoke + Vercel `curl` | `0` | **PASS** (Local dev & prod server) / **NO-GO** (Vercel) | **Playwright (`npx playwright test`):** `4 passed (2.5s)`. **Rendered DOM (`localhost:3000/`):** `₹4,999`, `₹14,999`, `Early Access / Design-Partner Pilot Program`, `100.0%`, `0.917` rendered; `$79`, `$290`, `SOC 2`, `Okta`, `Veloce Financial`, `Priya Nair` absent. **Prod Boot (`node server.ts`):** `/api/health` -> `200`, `/` -> `200`. **HTTP API Smoke (`createApp`):** unauth `/api/chat` -> `401`; Engineer ingesting Admin doc -> `403`; Engineer querying Admin secret -> `0` Admin chunks returned (`engRbacLeakDetected: false`); in-domain PgBouncer query -> `200` (`confidence: 96`, `[Source: ...]`); Slack bad HMAC -> `401`, `url_verification` -> `200`. |
| **8** | Workspace & secret hygiene audit | `git status` + `.env.example` vs `src/lib/env.ts` parity check | `0` (audit) | **PASS** (Clean disk) / **NO `.git`** | `.git` directory is absent in this workspace (`fatal: not a git repository: .git`); per operational rules Git was not initialized. No `.env` file present on disk; all 31 env keys referenced in `src/lib/env.ts` (excluding Cloud Run `K_SERVICE`) are documented in `.env.example`. |

---

## 3. Live `GEMINI_API_KEY` Smoke Test Findings

Executed directly against the Google GenAI SDK (`@google/genai@1.0.0`, live `GEMINI_API_KEY`) using `src/lib/ai.ts`, `rankCandidateChunks(..., { enforceConfidenceGate: true, tauConf: 0.26 })`, and `benchmarks/eval_dataset.json`:

1. **Embedding (`gemini-embedding-2`):**
   - `"How should we configure PgBouncer in Cloud Run with PostgreSQL?"` -> **200 OK**, `128` L2-normalized dimensions in `405 ms`.
2. **In-Domain Grounded Synthesis (`gemini-3.8-flash`):**
   - Retrieved `4` Engineer-admissible chunks; synthesized grounded Cloud Run + PgBouncer transaction pooling guidance (`confidence: 95`, `promptTokens: 1527`, `completionTokens: 565`, `totalTokens: 2533`, explicit `[Source: ...]` citations present, **no 404**).
   - *Observed upstream reliability caveat:* Live `gemini-3.8-flash` latency reached `77,925 ms` on one request and returned `503 UNAVAILABLE` (`high demand`) on the immediately following probe (where deterministic `grounded-local` / `agentic-local` synthesis activated cleanly). `GEMINI_CHAT_MODEL` and `GEMINI_EMBEDDING_MODEL` are now runtime-configurable in `src/lib/env.ts` without code changes.
3. **Out-of-Domain Abstention Gate (`τ_conf = 0.26`):**
   - Clean OOD query (`"What is the best recipe for sourdough pizza dough fermentation?"`): `gemini-embedding-2` embedded in `442 ms`; `rankCandidateChunks(..., { enforceConfidenceGate: true, tauConf: 0.26 })` gated out all chunks (`retrievedChunks: 0`); `synthesizeRagAnswer` abstained cleanly before any LLM call (`sources: []`, `confidence: 0`, `totalTokens: 0`).
   - *Engineering observations documented without side-effect refactoring:*
     1. In `src/lib/ai.ts`, queries containing hyphenated `[A-Z]{2,6}-\d{2,5}` tokens (e.g., `ERC-20`) match the implicit `fetchJiraTicket` fallback regex even when `0` RAG chunks pass `τ_conf`.
     2. In `src/db/queries.ts:2130`, live `searchKnowledgeChunks()` passes `enforceConfidenceGate: false` while `benchmarks/run_ablation.ts` enables `enforceConfidenceGate: true`. Live `/api/chat` therefore relies on LLM grounding rather than hard pre-synthesis vector gating unless `enforceConfidenceGate: true` is intentionally enabled for `/api/chat`.

---

## 4. Live Slack Bot Delivery Verification

- **Outbound Client (`src/lib/slack.ts`):** Added `formatSlackMrkdwn()` (preserves fenced/inline code blocks and `[Source: ...]` citations while converting Markdown headings, bold, and `https://` links to Slack `mrkdwn`) and `postSlackReply()` targeting `https://slack.com/api/chat.postMessage` (strict HTTPS host check, `Bearer` auth, `redirect: 'error'`, `8000 ms` timeout, `{ ok: true }` check, sanitized Pino logs without token leakage).
- **Webhook Integration (`src/app-server.ts`):** Preserves strict HMAC-SHA256 verification (`401` fail-closed), PostgreSQL `event_id` deduplication, async 200 ACK, and least-privilege `slackRole: 'Engineer'`. Ignores `event.bot_id` (`slack.bot_message_ignored`) to prevent bot reply loops; delivers in-thread replies (`thread_ts || ts`) when `SLACK_BOT_TOKEN` is set and falls back to `query_logs` persistence when unset.
- **Test Status:** Verified via unit & mocked `fetch` end-to-end tests (`tests/security.test.ts`). Live delivery to a real Slack workspace remains to be tested once `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, and a public HTTPS Request URL are configured.

---

## 5. Pitch-to-Production File Change Summary

| File | Summary of Changes |
| :--- | :--- |
| `src/components/LandingView.tsx` | Replaced USD pricing with INR early-access tiers (`Starter ₹4,999`, `Growth ₹14,999`, `Enterprise Custom` + footnote); stripped unverified claims (`SOC 2 Type II`, `Okta SSO`, `SAML 2.0`, `Veloce Financial` / `Priya Nair`, `< 1.2s`, `96.4%`, `"Measured across production engineering workspaces"`); highlighted empirical `benchmarks/results.json` metrics and `Early Access / Design-Partner Pilot Program`. |
| `package.json` | Set `"name": "hippocampus-ai"`, `"version": "1.0.0"`, `"engines": { "node": ">=22.18.0" }`. |
| `docs/research/HIPPOCAMPUS_RESEARCH_REPORT.md` | Corrected framework reference from `Next.js/React` to `React 19 / Vite 6, Express 4 / TypeScript`. |
| `README.md` | Updated architecture stack, added live Slack `chat.postMessage` behavior, documented governed/simulated tool adapters (`pingOnCallEngineer` hard-disabled in prod), and added single-org v1 vs. planned Mission 002 multi-tenant deployment boundary. |
| `src/lib/env.ts` & `.env.example` | Added `GEMINI_CHAT_MODEL`, `GEMINI_EMBEDDING_MODEL` (+ `getGeminiChatModel()` / `getGeminiEmbeddingModel()`), `SLACK_BOT_TOKEN`, and `DATABASE_URL` documentation parity. |
| `src/lib/ai.ts` | Wired `getGeminiChatModel()` (`gemini-3.8-flash`) and `getGeminiEmbeddingModel()` (`gemini-embedding-2`) instead of hardcoded constants. |
| `src/lib/slack.ts` & `src/app-server.ts` | Implemented `formatSlackMrkdwn()`, `postSlackReply()`, `slackFetcher` test injection, `bot_id` loop suppression, and in-thread live Slack reply delivery. |
| `Dockerfile` & `.dockerignore` | Added hardened multi-stage Node 24-slim container build (`npm ci`, `npm run build`, non-root user, `NODE_ENV=production`, `node server.ts`). |
| `docs/LIVE_DEPLOYMENT_CHECKLIST.md` | Created step-by-step Cloud SQL Postgres 16 + migrations (`0000`–`0004`) + Secret Manager + Cloud Run + Slack & Vercel cutover guide. |
| `tests/security.test.ts` | Added regression coverage for configurable Gemini models, Slack `mrkdwn` formatting, `postSlackReply()`, in-thread `/api/slack/events` delivery, and `bot_id` loop prevention. |

---

## 6. Remaining Manual Actions Before Public Cutover

1. **Provision PostgreSQL 16 + `pgvector` & Run Migrations:** Provision Cloud SQL Postgres 16 (`pgvector`), run ordered Drizzle migrations `drizzle/0000` through `0004`, create least-privilege `app_user`, and run `npm run test:pg16` with `PG16_TEST_DATABASE_URL` set.
2. **Deploy Full-Stack Container (`Dockerfile`) Instead of Static Vercel:** Deploy to Cloud Run (or Railway/Render) using the new `Dockerfile` so both the React SPA and Express API routes (`/api/health`, `/api/chat`, `/api/slack/events`) run on the same origin. Point `hippocampus-ai-lemon.vercel.app` DNS or deprecate the static Vercel preview.
3. **Configure Production Secrets & Allowed Origins:** Set `NODE_ENV=production`, `APP_URL`, `ALLOWED_ORIGINS`, `TRUST_PROXY_HOPS=1`, `FIREBASE_PROJECT_ID`, `GEMINI_API_KEY`, `GEMINI_CHAT_MODEL` / `GEMINI_EMBEDDING_MODEL`, `SQL_*` / `DATABASE_URL`, `CONNECTOR_TOKEN_ENCRYPTION_KEY`, `OAUTH_STATE_COOKIE_SECRET`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_ALLOWED_REPOS`, `SLACK_SIGNING_SECRET`, and `SLACK_BOT_TOKEN` (never set `HIPPOCAMPUS_ALLOW_IN_MEMORY_FALLBACK=true`).
4. **Configure Live Slack App Integration:** In Slack API settings, enable **Event Subscriptions** pointing to `https://<your-domain>/api/slack/events` (`app_mention`, `member_joined_channel`), add Bot Token Scopes (`app_mentions:read`, `chat:write`, `channels:read`), install to workspace, and run a live `@Hippocampus` mention in a staging channel.
