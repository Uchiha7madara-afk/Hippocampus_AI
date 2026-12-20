import React, { useEffect, useState } from 'react';
import { SafeMarkdown } from './SafeMarkdown';
import { Lock, Search, ShieldAlert, Unlock, Wrench } from 'lucide-react';
import { QueryLogItem, RbacRole } from '../types/app.ts';

interface QueryLogsPanelProps {
  logs: QueryLogItem[];
  loading: boolean;
  activeRole?: RbacRole;
  onRequestBreakGlass?: (reason: string) => Promise<{
    logs: QueryLogItem[];
    auditedAt: string;
    reason: string;
  }>;
}

export function QueryLogsPanel({
  logs,
  loading,
  activeRole = 'Admin',
  onRequestBreakGlass,
}: QueryLogsPanelProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [channelFilter, setChannelFilter] = useState<
    'all' | 'playground' | 'slack'
  >('all');
  const [breakGlassLogs, setBreakGlassLogs] = useState<QueryLogItem[] | null>(
    null
  );
  const [breakGlassMeta, setBreakGlassMeta] = useState<{
    auditedAt: string;
    reason: string;
  } | null>(null);
  const [breakGlassOpen, setBreakGlassOpen] = useState(false);
  const [breakGlassReason, setBreakGlassReason] = useState('');
  const [breakGlassBusy, setBreakGlassBusy] = useState(false);
  const [breakGlassError, setBreakGlassError] = useState<string | null>(null);

  const displayedLogs = breakGlassLogs ?? logs;
  const [selectedLog, setSelectedLog] = useState<QueryLogItem | null>(
    displayedLogs[0] ?? null
  );

  useEffect(() => {
    if (displayedLogs.length === 0) {
      if (selectedLog !== null) setSelectedLog(null);
      return;
    }
    if (
      !selectedLog ||
      !displayedLogs.some((item) => item.id === selectedLog.id)
    ) {
      setSelectedLog(displayedLogs[0]);
    }
  }, [displayedLogs, selectedLog]);

  const hasRedactedEntries = displayedLogs.some((l) => l.redacted);

  const handleUnlockBreakGlass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onRequestBreakGlass) return;
    const cleanReason = breakGlassReason.trim();
    if (cleanReason.length < 10) {
      setBreakGlassError(
        'Provide an audit justification of at least 10 characters.'
      );
      return;
    }
    setBreakGlassBusy(true);
    setBreakGlassError(null);
    try {
      const result = await onRequestBreakGlass(cleanReason);
      setBreakGlassLogs(result.logs);
      setBreakGlassMeta({
        auditedAt: result.auditedAt,
        reason: result.reason,
      });
      setSelectedLog(result.logs[0] ?? null);
      setBreakGlassOpen(false);
      setBreakGlassReason('');
    } catch (err: unknown) {
      setBreakGlassError(
        err instanceof Error
          ? err.message
          : 'Audited break-glass retrieval failed.'
      );
    } finally {
      setBreakGlassBusy(false);
    }
  };

  const handleExitBreakGlass = () => {
    setBreakGlassLogs(null);
    setBreakGlassMeta(null);
    setSelectedLog(logs[0] ?? null);
  };

  const filteredLogs = displayedLogs.filter((log) => {
    const isSlack = log.channel.toLowerCase().includes('slack');
    const matchesChannel =
      channelFilter === 'all' ||
      (channelFilter === 'slack' && isSlack) ||
      (channelFilter === 'playground' && !isSlack);

    const matchesSearch =
      !searchQuery.trim() ||
      log.query.toLowerCase().includes(searchQuery.toLowerCase()) ||
      log.userHandle.toLowerCase().includes(searchQuery.toLowerCase()) ||
      log.answer.toLowerCase().includes(searchQuery.toLowerCase());

    return matchesChannel && matchesSearch;
  });

  const formatConfidenceText = (score: number) => {
    if (score >= 90) return `${score}%`;
    if (score >= 75) return `${score}%`;
    return `${score}%`;
  };

  const formatMode = (mode?: string) => {
    if (mode === 'vector_only') return 'Vector';
    if (mode === 'bm25_lexical') return 'BM25';
    return 'Hybrid RRF';
  };

  const rbacBadgeClass = (tier: string) =>
    tier === 'Admin'
      ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
      : tier === 'Manager'
        ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
        : 'border-white/[0.1] bg-white/[0.04] text-zinc-300';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-display text-base font-semibold tracking-tight text-white">
            Query Logs ({filteredLogs.length})
          </h2>
          <p className="text-xs text-zinc-400">
            {activeRole === 'Admin'
              ? breakGlassMeta
                ? `Break-glass active (${new Date(breakGlassMeta.auditedAt).toLocaleTimeString()}) · unredacted prompts unlocked.`
                : 'Metadata-only default view until audited break-glass access is requested.'
              : `Scoped to your personal query history (${activeRole} clearance).`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeRole === 'Admin' &&
            onRequestBreakGlass &&
            (breakGlassMeta ? (
              <button
                type="button"
                onClick={handleExitBreakGlass}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 text-xs font-medium text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                Return to Redacted
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setBreakGlassOpen((prev) => !prev)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 hover:border-amber-500/40 hover:text-amber-300 cursor-pointer"
              >
                <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                Break-Glass{hasRedactedEntries ? ' (Redacted)' : ''}
              </button>
            ))}

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter user or query..."
              className="h-8 rounded-lg border border-white/[0.08] bg-[#0C0C0F] pl-8 pr-3 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/25"
            />
          </div>

          <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#0C0C0F] p-0.5">
            {(['all', 'slack', 'playground'] as const).map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => setChannelFilter(filter)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  channelFilter === filter
                    ? 'bg-white/[0.1] text-white'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {filter === 'all'
                  ? 'All'
                  : filter === 'slack'
                    ? 'Slack'
                    : 'Playground'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {activeRole === 'Admin' && breakGlassOpen && !breakGlassMeta && (
        <form
          onSubmit={handleUnlockBreakGlass}
          className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4 space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <div className="space-y-1 text-xs">
              <p className="font-semibold text-amber-200">
                Audited Break-Glass Query Log Inspection
              </p>
              <p className="text-zinc-300">
                Writes an immutable{' '}
                <code className="text-amber-300">audit.query_logs_break_glass</code>{' '}
                event to PostgreSQL before releasing unredacted log text.
              </p>
            </div>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={breakGlassReason}
              onChange={(e) => setBreakGlassReason(e.target.value)}
              placeholder="Audit justification (min 10 chars, e.g. INC-402 security review)"
              className="h-9 flex-1 rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-amber-500/50"
            />
            <button
              type="submit"
              disabled={breakGlassBusy}
              className="h-9 rounded-lg bg-amber-400 px-4 text-xs font-semibold text-black hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
            >
              {breakGlassBusy ? 'Auditing...' : 'Record Audit & Unlock'}
            </button>
          </div>
          {breakGlassError && (
            <p className="text-xs text-rose-400">{breakGlassError}</p>
          )}
        </form>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="obsidian-card lg:col-span-8 min-w-0 overflow-x-auto rounded-xl">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.06] bg-[#08080A] font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-3 font-medium">Engineer</th>
                <th className="px-4 py-3 font-medium">Tier</th>
                <th className="px-4 py-3 font-medium">Query</th>
                <th className="px-4 py-3 font-medium">Mode</th>
                <th className="px-4 py-3 font-medium">Tokens</th>
                <th className="px-4 py-3 text-right font-medium">Latency</th>
                <th className="px-4 py-3 text-right font-medium">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {loading && displayedLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-zinc-500">
                    Loading query logs from PostgreSQL...
                  </td>
                </tr>
              ) : filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-zinc-500">
                    No query logs match the current filter or RBAC clearance.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => {
                  const isSelected = selectedLog?.id === log.id;
                  const toolCount = log.toolCalls?.length ?? 0;
                  const tier = log.requiredRole || 'Engineer';
                  return (
                    <tr
                      key={log.id}
                      onClick={() => setSelectedLog(log)}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-white/[0.06]'
                          : 'hover:bg-white/[0.03]'
                      }`}
                    >
                      <td className="px-4 py-3 text-xs font-medium text-emerald-400">
                        {log.userHandle}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[10px] ${rbacBadgeClass(tier)}`}
                        >
                          {tier}
                        </span>
                      </td>
                      <td
                        className={`max-w-[240px] px-4 py-3 truncate text-xs ${
                          log.redacted ? 'italic text-zinc-500' : 'text-zinc-100'
                        }`}
                      >
                        {log.query}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-400 tabular-nums">
                        {formatMode(log.searchMode)}
                        {toolCount > 0 ? ` · ${toolCount}t` : ''}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-400 tabular-nums">
                        {log.cacheHit ? 'Cache' : `${log.totalTokens || 0}`}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-zinc-300 tabular-nums">
                        {log.latencyMs}ms
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono text-xs font-medium tabular-nums ${
                          log.confidence >= 90
                            ? 'text-emerald-400'
                            : log.confidence >= 75
                              ? 'text-amber-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {formatConfidenceText(log.confidence)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Query Resolution Inspector */}
        <div className="obsidian-card lg:col-span-4 rounded-xl p-5 space-y-4 self-start">
          <h3 className="font-display text-sm font-semibold text-white">
            Query Inspector
          </h3>
          {selectedLog ? (
            <div className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-zinc-400">
                <span className="text-zinc-200">{selectedLog.userHandle}</span>
                <span aria-hidden="true">·</span>
                <span>{selectedLog.channel}</span>
                <span aria-hidden="true">·</span>
                <span className="text-zinc-200">
                  {formatMode(selectedLog.searchMode)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  {selectedLog.requiredRole || 'Engineer'}
                </span>
              </div>

              <div className="font-mono text-[11px] text-emerald-400 tabular-nums">
                {selectedLog.cacheHit
                  ? 'Semantic Cache Hit (0 tokens)'
                  : `${selectedLog.promptTokens} in + ${selectedLog.completionTokens} out = ${selectedLog.totalTokens} tokens`}
              </div>

              <div className="rounded-lg border border-white/[0.06] bg-[#060608] p-3 space-y-1">
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  Prompt
                </p>
                <p
                  className={
                    selectedLog.redacted
                      ? 'italic text-zinc-500'
                      : 'font-medium text-zinc-100'
                  }
                >
                  {selectedLog.query}
                </p>
              </div>

              {selectedLog.toolCalls && selectedLog.toolCalls.length > 0 && (
                <div className="rounded-lg border border-amber-500/25 bg-[#0A0A0D] p-3 space-y-2">
                  <div className="flex items-center gap-1.5 font-mono text-[11px] text-amber-300">
                    <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Tool Calls ({selectedLog.toolCalls.length})</span>
                  </div>
                  {selectedLog.toolCalls.map((tc, index) => (
                    <div
                      key={`${tc.toolName}-${index}`}
                      className="border-t border-white/[0.06] pt-1.5 first:border-t-0 first:pt-0 text-[11px] space-y-1"
                    >
                      <p className="font-mono text-white">
                        {tc.toolName}({JSON.stringify(tc.args)}) · {tc.durationMs}ms
                      </p>
                      <pre className="overflow-x-auto rounded bg-[#060608] p-1.5 font-mono text-[10px] text-zinc-400">
                        {JSON.stringify(tc.result, null, 2)}
                      </pre>
                    </div>
                  ))}
                </div>
              )}

              <div className="rounded-lg border border-white/[0.06] bg-[#060608] p-3 space-y-2">
                <p className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                  Synthesized Answer
                </p>
                <div className="prose prose-invert prose-xs max-w-none text-zinc-200">
                  <SafeMarkdown>{selectedLog.answer}</SafeMarkdown>
                </div>
              </div>

              <div className="text-[11px] text-zinc-500">
                <p className="font-mono uppercase tracking-wider text-[10px] text-zinc-400">
                  Cited Documents
                </p>
                <p className="mt-1 text-zinc-300">
                  {selectedLog.redacted
                    ? `${selectedLog.sourcesCited} source(s) redacted until break-glass`
                    : selectedLog.sources && selectedLog.sources.length > 0
                      ? selectedLog.sources.join(' · ')
                      : 'None'}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-xs text-zinc-500">
              Select a row to inspect its response, retrieval mode, and tool calls.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
