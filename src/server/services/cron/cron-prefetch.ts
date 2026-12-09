import type { SupabaseClient } from '@supabase/supabase-js';
import type { Period } from '@/domain/types';
import { isWebPushConfigured, type RuntimeConfig } from '../../config';
import { normalizePeriodRow } from '../../db/normalizers';
import { fetchAllRangePages } from '../../db/pagination';
import { makeDispatchDedupeKey } from './cron-types';

const PAGE_SIZE = 500;

export async function fetchPaginatedNtfyCandidates(
  supabase: SupabaseClient,
): Promise<Array<Record<string, unknown>>> {
  const all: Array<Record<string, unknown>> = [];
  let offset = 0;
  while (true) {
    const baseQuery = supabase
      .from('app_settings')
      .select('*, users!inner(id, is_active, session_version)')
      .eq('users.is_active', true)
      .not('ntfy_topic_url', 'is', null)
      .or('ntfy_master_enabled.eq.true,backup_reminder_enabled.eq.true');

    const hasRange =
      typeof (baseQuery as { order?: unknown }).order === 'function' &&
      typeof (baseQuery as { range?: unknown }).range === 'function';
    const query = hasRange
      ? baseQuery
          .order('user_id', { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1)
      : baseQuery;

    const res = await query;
    if (res.error) {
      throw new Error(
        `Cron failed loading ntfy candidates: ${res.error.message}`,
      );
    }
    const rows = (res.data ?? []) as Array<Record<string, unknown>>;
    all.push(...rows);
    if (!hasRange || rows.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }
  return all;
}

export async function fetchPaginatedPushSubs(
  config: RuntimeConfig,
  supabase: SupabaseClient,
): Promise<Array<Record<string, unknown>>> {
  if (!isWebPushConfigured(config)) {
    return [];
  }
  const all: Array<Record<string, unknown>> = [];
  let offset = 0;
  while (true) {
    const selectedQuery = supabase
      .from('push_subscriptions')
      .select(
        'id, user_id, endpoint, p256dh, auth, device_label, session_version, failure_count, users!inner(is_active)',
      );
    const baseQuery =
      typeof (selectedQuery as unknown as { eq?: unknown }).eq === 'function'
        ? selectedQuery.eq('users.is_active', true)
        : selectedQuery;

    const hasRange =
      typeof (baseQuery as { order?: unknown }).order === 'function' &&
      typeof (baseQuery as { range?: unknown }).range === 'function';
    const query = hasRange
      ? baseQuery
          .order('id', { ascending: true })
          .range(offset, offset + PAGE_SIZE - 1)
      : baseQuery;

    const res = await query;
    if (res.error) {
      throw new Error(
        `Cron failed loading push_subscriptions: ${res.error.message}`,
      );
    }
    const rows = (res.data ?? []) as Array<Record<string, unknown>>;
    all.push(...rows);
    if (!hasRange || rows.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }
  return all;
}

export async function prefetchBatchPeriods(
  supabase: SupabaseClient,
  userIds: string[],
): Promise<Map<string, Period[]> | null> {
  if (userIds.length === 0) return new Map();
  const tableRef = supabase.from('periods') as unknown as {
    select?: (cols: string) => unknown;
  };
  if (typeof tableRef.select !== 'function') return null;
  const probe = tableRef.select('*');
  if (typeof (probe as { in?: unknown }).in !== 'function') {
    return null;
  }
  const rows = await fetchAllRangePages<Record<string, unknown>>(
    async (from, to) => {
      const q = supabase.from('periods').select('*').in('user_id', userIds);
      const ordered =
        typeof (q as unknown as { order?: unknown }).order === 'function'
          ? q
              .order('user_id', { ascending: true })
              .order('sort_order', { ascending: true })
              .order('id', { ascending: true })
          : q;
      if (
        typeof (ordered as unknown as { range?: unknown }).range === 'function'
      ) {
        return (await ordered.range(from, to)) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      }
      return (await ordered) as {
        data: Record<string, unknown>[] | null;
        error: { message: string } | null;
      };
    },
    { pageSize: PAGE_SIZE, label: 'cron.batchPeriods' },
  );
  const byUser = new Map<string, Period[]>();
  for (const uid of userIds) {
    byUser.set(uid, []);
  }
  for (const r of rows) {
    const uid = String(r.user_id ?? '');
    const list = byUser.get(uid);
    if (list) {
      list.push(normalizePeriodRow(r));
    }
  }
  return byUser;
}

export async function prefetchBatchRecentBackupDispatches(
  supabase: SupabaseClient,
  userIds: string[],
  recentBackupCutoffIso: string,
): Promise<Map<string, string | null> | null> {
  if (userIds.length === 0) return new Map();
  const tableRef = supabase.from('reminder_dispatches') as unknown as {
    select?: (cols: string) => unknown;
  };
  if (typeof tableRef.select !== 'function') return null;
  const probe = tableRef.select('user_id, islamic_date');
  if (
    typeof (probe as { in?: unknown }).in !== 'function' ||
    typeof (probe as { gte?: unknown }).gte !== 'function'
  ) {
    return null;
  }
  const rows = await fetchAllRangePages<Record<string, unknown>>(
    async (from, to) => {
      let q = supabase
        .from('reminder_dispatches')
        .select('user_id, islamic_date')
        .in('user_id', userIds)
        .eq('reminder_kind', 'backup_nudge')
        .gte('islamic_date', recentBackupCutoffIso);
      if (typeof (q as unknown as { is?: unknown }).is === 'function') {
        q = q.is('period_id', null);
      }
      if (typeof (q as unknown as { order?: unknown }).order === 'function') {
        q = q
          .order('user_id', { ascending: true })
          .order('islamic_date', { ascending: false })
          .order('id', { ascending: true });
      }
      if (typeof (q as unknown as { range?: unknown }).range === 'function') {
        return (await q.range(from, to)) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      }
      return (await q) as {
        data: Record<string, unknown>[] | null;
        error: { message: string } | null;
      };
    },
    { pageSize: PAGE_SIZE, label: 'cron.batchBackupDispatches' },
  );
  const latestByUser = new Map<string, string | null>();
  for (const uid of userIds) {
    latestByUser.set(uid, null);
  }
  for (const r of rows) {
    const uid = String(r.user_id ?? '');
    const dateStr = String(r.islamic_date ?? '');
    if (!dateStr) continue;
    const prev = latestByUser.get(uid);
    if (prev === undefined) continue;
    if (prev === null || dateStr > prev) {
      latestByUser.set(uid, dateStr);
    }
  }
  return latestByUser;
}

/**
 * Prefetches recent period & nightly_digest dispatches ONCE per cron tick using
 * `reminder_dispatches_islamic_date_idx` (`islamic_date >= cutoff`), bucketed in memory
 * for all active candidate userIds so we do ONE O(N) index scan instead of repeating
 * the date scan on every 20-user batch (O(N^2/20)).
 */
export async function prefetchBatchRecentDispatches(
  supabase: SupabaseClient,
  userIds: string[],
  recentDispatchCutoffIso: string,
): Promise<Map<string, Set<string>> | null> {
  if (userIds.length === 0) return new Map();
  const tableRef = supabase.from('reminder_dispatches') as unknown as {
    select?: (cols: string) => unknown;
  };
  if (typeof tableRef.select !== 'function') return null;
  const probe = tableRef.select(
    'user_id, period_id, islamic_date, reminder_kind',
  );
  if (
    typeof (probe as { in?: unknown }).in !== 'function' ||
    typeof (probe as { gte?: unknown }).gte !== 'function'
  ) {
    return null;
  }

  const rows = await fetchAllRangePages<Record<string, unknown>>(
    async (from, to) => {
      let q = supabase
        .from('reminder_dispatches')
        .select('user_id, period_id, islamic_date, reminder_kind')
        .in('reminder_kind', ['pre_end', 'post_start', 'nightly_digest'])
        .gte('islamic_date', recentDispatchCutoffIso);
      if (typeof (q as unknown as { order?: unknown }).order === 'function') {
        q = q
          .order('islamic_date', { ascending: true })
          .order('id', { ascending: true });
      }
      if (typeof (q as unknown as { range?: unknown }).range === 'function') {
        return (await q.range(from, to)) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      }
      return (await q) as {
        data: Record<string, unknown>[] | null;
        error: { message: string } | null;
      };
    },
    { pageSize: PAGE_SIZE, label: 'cron.recentDispatches' },
  );

  const byUser = new Map<string, Set<string>>();
  for (const uid of userIds) {
    byUser.set(uid, new Set<string>());
  }
  for (const r of rows) {
    const uid = String(r.user_id ?? '');
    const set = byUser.get(uid);
    if (!set) continue;
    const islamicDate = String(r.islamic_date ?? '');
    const reminderKind = String(r.reminder_kind ?? '');
    if (!islamicDate || !reminderKind) continue;
    const periodId =
      r.period_id === null || r.period_id === undefined
        ? null
        : String(r.period_id);
    set.add(makeDispatchDedupeKey(periodId, islamicDate, reminderKind));
  }
  return byUser;
}
