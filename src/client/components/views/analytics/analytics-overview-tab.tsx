'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AR_STRINGS,
  addDaysIso,
  computeActivityHeatmap,
  computeAnalytics,
  computeAnalyticsDelta,
  type Action,
  type AppSettings,
  type DailyLog,
  type HeatmapDayCell,
  type HeatmapScope,
  type MetricsSummary,
  type Period,
  type TargetVersion,
} from '@/domain';
import { Tooltip } from '../../tooltip';

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '-';
  return `${Math.round(rate * 100)}%`;
}

function getRatePillClass(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return 'rate-pill';
  const pct = rate * 100;
  if (pct >= 85) return 'rate-pill good';
  if (pct >= 60) return 'rate-pill warn';
  return 'rate-pill bad';
}

function RateBadge({ rate }: { rate: number | null }) {
  return (
    <span className={`${getRatePillClass(rate)} nums`}>{formatRate(rate)}</span>
  );
}

function DeltaChip({ deltaRate }: { deltaRate: number | null }) {
  if (deltaRate === null || !Number.isFinite(deltaRate)) return null;
  const pp = Math.round(deltaRate * 100);
  if (pp === 0) {
    return (
      <span className="count-chip nums" title="مقارنة بالفترة السابقة">
        ثابت (0%)
      </span>
    );
  }
  const positive = pp > 0;
  return (
    <span
      className={`rate-pill nums ${positive ? 'good' : 'bad'}`}
      title="مقارنة بالفترة السابقة المماثلة"
    >
      <bdi dir="ltr">{positive ? `+${pp}%` : `${pp}%`}</bdi>
    </span>
  );
}

const HEATMAP_LEVEL_BG: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'var(--bg-subtle)',
  1: 'var(--missed-fill)',
  2: 'var(--percent-fill)',
  3: 'var(--accent-live-soft)',
  4: 'var(--accent-live)',
};

export interface AnalyticsOverviewTabProps {
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  logs: readonly DailyLog[];
  todayIslamicDate: string;
  windowBoundaryNowMs: number;
  settings: AppSettings;
  ensureRangeLoaded: (
    fromIso: string,
    toIso: string,
    opts?: { includeQadaaContext?: boolean },
  ) => Promise<boolean>;
  onNavigate?: (
    view: 'now' | 'qadaa' | 'settings',
    tab?: string | null,
    section?: string | null,
  ) => void;
}

export function AnalyticsOverviewTab({
  periods,
  actions,
  targetVersions,
  logs,
  todayIslamicDate,
  windowBoundaryNowMs,
  settings,
  ensureRangeLoaded,
  onNavigate,
}: AnalyticsOverviewTabProps) {
  const [windowDays, setWindowDays] = useState<7 | 30 | 90>(7);
  const [heatmapDays, setHeatmapDays] = useState<30 | 60 | 90>(60);
  const [heatmapScopeKey, setHeatmapScopeKey] = useState<string>('all');
  const [selectedDayIso, setSelectedDayIso] = useState<string | null>(null);

  // Lazily load 2*windowDays for accurate WoW/period-over-period delta + heatmap span
  useEffect(() => {
    const neededDays = Math.max(windowDays * 2, heatmapDays);
    const fromIso = addDaysIso(todayIslamicDate, -(neededDays - 1));
    void ensureRangeLoaded(fromIso, todayIslamicDate);
  }, [ensureRangeLoaded, heatmapDays, todayIslamicDate, windowDays]);

  const actionsById = useMemo(
    () => new Map<string, Action>(actions.map((a) => [a.id, a])),
    [actions],
  );

  const analytics = useMemo(
    () =>
      computeAnalytics({
        periods,
        actions,
        targetVersions,
        logs,
        todayIso: todayIslamicDate,
        windowDays,
        now: windowBoundaryNowMs,
        settings,
      }),
    [
      actions,
      logs,
      periods,
      settings,
      targetVersions,
      todayIslamicDate,
      windowBoundaryNowMs,
      windowDays,
    ],
  );

  const delta = useMemo(
    () =>
      computeAnalyticsDelta({
        periods,
        actions,
        logs,
        todayIso: todayIslamicDate,
        windowDays,
      }),
    [actions, logs, periods, todayIslamicDate, windowDays],
  );

  const heatmapScope = useMemo<HeatmapScope>(() => {
    if (heatmapScopeKey.startsWith('p:')) {
      return { kind: 'period', periodId: heatmapScopeKey.slice(2) };
    }
    if (heatmapScopeKey.startsWith('a:')) {
      return { kind: 'action', actionId: heatmapScopeKey.slice(2) };
    }
    return { kind: 'all' };
  }, [heatmapScopeKey]);

  const heatmap = useMemo(
    () =>
      computeActivityHeatmap({
        periods,
        actions,
        logs,
        todayIso: todayIslamicDate,
        daysCount: heatmapDays,
        scope: heatmapScope,
      }),
    [actions, heatmapDays, heatmapScope, logs, periods, todayIslamicDate],
  );

  const selectedDay = useMemo<HeatmapDayCell | null>(
    () =>
      selectedDayIso
        ? (heatmap.days.find((d) => d.isoDate === selectedDayIso) ?? null)
        : null,
    [heatmap.days, selectedDayIso],
  );

  const { weakSpots, adaptingTargets, progressionTrails, breakdown, pulse } =
    analytics;

  const totalLoggedInWindow =
    breakdown.timeBoundSummary.overall.loggedCount +
    breakdown.dailyGroupSummary.overall.loggedCount;
  const isWarmDayOneLowData =
    totalLoggedInWindow < 5 &&
    pulse.backlog.logged7d < 5 &&
    pulse.qadaa.openQadaaCount === 0;

  const windowLabel =
    windowDays === 7 ? '7 أيام' : windowDays === 30 ? '30 يوماً' : '90 يوماً';

  const renderSummaryMetrics = (label: string, summary: MetricsSummary) => (
    <tr className="summary-row">
      <td>{label}</td>
      <td>
        <RateBadge rate={summary.weightedRate} />
      </td>
      <td className="nums">{formatRate(summary.onTimeRate)}</td>
      <td className="nums">{formatRate(summary.qadaaRate)}</td>
      <td className="nums">{formatRate(summary.missedRate)}</td>
      <td className="nums">{summary.loggedCount}</td>
    </tr>
  );

  return (
    <div className="view-stack">
      {/* Top Window Selector + WoW Delta Strip + Pulse */}
      <section className="panel">
        <div className="panel-header flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="panel-title m-0">نظرة عامة والمؤشرات</h3>
            <span className="panel-meta">
              الأيام الفارغة أو المعذورة لا تُنقص نسبتك ولا تتحول تلقائياً إلى فوات
            </span>
          </div>

          <div className="seg-tabs" role="tablist" aria-label="نطاق التحليل">
            {([7, 30, 90] as const).map((days) => (
              <button
                key={days}
                type="button"
                role="tab"
                className="seg-tab"
                data-testid={`analytics-toggle-${days}d`}
                aria-selected={windowDays === days}
                onClick={() => setWindowDays(days)}
              >
                {days === 7 ? '7 أيام' : `${days} يوماً`}
              </button>
            ))}
          </div>
        </div>

        {/* Period-over-Period Delta KPI Row */}
        <div
          className="grid grid-cols-1 sm:grid-cols-3 gap-2 px-4 py-3 border-b border-[var(--border-hairline)]"
          data-testid="analytics-delta-strip"
        >
          <div className="p-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2">
            <div className="flex flex-col">
              <span className="panel-meta text-xs">الالتزام العام ({windowLabel})</span>
              <strong className="text-lg nums">
                {formatRate(delta.overall.currentRate)}
              </strong>
            </div>
            <DeltaChip deltaRate={delta.overall.deltaRate} />
          </div>

          <div className="p-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2">
            <div className="flex flex-col">
              <span className="panel-meta text-xs">الفترات الموقوتة</span>
              <strong className="text-lg nums">
                {formatRate(delta.timeBound.currentRate)}
              </strong>
            </div>
            <DeltaChip deltaRate={delta.timeBound.deltaRate} />
          </div>

          <div className="p-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2">
            <div className="flex flex-col">
              <span className="panel-meta text-xs">المجموعات اليومية</span>
              <strong className="text-lg nums">
                {formatRate(delta.dailyGroup.currentRate)}
              </strong>
            </div>
            <DeltaChip deltaRate={delta.dailyGroup.deltaRate} />
          </div>
        </div>

        {isWarmDayOneLowData && (
          <div className="empty-state" data-testid="analytics-day1-warmup">
            <span>
              بداية موفّقة! سجّل أعمالك ليومين أو ثلاثة وستبدأ هنا رؤية أنماط التزامك ونقاط التحسّن بهدوء.
            </span>
            {onNavigate && (
              <button
                type="button"
                className="btn btn-live mt-3 min-h-[44px]"
                onClick={() => onNavigate('now')}
              >
                ابدأ تسجيل اليوم
              </button>
            )}
          </div>
        )}

        {/* Insight 3: Qadaa & Backlog Pulse */}
        <div className="analytics-pulse-grid" data-testid="analytics-pulse">
          <div
            className="pulse-col"
            role={onNavigate ? 'button' : undefined}
            tabIndex={onNavigate ? 0 : undefined}
            style={onNavigate ? { cursor: 'pointer' } : undefined}
            onClick={() => onNavigate?.('qadaa', 'pending')}
            onKeyDown={(e) => {
              if (onNavigate && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onNavigate('qadaa', 'pending');
              }
            }}
          >
            <Tooltip
              content="مؤشر القضاء وسرعة السداد (7 أيام)"
              description="صافي السرعة = القضاء المضاف − القضاء المنجز خلال آخر 7 أيام؛ الرقم السالب يعني تقليص الرصيد"
            >
              <span className="panel-meta" tabIndex={0}>
                {AR_STRINGS.analytics.insight3Title} (القضاء)
              </span>
            </Tooltip>
            <div className="pulse-kpi nums" data-testid="pulse-open-qadaa">
              {pulse.qadaa.openQadaaCount} {AR_STRINGS.analytics.openQadaaLabel}
            </div>
            <div className="pulse-sub nums">
              <span>
                {AR_STRINGS.analytics.oldestDebtLabel}:{' '}
                {pulse.qadaa.oldestAgeDays !== null
                  ? `${pulse.qadaa.oldestAgeDays} يوم`
                  : '-'}
              </span>
              <span>
                {AR_STRINGS.analytics.addedLabel}:{' '}
                <bdi dir="ltr">+{pulse.qadaa.added7d}</bdi>
              </span>
              <span>
                {AR_STRINGS.analytics.clearedLabel}:{' '}
                <bdi dir="ltr">-{pulse.qadaa.cleared7d}</bdi>
              </span>
              <span>
                {AR_STRINGS.analytics.velocity7dLabel}:{' '}
                <bdi dir="ltr">
                  <strong
                    className={
                      pulse.qadaa.netVelocity7d > 0
                        ? 'velocity-bad'
                        : pulse.qadaa.netVelocity7d < 0
                          ? 'velocity-good'
                          : 'velocity-neutral'
                    }
                  >
                    {pulse.qadaa.netVelocity7d > 0
                      ? `+${pulse.qadaa.netVelocity7d}`
                      : pulse.qadaa.netVelocity7d}
                  </strong>
                </bdi>
              </span>
            </div>
          </div>

          <div
            className="pulse-col"
            role={onNavigate ? 'button' : undefined}
            tabIndex={onNavigate ? 0 : undefined}
            style={onNavigate ? { cursor: 'pointer' } : undefined}
            onClick={() => onNavigate?.('qadaa', 'catchup')}
            onKeyDown={(e) => {
              if (onNavigate && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onNavigate('qadaa', 'catchup');
              }
            }}
          >
            <Tooltip
              content="نسبة تغطية التسجيل (آخر 7 أيام)"
              description="نسبة الخانات المسجّلة فعلياً من إجمالي الخانات المنتهية والمطلوبة خلال 7 أيام"
            >
              <span className="panel-meta" tabIndex={0}>
                {AR_STRINGS.analytics.loggingCoverageLabel} (منع المراكمة)
              </span>
            </Tooltip>
            <div className="pulse-kpi nums" data-testid="pulse-coverage">
              {Math.round(pulse.backlog.loggingCoverage7d * 100)}%
            </div>
            <div className="pulse-sub nums">
              <span>مسجّل: {pulse.backlog.logged7d}</span>
              <span>
                {AR_STRINGS.analytics.unloggedExpiredLabel}:{' '}
                {pulse.backlog.unloggedExpired7d}
              </span>
              <span>قيد الانتظار: {pulse.backlog.pending7d}</span>
            </div>
          </div>

          <div
            className="pulse-col"
            role={onNavigate ? 'button' : undefined}
            tabIndex={onNavigate ? 0 : undefined}
            style={onNavigate ? { cursor: 'pointer' } : undefined}
            onClick={() => onNavigate?.('qadaa', 'nonrecoverable')}
            onKeyDown={(e) => {
              if (onNavigate && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onNavigate('qadaa', 'nonrecoverable');
              }
            }}
          >
            <Tooltip
              content="الفوات غير المقضي (آخر 7 أيام)"
              description="عدد مرات فوات الأعمال الأساسية أو غير القابلة للقضاء خلال آخر 7 أيام"
            >
              <span className="panel-meta" tabIndex={0}>
                {AR_STRINGS.analytics.coreMissesLabel} (آخر 7 أيام)
              </span>
            </Tooltip>
            <div className="pulse-kpi nums" data-testid="pulse-core-misses">
              {pulse.nonRecoverable.coreMisses7d}
            </div>
            <div className="pulse-sub nums">
              <span>
                إجمالي الفوات غير المقضي:{' '}
                {pulse.nonRecoverable.totalNonRecoverableMisses7d}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Activity Heatmap (30 / 60 / 90 days, filterable by All / Period / Action) */}
      <section className="panel" data-testid="analytics-heatmap-section">
        <div className="panel-header flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="panel-title m-0">خريطة الالتزام اليومي</h3>
            <span className="panel-meta nums">
              {heatmap.loggedDaysCount} يوماً مسجّلاً · متوسط{' '}
              {formatRate(heatmap.averageRate)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="تصفية خريطة الالتزام"
              className="field-select min-h-[40px] max-w-[200px]"
              data-testid="heatmap-scope-select"
              value={heatmapScopeKey}
              onChange={(e) => setHeatmapScopeKey(e.target.value)}
            >
              <option value="all">كل الجدول</option>
              <optgroup label="الفترات">
                {periods
                  .filter((p) => !p.archived_at)
                  .map((p) => (
                    <option key={p.id} value={`p:${p.id}`}>
                      فترة: {p.title}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="الأعمال">
                {actions
                  .filter((a) => !a.archived_at)
                  .map((a) => (
                    <option key={a.id} value={`a:${a.id}`}>
                      عمل: {a.title}
                    </option>
                  ))}
              </optgroup>
            </select>

            <div className="seg-tabs" role="tablist" aria-label="مدة الخريطة">
              {([30, 60, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  role="tab"
                  className="seg-tab"
                  aria-selected={heatmapDays === d}
                  onClick={() => setHeatmapDays(d)}
                >
                  {d} يوم
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="p-4 flex flex-col gap-3">
          <div
            className="flex flex-wrap gap-1.5"
            data-testid="heatmap-grid"
            role="grid"
            aria-label="خريطة أيام الالتزام"
          >
            {heatmap.days.map((day) => {
              const isSelected = selectedDay?.isoDate === day.isoDate;
              return (
                <button
                  key={day.isoDate}
                  type="button"
                  title={`${day.isoDate}: ${day.isFullyExcused ? 'معذور' : formatRate(day.rate)} (${day.loggedCount} مسجّل)`}
                  aria-label={`${day.isoDate} — ${day.isFullyExcused ? 'معذور' : formatRate(day.rate)}`}
                  style={{
                    background: day.isFullyExcused
                      ? 'var(--disabled-fill)'
                      : HEATMAP_LEVEL_BG[day.level],
                    outline: isSelected ? '2px solid var(--ink-primary)' : undefined,
                  }}
                  className="w-5 h-5 sm:w-6 sm:h-6 rounded-[3px] border border-[var(--border-hairline)] cursor-pointer p-0 shrink-0"
                  onClick={() => setSelectedDayIso(day.isoDate)}
                />
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] panel-meta">
            <div className="flex items-center gap-1.5">
              <span>أقل</span>
              {([0, 1, 2, 3, 4] as const).map((lvl) => (
                <span
                  key={lvl}
                  style={{ background: HEATMAP_LEVEL_BG[lvl] }}
                  className="inline-block w-3.5 h-3.5 rounded-[2px] border border-[var(--border-hairline)]"
                />
              ))}
              <span>أعلى (90%+)</span>
            </div>

            {selectedDay && (
              <div
                className="nums font-semibold text-[var(--ink-primary)]"
                data-testid="heatmap-selected-day"
              >
                <bdi dir="ltr">{selectedDay.isoDate}</bdi>:{' '}
                {selectedDay.isFullyExcused
                  ? 'يوم معذور'
                  : `${formatRate(selectedDay.rate)} (${selectedDay.doneCount} تم · ${selectedDay.qadaaCount} قضاء · ${selectedDay.missedCount} فات)`}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Insight 1: Weakest Spots (< 85%) + Adapting Targets + Progression Trails */}
      <section className="panel" data-testid="analytics-weak-spots">
        <div className="panel-header">
          <h3 className="panel-title m-0">
            أضعف النقاط (<bdi dir="ltr">&lt; 85%</bdi>) خلال 30 يوماً
          </h3>
          <span className="panel-meta">
            يشترط 5 أيام مسجّلة على الأقل (أو يومين للأعمال الأسبوعية)
          </span>
        </div>

        {adaptingTargets.length > 0 && (
          <div className="action-list">
            {adaptingTargets.map((item) => (
              <div
                key={`adapt-${item.action.id}`}
                className="qadaa-row"
                data-testid={`adapting-target-${item.action.id}`}
              >
                <div className="qadaa-info">
                  <div className="action-title-line">
                    <span className="action-title">{item.action.title}</span>
                    <span className="target-tag new-target-tag">
                      {AR_STRINGS.analytics.newTargetBadge}
                    </span>
                    <span className="target-tag">
                      {item.latestVersion.target_label}
                    </span>
                  </div>
                  <div className="qadaa-meta-row">
                    {item.period && <span>{item.period.title}</span>}
                    <span className="nums">
                      فترة التكيّف ({item.loggedUnderNewCount} من 5 أيام مسجّلة)
                    </span>
                  </div>
                  {item.progressionTrail && (
                    <div className="trail-row">
                      <span>{item.progressionTrail.formattedTrail}</span>
                    </div>
                  )}
                </div>
                <div className="qadaa-actions">
                  <RateBadge rate={item.consistency30d} />
                </div>
              </div>
            ))}
          </div>
        )}

        {weakSpots.length === 0 ? (
          <div className="empty-state" data-testid="analytics-empty-weak-spots">
            <span>{AR_STRINGS.analytics.emptyWeakSpots}</span>
          </div>
        ) : (
          <div className="action-list">
            {weakSpots.map((spot) => (
              <div
                key={`weak-${spot.action.id}`}
                className="qadaa-row"
                data-testid={`weak-spot-${spot.action.id}`}
              >
                <div className="qadaa-info">
                  <div className="action-title-line">
                    <span className="action-title">{spot.action.title}</span>
                    {spot.action.analytics_role === 'core_jamaah' && (
                      <span className="target-tag">
                        {AR_STRINGS.analytics.coreJamaahLabel}
                      </span>
                    )}
                    {!spot.action.is_qadaa_eligible &&
                      spot.action.analytics_role === 'core_habit' && (
                        <span className="target-tag">عادة أساسية</span>
                      )}
                  </div>
                  <div className="qadaa-meta-row nums">
                    {spot.period && <span>{spot.period.title}</span>}
                    <span>المسجّل: {spot.loggedCount}</span>
                    <span>الفائت: {spot.missedCount}</span>
                  </div>
                  {spot.progressionTrail && (
                    <div className="trail-row">
                      <span>المسار: {spot.progressionTrail.formattedTrail}</span>
                    </div>
                  )}
                </div>

                <div className="qadaa-actions">
                  <RateBadge rate={spot.consistency30d} />
                </div>
              </div>
            ))}
          </div>
        )}

        {progressionTrails.length > 0 && (
          <div className="schema-group" data-testid="analytics-progression-trails">
            <div className="schema-group-head">
              <strong>{AR_STRINGS.analytics.progressionTitle}</strong>
              <span className="panel-meta nums">
                {progressionTrails.length} أعمال مطوّرة
              </span>
            </div>
            <div className="action-list">
              {progressionTrails.map((trail) => {
                const act = actionsById.get(trail.actionId);
                return (
                  <div key={trail.actionId} className="qadaa-row">
                    <div className="qadaa-info">
                      <span className="action-title">
                        {act?.title ?? trail.actionId}
                      </span>
                      <div className="trail-row" data-testid="progression-trail-text">
                        <span>{trail.formattedTrail}</span>
                      </div>
                      <div className="qadaa-meta-row nums">
                        {trail.versions.map((ver) => (
                          <span key={ver.versionId} className="target-tag">
                            {ver.targetLabel} (
                            <bdi dir="ltr">{ver.effectiveFrom}</bdi>
                            {ver.consistencyRate !== null
                              ? ` / ${formatRate(ver.consistencyRate)}`
                              : ''}
                            )
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Insight 2: Strict Side Isolation (TIME_BOUND vs DAILY_GROUP) */}
      <div className="analytics-split" data-testid="analytics-breakdown">
        <section className="panel">
          <div className="panel-header">
            <h3 className="panel-title m-0">الفترات الموقوتة ({windowLabel})</h3>
            <span className="panel-meta">
              فصل صريح بين {AR_STRINGS.analytics.coreJamaahLabel} و{AR_STRINGS.analytics.sunanLabel}
            </span>
          </div>
          <div className="table-scroll-cue">
            <span>اسحب أفقياً لعرض باقي الأعمدة</span>
          </div>
          <div
            className="analytics-table-wrap"
            tabIndex={0}
            role="region"
            aria-label={`جدول تحليل الفترات الموقوتة (${windowLabel})`}
          >
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>الفترة</th>
                  <th>الإجمالي</th>
                  <th>{AR_STRINGS.analytics.coreJamaahLabel}</th>
                  <th>{AR_STRINGS.analytics.sunanLabel}</th>
                  <th>في الوقت</th>
                  <th>قضاء</th>
                </tr>
              </thead>
              <tbody>
                <tr className="summary-row">
                  <td>ملخص الفترات الموقوتة</td>
                  <td>
                    <RateBadge rate={breakdown.timeBoundSummary.overall.weightedRate} />
                  </td>
                  <td>
                    <RateBadge rate={breakdown.timeBoundSummary.coreJamaah.weightedRate} />
                  </td>
                  <td>
                    <RateBadge rate={breakdown.timeBoundSummary.sunanAndAdhkar.weightedRate} />
                  </td>
                  <td className="nums">
                    {formatRate(breakdown.timeBoundSummary.overall.onTimeRate)}
                  </td>
                  <td className="nums">
                    {formatRate(breakdown.timeBoundSummary.overall.qadaaRate)}
                  </td>
                </tr>
                {breakdown.timeBoundPeriods.map((row) => (
                  <tr key={row.period.id}>
                    <td>{row.period.title}</td>
                    <td>
                      <RateBadge rate={row.overall.weightedRate} />
                    </td>
                    <td>
                      <RateBadge rate={row.coreJamaah.weightedRate} />
                    </td>
                    <td>
                      <RateBadge rate={row.sunanAndAdhkar.weightedRate} />
                    </td>
                    <td className="nums">{formatRate(row.overall.onTimeRate)}</td>
                    <td className="nums">{formatRate(row.overall.qadaaRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h3 className="panel-title m-0">المجموعات اليومية ({windowLabel})</h3>
            <span className="panel-meta">معزولة تماماً عن حسابات الفترات</span>
          </div>
          <div className="table-scroll-cue">
            <span>اسحب أفقياً لعرض باقي الأعمدة</span>
          </div>
          <div
            className="analytics-table-wrap"
            tabIndex={0}
            role="region"
            aria-label={`جدول تحليل المجموعات اليومية (${windowLabel})`}
          >
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>المجموعة</th>
                  <th>الإجمالي</th>
                  <th>تم</th>
                  <th>قضاء</th>
                  <th>فات</th>
                  <th>مسجّل</th>
                </tr>
              </thead>
              <tbody>
                {renderSummaryMetrics(
                  'ملخص المجموعات اليومية',
                  breakdown.dailyGroupSummary.overall,
                )}
                {breakdown.dailyGroups.map((row) => (
                  <tr key={row.period.id}>
                    <td>{row.period.title}</td>
                    <td>
                      <RateBadge rate={row.overall.weightedRate} />
                    </td>
                    <td className="nums">{formatRate(row.overall.onTimeRate)}</td>
                    <td className="nums">{formatRate(row.overall.qadaaRate)}</td>
                    <td className="nums">{formatRate(row.overall.missedRate)}</td>
                    <td className="nums">{row.overall.loggedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
