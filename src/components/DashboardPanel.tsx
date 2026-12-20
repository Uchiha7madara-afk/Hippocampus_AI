import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Database,
  MessageSquare,
  Plus,
  Terminal,
} from 'lucide-react';
import {
  AgentSettingItem,
  DashboardStats,
  IndexedDocument,
  QueryLogItem,
  WorkspaceTab,
} from '../types/app.ts';

interface DashboardPanelProps {
  stats: DashboardStats;
  recentDocuments: IndexedDocument[];
  recentLogs: QueryLogItem[];
  settings: AgentSettingItem[];
  onNavigateTab: (tab: WorkspaceTab) => void;
  onQuickIngest: (payload: {
    title: string;
    sourceType: 'file' | 'url' | 'slack';
    content: string;
  }) => Promise<void>;
  onToggleSetting: (key: string, enabled: boolean) => Promise<void>;
}

export function DashboardPanel({
  stats,
  recentDocuments,
  recentLogs,
  settings,
  onNavigateTab,
  onQuickIngest,
  onToggleSetting,
}: DashboardPanelProps) {
  const [quickTitle, setQuickTitle] = useState('');
  const [quickContent, setQuickContent] = useState('');
  const [ingesting, setIngesting] = useState(false);
  const [ingestNotice, setIngestNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const handleQuickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!quickTitle.trim()) {
      setQuickTitle(file.name.replace(/\.[^/.]+$/, ''));
    }
    const text = await file.text();
    setQuickContent(text);
    e.target.value = '';
  };

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickTitle.trim() || !quickContent.trim() || ingesting) return;

    setIngesting(true);
    setIngestNotice(null);
    try {
      await onQuickIngest({
        title: quickTitle.trim(),
        sourceType: 'file',
        content: quickContent.trim(),
      });
      setQuickTitle('');
      setQuickContent('');
      setIngestNotice({
        type: 'success',
        text: 'Document chunked, embedded, and added to the knowledge base.',
      });
    } catch (err: unknown) {
      setIngestNotice({
        type: 'error',
        text:
          err instanceof Error ? err.message : 'Failed to ingest document.',
      });
    } finally {
      setIngesting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* 4-Card Obsidian KPI Row */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider">
              Indexed Docs
            </span>
            <Database className="h-4 w-4 text-zinc-500" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
            {stats.totalDocuments}
          </p>
          <p className="text-xs text-zinc-500">
            <span className="font-mono text-zinc-300 tabular-nums">
              {stats.totalChunks}
            </span>{' '}
            vector chunks stored
          </p>
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider">
              Total Queries
            </span>
            <MessageSquare className="h-4 w-4 text-zinc-500" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
            {stats.totalQueries}
          </p>
          <p className="text-xs text-zinc-500">
            Slack threads &amp; Playground
          </p>
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider">
              Mean Confidence
            </span>
            <BookOpen className="h-4 w-4 text-emerald-400/80" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold tracking-tight text-emerald-400 tabular-nums">
            {stats.avgConfidence}%
          </p>
          <p className="text-xs text-zinc-500">
            Grounded citation score
          </p>
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider">
              Mean Latency
            </span>
            <Terminal className="h-4 w-4 text-zinc-500" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold tracking-tight text-white tabular-nums">
            {stats.avgLatencyMs}
            <span className="ml-0.5 text-sm font-normal text-zinc-500">ms</span>
          </p>
          <p className="text-xs text-zinc-500">
            <span className="font-mono text-zinc-300 tabular-nums">
              {stats.cachedQueriesCount}
            </span>{' '}
            cache hits recorded
          </p>
        </div>
      </section>

      {/* Main Split: Recent Inquiries & Quick Runbook Ingestion */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="obsidian-card lg:col-span-7 flex flex-col justify-between rounded-xl p-6 space-y-5">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-4">
              <div>
                <h2 className="font-display text-base font-semibold tracking-tight text-white">
                  Recent Mentorship Activity
                </h2>
                <p className="text-xs text-zinc-400">
                  Latest inquiries resolved across Slack and Playground
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab('logs')}
                className="inline-flex items-center gap-1 text-xs font-medium text-zinc-300 transition-colors hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                View all logs
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="divide-y divide-white/[0.06]">
              {recentLogs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#070709] p-6 text-center text-xs text-zinc-400">
                  No queries logged yet for your RBAC tier. Try one of the starter prompts in the RAG Playground.
                </div>
              ) : (
                recentLogs.slice(0, 6).map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0 text-xs transition-colors hover:bg-white/[0.02]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="truncate font-medium text-zinc-100">
                        {item.query}
                      </p>
                      <p className="truncate text-zinc-500">
                        <span>{item.userHandle}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>{item.channel}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="text-zinc-400">
                          {item.sources[0] || 'No source matched'}
                        </span>
                      </p>
                    </div>
                    <div className="text-right font-mono tabular-nums shrink-0 space-y-0.5">
                      <p
                        className={
                          item.confidence >= 75
                            ? 'text-emerald-400'
                            : item.confidence <= 26
                              ? 'text-amber-400'
                              : 'text-zinc-200'
                        }
                      >
                        {item.confidence}%
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {item.latencyMs}ms
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2.5 border-t border-white/[0.06] pt-4 sm:grid-cols-3">
            {[
              { id: 'sources' as WorkspaceTab, label: 'Knowledge Sources' },
              { id: 'playground' as WorkspaceTab, label: 'RAG Playground' },
              { id: 'slack' as WorkspaceTab, label: 'Slack Simulator' },
            ].map((nav) => (
              <button
                key={nav.id}
                type="button"
                onClick={() => onNavigateTab(nav.id)}
                className="flex items-center justify-between rounded-lg border border-white/[0.08] bg-white/[0.02] px-3.5 py-2.5 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.16] hover:bg-white/[0.05] cursor-pointer"
              >
                <span className="truncate">{nav.label}</span>
                <ArrowRight className="h-3.5 w-3.5 text-zinc-500 shrink-0" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        {/* Right: Quick Runbook Ingestion */}
        <form
          onSubmit={handleQuickSubmit}
          className="obsidian-card lg:col-span-5 rounded-xl p-6 space-y-4"
        >
          <div className="border-b border-white/[0.06] pb-4">
            <h2 className="font-display text-base font-semibold tracking-tight text-white">
              Quick Runbook Ingestion
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Upload a <code className="text-zinc-200">.md</code> / <code className="text-zinc-200">.txt</code> file or paste notes to chunk &amp; embed immediately.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              Document Title
            </label>
            <input
              type="text"
              required
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              placeholder="e.g. Incident On-Call Escalation Policy"
              className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white placeholder:text-zinc-500 outline-none transition-colors focus:border-white/30"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              Load File (.md, .txt)
            </label>
            <input
              type="file"
              accept=".md,.markdown,.txt"
              onChange={handleQuickFile}
              className="w-full rounded-lg border border-white/[0.08] bg-[#060608] px-2.5 py-1.5 text-xs text-zinc-400 file:mr-3 file:rounded-md file:border-0 file:bg-white/[0.08] file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-zinc-100 hover:file:bg-white/[0.14] cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              Content
            </label>
            <textarea
              rows={4}
              required
              value={quickContent}
              onChange={(e) => setQuickContent(e.target.value)}
              placeholder="Paste markdown documentation or onboarding steps here..."
              className="w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-500 outline-none transition-colors focus:border-white/30"
            />
          </div>

          <button
            type="submit"
            disabled={ingesting}
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {ingesting ? 'Generating Embeddings...' : 'Ingest & Embed Document'}
          </button>

          {ingestNotice && (
            <p
              className={`text-xs ${
                ingestNotice.type === 'error'
                  ? 'text-rose-400'
                  : 'text-emerald-400'
              }`}
            >
              {ingestNotice.text}
            </p>
          )}
        </form>
      </section>

      {/* Bottom Row: Sync Health / Indexed Runbooks & Agent Guardrails */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="obsidian-card lg:col-span-6 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-white/[0.06] pb-3.5">
            <h2 className="font-display text-base font-semibold tracking-tight text-white">
              Recently Indexed Runbooks
            </h2>
            <button
              type="button"
              onClick={() => onNavigateTab('sources')}
              className="font-mono text-[11px] text-zinc-400 transition-colors hover:text-white cursor-pointer"
            >
              Manage all {stats.totalDocuments} →
            </button>
          </div>
          <div className="divide-y divide-white/[0.06] text-xs">
            {recentDocuments.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.1] bg-[#070709] p-6 text-center text-zinc-400">
                No indexed runbooks visible for your current RBAC tier yet.
              </div>
            ) : (
              recentDocuments.map((doc) => (
                <div
                  key={doc.id}
                  className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-zinc-100">
                      {doc.title}
                    </p>
                    <p className="font-mono text-[11px] text-zinc-500">
                      {doc.sourceType.toUpperCase()} · {doc.chunkCount} chunks
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400 shrink-0">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {doc.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="obsidian-card lg:col-span-6 rounded-xl p-6 space-y-4">
          <div className="border-b border-white/[0.06] pb-3.5">
            <h2 className="font-display text-base font-semibold tracking-tight text-white">
              Active Agent Guardrails
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Persisted in PostgreSQL · Governs Slack and Playground behavior
            </p>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {settings.map((s) => (
              <div
                key={s.key}
                className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-zinc-100">{s.label}</p>
                  <p className="text-[11px] text-zinc-500 line-clamp-1">
                    {s.description}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={s.enabled}
                  aria-label={s.label}
                  onClick={() => onToggleSetting(s.key, !s.enabled)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border border-white/[0.1] transition-colors ${
                    s.enabled ? 'bg-emerald-500' : 'bg-zinc-800'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      s.enabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
