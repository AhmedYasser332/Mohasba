'use client';

import React, { useMemo, useState } from 'react';
import {
  addDaysIso,
  type Action,
  type DailyLog,
  type Period,
} from '@/domain';

export interface NotesJournalTabProps {
  periods: readonly Period[];
  actions: readonly Action[];
  logs: readonly DailyLog[];
  todayIslamicDate: string;
  loadingRange: boolean;
  ensureRangeLoaded: (fromIso: string, toIso: string) => Promise<boolean>;
}

export function NotesJournalTab({
  periods,
  actions,
  logs,
  todayIslamicDate,
  loadingRange,
  ensureRangeLoaded,
}: NotesJournalTabProps) {
  const [query, setQuery] = useState('');
  const [periodFilter, setPeriodFilter] = useState('all');
  const [loadedDaysBack, setLoadedDaysBack] = useState(45);

  const periodsById = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods],
  );
  const actionsById = useMemo(
    () => new Map(actions.map((a) => [a.id, a])),
    [actions],
  );

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs
      .filter((l) => l.note && l.note.trim().length > 0)
      .map((l) => {
        const action = actionsById.get(l.action_id);
        const period = action ? periodsById.get(action.period_id) : undefined;
        return {
          key: `${l.action_id}:${l.log_date}`,
          logDate: l.log_date,
          note: l.note!.trim(),
          status: l.status,
          percentValue: l.percent_value,
          actionTitle: action?.title ?? 'عمل محذوف',
          periodId: period?.id ?? '',
          periodTitle: period?.title ?? '',
        };
      })
      .filter((item) => {
        if (periodFilter !== 'all' && item.periodId !== periodFilter) {
          return false;
        }
        if (q) {
          return (
            item.note.toLowerCase().includes(q) ||
            item.actionTitle.toLowerCase().includes(q) ||
            item.periodTitle.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => b.logDate.localeCompare(a.logDate));
  }, [actionsById, logs, periodFilter, periodsById, query]);

  const handleLoadOlder = async () => {
    const nextBack = loadedDaysBack + 90;
    const fromIso = addDaysIso(todayIslamicDate, -(nextBack - 1));
    const toIso = addDaysIso(todayIslamicDate, -loadedDaysBack);
    const ok = await ensureRangeLoaded(fromIso, toIso);
    if (ok) {
      setLoadedDaysBack(nextBack);
    }
  };

  return (
    <section className="panel" data-testid="notes-journal-tab">
      <div className="panel-header flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="panel-title m-0">سجل الملاحظات اليومية</h3>
          <span className="panel-meta nums">
            {entries.length} ملاحظة في النطاق المحمّل
          </span>
        </div>
        <button
          type="button"
          className="btn btn-sm min-h-[44px]"
          disabled={loadingRange}
          onClick={handleLoadOlder}
        >
          {loadingRange ? 'جاري التحميل...' : 'تحميل 90 يوماً أقدم'}
        </button>
      </div>

      <div className="p-4 flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <input
            type="search"
            className="field-input flex-1 min-w-[180px] min-h-[44px]"
            placeholder="ابحث داخل الملاحظات أو اسم العمل..."
            data-testid="notes-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            aria-label="تصفية الملاحظات حسب الفترة"
            className="field-select min-h-[44px]"
            value={periodFilter}
            onChange={(e) => setPeriodFilter(e.target.value)}
          >
            <option value="all">كل الفترات</option>
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
                {p.archived_at ? ' (مؤرشفة)' : ''}
              </option>
            ))}
          </select>
        </div>

        {entries.length === 0 ? (
          <div className="empty-state">
            لا توجد ملاحظات مطابقة في النطاق المحمّل حالياً.
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {entries.map((item) => (
              <div
                key={item.key}
                className="p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex flex-col gap-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong>{item.actionTitle}</strong>
                    {item.periodTitle && (
                      <span className="count-chip">{item.periodTitle}</span>
                    )}
                  </div>
                  <span className="panel-meta nums">
                    <bdi dir="ltr">{item.logDate}</bdi>
                  </span>
                </div>
                <p className="text-sm whitespace-pre-wrap leading-relaxed m-0">
                  {item.note}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
