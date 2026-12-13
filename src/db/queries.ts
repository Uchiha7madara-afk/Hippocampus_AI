import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  agentSettings,
  type AgentToolInvocation,
  connectorSyncLogs,
  documentChunks,
  documents,
  oauthStates,
  type OnboardingPhase,
  onboardingTracks,
  queryLogs,
  type RbacRole,
  securityAuditLogs,
  semanticCache,
  semanticCacheGenerations,
  toolConfirmations,
  userConnectorConnections,
  userProgress,
  users,
  webhookDeliveries,
} from './schema.ts';
import {
  computeDeterministicEmbedding,
  cosineSimilarity,
  generateEmbedding,
  type RetrievedChunk,
} from '../lib/ai.ts';
import {
  emitStructuredLog,
  recordCacheEvent,
  sanitizeAuditMetadata,
} from '../lib/logger.ts';
import {
  canAccessTier,
  getAllowedTiersForRole,
  maxRbacRole,
  normalizeRbacRole,
  parseStrictRbacRole,
} from '../lib/env.ts';
import {
  TokenDecryptionError,
  decryptSecret,
  encryptSecret,
  sha256Hex,
} from '../lib/oauth-crypto.ts';
import type {
  ConnectorSyncLogItem,
  DocumentSourceType,
  EngineerCohortSummary,
  HybridSearchMode,
  OnboardingPayload,
  OnboardingTrackItem,
  SemanticCacheEntry,
  SemanticCacheSummary,
  UserMilestoneProgress,
} from '../types/app.ts';

const CHUNK_SIZE = 900;
const CHUNK_OVERLAP = 140;
const SEMANTIC_CACHE_THRESHOLD = 0.94;
export const CACHE_SCHEMA_VERSION = 2;

export class PersistenceError extends Error {
  readonly statusCode = 503;
  readonly isPersistenceError = true;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PersistenceError';
  }
}

export class AuthorizationError extends Error {
  readonly statusCode = 403;
  readonly isAuthorizationError = true;

  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class DocumentConflictError extends Error {
  readonly statusCode = 409;
  readonly isDocumentConflictError = true;

  constructor(message: string) {
    super(message);
    this.name = 'DocumentConflictError';
  }
}

export function isInMemoryFallbackAllowed(): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return process.env.HIPPOCAMPUS_ALLOW_IN_MEMORY_FALLBACK !== 'false';
}

function handlePersistenceFailure(operation: string, error: unknown): void {
  emitStructuredLog({
    level: 'error',
    component: 'db',
    event: 'db.persistence_error',
    metadata: {
      operation,
      errorType: error instanceof Error ? error.name : 'UnknownError',
      productionFailClosed: !isInMemoryFallbackAllowed(),
    },
    message: `PostgreSQL persistence failure during ${operation}`,
  });

  if (!isInMemoryFallbackAllowed()) {
    throw new PersistenceError(
      `Persistence service temporarily unavailable during ${operation}.`,
      { cause: error }
    );
  }
}

function normalizeCacheQueryText(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function computeSemanticCacheKey(params: {
  role: RbacRole;
  searchMode: HybridSearchMode;
  query: string;
}): string {
  const normalized = normalizeCacheQueryText(params.query);
  return sha256Hex(
    `v${CACHE_SCHEMA_VERSION}|${params.role}|${params.searchMode}|${normalized}`
  );
}

export function isCacheScopeCompatible(
  entry: {
    requiredRole: string;
    searchMode: string;
    cacheVersion?: number | null;
  },
  requester: {
    role: RbacRole;
    searchMode: HybridSearchMode;
  }
): boolean {
  return (
    entry.requiredRole === requester.role &&
    entry.searchMode === requester.searchMode &&
    (entry.cacheVersion ?? 1) === CACHE_SCHEMA_VERSION
  );
}

interface MemoryCacheItem {
  id: number;
  cacheKey: string;
  requiredRole: RbacRole;
  searchMode: HybridSearchMode;
  cacheVersion: number;
  queryText: string;
  queryEmbedding: number[];
  answer: string;
  sources: string[];
  confidence: number;
  toolCalls: AgentToolInvocation[];
  hitCount: number;
  createdAt: Date;
  lastHitAt: Date;
}

const memorySemanticCache = new Map<string, MemoryCacheItem>();
const SEMANTIC_CACHE_GLOBAL_SCOPE = 'global';
let fallbackSemanticCacheGeneration = 1;

/**
 * Mission 001.8.1 Phase 2:
 * Process-local L1 caching is strictly disabled in production so PostgreSQL L2
 * (`semantic_cache`) acts as the single shared cache across all horizontally scaled
 * replicas. This prevents cross-replica staleness after document deletion,
 * reclassification, or cache purge until a verified distributed invalidation layer exists.
 */
export function isProcessLocalL1CacheEnabled(): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  return process.env.HIPPOCAMPUS_DISABLE_L1_SEMANTIC_CACHE !== 'true';
}

export interface SemanticCacheOptions {
  l1Store?: Map<string, MemoryCacheItem>;
}

export function createSemanticCacheClient(
  l1Store: Map<string, MemoryCacheItem> = new Map<string, MemoryCacheItem>()
) {
  return {
    getGeneration: () => getSemanticCacheGeneration(),
    lookup: (
      query: string,
      role: RbacRole,
      searchMode: HybridSearchMode = 'hybrid_rrf'
    ) => lookupSemanticCache(query, role, searchMode, { l1Store }),
    store: (params: {
      query: string;
      role: RbacRole;
      searchMode?: HybridSearchMode;
      answer: string;
      sources: string[];
      confidence: number;
      toolCalls?: AgentToolInvocation[];
      expectedGeneration: number;
    }) => storeInSemanticCache(params, { l1Store }),
    purge: () => purgeSemanticCache({ l1Store }),
    getL1Size: () => l1Store.size,
  };
}

export function splitIntoChunks(
  text: string,
  size = CHUNK_SIZE,
  overlap = CHUNK_OVERLAP
): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (cleaned.length <= size) return [cleaned];

  const chunks: string[] = [];
  let start = 0;

  while (start < cleaned.length) {
    let end = start + size;
    if (end >= cleaned.length) {
      chunks.push(cleaned.slice(start).trim());
      break;
    }

    const breakPoint = cleaned.lastIndexOf('\n', end);
    if (breakPoint > start + size * 0.5) {
      end = breakPoint;
    }

    chunks.push(cleaned.slice(start, end).trim());
    start = end - overlap;
    if (start < 0) start = 0;
  }

  return chunks.filter(Boolean);
}

export interface AppUserRecord {
  id: number;
  uid: string;
  email: string;
  displayName: string | null;
  role: RbacRole;
  createdAt: Date;
}

export async function getUserByUid(uid: string): Promise<AppUserRecord | null> {
  try {
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const strictRole = parseStrictRbacRole(row.role);
    if (!strictRole) return null;
    return {
      id: row.id,
      uid: row.uid,
      email: row.email,
      displayName: row.displayName,
      role: strictRole,
      createdAt: row.createdAt,
    };
  } catch (error) {
    handlePersistenceFailure('getUserByUid', error);
    return fallbackStore.users.get(uid) ?? null;
  }
}

export async function listUsers(): Promise<AppUserRecord[]> {
  try {
    const rows = await db.select().from(users).orderBy(asc(users.id));
    return rows.map((row) => ({
      id: row.id,
      uid: row.uid,
      email: row.email,
      displayName: row.displayName,
      role: normalizeRbacRole(row.role),
      createdAt: row.createdAt,
    }));
  } catch (error) {
    handlePersistenceFailure('listUsers', error);
    return Array.from(fallbackStore.users.values());
  }
}

/**
 * Mission 001.8 (NEW-009): Atomic user provisioning via INSERT ... ON CONFLICT DO NOTHING
 * so concurrent first-login /api/auth/sync calls never fail with duplicate-key violations.
 */
export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string | null,
  role?: RbacRole
): Promise<{ user: AppUserRecord; created: boolean }> {
  const safeDefaultRole: RbacRole = role ?? 'Engineer';
  const resolvedDisplayName = displayName || email.split('@')[0];

  try {
    const insertedRows = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: resolvedDisplayName,
        role: safeDefaultRole,
      })
      .onConflictDoNothing({ target: users.uid })
      .returning();

    if (insertedRows.length > 0) {
      const inserted = insertedRows[0];
      return {
        created: true,
        user: {
          id: inserted.id,
          uid: inserted.uid,
          email: inserted.email,
          displayName: inserted.displayName,
          role: normalizeRbacRole(inserted.role),
          createdAt: inserted.createdAt,
        },
      };
    }

    const [updated] = await db
      .update(users)
      .set({
        email,
        displayName: resolvedDisplayName,
        ...(role ? { role } : {}),
      })
      .where(eq(users.uid, uid))
      .returning();

    if (updated) {
      return {
        created: false,
        user: {
          id: updated.id,
          uid: updated.uid,
          email: updated.email,
          displayName: updated.displayName,
          role: normalizeRbacRole(updated.role),
          createdAt: updated.createdAt,
        },
      };
    }

    const fetched = await getUserByUid(uid);
    if (!fetched) {
      throw new Error('Failed to load user after atomic provisioning conflict.');
    }
    return { created: false, user: fetched };
  } catch (error) {
    handlePersistenceFailure('getOrCreateUser', error);
    const existing = fallbackStore.users.get(uid);
    if (existing) {
      const updated: AppUserRecord = {
        ...existing,
        email,
        displayName: resolvedDisplayName,
        role: role ?? existing.role,
      };
      fallbackStore.users.set(uid, updated);
      return { user: updated, created: false };
    }
    const createdRecord: AppUserRecord = {
      id: fallbackStore.users.size + 1,
      uid,
      email,
      displayName: resolvedDisplayName,
      role: safeDefaultRole,
      createdAt: new Date(),
    };
    fallbackStore.users.set(uid, createdRecord);
    return { user: createdRecord, created: true };
  }
}

export async function updateUserRole(
  uid: string,
  role: RbacRole
): Promise<AppUserRecord | null> {
  const validatedRole = parseStrictRbacRole(role);
  if (!validatedRole) {
    throw new Error('Invalid RBAC role specified.');
  }
  try {
    const [updated] = await db
      .update(users)
      .set({ role: validatedRole })
      .where(eq(users.uid, uid))
      .returning();
    if (!updated) return null;
    return {
      id: updated.id,
      uid: updated.uid,
      email: updated.email,
      displayName: updated.displayName,
      role: normalizeRbacRole(updated.role),
      createdAt: updated.createdAt,
    };
  } catch (error) {
    handlePersistenceFailure('updateUserRole', error);
    const existing = fallbackStore.users.get(uid);
    if (!existing) return null;
    const updated: AppUserRecord = { ...existing, role: validatedRole };
    fallbackStore.users.set(uid, updated);
    return updated;
  }
}

export function resetSecurityFallbackStoresForTesting(): void {
  fallbackStore.users.clear();
  fallbackStore.securityAuditLogs.length = 0;
  fallbackStore.webhookDeliveries.clear();
  fallbackStore.oauthStates.clear();
  fallbackStore.userConnectorConnections.clear();
  fallbackStore.toolConfirmations.clear();
  memorySemanticCache.clear();
  fallbackSemanticCacheGeneration = 1;
  seedPromise = null;
}

const INITIAL_DOCS: {
  title: string;
  sourceType: 'file' | 'url' | 'slack';
  sourceUrl: string;
  accessLevel: RbacRole;
  content: string;
}[] = [
  {
    title: 'Engineering Onboarding & SSO Setup Guide',
    sourceType: 'file',
    sourceUrl: 'docs://onboarding/sso-setup.md',
    accessLevel: 'Engineer',
    content: `# Engineering Onboarding & SSO Configuration
To configure SAML 2.0 / OIDC Single Sign-On (SSO) for your engineering team workspace:
1. Navigate to **Workspace Settings > Security & Identity > SSO Provider**.
2. Select your identity provider (Okta, Google Workspace SAML, or Azure Entra ID).
3. Copy the **ACS URL** (\`https://auth.hippocampus.internal/saml/callback\`) and **Entity ID** (\`urn:hippocampus:enterprise:sp\`) into your IdP console.
4. Map attributes: \`email\`, \`firstName\`, \`lastName\`, and \`groups\` (used for automatic RBAC role assignment).
5. Upload the IdP X.509 metadata certificate and run **Test SAML Assertion** before toggling **Enforce SSO for All Members**.

## Troubleshooting SAML Error Codes
- **ERR_SAML_SIGNATURE_SKEW**: Triggered when IdP and SP clocks drift by more than 120 seconds (tracked in Jira \`ENG-1042\` and resolved in \`PR #502\`).
- **ERR_SAML_GROUP_MAPPING_EMPTY**: Ensure Okta group attribute statement is named \`groups\` in lowercase.`,
  },
  {
    title: 'API Reference v2 — Rate Limits & Quotas',
    sourceType: 'url',
    sourceUrl: 'https://docs.hippocampus.internal/api/rate-limits',
    accessLevel: 'Manager',
    content: `# API Rate Limits & Tier Quotas (v2)
All Hippocampus REST and Vector Ingestion endpoints enforce sliding-window rate limits per API key:

- **Starter Plan**: 60 requests / minute · 10,000 vector queries / month · Max 25 indexed documents.
- **Pro Plan**: 600 requests / minute (10 req/sec burst up to 30 req/sec) · 250,000 vector queries / month · Unlimited document chunks.
- **Enterprise Plan**: 3,000 requests / minute · Dedicated pgvector HNSW index partition · Custom SLA with 99.95% uptime guarantee.

## Rate Limit Headers & Key Reset
Responses include \`X-RateLimit-Limit\`, \`X-RateLimit-Remaining\`, and \`X-RateLimit-Reset\` (UTC epoch seconds).
To reset or rotate a compromised API key without downtime: go to **Developer Console > API Keys > Roll Key**, select a 24-hour grace window for the old token, and update \`HIPPOCAMPUS_API_KEY\` in your secret manager.`,
  },
  {
    title: 'Slack Events Webhook & Signing Runbook',
    sourceType: 'slack',
    sourceUrl: 'slack://#platform-architecture/pinned',
    accessLevel: 'Admin',
    content: `# Configuring Slack Events API & Webhooks
Hippocampus listens to Slack workspace events at \`POST /api/slack/events\`.

## Step-by-Step Setup
1. In the Slack App Management portal, open **Event Subscriptions** and toggle **Enable Events**.
2. Set the Request URL to \`https://<your-domain>/api/slack/events\`. Hippocampus automatically responds to the \`url_verification\` challenge payload.
3. Subscribe to bot events: \`app_mention\`, \`member_joined_channel\`, and \`message.channels\`.
4. Copy the **Signing Secret** from **Basic Information > App Credentials** into \`SLACK_SIGNING_SECRET\`.
5. Every incoming request is verified using HMAC-SHA256 (\`v0:timestamp:rawBody\`) with \`crypto.timingSafeEqual\` and a strict 5-minute replay window (see Jira \`SEC-309\`).`,
  },
  {
    title: 'Local Mac Dev Environment & Docker Compose Setup',
    sourceType: 'file',
    sourceUrl: 'docs://runbooks/local-mac-setup.md',
    accessLevel: 'Engineer',
    content: `# Local Development Environment on macOS (Apple Silicon)
Follow these steps on day one to boot the full Hippocampus stack locally on macOS:

\`\`\`bash
# 1. Install Homebrew dependencies
brew install node@22 pnpm postgresql@16 pgvector redis

# 2. Clone repository and bootstrap environment variables
git clone git@github.com:org/hippocampus.git
cp .env.example .env.local

# 3. Start PostgreSQL 16 with pgvector and push Drizzle schema
pnpm db:push
pnpm dev
\`\`\`

If Docker Desktop or OrbStack is preferred, run \`docker compose up -d postgres-vector\` which exposes PostgreSQL with \`vector\` extension preloaded on port \`5432\`.`,
  },
  {
    title: 'Staging & Production Deployment Pipeline',
    sourceType: 'url',
    sourceUrl: 'https://docs.hippocampus.internal/ops/deployments',
    accessLevel: 'Manager',
    content: `# Staging & Production Deployment Process
Our CI/CD pipeline runs on GitHub Actions and deploys containerized services to Cloud Run.

## Staging Deployments
Every pull request merged into \`main\` automatically builds the container image, runs Drizzle schema verification (\`tsc --noEmit\` + integration suite), and deploys to \`staging.hippocampus.internal\`.
Engineers can also trigger an on-demand preview environment from Slack by messaging \`/deploy staging <branch-name>\` in \`#eng-releases\`.

## Production Promotion & Rollback
Production promotions require two senior engineer approvals on the release tag (\`v*.*.*\`) and zero P0/P1 alerts in the last 60 minutes. Instant traffic rollback is available via \`gcloud run services update-traffic --to-revisions=PREVIOUS=100\`.`,
  },
  {
    title: 'Data Pipeline & Supported Vector Databases',
    sourceType: 'file',
    sourceUrl: 'docs://architecture/vector-pipeline.md',
    accessLevel: 'Engineer',
    content: `# Supported Databases & Hybrid Vector Indexing Pipeline
Hippocampus uses **PostgreSQL with pgvector** combined with **Okapi BM25 Lexical Scoring** and **Reciprocal Rank Fusion (RRF)** (tracked in \`OPS-881\` and \`PR #418\`).

## Supported Ingestion Sources & Formats
- **Direct Document Upload**: Markdown (\`.md\`), Plain Text (\`.txt\`), Technical Runbooks, and HTML documentation.
- **URL Knowledge Crawler**: Internal wiki pages, API specs, and architecture decision records (ADRs).
- **Slack Channel Sync**: Pinned thread resolutions from \`#eng-onboarding\`, \`#platform-ops\`, and \`#incidents\`.

Documents are split into 900-character semantic chunks with a 140-character sliding overlap, embedded via \`gemini-embedding-2\`, and queried using Hybrid RRF search.`,
  },
  {
    title: 'Billing, Enterprise Invoicing & Seat Management',
    sourceType: 'url',
    sourceUrl: 'https://docs.hippocampus.internal/billing/overview',
    accessLevel: 'Admin',
    content: `# Billing Documentation & Enterprise Seat Management
Billing documentation, downloadable VAT/GST invoices, and usage telemetry are located under **Organization Settings > Billing & Usage**.

- **Annual Enterprise Contracts**: Support ACH/Wire invoicing with Net-30 terms and custom security review packages (SOC 2 Type II + HIPAA BAA).
- **Seat Policy**: Only active human workspace members who query Hippocampus more than twice per month count toward billed seats; guest accounts and bot integrations are free.`,
  },
];

const INITIAL_ONBOARDING_TRACKS: {
  phase: OnboardingPhase;
  title: string;
  description: string;
  category: string;
  targetRole: RbacRole;
  linkedDocTitle: string;
  verificationPrompt: string;
  estimatedMinutes: number;
  sortOrder: number;
}[] = [
  {
    phase: 'Day 1',
    title: 'Configure Okta SAML 2.0 SSO & Verify Group Claims',
    description:
      'Set up your workspace SSO session, map your Okta engineering group attribute, and verify zero clock-skew errors (ERR_SAML_SIGNATURE_SKEW).',
    category: 'Identity & Access',
    targetRole: 'Engineer',
    linkedDocTitle: 'Engineering Onboarding & SSO Setup Guide',
    verificationPrompt:
      'Check Jira ticket ENG-1042 and explain how to fix ERR_SAML_SIGNATURE_SKEW during Okta SSO setup.',
    estimatedMinutes: 20,
    sortOrder: 1,
  },
  {
    phase: 'Day 1',
    title: 'Boot Local macOS Dev Stack with PostgreSQL 16 & pgvector',
    description:
      'Install Node 22, PostgreSQL 16, and the pgvector extension via Homebrew or OrbStack, then push the Drizzle ORM schema.',
    category: 'Local Stack',
    targetRole: 'Engineer',
    linkedDocTitle: 'Local Mac Dev Environment & Docker Compose Setup',
    verificationPrompt:
      'How do I set up my local dev environment on Mac with pgvector and push the Drizzle schema?',
    estimatedMinutes: 35,
    sortOrder: 2,
  },
  {
    phase: 'Day 1',
    title: 'Trigger Your First @Hippocampus Mention in #eng-onboarding',
    description:
      'Verify the Slack Events API webhook listener, thread responder, and retry-loop idempotency guard.',
    category: 'Collaboration',
    targetRole: 'Engineer',
    linkedDocTitle: 'Slack Events Webhook & Signing Runbook',
    verificationPrompt:
      'How do we configure Slack Events API webhooks and HMAC-SHA256 verification?',
    estimatedMinutes: 15,
    sortOrder: 3,
  },
  {
    phase: 'Week 1',
    title: 'Deep-Dive Hybrid RRF Search (pgvector + Okapi BM25)',
    description:
      'Inspect PR #418 to understand how Hippocampus fuses dense Gemini embeddings with BM25 lexical scoring ($k_1=1.5, b=0.75$).',
    category: 'Architecture',
    targetRole: 'Engineer',
    linkedDocTitle: 'Data Pipeline & Supported Vector Databases',
    verificationPrompt:
      'Inspect GitHub PR #418 and explain how our Hybrid RRF search combines pgvector and BM25.',
    estimatedMinutes: 40,
    sortOrder: 4,
  },
  {
    phase: 'Week 1',
    title: 'Review Sliding-Window API Rate Limits & Token Rotation',
    description:
      'Understand our 25 req/min sliding-window quota guard, X-RateLimit-* headers, and zero-downtime API key rolling.',
    category: 'Security & Quotas',
    targetRole: 'Manager',
    linkedDocTitle: 'API Reference v2 — Rate Limits & Quotas',
    verificationPrompt:
      'What is the API rate limit for the Pro plan and how do I roll a compromised API key with zero downtime?',
    estimatedMinutes: 25,
    sortOrder: 5,
  },
  {
    phase: 'Month 1',
    title: 'Execute Staging Canary Deployment & Traffic Rollback Drill',
    description:
      'Deploy a feature branch to staging via GitHub Actions and practice an instant Cloud Run traffic rollback.',
    category: 'Production Ops',
    targetRole: 'Manager',
    linkedDocTitle: 'Staging & Production Deployment Pipeline',
    verificationPrompt:
      'Check the service health of vector-pipeline and slack-events-gateway, and summarize our rollback steps.',
    estimatedMinutes: 45,
    sortOrder: 6,
  },
  {
    phase: 'Month 1',
    title: 'Complete SOC 2 Type II Security & Enterprise Seat Audit',
    description:
      'Review RBAC access tiers (Admin, Manager, Engineer), active seat policies, and enterprise compliance guardrails.',
    category: 'Governance',
    targetRole: 'Admin',
    linkedDocTitle: 'Billing, Enterprise Invoicing & Seat Management',
    verificationPrompt:
      'How does our enterprise seat billing policy work and where are SOC 2 Type II packages located?',
    estimatedMinutes: 30,
    sortOrder: 7,
  },
];

const INITIAL_COHORT_ENGINEERS: {
  userHandle: string;
  displayName: string;
  engineerRole: string;
  completedSortOrders: number[];
}[] = [
  {
    userHandle: '@alex.chen',
    displayName: 'Alex Chen',
    engineerRole: 'Staff Platform Engineer',
    completedSortOrders: [1, 2, 3, 4, 5],
  },
  {
    userHandle: '@priya.patel',
    displayName: 'Priya Patel',
    engineerRole: 'Senior AI Systems Engineer',
    completedSortOrders: [1, 2, 3, 4, 5, 6, 7],
  },
  {
    userHandle: '@marcus.vance',
    displayName: 'Marcus Vance',
    engineerRole: 'Backend Product Engineer',
    completedSortOrders: [1, 2, 3],
  },
  {
    userHandle: '@sarah.kim',
    displayName: 'Sarah Kim',
    engineerRole: 'Infrastructure Engineer (New Hire)',
    completedSortOrders: [1],
  },
];

const INITIAL_LOGS = [
  {
    userHandle: '@alex.chen',
    channel: 'Slack #eng-onboarding',
    query: 'How do I configure SSO for my team and check ENG-1042?',
    answer:
      'Navigate to Workspace Settings > Security & Identity > SSO Provider, configure your SAML 2.0 ACS URL and Entity ID, and upload your X.509 certificate [Source: Engineering Onboarding & SSO Setup Guide]. Jira ticket ENG-1042 is currently In Progress under @elena.rostova [Tool: fetchJiraTicket].',
    sources: ['Engineering Onboarding & SSO Setup Guide'],
    sourcesCited: 1,
    confidence: 96,
    latencyMs: 840,
    resolved: true,
    cacheHit: false,
    promptTokens: 312,
    completionTokens: 148,
    totalTokens: 460,
    searchMode: 'hybrid_rrf',
    requiredRole: 'Engineer',
    toolCalls: [
      {
        toolName: 'fetchJiraTicket',
        args: { ticketKey: 'ENG-1042' },
        result: {
          ticketKey: 'ENG-1042',
          status: 'In Progress',
          assignee: 'Elena Rostova (@elena.rostova)',
        },
        durationMs: 14,
      },
    ],
  },
];

const INITIAL_SETTINGS = [
  {
    key: 'slack_auto_thread_reply',
    label: 'Real-Time Slack @Mention Responder',
    description:
      'Automatically reply in-thread when engineers tag @Hippocampus in public or private channels with cited documentation chunks.',
    enabled: true,
  },
  {
    key: 'proactive_member_onboarding',
    label: 'Proactive New-Hire Channel Greeting',
    description:
      'Listen to member_joined_channel events and send a tailored onboarding checklist and starter runbook links.',
    enabled: true,
  },
  {
    key: 'strict_citation_enforcement',
    label: 'Strict Source Attribution Guardrail',
    description:
      'Reject ungrounded speculation and require every synthesized answer to cite at least one indexed document chunk.',
    enabled: true,
  },
  {
    key: 'auto_rechunk_on_update',
    label: 'Sliding-Window Overlap Chunking (900c / 140c)',
    description:
      'Preserve code blocks and markdown headers across chunk boundaries during vector ingestion.',
    enabled: true,
  },
];

interface FallbackDocRow {
  id: number;
  userId: string | null;
  title: string;
  sourceType: string;
  sourceUrl: string | null;
  status: string;
  accessLevel: RbacRole;
  chunkCount: number;
  contentPreview: string;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

interface FallbackChunkRow {
  id: number;
  documentId: number;
  chunkIndex: number;
  content: string;
  embedding: number[];
  metadata: Record<string, unknown>;
}

const fallbackStore = (() => {
  const docs: FallbackDocRow[] = [];
  const chunks: FallbackChunkRow[] = [];
  let nextDocId = 1;
  let nextChunkId = 1;

  for (const item of INITIAL_DOCS) {
    const segs = splitIntoChunks(item.content);
    const docId = nextDocId++;
    docs.push({
      id: docId,
      userId: null,
      title: item.title,
      sourceType: item.sourceType,
      sourceUrl: item.sourceUrl,
      status: 'Indexed',
      accessLevel: item.accessLevel,
      chunkCount: segs.length,
      contentPreview: item.content.slice(0, 240),
      metadata: { seeded: true },
      createdAt: new Date(),
    });
    segs.forEach((seg, idx) => {
      chunks.push({
        id: nextChunkId++,
        documentId: docId,
        chunkIndex: idx,
        content: seg,
        embedding: computeDeterministicEmbedding(`${item.title}\n${seg}`, 64),
        metadata: { title: item.title },
      });
    });
  }

  const logs = INITIAL_LOGS.map((l, idx) => ({
    id: idx + 1,
    userUid: null as string | null,
    userHandle: l.userHandle,
    channel: l.channel,
    query: l.query,
    answer: l.answer,
    sources: l.sources,
    sourcesCited: l.sourcesCited,
    confidence: l.confidence,
    latencyMs: l.latencyMs,
    resolved: l.resolved,
    cacheHit: l.cacheHit,
    promptTokens: l.promptTokens,
    completionTokens: l.completionTokens,
    totalTokens: l.totalTokens,
    searchMode: l.searchMode,
    requiredRole: l.requiredRole as RbacRole,
    toolCalls: l.toolCalls,
    createdAt: new Date(),
  }));

  const settings = INITIAL_SETTINGS.map((s, idx) => ({
    id: idx + 1,
    key: s.key,
    label: s.label,
    description: s.description,
    enabled: s.enabled,
    updatedAt: new Date(),
  }));

  const tracks = INITIAL_ONBOARDING_TRACKS.map((t, idx) => ({
    id: idx + 1,
    ...t,
    createdAt: new Date(),
  }));

  const progress: {
    id: number;
    userUid: string | null;
    userHandle: string;
    displayName: string;
    engineerRole: string;
    trackId: number;
    completed: boolean;
    completedAt: Date | null;
    assignedBy: string;
    notes: string | null;
    updatedAt: Date;
  }[] = [];
  let nextProgId = 1;
  for (const eng of INITIAL_COHORT_ENGINEERS) {
    for (const track of tracks) {
      const isDone = eng.completedSortOrders.includes(track.sortOrder);
      progress.push({
        id: nextProgId++,
        userUid: null,
        userHandle: eng.userHandle,
        displayName: eng.displayName,
        engineerRole: eng.engineerRole,
        trackId: track.id,
        completed: isDone,
        completedAt: isDone ? new Date() : null,
        assignedBy: '@elena.rostova',
        notes: isDone ? 'Verified during onboarding check-in' : null,
        updatedAt: new Date(),
      });
    }
  }

  const connectorLogs: ConnectorSyncLogItem[] = [
    {
      id: 1,
      provider: 'github',
      target: 'Uchiha7madara-afk/Hippocampus',
      branchOrFolder: 'refs/heads/main',
      triggerType: 'webhook_push',
      status: 'Synced',
      filesProcessed: 2,
      chunksUpserted: 5,
      commitSha: '9f4c2e1',
      details:
        'Push to refs/heads/main: chunked & embedded README.md and docs/RUNBOOK_PGVECTOR.md (900c/140c overlap)',
      createdAt: new Date().toISOString(),
    },
    {
      id: 2,
      provider: 'gdrive',
      target: 'Q4 Production Incident Postmortem & Runbook',
      branchOrFolder: 'Engineering Specs',
      triggerType: 'drive_import',
      status: 'Synced',
      filesProcessed: 1,
      chunksUpserted: 3,
      commitSha: null,
      details:
        'Converted Google Doc structural elements to clean Markdown and indexed 3 semantic vector chunks',
      createdAt: new Date().toISOString(),
    },
  ];

  return {
    docs,
    chunks,
    logs,
    settings,
    tracks,
    progress,
    connectorLogs,
    users: new Map<string, AppUserRecord>(),
    securityAuditLogs: [] as SecurityAuditLogRecord[],
    webhookDeliveries: new Set<string>(),
    oauthStates: new Map<string, OAuthStateRecord>(),
    userConnectorConnections: new Map<string, StoredConnectorConnectionRecord>(),
    toolConfirmations: new Map<string, ToolConfirmationRecord>(),
    getNextDocId: () => nextDocId++,
    getNextChunkId: () => nextChunkId++,
    getNextProgId: () => nextProgId++,
  };
})();

let seedPromise: Promise<void> | null = null;

export async function ensureSeedData(): Promise<void> {
  if (seedPromise) return seedPromise;

  seedPromise = (async () => {
    try {
      const existingDocs = await db.select().from(documents).limit(1);
      if (existingDocs.length === 0) {
        for (const item of INITIAL_DOCS) {
          const chunks = splitIntoChunks(item.content);
          const [insertedDoc] = await db
            .insert(documents)
            .values({
              title: item.title,
              sourceType: item.sourceType,
              sourceUrl: item.sourceUrl,
              status: 'Indexed',
              accessLevel: item.accessLevel,
              chunkCount: chunks.length,
              contentPreview: item.content.slice(0, 240),
              metadata: { seeded: true },
            })
            .returning();

          if (insertedDoc) {
            const chunkRows = chunks.map((content, idx) => ({
              documentId: insertedDoc.id,
              chunkIndex: idx,
              content,
              embedding: computeDeterministicEmbedding(
                `${item.title}\n${content}`,
                64
              ),
              metadata: { title: item.title },
            }));
            await db.insert(documentChunks).values(chunkRows);
          }
        }
      }

      const existingLogs = await db.select().from(queryLogs).limit(1);
      if (existingLogs.length === 0) {
        await db.insert(queryLogs).values(INITIAL_LOGS);
      }

      const existingSettings = await db.select().from(agentSettings).limit(1);
      if (existingSettings.length === 0) {
        await db.insert(agentSettings).values(INITIAL_SETTINGS);
      }

      // Phase 4 Step 1: Seed onboarding_tracks and user_progress
      const existingTracks = await db.select().from(onboardingTracks).limit(1);
      if (existingTracks.length === 0) {
        const insertedTracks = await db
          .insert(onboardingTracks)
          .values(INITIAL_ONBOARDING_TRACKS)
          .returning();

        const progressRows: {
          userHandle: string;
          displayName: string;
          engineerRole: string;
          trackId: number;
          completed: boolean;
          completedAt: Date | null;
          assignedBy: string;
          notes: string | null;
        }[] = [];

        for (const eng of INITIAL_COHORT_ENGINEERS) {
          for (const track of insertedTracks) {
            const isDone = eng.completedSortOrders.includes(track.sortOrder);
            progressRows.push({
              userHandle: eng.userHandle,
              displayName: eng.displayName,
              engineerRole: eng.engineerRole,
              trackId: track.id,
              completed: isDone,
              completedAt: isDone ? new Date() : null,
              assignedBy: '@elena.rostova',
              notes: isDone ? 'Verified during onboarding check-in' : null,
            });
          }
        }

        if (progressRows.length > 0) {
          await db.insert(userProgress).values(progressRows);
        }
      }
    } catch (error) {
      seedPromise = null;
      handlePersistenceFailure('ensureSeedData', error);
    }
  })();

  return seedPromise;
}

export async function lookupSemanticCache(
  query: string,
  role: RbacRole,
  searchMode: HybridSearchMode = 'hybrid_rrf',
  options?: SemanticCacheOptions
): Promise<{
  hit: boolean;
  answer?: string;
  sources?: string[];
  confidence?: number;
  toolCalls?: AgentToolInvocation[];
  similarity?: number;
}> {
  const normalizedQuery = normalizeCacheQueryText(query);
  const queryLocalVec = computeDeterministicEmbedding(normalizedQuery, 64);
  const expectedKey = computeSemanticCacheKey({ role, searchMode, query });
  const l1Enabled = isProcessLocalL1CacheEnabled();
  const l1Store = options?.l1Store ?? memorySemanticCache;

  // L1 memory lookup — disabled in production (multi-replica safety)
  if (l1Enabled) {
    for (const item of l1Store.values()) {
      if (!isCacheScopeCompatible(item, { role, searchMode })) {
        continue;
      }
      const sim =
        item.cacheKey === expectedKey ||
        normalizeCacheQueryText(item.queryText) === normalizedQuery
          ? 1.0
          : cosineSimilarity(queryLocalVec, item.queryEmbedding);
      if (sim >= SEMANTIC_CACHE_THRESHOLD) {
        item.hitCount += 1;
        item.lastHitAt = new Date();
        recordCacheEvent(true, sim, query);
        try {
          await db
            .update(semanticCache)
            .set({
              hitCount: item.hitCount,
              lastHitAt: item.lastHitAt,
            })
            .where(eq(semanticCache.id, item.id));
        } catch (error) {
          handlePersistenceFailure('lookupSemanticCache.hitUpdate', error);
        }

        return {
          hit: true,
          answer: item.answer,
          sources: item.sources,
          confidence: item.confidence,
          toolCalls: item.toolCalls,
          similarity: sim,
        };
      }
    }
  }

  try {
    // L2 PostgreSQL lookup — SQL WHERE enforces exact role + searchMode + v2 scope BEFORE fetch
    const cachedRows = await db
      .select()
      .from(semanticCache)
      .where(
        and(
          eq(semanticCache.requiredRole, role),
          eq(semanticCache.searchMode, searchMode),
          eq(semanticCache.cacheVersion, CACHE_SCHEMA_VERSION)
        )
      )
      .orderBy(desc(semanticCache.lastHitAt))
      .limit(50);

    for (const row of cachedRows) {
      // Defense-in-depth scope verification
      if (!isCacheScopeCompatible(row, { role, searchMode })) {
        continue;
      }
      const storedVec = Array.isArray(row.queryEmbedding)
        ? row.queryEmbedding
        : [];
      const sim =
        row.cacheKey === expectedKey ||
        normalizeCacheQueryText(row.queryText) === normalizedQuery
          ? 1.0
          : cosineSimilarity(queryLocalVec, storedVec);

      if (sim >= SEMANTIC_CACHE_THRESHOLD) {
        const nextHits = (row.hitCount || 1) + 1;
        const now = new Date();
        await db
          .update(semanticCache)
          .set({ hitCount: nextHits, lastHitAt: now })
          .where(eq(semanticCache.id, row.id));

        if (l1Enabled) {
          l1Store.set(row.cacheKey, {
            id: row.id,
            cacheKey: row.cacheKey,
            requiredRole: normalizeRbacRole(row.requiredRole),
            searchMode: row.searchMode as HybridSearchMode,
            cacheVersion: row.cacheVersion,
            queryText: row.queryText,
            queryEmbedding: storedVec,
            answer: row.answer,
            sources: row.sources,
            confidence: row.confidence,
            toolCalls: row.toolCalls || [],
            hitCount: nextHits,
            createdAt: row.createdAt,
            lastHitAt: now,
          });
        }

        recordCacheEvent(true, sim, query);
        return {
          hit: true,
          answer: row.answer,
          sources: row.sources,
          confidence: row.confidence,
          toolCalls: row.toolCalls || [],
          similarity: sim,
        };
      }
    }

    recordCacheEvent(false, undefined, query);
    return { hit: false };
  } catch (error) {
    handlePersistenceFailure('lookupSemanticCache', error);
    recordCacheEvent(false, undefined, query);
    return { hit: false };
  }
}

/**
 * Mission 001.8.5 (F-04): Reads the current global semantic cache generation from
 * the dedicated `semantic_cache_generations` table (never stored inside `semantic_cache`).
 * Must be captured BEFORE knowledge retrieval and RAG synthesis so stale responses
 * cannot repopulate `semantic_cache` if a document mutation or purge occurs mid-flight.
 */
export async function getSemanticCacheGeneration(): Promise<number> {
  try {
    const [existing] = await db
      .select({ generation: semanticCacheGenerations.generation })
      .from(semanticCacheGenerations)
      .where(eq(semanticCacheGenerations.scope, SEMANTIC_CACHE_GLOBAL_SCOPE))
      .limit(1);

    if (existing) {
      const generation = Number(existing.generation);
      fallbackSemanticCacheGeneration = Math.max(
        fallbackSemanticCacheGeneration,
        generation
      );
      return generation;
    }

    await db
      .insert(semanticCacheGenerations)
      .values({
        scope: SEMANTIC_CACHE_GLOBAL_SCOPE,
        generation: 1,
        updatedAt: new Date(),
      })
      .onConflictDoNothing({ target: semanticCacheGenerations.scope });

    const [seeded] = await db
      .select({ generation: semanticCacheGenerations.generation })
      .from(semanticCacheGenerations)
      .where(eq(semanticCacheGenerations.scope, SEMANTIC_CACHE_GLOBAL_SCOPE))
      .limit(1);

    if (!seeded) {
      throw new Error('Failed to initialize semantic_cache_generations global scope');
    }

    const generation = Number(seeded.generation);
    fallbackSemanticCacheGeneration = Math.max(
      fallbackSemanticCacheGeneration,
      generation
    );
    return generation;
  } catch (error) {
    handlePersistenceFailure('getSemanticCacheGeneration', error);
    return fallbackSemanticCacheGeneration;
  }
}

export type SemanticCacheTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

/**
 * Mission 001.8.7 (F-04): Transaction-aware semantic cache invalidation helper.
 * Atomically acquires an exclusive row lock on `semantic_cache_generations(scope='global')`,
 * increments `generation`, and deletes all `semantic_cache` rows inside the caller's
 * active PostgreSQL transaction so document mutations and cache invalidation commit
 * or roll back together.
 */
export async function purgeSemanticCacheInTx(
  tx: SemanticCacheTransaction
): Promise<number> {
  const [row] = await tx
    .insert(semanticCacheGenerations)
    .values({
      scope: SEMANTIC_CACHE_GLOBAL_SCOPE,
      generation: 2,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: semanticCacheGenerations.scope,
      set: {
        generation: sql`${semanticCacheGenerations.generation} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({ generation: semanticCacheGenerations.generation });

  if (!row) {
    throw new Error('Failed to increment semantic_cache_generations global row');
  }

  await tx.delete(semanticCache);
  return Number(row.generation);
}

function finalizeSemanticCachePurge(
  generation: number,
  options?: SemanticCacheOptions
): void {
  const l1Store = options?.l1Store ?? memorySemanticCache;
  l1Store.clear();
  if (l1Store !== memorySemanticCache) {
    memorySemanticCache.clear();
  }
  fallbackSemanticCacheGeneration = Math.max(
    fallbackSemanticCacheGeneration,
    generation
  );
  emitStructuredLog({
    level: 'info',
    component: 'cache',
    event: 'semantic_cache.purged',
    metadata: {
      l1Enabled: isProcessLocalL1CacheEnabled(),
      generation,
    },
    message: isProcessLocalL1CacheEnabled()
      ? `Semantic cache purged across L1 memory and L2 PostgreSQL (generation=${generation})`
      : `Semantic cache purged across shared L2 PostgreSQL (process-local L1 disabled, generation=${generation})`,
  });
}

export async function storeInSemanticCache(
  params: {
    query: string;
    role: RbacRole;
    searchMode?: HybridSearchMode;
    answer: string;
    sources: string[];
    confidence: number;
    toolCalls?: AgentToolInvocation[];
    expectedGeneration: number;
  },
  options?: SemanticCacheOptions
): Promise<{
  stored: boolean;
  staleGeneration?: boolean;
  generation?: number;
}> {
  if (params.sources.length === 0 && (params.toolCalls?.length ?? 0) === 0) {
    return { stored: false };
  }
  if (
    typeof params.expectedGeneration !== 'number' ||
    !Number.isSafeInteger(params.expectedGeneration) ||
    params.expectedGeneration < 1
  ) {
    emitStructuredLog({
      level: 'warn',
      component: 'cache',
      event: 'semantic_cache.write_rejected_invalid_generation',
      metadata: {
        role: params.role,
        searchMode: params.searchMode || 'hybrid_rrf',
      },
      message:
        'Rejected semantic cache write without a valid positive integer expectedGeneration',
    });
    return { stored: false, staleGeneration: true };
  }
  const role = params.role;
  const searchMode: HybridSearchMode = params.searchMode || 'hybrid_rrf';
  const normalizedQuery = normalizeCacheQueryText(params.query);
  const cacheKey = computeSemanticCacheKey({
    role,
    searchMode,
    query: params.query,
  });
  const localVec = computeDeterministicEmbedding(normalizedQuery, 64);
  const now = new Date();
  const l1Enabled = isProcessLocalL1CacheEnabled();
  const l1Store = options?.l1Store ?? memorySemanticCache;

  try {
    const txResult = await db.transaction(async (tx) => {
      // Acquire FOR SHARE lock on the dedicated 'global' generation row so concurrent
      // purges (which acquire an exclusive UPDATE lock on the same row before DELETE)
      // strictly serialize with cache writes across requests and instances.
      let [genRow] = await tx
        .select({ generation: semanticCacheGenerations.generation })
        .from(semanticCacheGenerations)
        .where(eq(semanticCacheGenerations.scope, SEMANTIC_CACHE_GLOBAL_SCOPE))
        .for('share');

      if (!genRow) {
        await tx
          .insert(semanticCacheGenerations)
          .values({
            scope: SEMANTIC_CACHE_GLOBAL_SCOPE,
            generation: 1,
            updatedAt: now,
          })
          .onConflictDoNothing({ target: semanticCacheGenerations.scope });

        [genRow] = await tx
          .select({ generation: semanticCacheGenerations.generation })
          .from(semanticCacheGenerations)
          .where(eq(semanticCacheGenerations.scope, SEMANTIC_CACHE_GLOBAL_SCOPE))
          .for('share');
      }

      if (!genRow) {
        throw new Error('Missing semantic_cache_generations global row inside transaction');
      }

      const currentGeneration = Number(genRow.generation);
      if (currentGeneration !== params.expectedGeneration) {
        return {
          stored: false as const,
          staleGeneration: true as const,
          generation: currentGeneration,
          upserted: null,
        };
      }

      const [upserted] = await tx
        .insert(semanticCache)
        .values({
          cacheKey,
          requiredRole: role,
          searchMode,
          cacheVersion: CACHE_SCHEMA_VERSION,
          queryText: normalizedQuery,
          queryEmbedding: localVec,
          answer: params.answer,
          sources: params.sources,
          confidence: params.confidence,
          toolCalls: params.toolCalls ?? [],
          hitCount: 1,
          lastHitAt: now,
        })
        .onConflictDoUpdate({
          target: semanticCache.cacheKey,
          set: {
            queryText: normalizedQuery,
            queryEmbedding: localVec,
            answer: params.answer,
            sources: params.sources,
            confidence: params.confidence,
            toolCalls: params.toolCalls ?? [],
            lastHitAt: now,
          },
        })
        .returning();

      return {
        stored: Boolean(upserted),
        staleGeneration: false as const,
        generation: currentGeneration,
        upserted: upserted ?? null,
      };
    });

    if (txResult.staleGeneration) {
      emitStructuredLog({
        level: 'info',
        component: 'cache',
        event: 'semantic_cache.write_skipped_stale_generation',
        metadata: {
          expectedGeneration: params.expectedGeneration,
          currentGeneration: txResult.generation,
          role,
          searchMode,
        },
        message: `Skipped stale semantic cache write (expected generation ${params.expectedGeneration}, current ${txResult.generation})`,
      });
      return {
        stored: false,
        staleGeneration: true,
        generation: txResult.generation,
      };
    }

    if (txResult.upserted && l1Enabled) {
      const upserted = txResult.upserted;
      l1Store.set(cacheKey, {
        id: upserted.id,
        cacheKey,
        requiredRole: role,
        searchMode,
        cacheVersion: CACHE_SCHEMA_VERSION,
        queryText: upserted.queryText,
        queryEmbedding: localVec,
        answer: upserted.answer,
        sources: upserted.sources,
        confidence: upserted.confidence,
        toolCalls: upserted.toolCalls || [],
        hitCount: upserted.hitCount,
        createdAt: upserted.createdAt,
        lastHitAt: upserted.lastHitAt,
      });
    }

    return {
      stored: txResult.stored,
      generation: txResult.generation,
    };
  } catch (error) {
    handlePersistenceFailure('storeInSemanticCache', error);
    if (params.expectedGeneration !== fallbackSemanticCacheGeneration) {
      return {
        stored: false,
        staleGeneration: true,
        generation: fallbackSemanticCacheGeneration,
      };
    }
    if (l1Enabled) {
      l1Store.set(cacheKey, {
        id: l1Store.size + 1,
        cacheKey,
        requiredRole: role,
        searchMode,
        cacheVersion: CACHE_SCHEMA_VERSION,
        queryText: normalizedQuery,
        queryEmbedding: localVec,
        answer: params.answer,
        sources: params.sources,
        confidence: params.confidence,
        toolCalls: params.toolCalls ?? [],
        hitCount: 1,
        createdAt: now,
        lastHitAt: now,
      });
      return { stored: true, generation: fallbackSemanticCacheGeneration };
    }
    return { stored: false, generation: fallbackSemanticCacheGeneration };
  }
}

export async function purgeSemanticCache(options?: SemanticCacheOptions) {
  let generation: number;
  try {
    generation = await db.transaction((tx) => purgeSemanticCacheInTx(tx));
  } catch (error) {
    handlePersistenceFailure('purgeSemanticCache', error);
    fallbackSemanticCacheGeneration += 1;
    generation = fallbackSemanticCacheGeneration;
  }
  finalizeSemanticCachePurge(generation, options);
  return { purged: true, generation };
}

/**
 * Mission 001.6 (AUD-002): RBAC-safe, metadata-only semantic cache telemetry.
 * - Never returns cached answer bodies, query embeddings, or raw document content.
 * - Managers receive ONLY aggregated non-Admin metrics (zero Admin entries or counts).
 * - Admins receive aggregated metrics across all tiers + redacted metadata-only entries.
 */
export async function getSemanticCacheTelemetry(role: RbacRole): Promise<{
  summary: SemanticCacheSummary;
  entries: SemanticCacheEntry[];
}> {
  const allowedTiers = getAllowedTiersForRole(role);
  const isAdmin = role === 'Admin';

  let rows: Array<{
    id: number;
    cacheKey: string;
    requiredRole: string;
    searchMode: string;
    cacheVersion: number;
    sources: string[];
    confidence: number;
    hitCount: number;
    createdAt: Date;
    lastHitAt: Date;
  }>;

  try {
    const dbRows = await db
      .select({
        id: semanticCache.id,
        cacheKey: semanticCache.cacheKey,
        requiredRole: semanticCache.requiredRole,
        searchMode: semanticCache.searchMode,
        cacheVersion: semanticCache.cacheVersion,
        sources: semanticCache.sources,
        confidence: semanticCache.confidence,
        hitCount: semanticCache.hitCount,
        createdAt: semanticCache.createdAt,
        lastHitAt: semanticCache.lastHitAt,
      })
      .from(semanticCache)
      .where(
        and(
          inArray(semanticCache.requiredRole, allowedTiers),
          eq(semanticCache.cacheVersion, CACHE_SCHEMA_VERSION)
        )
      )
      .orderBy(desc(semanticCache.lastHitAt))
      .limit(100);
    rows = dbRows;
  } catch (error) {
    handlePersistenceFailure('getSemanticCacheTelemetry', error);
    rows = Array.from(memorySemanticCache.values())
      .filter(
        (item) =>
          allowedTiers.includes(item.requiredRole) &&
          item.cacheVersion === CACHE_SCHEMA_VERSION
      )
      .sort((a, b) => b.lastHitAt.getTime() - a.lastHitAt.getTime());
  }

  const byRole: Record<string, number> = {
    Engineer: 0,
    Manager: 0,
    ...(isAdmin ? { Admin: 0 } : {}),
  };

  let totalHits = 0;
  for (const row of rows) {
    const tier = normalizeRbacRole(row.requiredRole);
    if (tier === 'Admin' && !isAdmin) continue;
    byRole[tier] = (byRole[tier] ?? 0) + 1;
    totalHits += row.hitCount || 0;
  }

  const summary: SemanticCacheSummary = {
    totalEntries: rows.length,
    totalHits,
    byRole,
  };

  if (!isAdmin) {
    return {
      summary,
      entries: [],
    };
  }

  const entries: SemanticCacheEntry[] = rows.slice(0, 20).map((row) => ({
    id: row.id,
    cacheKeyPrefix: row.cacheKey.slice(0, 12),
    requiredRole: normalizeRbacRole(row.requiredRole),
    searchMode: row.searchMode as HybridSearchMode,
    confidence: row.confidence,
    sourceCount: Array.isArray(row.sources) ? row.sources.length : 0,
    hitCount: row.hitCount,
    createdAt: row.createdAt.toISOString(),
    lastHitAt: row.lastHitAt.toISOString(),
  }));

  return { summary, entries };
}

export async function getDocumentsList(role: RbacRole) {
  const allowedTiers = getAllowedTiersForRole(role);
  try {
    await ensureSeedData();
    return await db
      .select()
      .from(documents)
      .where(inArray(documents.accessLevel, allowedTiers))
      .orderBy(desc(documents.createdAt));
  } catch (error) {
    handlePersistenceFailure('getDocumentsList', error);
    return fallbackStore.docs.filter((d) =>
      allowedTiers.includes(d.accessLevel)
    );
  }
}

/**
 * Mission 001.8 (NEW-006): Pre-computes embeddings outside the DB transaction, then inserts
 * the document row and all document_chunks atomically inside a PostgreSQL transaction.
 */
export async function ingestDocument(params: {
  title: string;
  sourceType: DocumentSourceType;
  sourceUrl?: string | null;
  accessLevel?: RbacRole;
  content: string;
  userId?: string | null;
  actor?: { uid: string; role: RbacRole };
}) {
  if (params.sourceType === 'github' || params.sourceType === 'gdrive') {
    throw new AuthorizationError(
      `RBAC Forbidden: Connector documents (${params.sourceType}) cannot be ingested via ingestDocument(). Use authorized connector sync/import routes backed by upsertConnectorDocument().`
    );
  }

  const chunks = splitIntoChunks(params.content);
  if (chunks.length === 0) {
    throw new Error('Document content cannot be empty.');
  }
  const accessLevel = normalizeRbacRole(params.accessLevel || 'Engineer');
  const cleanTitle = params.title.trim();
  const cleanUrl = params.sourceUrl?.trim() || null;

  // Pre-compute embeddings before opening DB transaction
  const preparedChunks: Array<{
    chunkIndex: number;
    content: string;
    embedding: number[];
    metadata: Record<string, unknown>;
  }> = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunkText = chunks[i];
    const embedding = await generateEmbedding(`${cleanTitle}\n${chunkText}`);
    preparedChunks.push({
      chunkIndex: i,
      content: chunkText,
      embedding,
      metadata: { title: cleanTitle, accessLevel },
    });
  }

  try {
    await ensureSeedData();

    const { createdDoc, purgedGeneration } = await db.transaction(async (tx) => {
      const [insertedDoc] = await tx
        .insert(documents)
        .values({
          userId: params.userId ?? null,
          title: cleanTitle,
          sourceType: params.sourceType,
          sourceUrl: cleanUrl,
          status: 'Indexed',
          accessLevel,
          chunkCount: preparedChunks.length,
          contentPreview: params.content.trim().slice(0, 260),
          metadata: { charLength: params.content.length, accessLevel },
        })
        .returning();

      if (preparedChunks.length > 0) {
        await tx.insert(documentChunks).values(
          preparedChunks.map((chunk) => ({
            documentId: insertedDoc.id,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            embedding: chunk.embedding,
            metadata: chunk.metadata,
          }))
        );
      }

      // Mission 001.8.7 (F-04): Atomically bump cache generation & purge L2 inside the
      // same transaction so document ingestion and cache invalidation cannot diverge.
      const generation = await purgeSemanticCacheInTx(tx);
      return { createdDoc: insertedDoc, purgedGeneration: generation };
    });

    finalizeSemanticCachePurge(purgedGeneration);
    return createdDoc;
  } catch (error) {
    if (error instanceof AuthorizationError || error instanceof DocumentConflictError) {
      throw error;
    }
    if (isPgUniqueViolation(error)) {
      throw new DocumentConflictError(
        `A ${params.sourceType} document with this sourceUrl already exists.`
      );
    }
    handlePersistenceFailure('ingestDocument', error);
    if (
      cleanUrl &&
      fallbackStore.docs.some(
        (d) => d.sourceType === params.sourceType && d.sourceUrl === cleanUrl
      )
    ) {
      throw new DocumentConflictError(
        `A ${params.sourceType} document with this sourceUrl already exists.`
      );
    }
    const newDoc: FallbackDocRow = {
      id: fallbackStore.getNextDocId(),
      userId: params.userId ?? null,
      title: cleanTitle,
      sourceType: params.sourceType,
      sourceUrl: cleanUrl,
      status: 'Indexed',
      accessLevel,
      chunkCount: preparedChunks.length,
      contentPreview: params.content.trim().slice(0, 260),
      metadata: { charLength: params.content.length, accessLevel },
      createdAt: new Date(),
    };
    fallbackStore.docs.unshift(newDoc);
    for (const chunk of preparedChunks) {
      fallbackStore.chunks.push({
        id: fallbackStore.getNextChunkId(),
        documentId: newDoc.id,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        embedding: chunk.embedding,
        metadata: chunk.metadata,
      });
    }
    await purgeSemanticCache();
    return newDoc;
  }
}

export async function deleteDocumentById(id: number) {
  try {
    const purgedGeneration = await db.transaction(async (tx) => {
      await tx.delete(documents).where(eq(documents.id, id));
      // Mission 001.8.7 (F-04): Delete document and invalidate semantic cache atomically
      // in one PostgreSQL transaction so deleted documents cannot be served from L2.
      return purgeSemanticCacheInTx(tx);
    });
    finalizeSemanticCachePurge(purgedGeneration);
  } catch (error) {
    handlePersistenceFailure('deleteDocumentById', error);
    const idx = fallbackStore.docs.findIndex((d) => d.id === id);
    if (idx >= 0) fallbackStore.docs.splice(idx, 1);
    await purgeSemanticCache();
  }
  return { deletedId: id };
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'how',
  'what',
  'where',
  'when',
  'why',
  'who',
  'can',
  'our',
  'are',
  'you',
  'from',
  'that',
  'this',
  'into',
]);

export function tokenizeForBm25(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

export interface CandidateChunkInput {
  chunkId: number;
  documentId: number;
  documentTitle: string;
  sourceType: string;
  accessLevel: string;
  content: string;
  embedding: number[];
}

export interface RankCandidateOptions {
  topK?: number;
  searchMode?: HybridSearchMode;
  role?: RbacRole;
  queryGeminiVec?: number[];
  queryLocalVec?: number[];
  rrfAlpha?: number;
  rrfK?: number;
  tauConf?: number;
  enforceConfidenceGate?: boolean;
}

/**
 * Phase 1 Modularized Retrieval & Ranking Engine
 * Supports 4 distinct experimental modes:
 * - "sparse_bm25" (or "bm25_lexical"): Pure Okapi BM25 lexical scoring (k1=1.5, b=0.75)
 * - "dense_vector" (or "vector_only"): Pure dense vector cosine similarity
 * - "linear_sum": Min-Max normalized linear combination (alpha=0.65)
 * - "hybrid_rrf": Weighted Reciprocal Rank Fusion RRF(q,c) = alpha/(60+rank_dense) + (1-alpha)/(60+rank_bm25) with alpha=0.65 + confidence abstention gate tau_conf
 */
export function rankCandidateChunks(
  query: string,
  rawCandidates: CandidateChunkInput[],
  options: RankCandidateOptions = {}
): (RetrievedChunk & { accessLevel: RbacRole; abstained?: boolean })[] {
  const {
    topK = 5,
    searchMode = 'hybrid_rrf',
    role = 'Engineer',
    queryGeminiVec,
    queryLocalVec: providedLocalVec,
    rrfAlpha = 0.65,
    rrfK = 60,
    tauConf = 0.26,
    enforceConfidenceGate = false,
  } = options;

  // Step 1: Pre-Retrieval RBAC Candidate Filtering C_adm(r_u)
  const allowedTiers = new Set<RbacRole>(getAllowedTiersForRole(role));
  const admissibleChunks = rawCandidates.filter((row) =>
    allowedTiers.has(normalizeRbacRole(row.accessLevel))
  );

  if (admissibleChunks.length === 0) return [];

  const queryLocalVec =
    providedLocalVec || computeDeterministicEmbedding(query, 64);
  const effectiveGeminiVec = queryGeminiVec || queryLocalVec;
  const queryTokens = tokenizeForBm25(query);

  const N = admissibleChunks.length;
  const tokenizedDocs = admissibleChunks.map((row) =>
    tokenizeForBm25(`${row.documentTitle} ${row.content}`)
  );
  const totalLength = tokenizedDocs.reduce((acc, d) => acc + d.length, 0);
  const avgdl = Math.max(1, totalLength / N);

  const docFreq = new Map<string, number>();
  for (const qToken of new Set(queryTokens)) {
    let df = 0;
    for (const docTokens of tokenizedDocs) {
      if (docTokens.some((dt) => dt === qToken)) {
        df += 1;
      }
    }
    docFreq.set(qToken, df);
  }

  const k1 = 1.5;
  const b = 0.75;

  const rawScored = admissibleChunks.map((row, idx) => {
    const storedVec = Array.isArray(row.embedding) ? row.embedding : [];
    const refVec =
      storedVec.length === effectiveGeminiVec.length
        ? effectiveGeminiVec
        : queryLocalVec;

    const vectorScore = Math.max(
      0,
      Math.min(0.99, cosineSimilarity(refVec, storedVec))
    );

    const docTokens = tokenizedDocs[idx];
    const dl = docTokens.length;
    const matchedTerms: string[] = [];
    let rawBm25 = 0;
    let exactTechnicalMatches = 0;

    for (const qToken of new Set(queryTokens)) {
      const exactTf = docTokens.filter((dt) => dt === qToken).length;

      if (exactTf > 0) {
        matchedTerms.push(qToken);
        const df = docFreq.get(qToken) || 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const num = exactTf * (k1 + 1);
        const denom = exactTf + k1 * (1 - b + b * (dl / avgdl));
        rawBm25 += idf * (num / denom);

        if (/[-_0-9]/.test(qToken) || qToken.startsWith('err')) {
          rawBm25 += 2.2;
          exactTechnicalMatches += 1;
        }
      }
    }

    const bm25Score = Math.min(
      0.99,
      Number((rawBm25 / (rawBm25 + 2.2)).toFixed(4))
    );

    return {
      chunkId: row.chunkId,
      documentId: row.documentId,
      documentTitle: row.documentTitle,
      sourceType: row.sourceType,
      accessLevel: normalizeRbacRole(row.accessLevel),
      content: row.content,
      vectorScore,
      rawBm25,
      bm25Score,
      exactTechnicalMatches,
      matchedTerms,
      vectorRank: N + 1,
      bm25Rank: N + 1,
    };
  });

  // Dense ranking (1..N)
  const byVector = [...rawScored].sort(
    (a, b) => b.vectorScore - a.vectorScore || a.chunkId - b.chunkId
  );
  byVector.forEach((item, rankIdx) => {
    item.vectorRank = rankIdx + 1;
  });

  // Sparse BM25 ranking (only rank items with rawBm25 > 0; zero-overlap items receive tail rank N + 1)
  const byBm25 = [...rawScored].sort(
    (a, b) => b.rawBm25 - a.rawBm25 || a.chunkId - b.chunkId
  );
  byBm25.forEach((item, rankIdx) => {
    item.bm25Rank = item.rawBm25 > 0 ? rankIdx + 1 : N + 1;
  });

  // Min-max bounds for linear_sum mode
  const denseValues = rawScored.map((r) => r.vectorScore);
  const bm25Values = rawScored.map((r) => r.bm25Score);
  const minDense = Math.min(...denseValues);
  const maxDense = Math.max(...denseValues);
  const minBm25 = Math.min(...bm25Values);
  const maxBm25 = Math.max(...bm25Values);

  const maxPossibleRrf = rrfAlpha / (rrfK + 1) + (1 - rrfAlpha) / (rrfK + 1);

  const fused = rawScored.map((item) => {
    // Weighted RRF: RRF(q, c) = alpha / (60 + rank_dense) + (1 - alpha) / (60 + rank_bm25)
    const rawRrf =
      rrfAlpha / (rrfK + item.vectorRank) +
      (1 - rrfAlpha) / (rrfK + item.bm25Rank);
    const normalizedRrf = Math.min(0.99, rawRrf / maxPossibleRrf);

    // Min-Max Normalized Linear Combination: S_lin = alpha * S_hat_dense + (1 - alpha) * S_hat_bm25
    const normDense =
      maxDense - minDense > 1e-6
        ? (item.vectorScore - minDense) / (maxDense - minDense)
        : item.vectorScore;
    const normBm25 =
      maxBm25 - minBm25 > 1e-6
        ? (item.bm25Score - minBm25) / (maxBm25 - minBm25)
        : item.bm25Score;
    const linearSumScore = Math.min(
      0.99,
      rrfAlpha * normDense + (1 - rrfAlpha) * normBm25
    );

    // Evidence-calibrated Hybrid RRF score
    const evidenceScore = 0.55 * item.vectorScore + 0.45 * item.bm25Score;
    const calibratedHybridScore = Math.min(
      0.99,
      normalizedRrf * 0.42 +
        evidenceScore * 0.58 +
        (item.exactTechnicalMatches > 0 ? 0.14 : 0)
    );

    let finalSimilarity: number;
    if (searchMode === 'dense_vector' || searchMode === 'vector_only') {
      finalSimilarity = item.vectorScore;
    } else if (searchMode === 'sparse_bm25' || searchMode === 'bm25_lexical') {
      finalSimilarity = item.bm25Score;
    } else if (searchMode === 'linear_sum') {
      finalSimilarity = linearSumScore;
    } else {
      finalSimilarity = calibratedHybridScore;
    }

    return {
      chunkId: item.chunkId,
      documentId: item.documentId,
      documentTitle: item.documentTitle,
      sourceType: item.sourceType,
      accessLevel: item.accessLevel,
      content: item.content,
      similarity: Number(finalSimilarity.toFixed(4)),
      vectorScore: Number(item.vectorScore.toFixed(4)),
      bm25Score: Number(item.bm25Score.toFixed(4)),
      rrfScore: Number(normalizedRrf.toFixed(4)),
      matchedTerms: item.matchedTerms,
    };
  });

  fused.sort((a, b) => b.similarity - a.similarity || a.chunkId - b.chunkId);

  // Step 4: Confidence Abstention Gate (tau_conf) for hybrid_rrf
  if (
    enforceConfidenceGate &&
    searchMode === 'hybrid_rrf' &&
    fused.length > 0
  ) {
    const topCandidate = fused[0];
    const topEvidence =
      0.55 * topCandidate.vectorScore + 0.45 * topCandidate.bm25Score;
    const hasExactTechnicalToken = topCandidate. matchedTerms.some(
      (t) => /[-_0-9]/.test(t) || t.startsWith('err')
    );
    if (
      topEvidence < tauConf ||
      (topCandidate.vectorScore < 0.48 &&
        !hasExactTechnicalToken &&
        topCandidate.bm25Score < 0.68)
    ) {
      return [];
    }
  }

  return fused.slice(0, topK);
}

export async function searchKnowledgeChunks(
  query: string,
  topK = 4,
  searchMode: HybridSearchMode = 'hybrid_rrf',
  role: RbacRole = 'Engineer'
): Promise<(RetrievedChunk & { accessLevel: RbacRole })[]> {
  const allowedTiers = getAllowedTiersForRole(role);
  let allChunks: CandidateChunkInput[];

  try {
    await ensureSeedData();
    const dbRows = await db
      .select({
        chunkId: documentChunks.id,
        documentId: documentChunks.documentId,
        content: documentChunks.content,
        embedding: documentChunks.embedding,
        documentTitle: documents.title,
        sourceType: documents.sourceType,
        accessLevel: documents.accessLevel,
      })
      .from(documentChunks)
      .innerJoin(documents, eq(documentChunks.documentId, documents.id))
      .where(inArray(documents.accessLevel, allowedTiers));

    allChunks = dbRows.map((r) => ({
      chunkId: r.chunkId,
      documentId: r.documentId,
      content: r.content,
      embedding: Array.isArray(r.embedding) ? r.embedding : [],
      documentTitle: r.documentTitle,
      sourceType: r.sourceType,
      accessLevel: r.accessLevel,
    }));
  } catch (error) {
    handlePersistenceFailure('searchKnowledgeChunks', error);
    const docMap = new Map(fallbackStore.docs.map((d) => [d.id, d]));
    const mapped: CandidateChunkInput[] = [];
    for (const c of fallbackStore.chunks) {
      const d = docMap.get(c.documentId);
      if (d && allowedTiers.includes(d.accessLevel)) {
        mapped.push({
          chunkId: c.id,
          documentId: c.documentId,
          content: c.content,
          embedding: c.embedding,
          documentTitle: d.title,
          sourceType: d.sourceType,
          accessLevel: d.accessLevel,
        });
      }
    }
    allChunks = mapped;
  }

  if (allChunks.length === 0) return [];

  const queryGeminiVec = await generateEmbedding(query);
  const queryLocalVec = computeDeterministicEmbedding(query, 64);

  return rankCandidateChunks(query, allChunks, {
    topK,
    searchMode,
    role,
    queryGeminiVec,
    queryLocalVec,
    rrfAlpha: 0.65,
    rrfK: 60,
    tauConf: 0.26,
    enforceConfidenceGate: false,
  });
}

export interface QueryLogActor {
  uid: string;
  role: RbacRole;
}

/**
 * Mission 001.8 (NEW-002 & Decision 3): Centralized SQL access predicate for `query_logs`
 * across `/api/logs`, `/api/logs/break-glass`, and `/api/overview`.
 * - Admin (Option B): org-wide metadata visibility (redacted by default for non-self/legacy
 *   rows; unredacted only via audited break-glass endpoint).
 * - Manager (Option 1): strictly own queries (`user_uid = actor.uid`) AND tier IN ('Engineer', 'Manager').
 * - Engineer: strictly own queries (`user_uid = actor.uid`) AND tier = 'Engineer'.
 * Legacy / Slack rows where `user_uid IS NULL` are NEVER visible to Engineer or Manager.
 */
export function buildQueryLogAccessCondition(actor: QueryLogActor) {
  if (actor.role === 'Admin') {
    return undefined;
  }
  const allowedTiers = getAllowedTiersForRole(actor.role);
  return and(
    eq(queryLogs.userUid, actor.uid),
    inArray(queryLogs.requiredRole, allowedTiers)
  );
}

function isQueryLogVisibleToActor(
  row: { userUid?: string | null; requiredRole: string },
  actor: QueryLogActor
): boolean {
  if (actor.role === 'Admin') return true;
  if (!row.userUid || row.userUid !== actor.uid) return false;
  return getAllowedTiersForRole(actor.role).includes(
    normalizeRbacRole(row.requiredRole)
  );
}

export const REDACTED_QUERY_PLACEHOLDER =
  '[Redacted — Admin break-glass required to inspect non-self or legacy/Slack query]';
export const REDACTED_ANSWER_PLACEHOLDER =
  '[Redacted — Admin break-glass required to inspect non-self or legacy/Slack response]';

function formatQueryLogForActor<
  T extends {
    userUid?: string | null;
    query: string;
    answer: string;
    sources: string[];
    toolCalls: AgentToolInvocation[];
  },
>(
  row: T,
  actor: QueryLogActor,
  options?: { breakGlass?: boolean }
): T & { redacted: boolean; legacyOwner: boolean } {
  const legacyOwner = !row.userUid;
  const shouldRedact =
    actor.role === 'Admin' &&
    !options?.breakGlass &&
    row.userUid !== actor.uid;

  if (!shouldRedact) {
    return {
      ...row,
      redacted: false,
      legacyOwner,
    };
  }

  return {
    ...row,
    query: REDACTED_QUERY_PLACEHOLDER,
    answer: REDACTED_ANSWER_PLACEHOLDER,
    sources: [],
    toolCalls: [],
    redacted: true,
    legacyOwner,
  };
}

export async function recordQueryLog(entry: {
  userUid?: string | null;
  userHandle?: string;
  channel?: string;
  query: string;
  answer: string;
  sources: string[];
  confidence: number;
  latencyMs: number;
  resolved?: boolean;
  cacheHit?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  searchMode?: string;
  requiredRole?: RbacRole;
  toolCalls?: AgentToolInvocation[];
}) {
  try {
    const [created] = await db
      .insert(queryLogs)
      .values({
        userUid: entry.userUid ?? null,
        userHandle: entry.userHandle || '@workspace-engineer',
        channel: entry.channel || 'Playground',
        query: entry.query,
        answer: entry.answer,
        sources: entry.sources,
        sourcesCited: entry.sources.length,
        confidence: entry.confidence,
        latencyMs: entry.latencyMs,
        resolved:
          entry.resolved ??
          (entry.sources.length > 0 || (entry.toolCalls?.length ?? 0) > 0),
        cacheHit: entry.cacheHit ?? false,
        promptTokens: entry.promptTokens ?? 0,
        completionTokens: entry.completionTokens ?? 0,
        totalTokens: entry.totalTokens ?? 0,
        searchMode: entry.searchMode || 'hybrid_rrf',
        requiredRole: entry.requiredRole || 'Engineer',
        toolCalls: entry.toolCalls ?? [],
      })
      .returning();
    return created;
  } catch (error) {
    handlePersistenceFailure('recordQueryLog', error);
    const fallbackItem = {
      id: fallbackStore.logs.length + 1,
      userUid: entry.userUid ?? null,
      userHandle: entry.userHandle || '@workspace-engineer',
      channel: entry.channel || 'Playground',
      query: entry.query,
      answer: entry.answer,
      sources: entry.sources,
      sourcesCited: entry.sources.length,
      confidence: entry.confidence,
      latencyMs: entry.latencyMs,
      resolved:
        entry.resolved ??
        (entry.sources.length > 0 || (entry.toolCalls?.length ?? 0) > 0),
      cacheHit: entry.cacheHit ?? false,
      promptTokens: entry.promptTokens ?? 0,
      completionTokens: entry.completionTokens ?? 0,
      totalTokens: entry.totalTokens ?? 0,
      searchMode: entry.searchMode || 'hybrid_rrf',
      requiredRole: (entry.requiredRole || 'Engineer') as RbacRole,
      toolCalls: entry.toolCalls ?? [],
      createdAt: new Date(),
    };
    fallbackStore.logs.unshift(fallbackItem as never);
    return fallbackItem;
  }
}

export async function getRecentQueryLogs(
  actor: QueryLogActor,
  options?: { breakGlass?: boolean; limit?: number }
) {
  const accessCondition = buildQueryLogAccessCondition(actor);
  const limit = Math.max(1, Math.min(50, options?.limit ?? 50));
  const breakGlass = actor.role === 'Admin' && Boolean(options?.breakGlass);
  try {
    await ensureSeedData();
    const baseQuery = db.select().from(queryLogs);
    const filteredQuery = accessCondition
      ? baseQuery.where(accessCondition)
      : baseQuery;
    const rows = await filteredQuery
      .orderBy(desc(queryLogs.createdAt))
      .limit(limit);
    return rows.map((row) =>
      formatQueryLogForActor(row, actor, { breakGlass })
    );
  } catch (error) {
    handlePersistenceFailure('getRecentQueryLogs', error);
    return fallbackStore.logs
      .filter((l) => isQueryLogVisibleToActor(l, actor))
      .slice(0, limit)
      .map((row) => formatQueryLogForActor(row, actor, { breakGlass }));
  }
}

export async function getAgentSettingsList() {
  try {
    await ensureSeedData();
    return await db.select().from(agentSettings).orderBy(agentSettings.id);
  } catch (error) {
    handlePersistenceFailure('getAgentSettingsList', error);
    return fallbackStore.settings;
  }
}

export async function updateAgentSettingByKey(key: string, enabled: boolean) {
  try {
    const [updated] = await db
      .update(agentSettings)
      .set({ enabled, updatedAt: new Date() })
      .where(eq(agentSettings.key, key))
      .returning();
    return updated;
  } catch (error) {
    handlePersistenceFailure('updateAgentSettingByKey', error);
    const found = fallbackStore.settings.find((s) => s.key === key);
    if (found) {
      found.enabled = enabled;
      found.updatedAt = new Date();
    }
    return found;
  }
}

export async function getOverviewPayload(actor: QueryLogActor) {
  const allowedTiers = getAllowedTiersForRole(actor.role);
  const queryLogCondition = buildQueryLogAccessCondition(actor);
  try {
    await ensureSeedData();

    const logsBaseQuery = db.select().from(queryLogs);
    const scopedLogsQuery = queryLogCondition
      ? logsBaseQuery.where(queryLogCondition)
      : logsBaseQuery;

    const [allDocs, rawLogs, settings, cacheEntries] = await Promise.all([
      db
        .select()
        .from(documents)
        .where(inArray(documents.accessLevel, allowedTiers))
        .orderBy(desc(documents.createdAt)),
      scopedLogsQuery.orderBy(desc(queryLogs.createdAt)).limit(30),
      db.select().from(agentSettings).orderBy(agentSettings.id),
      db
        .select({ id: semanticCache.id })
        .from(semanticCache)
        .where(
          and(
            inArray(semanticCache.requiredRole, allowedTiers),
            eq(semanticCache.cacheVersion, CACHE_SCHEMA_VERSION)
          )
        )
        .orderBy(desc(semanticCache.lastHitAt))
        .limit(50),
    ]);

    const allLogs = rawLogs.map((row) =>
      formatQueryLogForActor(row, actor, { breakGlass: false })
    );

    const totalChunks = allDocs.reduce((acc, doc) => acc + doc.chunkCount, 0);

    const avgConfidence =
      allLogs.length > 0
        ? Number(
            (
              allLogs.reduce((acc, l) => acc + l.confidence, 0) / allLogs.length
            ).toFixed(1)
          )
        : 94.5;

    const avgLatencyMs =
      allLogs.length > 0
        ? Math.round(
            allLogs.reduce((acc, l) => acc + l.latencyMs, 0) / allLogs.length
          )
        : 820;

    return {
      stats: {
        totalDocuments: allDocs.length,
        totalChunks,
        totalQueries: allLogs.length,
        avgConfidence,
        avgLatencyMs,
        cachedQueriesCount: cacheEntries.length,
      },
      recentDocuments: allDocs.slice(0, 6),
      recentLogs: allLogs.slice(0, 8),
      settings,
      activeRole: actor.role,
    };
  } catch (error) {
    handlePersistenceFailure('getOverviewPayload', error);
    const allDocs = fallbackStore.docs.filter((d) =>
      allowedTiers.includes(d.accessLevel)
    );
    const allLogs = fallbackStore.logs
      .filter((l) => isQueryLogVisibleToActor(l, actor))
      .map((row) => formatQueryLogForActor(row, actor, { breakGlass: false }));
    const scopedCacheCount = Array.from(memorySemanticCache.values()).filter(
      (c) =>
        allowedTiers.includes(c.requiredRole) &&
        c.cacheVersion === CACHE_SCHEMA_VERSION
    ).length;
    const totalChunks = allDocs.reduce((acc, doc) => acc + doc.chunkCount, 0);
    return {
      stats: {
        totalDocuments: allDocs.length,
        totalChunks,
        totalQueries: allLogs.length,
        avgConfidence: 96.0,
        avgLatencyMs: 840,
        cachedQueriesCount: scopedCacheCount,
      },
      recentDocuments: allDocs.slice(0, 6),
      recentLogs: allLogs.slice(0, 8),
      settings: fallbackStore.settings,
      activeRole: actor.role,
    };
  }
}

function buildCohortSummaries(
  tracks: OnboardingTrackItem[],
  progressRows: Array<{
    userUid: string | null;
    userHandle: string;
    displayName: string;
    engineerRole: string;
    trackId: number;
    completed: boolean;
    completedAt: Date | null;
    assignedBy: string;
    notes: string | null;
    updatedAt: Date | null;
  }>
): EngineerCohortSummary[] {
  const groupMap = new Map<
    string,
    {
      userUid: string | null;
      userHandle: string;
      displayName: string;
      engineerRole: string;
      lastUpdatedAt: string | null;
      progressByTrackId: Record<number, UserMilestoneProgress>;
    }
  >();

  for (const row of progressRows) {
    const groupKey = row.userUid
      ? `uid:${row.userUid}`
      : `handle:${row.userHandle.toLowerCase()}`;
    let entry = groupMap.get(groupKey);
    if (!entry) {
      entry = {
        userUid: row.userUid,
        userHandle: row.userHandle,
        displayName: row.displayName,
        engineerRole: row.engineerRole,
        lastUpdatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
        progressByTrackId: {},
      };
      groupMap.set(groupKey, entry);
    }

    if (
      row.updatedAt &&
      (!entry.lastUpdatedAt ||
        row.updatedAt.toISOString() > entry.lastUpdatedAt)
    ) {
      entry.lastUpdatedAt = row.updatedAt.toISOString();
    }

    entry.progressByTrackId[row.trackId] = {
      trackId: row.trackId,
      completed: row.completed,
      completedAt: row.completedAt ? row.completedAt.toISOString() : null,
      assignedBy: row.assignedBy,
      notes: row.notes,
    };
  }

  const day1Tracks = tracks.filter((t) => t.phase === 'Day 1');
  const week1Tracks = tracks.filter((t) => t.phase === 'Week 1');
  const month1Tracks = tracks.filter((t) => t.phase === 'Month 1');

  return Array.from(groupMap.values()).map((eng) => {
    const countCompleted = (subset: OnboardingTrackItem[]) =>
      subset.filter((t) => eng.progressByTrackId[t.id]?.completed).length;

    const completedCount = countCompleted(tracks);
    const totalCount = tracks.length;
    const completionRate =
      totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

    return {
      userUid: eng.userUid ?? undefined,
      userHandle: eng.userHandle,
      displayName: eng.displayName,
      engineerRole: eng.engineerRole,
      completedCount,
      totalCount,
      completionRate,
      day1Completed: countCompleted(day1Tracks),
      day1Total: day1Tracks.length,
      week1Completed: countCompleted(week1Tracks),
      week1Total: week1Tracks.length,
      month1Completed: countCompleted(month1Tracks),
      month1Total: month1Tracks.length,
      lastUpdatedAt: eng.lastUpdatedAt,
      progressByTrackId: eng.progressByTrackId,
    };
  });
}

/**
 * Mission 001.6 (AUD-013): Immutable userUid-isolated Onboarding Checklists & Manager Cohort Queries.
 * - Engineers strictly see ONLY rows matching their immutable `userUid` (NEVER email local-part).
 * - Never falls back to `fullCohort.slice(0, 1)`; missing progress returns `cohort: []`.
 */
export async function getOnboardingPayload(params: {
  userUid: string;
  userHandle: string;
  role: RbacRole;
}): Promise<OnboardingPayload> {
  const { userUid, userHandle, role } = params;
  try {
    await ensureSeedData();

    const rawTracks = await db
      .select()
      .from(onboardingTracks)
      .orderBy(asc(onboardingTracks.sortOrder), asc(onboardingTracks.id));

    const tracks: OnboardingTrackItem[] = rawTracks.map((t) => ({
      id: t.id,
      phase: (t.phase as OnboardingPhase) || 'Day 1',
      title: t.title,
      description: t.description,
      category: t.category,
      targetRole: normalizeRbacRole(t.targetRole),
      linkedDocTitle: t.linkedDocTitle,
      verificationPrompt: t.verificationPrompt,
      estimatedMinutes: t.estimatedMinutes,
      sortOrder: t.sortOrder,
      createdAt: t.createdAt.toISOString(),
    }));

    const scopedProgress =
      role === 'Engineer'
        ? await db
            .select()
            .from(userProgress)
            .where(eq(userProgress.userUid, userUid))
        : await db.select().from(userProgress);

    const cohort = buildCohortSummaries(tracks, scopedProgress);

    return {
      activeUserUid: userUid,
      activeUserHandle: userHandle,
      activeRole: role,
      tracks,
      cohort,
    };
  } catch (error) {
    handlePersistenceFailure('getOnboardingPayload', error);
    const tracks: OnboardingTrackItem[] = fallbackStore.tracks.map((t) => ({
      id: t.id,
      phase: t.phase,
      title: t.title,
      description: t.description,
      category: t.category,
      targetRole: t.targetRole,
      linkedDocTitle: t.linkedDocTitle,
      verificationPrompt: t.verificationPrompt,
      estimatedMinutes: t.estimatedMinutes,
      sortOrder: t.sortOrder,
      createdAt: t.createdAt.toISOString(),
    }));

    const scopedProgress =
      role === 'Engineer'
        ? fallbackStore.progress.filter((p) => p.userUid === userUid)
        : fallbackStore.progress;

    const cohort = buildCohortSummaries(tracks, scopedProgress);

    return {
      activeUserUid: userUid,
      activeUserHandle: userHandle,
      activeRole: role,
      tracks,
      cohort,
    };
  }
}

export async function toggleOnboardingMilestone(params: {
  userUid?: string | null;
  userHandle: string;
  displayName?: string;
  engineerRole?: string;
  trackId: number;
  completed: boolean;
  assignedBy?: string;
  notes?: string | null;
}) {
  try {
    await ensureSeedData();
    const existing = params.userUid
      ? await db
          .select()
          .from(userProgress)
          .where(
            and(
              eq(userProgress.userUid, params.userUid),
              eq(userProgress.trackId, params.trackId)
            )
          )
          .limit(1)
      : await db
          .select()
          .from(userProgress)
          .where(
            and(
              eq(userProgress.userHandle, params.userHandle),
              isNull(userProgress.userUid),
              eq(userProgress.trackId, params.trackId)
            )
          )
          .limit(1);

    if (existing.length > 0) {
      const [updated] = await db
        .update(userProgress)
        .set({
          completed: params.completed,
          completedAt: params.completed ? new Date() : null,
          notes:
            params.notes !== undefined ? params.notes : existing[0].notes,
          updatedAt: new Date(),
        })
        .where(eq(userProgress.id, existing[0].id))
        .returning();

      return updated;
    }

    const [inserted] = await db
      .insert(userProgress)
      .values({
        userUid: params.userUid ?? null,
        userHandle: params.userHandle,
        displayName: params.displayName || params.userHandle.replace(/^@/, ''),
        engineerRole: params.engineerRole || 'Software Engineer',
        trackId: params.trackId,
        completed: params.completed,
        completedAt: params.completed ? new Date() : null,
        assignedBy: params.assignedBy || '@elena.rostova',
        notes: params.notes ?? null,
      })
      .returning();

    return inserted;
  } catch (error) {
    handlePersistenceFailure('toggleOnboardingMilestone', error);
    const matchIndex = fallbackStore.progress.findIndex((p) =>
      params.userUid
        ? p.userUid === params.userUid && p.trackId === params.trackId
        : p.userUid === null &&
          p.userHandle === params.userHandle &&
          p.trackId === params.trackId
    );
    if (matchIndex >= 0) {
      const current = fallbackStore.progress[matchIndex];
      const updated = {
        ...current,
        completed: params.completed,
        completedAt: params.completed ? new Date() : null,
        notes: params.notes !== undefined ? params.notes : current.notes,
        updatedAt: new Date(),
      };
      fallbackStore.progress[matchIndex] = updated;
      return updated;
    }

    const inserted = {
      id: fallbackStore.getNextProgId(),
      userUid: params.userUid ?? null,
      userHandle: params.userHandle,
      displayName: params.displayName || params.userHandle.replace(/^@/, ''),
      engineerRole: params.engineerRole || 'Software Engineer',
      trackId: params.trackId,
      completed: params.completed,
      completedAt: params.completed ? new Date() : null,
      assignedBy: params.assignedBy || '@elena.rostova',
      notes: params.notes ?? null,
      updatedAt: new Date(),
    };
    fallbackStore.progress.push(inserted);
    return inserted;
  }
}

export async function createOnboardingTrack(params: {
  phase: OnboardingPhase;
  title: string;
  description: string;
  category: string;
  targetRole: RbacRole;
  linkedDocTitle?: string | null;
  verificationPrompt?: string | null;
  estimatedMinutes: number;
}) {
  try {
    await ensureSeedData();
    const existingTracks = await db.select().from(onboardingTracks);
    const maxSort = existingTracks.reduce(
      (max, t) => Math.max(max, t.sortOrder),
      0
    );

    const [created] = await db
      .insert(onboardingTracks)
      .values({
        phase: params.phase,
        title: params.title.trim(),
        description: params.description.trim(),
        category: params.category.trim(),
        targetRole: params.targetRole,
        linkedDocTitle: params.linkedDocTitle?.trim() || null,
        verificationPrompt: params.verificationPrompt?.trim() || null,
        estimatedMinutes: params.estimatedMinutes,
        sortOrder: maxSort + 1,
      })
      .returning();

    return created;
  } catch (error) {
    handlePersistenceFailure('createOnboardingTrack', error);
    const created = {
      id: fallbackStore.tracks.length + 1,
      phase: params.phase,
      title: params.title.trim(),
      description: params.description.trim(),
      category: params.category.trim(),
      targetRole: params.targetRole,
      linkedDocTitle: params.linkedDocTitle?.trim() || '',
      verificationPrompt: params.verificationPrompt?.trim() || '',
      estimatedMinutes: params.estimatedMinutes,
      sortOrder: fallbackStore.tracks.length + 1,
      createdAt: new Date(),
    };
    fallbackStore.tracks.push(created);
    return created;
  }
}

export interface ConnectorActorContext {
  uid: string;
  role: RbacRole;
  isSystemWebhook?: boolean;
}

export interface UpsertConnectorDocumentResult {
  documentId: number;
  title: string;
  accessLevel: RbacRole;
  chunksUpserted: number;
  action: 'inserted' | 'updated';
  adminOverride: boolean;
  reclassified: boolean;
  previousOwnerUid: string | null;
  previousAccessLevel: RbacRole | null;
}

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; cause?: { code?: string } };
  return err.code === '23505' || err.cause?.code === '23505';
}

/**
 * Mission 001.8 (Target A / Decision 2): Data-plane RBAC & owner-enforced transactional connector upsert.
 * - Matches strictly on composite `(source_type, source_url)` backed by partial unique index
 *   `documents_source_type_url_uidx` with row-level `FOR UPDATE` locking.
 * - Enforces owner-only Manager updates: Managers may ONLY update connector documents they own
 *   (`existingDoc.userId === actor.uid`) and may never downgrade classification or touch Admin docs.
 * - System webhooks (`isSystemWebhook: true`) may ONLY write `github` Engineer-tier documents owned
 *   by `'webhook:github'` or legacy `null` (never overwriting user-owned or privileged docs).
 * - Admin overrides of another user's document or tier reclassification are permitted explicitly
 *   and returned with `adminOverride` / `reclassified` flags for mandatory audit logging, while
 *   preserving original `userId` provenance.
 */
export async function upsertConnectorDocument(params: {
  title: string;
  sourceType: 'github' | 'gdrive';
  sourceUrl: string;
  accessLevel?: RbacRole;
  content: string;
  userId?: string | null;
  actor: ConnectorActorContext;
  metadata?: Record<string, unknown>;
}): Promise<UpsertConnectorDocumentResult> {
  const chunks = splitIntoChunks(params.content, CHUNK_SIZE, CHUNK_OVERLAP);
  if (chunks.length === 0) {
    throw new Error('Connector document content cannot be empty.');
  }
  const requestedLevel = normalizeRbacRole(params.accessLevel || 'Engineer');
  const actorRole = normalizeRbacRole(params.actor.role);
  const isSystemWebhook = Boolean(params.actor.isSystemWebhook);
  const cleanTitle = params.title.trim();
  const cleanUrl = params.sourceUrl.trim();

  if (isSystemWebhook) {
    if (params.sourceType !== 'github' || requestedLevel !== 'Engineer') {
      throw new AuthorizationError(
        'RBAC Forbidden: System webhooks may only upsert Engineer-tier GitHub documents.'
      );
    }
  }

  // Enforce ceiling check before any DB/embedding work
  if (requestedLevel === 'Admin' && actorRole !== 'Admin') {
    throw new AuthorizationError(
      'RBAC Forbidden: Only Admin actors may create or classify Admin-tier connector documents.'
    );
  }
  if (!canAccessTier(actorRole, requestedLevel)) {
    throw new AuthorizationError(
      `RBAC Forbidden: Actor role (${actorRole}) cannot write document at ${requestedLevel} classification.`
    );
  }

  // Pre-compute embeddings outside DB transaction to keep lock duration minimal
  const preparedChunks: Array<{
    chunkIndex: number;
    content: string;
    embedding: number[];
    metadata: Record<string, unknown>;
  }> = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunkText = chunks[i];
    const embedding = await generateEmbedding(`${cleanTitle}\n${chunkText}`);
    preparedChunks.push({
      chunkIndex: i,
      content: chunkText,
      embedding,
      metadata: {
        title: cleanTitle,
        sourceType: params.sourceType,
        sourceUrl: cleanUrl,
      },
    });
  }

  const authorizeExistingDocumentUpdate = (existingDoc: {
    userId: string | null;
    accessLevel: string;
  }): {
    finalAccessLevel: RbacRole;
    adminOverride: boolean;
    reclassified: boolean;
    previousOwnerUid: string | null;
    previousAccessLevel: RbacRole;
  } => {
    const existingLevel = normalizeRbacRole(existingDoc.accessLevel);
    const existingOwner = existingDoc.userId ?? null;

    if (isSystemWebhook) {
      if (existingLevel !== 'Engineer') {
        throw new AuthorizationError(
          `RBAC Forbidden: System webhook cannot overwrite an existing ${existingLevel}-classified document.`
        );
      }
      if (existingOwner !== null && existingOwner !== 'webhook:github') {
        throw new AuthorizationError(
          'RBAC Forbidden: System webhook cannot overwrite a user-owned connector document.'
        );
      }
      return {
        finalAccessLevel: 'Engineer',
        adminOverride: false,
        reclassified: false,
        previousOwnerUid: existingOwner,
        previousAccessLevel: existingLevel,
      };
    }

    if (actorRole === 'Admin') {
      const adminOverride = existingOwner !== params.actor.uid;
      const reclassified = requestedLevel !== existingLevel;
      return {
        finalAccessLevel: requestedLevel,
        adminOverride,
        reclassified,
        previousOwnerUid: existingOwner,
        previousAccessLevel: existingLevel,
      };
    }

    // Non-Admin (Manager / Engineer): enforce strict tier + non-downgrade + owner-only updates
    if (!canAccessTier(actorRole, existingLevel)) {
      throw new AuthorizationError(
        `RBAC Forbidden: Actor role (${actorRole}) cannot overwrite an existing ${existingLevel}-classified document.`
      );
    }
    if (!canAccessTier(requestedLevel, existingLevel)) {
      throw new AuthorizationError(
        `RBAC Forbidden: Actor role (${actorRole}) cannot downgrade document classification from ${existingLevel} to ${requestedLevel}.`
      );
    }
    if (!existingOwner || existingOwner !== params.actor.uid) {
      throw new AuthorizationError(
        `RBAC Forbidden: ${actorRole} actors may only update connector documents they own. Admin override is required for cross-owner updates.`
      );
    }

    const finalAccessLevel = maxRbacRole(existingLevel, requestedLevel);
    return {
      finalAccessLevel,
      adminOverride: false,
      reclassified: finalAccessLevel !== existingLevel,
      previousOwnerUid: existingOwner,
      previousAccessLevel: existingLevel,
    };
  };

  const runUpsertTransaction = async (): Promise<{
    result: UpsertConnectorDocumentResult;
    purgedGeneration: number;
  }> =>
    db.transaction(async (tx) => {
      const existingDocs = await tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.sourceType, params.sourceType),
            eq(documents.sourceUrl, cleanUrl)
          )
        )
        .for('update')
        .limit(1);

      let targetDocId: number;
      let action: 'inserted' | 'updated' = 'inserted';
      let finalAccessLevel: RbacRole = requestedLevel;
      let adminOverride = false;
      let reclassified = false;
      let previousOwnerUid: string | null = null;
      let previousAccessLevel: RbacRole | null = null;

      if (existingDocs.length > 0) {
        const existingDoc = existingDocs[0];
        const authz = authorizeExistingDocumentUpdate(existingDoc);
        finalAccessLevel = authz.finalAccessLevel;
        adminOverride = authz.adminOverride;
        reclassified = authz.reclassified;
        previousOwnerUid = authz.previousOwnerUid;
        previousAccessLevel = authz.previousAccessLevel;

        targetDocId = existingDoc.id;
        action = 'updated';

        await tx
          .update(documents)
          .set({
            title: cleanTitle,
            accessLevel: finalAccessLevel,
            status: 'Indexed',
            chunkCount: preparedChunks.length,
            contentPreview: params.content.trim().slice(0, 260),
            metadata: {
              charLength: params.content.length,
              accessLevel: finalAccessLevel,
              lastModifiedBy: params.actor.uid,
              ...(adminOverride ? { adminOverride: true } : {}),
              ...(params.metadata || {}),
            },
          })
          .where(eq(documents.id, targetDocId));

        await tx
          .delete(documentChunks)
          .where(eq(documentChunks.documentId, targetDocId));
      } else {
        const [createdDoc] = await tx
          .insert(documents)
          .values({
            userId: params.userId ?? params.actor.uid ?? null,
            title: cleanTitle,
            sourceType: params.sourceType,
            sourceUrl: cleanUrl,
            status: 'Indexed',
            accessLevel: finalAccessLevel,
            chunkCount: preparedChunks.length,
            contentPreview: params.content.trim().slice(0, 260),
            metadata: {
              charLength: params.content.length,
              accessLevel: finalAccessLevel,
              lastModifiedBy: params.actor.uid,
              ...(params.metadata || {}),
            },
          })
          .returning();
        targetDocId = createdDoc.id;
      }

      if (preparedChunks.length > 0) {
        await tx.insert(documentChunks).values(
          preparedChunks.map((chunk) => ({
            documentId: targetDocId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            embedding: chunk.embedding,
            metadata: {
              ...chunk.metadata,
              accessLevel: finalAccessLevel,
            },
          }))
        );
      }

      // Mission 001.8.7 (F-04): Atomically bump cache generation & clear L2 in the same
      // transaction as connector upsert/reclassification so rollback leaves cache intact
      // and commit guarantees zero stale L2 window.
      const purgedGeneration = await purgeSemanticCacheInTx(tx);

      return {
        result: {
          documentId: targetDocId,
          title: cleanTitle,
          accessLevel: finalAccessLevel,
          chunksUpserted: preparedChunks.length,
          action,
          adminOverride,
          reclassified,
          previousOwnerUid,
          previousAccessLevel,
        } satisfies UpsertConnectorDocumentResult,
        purgedGeneration,
      };
    });

  try {
    await ensureSeedData();

    let txOutcome: {
      result: UpsertConnectorDocumentResult;
      purgedGeneration: number;
    };
    try {
      txOutcome = await runUpsertTransaction();
    } catch (txErr) {
      // Handle concurrent first-insert race cleanly: retry once so the second
      // transaction acquires FOR UPDATE on the newly inserted row and enforces
      // full owner/RBAC policy rather than leaking a raw 23505 error.
      if (isPgUniqueViolation(txErr)) {
        try {
          txOutcome = await runUpsertTransaction();
        } catch (retryErr) {
          if (isPgUniqueViolation(retryErr)) {
            throw new DocumentConflictError(
              `Concurrent update conflict on ${params.sourceType} document (${cleanUrl}). Please retry.`
            );
          }
          throw retryErr;
        }
      } else {
        throw txErr;
      }
    }

    finalizeSemanticCachePurge(txOutcome.purgedGeneration);
    return txOutcome.result;
  } catch (error) {
    // NEVER swallow data-plane AuthorizationError or DocumentConflictError or mask as persistence outage
    if (error instanceof AuthorizationError || error instanceof DocumentConflictError) {
      throw error;
    }
    handlePersistenceFailure('upsertConnectorDocument', error);

    // Dev/test in-memory fallback preserves identical composite-key + owner-only RBAC protection
    const existingIdx = fallbackStore.docs.findIndex(
      (d) => d.sourceType === params.sourceType && d.sourceUrl === cleanUrl
    );
    if (existingIdx >= 0) {
      const existingDoc = fallbackStore.docs[existingIdx];
      const authz = authorizeExistingDocumentUpdate(existingDoc);
      const finalAccessLevel = authz.finalAccessLevel;

      fallbackStore.docs[existingIdx] = {
        ...existingDoc,
        title: cleanTitle,
        accessLevel: finalAccessLevel,
        status: 'Indexed',
        chunkCount: preparedChunks.length,
        contentPreview: params.content.trim().slice(0, 260),
        metadata: {
          charLength: params.content.length,
          accessLevel: finalAccessLevel,
          lastModifiedBy: params.actor.uid,
          ...(authz.adminOverride ? { adminOverride: true } : {}),
          ...(params.metadata || {}),
        },
      };

      for (let i = fallbackStore.chunks.length - 1; i >= 0; i--) {
        if (fallbackStore.chunks[i].documentId === existingDoc.id) {
          fallbackStore.chunks.splice(i, 1);
        }
      }
      for (const chunk of preparedChunks) {
        fallbackStore.chunks.push({
          id: fallbackStore.getNextChunkId(),
          documentId: existingDoc.id,
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          embedding: chunk.embedding,
          metadata: { ...chunk.metadata, accessLevel: finalAccessLevel },
        });
      }
      await purgeSemanticCache();
      return {
        documentId: existingDoc.id,
        title: cleanTitle,
        accessLevel: finalAccessLevel,
        chunksUpserted: preparedChunks.length,
        action: 'updated',
        adminOverride: authz.adminOverride,
        reclassified: authz.reclassified,
        previousOwnerUid: authz.previousOwnerUid,
        previousAccessLevel: authz.previousAccessLevel,
      };
    }

    const docId = fallbackStore.getNextDocId();
    fallbackStore.docs.unshift({
      id: docId,
      userId: params.userId ?? params.actor.uid ?? null,
      title: cleanTitle,
      sourceType: params.sourceType,
      sourceUrl: cleanUrl,
      status: 'Indexed',
      accessLevel: requestedLevel,
      chunkCount: preparedChunks.length,
      contentPreview: params.content.trim().slice(0, 260),
      metadata: {
        charLength: params.content.length,
        accessLevel: requestedLevel,
        lastModifiedBy: params.actor.uid,
        ...(params.metadata || {}),
      },
      createdAt: new Date(),
    });
    for (const chunk of preparedChunks) {
      fallbackStore.chunks.push({
        id: fallbackStore.getNextChunkId(),
        documentId: docId,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        embedding: chunk.embedding,
        metadata: { ...chunk.metadata, accessLevel: requestedLevel },
      });
    }
    await purgeSemanticCache();
    return {
      documentId: docId,
      title: cleanTitle,
      accessLevel: requestedLevel,
      chunksUpserted: preparedChunks.length,
      action: 'inserted',
      adminOverride: false,
      reclassified: false,
      previousOwnerUid: null,
      previousAccessLevel: null,
    };
  }
}

export async function recordConnectorSyncLog(params: {
  provider: 'github' | 'gdrive';
  target: string;
  branchOrFolder?: string;
  triggerType: 'oauth_sync' | 'webhook_push' | 'manual_sync' | 'drive_import';
  status: 'Synced' | 'Skipped' | 'PartialFailure' | 'Failed' | 'Completed';
  filesProcessed: number;
  chunksUpserted: number;
  commitSha?: string | null;
  details: string;
}) {
  try {
    const [inserted] = await db
      .insert(connectorSyncLogs)
      .values({
        provider: params.provider,
        target: params.target,
        branchOrFolder: params.branchOrFolder || 'main',
        triggerType: params.triggerType,
        status: params.status,
        filesProcessed: params.filesProcessed,
        chunksUpserted: params.chunksUpserted,
        commitSha: params.commitSha ?? null,
        details: params.details,
      })
      .returning();

    return inserted;
  } catch (error) {
    handlePersistenceFailure('recordConnectorSyncLog', error);
    const item: ConnectorSyncLogItem = {
      id: fallbackStore.connectorLogs.length + 1,
      provider: params.provider,
      target: params.target,
      branchOrFolder: params.branchOrFolder || 'main',
      triggerType: params.triggerType,
      status: params.status,
      filesProcessed: params.filesProcessed,
      chunksUpserted: params.chunksUpserted,
      commitSha: params.commitSha ?? null,
      details: params.details,
      createdAt: new Date().toISOString(),
    };
    fallbackStore.connectorLogs.unshift(item);
    return item;
  }
}

export async function getConnectorSyncLogs(): Promise<ConnectorSyncLogItem[]> {
  try {
    await ensureSeedData();
    let rows = await db
      .select()
      .from(connectorSyncLogs)
      .orderBy(desc(connectorSyncLogs.createdAt))
      .limit(30);

    if (rows.length === 0) {
      await db.insert(connectorSyncLogs).values([
        {
          provider: 'github',
          target: 'Uchiha7madara-afk/Hippocampus',
          branchOrFolder: 'refs/heads/main',
          triggerType: 'webhook_push',
          status: 'Synced',
          filesProcessed: 2,
          chunksUpserted: 5,
          commitSha: '9f4c2e1',
          details:
            'Push to refs/heads/main: chunked & embedded README.md and docs/RUNBOOK_PGVECTOR.md (900c/140c overlap)',
        },
        {
          provider: 'gdrive',
          target: 'Q4 Production Incident Postmortem & Runbook',
          branchOrFolder: 'Engineering Specs',
          triggerType: 'drive_import',
          status: 'Synced',
          filesProcessed: 1,
          chunksUpserted: 3,
          commitSha: null,
          details:
            'Converted Google Doc structural elements to clean Markdown and indexed 3 semantic vector chunks',
        },
      ]);
      rows = await db
        .select()
        .from(connectorSyncLogs)
        .orderBy(desc(connectorSyncLogs.createdAt))
        .limit(30);
    }

    return rows.map((r) => ({
      id: r.id,
      provider: (r.provider as 'github' | 'gdrive') || 'github',
      target: r.target,
      branchOrFolder: r.branchOrFolder,
      triggerType: r.triggerType,
      status: r.status,
      filesProcessed: r.filesProcessed,
      chunksUpserted: r.chunksUpserted,
      commitSha: r.commitSha,
      details: r.details,
      createdAt: r.createdAt.toISOString(),
    }));
  } catch (error) {
    handlePersistenceFailure('getConnectorSyncLogs', error);
    return fallbackStore.connectorLogs;
  }
}

/**
 * Mission 001 + 001.6 (AUD-003, AUD-014): Persistent Append-Only Security Audit Logging
 */
export interface SecurityAuditLogRecord {
  id: number;
  actorUid: string;
  actorEmail: string | null;
  actorRole: string;
  action: string;
  targetResource: string;
  outcome: 'success' | 'denied' | 'failure';
  requestId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export async function recordSecurityAuditEvent(params: {
  actorUid: string;
  actorEmail?: string | null;
  actorRole: string;
  action: string;
  targetResource: string;
  outcome: 'success' | 'denied' | 'failure';
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<SecurityAuditLogRecord> {
  const safeMetadata = sanitizeAuditMetadata(params.metadata || {});
  const level =
    params.outcome === 'success'
      ? 'info'
      : params.outcome === 'denied'
        ? 'warn'
        : 'error';

  emitStructuredLog({
    level,
    component: 'api',
    event: `audit.${params.action}`,
    requestId: params.requestId ?? undefined,
    metadata: {
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      targetResource: params.targetResource,
      outcome: params.outcome,
      ...safeMetadata,
    },
    message: `[AUDIT] ${params.action} (${params.outcome}) actor=${params.actorUid} role=${params.actorRole} target=${params.targetResource}`,
  });

  try {
    const [inserted] = await db
      .insert(securityAuditLogs)
      .values({
        actorUid: params.actorUid,
        actorEmail: params.actorEmail ?? null,
        actorRole: params.actorRole,
        action: params.action,
        targetResource: params.targetResource,
        outcome: params.outcome,
        requestId: params.requestId ?? null,
        metadata: safeMetadata,
      })
      .returning();

    return {
      id: inserted.id,
      actorUid: inserted.actorUid,
      actorEmail: inserted.actorEmail,
      actorRole: inserted.actorRole,
      action: inserted.action,
      targetResource: inserted.targetResource,
      outcome: inserted.outcome as 'success' | 'denied' | 'failure',
      requestId: inserted.requestId,
      metadata: (inserted.metadata as Record<string, unknown>) || {},
      createdAt: inserted.createdAt.toISOString(),
    };
  } catch (error) {
    handlePersistenceFailure('recordSecurityAuditEvent', error);
    const entry: SecurityAuditLogRecord = {
      id: fallbackStore.securityAuditLogs.length + 1,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail ?? null,
      actorRole: params.actorRole,
      action: params.action,
      targetResource: params.targetResource,
      outcome: params.outcome,
      requestId: params.requestId ?? null,
      metadata: safeMetadata,
      createdAt: new Date().toISOString(),
    };
    fallbackStore.securityAuditLogs.unshift(entry);
    if (fallbackStore.securityAuditLogs.length > 500) {
      fallbackStore.securityAuditLogs.pop();
    }
    return entry;
  }
}

export async function getSecurityAuditLogs(
  limit = 100
): Promise<SecurityAuditLogRecord[]> {
  const safeLimit = Math.min(Math.max(1, limit), 250);
  try {
    const rows = await db
      .select()
      .from(securityAuditLogs)
      .orderBy(desc(securityAuditLogs.createdAt))
      .limit(safeLimit);

    return rows.map((r) => ({
      id: r.id,
      actorUid: r.actorUid,
      actorEmail: r.actorEmail,
      actorRole: r.actorRole,
      action: r.action,
      targetResource: r.targetResource,
      outcome: r.outcome as 'success' | 'denied' | 'failure',
      requestId: r.requestId,
      metadata: (r.metadata as Record<string, unknown>) || {},
      createdAt: r.createdAt.toISOString(),
    }));
  } catch (error) {
    handlePersistenceFailure('getSecurityAuditLogs', error);
    return fallbackStore.securityAuditLogs.slice(0, safeLimit);
  }
}

/**
 * Mission 001 + 001.6 (AUD-003, AUD-008, AUD-009): Persistent Webhook Delivery Idempotency
 */
export async function recordWebhookDeliveryIfNew(params: {
  provider: 'github' | 'slack';
  deliveryId: string;
  eventType: string;
}): Promise<{ isNew: boolean }> {
  const compositeKey = `${params.provider}:${params.deliveryId.trim()}`;
  try {
    const inserted = await db
      .insert(webhookDeliveries)
      .values({
        provider: params.provider,
        deliveryId: compositeKey,
        eventType: params.eventType,
        status: 'processed',
      })
      .onConflictDoNothing({ target: webhookDeliveries.deliveryId })
      .returning({ id: webhookDeliveries.id });

    return { isNew: inserted.length > 0 };
  } catch (error) {
    handlePersistenceFailure('recordWebhookDeliveryIfNew', error);
    if (fallbackStore.webhookDeliveries.has(compositeKey)) {
      return { isNew: false };
    }
    fallbackStore.webhookDeliveries.add(compositeKey);
    return { isNew: true };
  }
}

/**
 * Mission 001.6 (AUD-004 & AUD-010): Distributed Single-Use OAuth State &
 * Per-User Encrypted External Connector Connections
 */
export interface OAuthStateRecord {
  stateHash: string;
  provider: string;
  actorUid: string;
  actorRole: RbacRole;
  bindingHash: string;
  codeVerifierEnc: string;
  targetOrigin: string;
  redirectUri: string;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
}

export interface ConsumedOAuthState extends OAuthStateRecord {
  codeVerifier: string;
}

export async function createOAuthState(params: {
  stateHash: string;
  provider: 'github';
  actorUid: string;
  actorRole: RbacRole;
  bindingHash: string;
  codeVerifier: string;
  targetOrigin: string;
  redirectUri: string;
  expiresAt: Date;
}): Promise<void> {
  const codeVerifierEnc = encryptSecret(
    params.codeVerifier,
    `oauth_state:${params.stateHash}`
  );
  const now = new Date();

  try {
    // Bounded opportunistic cleanup of expired OAuth states
    await db.delete(oauthStates).where(lt(oauthStates.expiresAt, now));
    await db.insert(oauthStates).values({
      stateHash: params.stateHash,
      provider: params.provider,
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      bindingHash: params.bindingHash,
      codeVerifierEnc,
      targetOrigin: params.targetOrigin,
      redirectUri: params.redirectUri,
      expiresAt: params.expiresAt,
      consumedAt: null,
    });
  } catch (error) {
    handlePersistenceFailure('createOAuthState', error);
    // Clean expired fallback entries
    for (const [k, v] of fallbackStore.oauthStates.entries()) {
      if (v.expiresAt <= now) {
        fallbackStore.oauthStates.delete(k);
      }
    }
    fallbackStore.oauthStates.set(params.stateHash, {
      stateHash: params.stateHash,
      provider: params.provider,
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      bindingHash: params.bindingHash,
      codeVerifierEnc,
      targetOrigin: params.targetOrigin,
      redirectUri: params.redirectUri,
      createdAt: now,
      expiresAt: params.expiresAt,
      consumedAt: null,
    });
  }
}

/**
 * Mission 001.8 (NEW-009): Atomic single-use OAuth state consumption bound to `expectedBindingHash`
 * in the SQL WHERE predicate.
 * - Guarantees at most ONE callback invocation can ever consume a state.
 * - Guarantees a mismatched browser-binding cookie NEVER consumes a legitimate user's active state!
 */
export async function consumeOAuthStateAtomic(
  stateHash: string,
  expectedBindingHash?: string
): Promise<{
  state: ConsumedOAuthState | null;
  bindingMismatch: boolean;
}> {
  const now = new Date();
  try {
    const whereClause = expectedBindingHash
      ? and(
          eq(oauthStates.stateHash, stateHash),
          eq(oauthStates.bindingHash, expectedBindingHash),
          isNull(oauthStates.consumedAt),
          gt(oauthStates.expiresAt, now)
        )
      : and(
          eq(oauthStates.stateHash, stateHash),
          isNull(oauthStates.consumedAt),
          gt(oauthStates.expiresAt, now)
        );

    const updated = await db
      .update(oauthStates)
      .set({ consumedAt: now })
      .where(whereClause)
      .returning();

    const row = updated[0];
    if (!row) {
      if (expectedBindingHash) {
        // Read-only check (no mutation) to distinguish binding mismatch from missing/expired state
        const existingUnconsumed = await db
          .select({
            actorUid: oauthStates.actorUid,
            actorRole: oauthStates.actorRole,
          })
          .from(oauthStates)
          .where(
            and(
              eq(oauthStates.stateHash, stateHash),
              isNull(oauthStates.consumedAt),
              gt(oauthStates.expiresAt, now)
            )
          )
          .limit(1);
        if (existingUnconsumed.length > 0) {
          return { state: null, bindingMismatch: true };
        }
      }
      return { state: null, bindingMismatch: false };
    }

    const codeVerifier = decryptSecret(
      row.codeVerifierEnc,
      `oauth_state:${row.stateHash}`
    );

    return {
      bindingMismatch: false,
      state: {
        stateHash: row.stateHash,
        provider: row.provider,
        actorUid: row.actorUid,
        actorRole: normalizeRbacRole(row.actorRole),
        bindingHash: row.bindingHash,
        codeVerifierEnc: row.codeVerifierEnc,
        codeVerifier,
        targetOrigin: row.targetOrigin,
        redirectUri: row.redirectUri,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        consumedAt: row.consumedAt,
      },
    };
  } catch (error) {
    if (error instanceof TokenDecryptionError) {
      return { state: null, bindingMismatch: false };
    }
    handlePersistenceFailure('consumeOAuthStateAtomic', error);
    const existing = fallbackStore.oauthStates.get(stateHash);
    if (!existing || existing.consumedAt !== null || existing.expiresAt <= now) {
      return { state: null, bindingMismatch: false };
    }
    if (expectedBindingHash && existing.bindingHash !== expectedBindingHash) {
      // Do NOT consume valid state on mismatched cookie!
      return { state: null, bindingMismatch: true };
    }
    existing.consumedAt = now;
    const codeVerifier = decryptSecret(
      existing.codeVerifierEnc,
      `oauth_state:${existing.stateHash}`
    );
    return {
      bindingMismatch: false,
      state: { ...existing, codeVerifier },
    };
  }
}

export interface StoredConnectorConnectionRecord {
  userUid: string;
  provider: 'github' | 'gdrive';
  externalUsername: string;
  encryptedAccessToken: string;
  encryptedRefreshToken: string | null;
  tokenExpiresAt: Date | null;
  status: 'connected' | 'revoked' | 'error';
  lastError: string | null;
  connectedAt: Date;
  updatedAt: Date;
}

export interface UserConnectorConnection {
  userUid: string;
  provider: 'github' | 'gdrive';
  externalUsername: string;
  accessToken: string | null;
  refreshToken: string | null;
  tokenExpiresAt: Date | null;
  status: 'connected' | 'revoked' | 'error';
  reconnectRequired?: boolean;
  connectedAt: string;
}

export async function upsertUserConnectorConnection(params: {
  userUid: string;
  provider: 'github' | 'gdrive';
  externalUsername: string;
  accessToken: string;
  refreshToken?: string | null;
  tokenExpiresAt?: Date | null;
  status?: 'connected' | 'revoked' | 'error';
}): Promise<void> {
  const aad = `${params.userUid}:${params.provider}`;
  const encryptedAccessToken = encryptSecret(params.accessToken, aad);
  const encryptedRefreshToken = params.refreshToken
    ? encryptSecret(params.refreshToken, aad)
    : null;
  const now = new Date();
  const status = params.status ?? 'connected';

  try {
    await db
      .insert(userConnectorConnections)
      .values({
        userUid: params.userUid,
        provider: params.provider,
        externalUsername: params.externalUsername,
        encryptedAccessToken,
        encryptedRefreshToken,
        tokenExpiresAt: params.tokenExpiresAt ?? null,
        status,
        lastError: null,
        connectedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          userConnectorConnections.userUid,
          userConnectorConnections.provider,
        ],
        set: {
          externalUsername: params.externalUsername,
          encryptedAccessToken,
          encryptedRefreshToken,
          tokenExpiresAt: params.tokenExpiresAt ?? null,
          status,
          lastError: null,
          connectedAt: now,
          updatedAt: now,
        },
      });
  } catch (error) {
    handlePersistenceFailure('upsertUserConnectorConnection', error);
    fallbackStore.userConnectorConnections.set(aad, {
      userUid: params.userUid,
      provider: params.provider,
      externalUsername: params.externalUsername,
      encryptedAccessToken,
      encryptedRefreshToken,
      tokenExpiresAt: params.tokenExpiresAt ?? null,
      status,
      lastError: null,
      connectedAt: now,
      updatedAt: now,
    });
  }
}

/**
 * Mission 001.8 (NEW-009): Decryption failures are handled cleanly outside the DB persistence
 * catch block so key rotation / corrupted ciphertext surfaces `reconnectRequired: true`
 * rather than falsely reporting a PostgreSQL 503 outage.
 */
export async function getUserConnectorConnection(
  userUid: string,
  provider: 'github' | 'gdrive'
): Promise<UserConnectorConnection | null> {
  const aad = `${userUid}:${provider}`;
  let storedRow: StoredConnectorConnectionRecord | null = null;

  try {
    const rows = await db
      .select()
      .from(userConnectorConnections)
      .where(
        and(
          eq(userConnectorConnections.userUid, userUid),
          eq(userConnectorConnections.provider, provider),
          eq(userConnectorConnections.status, 'connected')
        )
      )
      .limit(1);

    const row = rows[0];
    if (row) {
      storedRow = {
        userUid: row.userUid,
        provider,
        externalUsername: row.externalUsername,
        encryptedAccessToken: row.encryptedAccessToken,
        encryptedRefreshToken: row.encryptedRefreshToken,
        tokenExpiresAt: row.tokenExpiresAt,
        status: row.status as 'connected' | 'revoked' | 'error',
        lastError: row.lastError,
        connectedAt: row.connectedAt,
        updatedAt: row.updatedAt,
      };
    }
  } catch (error) {
    handlePersistenceFailure('getUserConnectorConnection', error);
    const fallback = fallbackStore.userConnectorConnections.get(aad);
    if (fallback && fallback.status === 'connected') {
      storedRow = fallback;
    }
  }

  if (!storedRow) return null;

  try {
    const accessToken = decryptSecret(storedRow.encryptedAccessToken, aad);
    const refreshToken = storedRow.encryptedRefreshToken
      ? decryptSecret(storedRow.encryptedRefreshToken, aad)
      : null;

    return {
      userUid: storedRow.userUid,
      provider,
      externalUsername: storedRow.externalUsername,
      accessToken,
      refreshToken,
      tokenExpiresAt: storedRow.tokenExpiresAt,
      status: storedRow.status,
      reconnectRequired: false,
      connectedAt: storedRow.connectedAt.toISOString(),
    };
  } catch (err) {
    emitStructuredLog({
      level: 'warn',
      component: 'api',
      event: 'connector.token_decrypt_failed',
      metadata: {
        provider,
        actorUid: userUid,
        errorType: err instanceof Error ? err.name : 'UnknownError',
      },
      message: `Stored ${provider} connector token could not be decrypted; user reconnection required.`,
    });

    return {
      userUid: storedRow.userUid,
      provider,
      externalUsername: storedRow.externalUsername,
      accessToken: null,
      refreshToken: null,
      tokenExpiresAt: storedRow.tokenExpiresAt,
      status: 'error',
      reconnectRequired: true,
      connectedAt: storedRow.connectedAt.toISOString(),
    };
  }
}

export async function revokeUserConnectorConnection(
  userUid: string,
  provider: 'github' | 'gdrive'
): Promise<{ revoked: boolean }> {
  const aad = `${userUid}:${provider}`;
  try {
    const deleted = await db
      .delete(userConnectorConnections)
      .where(
        and(
          eq(userConnectorConnections.userUid, userUid),
          eq(userConnectorConnections.provider, provider)
        )
      )
      .returning({ id: userConnectorConnections.id });
    return { revoked: deleted.length > 0 };
  } catch (error) {
    handlePersistenceFailure('revokeUserConnectorConnection', error);
    const existed = fallbackStore.userConnectorConnections.delete(aad);
    return { revoked: existed };
  }
}

/**
 * Mission 001.8 (NEW-003): Persistent Single-Use Confirmation Store for Side-Effecting Agentic Tools
 */
export interface ToolConfirmationRecord {
  confirmationId: string;
  actorUid: string;
  actorRole: RbacRole;
  toolName: string;
  argsHash: string;
  validatedArgs: Record<string, unknown>;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export async function createToolConfirmation(params: {
  confirmationIdHash: string;
  actorUid: string;
  actorRole: RbacRole;
  toolName: string;
  argsHash: string;
  validatedArgs: Record<string, unknown>;
  expiresAt: Date;
}): Promise<void> {
  const now = new Date();
  try {
    await db
      .delete(toolConfirmations)
      .where(lt(toolConfirmations.expiresAt, now));
    await db.insert(toolConfirmations).values({
      confirmationId: params.confirmationIdHash,
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      toolName: params.toolName,
      argsHash: params.argsHash,
      validatedArgs: params.validatedArgs,
      expiresAt: params.expiresAt,
      consumedAt: null,
    });
  } catch (error) {
    handlePersistenceFailure('createToolConfirmation', error);
    for (const [k, v] of fallbackStore.toolConfirmations.entries()) {
      if (v.expiresAt <= now) {
        fallbackStore.toolConfirmations.delete(k);
      }
    }
    fallbackStore.toolConfirmations.set(params.confirmationIdHash, {
      confirmationId: params.confirmationIdHash,
      actorUid: params.actorUid,
      actorRole: params.actorRole,
      toolName: params.toolName,
      argsHash: params.argsHash,
      validatedArgs: params.validatedArgs,
      expiresAt: params.expiresAt,
      consumedAt: null,
      createdAt: now,
    });
  }
}

/**
 * Atomic single-use confirmation consumption bound to (confirmationIdHash, actorUid, toolName, argsHash)
 * with TTL enforcement (`expires_at > NOW() AND consumed_at IS NULL`).
 */
export async function consumeToolConfirmationAtomic(params: {
  confirmationIdHash: string;
  actorUid: string;
  toolName: string;
  argsHash: string;
}): Promise<ToolConfirmationRecord | null> {
  const now = new Date();
  try {
    const updated = await db
      .update(toolConfirmations)
      .set({ consumedAt: now })
      .where(
        and(
          eq(toolConfirmations.confirmationId, params.confirmationIdHash),
          eq(toolConfirmations.actorUid, params.actorUid),
          eq(toolConfirmations.toolName, params.toolName),
          eq(toolConfirmations.argsHash, params.argsHash),
          isNull(toolConfirmations.consumedAt),
          gt(toolConfirmations.expiresAt, now)
        )
      )
      .returning();

    const row = updated[0];
    if (!row) return null;

    return {
      confirmationId: row.confirmationId,
      actorUid: row.actorUid,
      actorRole: normalizeRbacRole(row.actorRole),
      toolName: row.toolName,
      argsHash: row.argsHash,
      validatedArgs: (row.validatedArgs as Record<string, unknown>) || {},
      expiresAt: row.expiresAt,
      consumedAt: row.consumedAt,
      createdAt: row.createdAt,
    };
  } catch (error) {
    handlePersistenceFailure('consumeToolConfirmationAtomic', error);
    const existing = fallbackStore.toolConfirmations.get(
      params.confirmationIdHash
    );
    if (
      !existing ||
      existing.consumedAt !== null ||
      existing.expiresAt <= now ||
      existing.actorUid !== params.actorUid ||
      existing.toolName !== params.toolName ||
      existing.argsHash !== params.argsHash
    ) {
      return null;
    }
    existing.consumedAt = now;
    return { ...existing };
  }
}


