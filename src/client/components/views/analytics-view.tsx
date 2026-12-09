'use client';

import React, { useMemo, useState } from 'react';
import {
  AR_STRINGS,
  type Action,
  type MetricsSummary,
} from '@/domain';
import { computeAnalytics } from '@/domain/analytics';
import { useMohasba } from '../../store/mohasba-provider';
import { Tooltip } from '../tooltip';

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

interface AnalyticsViewProps {
  onNavigate?: (
    view: 'now' | 'qadaa' | 'settings',
    tab?: string | null,
    section?: string | null,
  ) => void;
}

export function AnalyticsView({ onNavigate }: AnalyticsViewProps = {}) {
  const {
    periods,
    actions,
    targetVersions,
    logs,
    todayIslamicDate,
    windowBoundaryNowMs,
    settings,
  } = useMohasba();
  const [windowDays, setWindowDays] = useState<7 | 30>(7);

  const actionsById = useMemo(
    () => new Map<string, Action>(actions.map((a) => [a.id, a])),
    [actions],
  );

  const analytics = useMemo(() => {
    if (!settings || !todayIslamicDate) return null;
    return computeAnalytics({
      periods,
      actions,
      targetVersions,
      logs,
      todayIso: todayIslamicDate,
      windowDays,
      now: windowBoundaryNowMs,
      settings,
    });
  }, [
    actions,
    logs,
    periods,
    settings,
    targetVersions,
    todayIslamicDate,
    windowBoundaryNowMs,
    windowDays,
  ]);

  if (periods.length === 0) {
    return (
      <section className="panel" aria-label={AR_STRINGS.analytics.title}>
        <div className="empty-state" data-testid="analytics-blank-slate">
          <span>جدولك فارغ حالياً — أضف أول فترة أو استورد قالباً لتبدأ إحصائياتك بالظهور.</span>
          {onNavigate && (
            <div className="flex flex-wrap justify-center gap-2 mt-3">
              <button
                type="button"
                className="btn btn-live"
                onClick={() => onNavigate('settings', null, 'periods')}
              >
                إضافة أول فترة
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onNavigate('settings', null, 'backup')}
              >
                استيراد قالب جاهز
              </button>
            </div>
          )}
        </div>
      </section>
    );
  }

  if (!analytics) {
    return (
      <section className="panel" aria-label={AR_STRINGS.analytics.title}>
        <div className="empty-state">
          <span>لا توجد بيانات تحليلية متاحة حالياً.</span>
        </div>
      </section>
    );
  }

  const { weakSpots, adaptingTargets, progressionTrails, breakdown, pulse } =
    analytics;

  const totalLoggedInWindow =
    breakdown.timeBoundSummary.overall.loggedCount +
    breakdown.dailyGroupSummary.overall.loggedCount;
  const isWarmDayOneLowData =
    totalLoggedInWindow < 5 &&
    pulse.backlog.logged7d < 5 &&
    pulse.qadaa.openQadaaCount === 0;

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
    <div className="view-stack" aria-label={AR_STRINGS.analytics.title}>
      {/* Top Header + 7d / 30d Toggle */}
      <section className="panel">
        <div className="panel-header">
          <div>
            <h2 className="panel-title">{AR_STRINGS.analytics.title}</h2>
            <span className="panel-meta">
              الأيام الفارغة أو المعذورة لا تُنقص نسبتك ولا تتحول تلقائياً إلى فوات
            </span>
          </div>

          <div className="seg-tabs" role="tablist" aria-label="نطاق التحليل">
            <button
              type="button"
              role="tab"
              className="seg-tab"
              data-testid="analytics-toggle-7d"
              aria-selected={windowDays === 7}
              onClick={() => setWindowDays(7)}
            >
              7 أيام
            </button>
            <button
              type="button"
              role="tab"
              className="seg-tab"
              data-testid="analytics-toggle-30d"
              aria-selected={windowDays === 30}
              onClick={() => setWindowDays(30)}
            >
              30 يوماً
            </button>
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
                className="btn btn-live mt-3"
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

      {/* Insight 1: Weakest Spots (< 85%) + Adapting New Targets + Progression Trails */}
      <section className="panel" data-testid="analytics-weak-spots">
        <div className="panel-header">
          <h2 className="panel-title">
            أضعف النقاط (<bdi dir="ltr">&lt; 85%</bdi>) خلال 30 يوماً
          </h2>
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
        {/* Time-Bound Windows */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">الفترات الموقوتة ({windowDays === 7 ? '7 أيام' : '30 يوماً'})</h2>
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
            aria-label={`جدول تحليل الفترات الموقوتة (${windowDays === 7 ? '7 أيام' : '30 يوماً'})`}
          >
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>الفترة</th>
                  <th>
                    <Tooltip
                      content="الالتزام المرجّح الإجمالي"
                      description="نسبة موزونة: «تم» 100%، «القضاء» بوزن 85%، «النسبة» بقيمتها، مع استبعاد الفارغ والمعذور"
                    >
                      <span tabIndex={0}>الإجمالي</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content={AR_STRINGS.analytics.coreJamaahLabel}
                      description="نسبة الالتزام المرجّح للصلوات والفرائض الأساسية فقط"
                    >
                      <span tabIndex={0}>
                        {AR_STRINGS.analytics.coreJamaahLabel}
                      </span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content={AR_STRINGS.analytics.sunanLabel}
                      description="نسبة الالتزام المرجّح للسنن والأذكار والنوافل فقط"
                    >
                      <span tabIndex={0}>{AR_STRINGS.analytics.sunanLabel}</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content="نسبة الأداء في الوقت"
                      description="نسبة الخانات المكتملة في وقتها الأصلي دون قضاء"
                    >
                      <span tabIndex={0}>في الوقت</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content="نسبة القضاء"
                      description="نسبة الخانات المؤداة قضاءً بعد فوات وقتها"
                    >
                      <span tabIndex={0}>قضاء</span>
                    </Tooltip>
                  </th>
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

        {/* Daily Habit Groups (Isolated) */}
        <section className="panel">
          <div className="panel-header">
            <h2 className="panel-title">المجموعات اليومية ({windowDays === 7 ? '7 أيام' : '30 يوماً'})</h2>
            <span className="panel-meta">معزولة تماماً عن حسابات الفترات</span>
          </div>

          <div className="table-scroll-cue">
            <span>اسحب أفقياً لعرض باقي الأعمدة</span>
          </div>
          <div
            className="analytics-table-wrap"
            tabIndex={0}
            role="region"
            aria-label={`جدول تحليل المجموعات اليومية (${windowDays === 7 ? '7 أيام' : '30 يوماً'})`}
          >
            <table className="analytics-table">
              <thead>
                <tr>
                  <th>المجموعة</th>
                  <th>
                    <Tooltip
                      content="الالتزام المرجّح"
                      description="نسبة موزونة للأعمال المسجّلة مع استبعاد الفارغ والمعذور"
                    >
                      <span tabIndex={0}>الإجمالي</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content="نسبة الإتمام (تم)"
                      description="نسبة الخانات المكتملة بالكامل من السجلات"
                    >
                      <span tabIndex={0}>تم</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content="نسبة القضاء"
                      description="نسبة الخانات المؤداة قضاءً بعد فوات وقتها"
                    >
                      <span tabIndex={0}>قضاء</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content="نسبة الفوات"
                      description="نسبة الخانات الفائتة غير المقضية من السجلات"
                    >
                      <span tabIndex={0}>فات</span>
                    </Tooltip>
                  </th>
                  <th>
                    <Tooltip
                      content="عدد المسجّل"
                      description="إجمالي الخانات المسجّلة فعلياً (بدون الفارغ والمعذور)"
                    >
                      <span tabIndex={0}>مسجّل</span>
                    </Tooltip>
                  </th>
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
