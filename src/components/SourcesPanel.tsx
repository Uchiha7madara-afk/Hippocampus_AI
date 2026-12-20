import React, { useCallback, useState } from 'react';
import {
  FileText,
  Globe,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { IndexedDocument, RbacRole } from '../types/app.ts';

interface SourcesPanelProps {
  documents: IndexedDocument[];
  loading: boolean;
  activeRole: RbacRole;
  onIngestDocument: (payload: {
    title: string;
    sourceType: 'file' | 'url' | 'slack';
    sourceUrl?: string;
    accessLevel?: RbacRole;
    content: string;
  }) => Promise<void>;
  onDeleteDocument: (id: number) => Promise<void>;
}

export function SourcesPanel({
  documents,
  loading,
  activeRole,
  onIngestDocument,
  onDeleteDocument,
}: SourcesPanelProps) {
  const [title, setTitle] = useState('');
  const [sourceType, setSourceType] = useState<'file' | 'url' | 'slack'>('file');
  const [accessLevel, setAccessLevel] = useState<RbacRole>('Engineer');
  const [sourceUrl, setSourceUrl] = useState('');
  const [content, setContent] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [filterType, setFilterType] = useState<
    'all' | 'file' | 'url' | 'slack' | 'github' | 'gdrive'
  >('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedDocId, setExpandedDocId] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const canIngest = activeRole === 'Admin' || activeRole === 'Manager';
  const canDelete = activeRole === 'Admin';

  const handleFileRead = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const inferredTitle = file.name.replace(/\.[^/.]+$/, '');
        if (!title.trim()) {
          setTitle(inferredTitle);
        }
        setSourceType('file');
        setSourceUrl('');
        setContent(text);
        setFeedback({
          type: 'success',
          text: `Loaded "${file.name}" (${text.length.toLocaleString()} chars). Click "Chunk & Index Document" to embed.`,
        });
      } catch {
        setFeedback({
          type: 'error',
          text: 'Could not read file text. Please upload a .md, .txt, or .html file.',
        });
      }
    },
    [title]
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) await handleFileRead(file);
    },
    [handleFileRead]
  );

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) await handleFileRead(file);
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canIngest) {
      setFeedback({
        type: 'error',
        text: 'RBAC Policy: Engineer role has read-only access. Manager or Admin required to ingest.',
      });
      return;
    }
    if (!title.trim() || !content.trim()) {
      setFeedback({
        type: 'error',
        text: 'Both Document Title and Content are required.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      await onIngestDocument({
        title: title.trim(),
        sourceType,
        sourceUrl: sourceUrl.trim() || undefined,
        accessLevel,
        content: content.trim(),
      });
      setTitle('');
      setSourceUrl('');
      setContent('');
      setFeedback({
        type: 'success',
        text: `Document indexed under [${accessLevel}] tier and persisted to PostgreSQL.`,
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to ingest document into knowledge base.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteClick = async (docId: number) => {
    setFeedback(null);
    try {
      await onDeleteDocument(docId);
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to delete document.',
      });
    }
  };

  const filteredDocs = documents.filter((doc) => {
    const matchesType = filterType === 'all' || doc.sourceType === filterType;
    const matchesSearch =
      !searchTerm.trim() ||
      doc.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      doc.contentPreview.toLowerCase().includes(searchTerm.toLowerCase());
    return matchesType && matchesSearch;
  });

  const formatSourceLabel = (type: string) => {
    if (type === 'github') return 'GitHub';
    if (type === 'gdrive') return 'Drive';
    if (type === 'url') return 'URL';
    if (type === 'slack') return 'Slack';
    return 'File';
  };

  const rbacBadgeClass = (tier: RbacRole) =>
    tier === 'Admin'
      ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
      : tier === 'Manager'
        ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400';

  return (
    <div className="space-y-6">
      {/* RBAC Clearance Bar */}
      <div className="obsidian-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-5 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-zinc-300">
          <Lock className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
          <span>Clearance:</span>
          <span className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${rbacBadgeClass(activeRole)}`}>
            {activeRole}
          </span>
          <span className="text-zinc-600" aria-hidden="true">·</span>
          <span className="text-zinc-400">
            {activeRole === 'Admin'
              ? 'Full visibility, ingestion & deletion enabled'
              : activeRole === 'Manager'
                ? 'Engineer + Manager tiers · Ingestion enabled'
                : 'Engineer tier only · Read-only access'}
          </span>
        </div>
      </div>

      {/* Ingestion Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="obsidian-card lg:col-span-5 flex flex-col justify-between rounded-xl p-6">
          <div className="space-y-1.5">
            <h2 className="font-display text-sm font-semibold text-white">
              Upload Runbook File
            </h2>
            <p className="text-xs leading-relaxed text-zinc-400">
              Drop Markdown, Plain Text, or HTML runbooks to populate the ingestion editor.
            </p>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragging(false);
            }}
            onDrop={handleDrop}
            className={`relative my-4 flex flex-col items-center justify-center rounded-xl border border-dashed px-6 py-10 text-center transition-colors ${
              isDragging
                ? 'border-emerald-400 bg-emerald-500/10'
                : 'border-white/[0.14] bg-[#060608] hover:border-white/[0.26]'
            }`}
          >
            <UploadCloud className="mb-3 h-7 w-7 text-zinc-400" aria-hidden="true" />
            <p className="text-xs font-medium text-white">
              Drop .md, .txt, or .html file here, or click to browse
            </p>
            <p className="mt-1 font-mono text-[11px] text-zinc-500">
              900-char segments · 140-char overlap
            </p>
            <input
              type="file"
              accept=".md,.markdown,.txt,.html,.json"
              onChange={handleFileInput}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </div>

          <p className="font-mono text-[11px] text-zinc-500">
            gemini-embedding-2 · PostgreSQL pgvector
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="obsidian-card lg:col-span-7 rounded-xl p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-white">
              Ingest New Knowledge Source
            </h2>
            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#060608] p-0.5">
              {(['file', 'url', 'slack'] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setSourceType(type)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    sourceType === type
                      ? 'bg-white text-black'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {type === 'file' ? 'File' : type === 'url' ? 'URL' : 'Slack'}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                Document Title
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. K8s Incident Rollback"
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
              />
            </div>
            <div className="space-y-1">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                Source Reference
              </label>
              <input
                type="text"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder={
                  sourceType === 'url'
                    ? 'https://docs.internal/k8s'
                    : sourceType === 'slack'
                      ? 'slack://#eng-incidents'
                      : 'docs://ops/k8s.md'
                }
                className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 font-mono text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
              />
            </div>
            <div className="sm:col-span-2 space-y-1">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                RBAC Classification Tier
              </label>
              <div className="inline-flex w-full sm:w-auto rounded-lg border border-white/[0.08] bg-[#060608] p-0.5">
                {(['Engineer', 'Manager', 'Admin'] as const).map((tier) => {
                  const disabledTier = tier === 'Admin' && activeRole !== 'Admin';
                  return (
                    <button
                      key={tier}
                      type="button"
                      disabled={disabledTier}
                      onClick={() => setAccessLevel(tier)}
                      className={`flex-1 sm:flex-none rounded-md px-3.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
                        accessLevel === tier
                          ? 'bg-white/[0.12] text-white'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {tier}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
              Documentation Content
            </label>
            <textarea
              rows={5}
              required
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Paste engineering onboarding steps, CLI commands, or runbooks..."
              className="w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 py-2 font-mono text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            {feedback ? (
              <p
                className={`text-xs ${
                  feedback.type === 'success' ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {feedback.text}
              </p>
            ) : (
              <span className="text-xs text-zinc-500">
                {canIngest
                  ? 'Chunks are immediately searchable within their authorized tier.'
                  : 'Read-only mode active for Engineer role.'}
              </span>
            )}

            <button
              type="submit"
              disabled={submitting || !canIngest}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {submitting ? 'Indexing...' : 'Chunk & Index Document'}
            </button>
          </div>
        </form>
      </div>

      {/* High-Density Knowledge Base Table */}
      <div className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold tracking-tight text-white">
              Authorized Knowledge Base ({filteredDocs.length})
            </h2>
            <p className="text-xs text-zinc-400">
              Click any row to inspect indexed excerpt and tier classification.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search docs..."
                className="h-8 rounded-lg border border-white/[0.08] bg-[#0C0C0F] pl-8 pr-3 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/25"
              />
            </div>

            <div className="inline-flex flex-wrap rounded-lg border border-white/[0.08] bg-[#0C0C0F] p-0.5">
              {(['all', 'github', 'gdrive', 'file', 'url', 'slack'] as const).map(
                (tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilterType(tab)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filterType === tab
                        ? 'bg-white/[0.1] text-white'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {tab === 'all'
                      ? 'All'
                      : tab === 'github'
                        ? 'GitHub'
                        : tab === 'gdrive'
                          ? 'Drive'
                          : tab === 'file'
                            ? 'Files'
                            : tab === 'url'
                              ? 'URLs'
                              : 'Slack'}
                  </button>
                )
              )}
            </div>
          </div>
        </div>

        <div className="obsidian-card overflow-x-auto rounded-xl">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead>
              <tr className="border-b border-white/[0.06] bg-[#08080A] font-mono text-[11px] uppercase tracking-wider text-zinc-500">
                <th className="px-4 py-3 font-medium">Document</th>
                <th className="px-4 py-3 font-medium">Source</th>
                <th className="px-4 py-3 font-medium">RBAC Tier</th>
                <th className="px-4 py-3 text-right font-medium">Chunks</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 text-right font-medium">Indexed</th>
                <th className="px-4 py-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {loading && documents.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-zinc-500">
                    Loading indexed documents from PostgreSQL...
                  </td>
                </tr>
              ) : filteredDocs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-zinc-500">
                    No matching knowledge sources for {activeRole} clearance.
                  </td>
                </tr>
              ) : (
                filteredDocs.map((doc) => {
                  const isExpanded = expandedDocId === doc.id;
                  const tier = doc.accessLevel || 'Engineer';
                  return (
                    <React.Fragment key={doc.id}>
                      <tr
                        onClick={() => setExpandedDocId(isExpanded ? null : doc.id)}
                        className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                      >
                        <td className="px-4 py-3 font-medium text-zinc-100">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {doc.sourceType === 'url' ? (
                              <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                            ) : doc.sourceType === 'slack' ? (
                              <MessageSquare className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                            ) : (
                              <FileText className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                            )}
                            <span className="truncate max-w-[260px]">{doc.title}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-zinc-400">
                          {formatSourceLabel(doc.sourceType)}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 font-mono text-[11px] ${rbacBadgeClass(tier)}`}>
                            {tier}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-zinc-200 tabular-nums">
                          {doc.chunkCount}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-emerald-400">
                          {doc.status}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-zinc-500 tabular-nums">
                          {new Date(doc.createdAt).toLocaleDateString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            year: 'numeric',
                          })}
                        </td>
                        <td
                          className="px-4 py-3 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={!canDelete}
                            title={
                              canDelete
                                ? 'Remove document'
                                : 'Only Admin role can delete indexed documents'
                            }
                            onClick={() => handleDeleteClick(doc.id)}
                            aria-label={`Delete ${doc.title}`}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-500 transition-colors hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Remove</span>
                          </button>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-[#060608]">
                          <td colSpan={7} className="px-6 py-4 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
                              <span>
                                Source: {doc.sourceUrl || 'Internal Upload'} · Tier: {tier}
                              </span>
                              <span>{doc.chunkCount} chunk(s) stored</span>
                            </div>
                            <pre className="whitespace-pre-wrap rounded-lg border border-white/[0.06] bg-[#0C0C0F] p-3 font-mono text-xs text-zinc-300">
                              {doc.contentPreview}
                              {doc.contentPreview.length >= 240 ? '...' : ''}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
