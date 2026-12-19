# Security Policy

## Supported Versions

| Version / Branch | Supported |
| :--- | :---: |
| `main` (v1.0.x production baseline) | Yes |
| Older snapshots / unmaintained branches | No |

## Reporting a Vulnerability

If you discover a security vulnerability in **Hippocampus AI**, please report it privately rather than opening a public GitHub issue.

- **Security Contact:** Aniket Kumar Choudhary (`aniketkumarchoudhary629@gmail.com`)
- **Subject Line:** `[SECURITY] Hippocampus AI — <short summary>`
- **What to Include:** Affected endpoint/file, reproduction steps or proof of concept, potential impact, and any suggested remediation.

We aim to acknowledge reports within **48 hours** and provide an initial assessment or remediation timeline within **5 business days**. Please allow reasonable time for a fix and verification before any public disclosure.

## Production Security Controls Summary

Hippocampus AI is designed for **single-organization deployments** with defense-in-depth controls enforced across the API, retrieval pipeline, database, and UI:

- **Authentication & Pre-Retrieval RBAC:** Protected workspace APIs verify Firebase ID tokens server-side and resolve user roles authoritatively from PostgreSQL (`Engineer < Manager < Admin`). Document chunks and query logs are filtered by tier prior to retrieval, scoring, or synthesis; client-supplied role headers are rejected.
- **Incremental Google OAuth Separation:** Basic Google Sign-In requests identity only. Restricted Google Workspace Drive/Docs read-only scopes (`drive.readonly`, `documents.readonly`) are requested incrementally only when a user explicitly connects the Google Drive connector.
- **Secrets & OAuth Token Protection:** OAuth tokens are encrypted at rest with dual-key encryption (`src/lib/oauth-crypto.ts`), and server-side API keys/secrets are validated via Zod with fail-closed checks when `NODE_ENV=production` (`src/lib/env.ts`). Production connectors fail closed rather than falling back to synthetic documents (`src/lib/connectors.ts`).
- **Webhook Verification & Replay Defense:** Incoming Slack (`POST /api/slack/events`) and GitHub (`POST /api/webhooks/github`) webhooks require HMAC-SHA256 signature verification using `crypto.timingSafeEqual` and PostgreSQL-backed event deduplication.
- **Semantic Cache Isolation:** Semantic cache entries are isolated by RBAC tier and retrieval mode and invalidated via PostgreSQL-backed cache generations on document mutations or purges.
- **Audit Logging & Break-Glass Access:** Security-relevant events are written to append-only `security_audit_logs`. Non-self/legacy query logs are redacted by default for Admins and can only be inspected unredacted through the audited `POST /api/logs/break-glass` flow.
- **Output Safety & HTTP Hardening:** Model and untrusted Markdown output is sanitized server-side and rendered via `SafeMarkdown` (blocking scripts, images, and unsafe URL schemes). Production responses enforce strict `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: DENY`, and explicit CORS origin allowlisting.
- **Governed Tool Calling:** Side-effecting agentic tool calls require cryptographic confirmation tokens; `pingOnCallEngineer` is hard-disabled in production until a live paging provider is configured.
