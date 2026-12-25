import { diffDaysIso, parseIsoDateParts } from '@/domain/prayer-engine';
import { IsoDateSchema, makeCellKey, type DailyLog } from '@/domain/types';
import { fetchAllDailyLogsKeyset } from '@/server/db/pagination';
import { ServiceError } from '@/server/errors';
import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';

export const dynamic = 'force-dynamic';

const MAX_LOGS_RESPONSE_ROWS = 15_000;

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/logs',
      requireCsrf: false,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const url = new URL(request.url);
      const fromRaw = url.searchParams.get('from');
      const toRaw = url.searchParams.get('to');
      const includeQadaaContext =
        url.searchParams.get('include_qadaa_context') === '1';

      const fromParsed = IsoDateSchema.safeParse(fromRaw);
      const toParsed = IsoDateSchema.safeParse(toRaw);

      if (!fromParsed.success || !toParsed.success) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Query parameters from and to (YYYY-MM-DD) are required.',
        );
      }

      const from = fromParsed.data;
      const to = toParsed.data;

      try {
        parseIsoDateParts(from);
        parseIsoDateParts(to);
      } catch {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Query parameters from and to must be valid calendar dates.',
        );
      }

      if (from > to) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Query parameter from must be <= to.',
        );
      }

      if (diffDaysIso(from, to) > 366) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'Requested date span cannot exceed 366 days.',
        );
      }

      const rangeLogs = await fetchAllDailyLogsKeyset(
        supabase,
        user.id,
        (q) => q.gte('log_date', from).lte('log_date', to),
        { maxRows: MAX_LOGS_RESPONSE_ROWS + 1 },
      );

      const truncated = rangeLogs.length > MAX_LOGS_RESPONSE_ROWS;
      const daily_logs: DailyLog[] = truncated
        ? rangeLogs.slice(0, MAX_LOGS_RESPONSE_ROWS)
        : rangeLogs;

      if (includeQadaaContext) {
        const seen = new Set(
          daily_logs.map((l) => makeCellKey(l.action_id, l.log_date)),
        );
        const [priorMissed, resolvedInSpan] = await Promise.all([
          fetchAllDailyLogsKeyset(
            supabase,
            user.id,
            (q) =>
              q
                .lt('log_date', from)
                .eq('status', 'MISSED')
                .is('qadaa_dismissed_at', null),
            { maxRows: 2_000 },
          ),
          fetchAllDailyLogsKeyset(
            supabase,
            user.id,
            (q) =>
              q
                .lt('log_date', from)
                .eq('status', 'QADAA_DONE')
                .gte('qadaa_resolved_at', `${from}T00:00:00Z`)
                .lte('qadaa_resolved_at', `${to}T23:59:59.999Z`),
            { maxRows: 2_000 },
          ),
        ]);
        for (const extra of [...priorMissed, ...resolvedInSpan]) {
          const k = makeCellKey(extra.action_id, extra.log_date);
          if (!seen.has(k)) {
            seen.add(k);
            daily_logs.push(extra);
          }
        }
      }

      return jsonOk({ from, to, truncated, daily_logs }, { requestId });
    },
  );
}
