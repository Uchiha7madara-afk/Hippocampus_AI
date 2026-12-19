# Hippocampus AI

**RBAC-hardened Hybrid RAG enterprise onboarding mentor for Slack.**  
Indexes engineering runbooks, architecture docs, and pinned Slack resolutions into PostgreSQL (`pgvector` + Okapi BM25) to answer new-hire questions with verifiable source attribution and zero cross-tier leakage.

[![Live Demo](https://img.shields.io/badge/Live_Demo-Render-46E3B7?style=for-the-badge&logo=render&logoColor=000)](https://hippocampus-ai-ayb1.onrender.com)
[![Health Check](https://img.shields.io/badge/API_Health-Live-22c55e?style=for-the-badge)](https://hippocampus-ai-ayb1.onrender.com/api/health)
[![Security Suite](https://img.shields.io/badge/Security_Tests-88%20Pass%20%2F%200%20Fail-0ea5e9?style=for-the-badge)](#security--access-control)
[![Recall@5](https://img.shields.io/badge/Recall%405-100.0%25-6366f1?style=for-the-badge)](#retrieval-benchmarks)
[![MRR@5](https://img.shields.io/badge/MRR%405-0.917-8b5cf6?style=for-the-badge)](#retrieval-benchmarks)

---

## Why Hippocampus AI?

Senior engineers lose hours every week answering repeat onboarding questions already buried across Markdown runbooks, Notion docs, and Slack threads. Standard RAG bots either hallucinate on out-of-domain questions or leak Manager/Admin documentation to junior hires.

Hippocampus AI solves this with:
- **Pre-Retrieval 3-Tier RBAC + PostgreSQL RLS:** Access control (`Engineer`, `Manager`, `Admin`) is enforced *before* vector/BM25 retrieval—unauthorized chunks never reach the LLM context window.
- **4-Mode Hybrid Retrieval (Dense + BM25 RRF):** Combines semantic embeddings (`gemini-embedding-2`) with exact lexical matching (Okapi BM25) via Reciprocal Rank Fusion so exact error codes (e.g. `ERR_SAML_SIGNATURE_SKEW`) and conceptual queries both hit rank 1.
- **Calibrated Abstention Gate ($\tau_{\text{conf}} = 0.26$):** Refuses out-of-domain queries instead of fabricating answers.

---

## Live Demo

- **Production App:** [https://hippocampus-ai-ayb1.onrender.com](https://hippocampus-ai-ayb1.onrender.com)
- **Health Endpoint:** [https://hippocampus-ai-ayb1.onrender.com/api/health](https://hippocampus-ai-ayb1.onrender.com/api/health)

> *Note: Hosted on Render's free tier; the first request after inactivity may take ~45 seconds to cold-start.*

---

## Retrieval Benchmarks

Evaluated across a 52-document enterprise engineering corpus (`npm run benchmark`):

| Metric | Score | Notes |
|---|---|---|
| **Recall@5** | **100.0%** | 4-mode Hybrid RRF (pgvector + Okapi BM25) |
| **MRR@5** | **0.917** | Exact error codes + conceptual onboarding queries |
| **RBAC Leakage Rate** | **0.0%** | Enforced pre-retrieval + PostgreSQL RLS |
| **OOD Abstention Gate** | **$\tau_{\text{conf}} = 0.26$** | Rejects out-of-domain queries cleanly |
| **Security Regression Suite** | **88 pass / 0 fail** | Auth, RBAC, HMAC webhooks, headers, env validation |

---

## System Architecture

```text
React 19 + Vite 6 (7-Panel Knowledge Console)
        │  HTTPS + Firebase ID Token
        ▼
Node.js 24 + Express 4 (Zod Env Guard · CSP/HSTS · Rate Limiting · HMAC Webhooks)
        │
        ├──► Pre-Retrieval RBAC Filter (Engineer | Manager | Admin)
        ├──► PostgreSQL 16 + pgvector + Okapi BM25 (Supabase + Drizzle ORM + RLS)
        └──► Reciprocal Rank Fusion (RRF) ─► Confidence Gate ─► Gemini API (Cited Response)
```

### Workspace Modules (7 Panels)
1. **Dashboard** — Live corpus metrics, sync health, and recent query activity.
2. **RAG Playground** — Interactive query tester with one-click error-code, conceptual, and out-of-domain probes.
3. **Onboarding Tracks** — Structured Day 1, Week 1, and Month 1 cohort progression.
4. **Knowledge Sources** — Document ingestion and 3-tier RBAC visibility controls.
5. **Connectors** — GitHub webhook sync and incremental Google Drive OAuth integration.
6. **Slack Simulator** — HMAC-verified Slack Events API testing console.
7. **Query Logs** — Full retrieval trace and citation audit log.

---

## Security & Access Control

- **Fail-Closed Startup Validation:** Strict Zod runtime validation (`src/lib/env.ts`) blocks production boot if required HTTPS origins or secrets are missing.
- **Database-Level Isolation:** PostgreSQL Row-Level Security (RLS) paired with pre-retrieval RBAC filtering.
- **Hardened HTTP Surface:** Strict CSP, HSTS, `X-Frame-Options: DENY`, safe error handling (zero stack-trace leakage), and HMAC signature verification for Slack & GitHub webhooks.
- **Idempotent Seeding:** Fresh databases automatically seed 7 role-tiered runbooks and onboarding tracks on first boot without overwriting existing data.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, Vite 6, TypeScript, Tailwind CSS |
| **Backend** | Node.js 24, Express 4, Zod |
| **Database & Search** | PostgreSQL 16, `pgvector`, Okapi BM25, Drizzle ORM, Supabase |
| **AI & Auth** | Google Gemini APIs, Firebase Authentication |
| **DevOps & QA** | Docker (multi-stage non-root build), Render, GitHub Actions, Playwright E2E |

---

## Local Setup

```bash
# 1. Clone & install
git clone [https://github.com/Uchiha7madara-afk/Hippocampus_AI.git](https://github.com/Uchiha7madara-afk/Hippocampus_AI.git)
cd Hippocampus_AI
npm ci

# 2. Configure environment
cp .env.example .env
# Fill in DATABASE_URL (PostgreSQL 16 + pgvector), GEMINI_API_KEY, and Firebase config

# 3. Run migrations & start dev server
npm run db:migrate
npm run dev
```

### Verification Commands

```bash
npm run typecheck
npm run lint
npm run build
env -u GEMINI_API_KEY npm run test:security
npx playwright test
```
