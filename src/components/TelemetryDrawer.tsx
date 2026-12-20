import React, { useState } from 'react';
import {
  Activity,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { TelemetryPayload } from '../types/app.ts';

interface TelemetryDrawerProps {
  open: boolean;
  onClose: () => void;
  telemetry: TelemetryPayload | null;
  onRefresh: () => Promise<void>;
  onPurgeCache: () => Promise<void>;
  onResetRateLimit: () => Promise<void>;
}

export function TelemetryDrawer({
  open,
  onClose,
  telemetry,
  onRefresh,
  onPurgeCache,
  onResetRateLimit,
}: TelemetryDrawerProps) {
  const [componentFilter, setComponentFilter] = useState<string>('all');
  const [purging, setPurging] = useState(false);
  const [resettingRl, setResettingRl] = useState(false);

  if (!open) return null;

  const logs = (telemetry?.recentLogs || []).filter(
    (l) => componentFilter === 'all' || l.component === componentFilter
  );

  const latencySamples = (telemetry?.recentLogs || [])
    .map((l) => l.latencyMs)
    .filter((n): n is number => typeof n === 'number' && n >= 0);
  const avgTraceLatencyMs =
    latencySamples.length > 0
      ? Math.round(
          latencySamples.reduce((a, b) => a + b, 0) / latencySamples.length
        )
      : 0;

  const handlePurge = async () => {
    setPurging(true);
    try {
      await onPurgeCache();
    } finally {
      setPurging(false);
    }
  };

  const handleResetRl = async () => {
    setResettingRl(true);
    try {
      await onResetRateLimit();
    } finally {
      setResettingRl(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Observability and Telemetry Drawer"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-3xl flex-col border-l border-white/[0.08] bg-[#09090C] text-zinc-100 shadow-2xl"
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#060608] px-6 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Activity className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-white truncate">
                Observability, RBAC Trace &amp; Telemetry
              </h2>
              <p className="font-mono text-[11px] text-zinc-500 truncate">
                Retrieval latency · RRF fusion · Pre-retrieval RBAC filter
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.16] hover:text-white cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close telemetry drawer"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 transition-colors hover:border-white/[0.16] hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* 3-Column Telemetry Summary */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="rounded-xl border border-white/[0.08] bg-[#0C0C0F] p-4 space-y-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
              <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Token &amp; Tool Usage
              </p>
              <p className="font-mono text-2xl font-semibold text-white tabular-nums">
                {telemetry?.tokenTotals.totalTokens.toLocaleString() ?? 0}
              </p>
              <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
                In {telemetry?.tokenTotals.promptTokens ?? 0} · Out {telemetry?.tokenTotals.completionTokens ?? 0} · Tools {telemetry?.tokenTotals.agentToolCalls ?? 0}
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0C0C0F] p-4 space-y-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
              <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Semantic Cache Hit
              </p>
              <p className="font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
                {telemetry?.cacheHitRate ?? 0}%
              </p>
              <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
                {telemetry?.tokenTotals.cacheHits ?? 0} hits · {telemetry?.tokenTotals.cacheMisses ?? 0} misses
              </p>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0C0C0F] p-4 space-y-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
              <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Rate Limit / Latency
              </p>
              <p className="font-mono text-2xl font-semibold text-white tabular-nums">
                {telemetry?.rateLimit.chatRemaining ?? 25} / {telemetry?.rateLimit.chatLimit ?? 25}
              </p>
              <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
                Avg {avgTraceLatencyMs}ms · Retries {telemetry?.tokenTotals.slackRetriesDeduplicated ?? 0}
              </p>
            </div>
          </div>

          {/* RRF Fusion & RBAC Filter Trace */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0C0C0F] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                <h3 className="font-display text-sm font-semibold text-white">
                  RRF Fusion &amp; Pre-Retrieval RBAC Trace
                </h3>
              </div>
              {telemetry?.rbacPolicy && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[11px] text-emerald-400">
                  {telemetry.rbacPolicy.activeRole} → [{telemetry.rbacPolicy.allowedTiers.join(', ')}]
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 border-y border-white/[0.06] py-3 sm:grid-cols-3 font-mono text-xs">
              <div className="space-y-0.5">
                <p className="text-[10px] uppercase tracking-widest text-zinc-500">
                  Dense / BM25 Weight
                </p>
                <p className="text-zinc-100 tabular-nums">α = 0.65 / 0.35</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-[10px] uppercase tracking-widest text-zinc-500">
                  RRF Constant
                </p>
                <p className="text-zinc-100 tabular-nums">k = 60 · τ = 0.26</p>
              </div>
              <div className="space-y-0.5">
                <p className="text-[10px] uppercase tracking-widest text-zinc-500">
                  Mean Event Latency
                </p>
                <p className="text-emerald-400 tabular-nums">{avgTraceLatencyMs}ms</p>
              </div>
            </div>

            {telemetry?.envReport && (
              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#060608]">
                {telemetry.envReport.checks.map((chk) => (
                  <div
                    key={chk.key}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-zinc-100">
                        {chk.key}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {chk.description}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 font-mono text-[11px] ${
                        chk.status === 'valid'
                          ? 'text-emerald-400'
                          : chk.status === 'fallback'
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {chk.status.toUpperCase()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Semantic Cache Controls */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0C0C0F] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-white">
                  Semantic Vector Cache (
                  {telemetry?.cacheSummary?.totalEntries ??
                    telemetry?.cacheEntries.length ??
                    0}{' '}
                  entries)
                </h3>
                <p className="text-xs text-zinc-400">
                  Role-isolated metadata (prompts &amp; answers redacted from telemetry).
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={resettingRl}
                  onClick={handleResetRl}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 hover:border-white/[0.16] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  {resettingRl ? 'Resetting...' : 'Reset Limits'}
                </button>
                <button
                  type="button"
                  disabled={
                    purging || telemetry?.rbacPolicy?.activeRole === 'Engineer'
                  }
                  onClick={handlePurge}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {purging ? 'Purging...' : 'Purge Cache'}
                </button>
              </div>
            </div>

            {telemetry?.cacheSummary && (
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400">
                <span>Total hits: {telemetry.cacheSummary.totalHits}</span>
                {Object.entries(telemetry.cacheSummary.byRole).map(
                  ([tier, count]) => (
                    <span key={tier}>· {tier}: {count}</span>
                  )
                )}
              </div>
            )}

            {telemetry?.cacheEntries && telemetry.cacheEntries.length > 0 ? (
              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.06] bg-[#060608]">
                {telemetry.cacheEntries.slice(0, 5).map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-zinc-100">
                        key:{entry.cacheKeyPrefix} · {entry.requiredRole} · {entry.searchMode}
                      </p>
                      <p className="truncate font-mono text-[11px] text-zinc-500 tabular-nums">
                        {entry.sourceCount} source(s) · {entry.confidence}% confidence
                      </p>
                    </div>
                    <span className="font-mono text-emerald-400 tabular-nums shrink-0">
                      {entry.hitCount} hit(s)
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-zinc-500">
                {telemetry?.rbacPolicy?.activeRole === 'Manager'
                  ? 'Per-entry cache records are restricted to Admin role. Aggregate counts are shown above.'
                  : 'No queries cached yet. Run a query in the RAG Playground to populate the cache.'}
              </p>
            )}
          </div>

          {/* Structured Pino Log Stream */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-white">
                Structured Telemetry Stream ({logs.length})
              </h3>
              <div className="inline-flex flex-wrap rounded-lg border border-white/[0.08] bg-[#0C0C0F] p-0.5">
                {(
                  ['all', 'api', 'gemini', 'tools', 'cache', 'slack', 'ratelimit'] as const
                ).map((comp) => (
                  <button
                    key={comp}
                    type="button"
                    onClick={() => setComponentFilter(comp)}
                    className={`rounded-md px-2 py-1 font-mono text-[10px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      componentFilter === comp
                        ? 'bg-white/[0.1] text-white'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    {comp.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08] bg-[#060608] font-mono text-xs">
              {logs.length === 0 ? (
                <div className="px-4 py-6 text-center text-zinc-500">
                  No events match the selected filter.
                </div>
              ) : (
                logs.map((log) => (
                  <div
                    key={log.id}
                    className="px-4 py-3 space-y-1 transition-colors hover:bg-white/[0.02]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={
                            log.level === 'error'
                              ? 'text-rose-400 font-semibold'
                              : log.level === 'warn'
                                ? 'text-amber-400 font-semibold'
                                : 'text-emerald-400 font-semibold'
                          }
                        >
                          {log.level.toUpperCase()}
                        </span>
                        <span className="text-zinc-600">·</span>
                        <span className="text-zinc-300">{log.component}</span>
                        <span className="text-zinc-600">·</span>
                        <span className="text-zinc-500">{log.event}</span>
                        {log.requestId && (
                          <>
                            <span className="text-zinc-600">·</span>
                            <span className="text-zinc-600">req:{log.requestId}</span>
                          </>
                        )}
                      </div>
                      <span className="text-zinc-500 tabular-nums">
                        {log.latencyMs !== undefined ? `${log.latencyMs}ms · ` : ''}
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-zinc-200">{log.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
