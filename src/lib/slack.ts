import { createHmac, timingSafeEqual } from 'crypto';
import { emitStructuredLog, sanitizeStringForLogs } from './logger.ts';
import { sanitizeSlackChannelName } from './markdown-safety.ts';

const FIVE_MINUTES_SEC = 5 * 60;
const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';
const DEFAULT_SLACK_TIMEOUT_MS = 8000;

export interface SlackMentionEvent {
  type: 'app_mention' | 'message' | 'member_joined_channel';
  user: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
  channel: string;
  event_ts?: string;
  bot_id?: string;
}

export interface SlackEventPayload {
  token?: string;
  team_id?: string;
  api_app_id?: string;
  event: SlackMentionEvent;
  type: 'event_callback' | 'url_verification';
  challenge?: string;
  event_id?: string;
  event_time?: number;
}

const SLACK_TIMESTAMP_PATTERN = /^\d{10}$/;
const SLACK_SIGNATURE_PATTERN = /^v0=[a-f0-9]{64}$/i;

export function verifySlackRequest(
  signature: string | null | undefined,
  timestamp: string | null | undefined,
  rawBody: Buffer | string | undefined,
  signingSecret?: string
): boolean {
  const secret = (signingSecret || process.env.SLACK_SIGNING_SECRET)?.trim();
  if (!secret) {
    return false;
  }
  if (!signature || !timestamp || rawBody === undefined) return false;

  const trimmedTimestamp = timestamp.trim();
  const trimmedSignature = signature.trim();

  if (
    !SLACK_TIMESTAMP_PATTERN.test(trimmedTimestamp) ||
    !SLACK_SIGNATURE_PATTERN.test(trimmedSignature)
  ) {
    return false;
  }

  const now = Math.floor(Date.now() / 1000);
  const requestTime = Number(trimmedTimestamp);
  if (
    !Number.isSafeInteger(requestTime) ||
    Math.abs(now - requestTime) > FIVE_MINUTES_SEC
  ) {
    return false;
  }

  const rawBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : Buffer.from(rawBody, 'utf8');
  const prefixBuffer = Buffer.from(`v0:${trimmedTimestamp}:`, 'utf8');
  const computed = createHmac('sha256', secret)
    .update(Buffer.concat([prefixBuffer, rawBuffer]))
    .digest('hex');
  const expected = `v0=${computed}`;

  const sigBuf = Buffer.from(trimmedSignature.toLowerCase(), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');

  if (sigBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(sigBuf, expectedBuf);
}

export function buildWelcomeMessage(channelName = '#eng-onboarding'): string {
  const safeChannel = sanitizeSlackChannelName(channelName);
  return (
    `Welcome to ${safeChannel}! I'm *Hippocampus*, your engineering onboarding mentor.\n\n` +
    `Here is what I can help you with right away:\n` +
    `• *Runbooks & Architecture* — Ask about SSO, local Mac dev setup, staging deployments, or pgvector schemas\n` +
    `• *API & Webhooks* — Query rate limits, HMAC verification, or key rotation policies\n` +
    `• *Thread Mentions* — Tag \`@Hippocampus\` anywhere in Slack for source-cited answers in under 2 seconds`
  );
}

/**
 * Converts Markdown-formatted RAG replies into clean Slack mrkdwn while
 * keeping fenced/inline code blocks and `[Source: ...]` citations intact.
 */
export function formatSlackMrkdwn(markdownText: string): string {
  const segments = markdownText.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return segments
    .map((segment, index) => {
      // Odd indices are inline or fenced code spans; preserve verbatim
      if (index % 2 === 1) {
        return segment;
      }
      return segment
        .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
        .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<$2|$1>');
    })
    .join('')
    .trim();
}

export interface PostSlackReplyParams {
  channel: string;
  text: string;
  threadTs?: string;
  botToken?: string;
  requestId?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export interface PostSlackReplyResult {
  ok: boolean;
  skipped?: boolean;
  ts?: string;
  error?: string;
}

export async function postSlackReply(
  params: PostSlackReplyParams
): Promise<PostSlackReplyResult> {
  const token = (params.botToken ?? process.env.SLACK_BOT_TOKEN)?.trim();
  if (!token) {
    return {
      ok: false,
      skipped: true,
      error: 'SLACK_BOT_TOKEN is not configured.',
    };
  }

  const parsedTarget = new URL(SLACK_POST_MESSAGE_URL);
  if (
    parsedTarget.protocol !== 'https:' ||
    parsedTarget.hostname !== 'slack.com'
  ) {
    throw new Error('Blocked non-Slack outbound reply target.');
  }

  const fetcher = params.fetcher ?? fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_SLACK_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const channel = params.channel.trim();
  const formattedText = formatSlackMrkdwn(params.text);
  const threadTs = params.threadTs?.trim();

  try {
    const response = await fetcher(SLACK_POST_MESSAGE_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel,
        text: formattedText,
        ...(threadTs ? { thread_ts: threadTs } : {}),
        unfurl_links: false,
        unfurl_media: false,
      }),
      redirect: 'error',
      signal: controller.signal,
    });

    const data = (await response.json().catch(() => null)) as {
      ok?: boolean;
      ts?: string;
      error?: string;
    } | null;

    if (!response.ok || !data?.ok) {
      const errorCode = sanitizeStringForLogs(
        data?.error || `http_${response.status}`
      );
      emitStructuredLog({
        level: 'warn',
        component: 'slack',
        event: 'slack.reply_failed',
        requestId: params.requestId,
        statusCode: response.status,
        metadata: {
          channel,
          hasThreadTs: Boolean(threadTs),
          slackError: errorCode,
        },
        message: `Slack outbound chat.postMessage failed (${errorCode})`,
      });
      return {
        ok: false,
        error: errorCode,
      };
    }

    emitStructuredLog({
      level: 'info',
      component: 'slack',
      event: 'slack.reply_sent',
      requestId: params.requestId,
      statusCode: response.status,
      metadata: {
        channel,
        hasThreadTs: Boolean(threadTs),
      },
      message: `Posted Slack reply to ${channel}${threadTs ? ' (in-thread)' : ''}`,
    });

    return {
      ok: true,
      ts: data.ts,
    };
  } catch (error) {
    const safeErr = sanitizeStringForLogs(
      error instanceof Error ? error.message : String(error)
    );
    emitStructuredLog({
      level: 'warn',
      component: 'slack',
      event: 'slack.reply_failed',
      requestId: params.requestId,
      metadata: {
        channel,
        hasThreadTs: Boolean(threadTs),
        slackError: safeErr,
      },
      message: `Slack outbound chat.postMessage error: ${safeErr}`,
    });
    return {
      ok: false,
      error: safeErr,
    };
  } finally {
    clearTimeout(timer);
  }
}
