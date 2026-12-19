import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, {
  type Express,
  type Request,
  type Response,
  type NextFunction,
} from 'express';
import {
  createAuthLayer,
  roleHasPermission,
  type AuthMiddlewareOptions,
  type AuthRequest,
} from './middleware/auth.ts';
import {
  AuthorizationError,
  DocumentConflictError,
  PersistenceError,
  consumeOAuthStateAtomic,
  createOAuthState,
  createOnboardingTrack,
  deleteDocumentById,
  getAgentSettingsList,
  getConnectorSyncLogs,
  getDocumentsList,
  getOnboardingPayload,
  getOrCreateUser,
  getOverviewPayload,
  getRecentQueryLogs,
  getSecurityAuditLogs,
  getSemanticCacheGeneration,
  getSemanticCacheTelemetry,
  getUserByUid,
  getUserConnectorConnection,
  ingestDocument,
  listUsers,
  lookupSemanticCache,
  purgeSemanticCache,
  recordConnectorSyncLog,
  recordQueryLog,
  recordSecurityAuditEvent,
  recordWebhookDeliveryIfNew,
  revokeUserConnectorConnection,
  searchKnowledgeChunks,
  splitIntoChunks,
  storeInSemanticCache,
  toggleOnboardingMilestone,
  updateAgentSettingByKey,
  updateUserRole,
  upsertConnectorDocument,
  upsertUserConnectorConnection,
} from './db/queries.ts';
import {
  GithubPathValidationError,
  GoogleDriveAuthError,
  GoogleDriveValidationError,
  UpstreamConnectorError,
  fetchGithubRepositoryDocs,
  listGoogleDriveDocuments,
  pullGoogleDriveDocumentAsMarkdown,
  verifyGithubWebhookSignatureDetailed,
} from './lib/connectors.ts';
import { GOOGLE_WORKSPACE_SCOPES } from './lib/google-scopes.ts';
import {
  synthesizeRagAnswer,
  type GeminiGenerateClient,
} from './lib/ai.ts';
import { authorizeAndExecuteTool, TOOL_POLICY_REGISTRY } from './lib/tools.ts';
import {
  buildWelcomeMessage,
  postSlackReply,
  type SlackEventPayload,
  verifySlackRequest,
} from './lib/slack.ts';
import {
  emitStructuredLog,
  getObservabilityMetrics,
  recordSlackWebhookMetric,
  requestLoggerMiddleware,
  type TelemetryRequest,
} from './lib/logger.ts';
import {
  createRateLimitMiddleware,
  getRateLimitStatus,
  resetRateLimitBuckets,
} from './lib/resilience.ts';
import {
  ALLOWED_SETTING_KEYS,
  assertSafeProductionConfig,
  authorizeGithubRepoSync,
  ChatQueryRequestSchema,
  ClientErrorTelemetrySchema,
  CreateOnboardingTrackSchema,
  DevGithubWebhookSimulateSchema,
  ExecuteToolRequestSchema,
  GdriveImportRequestSchema,
  getAllowedOrigins,
  getAllowedTiersForRole,
  getEnvValidationReport,
  getTrustedProxyHops,
  GithubSyncRequestSchema,
  GithubWebhookPayloadSchema,
  IngestDocumentRequestSchema,
  isBootstrapAdminIdentity,
  maxRbacRole,
  normalizeRbacRole,
  QueryLogBreakGlassRequestSchema,
  type RbacRole,
  SlackEventPayloadSchema,
  ToggleOnboardingProgressSchema,
  UpdateRoleRequestSchema,
  UpdateSettingRequestSchema,
  validateRuntimeEnv,
} from './lib/env.ts';
import {
  OAUTH_BINDING_COOKIE_NAME,
  buildClearOAuthBindingCookieHeader,
  buildOAuthBindingCookieHeader,
  generatePkcePair,
  generateRandomTokenHex,
  isTokenEncryptionConfigured,
  parseCookies,
  serializeJsonForScript,
  sha256Hex,
  signOAuthBindingCookie,
  verifyOAuthBindingCookie,
} from './lib/oauth-crypto.ts';
import type { HybridSearchMode } from './types/app.ts';

export interface AppServerOptions {
  authOptions?: AuthMiddlewareOptions;
  githubWebhookFetcher?: typeof fetchGithubRepositoryDocs;
  githubOAuthExchangeFetcher?: typeof fetch;
  googleDriveFetcher?: typeof fetch;
  googleDriveTimeoutMs?: number;
  ragAiClient?: GeminiGenerateClient | null;
  upsertConnectorDoc?: typeof upsertConnectorDocument;
  slackFetcher?: typeof fetch;
  serveStatic?: boolean;
  distPath?: string;
}

const APP_SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Resolves the built frontend `dist` directory containing `index.html`,
 * checking both `process.cwd()` and paths relative to `src/app-server.ts`
 * so production deploys succeed regardless of launch working directory.
 */
export function resolveProductionDistPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'dist'),
    path.resolve(APP_SERVER_DIR, '..', 'dist'),
    path.resolve(APP_SERVER_DIR, 'dist'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return null;
}

interface RawBodyRequest extends AuthRequest {
  rawBody?: string;
  rawBodyBuffer?: Buffer;
}

function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isPersistenceFailure(error: unknown): boolean {
  return (
    error instanceof PersistenceError ||
    Boolean((error as { isPersistenceError?: boolean } | null)?.isPersistenceError)
  );
}

function isAuthorizationFailure(error: unknown): error is AuthorizationError {
  return (
    error instanceof AuthorizationError ||
    Boolean(
      (error as { isAuthorizationError?: boolean } | null)?.isAuthorizationError
    )
  );
}

function isDocumentConflictFailure(
  error: unknown
): error is DocumentConflictError {
  return (
    error instanceof DocumentConflictError ||
    Boolean(
      (error as { isDocumentConflictError?: boolean } | null)
        ?.isDocumentConflictError
    )
  );
}

function isGithubPathValidationFailure(
  error: unknown
): error is GithubPathValidationError {
  return (
    error instanceof GithubPathValidationError ||
    Boolean(
      (error as { isGithubPathValidationError?: boolean } | null)
        ?.isGithubPathValidationError
    )
  );
}

function isUpstreamConnectorFailure(
  error: unknown
): error is UpstreamConnectorError {
  return (
    error instanceof UpstreamConnectorError ||
    Boolean(
      (error as { isUpstreamConnectorError?: boolean } | null)
        ?.isUpstreamConnectorError
    )
  );
}

function isGoogleDriveAuthFailure(
  error: unknown
): error is GoogleDriveAuthError {
  return (
    error instanceof GoogleDriveAuthError ||
    Boolean(
      (error as { isGoogleDriveAuthError?: boolean } | null)
        ?.isGoogleDriveAuthError
    )
  );
}

function isGoogleDriveValidationFailure(
  error: unknown
): error is GoogleDriveValidationError {
  return (
    error instanceof GoogleDriveValidationError ||
    Boolean(
      (error as { isGoogleDriveValidationError?: boolean } | null)
        ?.isGoogleDriveValidationError
    )
  );
}

const INTERNAL_PLACEHOLDER_EMAIL_DOMAINS = [
  '@unverified.hippocampus.internal',
  '@users.hippocampus.internal',
] as const;

function isInternalPlaceholderEmail(email: string): boolean {
  const lower = email.trim().toLowerCase();
  return INTERNAL_PLACEHOLDER_EMAIL_DOMAINS.some((suffix) =>
    lower.endsWith(suffix)
  );
}

/**
 * Mission 001.8.5 (F-01): Fail-closed Firebase + database actor email binding
 * required prior to Google Workspace identity verification.
 */
function resolveVerifiedGoogleBindingEmail(
  req: AuthRequest
):
  | { ok: true; email: string }
  | { ok: false; reason: string; error: string } {
  const firebaseIdentity = req.user;
  const actor = req.authUser;

  if (!firebaseIdentity || !actor) {
    return {
      ok: false,
      reason: 'actor_identity_missing',
      error:
        'Authenticated Firebase and application account identities are required for Google Workspace operations.',
    };
  }

  const rawFirebaseEmail =
    typeof firebaseIdentity.email === 'string'
      ? firebaseIdentity.email.trim().toLowerCase()
      : '';
  if (!rawFirebaseEmail || !rawFirebaseEmail.includes('@')) {
    return {
      ok: false,
      reason: 'firebase_email_missing',
      error:
        'Firebase identity token does not include a valid email address required for Google Workspace verification.',
    };
  }

  if (firebaseIdentity.email_verified !== true) {
    return {
      ok: false,
      reason: 'firebase_email_unverified',
      error:
        'Your Firebase account email must be verified before using Google Workspace connectors.',
    };
  }

  const rawDbEmail =
    typeof actor.email === 'string' ? actor.email.trim().toLowerCase() : '';
  if (
    !rawDbEmail ||
    !rawDbEmail.includes('@') ||
    isInternalPlaceholderEmail(rawDbEmail)
  ) {
    return {
      ok: false,
      reason: 'actor_email_unverified_or_missing',
      error:
        'Your Hippocampus account does not have a verified synchronized email address. Complete account synchronization via POST /api/auth/sync.',
    };
  }

  if (rawFirebaseEmail !== rawDbEmail) {
    return {
      ok: false,
      reason: 'actor_email_mismatch_resync_required',
      error:
        'Your Firebase account email does not match your synchronized Hippocampus account email. Re-synchronize your account via POST /api/auth/sync before importing from Google Drive.',
    };
  }

  return { ok: true, email: rawFirebaseEmail };
}

function asyncRoute<TReq extends Request = Request>(
  handler: (req: TReq, res: Response, next: NextFunction) => Promise<unknown>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req as TReq, res, next)).catch(next);
  };
}

type SyncFailureCategory =
  | 'authorization_denied'
  | 'document_conflict'
  | 'validation_error'
  | 'upstream_network_error'
  | 'persistence_unavailable'
  | 'embedding_or_processing_error';

interface PartialSyncContext {
  syncAtomicity: 'per_file';
  partialCommit: boolean;
  totalFetchedFiles: number;
  totalAttemptedFiles: number;
  committedFiles: number;
  committedDocumentIds?: number[];
  committedPaths?: string[];
  failedFilePath?: string;
  failureCategory: SyncFailureCategory;
}

function classifySyncFailureCategory(error: unknown): SyncFailureCategory {
  if (isAuthorizationFailure(error)) return 'authorization_denied';
  if (isDocumentConflictFailure(error)) return 'document_conflict';
  if (
    isGithubPathValidationFailure(error) ||
    isGoogleDriveValidationFailure(error)
  ) {
    return 'validation_error';
  }
  if (isUpstreamConnectorFailure(error)) return 'upstream_network_error';
  if (isPersistenceFailure(error)) return 'persistence_unavailable';
  return 'embedding_or_processing_error';
}

function sendSafeServerError(
  req: TelemetryRequest,
  res: Response,
  fallbackMessage: string,
  error: unknown,
  extraPayload?: { partialSync?: PartialSyncContext }
) {
  const partialSync = extraPayload?.partialSync;
  const partialSyncMeta = partialSync
    ? {
        partialCommit: partialSync.partialCommit,
        committedFiles: partialSync.committedFiles,
        totalFetchedFiles: partialSync.totalFetchedFiles,
        totalAttemptedFiles: partialSync.totalAttemptedFiles,
        failureCategory: partialSync.failureCategory,
      }
    : undefined;
  const partialSyncResponseField = partialSync ? { partialSync } : {};

  if (isAuthorizationFailure(error)) {
    emitStructuredLog({
      level: 'warn',
      component: 'api',
      event: 'authz.data_plane_denied',
      requestId: req.requestId,
      statusCode: 403,
      metadata: {
        route: `${req.method} ${req.path}`,
        ...partialSyncMeta,
      },
      message: error.message,
    });
    return res.status(403).json({
      error: error.message,
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  if (isDocumentConflictFailure(error)) {
    emitStructuredLog({
      level: 'warn',
      component: 'api',
      event: 'documents.duplicate_conflict',
      requestId: req.requestId,
      statusCode: 409,
      metadata: {
        route: `${req.method} ${req.path}`,
        ...partialSyncMeta,
      },
      message: error.message,
    });
    return res.status(409).json({
      error: error.message,
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  if (isGithubPathValidationFailure(error)) {
    emitStructuredLog({
      level: 'warn',
      component: 'api',
      event: 'connector.invalid_path_rejected',
      requestId: req.requestId,
      statusCode: 400,
      metadata: {
        route: `${req.method} ${req.path}`,
        ...partialSyncMeta,
      },
      message: error.message,
    });
    return res.status(400).json({
      error: error.message,
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  if (isGoogleDriveValidationFailure(error)) {
    const statusCode = error.statusCode || 400;
    emitStructuredLog({
      level: 'warn',
      component: 'api',
      event: 'connector.gdrive_validation_rejected',
      requestId: req.requestId,
      statusCode,
      metadata: {
        route: `${req.method} ${req.path}`,
        reason: error.reason,
        ...partialSyncMeta,
      },
      message: error.message,
    });
    return res.status(statusCode).json({
      error: error.message,
      reason: error.reason,
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  if (isGoogleDriveAuthFailure(error)) {
    emitStructuredLog({
      level: 'warn',
      component: 'api',
      event: 'connector.gdrive_auth_denied',
      requestId: req.requestId,
      statusCode: error.statusCode,
      metadata: {
        route: `${req.method} ${req.path}`,
        reason: error.reason,
        ...partialSyncMeta,
      },
      message: error.message,
    });
    return res.status(error.statusCode).json({
      error: error.message,
      reason: error.reason,
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  if (isUpstreamConnectorFailure(error)) {
    emitStructuredLog({
      level: 'error',
      component: 'api',
      event: 'connector.upstream_unavailable',
      requestId: req.requestId,
      statusCode: 502,
      metadata: {
        route: `${req.method} ${req.path}`,
        ...partialSyncMeta,
      },
      message: error.message,
    });
    return res.status(502).json({
      error: error.message,
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  const persistenceDown = isPersistenceFailure(error);
  const statusCode = persistenceDown ? 503 : 500;

  emitStructuredLog({
    level: 'error',
    component: persistenceDown ? 'db' : 'api',
    event: persistenceDown ? 'db.persistence_unavailable' : 'api.internal_error',
    requestId: req.requestId,
    statusCode,
    metadata: {
      route: `${req.method} ${req.path}`,
      errorType: error instanceof Error ? error.name : 'UnknownError',
      ...partialSyncMeta,
    },
    message:
      error instanceof Error
        ? `${fallbackMessage}: ${error.message}`
        : fallbackMessage,
  });

  if (persistenceDown) {
    return res.status(503).json({
      error: 'Persistence service temporarily unavailable.',
      requestId: req.requestId,
      ...partialSyncResponseField,
    });
  }

  // Never expose stack traces, SQL errors, or internal details in production
  const isProd = process.env.NODE_ENV === 'production';
  return res.status(500).json({
    error: isProd ? 'An internal server error occurred.' : fallbackMessage,
    requestId: req.requestId,
    ...partialSyncResponseField,
  });
}

const GITHUB_DELIVERY_ID_REGEX = /^[A-Za-z0-9._:-]{8,128}$/;

const SPA_BASE_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' https://apis.google.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data:",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://api.github.com",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com",
];

export function createApp(options: AppServerOptions = {}): Express {
  validateRuntimeEnv();
  assertSafeProductionConfig();

  const app = express();
  app.disable('x-powered-by');
  // Explicit trusted proxy hop count (AUD-012) — never blanket `true`
  app.set('trust proxy', getTrustedProxyHops());

  const authLayer = createAuthLayer(options.authOptions);
  const {
    requireFirebaseIdentity,
    requireAuthentication,
    requirePermission,
  } = authLayer;

  const fetchRepoDocs =
    options.githubWebhookFetcher ?? fetchGithubRepositoryDocs;
  const oauthExchangeFetch = options.githubOAuthExchangeFetcher ?? fetch;
  const googleDriveFetch = options.googleDriveFetcher ?? fetch;
  const googleDriveTimeoutMs = options.googleDriveTimeoutMs;
  const ragSynthesisOptions =
    'ragAiClient' in options ? { aiClient: options.ragAiClient } : undefined;
  const upsertConnectorDoc =
    options.upsertConnectorDoc ?? upsertConnectorDocument;
  const slackFetch = options.slackFetcher ?? fetch;

  // Isolated development-only Slack simulator dedupe cache (never touches production DB)
  const devSimulatedSlackEventIds = new Set<string>();

  // Security headers & CSP (NEW-007)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const isProd = process.env.NODE_ENV === 'production';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()'
    );
    if (isProd) {
      res.setHeader(
        'Strict-Transport-Security',
        'max-age=31536000; includeSubDomains'
      );
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      );
    } else if (!req.path.startsWith('/auth/github/callback')) {
      const directives = isProd
        ? [...SPA_BASE_CSP_DIRECTIVES, "frame-ancestors 'none'"]
        : SPA_BASE_CSP_DIRECTIVES;
      res.setHeader('Content-Security-Policy', directives.join('; '));
      if (isProd) {
        res.setHeader('X-Frame-Options', 'DENY');
      }
    }

    next();
  });

  // Explicit CORS policy (AUD-012):
  // - Never wildcard on authenticated routes; fail-closed on disallowed origins.
  // - Never trust raw X-Forwarded-Proto or Host headers in production.
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const originHeader = req.headers.origin;
    if (!originHeader) {
      return next();
    }

    const normalizedOrigin = originHeader.trim().replace(/\/$/, '');
    const allowedOrigins = getAllowedOrigins();
    const isProd = process.env.NODE_ENV === 'production';

    let isAllowed = allowedOrigins.includes(normalizedOrigin);

    if (!isAllowed && !isProd) {
      // In development/test only, allow exact same-origin browser requests using Express's trust-proxy-governed req.protocol
      const host = req.get('host');
      const proto = req.protocol || 'http';
      const sameOrigin = host ? `${proto}://${host}` : null;
      isAllowed = sameOrigin !== null && normalizedOrigin === sameOrigin;
    } else if (
      !isAllowed &&
      isProd &&
      allowedOrigins.length === 0 &&
      Boolean(process.env.K_SERVICE?.trim())
    ) {
      // Managed Cloud Run fallback when neither ALLOWED_ORIGINS nor APP_URL was injected:
      // allow exact HTTPS same-origin requests strictly for Cloud Run *.run.app hosts.
      const host = req.get('host')?.trim().toLowerCase();
      if (
        host &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/.test(host) &&
        normalizedOrigin.toLowerCase() === `https://${host}`
      ) {
        isAllowed = true;
      }
    }

    res.setHeader('Vary', 'Origin');

    if (!isAllowed) {
      return res.status(403).json({
        error: 'CORS policy: Request origin is not allowed.',
      });
    }

    res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PATCH, DELETE, OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Google-Access-Token, X-Request-Id'
    );
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  // Preserve exact raw bytes for cryptographic webhook HMAC-SHA256 verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req: RawBodyRequest, _res, buf) => {
        req.rawBodyBuffer = Buffer.from(buf);
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  // Catch malformed JSON bodies cleanly without leaking parser internals
  app.use(
    (
      err: Error & { status?: number; type?: string },
      req: TelemetryRequest,
      res: Response,
      next: NextFunction
    ) => {
      if (err instanceof SyntaxError && err.status === 400) {
        return res.status(400).json({
          error: 'Malformed JSON request body.',
          requestId: req.requestId,
        });
      }
      if (err.type === 'entity.too.large') {
        return res.status(413).json({
          error: 'Request payload exceeds maximum allowed size (1MB).',
          requestId: req.requestId,
        });
      }
      return next(err);
    }
  );

  app.use(requestLoggerMiddleware);

  // =========================================================================
  // PUBLIC HEALTH CHECK (non-sensitive)
  // =========================================================================
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'hippocampus-enterprise',
      timestamp: new Date().toISOString(),
    });
  });

  // =========================================================================
  // AUTHENTICATION & AUTHORITATIVE RBAC ROLE MANAGEMENT
  // =========================================================================

  /**
   * Controlled onboarding / user synchronization endpoint.
   * Requires verified Firebase ID token. Provisions new users with least-privilege
   * 'Engineer' role unless explicitly listed in server-side BOOTSTRAP_ADMIN_EMAILS/UIDS.
   */
  app.post(
    '/api/auth/sync',
    requireFirebaseIdentity,
    async (req: AuthRequest, res: Response) => {
      try {
        if (!req.user) {
          return res.status(401).json({ error: 'Unauthorized' });
        }
        const verifiedUid = req.user.uid;
        const rawFirebaseEmail =
          typeof req.user.email === 'string' ? req.user.email.trim() : '';
        const emailVerified = req.user.email_verified === true;
        const hasVerifiedExternalEmail =
          emailVerified &&
          rawFirebaseEmail.length > 0 &&
          rawFirebaseEmail.includes('@') &&
          !isInternalPlaceholderEmail(rawFirebaseEmail);
        const verifiedName = req.user.name || null;

        const existing = await getUserByUid(verifiedUid);
        // Mission 001.8.5 (F-01): Only persist verified external Firebase emails.
        // Never allow an unverified or missing Firebase email to populate or overwrite
        // users.email; preserve existing email on re-sync or assign an internal placeholder
        // for newly onboarded unverified accounts (retaining least-privilege Engineer role).
        const emailToPersist = hasVerifiedExternalEmail
          ? rawFirebaseEmail.toLowerCase()
          : existing
            ? existing.email
            : `${verifiedUid}@unverified.hippocampus.internal`;

        // AUD-007: Bootstrap admin evaluation applies ONLY on initial user provisioning (!existing).
        // Existing users (including demoted admins) NEVER re-elevate on /api/auth/sync.
        const isBootstrap = !existing
          ? isBootstrapAdminIdentity({
              uid: verifiedUid,
              email: hasVerifiedExternalEmail ? emailToPersist : undefined,
              emailVerified,
            })
          : false;

        const assignedRole: RbacRole | undefined = existing
          ? undefined
          : isBootstrap
            ? 'Admin'
            : 'Engineer';

        const { user, created } = await getOrCreateUser(
          verifiedUid,
          emailToPersist,
          verifiedName,
          assignedRole
        );

        if (created) {
          await recordSecurityAuditEvent({
            actorUid: verifiedUid,
            actorEmail: emailToPersist,
            actorRole: user.role,
            action: 'user.provisioned',
            targetResource: `user:${verifiedUid}`,
            outcome: 'success',
            requestId: req.requestId,
            metadata: {
              assignedRole: user.role,
              bootstrapAdmin: isBootstrap,
              emailVerified,
              usedUnverifiedPlaceholder: !hasVerifiedExternalEmail,
              created,
            },
          });
        } else if (
          hasVerifiedExternalEmail &&
          existing &&
          existing.email.trim().toLowerCase() !== emailToPersist
        ) {
          await recordSecurityAuditEvent({
            actorUid: verifiedUid,
            actorEmail: emailToPersist,
            actorRole: user.role,
            action: 'user.email_synced',
            targetResource: `user:${verifiedUid}`,
            outcome: 'success',
            requestId: req.requestId,
            metadata: {
              previousEmailUpdated: true,
              emailVerified: true,
            },
          });
        } else if (!hasVerifiedExternalEmail && rawFirebaseEmail.length > 0) {
          await recordSecurityAuditEvent({
            actorUid: verifiedUid,
            actorEmail: existing?.email ?? null,
            actorRole: user.role,
            action: 'auth.sync_unverified_email_ignored',
            targetResource: `user:${verifiedUid}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason: 'firebase_email_unverified',
              existingEmailPreserved: Boolean(existing),
            },
          });
        }

        res.json({
          user,
          allowedTiers: getAllowedTiersForRole(user.role),
        });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to sync user account', error);
      }
    }
  );

  app.get(
    '/api/auth/me',
    requireAuthentication,
    (req: AuthRequest, res: Response) => {
      const authUser = req.authUser!;
      res.json({
        user: authUser,
        allowedTiers: getAllowedTiersForRole(authUser.role),
      });
    }
  );

  app.get(
    '/api/auth/users',
    requireAuthentication,
    requirePermission('users:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const allUsers = await listUsers();
        res.json({ users: allUsers });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to list users', error);
      }
    }
  );

  /**
   * Mission 001 Objective B (3.4): Admin-only role mutation with self-modification guard
   * and immutable security audit logging.
   */
  app.patch(
    '/api/auth/role',
    requireAuthentication,
    requirePermission('users:role:update'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const parsed = UpdateRoleRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'role.change_denied',
            targetResource: 'user:invalid',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason: 'validation_failed',
              issue: parsed.error.issues[0]?.message,
            },
          });
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid role update payload. Both targetUid and valid role are required.',
          });
        }

        const { targetUid, role: nextRole } = parsed.data;

        // Prevent self-role modification
        if (targetUid === actor.uid) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'role.change_denied',
            targetResource: `user:${targetUid}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason: 'self_role_modification_forbidden',
              requestedRole: nextRole,
            },
          });
          return res.status(403).json({
            error:
              'Forbidden: Administrators cannot modify their own role directly.',
          });
        }

        const targetUser = await getUserByUid(targetUid);
        if (!targetUser) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'role.change_denied',
            targetResource: `user:${targetUid}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'target_user_not_found' },
          });
          return res.status(404).json({
            error: 'Target user not found.',
          });
        }

        const previousRole = targetUser.role;
        const updated = await updateUserRole(targetUid, nextRole);
        if (!updated) {
          return res.status(404).json({ error: 'Target user not found.' });
        }

        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'role.changed',
          targetResource: `user:${targetUid}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: {
            targetUid,
            previousRole,
            newRole: nextRole,
          },
        });

        res.json({
          user: updated,
          role: updated.role,
          allowedTiers: getAllowedTiersForRole(updated.role),
        });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to update user role', error);
      }
    }
  );

  // =========================================================================
  // INTERACTIVE ONBOARDING CHECKLISTS & COHORT APIS
  // =========================================================================
  app.get(
    '/api/onboarding',
    requireAuthentication,
    requirePermission('onboarding:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const activeUserHandle = `@${actor.email.split('@')[0]}`;
        const payload = await getOnboardingPayload({
          userUid: actor.uid,
          userHandle: activeUserHandle,
          role: actor.role,
        });
        res.json(payload);
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to load onboarding tracks',
          error
        );
      }
    }
  );

  app.post(
    '/api/onboarding/progress',
    requireAuthentication,
    requirePermission('onboarding:progress:self'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const callerHandle = `@${actor.email.split('@')[0]}`;

        const parsed = ToggleOnboardingProgressSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid onboarding progress payload.',
          });
        }

        const rawTarget = parsed.data.userHandle || callerHandle;
        const targetHandle = rawTarget.startsWith('@')
          ? rawTarget
          : `@${rawTarget}`;
        const canManageCohort = roleHasPermission(
          actor.role,
          'onboarding:manage'
        );

        // AUD-013: Resource-owner RBAC enforcement by immutable userUid & handle
        if (!canManageCohort) {
          const uidMismatch =
            Boolean(parsed.data.targetUid) &&
            parsed.data.targetUid !== actor.uid;
          const handleMismatch =
            targetHandle.toLowerCase() !== callerHandle.toLowerCase();

          if (uidMismatch || handleMismatch) {
            await recordSecurityAuditEvent({
              actorUid: actor.uid,
              actorEmail: actor.email,
              actorRole: actor.role,
              action: 'authz.resource_denied',
              targetResource: `onboarding_progress:${parsed.data.targetUid || targetHandle}`,
              outcome: 'denied',
              requestId: req.requestId,
              metadata: {
                reason: 'engineer_cross_user_progress_denied',
                callerUid: actor.uid,
                callerHandle,
                targetUid: parsed.data.targetUid,
                targetHandle,
              },
            });
            return res.status(403).json({
              error: `RBAC Forbidden: Engineer role can only update their own milestones (${callerHandle}).`,
            });
          }
        }

        const resolvedUserUid = !canManageCohort
          ? actor.uid
          : parsed.data.targetUid ??
            (targetHandle.toLowerCase() === callerHandle.toLowerCase()
              ? actor.uid
              : null);

        const updated = await toggleOnboardingMilestone({
          userUid: resolvedUserUid,
          userHandle: targetHandle,
          displayName: parsed.data.displayName || actor.displayName || undefined,
          engineerRole: parsed.data.engineerRole,
          trackId: parsed.data.trackId,
          completed: parsed.data.completed,
          assignedBy: callerHandle,
          notes: parsed.data.notes,
        });

        res.json({ progress: updated });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to update onboarding milestone',
          error
        );
      }
    }
  );

  app.post(
    '/api/onboarding/tracks',
    requireAuthentication,
    requirePermission('onboarding:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const parsed = CreateOnboardingTrackSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid onboarding milestone payload.',
          });
        }

        const created = await createOnboardingTrack(parsed.data);
        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'onboarding.track_created',
          targetResource: `onboarding_track:${created.id}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: { phase: created.phase, targetRole: created.targetRole },
        });
        res.status(201).json({ track: created });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to create onboarding milestone',
          error
        );
      }
    }
  );

  // =========================================================================
  // EXTERNAL CONNECTORS (GITHUB & GOOGLE WORKSPACE)
  // =========================================================================
  app.get(
    '/api/connectors',
    requireAuthentication,
    requirePermission('connectors:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const [syncLogs, userGithubConn] = await Promise.all([
          getConnectorSyncLogs(),
          getUserConnectorConnection(actor.uid, 'github'),
        ]);
        const connectedAndUsable = Boolean(
          userGithubConn &&
            !userGithubConn.reconnectRequired &&
            userGithubConn.accessToken
        );
        res.json({
          githubOAuthConfigured: Boolean(
            process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
          ),
          githubSessionConnected: connectedAndUsable,
          githubReconnectRequired: Boolean(userGithubConn?.reconnectRequired),
          githubConnectedUser: connectedAndUsable
            ? userGithubConn?.externalUsername ?? null
            : null,
          googleWorkspaceScopes: GOOGLE_WORKSPACE_SCOPES,
          devSimulatorEnabled: process.env.NODE_ENV === 'development',
          syncLogs,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to load external connectors state',
          error
        );
      }
    }
  );

  app.post(
    '/api/connectors/github/disconnect',
    requireAuthentication,
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const result = await revokeUserConnectorConnection(actor.uid, 'github');
        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'connector.github_oauth_disconnected',
          targetResource: `connector:github:${actor.uid}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: { revoked: result.revoked },
        });
        return res.json({ disconnected: true, revoked: result.revoked });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to disconnect GitHub OAuth connection',
          error
        );
      }
    }
  );

  app.get(
    '/api/connectors/github/auth-url',
    requireAuthentication,
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const isProd = process.env.NODE_ENV === 'production';
        const clientId = process.env.GITHUB_CLIENT_ID?.trim();
        const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
        const configuredAppUrl = process.env.APP_URL?.trim();

        if (isProd) {
          if (!configuredAppUrl || configuredAppUrl.startsWith('MY_')) {
            return res.status(503).json({
              error:
                'GitHub OAuth requires explicit APP_URL in production.',
            });
          }
          if (!clientId || !clientSecret) {
            return res.status(503).json({
              error:
                'GitHub OAuth is not configured in production (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET missing).',
            });
          }
          if (!isTokenEncryptionConfigured()) {
            return res.status(503).json({
              error:
                'GitHub OAuth token encryption is not configured in production (CONNECTOR_TOKEN_ENCRYPTION_KEY missing).',
            });
          }
        }

        const baseUrl = (
          configuredAppUrl && !configuredAppUrl.startsWith('MY_')
            ? configuredAppUrl
            : `${req.protocol}://${req.get('host')}`
        ).replace(/\/$/, '');

        let targetOrigin: string;
        try {
          targetOrigin = new URL(baseUrl).origin;
        } catch {
          return res.status(500).json({
            error: 'Invalid server APP_URL configuration.',
          });
        }

        const redirectUri = `${baseUrl}/auth/github/callback`;
        const rawState = generateRandomTokenHex(32);
        const stateHash = sha256Hex(rawState);
        const bindingNonce = generateRandomTokenHex(32);
        const bindingHash = sha256Hex(bindingNonce);
        const pkce = generatePkcePair();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        await createOAuthState({
          stateHash,
          provider: 'github',
          actorUid: actor.uid,
          actorRole: actor.role,
          bindingHash,
          codeVerifier: pkce.codeVerifier,
          targetOrigin,
          redirectUri,
          expiresAt,
        });

        const signedBindingCookie = signOAuthBindingCookie(bindingNonce);
        res.setHeader(
          'Set-Cookie',
          buildOAuthBindingCookieHeader(signedBindingCookie, {
            isSecureContext: targetOrigin.startsWith('https://'),
            maxAgeSeconds: 600,
          })
        );

        if (!clientId) {
          return res.json({
            configured: false,
            redirectUri,
            url: `${redirectUri}?code=simulated_github_oauth_code&state=${encodeURIComponent(rawState)}&mode=handshake`,
          });
        }

        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          scope: 'repo read:user',
          state: rawState,
          code_challenge: pkce.codeChallenge,
          code_challenge_method: pkce.codeChallengeMethod,
        });

        return res.json({
          configured: true,
          redirectUri,
          url: `https://github.com/login/oauth/authorize?${params.toString()}`,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to initiate GitHub OAuth flow',
          error
        );
      }
    }
  );

  app.get(
    ['/auth/github/callback', '/auth/github/callback/'],
    async (req: TelemetryRequest, res: Response) => {
      try {
        const code =
          typeof req.query.code === 'string' ? req.query.code.trim() : '';
        const state =
          typeof req.query.state === 'string' ? req.query.state.trim() : '';
        const clientId = process.env.GITHUB_CLIENT_ID?.trim();
        const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
        const isProd = process.env.NODE_ENV === 'production';

        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        );

        if (!code || !state) {
          return res
            .status(400)
            .send('Missing GitHub OAuth code or state parameter.');
        }

        // AUD-004: Verify HttpOnly signed browser-binding cookie before consuming state
        const cookies = parseCookies(req.headers.cookie);
        const verifiedCookie = verifyOAuthBindingCookie(
          cookies[OAUTH_BINDING_COOKIE_NAME]
        );
        if (!verifiedCookie.valid) {
          await recordSecurityAuditEvent({
            actorUid: 'oauth:github',
            actorRole: 'System',
            action: 'connector.github_oauth_binding_missing',
            targetResource: 'GET /auth/github/callback',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'missing_or_invalid_binding_cookie' },
          });
          return res
            .status(403)
            .send(
              'OAuth browser-binding cookie missing or invalid. Please initiate GitHub OAuth from the Hippocampus console.'
            );
        }

        // Mission 001.8 (NEW-009): Atomically bind expectedBindingHash inside SQL WHERE
        // so an attacker with a mismatched cookie CANNOT consume or DoS the victim's valid state.
        const consumed = await consumeOAuthStateAtomic(
          sha256Hex(state),
          verifiedCookie.bindingHash
        );
        if (consumed.bindingMismatch) {
          await recordSecurityAuditEvent({
            actorUid: 'oauth:github',
            actorRole: 'System',
            action: 'connector.github_oauth_binding_mismatch',
            targetResource: 'GET /auth/github/callback',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'csrf_binding_hash_mismatch_state_preserved' },
          });
          return res
            .status(403)
            .send('GitHub OAuth session binding mismatch. Request rejected.');
        }

        const stateRecord = consumed.state;
        if (!stateRecord) {
          return res
            .status(400)
            .send('Invalid, expired, or already-used GitHub OAuth state.');
        }

        // Clear one-time binding cookie only after verified atomic state consumption
        res.setHeader(
          'Set-Cookie',
          buildClearOAuthBindingCookieHeader({
            isSecureContext: stateRecord.targetOrigin.startsWith('https://'),
          })
        );

        if (
          isProd &&
          (!clientId ||
            !clientSecret ||
            code === 'simulated_github_oauth_code')
        ) {
          return res
            .status(403)
            .send('Simulated GitHub OAuth is disabled in production.');
        }

        let accessToken = '';
        let connectedUser = '';

        if (!isProd && !clientId && code === 'simulated_github_oauth_code') {
          accessToken = 'dev_simulated_github_oauth_token';
          connectedUser = '@dev-github-user';
        } else {
          if (!clientId || !clientSecret) {
            return res
              .status(503)
              .send('GitHub OAuth client credentials are not configured.');
          }

          let tokenRes: globalThis.Response;
          try {
            tokenRes = await oauthExchangeFetch(
              'https://github.com/login/oauth/access_token',
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Accept: 'application/json',
                },
                redirect: 'error',
                signal: AbortSignal.timeout(10_000),
                body: JSON.stringify({
                  client_id: clientId,
                  client_secret: clientSecret,
                  code,
                  redirect_uri: stateRecord.redirectUri,
                  code_verifier: stateRecord.codeVerifier,
                }),
              }
            );
          } catch (err) {
            await recordSecurityAuditEvent({
              actorUid: stateRecord.actorUid,
              actorRole: stateRecord.actorRole,
              action: 'connector.github_oauth_failed',
              targetResource: 'connector:github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: {
                stage: 'token_exchange_network',
                errorType: err instanceof Error ? err.name : 'UnknownError',
              },
            });
            return res
              .status(502)
              .send(
                'GitHub OAuth token exchange failed. Please retry authentication.'
              );
          }

          if (!tokenRes.ok) {
            await recordSecurityAuditEvent({
              actorUid: stateRecord.actorUid,
              actorRole: stateRecord.actorRole,
              action: 'connector.github_oauth_failed',
              targetResource: 'connector:github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: {
                stage: 'token_exchange_http',
                httpStatus: tokenRes.status,
              },
            });
            return res
              .status(502)
              .send(
                'GitHub OAuth token exchange was rejected. Please retry authentication.'
              );
          }

          const tokenData = (await tokenRes.json()) as {
            access_token?: string;
            error?: string;
          };
          if (!tokenData.access_token) {
            await recordSecurityAuditEvent({
              actorUid: stateRecord.actorUid,
              actorRole: stateRecord.actorRole,
              action: 'connector.github_oauth_failed',
              targetResource: 'connector:github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: {
                stage: 'token_missing',
                oauthError: tokenData.error || 'missing_access_token',
              },
            });
            return res
              .status(502)
              .send(
                'GitHub OAuth did not return an access token. Please retry authentication.'
              );
          }

          accessToken = tokenData.access_token;

          let userRes: globalThis.Response;
          try {
            userRes = await oauthExchangeFetch('https://api.github.com/user', {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/vnd.github+json',
                'User-Agent': 'Hippocampus-Enterprise-Agent',
              },
              redirect: 'error',
              signal: AbortSignal.timeout(10_000),
            });
          } catch (err) {
            await recordSecurityAuditEvent({
              actorUid: stateRecord.actorUid,
              actorRole: stateRecord.actorRole,
              action: 'connector.github_oauth_failed',
              targetResource: 'connector:github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: {
                stage: 'user_profile_network',
                errorType: err instanceof Error ? err.name : 'UnknownError',
              },
            });
            return res
              .status(502)
              .send(
                'Failed to verify GitHub user identity. Connection was not saved.'
              );
          }

          if (!userRes.ok) {
            await recordSecurityAuditEvent({
              actorUid: stateRecord.actorUid,
              actorRole: stateRecord.actorRole,
              action: 'connector.github_oauth_failed',
              targetResource: 'connector:github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: {
                stage: 'user_profile_http',
                httpStatus: userRes.status,
              },
            });
            return res
              .status(502)
              .send(
                'GitHub identity verification failed. Connection was not saved.'
              );
          }

          const userJson = (await userRes.json()) as { login?: string };
          if (!userJson.login || typeof userJson.login !== 'string') {
            await recordSecurityAuditEvent({
              actorUid: stateRecord.actorUid,
              actorRole: stateRecord.actorRole,
              action: 'connector.github_oauth_failed',
              targetResource: 'connector:github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: { stage: 'user_profile_missing_login' },
            });
            return res
              .status(502)
              .send(
                'GitHub profile response did not contain a valid username. Connection was not saved.'
              );
          }

          connectedUser = `@${userJson.login.replace(/^@+/, '')}`;
        }

        // Persist per-user AES-256-GCM encrypted GitHub connection in PostgreSQL
        await upsertUserConnectorConnection({
          userUid: stateRecord.actorUid,
          provider: 'github',
          externalUsername: connectedUser,
          accessToken,
        });

        await recordSecurityAuditEvent({
          actorUid: stateRecord.actorUid,
          actorRole: stateRecord.actorRole,
          action: 'connector.github_oauth_connected',
          targetResource: `connector:github:${stateRecord.actorUid}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: { username: connectedUser },
        });

        const safeUserHtml = escapeHtml(connectedUser);
        const safeUserScript = serializeJsonForScript(connectedUser);
        const safeOriginScript = serializeJsonForScript(
          stateRecord.targetOrigin
        );
        const cspNonce = crypto.randomBytes(16).toString('base64');

        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader(
          'Content-Security-Policy',
          `default-src 'none'; script-src 'nonce-${cspNonce}'; style-src 'nonce-${cspNonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
        );
        return res.send(`<!DOCTYPE html>
<html>
  <head>
    <title>GitHub OAuth Connected — Hippocampus</title>
    <style nonce="${cspNonce}">
      body { font-family: system-ui, sans-serif; background: #090D16; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
      .card { border: 1px solid #1e293b; background: #0f172a; border-radius: 12px; padding: 24px 32px; text-align: center; max-width: 380px; }
      .badge { color: #34d399; font-weight: 600; font-size: 14px; margin-bottom: 8px; }
      p { color: #94a3b8; font-size: 12px; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="badge">GitHub Connected (${safeUserHtml})</div>
      <p>Authentication successful. This popup window will close automatically.</p>
    </div>
    <script nonce="${cspNonce}">
      if (window.opener) {
        window.opener.postMessage({ type: 'GITHUB_OAUTH_SUCCESS', username: ${safeUserScript} }, ${safeOriginScript});
        setTimeout(() => window.close(), 350);
      }
    </script>
  </body>
</html>`);
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to complete GitHub OAuth callback',
          error
        );
      }
    }
  );

  app.post(
    '/api/connectors/github/sync',
    requireAuthentication,
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      let partialSyncPayload: PartialSyncContext | undefined;
      try {
        const actor = req.authUser!;
        const parsed = GithubSyncRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message || 'Invalid GitHub sync payload.',
          });
        }

        const {
          repoFullName: cleanRepo,
          branch: cleanBranch,
          accessLevel: targetTier,
        } = parsed.data;

        // Mission 001.8 (NEW-004): Enforce shared GITHUB_ALLOWED_REPOS policy on manual sync
        const repoAuth = authorizeGithubRepoSync(cleanRepo);
        if (!repoAuth.allowed) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.github_repo_denied',
            targetResource: `connector:github:${cleanRepo}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: repoAuth.reason, repoFullName: cleanRepo },
          });
          return res.status(repoAuth.statusCode || 403).json({
            error: repoAuth.error,
          });
        }

        if (
          targetTier === 'Admin' &&
          !roleHasPermission(actor.role, 'sources:ingest:admin')
        ) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'authz.denied',
            targetResource: `connector:github:${cleanRepo}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'admin_tier_ingest_forbidden' },
          });
          return res.status(403).json({
            error:
              'RBAC Forbidden: Only Admin can ingest Admin-classified GitHub docs.',
          });
        }

        // Decision 4 (AUD-004 + Target C): Never accept client-supplied githubToken.
        // Strictly use the authenticated actor's own GitHub OAuth connection, or
        // explicitly authorized server PAT for Admin actors only.
        const userConn = await getUserConnectorConnection(actor.uid, 'github');
        const userOAuthToken =
          userConn && !userConn.reconnectRequired
            ? userConn.accessToken || undefined
            : undefined;
        const serverServiceToken =
          actor.role === 'Admin'
            ? process.env.GITHUB_PERSONAL_ACCESS_TOKEN || undefined
            : undefined;
        const tokenToUse = userOAuthToken || serverServiceToken;

        const {
          files: fetchedFiles,
          commitSha: repoCommitSha,
          liveApiUsed,
        } = await fetchRepoDocs(cleanRepo, cleanBranch, tokenToUse);

        let totalChunksUpserted = 0;
        let attemptedFiles = 0;
        const committedPaths: string[] = [];
        const upsertedDocs: Array<{
          documentId: number;
          title: string;
          chunksUpserted: number;
          action: 'updated' | 'inserted';
        }> = [];

        for (const file of fetchedFiles) {
          attemptedFiles += 1;
          try {
            const result = await upsertConnectorDoc({
              title: file.title,
              sourceType: 'github',
              sourceUrl: file.sourceUrl,
              accessLevel: targetTier,
              content: file.content,
              userId: actor.uid,
              actor: { uid: actor.uid, role: actor.role },
              metadata: {
                repoFullName: cleanRepo,
                branch: cleanBranch,
                path: file.path,
                sha: file.sha || repoCommitSha,
                liveApiUsed,
              },
            });
            if (result.adminOverride || result.reclassified) {
              await recordSecurityAuditEvent({
                actorUid: actor.uid,
                actorEmail: actor.email,
                actorRole: actor.role,
                action: result.adminOverride
                  ? 'authz.document_admin_override'
                  : 'authz.document_reclassified',
                targetResource: `document:${result.documentId}`,
                outcome: 'success',
                requestId: req.requestId,
                metadata: {
                  sourceType: 'github',
                  repoFullName: cleanRepo,
                  sourceUrl: file.sourceUrl,
                  previousOwnerUid: result.previousOwnerUid,
                  previousAccessLevel: result.previousAccessLevel,
                  newAccessLevel: result.accessLevel,
                  adminOverride: result.adminOverride,
                  reclassified: result.reclassified,
                },
              });
            }
            totalChunksUpserted += result.chunksUpserted;
            upsertedDocs.push(result);
            committedPaths.push(file.path);
          } catch (upsertErr) {
            const failureCategory = classifySyncFailureCategory(upsertErr);
            const committedDocumentIds = upsertedDocs.map((d) => d.documentId);
            const partialCommit = upsertedDocs.length > 0;
            partialSyncPayload = {
              syncAtomicity: 'per_file',
              partialCommit,
              totalFetchedFiles: fetchedFiles.length,
              totalAttemptedFiles: attemptedFiles,
              committedFiles: upsertedDocs.length,
              committedDocumentIds,
              committedPaths: [...committedPaths],
              failedFilePath: file.path,
              failureCategory,
            };

            // Mission 001.8.7 (F-09): Record consistent partial-failure audit & sync logs
            // across ALL failure classes (authz, conflict, persistence, upstream, processing).
            // Wrapped in best-effort guard so a DB outage never masks a 503 response.
            try {
              await recordSecurityAuditEvent({
                actorUid: actor.uid,
                actorEmail: actor.email,
                actorRole: actor.role,
                action: isAuthorizationFailure(upsertErr)
                  ? 'authz.document_overwrite_denied'
                  : 'connector.github_sync_partial_failure',
                targetResource: `connector:github:${cleanRepo}`,
                outcome: isAuthorizationFailure(upsertErr)
                  ? 'denied'
                  : 'failure',
                requestId: req.requestId,
                metadata: {
                  reason: isAuthorizationFailure(upsertErr)
                    ? 'owner_mismatch_or_tier_forbidden'
                    : failureCategory,
                  failureCategory,
                  sourceUrl: file.sourceUrl,
                  failedFilePath: file.path,
                  requestedTier: targetTier,
                  syncAtomicity: 'per_file',
                  partialCommit,
                  previouslyCommittedFiles: upsertedDocs.length,
                  previouslyCommittedDocumentIds: committedDocumentIds,
                  committedFiles: upsertedDocs.length,
                  committedDocumentIds,
                  committedPaths: [...committedPaths],
                  totalAttemptedFiles: attemptedFiles,
                  totalFetchedFiles: fetchedFiles.length,
                },
              });
            } catch (auditErr) {
              emitStructuredLog({
                level: 'warn',
                component: 'api',
                event: 'connector.github_sync_audit_record_failed',
                requestId: req.requestId,
                metadata: {
                  repoFullName: cleanRepo,
                  failureCategory,
                  committedFiles: upsertedDocs.length,
                  totalFetchedFiles: fetchedFiles.length,
                  auditErrorType:
                    auditErr instanceof Error ? auditErr.name : 'UnknownError',
                },
                message:
                  'Failed to persist GitHub sync partial-failure security audit entry.',
              });
            }

            if (!isPersistenceFailure(upsertErr)) {
              try {
                await recordConnectorSyncLog({
                  provider: 'github',
                  target: cleanRepo,
                  branchOrFolder: `refs/heads/${cleanBranch}`,
                  triggerType: 'manual_sync',
                  status: partialCommit ? 'PartialFailure' : 'Failed',
                  filesProcessed: upsertedDocs.length,
                  chunksUpserted: totalChunksUpserted,
                  commitSha: (
                    fetchedFiles[0]?.sha ||
                    repoCommitSha ||
                    'HEAD'
                  ).slice(0, 7),
                  details: partialCommit
                    ? `Partial failure (${failureCategory}) on ${cleanRepo}@${cleanBranch}: committed ${upsertedDocs.length}/${fetchedFiles.length} file(s) (${totalChunksUpserted} chunks) before failing on ${file.path}.`
                    : `Failed (${failureCategory}) on ${cleanRepo}@${cleanBranch} at ${file.path} (0/${fetchedFiles.length} file(s) committed).`,
                });
              } catch (syncLogErr) {
                emitStructuredLog({
                  level: 'warn',
                  component: 'api',
                  event: 'connector.github_sync_log_record_failed',
                  requestId: req.requestId,
                  metadata: {
                    repoFullName: cleanRepo,
                    failureCategory,
                    committedFiles: upsertedDocs.length,
                    totalFetchedFiles: fetchedFiles.length,
                    syncLogErrorType:
                      syncLogErr instanceof Error
                        ? syncLogErr.name
                        : 'UnknownError',
                  },
                  message:
                    'Failed to persist GitHub sync partial-failure connector_sync_logs entry.',
                });
              }
            }

            throw upsertErr;
          }
        }

        const syncLog = await recordConnectorSyncLog({
          provider: 'github',
          target: cleanRepo,
          branchOrFolder: `refs/heads/${cleanBranch}`,
          triggerType: 'manual_sync',
          status: 'Synced',
          filesProcessed: fetchedFiles.length,
          chunksUpserted: totalChunksUpserted,
          commitSha: (fetchedFiles[0]?.sha || repoCommitSha || 'HEAD').slice(
            0,
            7
          ),
          details: `Synced ${fetchedFiles.length} Markdown/TXT file(s) from ${cleanRepo}@${cleanBranch} and upserted ${totalChunksUpserted} vector chunks.`,
        });

        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'connector.github_synced',
          targetResource: `connector:github:${cleanRepo}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: {
            branch: cleanBranch,
            accessLevel: targetTier,
            filesProcessed: fetchedFiles.length,
            chunksUpserted: totalChunksUpserted,
          },
        });

        res.json({
          synced: true,
          repoFullName: cleanRepo,
          branch: cleanBranch,
          filesProcessed: fetchedFiles.length,
          chunksUpserted: totalChunksUpserted,
          documents: upsertedDocs,
          syncLog,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to sync GitHub repository',
          error,
          partialSyncPayload ? { partialSync: partialSyncPayload } : undefined
        );
      }
    }
  );

  // =========================================================================
  // MISSION 001 OBJECTIVE C: PRODUCTION GITHUB WEBHOOK (MANDATORY HMAC-SHA256)
  // Zero simulator bypasses. Verifies exact raw bytes with crypto.timingSafeEqual.
  // =========================================================================
  app.post(
    '/api/webhooks/github',
    createRateLimitMiddleware('github'),
    async (req: RawBodyRequest, res: Response) => {
      let partialSyncPayload: PartialSyncContext | undefined;
      try {
        const signature = req.headers['x-hub-signature-256'] as
          | string
          | undefined;
        const githubEvent = (
          (req.headers['x-github-event'] as string | undefined) || ''
        )
          .trim()
          .toLowerCase();
        const deliveryId = (
          (req.headers['x-github-delivery'] as string | undefined) || ''
        ).trim();

        // Mandatory HMAC-SHA256 verification over exact raw request bytes (never re-serialized JSON!)
        const verification = verifyGithubWebhookSignatureDetailed(
          signature,
          req.rawBodyBuffer
        );

        if (!verification.valid) {
          if (verification.reason === 'missing_secret') {
            await recordSecurityAuditEvent({
              actorUid: 'webhook:github',
              actorRole: 'System',
              action: 'webhook.config_missing',
              targetResource: 'POST /api/webhooks/github',
              outcome: 'failure',
              requestId: req.requestId,
              metadata: {
                reason: 'missing_github_webhook_secret',
                deliveryId: deliveryId || undefined,
              },
            });
            return res.status(503).json({
              error:
                'GitHub webhook verification is not configured on this server.',
            });
          }

          await recordSecurityAuditEvent({
            actorUid: 'webhook:github',
            actorRole: 'System',
            action: 'webhook.signature_failed',
            targetResource: 'POST /api/webhooks/github',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason: verification.reason,
              event: githubEvent || 'missing',
              deliveryId: deliveryId || undefined,
              simulatorHeaderPresent: Boolean(
                req.headers['x-hippocampus-simulator']
              ),
            },
          });

          return res.status(401).json({
            error: 'Invalid or missing GitHub webhook X-Hub-Signature-256.',
          });
        }

        // Validate GitHub event type
        if (!githubEvent || !['push', 'ping'].includes(githubEvent)) {
          return res.status(400).json({
            error: `Unsupported or missing X-GitHub-Event header: "${githubEvent || 'none'}".`,
          });
        }

        // AUD-008: Mandatory X-GitHub-Delivery header for replay protection (fail closed)
        if (!deliveryId || !GITHUB_DELIVERY_ID_REGEX.test(deliveryId)) {
          await recordSecurityAuditEvent({
            actorUid: 'webhook:github',
            actorRole: 'System',
            action: 'webhook.missing_delivery_id',
            targetResource: 'POST /api/webhooks/github',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { event: githubEvent },
          });
          return res.status(400).json({
            error:
              'Missing or malformed X-GitHub-Delivery header required for replay protection.',
          });
        }

        // Validate payload schema (production webhook does NOT accept simulatedDocs)
        const parsed = GithubWebhookPayloadSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid GitHub webhook payload.',
          });
        }

        const payload = parsed.data;

        if (githubEvent === 'ping') {
          return res.status(200).json({
            ok: true,
            status: 'pong',
            deliveryId,
          });
        }

        const repoFullName = payload.repository?.full_name;
        if (!repoFullName) {
          return res.status(400).json({
            error: 'GitHub push payload must include repository.full_name.',
          });
        }

        // Mission 001.8 (NEW-004): Enforce shared GITHUB_ALLOWED_REPOS (fails closed in production)
        const repoAuth = authorizeGithubRepoSync(repoFullName);
        if (!repoAuth.allowed) {
          await recordSecurityAuditEvent({
            actorUid: 'webhook:github',
            actorRole: 'System',
            action: 'webhook.repo_not_allowed',
            targetResource: `github:${repoFullName}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              repoFullName,
              deliveryId,
              reason: repoAuth.reason,
            },
          });
          return res.status(repoAuth.statusCode || 403).json({
            error: repoAuth.error,
          });
        }

        // Persistent delivery replay protection / idempotency via mandatory X-GitHub-Delivery
        const { isNew } = await recordWebhookDeliveryIfNew({
          provider: 'github',
          deliveryId,
          eventType: githubEvent,
        });
        if (!isNew) {
          await recordSecurityAuditEvent({
            actorUid: 'webhook:github',
            actorRole: 'System',
            action: 'webhook.duplicate_suppressed',
            targetResource: `github:${repoFullName}`,
            outcome: 'success',
            requestId: req.requestId,
            metadata: { deliveryId },
          });
          return res.status(200).json({
            ok: true,
            status: 'duplicate_delivery_ignored',
            deliveryId,
          });
        }

        const ref = payload.ref || 'refs/heads/main';
        const commitSha = (
          payload.after ||
          payload.commits?.[0]?.id ||
          'HEAD'
        ).slice(0, 7);

        if (ref !== 'refs/heads/main' && ref !== 'refs/heads/master') {
          const skippedLog = await recordConnectorSyncLog({
            provider: 'github',
            target: repoFullName,
            branchOrFolder: ref,
            triggerType: 'webhook_push',
            status: 'Skipped',
            filesProcessed: 0,
            chunksUpserted: 0,
            commitSha,
            details: `Ignored push event on non-default branch ${ref} (listener only indexes refs/heads/main).`,
          });
          return res.status(200).json({
            ok: true,
            status: 'skipped_non_main_branch',
            ref,
            syncLog: skippedLog,
          });
        }

        // Background webhook uses dedicated server service token only — never another user's OAuth token
        const fetched = await fetchRepoDocs(
          repoFullName,
          'main',
          process.env.GITHUB_PERSONAL_ACCESS_TOKEN || undefined
        );

        let totalChunksUpserted = 0;
        const upsertedDocs: Array<{
          documentId: number;
          title: string;
          chunksUpserted: number;
          action: 'updated' | 'inserted';
        }> = [];

        let attemptedFiles = 0;
        const committedPaths: string[] = [];

        for (const doc of fetched.files) {
          attemptedFiles += 1;
          try {
            const upserted = await upsertConnectorDoc({
              title: doc.title,
              sourceType: 'github',
              sourceUrl: doc.sourceUrl,
              accessLevel: 'Engineer',
              content: doc.content,
              actor: {
                uid: 'webhook:github',
                role: 'Engineer',
                isSystemWebhook: true,
              },
              metadata: {
                repoFullName,
                ref,
                commitSha,
                path: doc.path,
                deliveryId: deliveryId || undefined,
              },
            });
            totalChunksUpserted += upserted.chunksUpserted;
            upsertedDocs.push(upserted);
            committedPaths.push(doc.path);
          } catch (upsertErr) {
            const failureCategory = classifySyncFailureCategory(upsertErr);
            const committedDocumentIds = upsertedDocs.map((d) => d.documentId);
            const partialCommit = upsertedDocs.length > 0;
            // Webhook responses report non-sensitive partial-commit state without internal DB IDs;
            // full document IDs and failed path are persisted in security_audit_logs and connector_sync_logs.
            partialSyncPayload = {
              syncAtomicity: 'per_file',
              partialCommit,
              totalFetchedFiles: fetched.files.length,
              totalAttemptedFiles: attemptedFiles,
              committedFiles: upsertedDocs.length,
              failureCategory,
            };

            try {
              await recordSecurityAuditEvent({
                actorUid: 'webhook:github',
                actorRole: 'System',
                action: isAuthorizationFailure(upsertErr)
                  ? 'authz.document_overwrite_denied'
                  : 'webhook.github_partial_failure',
                targetResource: `github:${repoFullName}`,
                outcome: isAuthorizationFailure(upsertErr)
                  ? 'denied'
                  : 'failure',
                requestId: req.requestId,
                metadata: {
                  reason: isAuthorizationFailure(upsertErr)
                    ? 'webhook_owner_or_tier_forbidden'
                    : failureCategory,
                  failureCategory,
                  sourceUrl: doc.sourceUrl,
                  failedFilePath: doc.path,
                  deliveryId: deliveryId || undefined,
                  syncAtomicity: 'per_file',
                  partialCommit,
                  previouslyCommittedFiles: upsertedDocs.length,
                  previouslyCommittedDocumentIds: committedDocumentIds,
                  committedFiles: upsertedDocs.length,
                  committedDocumentIds,
                  committedPaths: [...committedPaths],
                  totalAttemptedFiles: attemptedFiles,
                  totalFetchedFiles: fetched.files.length,
                },
              });
            } catch (auditErr) {
              emitStructuredLog({
                level: 'warn',
                component: 'api',
                event: 'webhook.github_audit_record_failed',
                requestId: req.requestId,
                metadata: {
                  repoFullName,
                  failureCategory,
                  committedFiles: upsertedDocs.length,
                  totalFetchedFiles: fetched.files.length,
                  auditErrorType:
                    auditErr instanceof Error ? auditErr.name : 'UnknownError',
                },
                message:
                  'Failed to persist GitHub webhook partial-failure security audit entry.',
              });
            }

            if (!isPersistenceFailure(upsertErr)) {
              try {
                await recordConnectorSyncLog({
                  provider: 'github',
                  target: repoFullName,
                  branchOrFolder: ref,
                  triggerType: 'webhook_push',
                  status: partialCommit ? 'PartialFailure' : 'Failed',
                  filesProcessed: upsertedDocs.length,
                  chunksUpserted: totalChunksUpserted,
                  commitSha,
                  details: partialCommit
                    ? `Partial failure (${failureCategory}) on webhook push (${commitSha}) for ${repoFullName}@${ref}: committed ${upsertedDocs.length}/${fetched.files.length} file(s) (${totalChunksUpserted} chunks) before failing on ${doc.path}.`
                    : `Failed (${failureCategory}) on webhook push (${commitSha}) for ${repoFullName}@${ref} at ${doc.path} (0/${fetched.files.length} file(s) committed).`,
                });
              } catch (syncLogErr) {
                emitStructuredLog({
                  level: 'warn',
                  component: 'api',
                  event: 'webhook.github_sync_log_record_failed',
                  requestId: req.requestId,
                  metadata: {
                    repoFullName,
                    failureCategory,
                    committedFiles: upsertedDocs.length,
                    totalFetchedFiles: fetched.files.length,
                    syncLogErrorType:
                      syncLogErr instanceof Error
                        ? syncLogErr.name
                        : 'UnknownError',
                  },
                  message:
                    'Failed to persist GitHub webhook partial-failure connector_sync_logs entry.',
                });
              }
            }

            throw upsertErr;
          }
        }

        const syncLog = await recordConnectorSyncLog({
          provider: 'github',
          target: repoFullName,
          branchOrFolder: ref,
          triggerType: 'webhook_push',
          status: 'Synced',
          filesProcessed: fetched.files.length,
          chunksUpserted: totalChunksUpserted,
          commitSha,
          details: `Verified HMAC webhook push (${commitSha}) on ${ref}: re-chunked & embedded ${fetched.files.length} Markdown file(s) (${totalChunksUpserted} chunks).`,
        });

        await recordSecurityAuditEvent({
          actorUid: 'webhook:github',
          actorRole: 'System',
          action: 'webhook.github_processed',
          targetResource: `github:${repoFullName}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: {
            ref,
            commitSha,
            deliveryId: deliveryId || undefined,
            filesProcessed: fetched.files.length,
            chunksUpserted: totalChunksUpserted,
          },
        });

        return res.status(200).json({
          ok: true,
          status: 'webhook_processed',
          repoFullName,
          ref,
          commitSha,
          deliveryId: deliveryId || undefined,
          filesProcessed: fetched.files.length,
          chunksUpserted: totalChunksUpserted,
          documents: upsertedDocs,
          syncLog,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to process GitHub push webhook',
          error,
          partialSyncPayload ? { partialSync: partialSyncPayload } : undefined
        );
      }
    }
  );

  /**
   * Isolated Development-Only GitHub Webhook Simulator.
   * Disabled completely when NODE_ENV !== 'development'.
   * Requires verified Manager/Admin auth and performs a non-contaminating dry-run preview.
   */
  app.post(
    '/api/dev/webhooks/github/simulate',
    (req: Request, res: Response, next: NextFunction) => {
      if (process.env.NODE_ENV !== 'development') {
        return res.status(404).json({
          error: 'Development webhook simulator is not available in this environment.',
        });
      }
      return next();
    },
    requireAuthentication,
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const parsed = DevGithubWebhookSimulateSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid simulated GitHub webhook payload.',
          });
        }

        const payload = parsed.data;
        const ref = payload.ref;
        const repoFullName = payload.repository.full_name;
        const repoAuth = authorizeGithubRepoSync(repoFullName);
        if (!repoAuth.allowed) {
          return res.status(repoAuth.statusCode || 403).json({
            error: repoAuth.error,
          });
        }
        const commitSha = (
          payload.after ||
          payload.commits?.[0]?.id ||
          'sim0001'
        ).slice(0, 7);

        if (ref !== 'refs/heads/main' && ref !== 'refs/heads/master') {
          return res.status(200).json({
            ok: true,
            simulated: true,
            dryRun: true,
            status: 'skipped_non_main_branch',
            ref,
            repoFullName,
            commitSha,
          });
        }

        const docs = payload.simulatedDocs || [];
        let previewChunks = 0;
        for (const doc of docs) {
          previewChunks += splitIntoChunks(doc.content).length;
        }

        return res.status(200).json({
          ok: true,
          simulated: true,
          dryRun: true,
          status: 'webhook_simulated',
          repoFullName,
          ref,
          commitSha,
          filesProcessed: docs.length,
          chunksUpserted: previewChunks,
          note: 'Development dry-run simulation complete. Production knowledge tables were not mutated.',
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to run development GitHub webhook simulation',
          error
        );
      }
    }
  );

  app.get(
    '/api/connectors/gdrive/files',
    createRateLimitMiddleware('gdrive_files_ip', { keyMode: 'ip' }),
    requireAuthentication,
    createRateLimitMiddleware('gdrive_files', { keyMode: 'actor_uid' }),
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const rawGoogleAccessToken = req.headers['x-google-access-token'];
        const googleAccessToken =
          typeof rawGoogleAccessToken === 'string'
            ? rawGoogleAccessToken.trim()
            : '';
        if (!googleAccessToken) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.gdrive_list_denied',
            targetResource: 'connector:gdrive:files',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'google_access_token_missing' },
          });
          return res.status(401).json({
            error:
              'Google Workspace OAuth access token required. Click "Sign in with Google" to authorize Google Drive & Docs read access.',
          });
        }

        const verifiedBinding = resolveVerifiedGoogleBindingEmail(req);
        if (!verifiedBinding.ok) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.gdrive_list_denied',
            targetResource: 'connector:gdrive:files',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: verifiedBinding.reason },
          });
          return res.status(403).json({
            error: verifiedBinding.error,
            reason: verifiedBinding.reason,
          });
        }

        let files: Awaited<ReturnType<typeof listGoogleDriveDocuments>>;
        try {
          files = await listGoogleDriveDocuments({
            accessToken: googleAccessToken,
            expectedActorEmail: verifiedBinding.email,
            requireOwnership: normalizeRbacRole(actor.role) !== 'Admin',
            fetchImpl: googleDriveFetch,
            timeoutMs: googleDriveTimeoutMs,
          });
        } catch (listErr) {
          if (
            isGoogleDriveAuthFailure(listErr) ||
            isGoogleDriveValidationFailure(listErr) ||
            isUpstreamConnectorFailure(listErr)
          ) {
            await recordSecurityAuditEvent({
              actorUid: actor.uid,
              actorEmail: actor.email,
              actorRole: actor.role,
              action: 'connector.gdrive_list_denied',
              targetResource: 'connector:gdrive:files',
              outcome: 'denied',
              requestId: req.requestId,
              metadata: {
                reason: isGoogleDriveAuthFailure(listErr)
                  ? listErr.reason
                  : isGoogleDriveValidationFailure(listErr)
                    ? listErr.reason
                    : 'google_upstream_failure',
              },
            });
          }
          throw listErr;
        }
        res.json({ files });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to list Google Drive documents',
          error
        );
      }
    }
  );

  app.post(
    '/api/connectors/gdrive/import',
    createRateLimitMiddleware('gdrive_import_ip', { keyMode: 'ip' }),
    requireAuthentication,
    createRateLimitMiddleware('gdrive_import', { keyMode: 'actor_uid' }),
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const rawBody =
          req.body && typeof req.body === 'object'
            ? (req.body as Record<string, unknown>)
            : null;

        if (rawBody && ('googleDocJson' in rawBody || 'sourceUrl' in rawBody)) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.gdrive_import_denied',
            targetResource: 'connector:gdrive:client_payload',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason:
                'googleDocJson' in rawBody
                  ? 'client_supplied_google_doc_json_rejected'
                  : 'client_supplied_source_url_rejected',
            },
          });
          return res.status(400).json({
            error:
              'Client-supplied Google Drive document payloads or source URLs are prohibited. Authenticate with Google Workspace and provide a valid fileId so the server can verify and fetch the document directly from Google.',
          });
        }

        const parsed = GdriveImportRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.gdrive_import_denied',
            targetResource: 'connector:gdrive:invalid_schema',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason: 'invalid_request_schema',
              issuePath: parsed.error.issues[0]?.path?.join('.') || 'body',
              issueCode: parsed.error.issues[0]?.code || 'invalid',
            },
          });
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid Google Drive import payload.',
            reason: 'invalid_request_schema',
          });
        }

        const rawGoogleAccessToken = req.headers['x-google-access-token'];
        const googleAccessToken =
          typeof rawGoogleAccessToken === 'string'
            ? rawGoogleAccessToken.trim()
            : '';

        const { fileId, accessLevel } = parsed.data;
        const targetTier = normalizeRbacRole(accessLevel);

        if (
          targetTier === 'Admin' &&
          !roleHasPermission(actor.role, 'sources:ingest:admin')
        ) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'authz.denied',
            targetResource: `connector:gdrive:${fileId}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'admin_tier_ingest_forbidden' },
          });
          return res.status(403).json({
            error:
              'RBAC Forbidden: Only Admin can ingest Admin-classified Google Drive documents.',
          });
        }

        if (!googleAccessToken) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.gdrive_import_denied',
            targetResource: `connector:gdrive:${fileId}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'google_access_token_missing' },
          });
          return res.status(401).json({
            error:
              'Google Workspace access token missing. Authenticate with Google Drive & Docs before importing.',
          });
        }

        const verifiedBinding = resolveVerifiedGoogleBindingEmail(req);
        if (!verifiedBinding.ok) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'connector.gdrive_import_denied',
            targetResource: `connector:gdrive:${fileId}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: verifiedBinding.reason },
          });
          return res.status(403).json({
            error: verifiedBinding.error,
            reason: verifiedBinding.reason,
          });
        }

        let pulled: Awaited<ReturnType<typeof pullGoogleDriveDocumentAsMarkdown>>;
        try {
          pulled = await pullGoogleDriveDocumentAsMarkdown({
            fileId,
            accessToken: googleAccessToken,
            expectedActorEmail: verifiedBinding.email,
            requireOwnership: normalizeRbacRole(actor.role) !== 'Admin',
            fetchImpl: googleDriveFetch,
            timeoutMs: googleDriveTimeoutMs,
          });
        } catch (pullErr) {
          if (
            isGoogleDriveAuthFailure(pullErr) ||
            isGoogleDriveValidationFailure(pullErr) ||
            isUpstreamConnectorFailure(pullErr)
          ) {
            await recordSecurityAuditEvent({
              actorUid: actor.uid,
              actorEmail: actor.email,
              actorRole: actor.role,
              action: 'connector.gdrive_import_denied',
              targetResource: `connector:gdrive:${fileId}`,
              outcome: 'denied',
              requestId: req.requestId,
              metadata: {
                reason: isGoogleDriveAuthFailure(pullErr)
                  ? pullErr.reason
                  : isGoogleDriveValidationFailure(pullErr)
                    ? pullErr.reason
                    : 'google_upstream_failure',
              },
            });
          }
          throw pullErr;
        }

        const docTitle = pulled.title;
        const markdownContent = pulled.markdown;
        const webViewLink = pulled.sourceUrl;

        let upserted: Awaited<ReturnType<typeof upsertConnectorDocument>>;
        try {
          upserted = await upsertConnectorDocument({
            title: docTitle,
            sourceType: 'gdrive',
            sourceUrl: webViewLink,
            accessLevel: targetTier,
            content: markdownContent,
            userId: actor.uid,
            actor: { uid: actor.uid, role: actor.role },
            metadata: {
              provider: 'google_workspace',
              fileId: pulled.fileId,
              mimeType: pulled.mimeType,
              verifiedGoogleEmail: pulled.verifiedGoogleEmail,
              ownedByActor: pulled.ownedByActor,
            },
          });
          if (upserted.adminOverride || upserted.reclassified) {
            await recordSecurityAuditEvent({
              actorUid: actor.uid,
              actorEmail: actor.email,
              actorRole: actor.role,
              action: upserted.adminOverride
                ? 'authz.document_admin_override'
                : 'authz.document_reclassified',
              targetResource: `document:${upserted.documentId}`,
              outcome: 'success',
              requestId: req.requestId,
              metadata: {
                sourceType: 'gdrive',
                sourceUrl: webViewLink,
                previousOwnerUid: upserted.previousOwnerUid,
                previousAccessLevel: upserted.previousAccessLevel,
                newAccessLevel: upserted.accessLevel,
                adminOverride: upserted.adminOverride,
                reclassified: upserted.reclassified,
              },
            });
          }
        } catch (upsertErr) {
          if (isAuthorizationFailure(upsertErr)) {
            await recordSecurityAuditEvent({
              actorUid: actor.uid,
              actorEmail: actor.email,
              actorRole: actor.role,
              action: 'authz.document_overwrite_denied',
              targetResource: `connector:gdrive:${pulled.fileId}`,
              outcome: 'denied',
              requestId: req.requestId,
              metadata: {
                reason: 'owner_mismatch_or_tier_forbidden',
                sourceUrl: webViewLink,
                requestedTier: targetTier,
              },
            });
          }
          throw upsertErr;
        }

        const syncLog = await recordConnectorSyncLog({
          provider: 'gdrive',
          target: docTitle,
          branchOrFolder: 'Google Workspace Drive',
          triggerType: 'drive_import',
          status: 'Synced',
          filesProcessed: 1,
          chunksUpserted: upserted.chunksUpserted,
          commitSha: null,
          details: `Verified and imported Google Drive document "${docTitle}" (${markdownContent.length} chars) and upserted ${upserted.chunksUpserted} semantic vector chunks.`,
        });

        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'connector.gdrive_imported',
          targetResource: `document:${upserted.documentId}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: {
            fileId: pulled.fileId,
            accessLevel: targetTier,
            chunksUpserted: upserted.chunksUpserted,
            ownedByActor: pulled.ownedByActor,
          },
        });

        res.json({
          imported: true,
          document: upserted,
          markdownPreview: markdownContent.slice(0, 500),
          syncLog,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to import Google Drive document',
          error
        );
      }
    }
  );

  // =========================================================================
  // KNOWLEDGE, OVERVIEW, TELEMETRY & AUDIT LOGS
  // =========================================================================
  app.get(
    '/api/overview',
    requireAuthentication,
    requirePermission('knowledge:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const data = await getOverviewPayload({
          uid: actor.uid,
          role: actor.role,
        });
        res.json(data);
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to load overview', error);
      }
    }
  );

  app.get(
    '/api/telemetry',
    requireAuthentication,
    requirePermission('telemetry:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const role = actor.role;
        const metrics = getObservabilityMetrics();
        const rateLimit = getRateLimitStatus();
        // AUD-002: Role-scoped, metadata-only cache telemetry (never exposes raw answers/embeddings/titles)
        const { summary: cacheSummary, entries: cacheEntries } =
          await getSemanticCacheTelemetry(role);
        const envReport = getEnvValidationReport();
        res.json({
          ...metrics,
          rateLimit,
          cacheSummary,
          cacheEntries,
          envReport,
          rbacPolicy: {
            activeRole: role,
            allowedTiers: getAllowedTiersForRole(role),
            canIngest: roleHasPermission(role, 'sources:ingest'),
            canDeleteDocuments: roleHasPermission(role, 'sources:delete'),
            canMutateSettings: roleHasPermission(role, 'settings:manage'),
          },
        });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to fetch telemetry', error);
      }
    }
  );

  app.get(
    '/api/audit-logs',
    requireAuthentication,
    requirePermission('audit:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const limitParam = Number(req.query.limit || 100);
        const safeLimit = Number.isFinite(limitParam) ? limitParam : 100;
        const auditLogs = await getSecurityAuditLogs(safeLimit);
        res.json({ auditLogs });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to fetch security audit logs',
          error
        );
      }
    }
  );

  app.delete(
    '/api/cache',
    requireAuthentication,
    requirePermission('cache:purge'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const result = await purgeSemanticCache();
        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'cache.purged',
          targetResource: 'semantic_cache:global',
          outcome: 'success',
          requestId: req.requestId,
        });
        res.json(result);
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to purge cache', error);
      }
    }
  );

  app.post(
    '/api/ratelimit/reset',
    requireAuthentication,
    requirePermission('ratelimit:reset'),
    asyncRoute(async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        resetRateLimitBuckets();
        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'ratelimit.reset',
          targetResource: 'ratelimit:global',
          outcome: 'success',
          requestId: req.requestId,
        });
        res.json({ reset: true, rateLimit: getRateLimitStatus() });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to reset rate limits',
          error
        );
      }
    })
  );

  app.post(
    '/api/telemetry/client-error',
    createRateLimitMiddleware('client_error'),
    requireAuthentication,
    (req: AuthRequest, res: Response) => {
      const parsed = ClientErrorTelemetrySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid telemetry payload.' });
      }
      emitStructuredLog({
        level: 'error',
        component: 'client',
        event: 'react.error_boundary',
        requestId: req.requestId,
        metadata: {
          actorUid: req.authUser?.uid,
          componentStack: parsed.data.componentStack?.slice(0, 300),
        },
        message: `Client Error Boundary caught exception: ${parsed.data.message}`,
      });
      res.json({ recorded: true });
    }
  );

  app.get(
    '/api/documents',
    requireAuthentication,
    requirePermission('sources:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const role = req.authUser!.role;
        const docs = await getDocumentsList(role);
        res.json({ documents: docs, activeRole: role });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to fetch documents', error);
      }
    }
  );

  app.post(
    '/api/documents',
    createRateLimitMiddleware('documents'),
    requireAuthentication,
    requirePermission('sources:ingest'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const parsed = IngestDocumentRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid document ingestion payload.',
          });
        }

        const { title, sourceType, sourceUrl, accessLevel, content } =
          parsed.data;

        if (sourceType === 'github' || sourceType === 'gdrive') {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'authz.denied',
            targetResource: `documents:connector_generic_ingest:${sourceType}`,
            outcome: 'denied',
            requestId: req.requestId,
            metadata: {
              reason: 'connector_source_via_generic_ingest_forbidden',
              sourceType,
              sourceUrl: sourceUrl || null,
            },
          });
          return res.status(403).json({
            error: `Forbidden: Connector documents (${sourceType}) cannot be registered through POST /api/documents. Use the authorized connector sync/import routes so repository allowlists and ownership checks are enforced.`,
          });
        }

        if (
          accessLevel === 'Admin' &&
          !roleHasPermission(actor.role, 'sources:ingest:admin')
        ) {
          await recordSecurityAuditEvent({
            actorUid: actor.uid,
            actorEmail: actor.email,
            actorRole: actor.role,
            action: 'authz.denied',
            targetResource: 'documents:admin_tier',
            outcome: 'denied',
            requestId: req.requestId,
            metadata: { reason: 'admin_tier_ingest_forbidden' },
          });
          return res.status(403).json({
            error:
              'RBAC Forbidden: Only Admin can ingest Admin-classified documents.',
          });
        }

        const created = await ingestDocument({
          title,
          sourceType,
          sourceUrl: sourceUrl || null,
          accessLevel,
          content,
          userId: actor.uid,
          actor: { uid: actor.uid, role: actor.role },
        });

        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'document.ingested',
          targetResource: `document:${created.id}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: { sourceType, accessLevel },
        });

        res.status(201).json({ document: created });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to ingest document', error);
      }
    }
  );

  app.delete(
    '/api/documents/:id',
    requireAuthentication,
    requirePermission('sources:delete'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const docId = Number(req.params.id);
        if (!Number.isInteger(docId) || docId <= 0) {
          return res.status(400).json({ error: 'Invalid document ID.' });
        }
        const result = await deleteDocumentById(docId);

        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'document.deleted',
          targetResource: `document:${docId}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: { documentId: docId },
        });

        res.json(result);
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to delete document', error);
      }
    }
  );

  app.post(
    '/api/tools/execute',
    createRateLimitMiddleware('tools'),
    requireAuthentication,
    requirePermission('assistant:use'),
    asyncRoute(async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const parsed = ExecuteToolRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Invalid tool execution payload.',
          });
        }

        const outcome = await authorizeAndExecuteTool({
          actor: { uid: actor.uid, email: actor.email, role: actor.role },
          toolName: parsed.data.toolName,
          args: parsed.data.args,
          confirmationToken: parsed.data.confirmationToken,
          invocationSource: 'api',
          requestId: req.requestId,
        });

        if (outcome.status === 'executed') {
          return res.status(200).json({ invocation: outcome.invocation });
        }
        if (outcome.status === 'confirmation_required') {
          return res.status(202).json({
            confirmationRequired: true,
            message: outcome.message,
            confirmation: outcome.confirmation,
          });
        }
        if (outcome.status === 'denied') {
          return res.status(403).json({
            error: outcome.error,
            reason: outcome.reason,
          });
        }
        if (outcome.status === 'disabled') {
          return res.status(503).json({
            error: outcome.error,
            reason: outcome.reason,
          });
        }
        if (outcome.status === 'validation_error') {
          return res.status(400).json({ error: outcome.error });
        }
        return res.status(outcome.statusCode).json({ error: outcome.error });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to execute agentic tool',
          error
        );
      }
    })
  );

  app.post(
    '/api/chat',
    createRateLimitMiddleware('chat'),
    requireAuthentication,
    requirePermission('assistant:use'),
    async (req: AuthRequest, res: Response) => {
      const startTime = Date.now();
      try {
        const actor = req.authUser!;
        const parsed = ChatQueryRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message || 'Invalid chat query payload.',
          });
        }

        const { message, query, channel, bypassCache, searchMode } =
          parsed.data;
        const promptText = (query || message || '').trim();
        if (!promptText) {
          return res.status(400).json({ error: 'Query cannot be empty.' });
        }

        const activeSearchMode: HybridSearchMode = searchMode || 'hybrid_rrf';
        const activeRole: RbacRole = actor.role;
        const userHandle = `@${actor.email.split('@')[0]}`;

        if (!bypassCache) {
          const cached = await lookupSemanticCache(
            promptText,
            activeRole,
            activeSearchMode
          );
          if (cached.hit && cached.answer) {
            const latencyMs = Math.max(8, Date.now() - startTime);
            const chunks = await searchKnowledgeChunks(
              promptText,
              4,
              activeSearchMode,
              activeRole
            );

            const highestTier: RbacRole = [
              activeRole,
              ...chunks.map((c) => normalizeRbacRole(c.accessLevel)),
              ...(cached.toolCalls || []).map((tc) => {
                const policy =
                  TOOL_POLICY_REGISTRY[
                    tc.toolName as keyof typeof TOOL_POLICY_REGISTRY
                  ];
                return policy ? policy.requiredRole : 'Engineer';
              }),
            ].reduce<RbacRole>((acc, r) => maxRbacRole(acc, r), activeRole);

            await recordQueryLog({
              userUid: actor.uid,
              userHandle,
              channel: channel || 'Playground',
              query: promptText,
              answer: cached.answer,
              sources: cached.sources || [],
              confidence: cached.confidence || 95,
              latencyMs,
              resolved:
                (cached.sources?.length ?? 0) > 0 ||
                (cached.toolCalls?.length ?? 0) > 0,
              cacheHit: true,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              searchMode: activeSearchMode,
              requiredRole: highestTier,
              toolCalls: cached.toolCalls || [],
            });

            return res.json({
              answer: cached.answer,
              sources: cached.sources || [],
              confidence: cached.confidence || 95,
              latencyMs,
              cacheHit: true,
              promptTokens: 0,
              completionTokens: 0,
              totalTokens: 0,
              searchMode: activeSearchMode,
              activeRole,
              toolCalls: cached.toolCalls || [],
              pendingConfirmations: [],
              chunks: chunks.map((c) => ({
                documentTitle: c.documentTitle,
                sourceType: c.sourceType,
                accessLevel: c.accessLevel,
                similarity: Number((c.similarity * 100).toFixed(1)),
                vectorScore: Number((c.vectorScore * 100).toFixed(1)),
                bm25Score: Number((c.bm25Score * 100).toFixed(1)),
                rrfScore: Number((c.rrfScore * 100).toFixed(1)),
                matchedTerms: c.matchedTerms,
                excerpt: c.content.slice(0, 220),
              })),
            });
          }
        }

        // Mission 001.8.5 (F-04): Capture database-backed cache generation BEFORE
        // retrieval and synthesis so concurrent document mutations or cache purges
        // prevent stale responses from repopulating `semantic_cache`.
        const cacheGeneration = await getSemanticCacheGeneration();

        const chunks = await searchKnowledgeChunks(
          promptText,
          4,
          activeSearchMode,
          activeRole
        );

        const ragResult = await synthesizeRagAnswer(
          promptText,
          chunks,
          req.requestId,
          { uid: actor.uid, email: actor.email, role: actor.role },
          ragSynthesisOptions
        );
        const latencyMs = Math.max(120, Date.now() - startTime);

        const highestTier: RbacRole = [
          'Engineer' as RbacRole,
          ...chunks.map((c) => normalizeRbacRole(c.accessLevel)),
          ...ragResult.toolCalls.map((tc) => {
            const policy =
              TOOL_POLICY_REGISTRY[
                tc.toolName as keyof typeof TOOL_POLICY_REGISTRY
              ];
            return policy ? policy.requiredRole : 'Engineer';
          }),
        ].reduce<RbacRole>((acc, r) => maxRbacRole(acc, r), 'Engineer');

        // Target E: Never cache responses involving tool executions, pending confirmations, or denied tool attempts
        if (
          ragResult.pendingConfirmations.length === 0 &&
          ragResult.toolCalls.length === 0 &&
          ragResult.deniedToolCount === 0
        ) {
          await storeInSemanticCache({
            query: promptText,
            role: activeRole,
            searchMode: activeSearchMode,
            answer: ragResult.answer,
            sources: ragResult.sources,
            confidence: ragResult.confidence,
            toolCalls: ragResult.toolCalls,
            expectedGeneration: cacheGeneration,
          });
        }

        await recordQueryLog({
          userUid: actor.uid,
          userHandle,
          channel: channel || 'Playground',
          query: promptText,
          answer: ragResult.answer,
          sources: ragResult.sources,
          confidence: ragResult.confidence,
          latencyMs,
          resolved:
            ragResult.sources.length > 0 || ragResult.toolCalls.length > 0,
          cacheHit: false,
          promptTokens: ragResult.promptTokens,
          completionTokens: ragResult.completionTokens,
          totalTokens: ragResult.totalTokens,
          searchMode: activeSearchMode,
          requiredRole: highestTier,
          toolCalls: ragResult.toolCalls,
        });

        res.json({
          answer: ragResult.answer,
          sources: ragResult.sources,
          confidence: ragResult.confidence,
          latencyMs,
          cacheHit: false,
          promptTokens: ragResult.promptTokens,
          completionTokens: ragResult.completionTokens,
          totalTokens: ragResult.totalTokens,
          searchMode: activeSearchMode,
          activeRole,
          toolCalls: ragResult.toolCalls,
          pendingConfirmations: ragResult.pendingConfirmations,
          chunks: chunks.map((c) => ({
            documentTitle: c.documentTitle,
            sourceType: c.sourceType,
            accessLevel: c.accessLevel,
            similarity: Number((c.similarity * 100).toFixed(1)),
            vectorScore: Number((c.vectorScore * 100).toFixed(1)),
            bm25Score: Number((c.bm25Score * 100).toFixed(1)),
            rrfScore: Number((c.rrfScore * 100).toFixed(1)),
            matchedTerms: c.matchedTerms,
            excerpt: c.content.slice(0, 220),
          })),
        });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'RAG pipeline failed', error);
      }
    }
  );

  app.get(
    '/api/logs',
    requireAuthentication,
    requirePermission('knowledge:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const logs = await getRecentQueryLogs(
          {
            uid: actor.uid,
            role: actor.role,
          },
          { breakGlass: false }
        );
        res.json({
          logs,
          activeRole: actor.role,
          redactedByDefault: actor.role === 'Admin',
        });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to fetch query logs', error);
      }
    }
  );

  // Mission 001.8 (Decision 3 / Admin Option B): Audited break-glass unredacted query log inspection
  app.post(
    '/api/logs/break-glass',
    requireAuthentication,
    requirePermission('audit:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const parsed = QueryLogBreakGlassRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'A break-glass audit justification (10-300 characters) is required.',
          });
        }

        const { reason, limit } = parsed.data;
        const auditedAt = new Date().toISOString();

        // Fail closed: persist the break-glass audit event BEFORE releasing unredacted prompts/answers
        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'audit.query_logs_break_glass',
          targetResource: 'query_logs:unredacted',
          outcome: 'success',
          requestId: req.requestId,
          metadata: {
            reason,
            limit,
            auditedAt,
          },
        });

        const logs = await getRecentQueryLogs(
          {
            uid: actor.uid,
            role: actor.role,
          },
          { breakGlass: true, limit }
        );

        res.json({
          logs,
          activeRole: actor.role,
          breakGlass: true,
          auditedAt,
          reason,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to execute audited break-glass query log retrieval',
          error
        );
      }
    }
  );

  app.get(
    '/api/settings',
    requireAuthentication,
    requirePermission('settings:read'),
    async (req: AuthRequest, res: Response) => {
      try {
        const settings = await getAgentSettingsList();
        res.json({ settings });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to fetch settings', error);
      }
    }
  );

  app.patch(
    '/api/settings/:key',
    requireAuthentication,
    requirePermission('settings:manage'),
    async (req: AuthRequest, res: Response) => {
      try {
        const actor = req.authUser!;
        const { key } = req.params;
        if (!ALLOWED_SETTING_KEYS.has(key)) {
          return res.status(400).json({
            error: `Unknown setting key "${key}".`,
          });
        }

        const parsed = UpdateSettingRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Boolean enabled state is required.',
          });
        }

        const updated = await updateAgentSettingByKey(key, parsed.data.enabled);

        await recordSecurityAuditEvent({
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorRole: actor.role,
          action: 'settings.updated',
          targetResource: `setting:${key}`,
          outcome: 'success',
          requestId: req.requestId,
          metadata: { key, enabled: parsed.data.enabled },
        });

        res.json({ setting: updated });
      } catch (error: unknown) {
        return sendSafeServerError(req, res, 'Failed to update setting', error);
      }
    }
  );

  // =========================================================================
  // SLACK WEBHOOK (STRICT HMAC-SHA256, LEAST-PRIVILEGE SEARCH, NO HEADER BYPASS)
  // =========================================================================
  async function processSlackEventTask(
    event: SlackEventPayload['event'],
    requestId?: string
  ) {
    const startTime = Date.now();
    const channel = event.channel || '#eng-onboarding';
    const threadTs = event.thread_ts || event.ts;

    // Prevent infinite Slack bot-to-bot reply loops
    if (event.bot_id) {
      emitStructuredLog({
        level: 'info',
        component: 'slack',
        event: 'slack.bot_message_ignored',
        requestId,
        metadata: {
          channel,
          eventType: event.type,
        },
        message: 'Ignored bot-originated Slack event to prevent reply loops.',
      });
      return {
        skipped: 'bot_message' as const,
        eventType: event.type,
        channel,
      };
    }

    const deliverOutboundReply = async (replyText: string) => {
      const botToken = process.env.SLACK_BOT_TOKEN?.trim();
      if (!botToken) {
        emitStructuredLog({
          level: 'info',
          component: 'slack',
          event: 'slack.reply_skipped_no_bot_token',
          requestId,
          metadata: {
            channel,
            eventType: event.type,
            hasThreadTs: Boolean(threadTs),
          },
          message:
            'SLACK_BOT_TOKEN is not set; persisted Slack reply to query_logs only.',
        });
        return { ok: false, skipped: true as const };
      }
      return postSlackReply({
        channel,
        text: replyText,
        threadTs,
        botToken,
        requestId,
        fetcher: slackFetch,
      });
    };

    if (event.type === 'member_joined_channel') {
      const welcome = buildWelcomeMessage(channel);
      const latencyMs = Math.max(12, Date.now() - startTime);
      await recordQueryLog({
        userUid: null,
        userHandle: event.user || '@new.hire',
        channel: `Slack ${channel}`,
        query: '[Event: member_joined_channel] Proactive onboarding greeting',
        answer: welcome,
        sources: ['Engineering Onboarding & SSO Setup Guide'],
        confidence: 99,
        latencyMs,
        resolved: true,
        cacheHit: true,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        searchMode: 'hybrid_rrf',
        requiredRole: 'Engineer',
        toolCalls: [],
      });
      const delivery = await deliverOutboundReply(welcome);
      return {
        eventType: 'member_joined_channel' as const,
        channel,
        reply: welcome,
        sources: ['Engineering Onboarding & SSO Setup Guide'],
        confidence: 99,
        latencyMs,
        cacheHit: true,
        totalTokens: 0,
        toolCalls: [],
        delivery,
      };
    }

    const cleanQuestion = (event.text || '')
      .replace(/<@[A-Z0-9]+>|@Hippocampus/gi, '')
      .trim();

    if (!cleanQuestion) {
      const promptReply =
        "Hi! Mention me with a question like `@Hippocampus How do I configure PgBouncer?` and I'll search our engineering docs.";
      const delivery = await deliverOutboundReply(promptReply);
      return {
        eventType: 'app_mention' as const,
        channel,
        reply: promptReply,
        sources: [],
        confidence: 100,
        latencyMs: 15,
        cacheHit: true,
        totalTokens: 0,
        toolCalls: [],
        delivery,
      };
    }

    // Least-privilege: Slack channel mentions only search Engineer-tier docs (never Admin secrets)
    const slackRole: RbacRole = 'Engineer';

    const cached = await lookupSemanticCache(
      cleanQuestion,
      slackRole,
      'hybrid_rrf'
    );
    if (cached.hit && cached.answer) {
      const latencyMs = Math.max(10, Date.now() - startTime);
      await recordQueryLog({
        userUid: null,
        userHandle: event.user || '@slack.engineer',
        channel: `Slack ${channel}`,
        query: cleanQuestion,
        answer: cached.answer,
        sources: cached.sources || [],
        confidence: cached.confidence || 95,
        latencyMs,
        resolved:
          (cached.sources?.length ?? 0) > 0 ||
          (cached.toolCalls?.length ?? 0) > 0,
        cacheHit: true,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        searchMode: 'hybrid_rrf',
        requiredRole: slackRole,
        toolCalls: cached.toolCalls || [],
      });
      const delivery = await deliverOutboundReply(cached.answer);
      return {
        eventType: 'app_mention' as const,
        channel,
        reply: cached.answer,
        sources: cached.sources || [],
        confidence: cached.confidence || 95,
        latencyMs,
        cacheHit: true,
        totalTokens: 0,
        toolCalls: cached.toolCalls || [],
        delivery,
      };
    }

    // Mission 001.8.5 (F-04): Capture database-backed cache generation BEFORE
    // retrieval and synthesis so concurrent mutations prevent stale cache writes.
    const cacheGeneration = await getSemanticCacheGeneration();

    const chunks = await searchKnowledgeChunks(
      cleanQuestion,
      4,
      'hybrid_rrf',
      slackRole
    );
    const ragResult = await synthesizeRagAnswer(
      cleanQuestion,
      chunks,
      requestId,
      { uid: 'webhook:slack', role: slackRole },
      ragSynthesisOptions
    );
    const latencyMs = Math.max(140, Date.now() - startTime);

    if (
      ragResult.pendingConfirmations.length === 0 &&
      ragResult.toolCalls.length === 0 &&
      ragResult.deniedToolCount === 0
    ) {
      await storeInSemanticCache({
        query: cleanQuestion,
        role: slackRole,
        searchMode: 'hybrid_rrf',
        answer: ragResult.answer,
        sources: ragResult.sources,
        confidence: ragResult.confidence,
        toolCalls: ragResult.toolCalls,
        expectedGeneration: cacheGeneration,
      });
    }

    await recordQueryLog({
      userUid: null,
      userHandle: event.user || '@slack.engineer',
      channel: `Slack ${channel}`,
      query: cleanQuestion,
      answer: ragResult.answer,
      sources: ragResult.sources,
      confidence: ragResult.confidence,
      latencyMs,
      resolved: ragResult.sources.length > 0 || ragResult.toolCalls.length > 0,
      cacheHit: false,
      promptTokens: ragResult.promptTokens,
      completionTokens: ragResult.completionTokens,
      totalTokens: ragResult.totalTokens,
      searchMode: 'hybrid_rrf',
      requiredRole: slackRole,
      toolCalls: ragResult.toolCalls,
    });

    const delivery = await deliverOutboundReply(ragResult.answer);

    return {
      eventType: 'app_mention' as const,
      channel,
      reply: ragResult.answer,
      sources: ragResult.sources,
      confidence: ragResult.confidence,
      latencyMs,
      cacheHit: false,
      totalTokens: ragResult.totalTokens,
      toolCalls: ragResult.toolCalls,
      delivery,
    };
  }

  app.post(
    '/api/slack/events',
    createRateLimitMiddleware('slack'),
    async (req: RawBodyRequest, res: Response) => {
      const webhookReceivedAt = Date.now();
      try {
        const secret = process.env.SLACK_SIGNING_SECRET?.trim();
        if (!secret) {
          await recordSecurityAuditEvent({
            actorUid: 'webhook:slack',
            actorRole: 'System',
            action: 'webhook.config_missing',
            targetResource: 'POST /api/slack/events',
            outcome: 'failure',
            requestId: req.requestId,
            metadata: { reason: 'missing_slack_signing_secret' },
          });
          return res.status(503).json({
            error: 'Slack webhook signing secret is not configured.',
          });
        }

        const signature = req.headers['x-slack-signature'] as
          | string
          | undefined;
        const timestamp = req.headers['x-slack-request-timestamp'] as
          | string
          | undefined;

        if (!req.rawBodyBuffer || req.rawBodyBuffer.length === 0) {
          return res
            .status(401)
            .json({ error: 'Invalid Slack HMAC-SHA256 signature' });
        }

        // AUD-009: Verify exact raw incoming request bytes with strict 10-digit timestamp and v0=<64hex>
        const isValid = verifySlackRequest(
          signature,
          timestamp,
          req.rawBodyBuffer,
          secret
        );
        if (!isValid) {
          await recordSecurityAuditEvent({
            actorUid: 'webhook:slack',
            actorRole: 'System',
            action: 'webhook.signature_failed',
            targetResource: 'POST /api/slack/events',
            outcome: 'denied',
            requestId: req.requestId,
          });
          return res
            .status(401)
            .json({ error: 'Invalid Slack HMAC-SHA256 signature' });
        }

        const parsedPayload = SlackEventPayloadSchema.safeParse(req.body);
        if (!parsedPayload.success) {
          return res.status(400).json({
            error:
              parsedPayload.error.issues[0]?.message ||
              'Invalid Slack webhook payload.',
          });
        }

        const payload = parsedPayload.data;
        if (payload.type === 'url_verification') {
          if (!payload.challenge) {
            return res
              .status(400)
              .json({ error: 'Missing Slack url_verification challenge.' });
          }
          return res.status(200).json({ challenge: payload.challenge });
        }

        const event = payload.event;
        if (!event) {
          return res.status(200).json({ ok: true, skipped: 'missing_event' });
        }

        if (!payload.event_id) {
          return res.status(400).json({
            error: 'Missing Slack event_id required for idempotency.',
          });
        }

        // AUD-009: Deduplicate strictly by event_id via PostgreSQL (never blindly on X-Slack-Retry-Num)
        const { isNew } = await recordWebhookDeliveryIfNew({
          provider: 'slack',
          deliveryId: payload.event_id,
          eventType: event.type,
        });

        const ackLatencyMs = Math.max(2, Date.now() - webhookReceivedAt);

        if (!isNew) {
          recordSlackWebhookMetric({
            deduplicatedRetry: true,
            eventType: event.type,
            ackLatencyMs,
            channel: event.channel,
          });
          return res.status(200).json({
            ok: true,
            status: 'duplicate_retry_suppressed',
            ackLatencyMs,
          });
        }

        recordSlackWebhookMetric({
          deduplicatedRetry: false,
          eventType: event.type,
          ackLatencyMs,
          channel: event.channel,
        });

        res.status(200).json({
          ok: true,
          status: 'accepted_async',
          ackLatencyMs,
        });

        setImmediate(() => {
          processSlackEventTask(event, req.requestId).catch((err) => {
            emitStructuredLog({
              level: 'error',
              component: 'slack',
              event: 'slack.async_worker_error',
              requestId: req.requestId,
              message: `Async Slack worker error: ${err instanceof Error ? err.message : String(err)}`,
            });
          });
        });
        return;
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Slack webhook processing error',
          error
        );
      }
    }
  );

  /**
   * Isolated Development-Only Slack Event Simulator (Non-Mutating Dry-Run).
   * Disabled completely when NODE_ENV !== 'development'.
   * Never mutates query_logs, semantic_cache, or webhook_deliveries.
   */
  app.post(
    '/api/dev/slack/events/simulate',
    (req: Request, res: Response, next: NextFunction) => {
      if (process.env.NODE_ENV !== 'development') {
        return res.status(404).json({
          error:
            'Development Slack simulator is not available in this environment.',
        });
      }
      return next();
    },
    requireAuthentication,
    requirePermission('connectors:manage'),
    async (req: AuthRequest, res: Response) => {
      const start = Date.now();
      try {
        const parsedPayload = SlackEventPayloadSchema.safeParse(req.body);
        if (
          !parsedPayload.success ||
          parsedPayload.data.type !== 'event_callback'
        ) {
          return res.status(400).json({
            error:
              (!parsedPayload.success &&
                parsedPayload.error.issues[0]?.message) ||
              'Missing or invalid Slack event_callback payload.',
          });
        }

        const payload = parsedPayload.data;
        const event = payload.event;
        const ackLatencyMs = Math.max(2, Date.now() - start);

        const eventId = payload.event_id?.trim();
        if (eventId && devSimulatedSlackEventIds.has(eventId)) {
          return res.status(200).json({
            ok: true,
            simulated: true,
            dryRun: true,
            status: 'duplicate_retry_suppressed',
            ackLatencyMs,
            reply:
              '[Simulated Dry-Run Idempotency Guard] Duplicate Slack event_id detected and suppressed without mutating production tables.',
            sources: [],
            confidence: 100,
            latencyMs: ackLatencyMs,
            cacheHit: false,
            totalTokens: 0,
            toolCalls: [],
          });
        }
        if (eventId) {
          devSimulatedSlackEventIds.add(eventId);
          if (devSimulatedSlackEventIds.size > 200) {
            const first = devSimulatedSlackEventIds.values().next().value;
            if (first) devSimulatedSlackEventIds.delete(first);
          }
        }

        if (event.type === 'member_joined_channel') {
          const welcome = buildWelcomeMessage(
            event.channel || '#eng-onboarding'
          );
          return res.status(200).json({
            ok: true,
            simulated: true,
            dryRun: true,
            status: 'accepted_async_simulated',
            ackLatencyMs,
            eventType: 'member_joined_channel',
            channel: event.channel || '#eng-onboarding',
            reply: welcome,
            sources: ['Engineering Onboarding & SSO Setup Guide'],
            confidence: 99,
            latencyMs: Math.max(8, Date.now() - start),
            cacheHit: false,
            totalTokens: 0,
            toolCalls: [],
          });
        }

        const cleanQuestion = (event.text || '')
          .replace(/<@[A-Z0-9]+>|@Hippocampus/gi, '')
          .trim();

        if (!cleanQuestion) {
          return res.status(200).json({
            ok: true,
            simulated: true,
            dryRun: true,
            status: 'accepted_async_simulated',
            ackLatencyMs,
            eventType: 'app_mention',
            channel: event.channel || '#eng-onboarding',
            reply:
              "Hi! Mention me with a question like `@Hippocampus How do I configure SSO?` and I'll search our engineering docs.",
            sources: [],
            confidence: 100,
            latencyMs: Math.max(8, Date.now() - start),
            cacheHit: false,
            totalTokens: 0,
            toolCalls: [],
          });
        }

        // Read-only Engineer-tier RAG dry-run (zero DB/cache writes)
        const chunks = await searchKnowledgeChunks(
          cleanQuestion,
          4,
          'hybrid_rrf',
          'Engineer'
        );
        const ragResult = await synthesizeRagAnswer(
          cleanQuestion,
          chunks,
          req.requestId,
          {
            uid: req.authUser?.uid || 'dev:slack-sim',
            email: req.authUser?.email,
            role: 'Engineer',
          },
          ragSynthesisOptions
        );

        return res.status(200).json({
          ok: true,
          simulated: true,
          dryRun: true,
          status: 'accepted_async_simulated',
          ackLatencyMs,
          eventType: 'app_mention',
          channel: event.channel || '#eng-onboarding',
          reply: ragResult.answer,
          sources: ragResult.sources,
          confidence: ragResult.confidence,
          latencyMs: Math.max(25, Date.now() - start),
          cacheHit: false,
          totalTokens: ragResult.totalTokens,
          toolCalls: ragResult.toolCalls,
        });
      } catch (error: unknown) {
        return sendSafeServerError(
          req,
          res,
          'Failed to simulate Slack event',
          error
        );
      }
    }
  );

  // Explicit JSON 404 catch-all for unknown /api/* routes so SPA fallback never returns HTML for API typos
  app.all('/api/*', (req: TelemetryRequest, res: Response) => {
    return res.status(404).json({
      error: `API route not found: ${req.method} ${req.path}`,
      requestId: req.requestId,
    });
  });

  // Production static asset serving & SPA fallback (mounted after /api/* JSON 404
  // and before the global error handler so sendFile errors never bypass safe handling).
  const shouldServeStatic =
    options.serveStatic ?? process.env.NODE_ENV === 'production';
  if (shouldServeStatic) {
    const distPath = options.distPath ?? resolveProductionDistPath();
    if (distPath) {
      app.use(express.static(distPath, { index: 'index.html' }));
      app.get('/assets/*', (_req: Request, res: Response) => {
        return res.status(404).type('text/plain').send('Asset not found');
      });
      app.get('*', (req: Request, res: Response, next: NextFunction) => {
        if (
          req.path === '/api' ||
          req.path.startsWith('/api/') ||
          req.path.startsWith('/auth/')
        ) {
          return next();
        }
        return res.sendFile('index.html', { root: distPath }, (err) => {
          if (err) {
            return next(err);
          }
        });
      });
    } else {
      emitStructuredLog({
        level: 'warn',
        component: 'api',
        event: 'server.static_dist_missing',
        metadata: { cwd: process.cwd() },
        message:
          'Production static bundle (dist/index.html) was not found; SPA fallback is disabled.',
      });
    }
  }

  // Global safe error handler
  app.use(
    (
      err: Error,
      req: TelemetryRequest,
      res: Response,
      _next: NextFunction
    ) => {
      return sendSafeServerError(
        req,
        res,
        'An unexpected server error occurred.',
        err
      );
    }
  );

  return app;
}
