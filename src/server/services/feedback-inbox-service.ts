import type { SupabaseClient } from '@supabase/supabase-js';
import {
  escapeTelegramHtml,
  formatEscapedTelegramSegment,
  redactCredentialsOnly,
  type FeedbackMessageItem,
  type FeedbackReportSummary,
  type FeedbackStatus,
  type FeedbackTechInfo,
} from '@/domain/feedback';
import { APP_VERSION } from '@/domain/changelog';
import { reserveRateLimitQuotas, type AuthenticatedUser } from '../access/guard';
import {
  isFeedbackGitHubConfigured,
  isFeedbackTelegramConfigured,
  type RuntimeConfig,
} from '../config';
import { ServiceError } from '../errors';
import { publishUserRealtimeEvent } from './realtime/event-bus';
import { createGitHubIssueForFeedback } from './feedback-service';

const GITHUB_SYNC_TTL_MS = 5 * 60_000;
const GITHUB_SYNC_TIMEOUT_MS = 2_000;
const GITHUB_SYNC_MAX_PER_REQUEST = 5;

function mapReportRow(
  row: Record<string, unknown>,
  userMeta?: Record<string, unknown>,
): FeedbackReportSummary {
  return {
    id: String(row.id),
    user_id: row.user_id ? String(row.user_id) : undefined,
    username: userMeta?.username ? String(userMeta.username) : undefined,
    display_name:
      userMeta && 'display_name' in userMeta
        ? (userMeta.display_name ? String(userMeta.display_name) : null)
        : undefined,
    birth_year:
      typeof userMeta?.birth_year === 'number'
        ? Number(userMeta.birth_year)
        : null,
    gender:
      userMeta?.gender === 'male' || userMeta?.gender === 'female'
        ? (userMeta.gender as 'male' | 'female')
        : null,
    telegram_handle:
      typeof userMeta?.telegram_handle === 'string'
        ? userMeta.telegram_handle
        : null,
    whatsapp_phone:
      typeof userMeta?.whatsapp_phone === 'string'
        ? userMeta.whatsapp_phone
        : null,
    category: row.category as FeedbackReportSummary['category'],
    title: String(row.title ?? ''),
    message: String(row.message ?? ''),
    tech_info: (row.tech_info as FeedbackTechInfo | null) ?? null,
    status: row.status as FeedbackStatus,
    github_block_reason:
      row.github_block_reason === 'user_opt_out' ||
      row.github_block_reason === 'credential_detected'
        ? row.github_block_reason
        : null,
    github_issue_number:
      typeof row.github_issue_number === 'number'
        ? Number(row.github_issue_number)
        : null,
    github_issue_url: row.github_issue_url ? String(row.github_issue_url) : null,
    github_issue_state:
      row.github_issue_state === 'open' || row.github_issue_state === 'closed'
        ? row.github_issue_state
        : null,
    image_count: Number(row.image_count ?? 0),
    telegram_delivery_state: (row.telegram_delivery_state ??
      'pending') as FeedbackReportSummary['telegram_delivery_state'],
    user_unread_count: Number(row.user_unread_count ?? 0),
    owner_unread_count: Number(row.owner_unread_count ?? 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function mapMessageRow(row: Record<string, unknown>): FeedbackMessageItem {
  return {
    id: String(row.id),
    report_id: String(row.report_id),
    sender_role: row.sender_role === 'owner' ? 'owner' : 'user',
    body: String(row.body ?? ''),
    created_at: String(row.created_at),
  };
}

/**
 * Bounded, cached GitHub issue state sync (<= 5 open issues, 2s total budget).
 * Always stamps `github_synced_at` even on failure to prevent repeated latency stampedes.
 */
async function syncStaleGitHubStatesBounded(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  rows: Array<Record<string, unknown>>;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const { supabase, config, rows, fetchImpl = fetch } = params;
  if (!isFeedbackGitHubConfigured(config)) return;

  const nowMs = Date.now();
  const stale = rows
    .filter((r) => {
      if (typeof r.github_issue_number !== 'number') return false;
      if (r.github_issue_state === 'closed') return false;
      const syncedAt = r.github_synced_at
        ? Date.parse(String(r.github_synced_at))
        : 0;
      return !Number.isFinite(syncedAt) || nowMs - syncedAt >= GITHUB_SYNC_TTL_MS;
    })
    .slice(0, GITHUB_SYNC_MAX_PER_REQUEST);

  if (stale.length === 0) return;

  const repo = config.githubFeedbackRepo!;
  const token = config.githubFeedbackToken!;
  const nowIso = new Date(nowMs).toISOString();

  await Promise.allSettled(
    stale.map(async (row) => {
      const id = String(row.id);
      const issueNum = Number(row.github_issue_number);
      let nextGhState: 'open' | 'closed' | null = null;
      try {
        const res = await fetchImpl(
          `https://api.github.com/repos/${repo}/issues/${issueNum}`,
          {
            method: 'GET',
            headers: {
              Accept: 'application/vnd.github+json',
              Authorization: `Bearer ${token}`,
              'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': `Mohasba-Feedback-Bot/${APP_VERSION}`,
            },
            signal: AbortSignal.timeout(GITHUB_SYNC_TIMEOUT_MS),
          },
        );
        if (res.ok) {
          const body = (await res.json()) as { state?: string };
          if (body.state === 'open' || body.state === 'closed') {
            nextGhState = body.state;
          }
        }
      } catch {
        // Silent degrade; still stamp github_synced_at below
      }

      const updates: Record<string, unknown> = { github_synced_at: nowIso };
      if (nextGhState) {
        updates.github_issue_state = nextGhState;
        row.github_issue_state = nextGhState;
        if (
          nextGhState === 'closed' &&
          row.status !== 'resolved' &&
          row.status !== 'closed'
        ) {
          updates.status = 'closed';
          row.status = 'closed';
        }
      }
      await supabase
        .from('user_feedback_reports')
        .update(updates)
        .eq('id', id);
    }),
  );
}

export async function listUserFeedbackReports(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  userId: string;
  page?: number;
  limit?: number;
}): Promise<{
  reports: FeedbackReportSummary[];
  total: number;
  page: number;
  has_more: boolean;
  unread_total: number;
}> {
  const { supabase, config, userId } = params;
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 25)));
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  const [listRes, unreadRes] = await Promise.all([
    supabase
      .from('user_feedback_reports')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .range(from, to),
    supabase
      .from('user_feedback_reports')
      .select('user_unread_count')
      .eq('user_id', userId)
      .gt('user_unread_count', 0),
  ]);

  if (listRes.error) {
    throw new Error(`Failed loading feedback reports: ${listRes.error.message}`);
  }

  const rows = (listRes.data ?? []) as Array<Record<string, unknown>>;
  await syncStaleGitHubStatesBounded({ supabase, config, rows });

  const total = typeof listRes.count === 'number' ? listRes.count : rows.length;
  const unreadTotal = ((unreadRes.data ?? []) as Array<{ user_unread_count?: number }>).reduce(
    (sum, r) => sum + Number(r.user_unread_count ?? 0),
    0,
  );

  return {
    reports: rows.map((r) => mapReportRow(r)),
    total,
    page,
    has_more: from + rows.length < total,
    unread_total: unreadTotal,
  };
}

export async function getFeedbackReportDetail(params: {
  supabase: SupabaseClient;
  reportId: string;
  requester: AuthenticatedUser;
  ownerScope: boolean;
}): Promise<{ report: FeedbackReportSummary; messages: FeedbackMessageItem[] }> {
  const { supabase, reportId, requester, ownerScope } = params;

  const { data: reportRow, error: repErr } = await supabase
    .from('user_feedback_reports')
    .select('*')
    .eq('id', reportId)
    .maybeSingle();

  if (repErr) {
    throw new Error(`Failed loading feedback report: ${repErr.message}`);
  }
  if (!reportRow) {
    throw new ServiceError(404, 'REPORT_NOT_FOUND', 'البلاغ غير موجود.');
  }
  const row = reportRow as Record<string, unknown>;
  if (!ownerScope && String(row.user_id) !== requester.id) {
    throw new ServiceError(403, 'FORBIDDEN', 'لا تملك صلاحية عرض هذا البلاغ.');
  }

  const [msgsRes, userMetaRes] = await Promise.all([
    supabase
      .from('feedback_messages')
      .select('id, report_id, sender_role, body, created_at')
      .eq('report_id', reportId)
      .order('created_at', { ascending: true })
      .limit(50),
    ownerScope
      ? supabase
          .from('users')
          .select('id, username, display_name, birth_year, gender, telegram_handle, whatsapp_phone')
          .eq('id', String(row.user_id))
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (msgsRes.error) {
    throw new Error(`Failed loading feedback messages: ${msgsRes.error.message}`);
  }

  return {
    report: mapReportRow(
      row,
      (userMetaRes.data as Record<string, unknown> | null) ?? undefined,
    ),
    messages: ((msgsRes.data ?? []) as Array<Record<string, unknown>>).map(
      mapMessageRow,
    ),
  };
}

export async function listOwnerFeedbackReports(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  status?: FeedbackStatus | 'all';
  page?: number;
  limit?: number;
}): Promise<{
  reports: FeedbackReportSummary[];
  total: number;
  page: number;
  has_more: boolean;
}> {
  const { supabase, config, status = 'all' } = params;
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 25)));
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  let query = supabase
    .from('user_feedback_reports')
    .select('*', { count: 'exact' })
    .order('updated_at', { ascending: false })
    .range(from, to);

  if (status !== 'all') {
    query = query.eq('status', status);
  }

  const listRes = await query;
  if (listRes.error) {
    throw new Error(`Failed loading owner feedback inbox: ${listRes.error.message}`);
  }

  const rows = (listRes.data ?? []) as Array<Record<string, unknown>>;
  await syncStaleGitHubStatesBounded({ supabase, config, rows });

  const userIds = Array.from(new Set(rows.map((r) => String(r.user_id))));
  const usersById = new Map<string, Record<string, unknown>>();
  if (userIds.length > 0) {
    const uRes = await supabase
      .from('users')
      .select('id, username, display_name, birth_year, gender, telegram_handle, whatsapp_phone')
      .in('id', userIds);
    if (!uRes.error) {
      for (const u of (uRes.data ?? []) as Array<Record<string, unknown>>) {
        usersById.set(String(u.id), u);
      }
    }
  }

  const total = typeof listRes.count === 'number' ? listRes.count : rows.length;
  return {
    reports: rows.map((r) => mapReportRow(r, usersById.get(String(r.user_id)))),
    total,
    page,
    has_more: from + rows.length < total,
  };
}

export async function postUserFeedbackFollowUp(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  reportId: string;
  body: string;
  fetchImpl?: typeof fetch;
}): Promise<{ message_id: string; status: FeedbackStatus; created_at: string }> {
  const { supabase, config, user, reportId, body, fetchImpl = fetch } = params;

  const quota = await reserveRateLimitQuotas(supabase, [
    { key: `feedback_msg:user:h:${user.id}`, limit: 5, windowMs: 60 * 60_000 },
  ]);
  if (!quota.allowed) {
    throw new ServiceError(
      429,
      'RATE_LIMITED',
      'وصلت للحد المسموح من رسائل المتابعة في الساعة — حاول لاحقًا.',
    );
  }

  const safeBody = redactCredentialsOnly(body.trim()).slice(0, 1500);
  const { data, error } = await supabase.rpc('append_feedback_message_atomic', {
    p_report_id: reportId,
    p_sender_role: 'user',
    p_sender_user_id: user.id,
    p_body: safeBody,
    p_new_status: null,
    p_max_messages: 20,
  });

  if (error) {
    const code = (error as { code?: string }).code;
    if (code === 'P0404') throw new ServiceError(404, 'REPORT_NOT_FOUND', 'البلاغ غير موجود.');
    if (code === 'P0403') throw new ServiceError(403, 'FORBIDDEN', 'لا تملك صلاحية الرد على هذا البلاغ.');
    if (code === 'P0409') throw new ServiceError(409, 'REPORT_CLOSED', 'تم إغلاق هذا البلاغ ولا يقبل ردودًا جديدة.');
    if (code === 'P0422') throw new ServiceError(422, 'MAX_MESSAGES_REACHED', 'تم الوصول للحد الأقصى للرسائل في هذا البلاغ.');
    throw new Error(`Failed appending user feedback reply: ${error.message}`);
  }

  const row = (data ?? {}) as Record<string, unknown>;

  if (isFeedbackTelegramConfigured(config)) {
    const safeSender = escapeTelegramHtml(
      user.displayName ? `${user.displayName} (@${user.username})` : `@${user.username}`,
    );
    const tgHtml = `<b>[Mohasba Follow-up #${escapeTelegramHtml(reportId.slice(0, 8))}]</b>\n<b>From:</b> ${safeSender}\n\n${formatEscapedTelegramSegment(safeBody, 3000)}`;
    void fetchImpl(
      `https://api.telegram.org/bot${config.feedbackTelegramBotToken!}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: config.feedbackTelegramChatId!,
          text: tgHtml,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(5_000),
      },
    ).catch(() => {});
  }

  return {
    message_id: String(row.message_id),
    status: row.status as FeedbackStatus,
    created_at: String(row.created_at),
  };
}

export async function postOwnerFeedbackReplyOrStatus(params: {
  supabase: SupabaseClient;
  owner: AuthenticatedUser;
  reportId: string;
  body?: string | null;
  status?: FeedbackStatus | null;
}): Promise<{
  message_id: string | null;
  status: FeedbackStatus;
  user_unread_count: number;
  created_at: string;
}> {
  const { supabase, owner, reportId, body, status } = params;
  const cleanBody = body && body.trim().length > 0 ? body.trim().slice(0, 1500) : null;

  const { data, error } = await supabase.rpc('append_feedback_message_atomic', {
    p_report_id: reportId,
    p_sender_role: 'owner',
    p_sender_user_id: owner.id,
    p_body: cleanBody,
    p_new_status: status ?? null,
    p_max_messages: 30,
  });

  if (error) {
    const code = (error as { code?: string }).code;
    if (code === 'P0404') throw new ServiceError(404, 'REPORT_NOT_FOUND', 'البلاغ غير موجود.');
    if (code === 'P0422') throw new ServiceError(422, 'MAX_MESSAGES_REACHED', 'تم الوصول للحد الأقصى للرسائل.');
    throw new Error(`Failed owner feedback update: ${error.message}`);
  }

  const row = (data ?? {}) as Record<string, unknown>;
  const reportOwnerId = String(row.report_owner_id ?? '');
  const unreadCount = Number(row.user_unread_count ?? 0);

  if (reportOwnerId) {
    publishUserRealtimeEvent(reportOwnerId, {
      kind: 'feedback_update',
      reportId,
      unreadCount,
      ts: Date.now(),
    });
  }

  return {
    message_id: row.message_id ? String(row.message_id) : null,
    status: row.status as FeedbackStatus,
    user_unread_count: unreadCount,
    created_at: String(row.created_at),
  };
}

export async function markFeedbackReportRead(params: {
  supabase: SupabaseClient;
  reportId: string;
  readerRole: 'user' | 'owner';
  userId: string;
}): Promise<number> {
  const { supabase, reportId, readerRole, userId } = params;
  const { data, error } = await supabase.rpc('mark_feedback_read_atomic', {
    p_report_id: reportId,
    p_reader_role: readerRole,
    p_user_id: userId,
  });
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === 'P0404') throw new ServiceError(404, 'REPORT_NOT_FOUND', 'البلاغ غير موجود.');
    if (code === 'P0403') throw new ServiceError(403, 'FORBIDDEN', 'لا تملك صلاحية هذا البلاغ.');
    throw new Error(`Failed marking feedback read: ${error.message}`);
  }
  return Number(data ?? 0);
}

/**
 * Manual owner publish to GitHub Issues. Strictly enforces immutable `github_block_reason`
 * (may bypass maturity/daily-cap ONLY, never user opt-out or detected credentials).
 */
export async function ownerPublishReportToGitHub(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  reportId: string;
  requestId: string;
  fetchImpl?: typeof fetch;
}): Promise<{ issue_number: number | null; issue_url: string | null }> {
  const { supabase, config, reportId, requestId, fetchImpl = fetch } = params;
  if (!isFeedbackGitHubConfigured(config)) {
    throw new ServiceError(503, 'GITHUB_NOT_CONFIGURED', 'ربط GitHub Issues غير مفعّل على هذا الخادم.');
  }

  const nowIso = new Date().toISOString();
  const staleLeaseIso = new Date(Date.now() - 30_000).toISOString();

  // Atomically claim GitHub delivery ONLY when not published and not permanently blocked
  const claimRes = await supabase
    .from('user_feedback_reports')
    .update({
      github_delivery_state: 'delivering',
      github_delivery_claimed_at: nowIso,
    })
    .eq('id', reportId)
    .is('github_block_reason', null)
    .is('github_issue_number', null)
    .or(
      `github_delivery_state.in.(none,failed),and(github_delivery_state.eq.delivering,github_delivery_claimed_at.lt.${staleLeaseIso})`,
    )
    .select('id, category, title, message, tech_info')
    .maybeSingle();

  if (claimRes.error) {
    throw new Error(`Failed claiming GitHub publish: ${claimRes.error.message}`);
  }

  if (!claimRes.data) {
    // Check exact reason to return a clear status
    const current = await supabase
      .from('user_feedback_reports')
      .select('github_block_reason, github_issue_number, github_issue_url, github_delivery_state')
      .eq('id', reportId)
      .maybeSingle();
    if (!current.data) {
      throw new ServiceError(404, 'REPORT_NOT_FOUND', 'البلاغ غير موجود.');
    }
    const r = current.data as Record<string, unknown>;
    if (r.github_block_reason) {
      throw new ServiceError(
        403,
        'GITHUB_PERMANENTLY_BLOCKED',
        r.github_block_reason === 'user_opt_out'
          ? 'هذا البلاغ محجوب دائمًا من النشر العام بناءً على اختيار المستخدم.'
          : 'هذا البلاغ محجوب دائمًا من النشر العام لاحتوائه على رموز حساسة.',
      );
    }
    if (r.github_issue_number) {
      return {
        issue_number: Number(r.github_issue_number),
        issue_url: r.github_issue_url ? String(r.github_issue_url) : null,
      };
    }
    throw new ServiceError(409, 'GITHUB_DELIVERY_IN_PROGRESS', 'جاري نشر البلاغ على GitHub حاليًا.');
  }

  const row = claimRes.data as Record<string, unknown>;
  const ghRes = await createGitHubIssueForFeedback({
    config,
    category: row.category as FeedbackReportSummary['category'],
    title: String(row.title ?? ''),
    message: String(row.message ?? ''),
    techInfo: (row.tech_info as FeedbackTechInfo | null) ?? undefined,
    requestId,
    fetchImpl,
  });

  if (!ghRes.ok) {
    await supabase
      .from('user_feedback_reports')
      .update({ github_delivery_state: 'failed' })
      .eq('id', reportId);
    throw new ServiceError(502, 'GITHUB_PUBLISH_FAILED', `تعذر النشر على GitHub: ${ghRes.reason}`);
  }

  await supabase
    .from('user_feedback_reports')
    .update({
      github_delivery_state: 'published',
      github_issue_number: ghRes.issueNumber,
      github_issue_url: ghRes.issueUrl,
      github_issue_state: 'open',
      github_synced_at: new Date().toISOString(),
    })
    .eq('id', reportId);

  return {
    issue_number: ghRes.issueNumber,
    issue_url: ghRes.issueUrl,
  };
}
