import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildPrivateTelegramFeedbackHtml,
  buildPublicGitHubIssuePayload,
  inspectAndScrubForPublicIssue,
  type FeedbackSubmissionInput,
} from '@/domain/feedback';
import { APP_VERSION } from '@/domain/changelog';
import {
  reserveRateLimitQuotas,
  type AuthenticatedUser,
  type QuotaBucketSpec,
} from '../access/guard';
import {
  isFeedbackConfigured,
  isFeedbackGitHubConfigured,
  isFeedbackTelegramConfigured,
  type RuntimeConfig,
} from '../config';
import { writeAuditLog } from '../observability/logger';

const FEEDBACK_UPSTREAM_TIMEOUT_MS = 5_000;
const ACCOUNT_MATURITY_MS = 24 * 60 * 60_000;

function redactTelegramBotToken(text: string): string {
  return text.replace(/bot[^/\s]+/gi, 'bot[REDACTED]');
}

export type FeedbackServiceResult =
  | {
      ok: true;
      status: 200 | 201;
      accepted?: true;
      issue_number: number | null;
      issue_url: string | null;
    }
  | {
      ok: false;
      status: 422 | 429 | 502 | 503;
      code: string;
      message: string;
      headers?: Record<string, string>;
    };

async function checkAccountMaturityForPublicIssue(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  nowMs: number;
}): Promise<{ eligible: boolean; reason: string | null }> {
  const { supabase, user, nowMs } = params;
  if (user.isOwner) {
    return { eligible: true, reason: null };
  }

  const [userRowRes, logRowRes] = await Promise.all([
    supabase
      .from('users')
      .select('created_at')
      .eq('id', user.id)
      .maybeSingle(),
    supabase
      .from('daily_logs')
      .select('action_id')
      .eq('user_id', user.id)
      .limit(1),
  ]);

  if (userRowRes.error) {
    throw new Error(`Failed reading account creation time: ${userRowRes.error.message}`);
  }
  if (logRowRes.error) {
    throw new Error(`Failed reading user activity check: ${logRowRes.error.message}`);
  }

  const createdAtRaw = userRowRes.data?.created_at
    ? String(userRowRes.data.created_at)
    : null;
  const createdAtMs = createdAtRaw ? Date.parse(createdAtRaw) : NaN;
  const isOldEnough =
    Number.isFinite(createdAtMs) && nowMs - createdAtMs >= ACCOUNT_MATURITY_MS;
  const hasDailyLogs = Array.isArray(logRowRes.data) && logRowRes.data.length > 0;

  if (isOldEnough || hasDailyLogs) {
    return { eligible: true, reason: null };
  }
  return { eligible: false, reason: 'new account (<24h & 0 logs)' };
}

export async function submitUserFeedback(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  ipHash: string | null;
  input: FeedbackSubmissionInput;
  requestId: string;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FeedbackServiceResult> {
  const {
    supabase,
    config,
    user,
    ipHash,
    input,
    requestId,
    nowMs = Date.now(),
    fetchImpl = fetch,
  } = params;

  if (!isFeedbackConfigured(config)) {
    return {
      ok: false,
      status: 503,
      code: 'FEEDBACK_NOT_CONFIGURED',
      message: 'In-app feedback is not configured on this server.',
    };
  }

  // Silent honeypot absorption (route sets affectsWidgetSnapshot: false -> zero SSE/FCM side effects)
  if (input.website && input.website.trim().length > 0) {
    console.warn('[Mohasba] Feedback honeypot triggered:', {
      requestId,
      userIdPrefix: user.id.slice(0, 8),
    });
    return {
      ok: true,
      status: 200,
      accepted: true,
      issue_number: null,
      issue_url: null,
    };
  }

  const hasTelegram = isFeedbackTelegramConfigured(config);
  const hasGitHub = isFeedbackGitHubConfigured(config);
  const scrub = inspectAndScrubForPublicIssue(input.title, input.message);

  // Evaluate GitHub eligibility before reserving submission quota so GitHub-only
  // deployments fail cleanly without burning user quota on undeliverable feedback.
  let githubSkipReason: string | null = null;
  let githubBlockedByMaturity = false;
  if (!hasGitHub) {
    githubSkipReason = 'not configured';
  } else if (!input.publish_public_issue) {
    githubSkipReason = 'user opted out (private)';
  } else if (scrub.hasSensitiveCredential) {
    githubSkipReason = `blocked sensitive pattern (${scrub.detectedCredentials.join(',')})`;
  } else {
    const maturity = await checkAccountMaturityForPublicIssue({
      supabase,
      user,
      nowMs,
    });
    if (!maturity.eligible) {
      githubSkipReason = maturity.reason;
      githubBlockedByMaturity = true;
    }
  }

  if (!hasTelegram && githubSkipReason !== null) {
    if (githubBlockedByMaturity) {
      return {
        ok: false,
        status: 422,
        code: 'FEEDBACK_ACCOUNT_TOO_NEW',
        message:
          'Public feedback requires an account older than 24 hours or at least 1 logged day.',
      };
    }
    return {
      ok: false,
      status: 422,
      code: 'FEEDBACK_PRIVATE_CHANNEL_UNAVAILABLE',
      message:
        'Private feedback channel is unavailable on this server and this report cannot be published publicly.',
    };
  }

  // Atomically reserve all submission buckets in ONE SQL transaction (zero sibling burn).
  // For GitHub-only deployments, include `feedback:github:global:d` in this same atomic call
  // so hitting the daily GitHub cap returns 429 with Retry-After and burns zero sibling buckets.
  const submissionBuckets: QuotaBucketSpec[] = [
    { key: `feedback:user:h:${user.id}`, limit: 3, windowMs: 60 * 60_000 },
    { key: `feedback:user:d:${user.id}`, limit: 5, windowMs: 24 * 60 * 60_000 },
    { key: 'feedback:global:h', limit: 25, windowMs: 60 * 60_000 },
  ];
  if (ipHash) {
    submissionBuckets.push({
      key: `feedback:ip:h:${ipHash}`,
      limit: 5,
      windowMs: 60 * 60_000,
    });
  }
  const reservedGithubCapAtomically = !hasTelegram && githubSkipReason === null;
  if (reservedGithubCapAtomically) {
    submissionBuckets.push({
      key: 'feedback:github:global:d',
      limit: 10,
      windowMs: 24 * 60 * 60_000,
    });
  }

  const quotaRes = await reserveRateLimitQuotas(
    supabase,
    submissionBuckets,
    nowMs,
  );
  if (!quotaRes.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'لقد وصلت للحد المسموح من البلاغات مؤقتًا — حاول لاحقًا.',
      headers: { 'Retry-After': String(Math.max(1, quotaRes.retryAfterSec)) },
    };
  }

  const effectiveTechInfo = input.include_tech_info ? input.tech_info : undefined;
  let githubSent = false;
  let issueNumber: number | null = null;
  let issueUrl: string | null = null;

  // 1. Optional public GitHub Issue (strictly PII-scrubbed, maturity & daily-cap gated)
  if (githubSkipReason === null) {
    let ghCapAllowed = reservedGithubCapAtomically;
    if (!reservedGithubCapAtomically) {
      const ghCap = await reserveRateLimitQuotas(
        supabase,
        [
          {
            key: 'feedback:github:global:d',
            limit: 10,
            windowMs: 24 * 60 * 60_000,
          },
        ],
        nowMs,
      );
      ghCapAllowed = ghCap.allowed;
    }
    if (!ghCapAllowed) {
      githubSkipReason = 'daily GitHub cap reached (10/24h)';
    } else {
      const repo = config.githubFeedbackRepo!;
      const token = config.githubFeedbackToken!;
      const issuePayload = buildPublicGitHubIssuePayload({
        category: input.category,
        scrubbedTitle: scrub.scrubbedTitle,
        scrubbedMessage: scrub.scrubbedMessage,
        techInfo: effectiveTechInfo,
      });

      try {
        const ghRes = await fetchImpl(
          `https://api.github.com/repos/${repo}/issues`,
          {
            method: 'POST',
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${token}`,
              'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': `Mohasba-Feedback-Bot/${APP_VERSION}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(issuePayload),
            signal: AbortSignal.timeout(FEEDBACK_UPSTREAM_TIMEOUT_MS),
          },
        );
        if (ghRes.ok) {
          const parsed = (await ghRes.json()) as {
            number?: number;
            html_url?: string;
          };
          issueNumber =
            typeof parsed.number === 'number' ? parsed.number : null;
          issueUrl =
            typeof parsed.html_url === 'string' ? parsed.html_url : null;
          githubSent = true;
        } else {
          githubSkipReason = `GitHub HTTP ${ghRes.status}`;
          console.warn('[Mohasba] GitHub feedback issue creation failed:', {
            requestId,
            status: ghRes.status,
          });
        }
      } catch (err) {
        githubSkipReason = 'GitHub request failed';
        console.warn('[Mohasba] GitHub feedback issue transport error:', {
          requestId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // 2. Private Telegram notification to server maintainer
  let telegramSent = false;
  if (hasTelegram) {
    const botToken = config.feedbackTelegramBotToken!;
    const chatId = config.feedbackTelegramChatId!;
    const htmlMessage = buildPrivateTelegramFeedbackHtml({
      category: input.category,
      username: user.username,
      displayName: user.displayName,
      userIdPrefix: user.id.slice(0, 8),
      title: input.title,
      message: input.message,
      techInfo: effectiveTechInfo,
      githubIssueUrl: issueUrl,
      githubStatusNote: githubSent ? null : githubSkipReason,
    });

    try {
      const tgRes = await fetchImpl(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text: htmlMessage,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          }),
          signal: AbortSignal.timeout(FEEDBACK_UPSTREAM_TIMEOUT_MS),
        },
      );
      if (tgRes.ok) {
        telegramSent = true;
      } else {
        console.warn('[Mohasba] Telegram feedback alert failed:', {
          requestId,
          status: tgRes.status,
        });
      }
    } catch (err) {
      console.warn('[Mohasba] Telegram feedback transport error:', {
        requestId,
        error: redactTelegramBotToken(
          err instanceof Error ? err.message : String(err),
        ),
      });
    }
  }

  if (!telegramSent && !githubSent) {
    return {
      ok: false,
      status: 502,
      code: 'FEEDBACK_DELIVERY_FAILED',
      message: 'تعذر إرسال البلاغ حاليًا — حاول مرة أخرى بعد قليل.',
    };
  }

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'feedback_submitted',
    request_id: requestId,
    summary: `Feedback submitted (${input.category}).`,
    context: {
      category: input.category,
      github_issue_number: issueNumber,
      telegram_sent: telegramSent,
      github_sent: githubSent,
      github_skip_reason: githubSent ? null : githubSkipReason,
    },
  });

  return {
    ok: true,
    status: 201,
    issue_number: issueNumber,
    issue_url: issueUrl,
  };
}
