'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addDaysIso, diffDaysIso, makeCellKey, type DailyLog } from '@/domain';
import { apiFetchJson } from '../../../api/api-client';

interface LoadedSpan {
  from: string;
  to: string;
  withQadaaContext: boolean;
}

const MAX_API_SPAN_DAYS = 365;

/**
 * Manages lazy historical `/api/logs` loading for Analytics v2, Heatmap,
 * unlimited-history Weekly Muhasabah, Notes Journal, and Export Preview.
 * Invalidates cleanly on `workspaceEpoch` changes with a stale-response guard,
 * without remounting Analytics views or closing open modals.
 */
export function useAnalyticsLogHistory(params: {
  localLogs: readonly DailyLog[];
  isOnline: boolean;
  todayIslamicDate: string | null;
  workspaceEpoch: number;
}) {
  const { localLogs, isOnline, todayIslamicDate, workspaceEpoch } = params;
  const [extraLogsByKey, setExtraLogsByKey] = useState<
    Record<string, DailyLog>
  >({});
  const [loadingRange, setLoadingRange] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [offlineRangeNotice, setOfflineRangeNotice] = useState(false);
  const [rangeError, setRangeError] = useState<string | null>(null);

  const loadedSpansRef = useRef<LoadedSpan[]>([]);
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const epochRef = useRef<number>(workspaceEpoch);
  const [trackedEpoch, setTrackedEpoch] = useState<number>(workspaceEpoch);

  if (trackedEpoch !== workspaceEpoch) {
    setTrackedEpoch(workspaceEpoch);
    setExtraLogsByKey({});
    setTruncated(false);
    setRangeError(null);
  }

  useEffect(() => {
    if (epochRef.current !== workspaceEpoch) {
      epochRef.current = workspaceEpoch;
      loadedSpansRef.current = [];
      inFlightKeysRef.current.clear();
    }
  }, [workspaceEpoch]);

  const ensureRangeLoaded = useCallback(
    async (
      fromIso: string,
      toIso: string,
      opts?: { includeQadaaContext?: boolean },
    ): Promise<boolean> => {
      if (!fromIso || !toIso || fromIso > toIso) return false;
      const withQadaa = Boolean(opts?.includeQadaaContext);
      const startEpoch = epochRef.current;

      if (!withQadaa && todayIslamicDate) {
        const localCutoff = addDaysIso(todayIslamicDate, -40);
        if (fromIso >= localCutoff && toIso <= todayIslamicDate) {
          setTruncated(false);
          return true;
        }
      }

      const alreadyCovered = loadedSpansRef.current.some(
        (s) =>
          s.from <= fromIso &&
          s.to >= toIso &&
          (!withQadaa || s.withQadaaContext),
      );
      if (alreadyCovered) {
        setTruncated(false);
        return true;
      }

      if (!isOnline) {
        setOfflineRangeNotice(true);
        return false;
      }

      const dedupKey = `${startEpoch}|${fromIso}|${toIso}|${withQadaa ? 'q' : 'n'}`;
      if (inFlightKeysRef.current.has(dedupKey)) return false;
      inFlightKeysRef.current.add(dedupKey);
      setLoadingRange(true);
      setOfflineRangeNotice(false);
      setRangeError(null);

      try {
        const chunks: Array<{ from: string; to: string }> = [];
        let cursor = fromIso;
        while (cursor <= toIso) {
          const remaining = diffDaysIso(cursor, toIso);
          const chunkEnd =
            remaining > MAX_API_SPAN_DAYS
              ? addDaysIso(cursor, MAX_API_SPAN_DAYS)
              : toIso;
          chunks.push({ from: cursor, to: chunkEnd });
          cursor = addDaysIso(chunkEnd, 1);
        }

        const fetchedLogs: DailyLog[] = [];
        let anyTruncated = false;
        let allOk = true;

        for (let i = 0; i < chunks.length; i += 1) {
          const ch = chunks[i]!;
          const q = new URLSearchParams({ from: ch.from, to: ch.to });
          if (withQadaa && i === 0) {
            q.set('include_qadaa_context', '1');
          }
          const res = await apiFetchJson<{
            logs?: DailyLog[];
            truncated?: boolean;
          }>(`/api/logs?${q.toString()}`, { method: 'GET' });
          if (epochRef.current !== startEpoch) return false;
          if (!res.ok) {
            allOk = false;
            setRangeError(
              res.errorMessage ?? 'تعذر تحميل جزء من السجلات التاريخية — حاول مجدداً.',
            );
            continue;
          }
          if (Array.isArray(res.data.logs)) {
            fetchedLogs.push(...res.data.logs);
          }
          const chunkTruncated = Boolean(res.data.truncated);
          if (chunkTruncated) {
            anyTruncated = true;
          } else {
            loadedSpansRef.current.push({
              from: ch.from,
              to: ch.to,
              withQadaaContext: withQadaa && i === 0,
            });
          }
        }

        if (epochRef.current !== startEpoch) return false;

        if (fetchedLogs.length > 0) {
          setExtraLogsByKey((prev) => {
            const next = { ...prev };
            for (const row of fetchedLogs) {
              next[makeCellKey(row.action_id, row.log_date)] = row;
            }
            return next;
          });
        }
        setTruncated(anyTruncated);
        return allOk;
      } finally {
        inFlightKeysRef.current.delete(dedupKey);
        if (inFlightKeysRef.current.size === 0) {
          setLoadingRange(false);
        }
      }
    },
    [isOnline, todayIslamicDate],
  );

  const mergedLogs = useMemo<DailyLog[]>(() => {
    const map = new Map<string, DailyLog>();
    for (const [k, row] of Object.entries(extraLogsByKey)) {
      map.set(k, row);
    }
    for (const row of localLogs) {
      map.set(makeCellKey(row.action_id, row.log_date), row);
    }
    return Array.from(map.values());
  }, [extraLogsByKey, localLogs]);

  return {
    mergedLogs,
    loadingRange,
    truncated,
    offlineRangeNotice,
    rangeError,
    ensureRangeLoaded,
  };
}
