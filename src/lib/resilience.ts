import type { Response, NextFunction } from 'express';
import { emitStructuredLog, type TelemetryRequest } from './logger.ts';

interface RateBucket {
  timestamps: number[];
  expiresAt: number;
}

export const DEFAULT_MEMORY_BUCKET_MAX_ENTRIES = 10_000;
export const DEFAULT_UPSTASH_TIMEOUT_MS = 2_000;

let maxMemoryBucketEntries = DEFAULT_MEMORY_BUCKET_MAX_ENTRIES;
let upstashTimeoutMs = DEFAULT_UPSTASH_TIMEOUT_MS;
let upstashFetchImpl: typeof fetch = fetch;

const memoryBuckets = new Map<string, RateBucket>();
const slackProcessedEventIds = new Map<string, number>();

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  scope: string;
}

export type RateLimitScopeKey =
  | 'chat'
  | 'documents'
  | 'slack'
  | 'github'
  | 'tools'
  | 'gdrive_files_ip'
  | 'gdrive_import_ip'
  | 'gdrive_files'
  | 'gdrive_import'
  | 'client_error';

const DEFAULT_LIMITS: Record<RateLimitScopeKey, RateLimitConfig> = {
  chat: { windowMs: 60_000, maxRequests: 25, scope: 'rag_chat' },
  documents: { windowMs: 60_000, maxRequests: 15, scope: 'doc_ingest' },
  slack: { windowMs: 60_000, maxRequests: 40, scope: 'slack_webhook' },
  github: { windowMs: 60_000, maxRequests: 60, scope: 'github_webhook' },
  tools: { windowMs: 60_000, maxRequests: 20, scope: 'agent_tools' },
  // Pre-auth IP shields preserve unauthenticated abuse protection before auth verification
  gdrive_files_ip: {
    windowMs: 60_000,
    maxRequests: 60,
    scope: 'gdrive_files_ip',
  },
  gdrive_import_ip: {
    windowMs: 60_000,
    maxRequests: 50,
    scope: 'gdrive_import_ip',
  },
  // Authoritative per-authenticated-user Google Drive quotas
  gdrive_files: { windowMs: 60_000, maxRequests: 30, scope: 'gdrive_files' },
  gdrive_import: { windowMs: 60_000, maxRequests: 25, scope: 'gdrive_import' },
  client_error: {
    windowMs: 60_000,
    maxRequests: 20,
    scope: 'client_error_telemetry',
  },
};

export interface RateLimitStatusSnapshot {
  backend: string;
  mode:
    | 'upstash_distributed'
    | 'process_local_memory'
    | 'process_local_memory_fallback';
  distributed: boolean;
  upstashStatus: 'not_configured' | 'healthy' | 'degraded_fallback';
  upstashFailureCount: number;
  lastUpstashErrorAt: string | null;
  lastUpstashErrorReason: 'timeout' | 'http_error' | 'network_error' | null;
  memoryBucketCount: number;
  memoryBucketMaxEntries: number;
  evictedBuckets: number;
  windowSeconds: number;
  chatLimit: number;
  chatRemaining: number;
  resetEpochSeconds: number;
  throttledRequests: number;
}

function isUpstashConfigured(): boolean {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return Boolean(url && token);
}

let lastRateLimitSnapshot: RateLimitStatusSnapshot = {
  backend: isUpstashConfigured()
    ? 'upstash-redis-distributed'
    : 'process-local-memory (non-distributed)',
  mode: isUpstashConfigured() ? 'upstash_distributed' : 'process_local_memory',
  distributed: isUpstashConfigured(),
  upstashStatus: isUpstashConfigured() ? 'healthy' : 'not_configured',
  upstashFailureCount: 0,
  lastUpstashErrorAt: null,
  lastUpstashErrorReason: null,
  memoryBucketCount: 0,
  memoryBucketMaxEntries: maxMemoryBucketEntries,
  evictedBuckets: 0,
  windowSeconds: 60,
  chatLimit: DEFAULT_LIMITS.chat.maxRequests,
  chatRemaining: DEFAULT_LIMITS.chat.maxRequests,
  resetEpochSeconds: Math.floor((Date.now() + 60_000) / 1000),
  throttledRequests: 0,
};

type UpstashCheckResult =
  | { status: 'not_configured' }
  | { status: 'ok'; allowed: boolean; remaining: number; resetEpoch: number }
  | {
      status: 'unavailable';
      reason: 'timeout' | 'http_error' | 'network_error';
      httpStatus?: number;
    };

async function fetchUpstashWithTimeout(
  url: string,
  token: string,
  timeoutMs: number
): Promise<{
  response?: globalThis.Response;
  timedOut: boolean;
  error?: unknown;
}> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Upstash Redis REST request timed out.'));
  }, timeoutMs);
  if (typeof timer === 'object' && 'unref' in timer) {
    timer.unref();
  }

  try {
    const response = await upstashFetchImpl(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: controller.signal,
    });
    return { response, timedOut: false };
  } catch (error) {
    return { timedOut, error };
  } finally {
    clearTimeout(timer);
  }
}

async function checkUpstashRateLimit(
  key: string,
  windowMs: number,
  maxRequests: number
): Promise<UpstashCheckResult> {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return { status: 'not_configured' };

  const cleanBaseUrl = url.replace(/\/+$/, '');
  const windowSec = Math.ceil(windowMs / 1000);
  const redisKey = `hippocampus:rl:${key}:${Math.floor(Date.now() / windowMs)}`;

  const incrAttempt = await fetchUpstashWithTimeout(
    `${cleanBaseUrl}/incr/${encodeURIComponent(redisKey)}`,
    token,
    upstashTimeoutMs
  );
  if (!incrAttempt.response) {
    return {
      status: 'unavailable',
      reason: incrAttempt.timedOut ? 'timeout' : 'network_error',
    };
  }
  if (!incrAttempt.response.ok) {
    return {
      status: 'unavailable',
      reason: 'http_error',
      httpStatus: incrAttempt.response.status,
    };
  }

  let count: number;
  try {
    const data = (await incrAttempt.response.json()) as { result?: number };
    count = Number(data.result || 1);
  } catch {
    return {
      status: 'unavailable',
      reason: 'network_error',
    };
  }

  if (count === 1) {
    const expireAttempt = await fetchUpstashWithTimeout(
      `${cleanBaseUrl}/expire/${encodeURIComponent(redisKey)}/${windowSec}`,
      token,
      upstashTimeoutMs
    );
    if (!expireAttempt.response || !expireAttempt.response.ok) {
      emitStructuredLog({
        level: 'warn',
        component: 'ratelimit',
        event: 'ratelimit.upstash_expire_failed',
        metadata: {
          reason: !expireAttempt.response
            ? expireAttempt.timedOut
              ? 'timeout'
              : 'network_error'
            : 'http_error',
          httpStatus: expireAttempt.response?.status,
        },
        message: 'Upstash Redis EXPIRE call failed after INCR',
      });
    }
  }

  const remaining = Math.max(0, maxRequests - count);
  const resetEpoch = Math.floor((Date.now() + windowMs) / 1000);
  return {
    status: 'ok',
    allowed: count <= maxRequests,
    remaining,
    resetEpoch,
  };
}

function pruneExpiredMemoryBuckets(now: number): void {
  for (const [key, bucket] of memoryBuckets.entries()) {
    if (bucket.expiresAt <= now) {
      memoryBuckets.delete(key);
    }
  }
}

function enforceMemoryBucketCapacity(now: number, incomingKey: string): void {
  if (memoryBuckets.has(incomingKey)) {
    return;
  }
  if (memoryBuckets.size < maxMemoryBucketEntries) {
    return;
  }
  pruneExpiredMemoryBuckets(now);
  while (memoryBuckets.size >= maxMemoryBucketEntries) {
    const oldestKey = memoryBuckets.keys().next().value;
    if (oldestKey === undefined) break;
    memoryBuckets.delete(oldestKey);
    lastRateLimitSnapshot.evictedBuckets += 1;
  }
}

export function checkSlidingWindowLimit(
  clientKey: string,
  config: RateLimitConfig,
  nowMs?: number
): { allowed: boolean; remaining: number; resetEpoch: number } {
  const now = nowMs ?? Date.now();
  const windowStart = now - config.windowMs;
  const bucketKey = `${config.scope}:${clientKey}`;

  const existing = memoryBuckets.get(bucketKey);
  const bucket: RateBucket = existing
    ? {
        timestamps: existing.timestamps.filter((ts) => ts > windowStart),
        expiresAt: existing.expiresAt,
      }
    : { timestamps: [], expiresAt: now + config.windowMs };

  if (existing && bucket.timestamps.length === 0 && existing.expiresAt <= now) {
    memoryBuckets.delete(bucketKey);
  }

  if (bucket.timestamps.length >= config.maxRequests) {
    const oldest = bucket.timestamps[0] || now;
    const resetEpoch = Math.ceil((oldest + config.windowMs) / 1000);
    bucket.expiresAt = oldest + config.windowMs;
    lastRateLimitSnapshot.throttledRequests += 1;
    // Refresh insertion order (LRU)
    memoryBuckets.delete(bucketKey);
    enforceMemoryBucketCapacity(now, bucketKey);
    memoryBuckets.set(bucketKey, bucket);
    lastRateLimitSnapshot.memoryBucketCount = memoryBuckets.size;
    return {
      allowed: false,
      remaining: 0,
      resetEpoch,
    };
  }

  bucket.timestamps.push(now);
  bucket.expiresAt = now + config.windowMs;
  // Refresh insertion order (LRU) and enforce bounded capacity
  memoryBuckets.delete(bucketKey);
  enforceMemoryBucketCapacity(now, bucketKey);
  memoryBuckets.set(bucketKey, bucket);
  lastRateLimitSnapshot.memoryBucketCount = memoryBuckets.size;

  const remaining = Math.max(0, config.maxRequests - bucket.timestamps.length);
  const resetEpoch = Math.ceil((now + config.windowMs) / 1000);

  if (config.scope === 'rag_chat') {
    lastRateLimitSnapshot = {
      ...lastRateLimitSnapshot,
      chatRemaining: remaining,
      resetEpochSeconds: resetEpoch,
    };
  }

  return {
    allowed: true,
    remaining,
    resetEpoch,
  };
}

export function createRateLimitMiddleware(
  scopeKey: RateLimitScopeKey,
  options?: { keyMode?: 'ip' | 'actor_uid' }
) {
  const config = DEFAULT_LIMITS[scopeKey];
  const keyMode = options?.keyMode ?? 'ip';

  return async (req: TelemetryRequest, res: Response, next: NextFunction) => {
    try {
      // Mission 001.6 (AUD-012): Never trust raw X-Forwarded-For headers directly.
      // Express `req.ip` is governed strictly by the server's explicit `trust proxy` hop count.
      const clientIp =
        req.ip || req.socket?.remoteAddress || 'workspace-client';
      const actorUid = (req as { authUser?: { uid?: string } }).authUser?.uid;
      const bucketSubject =
        keyMode === 'actor_uid' && actorUid ? `uid:${actorUid}` : `ip:${clientIp}`;

      const upstashResult = await checkUpstashRateLimit(
        `${config.scope}:${bucketSubject}`,
        config.windowMs,
        config.maxRequests
      );

      let result: { allowed: boolean; remaining: number; resetEpoch: number };
      if (upstashResult.status === 'ok') {
        result = {
          allowed: upstashResult.allowed,
          remaining: upstashResult.remaining,
          resetEpoch: upstashResult.resetEpoch,
        };
        lastRateLimitSnapshot = {
          ...lastRateLimitSnapshot,
          backend: 'upstash-redis-distributed',
          mode: 'upstash_distributed',
          distributed: true,
          upstashStatus: 'healthy',
        };
      } else if (upstashResult.status === 'unavailable') {
        lastRateLimitSnapshot = {
          ...lastRateLimitSnapshot,
          backend:
            'process-local-memory-fallback (non-distributed; upstash-unavailable)',
          mode: 'process_local_memory_fallback',
          distributed: false,
          upstashStatus: 'degraded_fallback',
          upstashFailureCount: lastRateLimitSnapshot.upstashFailureCount + 1,
          lastUpstashErrorAt: new Date().toISOString(),
          lastUpstashErrorReason: upstashResult.reason,
        };
        emitStructuredLog({
          level: 'warn',
          component: 'ratelimit',
          event: 'ratelimit.upstash_unavailable_fallback',
          requestId: req.requestId,
          metadata: {
            scope: config.scope,
            reason: upstashResult.reason,
            httpStatus: upstashResult.httpStatus,
            distributed: false,
            fallbackBackend: 'process_local_memory',
          },
          message: `Upstash Redis unavailable (${upstashResult.reason}); falling back to non-distributed process-local rate limiter for ${config.scope}`,
        });
        result = checkSlidingWindowLimit(bucketSubject, config);
      } else {
        lastRateLimitSnapshot = {
          ...lastRateLimitSnapshot,
          backend: 'process-local-memory (non-distributed)',
          mode: 'process_local_memory',
          distributed: false,
          upstashStatus: 'not_configured',
        };
        result = checkSlidingWindowLimit(bucketSubject, config);
      }

      res.setHeader('X-RateLimit-Limit', String(config.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader('X-RateLimit-Reset', String(result.resetEpoch));
      res.setHeader('X-RateLimit-Backend', lastRateLimitSnapshot.backend);
      res.setHeader(
        'X-RateLimit-Distributed',
        String(lastRateLimitSnapshot.distributed)
      );

      if (!result.allowed) {
        const retryAfterSeconds = Math.max(
          1,
          result.resetEpoch - Math.floor(Date.now() / 1000)
        );
        emitStructuredLog({
          level: 'warn',
          component: 'ratelimit',
          event: 'ratelimit.exceeded',
          requestId: req.requestId,
          statusCode: 429,
          metadata: {
            scope: config.scope,
            keyMode,
            limit: config.maxRequests,
            retryAfterSeconds,
            distributed: lastRateLimitSnapshot.distributed,
          },
          message: `Rate limit exceeded on ${config.scope} (${config.maxRequests} req / ${config.windowMs / 1000}s)`,
        });

        return res.status(429).json({
          error: `Rate limit exceeded (${config.maxRequests} requests per minute). Please retry in ${retryAfterSeconds}s.`,
          retryAfterSeconds,
          scope: config.scope,
        });
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function resetRateLimitBuckets() {
  memoryBuckets.clear();
  const configured = isUpstashConfigured();
  lastRateLimitSnapshot = {
    ...lastRateLimitSnapshot,
    backend: configured
      ? 'upstash-redis-distributed'
      : 'process-local-memory (non-distributed)',
    mode: configured ? 'upstash_distributed' : 'process_local_memory',
    distributed: configured,
    upstashStatus: configured ? 'healthy' : 'not_configured',
    upstashFailureCount: 0,
    lastUpstashErrorAt: null,
    lastUpstashErrorReason: null,
    memoryBucketCount: 0,
    memoryBucketMaxEntries: maxMemoryBucketEntries,
    evictedBuckets: 0,
    chatRemaining: DEFAULT_LIMITS.chat.maxRequests,
  };
  emitStructuredLog({
    level: 'info',
    component: 'ratelimit',
    event: 'ratelimit.reset',
    message: 'All sliding-window rate limit buckets reset by administrator',
  });
}

export function configureRateLimiterForTesting(options?: {
  maxMemoryBuckets?: number;
  upstashTimeoutMs?: number;
  fetchImpl?: typeof fetch | null;
}) {
  maxMemoryBucketEntries =
    options?.maxMemoryBuckets ?? DEFAULT_MEMORY_BUCKET_MAX_ENTRIES;
  upstashTimeoutMs = options?.upstashTimeoutMs ?? DEFAULT_UPSTASH_TIMEOUT_MS;
  upstashFetchImpl = options?.fetchImpl ?? fetch;
  lastRateLimitSnapshot.memoryBucketMaxEntries = maxMemoryBucketEntries;
}

export function getMemoryBucketCountForTesting(): number {
  return memoryBuckets.size;
}

export function pruneExpiredMemoryBucketsForTesting(nowMs: number): number {
  pruneExpiredMemoryBuckets(nowMs);
  lastRateLimitSnapshot.memoryBucketCount = memoryBuckets.size;
  return memoryBuckets.size;
}

export function getRateLimitStatus(): RateLimitStatusSnapshot {
  return {
    ...lastRateLimitSnapshot,
    memoryBucketCount: memoryBuckets.size,
    memoryBucketMaxEntries: maxMemoryBucketEntries,
  };
}

export function resetSlackEventDedupeCacheForTesting() {
  slackProcessedEventIds.clear();
}

/**
 * In-process L1 deduplication by event_id ONLY (never suppresses solely because x-slack-retry-num > 0,
 * since legitimate retries occur when the first delivery timed out or failed before reaching our server).
 */
export function isDuplicateSlackEvent(eventId?: string): boolean {
  const now = Date.now();
  for (const [id, ts] of slackProcessedEventIds.entries()) {
    if (now - ts > 10 * 60_000) {
      slackProcessedEventIds.delete(id);
    }
  }

  if (eventId) {
    if (slackProcessedEventIds.has(eventId)) {
      return true;
    }
    slackProcessedEventIds.set(eventId, now);
  }

  return false;
}
