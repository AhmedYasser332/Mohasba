'use client';

import React from 'react';
import {
  AR_STRINGS,
  getIsoDayOfWeek,
  parseIsoDateParts,
  type ExportLayoutMode,
  type ExportOneGlanceCell,
  type ExportOneGlancePeriodBlock,
  type ExportOneGlanceResult,
  type FilteredExportReport,
  type WeeklyReflection,
} from '@/domain';

interface ExportOneGlanceSheetProps {
  interactive: boolean;
  layoutMode: ExportLayoutMode;
  report: FilteredExportReport;
  oneGlance: ExportOneGlanceResult;
  reflections: readonly WeeklyReflection[];
  includeUserName: boolean;
  userDisplayName: string;
  includeQadaa: boolean;
  includeDailyTable: boolean;
  includeNotes: boolean;
  includeWeeklyReflection: boolean;
  onHidePeriod?: (periodId: string) => void;
  onHideAction?: (actionId: string) => void;
}

const COMPACT_WEEKDAYS_AR = ['أحد', 'إثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'] as const;

function formatRate(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

function EyeOffIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}

function renderCellPill(cell: ExportOneGlanceCell) {
  switch (cell.kind) {
    case 'DONE_MOSQUE':
      return (
        <span className="export-og-cell-pill is-done" title="تم في المسجد">
          ✓م
        </span>
      );
    case 'DONE':
      return (
        <span className="export-og-cell-pill is-done" title="تم">
          ✓
        </span>
      );
    case 'PERCENT':
      return (
        <span
          className="export-og-cell-pill is-percent nums"
          title={`نسبة ${cell.percentValue ?? 0}%`}
        >
          {cell.percentValue ?? 0}%
        </span>
      );
    case 'QADAA':
      return (
        <span className="export-og-cell-pill is-qadaa" title="قضاء">
          ق
        </span>
      );
    case 'MISSED':
      return (
        <span className="export-og-cell-pill is-missed" title="فات">
          ×
        </span>
      );
    case 'DISABLED':
      return (
        <span className="export-og-cell-pill is-disabled" title="غير مطلوب">
          —
        </span>
      );
    case 'UNLOGGED':
      return (
        <span className="export-og-cell-pill is-disabled" title="غير مسجل">
          ·
        </span>
      );
  }
}

export function ExportOneGlanceSheet({
  interactive,
  layoutMode,
  report,
  oneGlance,
  reflections,
  includeUserName,
  userDisplayName,
  includeQadaa,
  includeDailyTable,
  includeNotes,
  includeWeeklyReflection,
  onHidePeriod,
  onHideAction,
}: ExportOneGlanceSheetProps) {
  const showOneGlance = layoutMode !== 'summary_only';
  const showSummary = layoutMode !== 'one_glance_only';
  const renderedPeriodIds = new Set<string>();
  const renderedActionIds = new Set<string>();

  const getPeriodTestId = (periodId: string, scopeKey: string) => {
    if (!interactive) return undefined;
    if (!renderedPeriodIds.has(periodId)) {
      renderedPeriodIds.add(periodId);
      return `export-toggle-period-${periodId}`;
    }
    return `export-toggle-period-${scopeKey}-${periodId}`;
  };

  const getActionTestId = (actionId: string, scopeKey: string) => {
    if (!interactive) return undefined;
    if (!renderedActionIds.has(actionId)) {
      renderedActionIds.add(actionId);
      return `export-toggle-action-${actionId}`;
    }
    return `export-toggle-action-${scopeKey}-${actionId}`;
  };

  const renderPeriodTable = (
    block: ExportOneGlancePeriodBlock,
    dates: readonly string[],
    scopeKey: string,
  ) => (
    <div
      key={block.periodId}
      className="border border-[var(--border-hairline)] rounded-md overflow-hidden mohasba-print-card"
    >
      <div className="px-2.5 py-1.5 bg-[var(--bg-subtle)] flex items-center justify-between gap-2 border-b border-[var(--border-hairline)]">
        <div className="flex items-center gap-1.5 min-w-0">
          {interactive && onHidePeriod && (
            <button
              type="button"
              className="export-eye-btn no-print"
              title={`إخفاء فترة «${block.periodTitle}» من التقرير`}
              aria-label={`إخفاء فترة ${block.periodTitle}`}
              data-testid={getPeriodTestId(block.periodId, scopeKey)}
              onClick={() => onHidePeriod(block.periodId)}
            >
              <EyeOffIcon />
            </button>
          )}
          <span className="text-xs font-bold truncate">{block.periodTitle}</span>
        </div>
        <span className="text-xs font-bold nums text-[var(--accent-live)]">
          {formatRate(block.weeklyRate)}
        </span>
      </div>
      <table className="export-og-table">
        <colgroup>
          <col className="export-og-col-action" />
          {dates.map((iso) => (
            <col key={iso} className="export-og-col-day" />
          ))}
          <col className="export-og-col-rate" />
        </colgroup>
        <thead>
          <tr>
            <th>العمل</th>
            {dates.map((iso) => {
              const dow = getIsoDayOfWeek(iso);
              const { day } = parseIsoDateParts(iso);
              const shortDay =
                COMPACT_WEEKDAYS_AR[dow] ??
                (AR_STRINGS.week.weekdaysAr[dow] ?? '').replace(/^ال/, '').slice(0, 3);
              return (
                <th key={iso} className="nums">
                  <div className="text-[10px] font-medium text-[var(--ink-secondary)] leading-tight">
                    {shortDay}
                  </div>
                  <div className="text-[11px] font-bold leading-tight">{day}</div>
                </th>
              );
            })}
            <th>%</th>
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row) => (
            <tr key={row.actionId}>
              <td>
                <div className="flex items-center gap-1 min-w-0">
                  {interactive && onHideAction && (
                    <button
                      type="button"
                      className="export-eye-btn no-print"
                      title={`إخفاء «${row.actionTitle}» من التقرير`}
                      aria-label={`إخفاء عمل ${row.actionTitle}`}
                      data-testid={getActionTestId(row.actionId, scopeKey)}
                      onClick={() => onHideAction(row.actionId)}
                    >
                      <EyeOffIcon />
                    </button>
                  )}
                  <span className="truncate">{row.actionTitle}</span>
                </div>
              </td>
              {row.cells.map((cell) => (
                <td key={cell.isoDate}>{renderCellPill(cell)}</td>
              ))}
              <td className="nums font-semibold">
                {formatRate(row.weeklyRate)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const visibleReflections = reflections.filter(
    (r) => r.reflection_text.trim() || r.next_week_intention.trim(),
  );
  const visiblePages = oneGlance.pages.filter(
    (p) => p.timeBoundPeriods.length > 0 || p.dailyGroupPeriods.length > 0,
  );

  return (
    <div className="flex flex-col gap-5">
      {/* 1. Weekly One-Glance Pages (Default: 1 week per printed page) */}
      {showOneGlance && (
        <>
          {oneGlance.truncatedWeeksCount > 0 && (
            <div className="p-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-xs text-[var(--ink-secondary)]">
              تم عرض أحدث{' '}
              <strong className="nums">{oneGlance.pages.length}</strong> أسابيع
              في جداول «نظرة واحدة» (
              <bdi dir="ltr" className="nums">
                {oneGlance.displayedFromIso}
              </bdi>{' '}
              إلى{' '}
              <bdi dir="ltr" className="nums">
                {oneGlance.displayedToIso}
              </bdi>
              ) حفاظاً على وضوح الطباعة، بينما تشمل إحصائيات الملخص كامل النطاق
              المحدد (
              <bdi dir="ltr" className="nums">
                {report.fromIso}
              </bdi>{' '}
              إلى{' '}
              <bdi dir="ltr" className="nums">
                {report.toIso}
              </bdi>
              ).
            </div>
          )}

          {visiblePages.length === 0 ? (
            <div className="p-6 text-center text-sm text-[var(--ink-secondary)] border border-dashed border-[var(--border-hairline)] rounded-md">
              جميع الأعمال في هذا النطاق مخفية حالياً — استخدم زر «إظهار الكل»
              لاستعادتها.
            </div>
          ) : (
            visiblePages.map((page, pageIdx) => {
              const hasTime = page.timeBoundPeriods.length > 0;
              const hasDaily = page.dailyGroupPeriods.length > 0;
              const hasNext =
                pageIdx < visiblePages.length - 1 || showSummary;
              return (
                <section
                  key={`${page.weekStartIso}-${page.weekEndIso}`}
                  className={`export-og-week-page flex flex-col gap-3 ${hasNext ? 'has-next' : ''}`}
                  data-testid={`export-one-glance-week-${pageIdx}`}
                >
                  <header className="border-b border-[var(--border-strong)] pb-2 flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold m-0">
                        جدول المحاسبة — نظرة واحدة
                        {includeUserName && userDisplayName
                          ? ` · ${userDisplayName}`
                          : ''}
                      </h3>
                      <p className="text-xs text-[var(--ink-secondary)] m-0 mt-0.5">
                        {visiblePages.length > 1
                          ? `الأسبوع ${pageIdx + 1} من ${visiblePages.length}: `
                          : 'النطاق: '}
                        <bdi dir="ltr" className="nums">
                          {page.weekStartIso}
                        </bdi>{' '}
                        إلى{' '}
                        <bdi dir="ltr" className="nums">
                          {page.weekEndIso}
                        </bdi>
                      </p>
                    </div>
                    <div className="flex items-center gap-3 text-xs">
                      <span className="text-[var(--ink-secondary)]">
                        ✓ تم · ✓م مسجد · ق قضاء · × فات
                      </span>
                      <strong className="nums text-[var(--accent-live)]">
                        التزام الأسبوع: {formatRate(page.weekOverallRate)}
                      </strong>
                    </div>
                  </header>

                  <div
                    className={`export-og-columns ${hasTime && hasDaily ? 'has-both-sides' : ''}`}
                  >
                    {hasTime && (
                      <div className="flex flex-col gap-2.5 min-w-0">
                        {page.timeBoundPeriods.map((block) =>
                          renderPeriodTable(
                            block,
                            page.dates,
                            `w${pageIdx}`,
                          ),
                        )}
                      </div>
                    )}
                    {hasDaily && (
                      <div className="flex flex-col gap-2.5 min-w-0">
                        {page.dailyGroupPeriods.map((block) =>
                          renderPeriodTable(
                            block,
                            page.dates,
                            `w${pageIdx}`,
                          ),
                        )}
                      </div>
                    )}
                  </div>
                </section>
              );
            })
          )}
        </>
      )}

      {/* 2. Summary, KPIs, Detailed Breakdown, Daily Table, Notes & Reflections */}
      {showSummary && (
        <section
          className="flex flex-col gap-4"
          data-testid="export-summary-section"
        >
          <header className="border-b border-[var(--border-strong)] pb-2 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-base font-bold m-0">
                ملخص جدول المحاسبة
                {includeUserName && userDisplayName
                  ? ` — ${userDisplayName}`
                  : ''}
              </h3>
              <p className="text-xs text-[var(--ink-secondary)] m-0 mt-0.5">
                النطاق:{' '}
                <bdi dir="ltr" className="nums">
                  {report.fromIso}
                </bdi>{' '}
                إلى{' '}
                <bdi dir="ltr" className="nums">
                  {report.toIso}
                </bdi>{' '}
                (<span className="nums">{report.daysCount}</span> يوماً)
              </p>
            </div>
            <div className="text-sm font-bold nums text-[var(--accent-live)]">
              الالتزام المرجّح: {formatRate(report.overallRate)}
            </div>
          </header>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 rounded border border-[var(--border-hairline)] mohasba-print-card">
              <div className="text-[var(--ink-secondary)]">إجمالي المسجّل</div>
              <div className="text-sm font-bold nums mt-0.5">
                {report.totalLogged}
              </div>
            </div>
            <div className="p-2.5 rounded border border-[var(--border-hairline)] mohasba-print-card">
              <div className="text-[var(--ink-secondary)]">تم في الوقت</div>
              <div className="text-sm font-bold nums mt-0.5">
                {report.totalDone}
              </div>
            </div>
            <div className="p-2.5 rounded border border-[var(--border-hairline)] mohasba-print-card">
              <div className="text-[var(--ink-secondary)]">قضاء</div>
              <div className="text-sm font-bold nums mt-0.5">
                {report.totalQadaa}
              </div>
            </div>
            {includeQadaa && (
              <div className="p-2.5 rounded border border-[var(--border-hairline)] mohasba-print-card">
                <div className="text-[var(--ink-secondary)]">
                  رصيد القضاء المفتوح
                </div>
                <div className="text-sm font-bold nums mt-0.5">
                  {report.openQadaaInSubset}
                </div>
              </div>
            )}
          </div>

          {report.periods.length > 0 && (
            <div className="flex flex-col gap-3">
              {report.periods.map((period) => (
                <div
                  key={period.periodId}
                  className="border border-[var(--border-hairline)] rounded overflow-hidden mohasba-print-card"
                >
                  <div className="px-3 py-1.5 bg-[var(--bg-subtle)] flex items-center justify-between text-xs font-bold">
                    <div className="flex items-center gap-1.5">
                      {interactive && onHidePeriod && (
                        <button
                          type="button"
                          className="export-eye-btn no-print"
                          title={`إخفاء فترة «${period.periodTitle}»`}
                          aria-label={`إخفاء فترة ${period.periodTitle}`}
                          data-testid={getPeriodTestId(
                            period.periodId,
                            'summary',
                          )}
                          onClick={() => onHidePeriod(period.periodId)}
                        >
                          <EyeOffIcon />
                        </button>
                      )}
                      <span>{period.periodTitle}</span>
                    </div>
                    <span className="nums">{formatRate(period.weightedRate)}</span>
                  </div>
                  <table className="w-full text-xs border-collapse mohasba-print-table">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)]">
                        <th className="text-start p-2">العمل</th>
                        <th className="text-center p-2">النسبة</th>
                        <th className="text-center p-2">تم</th>
                        <th className="text-center p-2">نسبة %</th>
                        <th className="text-center p-2">قضاء</th>
                        <th className="text-center p-2">فات</th>
                      </tr>
                    </thead>
                    <tbody>
                      {period.actions.map((a) => (
                        <tr
                          key={a.actionId}
                          className="border-b border-[var(--border-hairline)] last:border-0"
                        >
                          <td className="p-2">
                            <div className="flex items-center gap-1">
                              {interactive && onHideAction && (
                                <button
                                  type="button"
                                  className="export-eye-btn no-print"
                                  title={`إخفاء «${a.actionTitle}»`}
                                  aria-label={`إخفاء عمل ${a.actionTitle}`}
                                  data-testid={getActionTestId(
                                    a.actionId,
                                    'summary',
                                  )}
                                  onClick={() => onHideAction(a.actionId)}
                                >
                                  <EyeOffIcon />
                                </button>
                              )}
                              <span>{a.actionTitle}</span>
                            </div>
                          </td>
                          <td className="p-2 text-center nums font-semibold">
                            {formatRate(a.weightedRate)}
                          </td>
                          <td className="p-2 text-center nums">{a.doneCount}</td>
                          <td className="p-2 text-center nums">
                            {a.percentCount}
                          </td>
                          <td className="p-2 text-center nums">{a.qadaaCount}</td>
                          <td className="p-2 text-center nums">
                            {a.missedCount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}

          {(() => {
            const loggedDailyRows = report.dailyRows.filter(
              (d) => d.loggedCount > 0,
            );
            if (!includeDailyTable || loggedDailyRows.length === 0) return null;
            return (
              <div className="border border-[var(--border-hairline)] rounded overflow-hidden">
                <div className="px-3 py-1.5 bg-[var(--bg-subtle)] text-xs font-bold">
                  الملخص اليومي
                </div>
                <table className="w-full text-xs border-collapse mohasba-print-table">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)]">
                      <th className="text-start p-2">التاريخ</th>
                      <th className="text-center p-2">النسبة</th>
                      <th className="text-center p-2">تم</th>
                      <th className="text-center p-2">نسبة %</th>
                      <th className="text-center p-2">قضاء</th>
                      <th className="text-center p-2">فات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loggedDailyRows.map((d) => (
                      <tr
                        key={d.isoDate}
                        className="border-b border-[var(--border-hairline)] last:border-0"
                      >
                        <td className="p-2 nums">
                          <bdi dir="ltr">{d.isoDate}</bdi>
                        </td>
                        <td className="p-2 text-center nums font-semibold">
                          {formatRate(d.weightedRate)}
                        </td>
                        <td className="p-2 text-center nums">{d.doneCount}</td>
                        <td className="p-2 text-center nums">
                          {d.percentCount}
                        </td>
                        <td className="p-2 text-center nums">{d.qadaaCount}</td>
                        <td className="p-2 text-center nums">
                          {d.missedCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}

          {includeWeeklyReflection && visibleReflections.length > 0 && (
            <div className="border border-[var(--border-hairline)] rounded p-3 mohasba-print-card">
              <h4 className="text-xs font-bold mt-0 mb-2">التأملات الأسبوعية</h4>
              <div className="flex flex-col gap-2 text-xs">
                {visibleReflections.map((refl) => (
                  <div
                    key={refl.week_start_date}
                    className="p-2 rounded bg-[var(--bg-subtle)] flex flex-col gap-1"
                  >
                    <strong className="nums">
                      أسبوع{' '}
                      <bdi dir="ltr">{refl.week_start_date}</bdi>
                    </strong>
                    {refl.reflection_text.trim() && (
                      <p className="m-0 whitespace-pre-wrap">
                        {refl.reflection_text}
                      </p>
                    )}
                    {refl.next_week_intention.trim() && (
                      <p className="m-0 text-[var(--ink-secondary)] whitespace-pre-wrap">
                        <strong>نية الأسبوع القادم:</strong>{' '}
                        {refl.next_week_intention}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {includeNotes && report.notes.length > 0 && (
            <div className="border border-[var(--border-hairline)] rounded p-3">
              <h4 className="text-xs font-bold mt-0 mb-2">الملاحظات المرفقة</h4>
              <div className="flex flex-col gap-1.5 text-xs">
                {report.notes.map((n, idx) => (
                  <div key={`${n.isoDate}-${idx}`} className="mohasba-print-card">
                    <strong className="nums">{n.isoDate}</strong> ·{' '}
                    {n.actionTitle}: {n.note}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
