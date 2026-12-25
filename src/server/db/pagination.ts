import type { SupabaseClient } from '@supabase/supabase-js';
import type { DailyLog } from '@/domain/types';

export const DAILY_LOGS_PAGE_SIZE = 1000;
export const DEFAULT_IN_CHUNK_SIZE = 100;

export function chunkArray<T>(
  items: readonly T[],
  chunkSize: number = DEFAULT_IN_CHUNK_SIZE,
): T[][] {
  const size = Math.max(1, Math.floor(chunkSize));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function fetchAllRangePages<TRow = Record<string, unknown>>(
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  options?: { pageSize?: number; label?: string },
): Promise<TRow[]> {
  const pageSize = Math.max(1, options?.pageSize ?? 500);
  const label = options?.label ?? 'table';
  const all: TRow[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await fetchPage(offset, offset + pageSize - 1);
    if (error) {
      throw new Error(`Failed paginated query on ${label}: ${error.message}`);
    }
    const page = (data ?? []) as TRow[];
    all.push(...page);
    if (page.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return all;
}

export function normalizeDailyLogRow(row: Record<string, unknown>): DailyLog {
  return {
    action_id: String(row.action_id),
    log_date: String(row.log_date),
    availability_override:
      (row.availability_override as DailyLog['availability_override']) ?? null,
    status: (row.status as DailyLog['status']) ?? null,
    percent_value:
      row.percent_value === null || row.percent_value === undefined
        ? null
        : Number(row.percent_value),
    qadaa_resolved_at:
      row.qadaa_resolved_at === null || row.qadaa_resolved_at === undefined
        ? null
        : String(row.qadaa_resolved_at),
    qadaa_dismissed_at:
      row.qadaa_dismissed_at === null || row.qadaa_dismissed_at === undefined
        ? null
        : String(row.qadaa_dismissed_at),
    target_version_id:
      row.target_version_id === null || row.target_version_id === undefined
        ? null
        : String(row.target_version_id),
    note:
      row.note === null || row.note === undefined ? null : String(row.note),
    note_updated_at:
      row.note_updated_at === null || row.note_updated_at === undefined
        ? null
        : String(row.note_updated_at),
    row_version: Number(row.row_version ?? 1),
    last_mutation_id:
      row.last_mutation_id === null || row.last_mutation_id === undefined
        ? null
        : String(row.last_mutation_id),
    last_device_id:
      row.last_device_id === null || row.last_device_id === undefined
        ? null
        : String(row.last_device_id),
    client_updated_at: String(row.client_updated_at),
    created_at:
      row.created_at === undefined ? undefined : String(row.created_at),
    updated_at:
      row.updated_at === undefined ? undefined : String(row.updated_at),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DailyLogQueryFilter = (query: any) => any;

/**
 * Async generator yielding `daily_logs` pages via deterministic keyset pagination
 * over `(log_date ASC, action_id ASC)` so streaming exports run in constant server RAM.
 */
export async function* streamDailyLogsKeyset(
  supabase: SupabaseClient,
  userId: string,
  applyFilters?: DailyLogQueryFilter,
  pageSize: number = DAILY_LOGS_PAGE_SIZE,
): AsyncGenerator<DailyLog[], void, void> {
  let lastDate: string | null = null;
  let lastActionId: string | null = null;

  while (true) {
    let query = supabase
      .from('daily_logs')
      .select('*')
      .eq('user_id', userId)
      .order('log_date', { ascending: true })
      .order('action_id', { ascending: true })
      .limit(pageSize);

    if (applyFilters) {
      query = applyFilters(query);
    }

    if (lastDate !== null && lastActionId !== null) {
      query = query.or(
        `log_date.gt.${lastDate},and(log_date.eq.${lastDate},action_id.gt.${lastActionId})`,
      );
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Failed keyset pagination on daily_logs: ${error.message}`);
    }

    const page = (data ?? []) as Record<string, unknown>[];
    if (page.length > 0) {
      yield page.map((row) => normalizeDailyLogRow(row));
    }

    if (page.length < pageSize) {
      break;
    }

    const last = page[page.length - 1];
    if (!last) {
      break;
    }
    lastDate = String(last.log_date);
    lastActionId = String(last.action_id);
  }
}

/**
 * Fetches all matching `daily_logs` rows using deterministic keyset pagination
 * over `(log_date ASC, action_id ASC)` with page size `1000` to bypass PostgREST's
 * 1,000-row cap safely even under concurrent mid-read inserts.
 */
export async function fetchAllDailyLogsKeyset(
  supabase: SupabaseClient,
  userId: string,
  applyFilters?: DailyLogQueryFilter,
  pageSizeOrOptions: number | { pageSize?: number; maxRows?: number } = DAILY_LOGS_PAGE_SIZE,
): Promise<DailyLog[]> {
  const pageSize =
    typeof pageSizeOrOptions === 'number'
      ? pageSizeOrOptions
      : (pageSizeOrOptions.pageSize ?? DAILY_LOGS_PAGE_SIZE);
  const maxRows =
    typeof pageSizeOrOptions === 'object' &&
    typeof pageSizeOrOptions.maxRows === 'number'
      ? pageSizeOrOptions.maxRows
      : null;

  const allRows: DailyLog[] = [];
  for await (const page of streamDailyLogsKeyset(
    supabase,
    userId,
    applyFilters,
    pageSize,
  )) {
    allRows.push(...page);
    if (maxRows !== null && allRows.length >= maxRows) {
      return allRows.slice(0, maxRows);
    }
  }
  return allRows;
}
