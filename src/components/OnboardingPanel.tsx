import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  Lock,
  Plus,
  Terminal,
  Users,
} from 'lucide-react';
import {
  EngineerCohortSummary,
  IndexedDocument,
  OnboardingPayload,
  OnboardingPhase,
  RbacRole,
} from '../types/app.ts';

interface OnboardingPanelProps {
  onboarding: OnboardingPayload | null;
  documents: IndexedDocument[];
  activeRole: RbacRole;
  loading: boolean;
  onToggleMilestone: (params: {
    targetUid?: string;
    userHandle: string;
    trackId: number;
    completed: boolean;
  }) => Promise<void>;
  onCreateTrack: (payload: {
    phase: OnboardingPhase;
    title: string;
    description: string;
    category: string;
    targetRole: RbacRole;
    linkedDocTitle?: string;
    verificationPrompt?: string;
    estimatedMinutes: number;
  }) => Promise<void>;
  onAskMentorInPlayground: (prompt: string) => void;
}

const PHASES: ('all' | OnboardingPhase)[] = [
  'all',
  'Day 1',
  'Week 1',
  'Month 1',
];

export function OnboardingPanel({
  onboarding,
  documents,
  activeRole,
  loading,
  onToggleMilestone,
  onCreateTrack,
  onAskMentorInPlayground,
}: OnboardingPanelProps) {
  const [phaseFilter, setPhaseFilter] = useState<'all' | OnboardingPhase>('all');
  const [selectedHandle, setSelectedHandle] = useState<string>('@alex.chen');
  const [togglingTrackId, setTogglingTrackId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newPhase, setNewPhase] = useState<OnboardingPhase>('Day 1');
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCategory, setNewCategory] = useState('Environment');
  const [newTargetRole, setNewTargetRole] = useState<RbacRole>('Engineer');
  const [newLinkedDoc, setNewLinkedDoc] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [newMinutes, setNewMinutes] = useState(25);
  const [creatingTrack, setCreatingTrack] = useState(false);

  const isManagerOrAdmin = activeRole === 'Admin' || activeRole === 'Manager';
  const tracks = onboarding?.tracks || [];
  const cohort = onboarding?.cohort || [];

  useEffect(() => {
    if (onboarding?.activeUserHandle && !isManagerOrAdmin) {
      setSelectedHandle(onboarding.activeUserHandle);
    } else if (
      cohort.length > 0 &&
      !cohort.some((c) => c.userHandle === selectedHandle)
    ) {
      setSelectedHandle(cohort[0].userHandle);
    }
  }, [onboarding?.activeUserHandle, isManagerOrAdmin, cohort, selectedHandle]);

  const activeEngineer: EngineerCohortSummary | undefined =
    cohort.find((c) => c.userHandle === selectedHandle) || cohort[0];

  const filteredTracks = tracks.filter(
    (t) => phaseFilter === 'all' || t.phase === phaseFilter
  );

  const remainingMinutes = tracks.reduce((sum, t) => {
    const done = activeEngineer?.progressByTrackId[t.id]?.completed;
    return done ? sum : sum + t.estimatedMinutes;
  }, 0);

  const cohortAvgCompletion =
    cohort.length > 0
      ? Math.round(
          cohort.reduce((acc, c) => acc + c.completionRate, 0) / cohort.length
        )
      : 0;

  const handleToggle = async (trackId: number, currentCompleted: boolean) => {
    const targetUserHandle =
      activeEngineer?.userHandle || onboarding?.activeUserHandle;
    const targetUid = activeEngineer?.userUid || onboarding?.activeUserUid;
    if (!targetUserHandle) return;
    setTogglingTrackId(trackId);
    setFeedback(null);
    try {
      await onToggleMilestone({
        targetUid,
        userHandle: targetUserHandle,
        trackId,
        completed: !currentCompleted,
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to update milestone completion.',
      });
    } finally {
      setTogglingTrackId(null);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() || !newDesc.trim()) return;
    setCreatingTrack(true);
    setFeedback(null);
    try {
      await onCreateTrack({
        phase: newPhase,
        title: newTitle.trim(),
        description: newDesc.trim(),
        category: newCategory.trim() || 'Environment',
        targetRole: newTargetRole,
        linkedDocTitle: newLinkedDoc || undefined,
        verificationPrompt: newPrompt.trim() || undefined,
        estimatedMinutes: Number(newMinutes) || 25,
      });
      setNewTitle('');
      setNewDesc('');
      setNewPrompt('');
      setShowAddForm(false);
      setFeedback({
        type: 'success',
        text: `Added "${newTitle.trim()}" to the ${newPhase} onboarding curriculum.`,
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to create onboarding milestone.',
      });
    } finally {
      setCreatingTrack(false);
    }
  };

  const phaseSummaries = [
    {
      label: 'Day 1',
      done: activeEngineer?.day1Completed ?? 0,
      total: activeEngineer?.day1Total ?? 3,
    },
    {
      label: 'Week 1',
      done: activeEngineer?.week1Completed ?? 0,
      total: activeEngineer?.week1Total ?? 2,
    },
    {
      label: 'Month 1',
      done: activeEngineer?.month1Completed ?? 0,
      total: activeEngineer?.month1Total ?? 2,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Top KPI Row */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider truncate">
              Overall Progress
            </span>
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold text-white tabular-nums">
            {activeEngineer?.completionRate ?? 0}%
          </p>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
            <div
              className="h-full bg-emerald-400 transition-all duration-300"
              style={{ width: `${activeEngineer?.completionRate ?? 0}%` }}
            />
          </div>
          <p className="font-mono text-[11px] text-zinc-500 tabular-nums">
            {activeEngineer?.completedCount ?? 0} / {activeEngineer?.totalCount ?? tracks.length} completed
          </p>
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider">
              Phase Counters
            </span>
            <BookOpen className="h-4 w-4 text-zinc-500 shrink-0" aria-hidden="true" />
          </div>
          <div className="grid grid-cols-3 gap-2 pt-1">
            {phaseSummaries.map((p) => (
              <div key={p.label} className="space-y-1">
                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  {p.label}
                </p>
                <p className="font-mono text-sm font-semibold text-white tabular-nums">
                  {p.done}/{p.total}
                </p>
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className="h-full bg-emerald-400 transition-all"
                    style={{
                      width: `${p.total > 0 ? Math.round((p.done / p.total) * 100) : 0}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider">
              Remaining Ramp
            </span>
            <Clock className="h-4 w-4 text-zinc-500 shrink-0" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold text-white tabular-nums">
            {remainingMinutes}
            <span className="ml-1 text-sm font-normal text-zinc-500">min</span>
          </p>
          <p className="text-xs text-zinc-500">Estimated setup time left</p>
        </div>

        <div className="obsidian-card rounded-xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="font-mono text-[11px] uppercase tracking-wider truncate">
              {isManagerOrAdmin ? 'Cohort Avg' : 'RBAC Clearance'}
            </span>
            <Users className="h-4 w-4 text-zinc-500 shrink-0" aria-hidden="true" />
          </div>
          <p className="font-mono text-3xl font-semibold text-emerald-400 tabular-nums">
            {isManagerOrAdmin ? `${cohortAvgCompletion}%` : activeRole}
          </p>
          <p className="text-xs text-zinc-500">
            {isManagerOrAdmin
              ? `${cohort.length} onboarding engineers`
              : activeEngineer?.userHandle || '@alex.chen'}
          </p>
        </div>
      </section>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs ${
            feedback.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Main Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7 space-y-4">
          <div className="obsidian-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-5 py-4">
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-white truncate">
                {activeEngineer
                  ? `${activeEngineer.displayName} (${activeEngineer.userHandle})`
                  : 'Engineering Onboarding Checklist'}
              </h2>
              <p className="text-xs text-zinc-400">
                {activeEngineer?.engineerRole || 'Software Engineer'} · Persisted to PostgreSQL
              </p>
            </div>

            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#060608] p-0.5">
              {PHASES.map((phase) => (
                <button
                  key={phase}
                  type="button"
                  onClick={() => setPhaseFilter(phase)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    phaseFilter === phase
                      ? 'bg-white text-black'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {phase === 'all' ? 'All' : phase}
                </button>
              ))}
            </div>
          </div>

          {loading && tracks.length === 0 ? (
            <div className="obsidian-card rounded-xl p-8 text-center text-xs text-zinc-400">
              Loading onboarding curriculum...
            </div>
          ) : filteredTracks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#08080A] p-8 text-center text-xs text-zinc-400">
              No milestones match this phase yet.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredTracks.map((track, idx) => {
                const prog = activeEngineer?.progressByTrackId[track.id];
                const isCompleted = Boolean(prog?.completed);
                const isToggling = togglingTrackId === track.id;

                return (
                  <div
                    key={track.id}
                    className={`rounded-xl border p-5 transition-colors ${
                      isCompleted
                        ? 'border-emerald-500/25 bg-emerald-500/[0.04]'
                        : 'border-white/[0.08] bg-[#0C0C0F] hover:border-white/[0.16]'
                    }`}
                  >
                    <div className="flex items-start gap-3.5">
                      <button
                        type="button"
                        disabled={isToggling}
                        onClick={() => handleToggle(track.id, isCompleted)}
                        aria-label={`Mark "${track.title}" as ${
                          isCompleted ? 'incomplete' : 'complete'
                        }`}
                        className="mt-0.5 disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        {isCompleted ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                        ) : (
                          <Circle className="h-5 w-5 text-zinc-600 hover:text-zinc-300" />
                        )}
                      </button>

                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3
                            className={`font-display text-sm font-semibold ${
                              isCompleted
                                ? 'line-through text-zinc-500'
                                : 'text-white'
                            }`}
                          >
                            <span className="mr-2 font-mono text-[11px] font-normal text-zinc-500 tabular-nums">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            {track.title}
                          </h3>
                          <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                            {track.phase} · {track.estimatedMinutes}m
                          </span>
                        </div>

                        <p className="text-xs leading-relaxed text-zinc-400">
                          {track.description}
                        </p>

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-[11px] text-zinc-500">
                          <div className="flex flex-wrap items-center gap-2">
                            {track.linkedDocTitle && (
                              <>
                                <span className="text-zinc-300 font-medium">
                                  {track.linkedDocTitle}
                                </span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                              {track.targetRole}
                            </span>
                            {isCompleted && prog?.completedAt && (
                              <span className="font-mono text-emerald-400 tabular-nums">
                                Done{' '}
                                {new Date(prog.completedAt).toLocaleDateString(
                                  'en-US',
                                  { month: 'short', day: 'numeric' }
                                )}
                              </span>
                            )}
                          </div>

                          {track.verificationPrompt && (
                            <button
                              type="button"
                              onClick={() =>
                                onAskMentorInPlayground(track.verificationPrompt!)
                              }
                              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-white/[0.18] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Terminal className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                              Ask in Playground
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Cohort Visibility or Self-Service Info */}
        <div className="lg:col-span-5 space-y-5">
          {isManagerOrAdmin ? (
            <>
              <div className="obsidian-card rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-display text-sm font-semibold text-white">
                      Cohort Visibility ({cohort.length})
                    </h3>
                    <p className="text-xs text-zinc-400">
                      Inspect or update milestones across engineers.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAddForm(!showAddForm)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-medium text-black transition-colors hover:bg-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {showAddForm ? 'Close' : 'Add Milestone'}
                  </button>
                </div>

                <div className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08] bg-[#070709]">
                  {cohort.map((member) => {
                    const isSelected =
                      member.userHandle === activeEngineer?.userHandle;
                    return (
                      <button
                        key={member.userHandle}
                        type="button"
                        onClick={() => setSelectedHandle(member.userHandle)}
                        className={`w-full p-3.5 text-left transition-colors cursor-pointer space-y-2 ${
                          isSelected
                            ? 'bg-white/[0.05]'
                            : 'hover:bg-white/[0.02]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <p className="truncate">
                              <span className="font-medium text-white">
                                {member.displayName}
                              </span>
                              <span className="ml-1.5 font-mono text-[11px] text-emerald-400">
                                {member.userHandle}
                              </span>
                            </p>
                            <p className="truncate text-[11px] text-zinc-500">
                              {member.engineerRole}
                            </p>
                          </div>
                          <div className="text-right font-mono tabular-nums shrink-0">
                            <span className="text-sm font-semibold text-white">
                              {member.completionRate}%
                            </span>
                            <p className="text-[10px] text-zinc-500">
                              {member.completedCount}/{member.totalCount}
                            </p>
                          </div>
                        </div>

                        <div className="h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
                          <div
                            className="h-full bg-emerald-400 transition-all"
                            style={{ width: `${member.completionRate}%` }}
                          />
                        </div>

                        <div className="flex items-center justify-between font-mono text-[10px] text-zinc-500 tabular-nums">
                          <span>D1 {member.day1Completed}/{member.day1Total}</span>
                          <span>W1 {member.week1Completed}/{member.week1Total}</span>
                          <span>M1 {member.month1Completed}/{member.month1Total}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {showAddForm && (
                <form
                  onSubmit={handleCreateSubmit}
                  className="obsidian-card rounded-xl p-5 space-y-4"
                >
                  <h3 className="font-display text-sm font-semibold text-white">
                    Assign New Milestone
                  </h3>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                        Phase
                      </label>
                      <select
                        value={newPhase}
                        onChange={(e) =>
                          setNewPhase(e.target.value as OnboardingPhase)
                        }
                        className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white outline-none focus:border-white/30"
                      >
                        <option value="Day 1">Day 1</option>
                        <option value="Week 1">Week 1</option>
                        <option value="Month 1">Month 1</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                        Est. Minutes
                      </label>
                      <input
                        type="number"
                        min={5}
                        max={240}
                        value={newMinutes}
                        onChange={(e) => setNewMinutes(Number(e.target.value))}
                        className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 font-mono text-xs text-white outline-none focus:border-white/30"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      Title
                    </label>
                    <input
                      type="text"
                      required
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="e.g. Configure PagerDuty On-Call Shadowing"
                      className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      Description
                    </label>
                    <textarea
                      rows={3}
                      required
                      value={newDesc}
                      onChange={(e) => setNewDesc(e.target.value)}
                      placeholder="Describe acceptance criteria..."
                      className="w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 py-2 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                        Linked Runbook
                      </label>
                      <select
                        value={newLinkedDoc}
                        onChange={(e) => setNewLinkedDoc(e.target.value)}
                        className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white outline-none focus:border-white/30"
                      >
                        <option value="">None</option>
                        {documents.map((d) => (
                          <option key={d.id} value={d.title}>
                            {d.title}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                        Category &amp; Tier
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newCategory}
                          onChange={(e) => setNewCategory(e.target.value)}
                          placeholder="Category"
                          className="h-9 w-1/2 rounded-lg border border-white/[0.1] bg-[#060608] px-2.5 text-xs text-white outline-none focus:border-white/30"
                        />
                        <select
                          value={newTargetRole}
                          onChange={(e) =>
                            setNewTargetRole(e.target.value as RbacRole)
                          }
                          className="h-9 w-1/2 rounded-lg border border-white/[0.1] bg-[#060608] px-2.5 text-xs text-white outline-none focus:border-white/30"
                        >
                          <option value="Engineer">Engineer</option>
                          <option value="Manager">Manager</option>
                          <option value="Admin">Admin</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      Verification Prompt
                    </label>
                    <input
                      type="text"
                      value={newPrompt}
                      onChange={(e) => setNewPrompt(e.target.value)}
                      placeholder="e.g. How do I roll back staging?"
                      className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={creatingTrack}
                    className="h-9 w-full rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
                  >
                    {creatingTrack ? 'Saving Milestone...' : 'Save & Assign Milestone'}
                  </button>
                </form>
              )}
            </>
          ) : (
            <div className="obsidian-card rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-emerald-400">
                <Lock className="h-4 w-4" aria-hidden="true" />
                <h3 className="font-display text-sm font-semibold text-white">
                  Engineer Self-Service Track
                </h3>
              </div>
              <p className="text-xs leading-relaxed text-zinc-400">
                Viewing your personal onboarding track under{' '}
                <strong className="font-mono text-zinc-200">Engineer</strong>{' '}
                clearance. Check off completed milestones and verify procedures in
                the RAG Playground.
              </p>
              <p className="text-xs text-zinc-500">
                Cohort visibility and milestone assignment require{' '}
                <strong className="text-zinc-300">Manager</strong> or{' '}
                <strong className="text-zinc-300">Admin</strong> privileges.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
