/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  CheckSquare,
  Database,
  FolderGit2,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  Shield,
  Slack,
  Terminal,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import {
  AgentSettingItem,
  AgentToolInvocation,
  ConnectorsOverviewPayload,
  DashboardStats,
  HybridSearchMode,
  IndexedDocument,
  OnboardingPayload,
  OnboardingPhase,
  OverviewPayload,
  PendingToolConfirmation,
  QueryLogItem,
  RbacRole,
  RetrievedChunkPreview,
  TelemetryPayload,
  WorkspaceTab,
} from './types/app.ts';
import { LandingView } from './components/LandingView.tsx';
import { DashboardPanel } from './components/DashboardPanel.tsx';
import { OnboardingPanel } from './components/OnboardingPanel.tsx';
import { ConnectorsPanel } from './components/ConnectorsPanel.tsx';
import { SourcesPanel } from './components/SourcesPanel.tsx';
import { PlaygroundPanel } from './components/PlaygroundPanel.tsx';
import { SlackSimulatorPanel } from './components/SlackSimulatorPanel.tsx';
import { QueryLogsPanel } from './components/QueryLogsPanel.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { TelemetryDrawer } from './components/TelemetryDrawer.tsx';
import {
  friendlyNetworkError,
  friendlyStatusMessage,
  safeReadJson,
} from './lib/api-client.ts';

const NAV_ITEMS: {
  id: WorkspaceTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'dashboard', label: 'Overview Dashboard', icon: Activity },
  { id: 'onboarding', label: 'Onboarding Track', icon: CheckSquare },
  { id: 'connectors', label: 'External Connectors', icon: FolderGit2 },
  { id: 'sources', label: 'Knowledge Sources', icon: Database },
  { id: 'playground', label: 'RAG Playground', icon: Terminal },
  { id: 'slack', label: 'Slack Event Simulator', icon: Slack },
  { id: 'logs', label: 'Query Telemetry', icon: MessageSquare },
];

const TAB_TITLES: Record<WorkspaceTab, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Overview Dashboard',
    subtitle:
      'Monitor vector ingestion, RBAC-scoped chunks, RAG confidence scores, semantic cache hits, and Slack mentorship activity.',
  },
  onboarding: {
    title: 'Interactive Onboarding Checklists & Cohort Tracker',
    subtitle:
      'Track structured Day 1, Week 1, and Month 1 engineering milestones backed by PostgreSQL with Manager Cohort visibility.',
  },
  connectors: {
    title: 'Live External Connectors (GitHub & Google Workspace)',
    subtitle:
      'Automated ingestion pipelines from GitHub repositories/webhooks and Google Drive & Docs into the Hybrid RRF vector database.',
  },
  sources: {
    title: 'Knowledge Sources & RBAC Tiers',
    subtitle:
      'Upload Markdown & TXT runbooks, assign RBAC access tiers (Engineer, Manager, Admin), and manage PostgreSQL vector chunks.',
  },
  playground: {
    title: 'Hybrid RAG & Agentic Playground',
    subtitle:
      'Test Hybrid Search (pgvector + BM25 Reciprocal Rank Fusion), Gemini Function Calling, and RBAC-scoped Semantic Caching.',
  },
  slack: {
    title: 'Slack Events API & Simulator',
    subtitle:
      'Simulate @Hippocampus channel mentions, new-hire join events, and Slack retry-loop deduplication.',
  },
  logs: {
    title: 'Query Telemetry & Audit Logs',
    subtitle:
      'Inspect historical inquiries filtered by your active RBAC clearance, hybrid retrieval modes, and agentic tool calls.',
  },
};

function HippocampusShell() {
  const {
    user,
    activeRole,
    googleAccessToken,
    signInWithGoogle,
    connectGoogleWorkspace,
    logout,
    authFetch,
    authError,
  } = useAuth();

  const [mode, setMode] = useState<'landing' | 'workspace'>('landing');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [telemetryDrawerOpen, setTelemetryDrawerOpen] = useState(false);
  const [playgroundPrompt, setPlaygroundPrompt] = useState<string | null>(null);

  const [stats, setStats] = useState<DashboardStats>({
    totalDocuments: 0,
    totalChunks: 0,
    totalQueries: 0,
    avgConfidence: 0,
    avgLatencyMs: 0,
    cachedQueriesCount: 0,
  });
  const [documents, setDocuments] = useState<IndexedDocument[]>([]);
  const [logs, setLogs] = useState<QueryLogItem[]>([]);
  const [settings, setSettings] = useState<AgentSettingItem[]>([]);
  const [onboarding, setOnboarding] = useState<OnboardingPayload | null>(null);
  const [connectors, setConnectors] =
    useState<ConnectorsOverviewPayload | null>(null);
  const [telemetry, setTelemetry] = useState<TelemetryPayload | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);

  const refreshWorkspaceData = useCallback(async () => {
    setApiError(null);
    try {
      const [
        overviewRes,
        docsRes,
        logsRes,
        telemetryRes,
        onboardingRes,
        connectorsRes,
      ] = await Promise.all([
        authFetch('/api/overview'),
        authFetch('/api/documents'),
        authFetch('/api/logs'),
        authFetch('/api/telemetry'),
        authFetch('/api/onboarding'),
        authFetch('/api/connectors'),
      ]);

      let firstWarning: string | null = null;
      const trackFailure = (res: Response, fallbackMsg: string) => {
        if (!res.ok && res.status !== 401 && !firstWarning) {
          firstWarning = friendlyStatusMessage(res.status, null, fallbackMsg);
        }
      };

      if (overviewRes.ok) {
        const { data: overviewData } =
          await safeReadJson<OverviewPayload>(overviewRes);
        if (overviewData) {
          setStats(overviewData.stats);
          setSettings(overviewData.settings);
        }
      } else {
        trackFailure(
          overviewRes,
          'Workspace metrics are waking up. Please retry in a few seconds.'
        );
      }

      if (docsRes.ok) {
        const { data: docsData } = await safeReadJson<{
          documents: IndexedDocument[];
        }>(docsRes);
        if (docsData?.documents) setDocuments(docsData.documents);
      } else {
        trackFailure(docsRes, 'Unable to load indexed documents right now.');
      }

      if (logsRes.ok) {
        const { data: logsData } = await safeReadJson<{
          logs: QueryLogItem[];
        }>(logsRes);
        if (logsData?.logs) setLogs(logsData.logs);
      } else {
        trackFailure(logsRes, 'Unable to load query telemetry right now.');
      }

      if (telemetryRes.ok) {
        const { data: telemetryData } =
          await safeReadJson<TelemetryPayload>(telemetryRes);
        if (telemetryData) setTelemetry(telemetryData);
      }

      if (onboardingRes.ok) {
        const { data: onboardingData } =
          await safeReadJson<OnboardingPayload>(onboardingRes);
        if (onboardingData) setOnboarding(onboardingData);
      }

      if (connectorsRes.ok) {
        const { data: connectorsData } =
          await safeReadJson<ConnectorsOverviewPayload>(connectorsRes);
        if (connectorsData) setConnectors(connectorsData);
      }

      if (firstWarning) {
        setApiError(firstWarning);
      }
    } catch (err: unknown) {
      setApiError(
        friendlyNetworkError(
          err,
          'Workspace API is waking up or temporarily unreachable. Please retry in a few seconds.'
        )
      );
    } finally {
      setLoadingData(false);
    }
  }, [authFetch]);

  useEffect(() => {
    if (user) {
      refreshWorkspaceData();
    } else {
      setLoadingData(false);
    }
  }, [refreshWorkspaceData, activeRole, user]);

  const handleEnterWorkspace = (initialTab: WorkspaceTab = 'dashboard') => {
    setActiveTab(initialTab);
    setMode('workspace');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAskMentorInPlayground = (prompt: string) => {
    setPlaygroundPrompt(prompt);
    setActiveTab('playground');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleToggleOnboardingMilestone = async (params: {
    targetUid?: string;
    userHandle: string;
    trackId: number;
    completed: boolean;
  }) => {
    const res = await authFetch('/api/onboarding/progress', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    const { data } = await safeReadJson<{ error?: string }>(res);
    if (!res.ok) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Failed to update onboarding milestone.'
        )
      );
    }
    await refreshWorkspaceData();
  };

  const handleCreateOnboardingTrack = async (payload: {
    phase: OnboardingPhase;
    title: string;
    description: string;
    category: string;
    targetRole: RbacRole;
    linkedDocTitle?: string;
    verificationPrompt?: string;
    estimatedMinutes: number;
  }) => {
    const res = await authFetch('/api/onboarding/tracks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const { data } = await safeReadJson<{ error?: string }>(res);
    if (!res.ok) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Failed to create onboarding milestone.'
        )
      );
    }
    await refreshWorkspaceData();
  };

  const handleIngestDocument = async (payload: {
    title: string;
    sourceType: 'file' | 'url' | 'slack';
    sourceUrl?: string;
    accessLevel?: RbacRole;
    content: string;
  }) => {
    const res = await authFetch('/api/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const { data } = await safeReadJson<{ error?: string }>(res);
    if (!res.ok) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Failed to ingest document.'
        )
      );
    }
    await refreshWorkspaceData();
  };

  const handleDeleteDocument = async (id: number) => {
    const res = await authFetch(`/api/documents/${id}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const { data } = await safeReadJson<{ error?: string }>(res);
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Failed to delete document.'
        )
      );
    }
    await refreshWorkspaceData();
  };

  const handleSendPlaygroundQuery = async (
    query: string,
    bypassCache?: boolean,
    searchMode: HybridSearchMode = 'hybrid_rrf'
  ): Promise<{
    answer: string;
    sources: string[];
    confidence: number;
    latencyMs: number;
    cacheHit?: boolean;
    totalTokens?: number;
    searchMode?: HybridSearchMode;
    toolCalls?: AgentToolInvocation[];
    pendingConfirmations?: PendingToolConfirmation[];
    chunks: RetrievedChunkPreview[];
  }> => {
    const res = await authFetch('/api/chat', {
      method: 'POST',
      body: JSON.stringify({
        query,
        channel: 'Playground',
        bypassCache,
        searchMode,
      }),
    });
    const { data } = await safeReadJson<{
      error?: string;
      answer: string;
      sources: string[];
      confidence: number;
      latencyMs: number;
      cacheHit?: boolean;
      totalTokens?: number;
      searchMode?: HybridSearchMode;
      toolCalls?: AgentToolInvocation[];
      pendingConfirmations?: PendingToolConfirmation[];
      chunks: RetrievedChunkPreview[];
    }>(res);
    if (!res.ok || !data) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'The mentor service is waking up or temporarily unavailable. Please retry in a few seconds.'
        )
      );
    }
    await refreshWorkspaceData();
    return data;
  };

  const handleConfirmToolExecution = async (
    confirmation: PendingToolConfirmation
  ): Promise<AgentToolInvocation> => {
    const res = await authFetch('/api/tools/execute', {
      method: 'POST',
      body: JSON.stringify({
        toolName: confirmation.toolName,
        args: confirmation.args,
        confirmationToken: confirmation.confirmationToken,
      }),
    });
    const { data } = await safeReadJson<{
      error?: string;
      invocation?: AgentToolInvocation;
    }>(res);
    if (!res.ok || !data?.invocation) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Failed to execute confirmed agentic tool.'
        )
      );
    }
    await refreshWorkspaceData();
    return data.invocation;
  };

  const handleTriggerSlackEvent = async (payload: {
    type: 'app_mention' | 'member_joined_channel';
    channel: string;
    user: string;
    text?: string;
    simulateRetryHeader?: boolean;
  }) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (payload.simulateRetryHeader) {
      headers['x-slack-retry-num'] = '2';
      headers['x-slack-retry-reason'] = 'http_timeout';
    }

    const res = await authFetch('/api/dev/slack/events/simulate', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        type: 'event_callback',
        event_id: payload.simulateRetryHeader
          ? 'Ev_RETRY_DUPLICATE_01'
          : `Ev_${Date.now()}`,
        event: {
          type: payload.type,
          channel: payload.channel,
          user: payload.user,
          text: payload.text,
        },
      }),
    });
    const { data } = await safeReadJson<{
      error?: string;
      status?: string;
      ackLatencyMs?: number;
      reply?: string;
      sources?: string[];
      confidence?: number;
      latencyMs?: number;
      cacheHit?: boolean;
      totalTokens?: number;
    }>(res);
    if (!res.ok || !data) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Slack event dispatch failed. Please retry shortly.'
        )
      );
    }
    await refreshWorkspaceData();
    return {
      status: data.status,
      ackLatencyMs: data.ackLatencyMs,
      reply: data.reply || 'Event acknowledged.',
      sources: data.sources || [],
      confidence: data.confidence ?? 0,
      latencyMs: data.latencyMs || 12,
      cacheHit: data.cacheHit,
      totalTokens: data.totalTokens,
    };
  };

  const handleToggleSetting = async (key: string, enabled: boolean) => {
    setSettings((prev) =>
      prev.map((s) => (s.key === key ? { ...s, enabled } : s))
    );
    const res = await authFetch(`/api/settings/${key}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) {
      const { data } = await safeReadJson<{ error?: string }>(res);
      setApiError(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'RBAC Forbidden: Unable to modify agent setting.'
        )
      );
      await refreshWorkspaceData();
    }
  };

  const handlePurgeCache = async () => {
    const res = await authFetch('/api/cache', { method: 'DELETE' });
    if (!res.ok) {
      const { data } = await safeReadJson<{ error?: string }>(res);
      setApiError(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Failed to purge cache.'
        )
      );
    }
    await refreshWorkspaceData();
  };

  const handleResetRateLimit = async () => {
    await authFetch('/api/ratelimit/reset', { method: 'POST' });
    await refreshWorkspaceData();
  };

  const handleRequestQueryLogBreakGlass = async (reason: string) => {
    const res = await authFetch('/api/logs/break-glass', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    const { data } = await safeReadJson<{
      error?: string;
      logs?: QueryLogItem[];
      auditedAt?: string;
      reason?: string;
    }>(res);
    if (!res.ok || !data) {
      throw new Error(
        friendlyStatusMessage(
          res.status,
          data?.error,
          'Audited break-glass query log access denied.'
        )
      );
    }
    return {
      logs: data.logs || [],
      auditedAt: data.auditedAt || new Date().toISOString(),
      reason: data.reason || reason,
    };
  };

  if (mode === 'landing') {
    return (
      <LandingView
        onEnterWorkspace={handleEnterWorkspace}
        settings={settings}
        onToggleSetting={handleToggleSetting}
      />
    );
  }

  const currentHeader = TAB_TITLES[activeTab];

  return (
    <div className="flex min-h-screen overflow-x-hidden bg-[#050507] text-zinc-100">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          aria-hidden="true"
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-xs lg:hidden"
        />
      )}

      {/* Linear-Style Sidebar (240px desktop, collapsible mobile) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-[240px] flex-col border-r border-white/[0.08] bg-[#08080A] transition-transform duration-200 lg:z-30 lg:translate-x-0 ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-14 items-center justify-between border-b border-white/[0.06] px-4">
          <button
            type="button"
            onClick={() => {
              setMobileNavOpen(false);
              setMode('landing');
            }}
            className="font-display text-base font-bold tracking-tight text-white cursor-pointer"
          >
            Hippocampus
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setMode('landing');
              }}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.04] hover:text-white cursor-pointer"
            >
              <ArrowLeft className="h-3 w-3" aria-hidden="true" />
              Site
            </button>
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setMobileNavOpen(false)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 hover:bg-white/[0.05] hover:text-white lg:hidden cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <nav aria-label="Workspace" className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-3">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveTab(id);
                  setMobileNavOpen(false);
                }}
                className={`flex h-9 w-full items-center gap-2.5 rounded-lg border px-2.5 text-left text-xs font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'border-white/[0.08] bg-white/[0.07] text-white'
                    : 'border-transparent text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-white' : 'text-zinc-500'
                  }`}
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Bottom Workspace / RBAC Tier Badge & Auth Footer */}
        <div className="border-t border-white/[0.06] p-3 space-y-2.5">
          <div className="rounded-lg border border-white/[0.08] bg-[#0C0C0F] p-2.5 space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="inline-flex items-center gap-1.5 text-zinc-400">
                <Shield className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                <span>RBAC Tier</span>
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-emerald-400">
                {activeRole}
              </span>
            </div>
            <p className="font-mono text-[10px] text-zinc-500">
              {activeRole === 'Admin'
                ? 'All tiers · Full write/delete'
                : activeRole === 'Manager'
                  ? 'Engineer + Manager · Cohort'
                  : 'Engineer tier · Self-service'}
            </p>
          </div>

          {user ? (
            <div className="space-y-2 px-0.5">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-white">
                  {user.displayName || 'Workspace Engineer'}
                </p>
                <p className="truncate text-[11px] text-zinc-500">
                  {user.email}
                </p>
              </div>
              <button
                type="button"
                onClick={logout}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-zinc-300 transition-colors hover:border-white/[0.16] hover:text-white cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                Sign Out
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={signInWithGoogle}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-white px-3 text-xs font-medium text-black transition-colors hover:bg-zinc-200 cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
              Sign In with Google
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-[240px]">
        {/* Top Utility Header (h-14 obsidian glass) */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-white/[0.06] bg-[#050507]/80 px-4 sm:px-6 backdrop-blur-md">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileNavOpen(true)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:text-white lg:hidden cursor-pointer shrink-0"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-500">
              <button
                type="button"
                onClick={() => setMode('landing')}
                className="hidden sm:inline hover:text-white transition-colors shrink-0 cursor-pointer"
              >
                Console
              </button>
              <span aria-hidden="true" className="hidden sm:inline text-zinc-700">
                /
              </span>
              <span className="truncate font-medium text-zinc-100">
                {currentHeader.title}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            {/* Live API / DB Health Indicator Pill */}
            <div
              className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] whitespace-nowrap shrink-0 ${
                apiError
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                  : 'border-white/[0.08] bg-white/[0.03] text-zinc-300'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  apiError ? 'bg-amber-400' : 'bg-emerald-400'
                }`}
              />
              <span>{apiError ? 'API Degraded' : 'API / DB Live'}</span>
            </div>

            {user && (
              <button
                type="button"
                onClick={() => {
                  refreshWorkspaceData();
                  setTelemetryDrawerOpen(true);
                }}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 transition-colors hover:border-white/[0.16] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Activity className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                <span className="hidden sm:inline">Telemetry</span>
              </button>
            )}

            {user ? (
              activeTab !== 'sources' ? (
                <button
                  type="button"
                  onClick={() => setActiveTab('sources')}
                  className="inline-flex h-8 items-center rounded-lg bg-white px-3.5 text-xs font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Ingest Doc
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveTab('playground')}
                  className="inline-flex h-8 items-center rounded-lg bg-white px-3.5 text-xs font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Playground
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={signInWithGoogle}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3.5 text-xs font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                Sign In
              </button>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl min-w-0 flex-1 px-4 sm:px-6 py-7 space-y-6">
          <div className="space-y-1">
            <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] text-white">
              {currentHeader.title}
            </h1>
            <p className="text-xs sm:text-sm text-zinc-400">
              {currentHeader.subtitle}
            </p>
          </div>

          {(apiError || authError) && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
              <span>{apiError || authError}</span>
              <button
                type="button"
                onClick={() => {
                  setApiError(null);
                  if (user) void refreshWorkspaceData();
                }}
                className="text-xs font-medium text-amber-100 underline underline-offset-2 hover:text-white shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {!user ? (
            /* Centered Obsidian Sign-In Gate with Ambient Glow */
            <section className="relative flex items-center justify-center py-10 sm:py-16">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-[380px] w-[560px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.07)_0%,rgba(16,185,129,0.05)_42%,transparent_72%)] blur-3xl"
              />
              <div className="relative obsidian-card w-full max-w-lg rounded-2xl p-8 sm:p-10 text-center space-y-6">
                <div className="space-y-3">
                  <p className="font-display text-xl font-bold tracking-tight text-white">
                    Hippocampus
                  </p>
                  <div className="mx-auto inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-1 font-mono text-[11px] text-zinc-400">
                    <Shield className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                    <span>Pre-Retrieval RBAC Gate</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <h2 className="font-display text-xl font-semibold tracking-tight text-white">
                    Sign in to enter the workspace
                  </h2>
                  <p className="text-sm leading-relaxed text-zinc-400">
                    Protected workspace APIs require verified Firebase authentication. Basic login requests identity only—Drive scopes are requested incrementally if you connect Docs sync.
                  </p>
                </div>

                <div className="flex flex-col gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-white px-5 text-sm font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap cursor-pointer"
                  >
                    <LogIn className="h-4 w-4" aria-hidden="true" />
                    Sign In with Google
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('landing')}
                    className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/[0.16] hover:text-white whitespace-nowrap cursor-pointer"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    Back to Overview
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-5 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  <span>Engineer</span>
                  <span>Manager</span>
                  <span>Admin</span>
                </div>
              </div>
            </section>
          ) : (
            <ErrorBoundary
              scope={currentHeader.title}
              onReset={refreshWorkspaceData}
            >
              {activeTab === 'dashboard' && (
                <DashboardPanel
                  stats={stats}
                  recentDocuments={documents.slice(0, 6)}
                  recentLogs={logs.slice(0, 8)}
                  settings={settings}
                  onNavigateTab={setActiveTab}
                  onQuickIngest={handleIngestDocument}
                  onToggleSetting={handleToggleSetting}
                />
              )}

              {activeTab === 'onboarding' && (
                <OnboardingPanel
                  onboarding={onboarding}
                  documents={documents}
                  activeRole={activeRole}
                  loading={loadingData}
                  onToggleMilestone={handleToggleOnboardingMilestone}
                  onCreateTrack={handleCreateOnboardingTrack}
                  onAskMentorInPlayground={handleAskMentorInPlayground}
                />
              )}

              {activeTab === 'connectors' && (
                <ConnectorsPanel
                  connectors={connectors}
                  activeRole={activeRole}
                  googleAccessToken={googleAccessToken}
                  onConnectGoogleWorkspace={connectGoogleWorkspace}
                  onRefreshAll={refreshWorkspaceData}
                  authFetch={authFetch}
                  onNavigateSources={() => setActiveTab('sources')}
                />
              )}

              {activeTab === 'sources' && (
                <SourcesPanel
                  documents={documents}
                  loading={loadingData}
                  activeRole={activeRole}
                  onIngestDocument={handleIngestDocument}
                  onDeleteDocument={handleDeleteDocument}
                />
              )}

              {activeTab === 'playground' && (
                <PlaygroundPanel
                  initialQuery={playgroundPrompt}
                  activeRole={activeRole}
                  onClearInitialQuery={() => setPlaygroundPrompt(null)}
                  onSendQuery={handleSendPlaygroundQuery}
                  onConfirmTool={handleConfirmToolExecution}
                />
              )}

              {activeTab === 'slack' && (
                <SlackSimulatorPanel
                  onTriggerSlackEvent={handleTriggerSlackEvent}
                />
              )}

              {activeTab === 'logs' && (
                <QueryLogsPanel
                  logs={logs}
                  loading={loadingData}
                  activeRole={activeRole}
                  onRequestBreakGlass={
                    activeRole === 'Admin'
                      ? handleRequestQueryLogBreakGlass
                      : undefined
                  }
                />
              )}
            </ErrorBoundary>
          )}
        </main>
      </div>

      <TelemetryDrawer
        open={telemetryDrawerOpen}
        onClose={() => setTelemetryDrawerOpen(false)}
        telemetry={telemetry}
        onRefresh={refreshWorkspaceData}
        onPurgeCache={handlePurgeCache}
        onResetRateLimit={handleResetRateLimit}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary scope="Root Application">
      <AuthProvider>
        <HippocampusShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
