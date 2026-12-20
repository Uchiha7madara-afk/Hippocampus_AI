import React, { useEffect, useRef, useState } from 'react';
import { SafeMarkdown } from './SafeMarkdown';
import {
  BookOpen,
  Bot,
  ChevronDown,
  RotateCcw,
  Send,
  ShieldAlert,
  User,
  Wrench,
} from 'lucide-react';
import {
  AgentToolInvocation,
  HybridSearchMode,
  PendingToolConfirmation,
  RbacRole,
  RetrievedChunkPreview,
} from '../types/app.ts';

interface PlaygroundMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  confidence?: number;
  latencyMs?: number;
  cacheHit?: boolean;
  totalTokens?: number;
  searchMode?: HybridSearchMode;
  toolCalls?: AgentToolInvocation[];
  pendingConfirmations?: PendingToolConfirmation[];
  chunks?: RetrievedChunkPreview[];
  timestamp: string;
}

interface PlaygroundPanelProps {
  initialQuery?: string | null;
  activeRole?: RbacRole;
  onClearInitialQuery?: () => void;
  onSendQuery: (
    query: string,
    bypassCache?: boolean,
    searchMode?: HybridSearchMode
  ) => Promise<{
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
  }>;
  onConfirmTool?: (
    confirmation: PendingToolConfirmation
  ) => Promise<AgentToolInvocation>;
}

const STARTER_PROMPTS: { label: string; prompt: string; tag: string }[] = [
  {
    label: 'Exact Error Code',
    prompt:
      'How do I fix ERR_SAML_SIGNATURE_SKEW during SAML 2.0 SSO setup?',
    tag: 'BM25 + RRF',
  },
  {
    label: 'Onboarding Guide',
    prompt:
      'How do I set up my local dev environment on macOS with PostgreSQL 16 and pgvector?',
    tag: 'Runbook Retrieval',
  },
  {
    label: 'Out-of-Domain Gate',
    prompt: "What is Friday's cafeteria lunch menu?",
    tag: 'τ = 0.26 Gate',
  },
];

const SEARCH_MODES: {
  id: HybridSearchMode;
  label: string;
  shortDesc: string;
}[] = [
  {
    id: 'hybrid_rrf',
    label: 'Hybrid RRF',
    shortDesc: 'Reciprocal Rank Fusion (k=60) + Error Code Boost',
  },
  {
    id: 'vector_only',
    label: 'Dense Vector',
    shortDesc: 'Pure cosine similarity (gemini-embedding-2)',
  },
  {
    id: 'bm25_lexical',
    label: 'BM25 Lexical',
    shortDesc: 'Okapi BM25 (k₁=1.5, b=0.75) exact token matching',
  },
];

export function PlaygroundPanel({
  initialQuery,
  activeRole = 'Engineer',
  onClearInitialQuery,
  onSendQuery,
  onConfirmTool,
}: PlaygroundPanelProps) {
  const [messages, setMessages] = useState<PlaygroundMessage[]>([
    {
      id: 'initial-greeting',
      role: 'assistant',
      content:
        "Welcome to the **Hippocampus RAG Workbench**. Retrieval runs **Hybrid Weighted RRF** (`pgvector` + Okapi `BM25`) with pre-retrieval RBAC gating and a calibrated **τ = 0.26 abstention gate**.\n\nSelect a starter prompt below or query any error code (`ERR_SAML_SIGNATURE_SKEW`), Jira ticket (`ENG-1042`), or GitHub PR (`PR #418`).",
      sources: ['Engineering Onboarding & SSO Setup Guide'],
      confidence: 99,
      latencyMs: 11,
      cacheHit: true,
      totalTokens: 0,
      searchMode: 'hybrid_rrf',
      toolCalls: [],
      pendingConfirmations: [],
      chunks: [],
      timestamp: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    },
  ]);
  const [input, setInput] = useState('');
  const [bypassCache, setBypassCache] = useState(false);
  const [searchMode, setSearchMode] = useState<HybridSearchMode>('hybrid_rrf');
  const [loading, setLoading] = useState(false);
  const [confirmingToken, setConfirmingToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openChunksId, setOpenChunksId] = useState<string | null>(null);
  const [openToolsId, setOpenToolsId] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (messages.length > 1 || loading) {
      scrollContainerRef.current?.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [messages, loading]);

  const submitQuestion = async (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed || loading) return;

    setError(null);
    const userMsg: PlaygroundMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: trimmed,
      timestamp: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const res = await onSendQuery(trimmed, bypassCache, searchMode);
      const msgId = `assistant-${Date.now()}`;
      const assistantMsg: PlaygroundMessage = {
        id: msgId,
        role: 'assistant',
        content: res.answer,
        sources: res.sources,
        confidence: res.confidence,
        latencyMs: res.latencyMs,
        cacheHit: res.cacheHit,
        totalTokens: res.totalTokens,
        searchMode: res.searchMode || searchMode,
        toolCalls: res.toolCalls || [],
        pendingConfirmations: res.pendingConfirmations || [],
        chunks: res.chunks,
        timestamp: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
      setMessages((prev) => [...prev, assistantMsg]);
      if (res.toolCalls && res.toolCalls.length > 0) {
        setOpenToolsId(msgId);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to retrieve RAG answer from knowledge base.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleApproveToolConfirmation = async (
    msgId: string,
    confirmation: PendingToolConfirmation
  ) => {
    if (!onConfirmTool || confirmingToken) return;
    setError(null);
    setConfirmingToken(confirmation.confirmationToken);
    try {
      const invocation = await onConfirmTool(confirmation);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                toolCalls: [...(m.toolCalls || []), invocation],
                pendingConfirmations: (m.pendingConfirmations || []).filter(
                  (c) => c.confirmationToken !== confirmation.confirmationToken
                ),
              }
            : m
        )
      );
      setOpenToolsId(msgId);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Tool confirmation failed or expired.'
      );
    } finally {
      setConfirmingToken(null);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitQuestion(input);
  };

  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      const q = initialQuery.trim();
      onClearInitialQuery?.();
      submitQuestion(q);
    }
  }, [initialQuery]);

  const formatSearchModeLabel = (mode?: HybridSearchMode) => {
    if (mode === 'vector_only') return 'Dense Vector';
    if (mode === 'bm25_lexical') return 'BM25 Lexical';
    return 'Hybrid RRF';
  };

  const isAbstentionResponse = (msg: PlaygroundMessage) => {
    if (msg.role !== 'assistant' || msg.id === 'initial-greeting') return false;
    const noTools = (msg.toolCalls?.length ?? 0) === 0;
    const noConfirmations = (msg.pendingConfirmations?.length ?? 0) === 0;
    const noSources = (msg.sources?.length ?? 0) === 0;
    const lowConfidence = typeof msg.confidence === 'number' && msg.confidence <= 26;
    return noTools && noConfirmations && (lowConfidence || noSources);
  };

  return (
    <div className="obsidian-card flex h-[calc(100vh-9.5rem)] min-h-[620px] flex-col overflow-hidden rounded-2xl">
      {/* Workbench Header */}
      <div className="flex flex-col gap-3 border-b border-white/[0.06] bg-[#08080A] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="tablist"
            aria-label="Retrieval search mode"
            className="inline-flex rounded-lg border border-white/[0.08] bg-[#050507] p-0.5"
          >
            {SEARCH_MODES.map((m) => {
              const active = searchMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSearchMode(m.id)}
                  title={m.shortDesc}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white/[0.1] text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
          <span className="hidden xl:inline font-mono text-[11px] text-zinc-500">
            α = 0.65 · k = 60 · τ = 0.26
          </span>
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-zinc-400 cursor-pointer hover:text-zinc-200">
            <input
              type="checkbox"
              checked={bypassCache}
              onChange={(e) => setBypassCache(e.target.checked)}
              className="rounded border-white/[0.2] bg-[#050507] accent-emerald-500"
            />
            <span className="whitespace-nowrap">Bypass cache</span>
          </label>
          <button
            type="button"
            onClick={() => setMessages(messages.slice(0, 1))}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-zinc-300 transition-colors hover:border-white/[0.16] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Reset
          </button>
        </div>
      </div>

      {/* Transcript Stream */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto px-5 py-6 space-y-6 bg-[#060608]"
      >
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const showChunks = openChunksId === msg.id;
          const showTools = openToolsId === msg.id;
          const toolCount = msg.toolCalls?.length ?? 0;
          const abstained = isAbstentionResponse(msg);

          return (
            <div
              key={msg.id}
              className={`mx-auto flex max-w-4xl items-start gap-3.5 ${
                isUser ? 'flex-row-reverse' : ''
              }`}
            >
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                  isUser
                    ? 'border-white/[0.12] bg-white/[0.06] text-zinc-200'
                    : abstained
                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-400'
                      : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
                }`}
              >
                {isUser ? (
                  <User className="h-4 w-4" aria-hidden="true" />
                ) : abstained ? (
                  <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Bot className="h-4 w-4" aria-hidden="true" />
                )}
              </div>

              <div className={`min-w-0 max-w-[85%] space-y-2.5 ${isUser ? 'items-end flex flex-col' : 'flex-1'}`}>
                {isUser ? (
                  <div className="rounded-xl bg-white px-4 py-2.5 text-sm font-medium text-black">
                    {msg.content}
                  </div>
                ) : abstained ? (
                  /* High-Craft Abstention Refusal Card (τ = 0.26) */
                  <div className="rounded-xl border border-amber-500/30 bg-[#0F0C08] p-4 sm:p-5 space-y-3 shadow-[inset_0_1px_0_rgba(245,158,11,0.12)]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/15 pb-2.5">
                      <span className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-amber-300">
                        <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                        Abstained · τ = 0.26 Confidence Gate
                      </span>
                      <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-amber-300">
                        {msg.confidence ?? 0}% match · 0 cited
                      </span>
                    </div>
                    <div className="prose prose-invert prose-xs max-w-none text-sm leading-relaxed text-zinc-200">
                      <SafeMarkdown>{msg.content}</SafeMarkdown>
                    </div>
                    <p className="font-mono text-[11px] text-zinc-400">
                      Out-of-domain or low-evidence query refused to prevent hallucinated runbook guidance.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-xl border border-white/[0.08] bg-[#0C0C0F] px-5 py-4 text-sm leading-relaxed text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                    <div className="prose prose-invert prose-sm max-w-none space-y-2">
                      <SafeMarkdown>{msg.content}</SafeMarkdown>
                    </div>

                    {/* Structured Citation Chips */}
                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
                        {msg.sources.map((src) => (
                          <span
                            key={src}
                            className="inline-flex items-center gap-2 rounded-full border border-white/[0.09] bg-white/[0.03] px-3 py-1 text-[11px] text-zinc-200"
                          >
                            <BookOpen className="h-3 w-3 text-emerald-400 shrink-0" aria-hidden="true" />
                            <span className="max-w-[220px] truncate font-medium">
                              {src}
                            </span>
                            {typeof msg.confidence === 'number' && (
                              <span className="font-mono tabular-nums text-emerald-400">
                                {(msg.confidence / 100).toFixed(2)}
                              </span>
                            )}
                            <span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                              {activeRole}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Metadata & Inspectors */}
                {!isUser && (
                  <div className="space-y-2 pl-0.5">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-zinc-500">
                      <span className="text-zinc-300">
                        {formatSearchModeLabel(msg.searchMode)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={msg.cacheHit ? 'text-emerald-400' : 'text-zinc-400'}>
                        {msg.cacheHit
                          ? 'Cache hit · 0 tok'
                          : `${msg.totalTokens ?? 0} tok`}
                      </span>
                      {typeof msg.latencyMs === 'number' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{msg.latencyMs}ms</span>
                        </>
                      )}
                      {toolCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => setOpenToolsId(showTools ? null : msg.id)}
                            className="inline-flex items-center gap-1 text-amber-300 hover:underline cursor-pointer"
                          >
                            <Wrench className="h-3 w-3" aria-hidden="true" />
                            <span>
                              {toolCount} tool{toolCount > 1 ? 's' : ''}
                            </span>
                            <ChevronDown
                              className={`h-3 w-3 transition-transform ${showTools ? 'rotate-180' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                        </>
                      )}
                      {msg.chunks && msg.chunks.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            onClick={() => setOpenChunksId(showChunks ? null : msg.id)}
                            className="inline-flex items-center gap-1 text-emerald-400 hover:underline cursor-pointer"
                          >
                            <span>Inspect {msg.chunks.length} chunks</span>
                            <ChevronDown
                              className={`h-3 w-3 transition-transform ${showChunks ? 'rotate-180' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                        </>
                      )}
                    </div>

                    {/* Pending Human-in-the-Loop Confirmations */}
                    {msg.pendingConfirmations && msg.pendingConfirmations.length > 0 && (
                      <div className="space-y-2">
                        {msg.pendingConfirmations.map((conf) => (
                          <div
                            key={conf.confirmationToken}
                            className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs space-y-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-amber-300">
                                Confirmation Required: {conf.toolName}
                              </span>
                              <span className="font-mono text-[10px] text-zinc-400">
                                Requires {conf.requiredRole}+ · Single-Use
                              </span>
                            </div>
                            <p className="text-zinc-200">{conf.summary}</p>
                            <pre className="overflow-x-auto rounded-lg border border-white/[0.06] bg-[#060608] p-2.5 font-mono text-[10px] text-zinc-300">
                              {JSON.stringify(conf.args, null, 2)}
                            </pre>
                            {onConfirmTool && (
                              <button
                                type="button"
                                disabled={confirmingToken === conf.confirmationToken}
                                onClick={() => handleApproveToolConfirmation(msg.id, conf)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-black transition-colors hover:bg-amber-300 disabled:opacity-50 cursor-pointer"
                              >
                                {confirmingToken === conf.confirmationToken
                                  ? 'Executing...'
                                  : 'Approve & Execute Tool'}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Expandable Tool Calls */}
                    {showTools && msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="rounded-xl border border-amber-500/25 bg-[#0A0A0D] p-3.5 space-y-2.5">
                        <p className="font-mono text-[11px] uppercase tracking-wider text-amber-300">
                          Structured Tool Calls Executed
                        </p>
                        {msg.toolCalls.map((tc, idx) => (
                          <div
                            key={`${tc.toolName}-${idx}`}
                            className="border-t border-white/[0.06] pt-2 first:border-t-0 first:pt-0 text-[11px] space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-300">
                              <span className="min-w-0 break-all font-mono font-semibold text-white">
                                {idx + 1}. {tc.toolName}({JSON.stringify(tc.args)})
                              </span>
                              <span className="font-mono text-emerald-400 tabular-nums whitespace-nowrap shrink-0">
                                EXECUTED · {tc.durationMs}ms
                              </span>
                            </div>
                            <pre className="mt-1 overflow-x-auto rounded-lg border border-white/[0.06] bg-[#060608] p-2 font-mono text-[10px] text-zinc-300">
                              {JSON.stringify(tc.result, null, 2)}
                            </pre>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Expandable RRF Chunks Breakdown */}
                    {showChunks && msg.chunks && (
                      <div className="rounded-xl border border-white/[0.08] bg-[#0A0A0D] p-3.5 space-y-2.5">
                        <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                          Retrieval Breakdown · {formatSearchModeLabel(msg.searchMode)}
                        </p>
                        {msg.chunks.map((c, idx) => (
                          <div
                            key={`${c.documentTitle}-${idx}`}
                            className="border-t border-white/[0.06] pt-2 first:border-t-0 first:pt-0 text-[11px] space-y-1"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
                              <span className="font-medium text-white">
                                {idx + 1}. {c.documentTitle}
                              </span>
                              <span className="font-mono text-emerald-400 tabular-nums">
                                RRF {c.similarity}% · Vec {c.vectorScore ?? c.similarity}% · BM25 {c.bm25Score ?? 0}%
                              </span>
                            </div>
                            {c.matchedTerms && c.matchedTerms.length > 0 && (
                              <p className="font-mono text-[10px] text-zinc-500">
                                Lexical hits:{' '}
                                <span className="text-zinc-200">
                                  {c.matchedTerms.join(', ')}
                                </span>
                              </p>
                            )}
                            <p className="font-mono text-zinc-400 line-clamp-2">
                              {c.excerpt}...
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {loading && (
          <div className="mx-auto flex max-w-4xl items-center gap-3 text-xs text-zinc-400">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/25 bg-emerald-500/10 text-emerald-400">
              <Bot className="h-4 w-4" aria-hidden="true" />
            </div>
            <span className="font-mono">
              Running {formatSearchModeLabel(searchMode)} retrieval &amp; RBAC filter...
            </span>
          </div>
        )}

        {error && (
          <div className="mx-auto max-w-4xl rounded-xl border border-rose-500/30 bg-rose-500/10 p-3.5 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>

      {/* Starter Prompt Pills + Obsidian Prompt Bar */}
      <div className="border-t border-white/[0.06] bg-[#08080A] px-5 py-4 space-y-3">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-2">
          {STARTER_PROMPTS.map((item) => (
            <button
              key={item.prompt}
              type="button"
              disabled={loading}
              onClick={() => submitQuestion(item.prompt)}
              title={item.prompt}
              className="inline-flex items-center gap-2 rounded-full border border-white/[0.09] bg-white/[0.03] px-3.5 py-1.5 text-xs text-zinc-200 transition-colors hover:border-white/[0.2] hover:bg-white/[0.08] disabled:opacity-50 whitespace-nowrap cursor-pointer"
            >
              <span className="font-medium">{item.label}</span>
              <span className="font-mono text-[10px] text-zinc-400">
                {item.tag}
              </span>
            </button>
          ))}
        </div>

        <form
          onSubmit={handleFormSubmit}
          className="mx-auto flex max-w-4xl items-center gap-2.5 rounded-xl border border-white/[0.1] bg-[#050507] p-1.5 pl-4 transition-colors focus-within:border-white/25"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={loading}
            placeholder="Ask about error codes (ERR_SAML_SIGNATURE_SKEW), Jira tickets (ENG-1042), PR #418, or runbooks..."
            className="flex-1 bg-transparent text-sm text-white placeholder:text-zinc-500 outline-none"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Ask Mentor
          </button>
        </form>
      </div>
    </div>
  );
}
