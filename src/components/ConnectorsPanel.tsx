import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  FileText,
  FolderGit2,
  GitBranch,
  GitCommit,
  Lock,
  Play,
  RefreshCw,
  Webhook,
} from 'lucide-react';
import {
  ConnectorsOverviewPayload,
  GoogleDriveDocCandidate,
  RbacRole,
} from '../types/app.ts';
import {
  friendlyNetworkError,
  friendlyStatusMessage,
  safeReadJson,
} from '../lib/api-client.ts';

interface ConnectorsPanelProps {
  connectors: ConnectorsOverviewPayload | null;
  activeRole: RbacRole;
  googleAccessToken: string | null;
  onConnectGoogleWorkspace: () => Promise<string | null>;
  onRefreshAll: () => Promise<void>;
  authFetch: (url: string, options?: RequestInit) => Promise<Response>;
  onNavigateSources: () => void;
}

export function ConnectorsPanel({
  connectors,
  activeRole,
  googleAccessToken,
  onConnectGoogleWorkspace,
  onRefreshAll,
  authFetch,
  onNavigateSources,
}: ConnectorsPanelProps) {
  const canManageConnectors =
    activeRole === 'Admin' || activeRole === 'Manager';

  const [repoFullName, setRepoFullName] = useState(
    'Uchiha7madara-afk/Hippocampus'
  );
  const [branch, setBranch] = useState('main');
  const [githubAccessTier, setGithubAccessTier] =
    useState<RbacRole>('Engineer');
  const [syncingGithub, setSyncingGithub] = useState(false);
  const [simulatingWebhook, setSimulatingWebhook] = useState(false);
  const [webhookBranchOption, setWebhookBranchOption] = useState<
    'refs/heads/main' | 'refs/heads/feat/experimental'
  >('refs/heads/main');

  const [gdriveAccessTier, setGdriveAccessTier] =
    useState<RbacRole>('Engineer');
  const [driveFiles, setDriveFiles] = useState<GoogleDriveDocCandidate[]>([]);
  const [loadingDriveFiles, setLoadingDriveFiles] = useState(false);
  const [importingDocId, setImportingDocId] = useState<string | null>(null);

  const [disconnectingGithub, setDisconnectingGithub] = useState(false);
  const oauthPopupRef = useRef<Window | null>(null);

  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!oauthPopupRef.current || event.source !== oauthPopupRef.current) return;
      const data = event.data;
      if (
        !data ||
        typeof data !== 'object' ||
        (data as { type?: unknown }).type !== 'GITHUB_OAUTH_SUCCESS'
      ) {
        return;
      }
      const rawUsername = (data as { username?: unknown }).username;
      if (
        typeof rawUsername !== 'string' ||
        !/^@[A-Za-z0-9._-]{1,64}$/.test(rawUsername)
      ) {
        return;
      }
      oauthPopupRef.current = null;
      setBanner({
        type: 'success',
        text: `GitHub OAuth session connected (${rawUsername}). Ready for repository ingestion.`,
      });
      onRefreshAll();
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [onRefreshAll]);

  const fetchUserDriveFiles = useCallback(async () => {
    if (!googleAccessToken) return;
    setLoadingDriveFiles(true);
    try {
      const res = await authFetch('/api/connectors/gdrive/files');
      const { data } = await safeReadJson<{
        error?: string;
        files?: GoogleDriveDocCandidate[];
      }>(res);
      if (res.ok && Array.isArray(data?.files)) {
        setDriveFiles(data.files);
      } else if (!res.ok) {
        setBanner({
          type: 'error',
          text: friendlyStatusMessage(
            res.status,
            data?.error,
            'Could not list Google Drive files.'
          ),
        });
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: friendlyNetworkError(err, 'Failed to fetch Google Drive files.'),
      });
    } finally {
      setLoadingDriveFiles(false);
    }
  }, [authFetch, googleAccessToken]);

  useEffect(() => {
    if (googleAccessToken) fetchUserDriveFiles();
  }, [googleAccessToken, fetchUserDriveFiles]);

  const handleOpenGithubOAuthPopup = async () => {
    setBanner(null);
    try {
      const res = await authFetch('/api/connectors/github/auth-url');
      const { data } = await safeReadJson<{ error?: string; url?: string }>(res);
      if (!res.ok || !data?.url) {
        throw new Error(
          friendlyStatusMessage(
            res.status,
            data?.error,
            'Failed to generate GitHub OAuth URL.'
          )
        );
      }
      const authWindow = window.open(
        data.url,
        'hippocampus_github_oauth',
        'width=600,height=700'
      );
      if (!authWindow) {
        oauthPopupRef.current = null;
        setBanner({
          type: 'error',
          text: 'Popup blocked by browser. Please allow popups to complete GitHub OAuth.',
        });
      } else {
        oauthPopupRef.current = authWindow;
      }
    } catch (err) {
      setBanner({
        type: 'error',
        text: friendlyNetworkError(err, 'Failed to initiate GitHub OAuth flow.'),
      });
    }
  };

  const handleDisconnectGithubOAuth = async () => {
    setDisconnectingGithub(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/connectors/github/disconnect', {
        method: 'POST',
      });
      const { data } = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(
          friendlyStatusMessage(
            res.status,
            data?.error,
            'Failed to disconnect GitHub OAuth.'
          )
        );
      }
      setBanner({
        type: 'info',
        text: 'Your personal GitHub OAuth connection has been revoked.',
      });
      await onRefreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: friendlyNetworkError(err, 'Failed to disconnect GitHub OAuth.'),
      });
    } finally {
      setDisconnectingGithub(false);
    }
  };

  const handleSyncGithubRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageConnectors) {
      setBanner({
        type: 'error',
        text: 'RBAC Policy: Only Manager or Admin roles can trigger GitHub repository ingestion.',
      });
      return;
    }

    setSyncingGithub(true);
    setBanner(null);
    try {
      const res = await authFetch('/api/connectors/github/sync', {
        method: 'POST',
        body: JSON.stringify({
          repoFullName: repoFullName.trim(),
          branch: branch.trim(),
          accessLevel: githubAccessTier,
        }),
      });
      const { data } = await safeReadJson<{
        error?: string;
        filesProcessed?: number;
        repoFullName?: string;
        branch?: string;
        chunksUpserted?: number;
      }>(res);
      if (!res.ok || !data) {
        throw new Error(
          friendlyStatusMessage(
            res.status,
            data?.error,
            'GitHub repository sync failed.'
          )
        );
      }
      setBanner({
        type: 'success',
        text: `Synced ${data.filesProcessed} file(s) from ${data.repoFullName}@${data.branch} and upserted ${data.chunksUpserted} chunks into PostgreSQL.`,
      });
      await onRefreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: friendlyNetworkError(err, 'Failed to sync GitHub repository.'),
      });
    } finally {
      setSyncingGithub(false);
    }
  };

  const handleSimulateGithubWebhook = async () => {
    setSimulatingWebhook(true);
    setBanner(null);
    try {
      const simulatedSha = Math.random().toString(16).slice(2, 9);
      const res = await authFetch('/api/dev/webhooks/github/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ref: webhookBranchOption,
          after: simulatedSha,
          repository: {
            full_name: repoFullName.trim() || 'Uchiha7madara-afk/Hippocampus',
            html_url: `https://github.com/${repoFullName.trim() || 'Uchiha7madara-afk/Hippocampus'}`,
          },
          pusher: { name: 'ci-sync-bot' },
          commits: [
            {
              id: simulatedSha,
              message:
                'docs(runbook): update pgvector HNSW index tuning & hybrid RRF thresholds',
              added: [],
              modified: ['docs/HYBRID_RAG_PIPELINE.md'],
            },
          ],
          simulatedDocs: [
            {
              path: 'docs/HYBRID_RAG_PIPELINE.md',
              title: `${repoFullName.trim() || 'Uchiha7madara-afk/Hippocampus'} — docs/HYBRID_RAG_PIPELINE.md`,
              content: `# Hybrid RAG & Webhook Auto-Sync Runbook (Commit ${simulatedSha})\n\n## Automated GitHub Push Ingestion\nWhen commits land on \`refs/heads/main\`, Hippocampus receives the signed \`X-Hub-Signature-256\` webhook payload, extracts modified Markdown and TXT documentation, splits content into 900-character chunks with 140-character overlap, and generates fresh \`gemini-embedding-2\` vectors.\n\n## Reciprocal Rank Fusion Tuning\nDense vector cosine similarity and Okapi BM25 lexical scores are fused with RRF constant k=60. Error codes such as ERR_PGVECTOR_DIM_MISMATCH receive an automatic +1.8 lexical boost.`,
            },
          ],
        }),
      });
      const { data } = await safeReadJson<{
        error?: string;
        status?: string;
        ref?: string;
        commitSha?: string;
        chunksUpserted?: number;
      }>(res);
      if (!res.ok || !data) {
        throw new Error(
          friendlyStatusMessage(res.status, data?.error, 'Webhook simulation failed.')
        );
      }

      if (data.status === 'skipped_non_main_branch') {
        setBanner({
          type: 'info',
          text: `[Dry-Run] Verified push event on ${data.ref} and skipped indexing (main branch only).`,
        });
      } else {
        setBanner({
          type: 'success',
          text: `[Dry-Run] Validated push payload (${data.commitSha}) on ${data.ref}: previewed ${data.chunksUpserted} chunk(s) without mutating production data.`,
        });
      }
      await onRefreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: friendlyNetworkError(err, 'Failed to simulate GitHub push webhook.'),
      });
    } finally {
      setSimulatingWebhook(false);
    }
  };

  const handleGoogleWorkspaceAuth = async () => {
    setBanner(null);
    const token = await onConnectGoogleWorkspace();
    if (token) {
      setBanner({
        type: 'success',
        text: 'Google Workspace OAuth authorized (drive.readonly & documents.readonly).',
      });
    }
  };

  const handleImportLiveDriveDoc = async (file: GoogleDriveDocCandidate) => {
    if (!canManageConnectors) {
      setBanner({
        type: 'error',
        text: 'RBAC Policy: Only Manager or Admin roles can import Google Drive documents.',
      });
      return;
    }

    setImportingDocId(file.id);
    setBanner(null);
    try {
      const res = await authFetch('/api/connectors/gdrive/import', {
        method: 'POST',
        body: JSON.stringify({
          fileId: file.id,
          mimeType: file.mimeType,
          accessLevel: gdriveAccessTier,
        }),
      });
      const { data } = await safeReadJson<{
        error?: string;
        document?: { title: string; chunksUpserted: number };
      }>(res);
      if (!res.ok || !data?.document) {
        throw new Error(
          friendlyStatusMessage(res.status, data?.error, 'Failed to import Google Doc.')
        );
      }
      setBanner({
        type: 'success',
        text: `Imported "${data.document.title}" from Drive and upserted ${data.document.chunksUpserted} chunks.`,
      });
      await onRefreshAll();
    } catch (err) {
      setBanner({
        type: 'error',
        text: friendlyNetworkError(err, 'Failed to import Google Drive document.'),
      });
    } finally {
      setImportingDocId(null);
    }
  };

  const syncLogs = connectors?.syncLogs || [];

  return (
    <div className="space-y-6">
      {/* Clearance Bar */}
      <div className="obsidian-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-5 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-zinc-300">
          <Lock className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          <span>Clearance:</span>
          <span className="font-mono font-medium text-white">{activeRole}</span>
          <span className="text-zinc-600" aria-hidden="true">·</span>
          <span className="text-zinc-400">
            {canManageConnectors
              ? 'Authorized to sync GitHub repos, webhooks, and Google Docs'
              : 'Read-only audit view · Manager or Admin required to ingest'}
          </span>
        </div>

        <button
          type="button"
          onClick={onNavigateSources}
          className="inline-flex items-center gap-1.5 font-medium text-zinc-300 hover:text-white cursor-pointer"
        >
          <span>View Knowledge Base</span>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {banner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : banner.type === 'info'
                ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Dual Connector Cards */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* GitHub Connector */}
        <div className="obsidian-card lg:col-span-6 flex flex-col justify-between rounded-xl p-6 space-y-6">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#060608] text-white">
                  <FolderGit2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-sm font-semibold text-white">
                    GitHub Repository &amp; Webhook
                  </h2>
                  <p className="text-xs text-zinc-500">
                    REST API ingestion &amp; <code className="text-zinc-300">refs/heads/main</code> listener
                  </p>
                </div>
              </div>

              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 font-mono text-[10px] text-zinc-300 whitespace-nowrap shrink-0">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    connectors?.githubSessionConnected
                      ? 'bg-emerald-400'
                      : 'bg-zinc-500'
                  }`}
                />
                {connectors?.githubSessionConnected
                  ? connectors.githubConnectedUser || 'Connected'
                  : 'OAuth Ready'}
              </span>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#060608] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-white">GitHub OAuth 2.0</p>
                <p className="font-mono text-[11px] text-zinc-500">
                  /auth/github/callback
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleOpenGithubOAuthPopup}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-xs font-medium text-white transition-colors hover:bg-white/[0.08] cursor-pointer"
                >
                  <FolderGit2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  {connectors?.githubSessionConnected ? 'Reconnect' : 'Connect OAuth'}
                </button>
                {connectors?.githubSessionConnected && (
                  <button
                    type="button"
                    disabled={disconnectingGithub}
                    onClick={handleDisconnectGithubOAuth}
                    className="inline-flex h-8 items-center rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                  >
                    {disconnectingGithub ? 'Revoking...' : 'Disconnect'}
                  </button>
                )}
              </div>
            </div>

            <form onSubmit={handleSyncGithubRepo} className="space-y-3.5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <div className="sm:col-span-6 space-y-1">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                    Repository
                  </label>
                  <input
                    type="text"
                    value={repoFullName}
                    onChange={(e) => setRepoFullName(e.target.value)}
                    className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 font-mono text-xs text-white outline-none focus:border-white/30"
                  />
                </div>

                <div className="sm:col-span-3 space-y-1">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                    Branch
                  </label>
                  <div className="relative">
                    <GitBranch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] pl-8 pr-2.5 font-mono text-xs text-white outline-none focus:border-white/30"
                    />
                  </div>
                </div>

                <div className="sm:col-span-3 space-y-1">
                  <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                    Tier
                  </label>
                  <select
                    value={githubAccessTier}
                    onChange={(e) =>
                      setGithubAccessTier(e.target.value as RbacRole)
                    }
                    className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-2.5 text-xs text-white outline-none focus:border-white/30"
                  >
                    <option value="Engineer">Engineer</option>
                    <option value="Manager">Manager</option>
                    {activeRole === 'Admin' && (
                      <option value="Admin">Admin</option>
                    )}
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={syncingGithub || !canManageConnectors}
                className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingGithub ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                {syncingGithub ? 'Syncing Repository...' : 'Sync Repository Docs'}
              </button>
            </form>
          </div>

          {/* Webhook Simulator */}
          <div className="border-t border-white/[0.06] pt-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-zinc-200">
                <Webhook className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                POST /api/webhooks/github
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-emerald-400">
                HMAC-SHA256
              </span>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                value={webhookBranchOption}
                onChange={(e) =>
                  setWebhookBranchOption(
                    e.target.value as
                      | 'refs/heads/main'
                      | 'refs/heads/feat/experimental'
                  )
                }
                aria-label="Webhook target ref"
                className="h-9 flex-1 rounded-lg border border-white/[0.1] bg-[#060608] px-3 font-mono text-xs text-zinc-200 outline-none focus:border-white/30"
              >
                <option value="refs/heads/main">refs/heads/main (Index)</option>
                <option value="refs/heads/feat/experimental">
                  refs/heads/feat/experimental (Skip)
                </option>
              </select>

              <button
                type="button"
                disabled={simulatingWebhook}
                onClick={handleSimulateGithubWebhook}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3.5 text-xs font-medium text-white hover:bg-white/[0.08] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                {simulatingWebhook ? 'Dispatching...' : 'Simulate Push'}
              </button>
            </div>
          </div>
        </div>

        {/* Google Workspace Connector */}
        <div className="obsidian-card lg:col-span-6 flex flex-col justify-between rounded-xl p-6 space-y-6">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/[0.1] bg-[#060608] text-white">
                  <FileText className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-sm font-semibold text-white">
                    Google Drive &amp; Docs
                  </h2>
                  <p className="text-xs text-zinc-500">
                    Read-only incremental OAuth &amp; Markdown indexing
                  </p>
                </div>
              </div>

              <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 font-mono text-[10px] text-zinc-300 whitespace-nowrap shrink-0">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    googleAccessToken ? 'bg-emerald-400' : 'bg-zinc-500'
                  }`}
                />
                {googleAccessToken ? 'Token Active' : 'Scopes Ready'}
              </span>
            </div>

            <div className="rounded-lg border border-white/[0.06] bg-[#060608] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-white">
                  Incremental Drive OAuth
                </p>
                <p className="font-mono text-[11px] text-zinc-500">
                  drive.readonly · documents.readonly
                </p>
              </div>

              <button
                type="button"
                onClick={handleGoogleWorkspaceAuth}
                className="inline-flex h-8 items-center gap-2 rounded-lg bg-white px-3 text-xs font-medium text-black transition-colors hover:bg-zinc-200 cursor-pointer"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  className="h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
                {googleAccessToken ? 'Refresh Access' : 'Connect Google Drive'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-zinc-400">
                Target RBAC Tier for Imported Docs
              </span>
              <select
                value={gdriveAccessTier}
                onChange={(e) =>
                  setGdriveAccessTier(e.target.value as RbacRole)
                }
                className="h-9 rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white outline-none focus:border-white/30"
              >
                <option value="Engineer">Engineer Tier</option>
                <option value="Manager">Manager Tier</option>
                {activeRole === 'Admin' && (
                  <option value="Admin">Admin Tier</option>
                )}
              </select>
            </div>

            {googleAccessToken && (
              <div className="rounded-lg border border-white/[0.06] bg-[#060608] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] text-emerald-400">
                    Drive Documents ({driveFiles.length})
                  </span>
                  <button
                    type="button"
                    onClick={fetchUserDriveFiles}
                    disabled={loadingDriveFiles}
                    className="text-[11px] text-zinc-400 hover:text-white cursor-pointer"
                  >
                    {loadingDriveFiles ? 'Loading...' : 'Refresh'}
                  </button>
                </div>

                {driveFiles.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    {loadingDriveFiles
                      ? 'Querying Google Drive API v3...'
                      : 'No supported Google Docs, Markdown, or text files found.'}
                  </p>
                ) : (
                  <div className="max-h-36 overflow-y-auto divide-y divide-white/[0.06]">
                    {driveFiles.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between gap-2 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-white">
                            {file.name}
                          </p>
                          <p className="font-mono text-[10px] text-zinc-500">
                            {file.id.slice(0, 14)}...
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={
                            importingDocId === file.id || !canManageConnectors
                          }
                          onClick={() => handleImportLiveDriveDoc(file)}
                          className="h-7 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 shrink-0 cursor-pointer"
                        >
                          {importingDocId === file.id ? 'Embedding...' : 'Import'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="rounded-lg border border-white/[0.06] bg-[#060608] p-4 space-y-1 text-xs">
              <p className="font-medium text-zinc-200">
                Server-Verified Import Policy
              </p>
              <p className="text-[11px] leading-relaxed text-zinc-500">
                Drive imports verify account identity, canonical document ID, and file ownership server-side directly against Google APIs before indexing. Client-supplied JSON bodies are rejected.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Sync Audit Table */}
      <div className="space-y-4">
        <div>
          <h2 className="font-display text-base font-semibold tracking-tight text-white">
            Sync &amp; Webhook Audit Log ({syncLogs.length})
          </h2>
          <p className="text-xs text-zinc-400">
            PostgreSQL history of repository syncs, push webhooks, and Google Docs imports.
          </p>
        </div>

        <div className="obsidian-card overflow-x-auto rounded-xl">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.06] bg-[#08080A] font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-3 font-medium">Connector</th>
                <th className="px-4 py-3 font-medium">Target</th>
                <th className="px-4 py-3 font-medium">Trigger</th>
                <th className="px-4 py-3 font-medium">Commit</th>
                <th className="px-4 py-3 text-right font-medium">Files</th>
                <th className="px-4 py-3 text-right font-medium">Chunks</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 text-right font-medium">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06] text-xs">
              {syncLogs.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-zinc-500">
                    No connector sync events recorded yet.
                  </td>
                </tr>
              ) : (
                syncLogs.map((log) => (
                  <tr
                    key={log.id}
                    className="transition-colors hover:bg-white/[0.03]"
                  >
                    <td className="px-4 py-3 font-medium text-white">
                      <span className="inline-flex items-center gap-1.5">
                        {log.provider === 'github' ? (
                          <FolderGit2 className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 text-sky-400" />
                        )}
                        {log.provider === 'github' ? 'GitHub' : 'Drive'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-zinc-200">
                        {log.target}{' '}
                        <span className="font-mono text-[11px] text-zinc-500">
                          ({log.branchOrFolder})
                        </span>
                      </div>
                      <div className="max-w-md truncate text-[11px] text-zinc-500">
                        {log.details}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-zinc-400">
                      {log.triggerType}
                    </td>
                    <td className="px-4 py-3 font-mono text-zinc-500">
                      {log.commitSha ? (
                        <span className="inline-flex items-center gap-1">
                          <GitCommit className="h-3 w-3" />
                          {log.commitSha}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-zinc-200 tabular-nums">
                      {log.filesProcessed}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-emerald-400 tabular-nums">
                      +{log.chunksUpserted}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-mono ${
                          log.status === 'Synced'
                            ? 'text-emerald-400'
                            : log.status === 'Skipped'
                              ? 'text-amber-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {log.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-zinc-500 tabular-nums">
                      {new Date(log.createdAt).toLocaleTimeString('en-US', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
