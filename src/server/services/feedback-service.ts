import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildPrivateTelegramFeedbackHtml,
  buildPublicGitHubIssuePayload,
  inspectAndScrubForPublicIssue,
  redactCredentialsOnly,
  synthesizeFeedbackTitle,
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
import { getLiveRuntimeLimits } from './runtime-policy-cache';

const GITHUB_UPSTREAM_TIMEOUT_MS = 5_000;
const TELEGRAM_MEDIA_TIMEOUT_MS = 15_000;
const DELIVERY_LEASE_MS = 30_000;
export const FEEDBACK_MAX_IMAGE_BYTES = Math.floor(1.25 * 1024 * 1024);

export interface ValidatedFeedbackImage {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: 'png' | 'jpg' | 'webp';
  bytes: Uint8Array;
}

function redactTelegramBotToken(text: string): string {
  return text.replace(/bot[^/\s]+/gi, 'bot[REDACTED]');
}

/**
 * Validates image magic bytes strictly (never trusts client MIME or filename).
 */
export function detectValidatedImageMagic(
  bytes: Uint8Array,
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: 'png' | 'jpg' | 'webp' } | null {
  if (bytes.byteLength < 12 || bytes.byteLength > FEEDBACK_MAX_IMAGE_BYTES) {
    return null;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x50 &&
    bytes[11] === 0x42
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  return null;
}

export type FeedbackServiceResult =
  | {
      ok: true;
      status: 200 | 201;
      accepted?: true;
      report_id: string | null;
      issue_number: number | null;
      issue_url: string | null;
      telegram_delivered: boolean;
      telegram_delivery_in_progress?: boolean;
      already_submitted?: boolean;
    }
  | {
      ok: false;
      status: 400 | 422 | 429 | 502 | 503;
      code: string;
      message: string;
      headers?: Record<string, string>;
    };

async function loadUserProfileAndMaturity(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  maturityHours: number;
  nowMs: number;
}): Promise<{
  eligibleForPublicGithub: boolean;
  skipReason: string | null;
  profile: {
    birth_year: number | null;
    gender: 'male' | 'female' | null;
    telegram_handle: string | null;
    whatsapp_phone: string | null;
  };
}> {
  const { supabase, user, maturityHours, nowMs } = params;
  const [userRowRes, logRowRes] = await Promise.all([
    supabase
      .from('users')
      .select('created_at, birth_year, gender, telegram_handle, whatsapp_phone')
      .eq('id', user.id)
      .maybeSingle(),
    user.isOwner || maturityHours <= 0
      ? Promise.resolve({ data: [{ action_id: 'skip' }], error: null })
      : supabase
          .from('daily_logs')
          .select('action_id')
          .eq('user_id', user.id)
          .limit(1),
  ]);

  if (userRowRes.error) {
    throw new Error(`Failed reading user profile: ${userRowRes.error.message}`);
  }
  if (logRowRes.error) {
    throw new Error(`Failed reading user activity check: ${logRowRes.error.message}`);
  }

  const row = (userRowRes.data ?? {}) as Record<string, unknown>;
  const profile = {
    birth_year:
      typeof row.birth_year === 'number' ? Number(row.birth_year) : null,
    gender:
      row.gender === 'male' || row.gender === 'female'
        ? (row.gender as 'male' | 'female')
        : null,
    telegram_handle:
      typeof row.telegram_handle === 'string' ? row.telegram_handle : null,
    whatsapp_phone:
      typeof row.whatsapp_phone === 'string' ? row.whatsapp_phone : null,
  };

  if (user.isOwner || maturityHours <= 0) {
    return { eligibleForPublicGithub: true, skipReason: null, profile };
  }

  const createdAtRaw = row.created_at ? String(row.created_at) : null;
  const createdAtMs = createdAtRaw ? Date.parse(createdAtRaw) : NaN;
  const isOldEnough =
    Number.isFinite(createdAtMs) &&
    nowMs - createdAtMs >= maturityHours * 60 * 60_000;
  const hasDailyLogs =
    Array.isArray(logRowRes.data) && logRowRes.data.length > 0;

  if (isOldEnough || hasDailyLogs) {
    return { eligibleForPublicGithub: true, skipReason: null, profile };
  }
  return {
    eligibleForPublicGithub: false,
    skipReason: `new account (<${maturityHours}h & 0 logs)`,
    profile,
  };
}

async function sendTelegramReportAndImages(params: {
  botToken: string;
  chatId: string;
  htmlMessage: string;
  images: readonly ValidatedFeedbackImage[];
  requestId: string;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  const { botToken, chatId, htmlMessage, images, requestId, fetchImpl } = params;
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
        signal: AbortSignal.timeout(TELEGRAM_MEDIA_TIMEOUT_MS),
      },
    );
    if (!tgRes.ok) {
      console.warn('[Mohasba] Telegram feedback text alert failed:', {
        requestId,
        status: tgRes.status,
      });
      return false;
    }

    const parsedMsg = (await tgRes.json().catch(() => null)) as {
      result?: { message_id?: number };
    } | null;
    const replyToId = parsedMsg?.result?.message_id;

    if (images.length === 0) {
      return true;
    }

    if (images.length === 1) {
      const img = images[0]!;
      const fd = new FormData();
      fd.append('chat_id', chatId);
      if (replyToId) fd.append('reply_to_message_id', String(replyToId));
      fd.append(
        'photo',
        new Blob([img.bytes as BlobPart], { type: img.mimeType }),
        `screenshot_1.${img.ext}`,
      );
      const photoRes = await fetchImpl(
        `https://api.telegram.org/bot${botToken}/sendPhoto`,
        {
          method: 'POST',
          body: fd,
          signal: AbortSignal.timeout(TELEGRAM_MEDIA_TIMEOUT_MS),
        },
      );
      if (!photoRes.ok) {
        console.warn('[Mohasba] Telegram sendPhoto failed:', {
          requestId,
          status: photoRes.status,
        });
        return false;
      }
      return true;
    }

    // 2..5 images via sendMediaGroup
    const fd = new FormData();
    fd.append('chat_id', chatId);
    if (replyToId) fd.append('reply_to_message_id', String(replyToId));
    const mediaMeta = images.map((img, idx) => {
      const attachName = `photo_${idx}`;
      fd.append(
        attachName,
        new Blob([img.bytes as BlobPart], { type: img.mimeType }),
        `screenshot_${idx + 1}.${img.ext}`,
      );
      return {
        type: 'photo',
        media: `attach://${attachName}`,
      };
    });
    fd.append('media', JSON.stringify(mediaMeta));

    const mediaRes = await fetchImpl(
      `https://api.telegram.org/bot${botToken}/sendMediaGroup`,
      {
        method: 'POST',
        body: fd,
        signal: AbortSignal.timeout(TELEGRAM_MEDIA_TIMEOUT_MS),
      },
    );
    if (!mediaRes.ok) {
      console.warn('[Mohasba] Telegram sendMediaGroup failed:', {
        requestId,
        status: mediaRes.status,
      });
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[Mohasba] Telegram feedback transport error:', {
      requestId,
      error: redactTelegramBotToken(
        err instanceof Error ? err.message : String(err),
      ),
    });
    return false;
  }
}

export async function createGitHubIssueForFeedback(params: {
  config: RuntimeConfig;
  category: FeedbackSubmissionInput['category'];
  title: string;
  message: string;
  techInfo?: FeedbackSubmissionInput['tech_info'];
  requestId: string;
  fetchImpl: typeof fetch;
}): Promise<
  | { ok: true; issueNumber: number | null; issueUrl: string | null }
  | { ok: false; reason: string }
> {
  const { config, category, title, message, techInfo, requestId, fetchImpl } =
    params;
  const scrub = inspectAndScrubForPublicIssue(title, message);
  if (scrub.hasSensitiveCredential) {
    return {
      ok: false,
      reason: `blocked sensitive pattern (${scrub.detectedCredentials.join(',')})`,
    };
  }
  const issuePayload = buildPublicGitHubIssuePayload({
    category,
    scrubbedTitle: scrub.scrubbedTitle,
    scrubbedMessage: scrub.scrubbedMessage,
    techInfo,
  });

  try {
    const ghRes = await fetchImpl(
      `https://api.github.com/repos/${config.githubFeedbackRepo!}/issues`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${config.githubFeedbackToken!}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': `Mohasba-Feedback-Bot/${APP_VERSION}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(issuePayload),
        signal: AbortSignal.timeout(GITHUB_UPSTREAM_TIMEOUT_MS),
      },
    );
    if (!ghRes.ok) {
      console.warn('[Mohasba] GitHub feedback issue creation failed:', {
        requestId,
        status: ghRes.status,
      });
      return { ok: false, reason: `GitHub HTTP ${ghRes.status}` };
    }
    const parsed = (await ghRes.json()) as {
      number?: number;
      html_url?: string;
    };
    return {
      ok: true,
      issueNumber: typeof parsed.number === 'number' ? parsed.number : null,
      issueUrl: typeof parsed.html_url === 'string' ? parsed.html_url : null,
    };
  } catch (err) {
    console.warn('[Mohasba] GitHub feedback issue transport error:', {
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: 'GitHub request failed' };
  }
}

export async function submitUserFeedback(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  ipHash: string | null;
  input: FeedbackSubmissionInput;
  images?: readonly ValidatedFeedbackImage[];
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
    images = [],
    requestId,
    nowMs = Date.now(),
    fetchImpl = fetch,
  } = params;

  const { limits } = await getLiveRuntimeLimits({ supabase, config, nowMs });

  if (!limits.feedback_enabled || !isFeedbackConfigured(config)) {
    return {
      ok: false,
      status: 503,
      code: 'FEEDBACK_NOT_CONFIGURED',
      message: 'نظام البلاغات غير مفعّل حاليًا على هذا الخادم.',
    };
  }

  // Silent honeypot absorption
  if (input.website && input.website.trim().length > 0) {
    console.warn('[Mohasba] Feedback honeypot triggered:', {
      requestId,
      userIdPrefix: user.id.slice(0, 8),
    });
    return {
      ok: true,
      status: 200,
      accepted: true,
      report_id: null,
      issue_number: null,
      issue_url: null,
      telegram_delivered: true,
    };
  }

  if (images.length > limits.feedback_max_images) {
    return {
      ok: false,
      status: 400,
      code: 'TOO_MANY_IMAGES',
      message: `الحد الأقصى للصور المرفقة هو ${limits.feedback_max_images} صور.`,
    };
  }

  const rawTitle = (input.title ?? '').trim();
  const rawMessage = (input.message ?? '').trim();
  if (rawTitle.length === 0 && rawMessage.length === 0 && images.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'EMPTY_FEEDBACK',
      message: 'اكتب عنوانًا أو تفاصيل أو أرفق صورة قبل إرسال البلاغ.',
    };
  }

  const effectiveTitle = synthesizeFeedbackTitle(
    input.category,
    rawTitle,
    rawMessage,
    images.length,
  );
  const scrub = inspectAndScrubForPublicIssue(effectiveTitle, rawMessage);

  // Redact credentials BEFORE persisting to DB AND BEFORE sending to Telegram
  const safeDbTitle = redactCredentialsOnly(effectiveTitle).slice(0, 140);
  const safeDbMessage = redactCredentialsOnly(rawMessage).slice(0, 2000);

  const hasTelegram = isFeedbackTelegramConfigured(config);
  const hasGitHub = isFeedbackGitHubConfigured(config);
  const effectiveTechInfo = input.include_tech_info ? input.tech_info : undefined;

  // Determine permanent immutable GitHub block reason (honors legacy v2.5.2 opt-out + credentials)
  let githubBlockReason: 'user_opt_out' | 'credential_detected' | null = null;
  if (input.publish_public_issue === false) {
    githubBlockReason = 'user_opt_out';
  } else if (scrub.hasSensitiveCredential) {
    githubBlockReason = 'credential_detected';
  }

  // Idempotent retry lookup if client_request_id was provided
  const nowIso = new Date(nowMs).toISOString();
  const staleLeaseIso = new Date(nowMs - DELIVERY_LEASE_MS).toISOString();
  let reportId: string | null = null;
  let existingRow: Record<string, unknown> | null = null;
  let insertedFresh = false;

  if (input.client_request_id) {
    const existingCheck = await supabase
      .from('user_feedback_reports')
      .select(
        'id, category, title, message, tech_info, github_issue_number, github_issue_url, github_delivery_state, telegram_delivery_state, telegram_delivery_claimed_at',
      )
      .eq('user_id', user.id)
      .eq('client_request_id', input.client_request_id)
      .maybeSingle();
    if (!existingCheck.error && existingCheck.data) {
      existingRow = existingCheck.data as Record<string, unknown>;
      reportId = String(existingRow.id);
    }
  }

  const { eligibleForPublicGithub, skipReason: maturitySkipReason, profile } =
    await loadUserProfileAndMaturity({
      supabase,
      user,
      maturityHours: limits.feedback_github_maturity_hours,
      nowMs,
    });

  if (!existingRow) {
    const submissionBuckets: QuotaBucketSpec[] = [
      {
        key: `feedback:user:h:${user.id}`,
        limit: limits.feedback_user_hourly_max,
        windowMs: 60 * 60_000,
      },
      {
        key: `feedback:user:d:${user.id}`,
        limit: limits.feedback_user_daily_max,
        windowMs: 24 * 60 * 60_000,
      },
      {
        key: 'feedback:global:h',
        limit: limits.feedback_global_hourly_max,
        windowMs: 60 * 60_000,
      },
    ];
    if (ipHash) {
      submissionBuckets.push({
        key: `feedback:ip:h:${ipHash}`,
        limit: Math.max(5, limits.feedback_user_hourly_max * 2),
        windowMs: 60 * 60_000,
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

    const insertRes = await supabase
      .from('user_feedback_reports')
      .insert({
        user_id: user.id,
        client_request_id: input.client_request_id ?? null,
        category: input.category,
        title: safeDbTitle,
        message: safeDbMessage,
        tech_info: effectiveTechInfo ?? null,
        status: 'new',
        github_block_reason: githubBlockReason,
        github_delivery_state: githubBlockReason ? 'blocked' : 'none',
        image_count: images.length,
        telegram_delivery_state: hasTelegram ? 'pending' : 'delivered',
        user_unread_count: 0,
        owner_unread_count: 1,
      })
      .select(
        'id, github_issue_number, github_issue_url, github_delivery_state, telegram_delivery_state',
      )
      .maybeSingle();

    if (insertRes.error) {
      // Handle race on UNIQUE (user_id, client_request_id)
      if (
        input.client_request_id &&
        (insertRes.error.code === '23505' ||
          insertRes.error.message.includes('user_feedback_reports_client_req_uidx'))
      ) {
        const raceCheck = await supabase
          .from('user_feedback_reports')
          .select(
            'id, category, title, message, tech_info, github_issue_number, github_issue_url, github_delivery_state, telegram_delivery_state, telegram_delivery_claimed_at',
          )
          .eq('user_id', user.id)
          .eq('client_request_id', input.client_request_id)
          .maybeSingle();
        if (raceCheck.data) {
          existingRow = raceCheck.data as Record<string, unknown>;
          reportId = String(existingRow.id);
        }
      }
      if (!reportId) {
        throw new Error(`Failed saving feedback report: ${insertRes.error.message}`);
      }
    } else if (insertRes.data) {
      reportId = String((insertRes.data as Record<string, unknown>).id);
      insertedFresh = true;
    }
  }

  let issueNumber: number | null = existingRow?.github_issue_number
    ? Number(existingRow.github_issue_number)
    : null;
  let issueUrl: string | null = existingRow?.github_issue_url
    ? String(existingRow.github_issue_url)
    : null;
  let telegramDelivered =
    existingRow?.telegram_delivery_state === 'delivered';

  // Decide GitHub auto-publish eligibility
  const combinedScrubbedLen =
    `${scrub.scrubbedTitle} ${scrub.scrubbedMessage}`.trim().length;
  let githubSkipReason: string | null = null;
  if (!hasGitHub) githubSkipReason = 'not configured';
  else if (!limits.feedback_github_auto_publish)
    githubSkipReason = 'auto-publish disabled by owner';
  else if (githubBlockReason === 'user_opt_out')
    githubSkipReason = 'user opted out (private)';
  else if (githubBlockReason === 'credential_detected')
    githubSkipReason = 'blocked sensitive pattern';
  else if (combinedScrubbedLen < 15)
    githubSkipReason = 'short/image-only report (owner inbox + telegram)';
  else if (!eligibleForPublicGithub)
    githubSkipReason = maturitySkipReason ?? 'account maturity gate';
  else if (limits.feedback_github_daily_max <= 0)
    githubSkipReason = 'daily GitHub cap set to 0';

  const shouldAttemptGithub =
    insertedFresh && githubSkipReason === null && reportId !== null;
  const shouldAttemptTelegram =
    hasTelegram && !telegramDelivered && reportId !== null;

  // Claim delivery leases atomically before external network I/O
  const [ghClaim, tgClaim] = await Promise.all([
    shouldAttemptGithub
      ? supabase
          .from('user_feedback_reports')
          .update({
            github_delivery_state: 'delivering',
            github_delivery_claimed_at: nowIso,
          })
          .eq('id', reportId!)
          .in('github_delivery_state', ['none', 'failed'])
          .select('id')
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    shouldAttemptTelegram
      ? supabase
          .from('user_feedback_reports')
          .update({
            telegram_delivery_state: 'delivering',
            telegram_delivery_claimed_at: nowIso,
          })
          .eq('id', reportId!)
          .or(
            `telegram_delivery_state.in.(pending,failed),and(telegram_delivery_state.eq.delivering,telegram_delivery_claimed_at.lt.${staleLeaseIso})`,
          )
          .select('id')
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (ghClaim.error) {
    console.warn('[Mohasba] Feedback GitHub lease claim error:', {
      requestId,
      message: ghClaim.error.message,
    });
  }
  if (tgClaim.error) {
    console.warn('[Mohasba] Feedback Telegram lease claim error:', {
      requestId,
      message: tgClaim.error.message,
    });
  }
  const ghClaimed = Boolean(ghClaim.data);
  const tgClaimed = Boolean(tgClaim.data);
  const telegramInProgress =
    !insertedFresh &&
    !tgClaimed &&
    existingRow?.telegram_delivery_state === 'delivering';

  const persistedCategory =
    !insertedFresh &&
    typeof existingRow?.category === 'string' &&
    (existingRow.category === 'bug' ||
      existingRow.category === 'enhancement' ||
      existingRow.category === 'feedback')
      ? existingRow.category
      : input.category;
  const persistedTitle =
    !insertedFresh && typeof existingRow?.title === 'string'
      ? existingRow.title
      : safeDbTitle;
  const persistedMessage =
    !insertedFresh && typeof existingRow?.message === 'string'
      ? existingRow.message
      : safeDbMessage;
  const persistedTechInfo =
    !insertedFresh && existingRow?.tech_info && typeof existingRow.tech_info === 'object'
      ? (existingRow.tech_info as FeedbackSubmissionInput['tech_info'])
      : effectiveTechInfo;

  // Execute 5s-bounded GitHub step first (when claimed) so Telegram receives the live issue URL or skip note
  if (ghClaimed) {
    try {
      const ghCap = await reserveRateLimitQuotas(
        supabase,
        [
          {
            key: 'feedback:github:global:d',
            limit: limits.feedback_github_daily_max,
            windowMs: 24 * 60 * 60_000,
          },
        ],
        nowMs,
      );
      if (!ghCap.allowed) {
        githubSkipReason = `daily GitHub cap reached (${limits.feedback_github_daily_max}/24h)`;
        await supabase
          .from('user_feedback_reports')
          .update({ github_delivery_state: 'none' })
          .eq('id', reportId!);
      } else {
        const res = await createGitHubIssueForFeedback({
          config,
          category: input.category,
          title: safeDbTitle,
          message: safeDbMessage,
          techInfo: effectiveTechInfo,
          requestId,
          fetchImpl,
        });
        if (res.ok) {
          issueNumber = res.issueNumber;
          issueUrl = res.issueUrl;
          await supabase
            .from('user_feedback_reports')
            .update({
              github_delivery_state: 'published',
              github_issue_number: res.issueNumber,
              github_issue_url: res.issueUrl,
              github_issue_state: 'open',
              github_synced_at: new Date().toISOString(),
            })
            .eq('id', reportId!);
        } else {
          githubSkipReason = res.reason;
          await supabase
            .from('user_feedback_reports')
            .update({ github_delivery_state: 'failed' })
            .eq('id', reportId!);
        }
      }
    } catch (err) {
      githubSkipReason = err instanceof Error ? err.message : 'GitHub error';
      await supabase
        .from('user_feedback_reports')
        .update({ github_delivery_state: 'failed' })
        .eq('id', reportId!);
    }
  }

  if (tgClaimed) {
    try {
      const htmlMessage = buildPrivateTelegramFeedbackHtml({
        category: persistedCategory,
        username: user.username,
        displayName: user.displayName,
        userIdPrefix: user.id.slice(0, 8),
        birthYear: profile.birth_year,
        gender: profile.gender,
        telegramHandle: profile.telegram_handle,
        whatsappPhone: profile.whatsapp_phone,
        imageCount: images.length,
        reportIdPrefix: reportId!.slice(0, 8),
        title: persistedTitle,
        message: persistedMessage,
        techInfo: persistedTechInfo,
        githubIssueUrl: issueUrl,
        githubStatusNote: githubSkipReason,
      });
      const ok = await sendTelegramReportAndImages({
        botToken: config.feedbackTelegramBotToken!,
        chatId: config.feedbackTelegramChatId!,
        htmlMessage,
        images,
        requestId,
        fetchImpl,
      });
      await supabase
        .from('user_feedback_reports')
        .update({
          telegram_delivery_state: ok ? 'delivered' : 'failed',
          updated_at: new Date().toISOString(),
        })
        .eq('id', reportId!);
      telegramDelivered = ok;
    } catch {
      telegramDelivered = false;
      await supabase
        .from('user_feedback_reports')
        .update({
          telegram_delivery_state: 'failed',
          updated_at: new Date().toISOString(),
        })
        .eq('id', reportId!);
    }
  }

  if (insertedFresh) {
    await writeAuditLog(supabase, {
      user_id: user.id,
      level: 'INFO',
      category: 'SYSTEM',
      event_name: 'feedback_submitted',
      request_id: requestId,
      summary: `Feedback submitted (${input.category}).`,
      context: {
        report_id: reportId,
        category: input.category,
        image_count: images.length,
        github_issue_number: issueNumber,
        telegram_delivered: telegramDelivered,
        github_skip_reason: issueNumber ? null : githubSkipReason,
      },
    });
  }

  return {
    ok: true,
    status: insertedFresh ? 201 : 200,
    report_id: reportId,
    issue_number: issueNumber,
    issue_url: issueUrl,
    telegram_delivered: telegramDelivered,
    ...(telegramInProgress ? { telegram_delivery_in_progress: true } : {}),
    already_submitted: !insertedFresh,
  };
}
