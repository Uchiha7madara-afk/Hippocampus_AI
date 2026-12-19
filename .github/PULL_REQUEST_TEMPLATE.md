## Summary

<!-- Briefly describe what changed and why. Link any related issue or mission item. -->

- **What changed:**
- **Why:**
- **Deployment / migration impact:** (e.g., none, env var added to `.env.example`, or new Drizzle migration)

## Security & RBAC Impact Checklist

- [ ] Pre-retrieval 3-tier RBAC lattice (`Engineer < Manager < Admin`) is enforced at the database layer before scoring or synthesis.
- [ ] No client-supplied role headers (`x-hippocampus-role`, etc.) are trusted; all protected routes require verified Firebase ID tokens.
- [ ] Append-only `security_audit_logs` and audited Admin break-glass flow (`POST /api/logs/break-glass`) are preserved.
- [ ] No secrets, tokens, or unredacted PII/query text are exposed in logs, telemetry, client bundles, or `.env.example`.
- [ ] Fail-closed production checks (`src/lib/env.ts`, `src/lib/connectors.ts`), HMAC webhook verification, CSP, HSTS, and `X-Frame-Options: DENY` remain intact.
- [ ] Dual-key OAuth encryption (`src/lib/oauth-crypto.ts`), incremental Google Drive OAuth scoping, and generation-invalidated semantic caching (`semantic_cache`) are preserved.
- [ ] Server-side Markdown sanitization and `SafeMarkdown` rendering remain enabled for untrusted/model output.

## Verification Checklist

- [ ] `npm run typecheck` passed
- [ ] `npm run lint` passed
- [ ] `npm run build` passed
- [ ] `env -u GEMINI_API_KEY npm run test:security` passed
- [ ] `npx playwright test` passed
- [ ] Checked `README.md` / `.env.example` / `docs/` if configuration, endpoints, or behavior changed
