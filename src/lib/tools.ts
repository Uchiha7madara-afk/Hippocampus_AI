import { type FunctionDeclaration, Type } from '@google/genai';
import { z } from 'zod';
import {
  canAccessTier,
  type CanonicalToolName,
  type RbacRole,
} from './env.ts';
import {
  consumeToolConfirmationAtomic,
  createToolConfirmation,
  recordSecurityAuditEvent,
} from '../db/queries.ts';
import { emitStructuredLog, recordAgentToolCall } from './logger.ts';
import { generateRandomTokenHex, sha256Hex } from './oauth-crypto.ts';
import type { AgentToolInvocation } from '../db/schema.ts';

export const MAX_TOOL_CALLS_PER_TURN = 2;
export const TOOL_CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export interface ToolActorContext {
  uid: string;
  email?: string | null;
  role: RbacRole;
}

export interface PendingToolConfirmation {
  confirmationToken: string;
  toolName: CanonicalToolName;
  args: Record<string, unknown>;
  expiresAt: string;
  summary: string;
  requiredRole: RbacRole;
}

export type ToolExecutionOutcome =
  | {
      status: 'executed';
      invocation: AgentToolInvocation;
    }
  | {
      status: 'confirmation_required';
      statusCode: 202;
      confirmation: PendingToolConfirmation;
      message: string;
    }
  | {
      status: 'denied';
      statusCode: 403;
      error: string;
      reason: string;
    }
  | {
      status: 'disabled';
      statusCode: 503;
      error: string;
      reason: string;
    }
  | {
      status: 'validation_error';
      statusCode: 400;
      error: string;
    }
  | {
      status: 'error';
      statusCode: 500 | 504;
      error: string;
    };

const FetchJiraTicketArgsSchema = z
  .object({
    ticketKey: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine(
        (v) => /^[A-Z]{2,10}-\d{1,6}$/.test(v),
        'ticketKey must match PROJECT-123 format (e.g. ENG-1042)'
      ),
  })
  .strict();

const InspectGithubPrArgsSchema = z
  .object({
    prNumber: z.coerce
      .number()
      .int('prNumber must be an integer')
      .min(1, 'prNumber must be >= 1')
      .max(999_999, 'prNumber exceeds maximum allowed range'),
  })
  .strict();

const CheckServiceHealthArgsSchema = z
  .object({
    serviceName: z
      .string()
      .trim()
      .transform((v) => v.toLowerCase())
      .refine(
        (v) => /^[a-z0-9][a-z0-9._-]{1,62}$/.test(v),
        'serviceName must contain only letters, digits, dots, underscores, or hyphens'
      ),
  })
  .strict();

const PingOnCallEngineerArgsSchema = z
  .object({
    serviceName: z
      .string()
      .trim()
      .transform((v) => v.toLowerCase())
      .refine(
        (v) => /^[a-z0-9][a-z0-9._-]{1,62}$/.test(v),
        'serviceName must contain only letters, digits, dots, underscores, or hyphens'
      ),
    reason: z
      .string()
      .trim()
      .min(3, 'reason must be at least 3 characters')
      .max(240, 'reason cannot exceed 240 characters'),
    urgency: z.enum(['low', 'medium', 'high']).default('medium'),
  })
  .strict();

const JIRA_CATALOG: Record<string, Record<string, unknown>> = {
  'ENG-1042': {
    ticketKey: 'ENG-1042',
    summary:
      'Migrate SAML 2.0 Assertion Consumer Service to Zero-Downtime Key Rotation',
    status: 'In Progress',
    priority: 'P1 - High',
    assignee: 'Elena Rostova (@elena.rostova)',
    sprint: 'Sprint 42 — Identity & RBAC',
    acceptanceCriteria: [
      'Support dual X.509 certificate validation during 24h IdP rollover window',
      'Pass Okta and Google Workspace SAML assertion integration suite',
      'Resolve ERR_SAML_SIGNATURE_SKEW by allowing 120s clock drift tolerance',
    ],
  },
  'OPS-881': {
    ticketKey: 'OPS-881',
    summary:
      'Tune PostgreSQL pgvector HNSW Index ef_search & BM25 Hybrid RRF Weights',
    status: 'Ready for Production',
    priority: 'P1 - High',
    assignee: 'Marcus Vance (@marcus.vance)',
    sprint: 'Sprint 42 — Hybrid RAG Core',
    acceptanceCriteria: [
      'Benchmark Reciprocal Rank Fusion (k=60) against pure cosine similarity',
      'Keep p95 hybrid retrieval latency under 35ms on 100k chunks',
    ],
  },
  'SEC-309': {
    ticketKey: 'SEC-309',
    summary:
      'Enforce Strict Replay Window on Slack Webhook HMAC-SHA256 Verification',
    status: 'Done',
    priority: 'P0 - Critical',
    assignee: 'Priya Nair (@priya.nair)',
    sprint: 'Sprint 41 — Security Hardening',
    acceptanceCriteria: [
      'Reject x-slack-request-timestamp older than 300 seconds',
      'Suppress duplicate x-slack-retry-num deliveries with immediate 200 OK',
    ],
  },
};

const GITHUB_PR_CATALOG: Record<number, Record<string, unknown>> = {
  418: {
    prNumber: 418,
    title:
      'feat(rag): implement Hybrid BM25 + pgvector Reciprocal Rank Fusion',
    author: '@marcus.vance',
    branch: 'feat/hybrid-bm25-rrf -> main',
    status: 'Open · Approved (2/2)',
    ciChecks:
      'All 14 checks passed (tsc --noEmit, Drizzle schema verify, Playwright E2E)',
    reviewers: ['@elena.rostova (Approved)', '@priya.nair (Approved)'],
    modifiedFiles: [
      'src/db/queries.ts (+142 -28)',
      'src/lib/ai.ts (+96 -14)',
      'server.ts (+34 -8)',
    ],
  },
  502: {
    prNumber: 502,
    title:
      'fix(sso): add 120s clock-skew tolerance for ERR_SAML_ASSERTION_EXPIRED',
    author: '@elena.rostova',
    branch: 'fix/saml-clock-skew -> main',
    status: 'Merged to main (Deployed to staging.hippocampus.internal)',
    ciChecks: 'All 14 checks passed',
    reviewers: ['@alex.chen (Approved)', '@sarah.lin (Approved)'],
    modifiedFiles: [
      'src/middleware/auth.ts (+29 -4)',
      'docs/onboarding/sso-setup.md (+18 -2)',
    ],
  },
};

export interface ToolPolicyDefinition {
  name: CanonicalToolName;
  requiredRole: RbacRole;
  sideEffecting: boolean;
  requiresConfirmation: boolean;
  simulated: boolean;
  disabledInProduction?: boolean;
  timeoutMs: number;
  maxPerTurn: number;
  argsSchema: z.ZodType<Record<string, unknown>>;
  declaration: FunctionDeclaration;
  summarizeAction: (args: Record<string, unknown>) => string;
  execute: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

const SIMULATED_READ_NOTICE =
  'Simulated data: returned from local sample catalog; no external API was contacted.';
const SIMULATED_PAGER_NOTICE =
  'Simulated dispatch (non-production only): no external Slack or PagerDuty alert was sent.';

export const TOOL_POLICY_REGISTRY: Record<
  CanonicalToolName,
  ToolPolicyDefinition
> = {
  fetchJiraTicket: {
    name: 'fetchJiraTicket',
    requiredRole: 'Engineer',
    sideEffecting: false,
    requiresConfirmation: false,
    simulated: true,
    timeoutMs: 5000,
    maxPerTurn: 2,
    argsSchema: FetchJiraTicketArgsSchema as z.ZodType<Record<string, unknown>>,
    declaration: {
      name: 'fetchJiraTicket',
      description:
        '[SIMULATED] Fetch simulated Jira issue metadata (status, assignee, sprint, priority, acceptance criteria) from the local demo catalog by ticket key (e.g. ENG-1042, OPS-881, SEC-309).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          ticketKey: {
            type: Type.STRING,
            description:
              'The Jira issue key in PROJECT-123 format, e.g. ENG-1042',
          },
        },
        required: ['ticketKey'],
      },
    },
    summarizeAction: (args) =>
      `Fetch simulated Jira ticket ${String(args.ticketKey)}`,
    execute: async (args) => {
      const rawKey = String(args.ticketKey).toUpperCase();
      const ticket = JIRA_CATALOG[rawKey] || {
        ticketKey: rawKey,
        summary: `Engineering Task ${rawKey} — Platform Infrastructure & Onboarding`,
        status: 'In Review',
        priority: 'P2 - Medium',
        assignee: 'Sarah Lin (@sarah.lin)',
        sprint: 'Sprint 42',
        acceptanceCriteria: [
          'Verify Drizzle schema consistency across staging and production',
          'Update internal runbook documentation in Knowledge Sources',
        ],
      };
      return {
        simulated: true,
        simulationNotice: SIMULATED_READ_NOTICE,
        ...ticket,
      };
    },
  },
  inspectGithubPullRequest: {
    name: 'inspectGithubPullRequest',
    requiredRole: 'Engineer',
    sideEffecting: false,
    requiresConfirmation: false,
    simulated: true,
    timeoutMs: 5000,
    maxPerTurn: 2,
    argsSchema: InspectGithubPrArgsSchema as z.ZodType<Record<string, unknown>>,
    declaration: {
      name: 'inspectGithubPullRequest',
      description:
        '[SIMULATED] Read simulated GitHub Pull Request metadata (status, author, CI checks, reviewers, modified files) from the local demo catalog by PR number (e.g. 418, 502).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          prNumber: {
            type: Type.INTEGER,
            description: 'The numeric GitHub Pull Request ID, e.g. 418',
          },
        },
        required: ['prNumber'],
      },
    },
    summarizeAction: (args) =>
      `Inspect simulated GitHub Pull Request #${String(args.prNumber)}`,
    execute: async (args) => {
      const prNum = Number(args.prNumber);
      const pr = GITHUB_PR_CATALOG[prNum] || {
        prNumber: prNum,
        title: `chore(platform): update runbook automation and telemetry for PR #${prNum}`,
        author: '@alex.chen',
        branch: `feat/pr-${prNum} -> main`,
        status: 'Open · Awaiting 1 additional review',
        ciChecks: '14/14 checks passing',
        reviewers: ['@marcus.vance (Approved)'],
        modifiedFiles: ['server.ts', 'src/db/schema.ts'],
      };
      return {
        simulated: true,
        simulationNotice: SIMULATED_READ_NOTICE,
        ...pr,
      };
    },
  },
  checkServiceHealth: {
    name: 'checkServiceHealth',
    requiredRole: 'Engineer',
    sideEffecting: false,
    requiresConfirmation: false,
    simulated: true,
    timeoutMs: 5000,
    maxPerTurn: 2,
    argsSchema: CheckServiceHealthArgsSchema as z.ZodType<
      Record<string, unknown>
    >,
    declaration: {
      name: 'checkServiceHealth',
      description:
        '[SIMULATED] Query simulated Cloud Run service health telemetry (p95 latency, error rate, active revision) from local sample data.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          serviceName: {
            type: Type.STRING,
            description:
              'Name of the service to inspect, e.g. auth-service, vector-pipeline, api-gateway',
          },
        },
        required: ['serviceName'],
      },
    },
    summarizeAction: (args) =>
      `Check simulated service health for ${String(args.serviceName)}`,
    execute: async (args) => {
      const service = String(args.serviceName);
      return {
        simulated: true,
        simulationNotice: SIMULATED_READ_NOTICE,
        serviceName: service,
        status: 'HEALTHY (Simulated)',
        activeRevision: `${service}-00048-x9a`,
        p95LatencyMs: service.includes('vector') ? 24 : 18,
        errorRatePercent: 0.01,
        uptime30d: '99.98%',
        region: 'asia-south1',
      };
    },
  },
  pingOnCallEngineer: {
    name: 'pingOnCallEngineer',
    requiredRole: 'Manager',
    sideEffecting: true,
    requiresConfirmation: true,
    simulated: true,
    disabledInProduction: true,
    timeoutMs: 5000,
    maxPerTurn: 1,
    argsSchema: PingOnCallEngineerArgsSchema as z.ZodType<
      Record<string, unknown>
    >,
    declaration: {
      name: 'pingOnCallEngineer',
      description:
        '[SIMULATED — DISABLED IN PRODUCTION] Request human-confirmed simulated on-call notification for a service (Manager/Admin only; requires explicit confirmation; disabled in production until a verified integration exists).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          serviceName: {
            type: Type.STRING,
            description:
              'Target microservice or team, e.g. auth-service, vector-pipeline, api-gateway, billing-engine',
          },
          reason: {
            type: Type.STRING,
            description:
              'Brief summary of why the on-call engineer is being paged',
          },
          urgency: {
            type: Type.STRING,
            description: 'Urgency level: low, medium, or high',
          },
        },
        required: ['serviceName', 'reason'],
      },
    },
    summarizeAction: (args) =>
      `[SIMULATED] Page on-call engineer for "${String(args.serviceName)}" (urgency: ${String(args.urgency || 'medium')}): ${String(args.reason)}`,
    execute: async (args) => {
      const service = String(args.serviceName);
      const reason = String(args.reason);
      const urgency = String(args.urgency || 'medium');
      const onCallMap: Record<string, string> = {
        'auth-service': '@elena.rostova (Primary On-Call · Identity)',
        'vector-pipeline': '@marcus.vance (Primary On-Call · Data & RAG)',
        'api-gateway': '@priya.nair (Primary On-Call · Core Infra)',
        'billing-engine': '@sarah.lin (Primary On-Call · FinOps)',
      };
      return {
        simulated: true,
        simulationNotice: SIMULATED_PAGER_NOTICE,
        dispatched: false,
        simulatedDispatch: true,
        incidentId: `SIM-INC-${Math.floor(1000 + Math.random() * 9000)}`,
        serviceName: service,
        onCallEngineer:
          onCallMap[service.toLowerCase()] || '@alex.chen (Platform Rotation)',
        urgency,
        reason,
        channelNotified: '#platform-ops (simulated)',
        acknowledgedEta: 'N/A (simulated)',
      };
    },
  },
};

export const ENTERPRISE_TOOL_DECLARATIONS: FunctionDeclaration[] = (
  Object.values(TOOL_POLICY_REGISTRY) as ToolPolicyDefinition[]
).map((p) => p.declaration);

export function getActiveToolDeclarations(): FunctionDeclaration[] {
  const isProd = process.env.NODE_ENV === 'production';
  return (Object.values(TOOL_POLICY_REGISTRY) as ToolPolicyDefinition[])
    .filter((p) => !(isProd && p.disabledInProduction))
    .map((p) => p.declaration);
}

function stableCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableCanonicalJson(v)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  return `{${sortedKeys
    .map((k) => `${JSON.stringify(k)}:${stableCanonicalJson(record[k])}`)
    .join(',')}}`;
}

export function computeCanonicalArgsHash(
  toolName: string,
  validatedArgs: Record<string, unknown>
): string {
  return sha256Hex(`${toolName}:${stableCanonicalJson(validatedArgs)}`);
}

function isCanonicalToolName(name: string): name is CanonicalToolName {
  return Object.prototype.hasOwnProperty.call(TOOL_POLICY_REGISTRY, name);
}

/**
 * Mission 001.8 (NEW-003): Central Agentic Tool Policy Engine.
 * Enforces:
 * 1. Canonical tool allowlist (rejects unknown/drifted tool names)
 * 2. Authoritative RBAC tier enforcement per tool
 * 3. Strict Zod argument validation
 * 4. Persistent, single-use, actor-bound, argument-bound human confirmation gate
 *    for side-effecting tools (LLM/implicit triggers can NEVER bypass confirmation)
 * 5. Execution timeout bounding & immutable security audit logging
 */
export async function authorizeAndExecuteTool(params: {
  actor: ToolActorContext;
  toolName: string;
  args: Record<string, unknown>;
  confirmationToken?: string;
  invocationSource: 'api' | 'llm' | 'implicit';
  requestId?: string;
  confirmationTtlMs?: number;
}): Promise<ToolExecutionOutcome> {
  const { actor, toolName, invocationSource, requestId } = params;

  if (!isCanonicalToolName(toolName)) {
    await recordSecurityAuditEvent({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      actorRole: actor.role,
      action: 'tool.execution_denied',
      targetResource: `tool:${toolName.slice(0, 64)}`,
      outcome: 'denied',
      requestId,
      metadata: {
        reason: 'unknown_tool_name',
        invocationSource,
      },
    });
    return {
      status: 'validation_error',
      statusCode: 400,
      error: `Unknown or unsupported tool "${toolName}".`,
    };
  }

  const policy = TOOL_POLICY_REGISTRY[toolName];

  // 1. Authoritative RBAC enforcement
  if (!canAccessTier(actor.role, policy.requiredRole)) {
    await recordSecurityAuditEvent({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      actorRole: actor.role,
      action: 'tool.execution_denied',
      targetResource: `tool:${toolName}`,
      outcome: 'denied',
      requestId,
      metadata: {
        reason: 'insufficient_role',
        requiredRole: policy.requiredRole,
        actorRole: actor.role,
        invocationSource,
      },
    });
    return {
      status: 'denied',
      statusCode: 403,
      reason: 'insufficient_role',
      error: `RBAC Forbidden: Tool "${toolName}" requires ${policy.requiredRole} role or higher.`,
    };
  }

  // 1b. Decision 5: Disable unverified simulated side-effecting tools in production
  if (policy.disabledInProduction && process.env.NODE_ENV === 'production') {
    await recordSecurityAuditEvent({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      actorRole: actor.role,
      action: 'tool.execution_denied',
      targetResource: `tool:${toolName}`,
      outcome: 'denied',
      requestId,
      metadata: {
        reason: 'tool_disabled_in_production',
        simulated: policy.simulated,
        invocationSource,
      },
    });
    return {
      status: 'disabled',
      statusCode: 503,
      reason: 'tool_disabled_in_production',
      error: `Tool "${toolName}" is disabled in production until a verified external on-call integration is configured.`,
    };
  }

  // 2. Strict per-tool argument schema validation
  const parsedArgs = policy.argsSchema.safeParse(params.args ?? {});
  if (!parsedArgs.success) {
    await recordSecurityAuditEvent({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      actorRole: actor.role,
      action: 'tool.execution_denied',
      targetResource: `tool:${toolName}`,
      outcome: 'denied',
      requestId,
      metadata: {
        reason: 'invalid_arguments',
        issue: parsedArgs.error.issues[0]?.message,
        invocationSource,
      },
    });
    return {
      status: 'validation_error',
      statusCode: 400,
      error:
        parsedArgs.error.issues[0]?.message ||
        `Invalid arguments supplied for tool "${toolName}".`,
    };
  }

  const validatedArgs = parsedArgs.data;
  const argsHash = computeCanonicalArgsHash(toolName, validatedArgs);

  // 3. Human-in-the-loop persistent confirmation gate for side-effecting tools
  if (policy.requiresConfirmation) {
    const providedToken =
      invocationSource === 'api' ? params.confirmationToken?.trim() : undefined;

    if (!providedToken) {
      const rawToken = generateRandomTokenHex(32);
      const confirmationIdHash = sha256Hex(rawToken);
      const ttlMs = params.confirmationTtlMs ?? TOOL_CONFIRMATION_TTL_MS;
      const expiresAt = new Date(Date.now() + ttlMs);

      await createToolConfirmation({
        confirmationIdHash,
        actorUid: actor.uid,
        actorRole: actor.role,
        toolName,
        argsHash,
        validatedArgs,
        expiresAt,
      });

      await recordSecurityAuditEvent({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        actorRole: actor.role,
        action: 'tool.confirmation_requested',
        targetResource: `tool:${toolName}`,
        outcome: 'success',
        requestId,
        metadata: {
          invocationSource,
          argsHashPrefix: argsHash.slice(0, 12),
          expiresAt: expiresAt.toISOString(),
        },
      });

      return {
        status: 'confirmation_required',
        statusCode: 202,
        confirmation: {
          confirmationToken: rawToken,
          toolName,
          args: validatedArgs,
          expiresAt: expiresAt.toISOString(),
          summary: policy.summarizeAction(validatedArgs),
          requiredRole: policy.requiredRole,
        },
        message: `Explicit human confirmation is required before executing side-effecting tool "${toolName}".`,
      };
    }

    const consumed = await consumeToolConfirmationAtomic({
      confirmationIdHash: sha256Hex(providedToken),
      actorUid: actor.uid,
      toolName,
      argsHash,
    });

    if (!consumed) {
      await recordSecurityAuditEvent({
        actorUid: actor.uid,
        actorEmail: actor.email ?? null,
        actorRole: actor.role,
        action: 'tool.confirmation_rejected',
        targetResource: `tool:${toolName}`,
        outcome: 'denied',
        requestId,
        metadata: {
          reason: 'invalid_expired_replayed_or_mismatched_confirmation',
          invocationSource,
          argsHashPrefix: argsHash.slice(0, 12),
        },
      });
      return {
        status: 'denied',
        statusCode: 403,
        reason: 'invalid_confirmation_token',
        error:
          'Invalid, expired, already used, or mismatched tool confirmation token.',
      };
    }
  }

  // 4. Bounded execution with pre-execution intent audit for side-effecting tools
  if (policy.sideEffecting) {
    await recordSecurityAuditEvent({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      actorRole: actor.role,
      action: 'tool.execution_started',
      targetResource: `tool:${toolName}`,
      outcome: 'success',
      requestId,
      metadata: {
        invocationSource,
        simulated: policy.simulated,
        confirmed: policy.requiresConfirmation,
        argsHashPrefix: argsHash.slice(0, 12),
      },
    });
  }

  const start = Date.now();
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race<Record<string, unknown>>([
      policy.execute(validatedArgs),
      new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(
          () => reject(new Error(`Tool "${toolName}" timed out`)),
          policy.timeoutMs
        );
      }),
    ]);

    const durationMs = Math.max(6, Date.now() - start);
    recordAgentToolCall({
      toolName,
      args: validatedArgs,
      durationMs,
      requestId,
    });

    await recordSecurityAuditEvent({
      actorUid: actor.uid,
      actorEmail: actor.email ?? null,
      actorRole: actor.role,
      action: 'tool.executed',
      targetResource: `tool:${toolName}`,
      outcome: 'success',
      requestId,
      metadata: {
        invocationSource,
        sideEffecting: policy.sideEffecting,
        simulated: policy.simulated,
        confirmed: policy.requiresConfirmation,
        argsHashPrefix: argsHash.slice(0, 12),
        durationMs,
      },
    });

    return {
      status: 'executed',
      invocation: {
        toolName,
        args: validatedArgs,
        result,
        durationMs,
      },
    };
  } catch (err) {
    const isTimeout =
      err instanceof Error && err.message.includes('timed out');
    emitStructuredLog({
      level: 'error',
      component: 'tools',
      event: isTimeout ? 'tool.execution_timeout' : 'tool.execution_failed',
      requestId,
      metadata: {
        toolName,
        actorUid: actor.uid,
        invocationSource,
      },
      message: `Tool "${toolName}" execution failed: ${err instanceof Error ? err.message : 'unknown error'}`,
    });

    return {
      status: 'error',
      statusCode: isTimeout ? 504 : 500,
      error: isTimeout
        ? `Tool "${toolName}" exceeded execution timeout.`
        : `Tool "${toolName}" failed to execute.`,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
