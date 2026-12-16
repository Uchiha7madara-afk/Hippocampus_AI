# Hippocampus AI — Live Production Deployment Checklist

> **Architecture Note:** Hippocampus AI is a **full-stack Express 4 + Vite 6 + PostgreSQL (`pgvector`)** application served by `node server.ts` (NOT a static Next.js or Vercel serverless site). Deploy to **Google Cloud Run**, **Railway**, or **Render** using the multi-stage [`Dockerfile`](../Dockerfile).
>
> **Release Scope (Single-Org v1.0 Baseline):** Verified strictly for single-organization workspaces. Multi-tenant `pgvector` isolation and enterprise SAML/Okta SSO are deferred to Mission 002.

---

## 1. Provision PostgreSQL 16 + `pgvector`

Run as database superuser (`postgres`):

```sql
CREATE EXTENSION IF NOT EXISTS vector;

-- Separate migration owner role (runs DDL) vs. runtime role (runs Express server)
CREATE ROLE migration_owner WITH LOGIN PASSWORD '<STRONG_MIGRATION_PASSWORD>';
CREATE ROLE app_user WITH LOGIN PASSWORD '<STRONG_APP_USER_PASSWORD>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

CREATE DATABASE hippocampus_prod OWNER migration_owner;
\c hippocampus_prod
CREATE EXTENSION IF NOT EXISTS vector;
GRANT USAGE ON SCHEMA public TO app_user;
```

---

## 2. Apply Ordered Migrations (`0000` → `0004`) as `migration_owner`

Always check for duplicates before applying `0003`:

```sql
SELECT source_type, source_url, COUNT(*)
FROM documents
WHERE source_url IS NOT NULL
GROUP BY source_type, source_url
HAVING COUNT(*) > 1;
```

Then validate and run all 5 ordered Drizzle migrations (`drizzle/0000` through `drizzle/0004`):

```bash
export DATABASE_URL="postgresql://migration_owner:<STRONG_MIGRATION_PASSWORD>@<DB_HOST>:5432/hippocampus_prod"
npx drizzle-kit check --config=src/db/drizzle.config.ts
npx drizzle-kit migrate --config=src/db/drizzle.config.ts
```

Confirm least-privilege grants (`app_user` must NOT hold `UPDATE`, `DELETE`, or `TRUNCATE` on `security_audit_logs`):

```sql
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee = 'app_user' AND table_schema = 'public'
ORDER BY table_name, privilege_type;
```

---

## 3. Configure Mandatory Production Environment Variables

Store secrets in Cloud Run Secret Manager / Railway / Render Secrets (never in `.env` committed to Git):

```bash
NODE_ENV="production"
PORT="8080"
APP_URL="https://<your-production-domain>"
ALLOWED_ORIGINS="https://<your-production-domain>"
TRUST_PROXY_HOPS="1"
HIPPOCAMPUS_ALLOW_IN_MEMORY_FALLBACK="false"

# PostgreSQL Runtime Role (app_user — NEVER migration_owner or postgres)
SQL_HOST="/cloudsql/<project>:<region>:<instance>"   # or TCP host with TLS
SQL_DB_NAME="hippocampus_prod"
SQL_USER="app_user"
SQL_PASSWORD="<STRONG_APP_USER_PASSWORD>"
# SQL_SSL_CA_PATH="/etc/ssl/certs/ca.pem"           # if private CA over TCP

# Firebase Authentication (server-side token verification)
FIREBASE_PROJECT_ID="<your-firebase-project-id>"
# FIREBASE_SERVICE_ACCOUNT_JSON="<service-account-json>" # if outside GCP ADC

# Gemini AI SDK
GEMINI_API_KEY="<your-gemini-api-key>"
GEMINI_CHAT_MODEL="gemini-3.8-flash"
GEMINI_EMBEDDING_MODEL="gemini-embedding-2"

# Connector OAuth Cryptography (generate via: openssl rand -hex 32)
CONNECTOR_TOKEN_ENCRYPTION_KEY="<64-hex-chars>"
OAUTH_STATE_COOKIE_SECRET="<64-hex-chars>"

# GitHub & Google Connectors
GITHUB_WEBHOOK_SECRET="<64-hex-chars>"
GITHUB_ALLOWED_REPOS="<org/repo1,org/repo2>"
# Optional if enabling GitHub OAuth connect button:
# GITHUB_CLIENT_ID="..."
# GITHUB_CLIENT_SECRET="..."

# Slack Events API + Live In-Thread Reply Delivery
SLACK_SIGNING_SECRET="<slack-app-signing-secret>"
SLACK_BOT_TOKEN="xoxb-<your-slack-bot-token>"

# Optional Multi-Replica Rate Limiting (Upstash Redis)
# UPSTASH_REDIS_REST_URL="https://..."
# UPSTASH_REDIS_REST_TOKEN="..."

# Optional Initial Admin Bootstrap (remove after first Admin /api/auth/sync)
# BOOTSTRAP_ADMIN_EMAILS="founder@company.com"
```

---

## 4. Build, Push & Verify Live Deployment

```bash
# 1. Build multi-stage Docker image & deploy (example: Google Cloud Run)
gcloud run deploy hippocampus-ai \
  --source . \
  --region asia-south1 \
  --platform managed \
  --allow-unauthenticated \
  --add-cloudsql-instances "<project>:<region>:<instance>"

# 2. Verify live backend & frontend health
curl -fsS "https://<your-production-domain>/api/health"
curl -fsS "https://<your-production-domain>/" | grep -q "Hippocampus"

# 3. Verify Slack Event Subscription URL challenge
# In Slack App Dashboard -> Event Subscriptions -> Request URL:
# Set to: https://<your-production-domain>/api/slack/events
# Subscribe to bot events: app_mention, member_joined_channel
# Required Bot Token Scopes: chat:write, app_mentions:read, channels:read
```
