import React, { useState } from 'react';
import { SafeMarkdown } from './SafeMarkdown';
import {
  Check,
  Copy,
  Hash,
  MessageSquare,
  Repeat,
  Send,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';

interface SlackThreadEvent {
  id: string;
  channel: string;
  user: string;
  eventType: 'app_mention' | 'member_joined_channel' | 'retry_suppressed';
  userText: string;
  botReply: string;
  sources: string[];
  confidence: number;
  latencyMs: number;
  ackLatencyMs?: number;
  cacheHit?: boolean;
  totalTokens?: number;
  timestamp: string;
}

interface SlackSimulatorPanelProps {
  onTriggerSlackEvent: (payload: {
    type: 'app_mention' | 'member_joined_channel';
    channel: string;
    user: string;
    text?: string;
    simulateRetryHeader?: boolean;
  }) => Promise<{
    status?: string;
    ackLatencyMs?: number;
    reply: string;
    sources: string[];
    confidence: number;
    latencyMs: number;
    cacheHit?: boolean;
    totalTokens?: number;
  }>;
}

const SLACK_MANIFEST_YAML = `display_information:
  name: Hippocampus
  description: AI Onboarding Mentor & Engineering Knowledge Agent
features:
  bot_user:
    display_name: Hippocampus
    always_online: true
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - channels:history
      - chat:write
      - users:read
settings:
  event_subscriptions:
    request_url: https://your-domain.run.app/api/slack/events
    bot_events:
      - app_mention
      - member_joined_channel`;

export function SlackSimulatorPanel({
  onTriggerSlackEvent,
}: SlackSimulatorPanelProps) {
  const [selectedChannel, setSelectedChannel] = useState('#eng-onboarding');
  const [userHandle, setUserHandle] = useState('@dev.newhire');
  const [mentionText, setMentionText] = useState(
    '@Hippocampus How do I set up local dev environment on Mac?'
  );
  const [sending, setSending] = useState(false);
  const [copiedManifest, setCopiedManifest] = useState(false);
  const [simulatorError, setSimulatorError] = useState<string | null>(null);

  const [events, setEvents] = useState<SlackThreadEvent[]>([
    {
      id: 'seed-slack-1',
      channel: '#eng-onboarding',
      user: '@alex.chen',
      eventType: 'app_mention',
      userText: '@Hippocampus How do I configure SSO for my team?',
      botReply:
        'Navigate to **Workspace Settings > Security & Identity > SSO Provider**, copy the ACS URL (`https://auth.hippocampus.internal/saml/callback`) and Entity ID into your SAML 2.0 Identity Provider, map `email`, `firstName`, `lastName`, and `groups`, then upload your X.509 certificate [Source: Engineering Onboarding & SSO Setup Guide].',
      sources: ['Engineering Onboarding & SSO Setup Guide'],
      confidence: 96,
      latencyMs: 840,
      ackLatencyMs: 4,
      cacheHit: false,
      totalTokens: 460,
      timestamp: '10:14 AM',
    },
  ]);

  const handleSendMention = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mentionText.trim() || sending) return;

    setSending(true);
    setSimulatorError(null);
    try {
      const formattedText = mentionText.includes('@Hippocampus')
        ? mentionText.trim()
        : `@Hippocampus ${mentionText.trim()}`;

      const result = await onTriggerSlackEvent({
        type: 'app_mention',
        channel: selectedChannel,
        user: userHandle,
        text: formattedText,
      });

      setEvents((prev) => [
        {
          id: `slack-${Date.now()}`,
          channel: selectedChannel,
          user: userHandle,
          eventType: 'app_mention',
          userText: formattedText,
          botReply: result.reply,
          sources: result.sources,
          confidence: result.confidence,
          latencyMs: result.latencyMs,
          ackLatencyMs: result.ackLatencyMs ?? 3,
          cacheHit: result.cacheHit,
          totalTokens: result.totalTokens,
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
        ...prev,
      ]);
      setMentionText('');
    } catch (err: unknown) {
      setSimulatorError(
        err instanceof Error
          ? err.message
          : 'Unable to dispatch Slack mention event right now. Please retry.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleSimulateMemberJoined = async () => {
    if (sending) return;
    setSending(true);
    setSimulatorError(null);
    try {
      const result = await onTriggerSlackEvent({
        type: 'member_joined_channel',
        channel: selectedChannel,
        user: userHandle,
      });

      setEvents((prev) => [
        {
          id: `slack-join-${Date.now()}`,
          channel: selectedChannel,
          user: userHandle,
          eventType: 'member_joined_channel',
          userText: `${userHandle} joined ${selectedChannel}`,
          botReply: result.reply,
          sources: result.sources,
          confidence: result.confidence,
          latencyMs: result.latencyMs,
          ackLatencyMs: result.ackLatencyMs ?? 2,
          cacheHit: true,
          totalTokens: 0,
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
        ...prev,
      ]);
    } catch (err: unknown) {
      setSimulatorError(
        err instanceof Error
          ? err.message
          : 'Unable to simulate member join event right now. Please retry.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleSimulateTimeoutRetry = async () => {
    if (sending) return;
    setSending(true);
    setSimulatorError(null);
    try {
      const result = await onTriggerSlackEvent({
        type: 'app_mention',
        channel: selectedChannel,
        user: userHandle,
        text: '@Hippocampus How do I configure SSO for my team?',
        simulateRetryHeader: true,
      });

      setEvents((prev) => [
        {
          id: `slack-retry-${Date.now()}`,
          channel: selectedChannel,
          user: userHandle,
          eventType: 'retry_suppressed',
          userText:
            '[Simulated Retry Header: x-slack-retry-num: 2, reason: http_timeout]',
          botReply: result.reply,
          sources: [],
          confidence: 100,
          latencyMs: result.latencyMs,
          ackLatencyMs: result.ackLatencyMs ?? 2,
          cacheHit: true,
          totalTokens: 0,
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
          }),
        },
        ...prev,
      ]);
    } catch (err: unknown) {
      setSimulatorError(
        err instanceof Error
          ? err.message
          : 'Unable to simulate retry deduplication right now. Please retry.'
      );
    } finally {
      setSending(false);
    }
  };

  const copyManifest = async () => {
    try {
      await navigator.clipboard.writeText(SLACK_MANIFEST_YAML);
      setCopiedManifest(true);
      setTimeout(() => setCopiedManifest(false), 2000);
    } catch {
      setSimulatorError(
        'Clipboard access was blocked. Copy the manifest YAML manually below.'
      );
    }
  };

  const initials = (handle: string) =>
    handle.replace(/^@/, '').slice(0, 2).toUpperCase() || 'EN';

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left: Controls & Dark-Mode Slack Thread Preview */}
      <div className="lg:col-span-7 min-w-0 space-y-6">
        <div className="obsidian-card rounded-xl p-6 space-y-4">
          {simulatorError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {simulatorError}
            </div>
          )}

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-white">
                HMAC Slack Event Simulator
              </h2>
              <p className="text-xs text-zinc-400">
                Test <code className="text-zinc-200">@Hippocampus</code> mentions, join welcomes, and retry deduplication without mutating production logs.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] text-emerald-400 whitespace-nowrap shrink-0">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Dry-Run Safe
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={sending}
              onClick={handleSimulateTimeoutRetry}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-500/20 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
              Test Retry Guard
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={handleSimulateMemberJoined}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/[0.08] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <UserPlus className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              Simulate New Hire Join
            </button>
          </div>

          <form onSubmit={handleSendMention} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  Channel
                </label>
                <select
                  value={selectedChannel}
                  onChange={(e) => setSelectedChannel(e.target.value)}
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 text-xs text-white outline-none focus:border-white/30"
                >
                  <option value="#eng-onboarding">#eng-onboarding</option>
                  <option value="#platform-ops">#platform-ops</option>
                  <option value="#eng-releases">#eng-releases</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                  User Handle
                </label>
                <input
                  type="text"
                  value={userHandle}
                  onChange={(e) => setUserHandle(e.target.value)}
                  className="h-9 w-full rounded-lg border border-white/[0.1] bg-[#060608] px-3 font-mono text-xs text-white outline-none focus:border-white/30"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                Channel Message
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={mentionText}
                  onChange={(e) => setMentionText(e.target.value)}
                  placeholder="@Hippocampus How do I rotate webhook secrets?"
                  className="h-9 flex-1 rounded-lg border border-white/[0.1] bg-[#060608] px-3.5 text-xs text-white placeholder:text-zinc-500 outline-none focus:border-white/30"
                />
                <button
                  type="submit"
                  disabled={sending || !mentionText.trim()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-white px-4 text-xs font-medium text-black transition-colors hover:bg-zinc-200 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  {sending ? 'Sending...' : 'Send Event'}
                </button>
              </div>
            </div>
          </form>
        </div>

        {/* Realistic Dark-Mode Slack Thread Preview Box */}
        <div className="obsidian-card overflow-hidden rounded-xl">
          <div className="flex items-center justify-between border-b border-white/[0.06] bg-[#08080A] px-4 py-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-white">
              <Hash className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              {selectedChannel.replace('#', '')}
            </span>
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] text-emerald-400">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              HMAC-SHA256 verified · {events.length} event(s)
            </span>
          </div>

          <div className="divide-y divide-white/[0.06] bg-[#060608]">
            {events.map((ev) => (
              <div key={ev.id} className="p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
                  <span>
                    #{ev.channel.replace('#', '')} · {ev.eventType} · ack{' '}
                    <span className="text-emerald-400 tabular-nums">
                      {ev.ackLatencyMs ?? 3}ms
                    </span>
                  </span>
                  <span className="tabular-nums">
                    {ev.latencyMs}ms · {ev.timestamp}
                  </span>
                </div>

                {/* User Message */}
                <div className="flex items-start gap-3">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-white/[0.1] bg-white/[0.05] font-mono text-[10px] text-zinc-300">
                    {initials(ev.user)}
                  </div>
                  <div className="min-w-0 space-y-0.5 text-xs">
                    <p className="font-semibold text-white">{ev.user}</p>
                    <p className="leading-relaxed text-zinc-300">{ev.userText}</p>
                  </div>
                </div>

                {/* Bot Thread Reply */}
                <div className="ml-3.5 flex items-start gap-3 border-l border-white/[0.08] pl-4">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">
                        Hippocampus{' '}
                        <span className="ml-1 rounded bg-white/[0.08] px-1.5 py-0.5 font-mono text-[9px] uppercase text-zinc-300">
                          APP
                        </span>
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {ev.cacheHit ? 'Cache (0 tok)' : `${ev.totalTokens ?? 0} tok`} · {ev.confidence}%
                      </span>
                    </div>
                    <div className="prose prose-invert prose-xs max-w-none leading-relaxed text-zinc-300">
                      <SafeMarkdown>{ev.botReply}</SafeMarkdown>
                    </div>
                    {ev.sources.length > 0 && (
                      <p className="font-mono text-[11px] text-zinc-500">
                        Sources: {ev.sources.join(' · ')}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Right: Manifest & Webhook Security */}
      <div className="lg:col-span-5 space-y-6">
        <div className="obsidian-card rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-white">
              Slack App Manifest (YAML)
            </h3>
            <button
              type="button"
              onClick={copyManifest}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 text-xs font-medium text-zinc-200 hover:border-white/[0.16] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedManifest ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy
                </>
              )}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-zinc-400">
            Paste when creating your Slack App at{' '}
            <code className="text-zinc-200">api.slack.com/apps</code> to subscribe to{' '}
            <code className="text-zinc-200">/api/slack/events</code>.
          </p>
          <pre className="overflow-x-auto rounded-lg border border-white/[0.06] bg-[#060608] p-4 font-mono text-[11px] leading-relaxed text-zinc-300">
            {SLACK_MANIFEST_YAML}
          </pre>
        </div>

        <div className="obsidian-card rounded-xl p-6 space-y-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-white">
              Immediate 200 OK &amp; Retry Protection
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-zinc-400">
            Production webhooks verify <code className="text-zinc-200">v0:timestamp:rawBody</code>, acknowledge within 15ms, and deduplicate retries via PostgreSQL <code className="text-zinc-200">event_id</code> tracking.
          </p>
        </div>
      </div>
    </div>
  );
}
