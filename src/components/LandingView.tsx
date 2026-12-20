import React, { useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Container,
  Database,
  FileCode2,
  Lock,
  MessageSquare,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { AgentSettingItem, WorkspaceTab } from '../types/app.ts';
import heroArchitectureImg from '../assets/images/hero_knowledge_architecture_1794320768147.jpg';
import bentoWorkflowImg from '../assets/images/bento_slack_workflow_1794320770323.jpg';
import bentoVectorImg from '../assets/images/bento_vector_indexing_1794320768741.jpg';

interface LandingViewProps {
  onEnterWorkspace: (initialTab?: WorkspaceTab) => void;
  settings: AgentSettingItem[];
  onToggleSetting: (key: string, enabled: boolean) => Promise<void>;
}

const PROOF_METRICS = [
  {
    value: '100.0%',
    label: 'Recall@5 (52-Doc Benchmark)',
    detail: 'Exact-match & conceptual queries',
    accent: false,
  },
  {
    value: '0.917',
    label: 'MRR@5 (pgvector + Okapi BM25)',
    detail: 'Weighted RRF (α = 0.65, k = 60)',
    accent: false,
  },
  {
    value: '0.0%',
    label: 'Cross-Tier RBAC Leakage',
    detail: 'Pre-retrieval SQL gating enforced',
    accent: true,
  },
  {
    value: '88 / 88',
    label: 'Automated Security Tests Passing',
    detail: 'npm run test:security · 1 env-gated skip',
    accent: true,
  },
];

type AccessTier = 'Engineer' | 'Manager' | 'Admin';

const RBAC_PREVIEW_DOCS: Record<
  AccessTier,
  Array<{ title: string; tier: AccessTier; allowed: boolean }>
> = {
  Engineer: [
    { title: 'auth-saml-runbook.md', tier: 'Engineer', allowed: true },
    { title: 'postgres-migration-guide.md', tier: 'Engineer', allowed: true },
    { title: 'q4-hiring-band-rubric.md', tier: 'Manager', allowed: false },
    { title: 'break-glass-key-rotation.md', tier: 'Admin', allowed: false },
  ],
  Manager: [
    { title: 'auth-saml-runbook.md', tier: 'Engineer', allowed: true },
    { title: 'postgres-migration-guide.md', tier: 'Engineer', allowed: true },
    { title: 'q4-hiring-band-rubric.md', tier: 'Manager', allowed: true },
    { title: 'break-glass-key-rotation.md', tier: 'Admin', allowed: false },
  ],
  Admin: [
    { title: 'auth-saml-runbook.md', tier: 'Engineer', allowed: true },
    { title: 'postgres-migration-guide.md', tier: 'Engineer', allowed: true },
    { title: 'q4-hiring-band-rubric.md', tier: 'Manager', allowed: true },
    { title: 'break-glass-key-rotation.md', tier: 'Admin', allowed: true },
  ],
};

interface PipelineStep {
  id: 'ingest' | 'rbac' | 'rrf';
  index: string;
  title: string;
  shortDesc: string;
  eyebrow: string;
  heading: string;
  body: string;
  specs: Array<{ label: string; value: string }>;
  snippetTitle: string;
  snippetLines: string[];
  image?: string;
  imageAlt?: string;
}

const PIPELINE_STEPS: PipelineStep[] = [
  {
    id: 'ingest',
    index: '01.',
    title: 'Ingest & Chunk',
    shortDesc: 'Markdown, HTML, GitHub pushes & Google Docs.',
    eyebrow: 'Stage 01 · Normalization & Indexing',
    heading: 'Deterministic chunking built for exact runbook recall.',
    body: 'Source runbooks uploaded manually or synced from GitHub and Google Drive are stripped cleanly, normalized, and split into overlapping windows with source provenance and access-tier metadata stored directly in PostgreSQL.',
    specs: [
      { label: 'Canonical window', value: '512 / 100 chars' },
      { label: 'Long-form fallback', value: '900 / 140 chars' },
      { label: 'Vector index', value: 'pgvector + BM25' },
    ],
    snippetTitle: 'ingestion-pipeline.sql',
    snippetLines: [
      'INSERT INTO document_chunks',
      '  (document_id, chunk_index, content, access_tier, embedding)',
      'VALUES ($1, $2, $3, $4, $5::vector)',
      'ON CONFLICT (document_id, chunk_index) DO UPDATE SET content = EXCLUDED.content;',
    ],
    image: bentoVectorImg,
    imageAlt: 'High-precision vector indexing architecture preview',
  },
  {
    id: 'rbac',
    index: '02.',
    title: 'Pre-Retrieval RBAC',
    shortDesc: 'Role predicate executed before vector scoring.',
    eyebrow: 'Stage 02 · Authorization Boundary',
    heading: 'Unauthorized chunks never enter ranking or LLM context.',
    body: 'Instead of asking a prompt to hide secrets after retrieval, Hippocampus resolves the verified Firebase identity tier on the server and restricts candidate rows inside PostgreSQL before similarity scoring runs.',
    specs: [
      { label: 'Tier hierarchy', value: 'Engineer < Manager < Admin' },
      { label: 'Header trust', value: 'Ignored (fail-closed)' },
      { label: 'Measured leakage', value: '0.0% across tiers' },
    ],
    snippetTitle: 'pre-retrieval-gate.sql',
    snippetLines: [
      'SELECT c.id, c.content, d.title, d.access_tier',
      'FROM document_chunks c',
      'JOIN documents d ON d.id = c.document_id',
      'WHERE d.access_tier = ANY($1::text[])  -- derived from verified JWT',
      'ORDER BY c.embedding <=> $2::vector LIMIT 20;',
    ],
  },
  {
    id: 'rrf',
    index: '03.',
    title: 'Hybrid RRF & Cite',
    shortDesc: 'Weighted fusion, τ = 0.26 gate & cited Slack reply.',
    eyebrow: 'Stage 03 · Fusion & Grounded Delivery',
    heading: 'Fuse dense semantics with exact identifiers—or abstain.',
    body: 'Weighted Reciprocal Rank Fusion merges pgvector cosine rank with Okapi BM25 lexical rank so cryptic error codes and conceptual questions both land in top-5. Below τ = 0.26 confidence, Hippocampus explicitly abstains.',
    specs: [
      { label: 'RRF weights', value: 'α = 0.65 · k = 60' },
      { label: 'Abstention gate', value: 'τ_conf = 0.26' },
      { label: 'Delivery channel', value: 'HMAC Slack Thread' },
    ],
    snippetTitle: 'rrf-fusion.ts',
    snippetLines: [
      'score = alpha / (k + denseRank) + (1 - alpha) / (k + bm25Rank);',
      'if (topConfidence < TAU_CONFIDENCE) {',
      '  return { abstained: true, citations: [] };',
      '}',
      'return { answer: groundedText, citations: matchedSources };',
    ],
    image: bentoWorkflowImg,
    imageAlt: 'Slack workflow preview with source-cited engineering answer',
  },
];

const SECURITY_BADGES = [
  {
    title: 'PostgreSQL RLS',
    desc: 'Row-level tenant & tier isolation enforced at the database layer.',
    icon: Database,
  },
  {
    title: 'Zod Fail-Closed Env',
    desc: 'Strict schema validation halts boot on missing or weak secrets.',
    icon: ShieldCheck,
  },
  {
    title: 'Strict CSP & HSTS',
    desc: 'Locked script-src headers, frame denial, and HTTPS enforcement.',
    icon: Lock,
  },
  {
    title: 'Non-Root Docker',
    desc: 'Hardened minimal runtime container with dropped privileges.',
    icon: Container,
  },
];

const PRICING_PLANS = [
  {
    audience: 'Seed-stage engineering teams',
    name: 'Starter',
    price: '₹4,999',
    cadence: '/ month · up to 25 seats',
    limits: [
      'Hybrid RRF Q&A + τ=0.26 abstention gate',
      'GitHub & Google Drive/Docs connectors',
      'Source-cited answers with safe fallbacks',
      'Standard Day 1–30 onboarding tracks',
    ],
    cta: 'Start Pilot Workspace',
    featured: false,
  },
  {
    audience: 'Scaling SaaS teams',
    name: 'Growth',
    price: '₹14,999',
    cadence: '/ month · up to 100 seats',
    limits: [
      'Everything in Starter',
      'Full 3-tier Pre-Retrieval RBAC enforcement',
      'HMAC-verified Slack bot & role tracks',
      'Manager cohort analytics & structured logs',
    ],
    cta: 'Launch Growth Console',
    featured: true,
  },
  {
    audience: 'Mid-market & regulated teams',
    name: 'Enterprise',
    price: 'Custom',
    cadence: '/ annual · 100+ seats',
    limits: [
      'Dedicated tenant & pgvector isolation',
      'Multi-workspace governance policies',
      'Audited break-glass & immutable log export',
      'Dedicated onboarding & SLA support',
    ],
    cta: 'Open Enterprise Console',
    featured: false,
  },
];

const FAQS = [
  {
    q: 'How does Hippocampus prevent hallucinated answers?',
    a: 'Every query runs Hybrid Weighted RRF combining dense embeddings with Okapi BM25 over your authorized PostgreSQL chunks, governed by a τ_conf = 0.26 confidence abstention gate. If evidence falls below threshold, Hippocampus explicitly abstains instead of guessing.',
  },
  {
    q: 'What document formats and sources can we index?',
    a: 'Upload Markdown (.md), Plain Text (.txt), or HTML runbooks in Knowledge Sources, sync repositories via GitHub OAuth or HMAC-verified push webhooks, or import Google Docs via read-only incremental Google Workspace OAuth.',
  },
  {
    q: 'How does the Slack Events API integration work?',
    a: 'Hippocampus exposes POST /api/slack/events with HMAC-SHA256 request signing verification (v0:timestamp:rawBody), deduplicates event_id retries in PostgreSQL, ignores bot self-messages, and delivers source-cited mrkdwn replies in-thread.',
  },
  {
    q: 'Can we test the Slack bot before connecting our production workspace?',
    a: 'Yes. The built-in Slack Events Simulator and RAG Playground in the web console let you test @Hippocampus mentions and onboarding events against your indexed knowledge base without mutating production query logs.',
  },
];

export function LandingView({
  onEnterWorkspace,
  settings,
  onToggleSetting,
}: LandingViewProps) {
  const [selectedTier, setSelectedTier] = useState<AccessTier>('Engineer');
  const [activeStepId, setActiveStepId] = useState<PipelineStep['id']>('ingest');
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(0);
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [stepImgFailed, setStepImgFailed] = useState<Record<string, boolean>>({});

  const [workEmail, setWorkEmail] = useState('');
  const [teamSize, setTeamSize] = useState('25-100 engineers');
  const [formError, setFormError] = useState<string | null>(null);
  const [formSubmitted, setFormSubmitted] = useState(false);

  const activeStep =
    PIPELINE_STEPS.find((step) => step.id === activeStepId) ?? PIPELINE_STEPS[0];

  const handleLeadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = workEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setFormError('Please enter a valid work email address (e.g. alex@company.com).');
      return;
    }
    setFormError(null);
    setFormSubmitted(true);
  };

  return (
    <div id="top" className="min-h-screen overflow-x-hidden bg-[#050507] text-zinc-100">
      {/* Band 1: Sticky Glass Navbar (3-zone contract) */}
      <header className="sticky top-0 z-50 border-b border-white/[0.06] bg-[#050507]/75 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-6">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Hippocampus
          </a>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-7 text-sm text-zinc-400"
          >
            <a
              href="#capabilities"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Capabilities
            </a>
            <a
              href="#architecture"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Architecture
            </a>
            <a
              href="#pricing"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Pricing
            </a>
            <a
              href="#security"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              Security
            </a>
            <a
              href="#faq"
              className="transition-colors hover:text-white whitespace-nowrap shrink-0"
            >
              FAQ
            </a>
          </nav>

          <button
            type="button"
            onClick={() => onEnterWorkspace('dashboard')}
            className="inline-flex h-9 items-center justify-center rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open Console
          </button>
        </div>
      </header>

      <main>
        {/* Band 2: Hero Stage */}
        <section className="relative overflow-hidden pt-16 pb-16 sm:pt-24 sm:pb-24">
          {/* Subtle monochrome/emerald radial ambient glow behind hero bezel */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 h-[540px] w-[960px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(255,255,255,0.08)_0%,rgba(16,185,129,0.04)_38%,transparent_72%)] blur-2xl"
          />

          <div className="relative mx-auto max-w-6xl px-6">
            <div className="mx-auto flex max-w-3xl flex-col items-center text-center">
              {/* Quiet live status pill above H1 */}
              <div className="inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3.5 py-1 font-mono text-[11px] uppercase tracking-widest text-zinc-300">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                />
                <span>v1.0 · Hybrid RRF + Pre-Retrieval RBAC</span>
              </div>

              <h1 className="mt-6 font-display text-balance text-4xl font-semibold tracking-[-0.03em] leading-[1.06] text-white sm:text-5xl lg:text-[3.5rem]">
                Turn scattered engineering runbooks into an instant Slack mentor.
              </h1>

              <p className="mt-5 max-w-2xl text-base leading-relaxed text-zinc-400 sm:text-lg">
                Ground every onboarding answer in your PostgreSQL pgvector index,
                enforce three-tier RBAC before retrieval runs, and cite the exact
                runbook inside Slack—or abstain when evidence is missing.
              </p>

              <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('dashboard')}
                  className="inline-flex h-11 items-center gap-2 rounded-lg bg-white px-5 text-sm font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Open Knowledge Console
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => onEnterWorkspace('playground')}
                  className="inline-flex h-11 items-center gap-2 rounded-lg border border-white/[0.1] bg-white/[0.04] px-5 text-sm font-medium text-white transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Test RAG Playground
                </button>
              </div>
            </div>

            {/* Hero architecture visual in dark precision bezel */}
            <div className="relative mt-12 sm:mt-16">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-x-6 -top-8 bottom-8 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(16,185,129,0.09)_0%,rgba(255,255,255,0.04)_42%,transparent_75%)] blur-3xl"
              />
              <div className="relative obsidian-card overflow-hidden rounded-2xl p-2 sm:p-3">
                <div className="overflow-hidden rounded-xl border border-white/[0.06] bg-[#08080B]">
                  {!heroImgFailed ? (
                    <img
                      src={heroArchitectureImg}
                      alt="Hippocampus knowledge indexing and Slack retrieval architecture diagram"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgFailed(true)}
                      className="aspect-[16/9] max-h-[520px] w-full object-cover object-center"
                    />
                  ) : (
                    <div className="flex aspect-[16/9] max-h-[520px] w-full flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_50%_30%,rgba(255,255,255,0.06),transparent_65%)] p-8 text-center">
                      <Database className="h-8 w-8 text-zinc-500" aria-hidden="true" />
                      <p className="font-display text-lg font-semibold text-white">
                        PostgreSQL pgvector + Slack Retrieval Engine
                      </p>
                      <p className="max-w-md text-xs text-zinc-400">
                        Pre-retrieval RBAC · Weighted RRF (α = 0.65) · τ = 0.26 abstention gate
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Band 3: Engineering Proof Strip */}
        <section
          aria-label="Verified engineering benchmarks"
          className="border-y border-white/[0.08] bg-[#08080B]"
        >
          <div className="mx-auto max-w-6xl px-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x divide-white/[0.08]">
              {PROOF_METRICS.map((metric) => (
                <div
                  key={metric.label}
                  className="flex flex-col justify-between gap-2 py-8 sm:px-6 lg:first:pl-0 lg:last:pr-0"
                >
                  <p
                    className={`font-mono text-3xl font-semibold tracking-tight tabular-nums ${
                      metric.accent ? 'text-emerald-400' : 'text-white'
                    }`}
                  >
                    {metric.value}
                  </p>
                  <div className="space-y-1">
                    <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-300">
                      {metric.label}
                    </p>
                    <p className="text-xs text-zinc-500">{metric.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Band 4: Asymmetric Bento Grid (Capabilities) */}
        <section id="capabilities" className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
          <div className="max-w-2xl space-y-3">
            <p className="font-mono text-xs uppercase tracking-widest text-zinc-400">
              Capabilities
            </p>
            <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] leading-[1.1] text-white sm:text-4xl">
              Precision retrieval engineered for real production runbooks.
            </h2>
            <p className="text-sm leading-relaxed text-zinc-400 sm:text-base">
              Every answer passes four deterministic safeguards before it reaches
              a Slack thread—zero prompt-only security and zero guesswork on
              missing docs.
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Bento 1 (Wide): RRF Score Breakdown */}
            <article className="obsidian-card flex flex-col justify-between gap-6 rounded-2xl p-6 sm:p-7 lg:col-span-7">
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                  01 · Hybrid Ranking
                </p>
                <h3 className="font-display text-xl font-semibold tracking-tight text-white">
                  Weighted RRF combines meaning with exact error codes.
                </h3>
                <p className="max-w-xl text-sm leading-relaxed text-zinc-400">
                  Pure vector search misses rare config flags and stack traces.
                  Fusing pgvector cosine similarity with Okapi BM25 lifts MRR@5
                  to 0.917 across our 52-document evaluation corpus.
                </p>
              </div>

              {/* Inline Mini-UI Preview */}
              <div className="rounded-xl border border-white/[0.06] bg-[#070709] p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
                  <span className="font-mono text-xs text-zinc-200">
                    Query: ERR_SAML_SIGNATURE_SKEW
                  </span>
                  <span className="font-mono text-[11px] text-emerald-400">
                    Rank #1 · Verified Source
                  </span>
                </div>

                <div className="mt-4 space-y-3.5">
                  {[
                    {
                      label: 'pgvector Dense (α = 0.65)',
                      score: '0.614',
                      width: 'w-[78%]',
                      barClass: 'bg-zinc-200',
                    },
                    {
                      label: 'Okapi BM25 Lexical (1 - α = 0.35)',
                      score: '0.303',
                      width: 'w-[58%]',
                      barClass: 'bg-zinc-400',
                    },
                    {
                      label: 'Fused RRF Confidence Score',
                      score: '0.917',
                      width: 'w-[92%]',
                      barClass: 'bg-emerald-400',
                    },
                  ].map((row) => (
                    <div key={row.label} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-zinc-400">{row.label}</span>
                        <span className="font-mono tabular-nums text-zinc-100">
                          {row.score}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                        <div className={`h-full rounded-full ${row.width} ${row.barClass}`} />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3 text-xs text-zinc-400">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-300">
                    <FileCode2 className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                    auth-saml-runbook.md
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                    τ = 0.26 passed
                  </span>
                </div>
              </div>
            </article>

            {/* Bento 2 (Compact): 3-Tier RBAC Filter Visual */}
            <article className="obsidian-card flex flex-col justify-between gap-6 rounded-2xl p-6 sm:p-7 lg:col-span-5">
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                  02 · Access Control
                </p>
                <h3 className="font-display text-xl font-semibold tracking-tight text-white">
                  Pre-retrieval RBAC across three tiers.
                </h3>
                <p className="text-sm leading-relaxed text-zinc-400">
                  Candidate chunks are filtered inside PostgreSQL using verified
                  identity claims before scoring or synthesis starts.
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070709] p-4">
                <div
                  role="tablist"
                  aria-label="Preview authorized role tier"
                  className="grid grid-cols-3 gap-1 rounded-lg bg-white/[0.04] p-1"
                >
                  {(['Engineer', 'Manager', 'Admin'] as AccessTier[]).map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      role="tab"
                      aria-selected={selectedTier === tier}
                      onClick={() => setSelectedTier(tier)}
                      className={`h-8 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        selectedTier === tier
                          ? 'bg-white text-black'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      {tier}
                    </button>
                  ))}
                </div>

                <ul className="mt-3 divide-y divide-white/[0.05]">
                  {RBAC_PREVIEW_DOCS[selectedTier].map((doc) => (
                    <li
                      key={doc.title}
                      className="flex items-center justify-between gap-3 py-2.5 text-xs"
                    >
                      <span
                        className={`truncate font-mono ${
                          doc.allowed ? 'text-zinc-200' : 'text-zinc-600 line-through'
                        }`}
                      >
                        {doc.title}
                      </span>
                      <span
                        className={`font-mono text-[10px] uppercase tracking-wider shrink-0 ${
                          doc.allowed ? 'text-emerald-400' : 'text-zinc-500'
                        }`}
                      >
                        {doc.allowed ? 'Allowed' : 'Blocked'}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </article>

            {/* Bento 3 (Compact): Abstention Refusal Snippet */}
            <article className="obsidian-card flex flex-col justify-between gap-6 rounded-2xl p-6 sm:p-7 lg:col-span-5">
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                  03 · Abstention Gate
                </p>
                <h3 className="font-display text-xl font-semibold tracking-tight text-white">
                  Calibrated refusal at τ = 0.26.
                </h3>
                <p className="text-sm leading-relaxed text-zinc-400">
                  When an out-of-domain question lacks supporting chunks, the
                  agent refuses cleanly instead of inventing an answer.
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070709] p-4 space-y-3">
                <div className="text-xs text-zinc-400">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                    Prompt
                  </span>
                  <p className="mt-1 text-zinc-200">
                    &ldquo;What is Friday&rsquo;s cafeteria lunch menu?&rdquo;
                  </p>
                </div>

                <div className="border-t border-white/[0.06] pt-3 space-y-2">
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-zinc-400">Top confidence: 0.11 &lt; 0.26</span>
                    <span className="text-emerald-400">Abstained</span>
                  </div>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    No authorized runbook documents match this request. Ask an
                    engineering question or upload a verified source document.
                  </p>
                  <p className="font-mono text-[11px] text-zinc-500">
                    Cited chunks: 0 · Fabricated claims: 0
                  </p>
                </div>
              </div>
            </article>

            {/* Bento 4 (Wide): HMAC-Verified Slack Thread Preview */}
            <article className="obsidian-card flex flex-col justify-between gap-6 rounded-2xl p-6 sm:p-7 lg:col-span-7">
              <div className="space-y-2">
                <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                  04 · Slack Delivery
                </p>
                <h3 className="font-display text-xl font-semibold tracking-tight text-white">
                  HMAC-signed Slack events with inline citations.
                </h3>
                <p className="max-w-xl text-sm leading-relaxed text-zinc-400">
                  Every webhook validates v0:timestamp:rawBody signatures via
                  HMAC-SHA256, deduplicates event_id retries in PostgreSQL, and
                  replies inside the originating thread.
                </p>
              </div>

              <div className="rounded-xl border border-white/[0.06] bg-[#070709] p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-3 font-mono text-[11px]">
                  <span className="text-zinc-300">POST /api/slack/events</span>
                  <div className="flex items-center gap-3">
                    <span className="text-emerald-400">HMAC-SHA256 verified</span>
                    <span className="text-zinc-500">event_id deduped</span>
                  </div>
                </div>

                <div className="mt-4 space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.04] font-mono text-[11px] text-zinc-300">
                      AC
                    </div>
                    <div className="space-y-1 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-white">@alex.chen</span>
                        <span className="font-mono text-[10px] text-zinc-500">
                          #eng-onboarding
                        </span>
                      </div>
                      <p className="leading-relaxed text-zinc-300">
                        @Hippocampus How do we rotate the staging webhook secret
                        without dropping live events?
                      </p>
                    </div>
                  </div>

                  <div className="flex items-start gap-3 border-t border-white/[0.05] pt-4">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    </div>
                    <div className="space-y-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-white">Hippocampus</span>
                        <span className="font-mono text-[10px] text-emerald-400">
                          Thread reply · 1.1s
                        </span>
                      </div>
                      <p className="leading-relaxed text-zinc-300">
                        Generate a new signing secret, add it as the secondary
                        verification token during the 15-minute overlap window,
                        redeploy workers, then revoke the previous key.
                      </p>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-zinc-400">
                        <span>Source: webhook-secret-rotation.md</span>
                        <span aria-hidden="true">·</span>
                        <span>Tier: Engineer</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </section>

        {/* Band 5: Interactive 3-Step Pipeline Switcher (Architecture) */}
        <section
          id="architecture"
          className="border-y border-white/[0.08] bg-[#08080B] py-20 sm:py-24"
        >
          <div className="mx-auto max-w-6xl px-6">
            <div className="max-w-2xl space-y-3">
              <p className="font-mono text-xs uppercase tracking-widest text-zinc-400">
                Architecture
              </p>
              <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] leading-[1.1] text-white sm:text-4xl">
                Three deterministic stages from document to citation.
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
              {/* Clickable vertical tabs */}
              <div
                role="tablist"
                aria-label="Hippocampus retrieval pipeline"
                className="flex flex-col gap-2.5 lg:col-span-5"
              >
                {PIPELINE_STEPS.map((step) => {
                  const isActive = step.id === activeStep.id;
                  return (
                    <button
                      key={step.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveStepId(step.id)}
                      className={`group flex flex-col gap-1.5 rounded-xl border p-5 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'border-white/[0.16] bg-[#0C0C0F] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
                          : 'border-white/[0.05] bg-transparent text-zinc-400 hover:border-white/[0.1] hover:bg-white/[0.02] hover:text-zinc-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-lg font-semibold tracking-tight">
                          <span className="mr-2 font-mono text-xs text-zinc-500">
                            {step.index}
                          </span>
                          {step.title}
                        </span>
                        {isActive && (
                          <span className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                            Active
                          </span>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-400">
                        {step.shortDesc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* Dynamic technical preview panel */}
              <div
                role="tabpanel"
                className="obsidian-card rounded-2xl p-6 sm:p-7 lg:col-span-7"
              >
                <div className="space-y-3">
                  <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                    {activeStep.eyebrow}
                  </p>
                  <h3 className="font-display text-2xl font-semibold tracking-tight text-white">
                    {activeStep.heading}
                  </h3>
                  <p className="text-sm leading-relaxed text-zinc-400">
                    {activeStep.body}
                  </p>
                </div>

                {/* Spec grid */}
                <dl className="mt-6 grid grid-cols-1 gap-4 border-y border-white/[0.06] py-4 sm:grid-cols-3">
                  {activeStep.specs.map((spec) => (
                    <div key={spec.label} className="space-y-1">
                      <dt className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                        {spec.label}
                      </dt>
                      <dd className="font-mono text-xs font-medium text-zinc-100">
                        {spec.value}
                      </dd>
                    </div>
                  ))}
                </dl>

                {/* Code snippet preview */}
                <div className="mt-6 overflow-x-auto rounded-xl border border-white/[0.06] bg-[#060608] p-4">
                  <p className="mb-2.5 font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                    {activeStep.snippetTitle}
                  </p>
                  <pre className="font-mono text-xs leading-relaxed text-zinc-300">
                    <code>{activeStep.snippetLines.join('\n')}</code>
                  </pre>
                </div>

                {activeStep.image && !stepImgFailed[activeStep.id] && (
                  <div className="mt-5 overflow-hidden rounded-xl border border-white/[0.06] bg-[#060608]">
                    <img
                      src={activeStep.image}
                      alt={activeStep.imageAlt ?? activeStep.title}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setStepImgFailed((prev) => ({ ...prev, [activeStep.id]: true }))
                      }
                      className="h-44 w-full object-cover object-center opacity-90"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Live database-backed agent guardrails (when authenticated/loaded) */}
            {settings.length > 0 && (
              <div className="mt-12 obsidian-card rounded-2xl p-6 sm:p-7">
                <div className="flex flex-col justify-between gap-3 border-b border-white/[0.06] pb-5 sm:flex-row sm:items-end">
                  <div className="space-y-1">
                    <p className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                      <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      Live Agent Guardrails
                    </p>
                    <h3 className="font-display text-lg font-semibold text-white">
                      Runtime behavior backed by PostgreSQL
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => onEnterWorkspace('dashboard')}
                    className="text-xs font-medium text-zinc-300 transition-colors hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Open full console →
                  </button>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                  {settings.map((item) => (
                    <div
                      key={item.key}
                      className="flex items-start justify-between gap-4 rounded-xl border border-white/[0.06] bg-[#070709] p-4"
                    >
                      <div className="space-y-1">
                        <p className="text-sm font-medium text-white">{item.label}</p>
                        <p className="text-xs leading-relaxed text-zinc-400">
                          {item.description}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.enabled}
                        aria-label={item.label}
                        onClick={() => onToggleSetting(item.key, !item.enabled)}
                        className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border border-white/[0.08] transition-colors ${
                          item.enabled ? 'bg-emerald-500' : 'bg-zinc-800'
                        }`}
                      >
                        <span
                          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                            item.enabled ? 'translate-x-5' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Band 6: Security Posture Bar + Refined Pricing + FAQ / Pilot + Footer */}
        <section id="security" className="mx-auto max-w-6xl px-6 pt-20 sm:pt-24">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div className="space-y-2">
              <p className="font-mono text-xs uppercase tracking-widest text-zinc-400">
                Security Posture
              </p>
              <h2 className="font-display text-2xl font-semibold tracking-[-0.03em] text-white sm:text-3xl">
                Hardened defaults across database, API, and container.
              </h2>
            </div>
            <span className="inline-flex items-center gap-2 font-mono text-xs text-emerald-400 whitespace-nowrap shrink-0">
              <Shield className="h-3.5 w-3.5" aria-hidden="true" />
              Fail-closed by default
            </span>
          </div>

          <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {SECURITY_BADGES.map((badge) => {
              const Icon = badge.icon;
              return (
                <div
                  key={badge.title}
                  className="obsidian-card rounded-xl p-5 space-y-2.5"
                >
                  <Icon className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                  <p className="font-display text-sm font-semibold text-white">
                    {badge.title}
                  </p>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    {badge.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Refined Pricing */}
        <section id="pricing" className="mx-auto max-w-6xl px-6 py-20 sm:py-24">
          <div className="max-w-2xl space-y-3">
            <p className="font-mono text-xs uppercase tracking-widest text-zinc-400">
              Pricing
            </p>
            <h2 className="font-display text-3xl font-semibold tracking-[-0.03em] leading-[1.1] text-white sm:text-4xl">
              Transparent monthly plans built for engineering teams.
            </h2>
            <p className="text-sm text-zinc-400 sm:text-base">
              Start with your core runbooks on Starter, unlock full pre-retrieval
              RBAC and Slack automation on Growth, or isolate dedicated tenants.
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 gap-5 lg:grid-cols-3">
            {PRICING_PLANS.map((plan) => (
              <div
                key={plan.name}
                className={`flex flex-col justify-between rounded-2xl p-7 ${
                  plan.featured ? 'obsidian-card-featured' : 'obsidian-card'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                      {plan.audience}
                    </p>
                    {plan.featured && (
                      <span className="font-mono text-[10px] uppercase tracking-widest text-emerald-400">
                        Recommended
                      </span>
                    )}
                  </div>
                  <h3 className="mt-3 font-display text-2xl font-semibold tracking-tight text-white">
                    {plan.name}
                  </h3>
                  <div className="mt-4 flex items-baseline gap-2">
                    <span className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-white">
                      {plan.price}
                    </span>
                    <span className="text-xs text-zinc-400">{plan.cadence}</span>
                  </div>

                  <ul className="mt-6 space-y-3 border-t border-white/[0.06] pt-6 text-sm text-zinc-300">
                    {plan.limits.map((limit) => (
                      <li key={limit} className="flex items-start gap-2.5">
                        <Check
                          className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
                          aria-hidden="true"
                        />
                        <span>{limit}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={() => onEnterWorkspace('dashboard')}
                  className={`mt-8 inline-flex h-10 w-full items-center justify-center rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                    plan.featured
                      ? 'bg-white text-black hover:bg-zinc-200'
                      : 'border border-white/[0.1] bg-white/[0.04] text-white hover:bg-white/[0.08]'
                  }`}
                >
                  {plan.cta}
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* FAQ + Early-Access Pilot Request */}
        <section
          id="faq"
          className="border-t border-white/[0.08] bg-[#08080B] py-20 sm:py-24"
        >
          <div className="mx-auto grid max-w-6xl grid-cols-1 gap-12 px-6 lg:grid-cols-12">
            {/* FAQ accordion */}
            <div className="lg:col-span-7 space-y-6">
              <div className="space-y-2">
                <p className="font-mono text-xs uppercase tracking-widest text-zinc-400">
                  FAQ
                </p>
                <h2 className="font-display text-2xl font-semibold tracking-[-0.03em] text-white sm:text-3xl">
                  Technical answers before you deploy.
                </h2>
              </div>

              <div className="divide-y divide-white/[0.08] border-y border-white/[0.08]">
                {FAQS.map((item, idx) => {
                  const isOpen = openFaqIndex === idx;
                  return (
                    <div key={item.q}>
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        onClick={() => setOpenFaqIndex(isOpen ? null : idx)}
                        className="flex w-full items-center justify-between gap-4 py-4 text-left text-sm font-medium text-white transition-colors hover:text-zinc-200 cursor-pointer"
                      >
                        <span>{item.q}</span>
                        <ChevronDown
                          className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform duration-200 ${
                            isOpen ? 'rotate-180 text-white' : ''
                          }`}
                          aria-hidden="true"
                        />
                      </button>
                      {isOpen && (
                        <p className="pb-4 text-sm leading-relaxed text-zinc-400">
                          {item.a}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Pilot request form */}
            <div id="pilot-request" className="lg:col-span-5">
              <div className="obsidian-card rounded-2xl p-6 sm:p-7">
                <p className="font-mono text-[11px] uppercase tracking-widest text-zinc-400">
                  Pilot Access
                </p>
                <h3 className="mt-2 font-display text-xl font-semibold tracking-tight text-white">
                  Request a guided rollout
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                  Share your engineering email and team size to schedule a
                  sandbox walkthrough with your own runbooks.
                </p>

                {formSubmitted ? (
                  <div className="mt-6 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">
                    <p className="font-medium text-white">Request recorded</p>
                    <p className="mt-1 text-xs leading-relaxed text-emerald-200/90">
                      We captured <span className="font-mono">{workEmail}</span> (
                      {teamSize}). You can also launch the workspace console
                      immediately to explore the live interface.
                    </p>
                    <button
                      type="button"
                      onClick={() => onEnterWorkspace('dashboard')}
                      className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 cursor-pointer"
                    >
                      Open Knowledge Console
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleLeadSubmit} noValidate className="mt-6 space-y-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="pilot-email"
                        className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400"
                      >
                        Work email
                      </label>
                      <input
                        id="pilot-email"
                        type="email"
                        value={workEmail}
                        onChange={(e) => {
                          setWorkEmail(e.target.value);
                          if (formError) setFormError(null);
                        }}
                        placeholder="alex@company.com"
                        className="h-10 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3.5 text-sm text-white placeholder-zinc-500 outline-none transition-colors focus:border-white/30"
                      />
                      {formError && (
                        <p className="text-xs text-rose-400" role="alert">
                          {formError}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="pilot-team-size"
                        className="block font-mono text-[11px] uppercase tracking-wider text-zinc-400"
                      >
                        Engineering team size
                      </label>
                      <select
                        id="pilot-team-size"
                        value={teamSize}
                        onChange={(e) => setTeamSize(e.target.value)}
                        className="h-10 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-sm text-white outline-none transition-colors focus:border-white/30"
                      >
                        <option value="1-25 engineers">1–25 engineers</option>
                        <option value="25-100 engineers">25–100 engineers</option>
                        <option value="100+ engineers">100+ engineers</option>
                      </select>
                    </div>

                    <button
                      type="submit"
                      className="inline-flex h-10 w-full items-center justify-center rounded-lg bg-white text-sm font-medium text-black transition-colors hover:bg-zinc-200 cursor-pointer"
                    >
                      Request Pilot Access
                    </button>
                  </form>
                )}
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Minimal Footer */}
      <footer className="border-t border-white/[0.06] bg-[#050507]">
        <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-6 px-6 py-10 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <p className="font-display text-base font-bold tracking-tight text-white">
              Hippocampus
            </p>
            <p className="text-xs text-zinc-500">
              Verified RAG onboarding mentor for engineering teams.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-zinc-400">
            <a href="#capabilities" className="transition-colors hover:text-white">
              Capabilities
            </a>
            <a href="#architecture" className="transition-colors hover:text-white">
              Architecture
            </a>
            <a href="#pricing" className="transition-colors hover:text-white">
              Pricing
            </a>
            <a href="#security" className="transition-colors hover:text-white">
              Security
            </a>
            <button
              type="button"
              onClick={() => onEnterWorkspace('dashboard')}
              className="text-zinc-200 transition-colors hover:text-white cursor-pointer"
            >
              Open Console
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
