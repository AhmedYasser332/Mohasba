'use client';

import React from 'react';
import {
  AR_STRINGS,
  countExcludedPercentageInPeriod,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  makeCellKey,
  planMosqueDone,
  planPeriodDone,
  resolveCellAvailability,
  type Action,
  type AppSettings,
  type Period,
  type ResolvedPeriodWindow,
  type TargetVersion,
  type WindowLookupCache,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import {
  formatArabicDateFull,
  formatHhmmInTz,
  resolveCellDisplay,
} from '../../cell-display';
import { IconCheckAll, IconMoreDots, IconMosque } from '../../icons';
import { PeriodCountdown } from '../../period-countdown';
import { Tooltip } from '../../tooltip';
import type { RenamingTarget } from './now-view-types';
import { describePeriodWindowOffsetsAr } from './period-offset-hint';

interface NowGroupBulkDoneButtonProps {
  period: Period;
  eligibleCount: number;
  excludedPctCount?: number;
  bulkBusyKey: string | null;
  includeTourAnchor?: boolean;
  onBulkPeriod: (
    periodId: string,
    side?: Period['side'],
    includeBoundActions?: boolean,
  ) => void;
}

export function NowGroupBulkDoneButton({
  period,
  eligibleCount,
  excludedPctCount = 0,
  bulkBusyKey,
  includeTourAnchor,
  onBulkPeriod,
}: NowGroupBulkDoneButtonProps) {
  const isGroupBusy = bulkBusyKey === `period:${period.id}`;
  const isOnlyPctRemaining = eligibleCount === 0 && excludedPctCount > 0;
  const tooltipDescription = isOnlyPctRemaining
    ? 'المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات'
    : excludedPctCount > 0
      ? 'تحديد الأعمال المتبقية غير النسبية بحالة «تم» (الأعمال ذات النسبة % مستبعدة بالإعدادات)'
      : 'تحديد جميع الأعمال المتبقية في هذه المجموعة بحالة «تم»';
  const ariaLabel = isOnlyPctRemaining
    ? `المتبقي أعمال بنسبة (%) لمجموعة ${period.title} — مستبعدة بالإعدادات`
    : `تم الكل لمجموعة ${period.title}`;
  const buttonText = isGroupBusy
    ? 'جاري التسجيل...'
    : eligibleCount > 0 && excludedPctCount > 0
      ? `تم المجموعة (${eligibleCount} — عدا النسب)`
      : eligibleCount > 0
        ? `تم الكل (${eligibleCount})`
        : excludedPctCount > 0
          ? `عدا النسب (${excludedPctCount})`
          : 'تم الكل';

  return (
    <Tooltip
      content="تسجيل جميع الأعمال المتبقية في هذه المجموعة"
      description={tooltipDescription}
    >
      <button
        type="button"
        className={`btn btn-bulk-group-done ${eligibleCount > 0 ? 'btn-live' : ''}`}
        data-testid={`bulk-group-done-${period.id}`}
        data-tour={includeTourAnchor ? 'now-bulk-actions' : undefined}
        aria-label={ariaLabel}
        aria-busy={isGroupBusy}
        disabled={eligibleCount === 0 || bulkBusyKey !== null}
        onClick={() => onBulkPeriod(period.id, 'DAILY_GROUP')}
      >
        {isGroupBusy ? (
          <span className="btn-spinner" aria-hidden="true" />
        ) : (
          <IconCheckAll size="sm" />
        )}
        <span>{buttonText}</span>
      </button>
    </Tooltip>
  );
}

interface NowPeriodPanelProps {
  period: Period;
  windowOverride?: ResolvedPeriodWindow | null;
  isFullDayItem?: boolean;
  selectedDate: string;
  todayIslamicDate: string | null;
  actions: Action[];
  periods: Period[];
  periodsById: ReadonlyMap<string, Period>;
  targetVersions: TargetVersion[];
  targetVersionsById: ReadonlyMap<string, TargetVersion>;
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  settings: AppSettings;
  nowMs: number;
  windowCache: WindowLookupCache;
  dayWindowsByPeriodId: ReadonlyMap<string, ResolvedPeriodWindow>;
  openLivePeriodIds: ReadonlySet<string>;
  effectiveBoundPeriodByActionId: ReadonlyMap<string, string | null>;
  nowRemainingOnly: boolean;
  recentlyLoggedActionIds: Readonly<Record<string, boolean>>;
  bulkBusyKey: string | null;
  renamingTarget: RenamingTarget | null;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  renameDraft: string;
  renameSaving: boolean;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onStartRename: (kind: 'action' | 'period', id: string, title: string) => void;
  onOpenPeriodContextMenu: (e: React.MouseEvent, period: Period) => void;
  onOpenPeriodContextMenuAt: (
    position: { x: number; y: number },
    period: Period,
  ) => void;
  onRegisterFullDayPanelRef: (periodId: string, el: HTMLElement | null) => void;
  onBulkMosque: (periodId: string) => void;
  onBulkPeriod: (
    periodId: string,
    side?: Period['side'],
    includeBoundActions?: boolean,
  ) => void;
  renderActionRow: (action: Action, options?: { isFirstInPanel?: boolean }) => React.ReactNode;
}

export function NowPeriodPanel({
  period,
  windowOverride,
  isFullDayItem,
  selectedDate,
  todayIslamicDate,
  actions,
  periods,
  periodsById,
  targetVersions,
  targetVersionsById,
  logsByKey,
  settings,
  nowMs,
  windowCache,
  dayWindowsByPeriodId,
  openLivePeriodIds,
  effectiveBoundPeriodByActionId,
  nowRemainingOnly,
  recentlyLoggedActionIds,
  bulkBusyKey,
  renamingTarget,
  renameInputRef,
  renameDraft,
  renameSaving,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onOpenPeriodContextMenu,
  onOpenPeriodContextMenuAt,
  onRegisterFullDayPanelRef,
  onBulkMosque,
  onBulkPeriod,
  renderActionRow,
}: NowPeriodPanelProps) {
  const periodWindow =
    windowOverride ??
    (period.side === 'TIME_BOUND'
      ? (dayWindowsByPeriodId.get(period.id) ?? null)
      : null);

  const isLivePeriod =
    selectedDate === todayIslamicDate && openLivePeriodIds.has(period.id);
  const isClosing = Boolean(periodWindow?.isPreExpiry);
  const horizonPct = periodWindow
    ? periodWindow.isExpired
      ? 100
      : periodWindow.isOpen
        ? Math.round(periodWindow.elapsedRatio * 100)
        : 0
    : 0;

  const timeStatusText = periodWindow
    ? periodWindow.isExpired
      ? 'انتهى الوقت'
      : 'قادم'
    : '';

  const isActionEnabledForDay = (a: Action): boolean => {
    const log = logsByKey.get(makeCellKey(a.id, selectedDate)) ?? null;
    const avail = resolveCellAvailability(a, log, selectedDate);
    return avail.isActive && avail.isEnabled;
  };

  const periodActions = actions
    .filter(
      (a) =>
        a.period_id === period.id &&
        isActionActiveOnDate(a, selectedDate) &&
        isActionEnabledForDay(a),
    )
    .sort((a, b) => a.sort_order - b.sort_order);

  const includeBoundInPeriod = !isFullDayItem;
  const boundLeftActions =
    period.side === 'TIME_BOUND' && includeBoundInPeriod
      ? actions
          .filter((a) => {
            if (effectiveBoundPeriodByActionId.get(a.id) !== period.id) {
              return false;
            }
            if (a.period_id === period.id) return false;
            if (!isActionActiveOnDate(a, selectedDate)) return false;
            if (!isActionEnabledForDay(a)) return false;
            const parentPeriod = periodsById.get(a.period_id);
            if (
              !parentPeriod ||
              !isPeriodActiveOnDate(parentPeriod, selectedDate)
            ) {
              return false;
            }
            return true;
          })
          .sort((a, b) => a.sort_order - b.sort_order)
      : [];

  let expiredUnloggedCount = 0;
  for (const act of periodActions) {
    const display = resolveCellDisplay({
      action: act,
      logDate: selectedDate,
      logsByKey,
      periodsById,
      periods,
      targetVersions,
      targetVersionsById,
      settings,
      nowMs,
      windowCache,
    });
    if (display.state === 'UNLOGGED_EXPIRED') {
      expiredUnloggedCount += 1;
    }
  }

  const hasMosqueActions = periodActions.some(
    (a) => a.is_mosque_action && !a.supports_percentage,
  );

  const eligibleMosqueCount =
    period.side === 'TIME_BOUND' && hasMosqueActions
      ? planMosqueDone({
          periodId: period.id,
          logDate: selectedDate,
          actions,
          periods,
          logsByKey,
        }).length
      : 0;

  const excludePercentageFromBulkDone =
    settings.exclude_percentage_from_bulk_done ?? false;

  const eligiblePeriodCount =
    period.side === 'TIME_BOUND'
      ? planPeriodDone({
          periodId: period.id,
          logDate: selectedDate,
          actions,
          periods,
          logsByKey,
          includeBoundActions: includeBoundInPeriod,
          effectiveBoundPeriodByActionId,
          excludeMultiBoundFromBulkDone:
            settings.exclude_multi_bound_from_bulk_done ?? false,
          excludePercentageFromBulkDone,
          windowLookup: dayWindowsByPeriodId,
        }).length
      : planPeriodDone({
          periodId: period.id,
          logDate: selectedDate,
          actions,
          periods,
          logsByKey,
          excludePercentageFromBulkDone,
        }).length;

  const excludedPctCount = excludePercentageFromBulkDone
    ? period.side === 'TIME_BOUND'
      ? countExcludedPercentageInPeriod({
          periodId: period.id,
          logDate: selectedDate,
          actions,
          periods,
          logsByKey,
          includeBoundActions: includeBoundInPeriod,
          effectiveBoundPeriodByActionId,
          excludeMultiBoundFromBulkDone:
            settings.exclude_multi_bound_from_bulk_done ?? false,
          windowLookup: dayWindowsByPeriodId,
        })
      : countExcludedPercentageInPeriod({
          periodId: period.id,
          logDate: selectedDate,
          actions,
          periods,
          logsByKey,
        })
    : 0;

  const periodOffsetHint =
    period.side === 'TIME_BOUND' && periodWindow
      ? describePeriodWindowOffsetsAr(period, settings, selectedDate)
      : null;

  const isRenamingPeriod =
    renamingTarget?.kind === 'period' && renamingTarget.id === period.id;
  const isMosqueBusy = bulkBusyKey === `mosque:${period.id}`;
  const isPeriodBusy = bulkBusyKey === `period:${period.id}`;
  const showFullDayHighlight = Boolean(isFullDayItem);

  const isActionUnloggedForFilter = (act: Action): boolean => {
    if (!nowRemainingOnly || recentlyLoggedActionIds[act.id]) return true;
    const display = resolveCellDisplay({
      action: act,
      logDate: selectedDate,
      logsByKey,
      periodsById,
      periods,
      targetVersions,
      targetVersionsById,
      settings,
      nowMs,
      windowCache,
    });
    return (
      display.state === 'PENDING' || display.state === 'UNLOGGED_EXPIRED'
    );
  };

  const visiblePeriodActions = nowRemainingOnly
    ? periodActions.filter(isActionUnloggedForFilter)
    : periodActions;
  const visibleBoundLeftActions = nowRemainingOnly
    ? boundLeftActions.filter(isActionUnloggedForFilter)
    : boundLeftActions;

  return (
    <section
      ref={(el) => onRegisterFullDayPanelRef(period.id, el)}
      className={`panel ${
        showFullDayHighlight && isLivePeriod ? 'is-live-period' : ''
      } ${
        showFullDayHighlight && !isLivePeriod && expiredUnloggedCount > 0
          ? 'has-expired-unlogged'
          : ''
      }`}
      data-testid={`now-period-panel-${period.id}`}
      data-panel-period-id={period.id}
      data-live-period={isLivePeriod ? 'true' : undefined}
      data-expired-count={
        expiredUnloggedCount > 0 ? expiredUnloggedCount : undefined
      }
      aria-label={`أعمال ${period.title}`}
    >
      <div
        className="window-header"
        data-tour={!isFullDayItem ? 'now-period-header' : undefined}
      >
        <div className="window-header-start">
          {isRenamingPeriod ? (
            <span className="inline-rename-wrap">
              <input
                ref={renameInputRef}
                type="text"
                maxLength={80}
                disabled={renameSaving}
                className="inline-rename-input inline-rename-input-title"
                aria-label={`إعادة تسمية ${period.title}`}
                value={renameDraft}
                onChange={(e) => onRenameDraftChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    onCommitRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    onCancelRename();
                  }
                }}
                onBlur={onCommitRename}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              />
              {renameSaving && (
                <span className="btn-spinner" aria-hidden="true" />
              )}
            </span>
          ) : (
            <Tooltip
              content="إعادة تسمية أو تعديل الفترة"
              description="انقر مرتين لإعادة التسمية، أو بزر الفأرة الأيمن للخيارات"
            >
              <h2
                className="window-title is-editable-title"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onStartRename('period', period.id, period.title);
                }}
                onContextMenu={(e) => onOpenPeriodContextMenu(e, period)}
              >
                {period.side === 'TIME_BOUND'
                  ? `فترة ${period.title}`
                  : period.title}
              </h2>
            </Tooltip>
          )}
          {isLivePeriod && showFullDayHighlight && (
            <span
              className="now-live-badge"
              data-testid={`now-live-badge-${period.id}`}
            >
              <span className="live-indicator" aria-hidden="true" />
              <span>الفترة الحالية</span>
            </span>
          )}
          {expiredUnloggedCount > 0 && showFullDayHighlight && (
            <span
              className="now-expired-badge nums"
              data-testid={`now-expired-badge-${period.id}`}
            >
              {expiredUnloggedCount} فات وقته
            </span>
          )}
        </div>

        <div className="window-header-end">
          {periodWindow ? (
            <div className="window-time-meta nums">
              <span dir="ltr">
                {formatHhmmInTz(
                  periodWindow.startInstant,
                  settings.iana_timezone,
                )}{' '}
                -{' '}
                {formatHhmmInTz(
                  periodWindow.endInstant,
                  settings.iana_timezone,
                )}
              </span>
              {periodWindow.isOpen ? (
                <PeriodCountdown
                  endInstant={periodWindow.endInstant}
                  isClosing={isClosing}
                  ianaTimezone={settings.iana_timezone}
                />
              ) : (
                <span className="window-countdown">{timeStatusText}</span>
              )}
              {periodOffsetHint && (
                <Tooltip
                  content={periodOffsetHint.tooltipTitle}
                  description={periodOffsetHint.tooltipDescription}
                >
                  <span
                    className="panel-meta nums"
                    data-testid="period-offset-hint"
                    style={{ fontSize: '0.72rem', opacity: 0.85, cursor: 'help' }}
                  >
                    ({periodOffsetHint.shortLabel})
                  </span>
                </Tooltip>
              )}
            </div>
          ) : (
            <span className="panel-meta">
              {formatArabicDateFull(selectedDate)}
            </span>
          )}

          {period.side === 'DAILY_GROUP' && (
            <NowGroupBulkDoneButton
              period={period}
              eligibleCount={eligiblePeriodCount}
              excludedPctCount={excludedPctCount}
              bulkBusyKey={bulkBusyKey}
              includeTourAnchor={!isFullDayItem}
              onBulkPeriod={onBulkPeriod}
            />
          )}

          <Tooltip
            content={`خيارات ${period.title}`}
            description="تعديل اسم الفترة أو أوقاتها وتنبيهاتها"
          >
            <button
              type="button"
              className="window-edit-btn"
              aria-label={`خيارات الفترة ${period.title}`}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onOpenPeriodContextMenuAt(
                  { x: rect.left + rect.width / 2, y: rect.bottom + 6 },
                  period,
                );
              }}
            >
              <IconMoreDots size="sm" />
            </button>
          </Tooltip>
        </div>

        {period.side === 'TIME_BOUND' && (
          <div className="horizon-track" aria-hidden="true">
            <div
              className={`horizon-fill ${isClosing ? 'closing' : ''}`}
              style={{ width: `${horizonPct}%` }}
            />
          </div>
        )}
      </div>

      {period.side === 'TIME_BOUND' &&
        (hasMosqueActions ||
          periodActions.length + boundLeftActions.length > 1) && (
          <div
            className={`quick-split ${hasMosqueActions ? '' : 'quick-split-single'}`}
            data-tour="now-bulk-actions"
          >
            {hasMosqueActions && (
              <Tooltip
                content={AR_STRINGS.street.mosqueDoneButton}
                description="تسجيل أعمال المسجد غير المسجلة في هذه الفترة دفعة واحدة بضغطة"
              >
                <button
                  type="button"
                  className="btn btn-live"
                  data-testid="btn-mosque-done"
                  data-period-id={period.id}
                  aria-busy={isMosqueBusy}
                  disabled={eligibleMosqueCount === 0 || bulkBusyKey !== null}
                  onClick={() => onBulkMosque(period.id)}
                >
                  {isMosqueBusy ? (
                    <span className="btn-spinner" aria-hidden="true" />
                  ) : (
                    <IconMosque size="sm" />
                  )}
                  <span>
                    {isMosqueBusy
                      ? 'جاري التسجيل...'
                      : eligibleMosqueCount > 0
                        ? `${AR_STRINGS.street.mosqueDoneButton} (${eligibleMosqueCount})`
                        : 'تم تسجيل أعمال المسجد'}
                  </span>
                </button>
              </Tooltip>
            )}

            <Tooltip
              content={AR_STRINGS.street.periodDoneButton}
              description={
                eligiblePeriodCount === 0 && excludedPctCount > 0
                  ? 'المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات'
                  : excludedPctCount > 0
                    ? 'تسجيل الأعمال المتبقية غير النسبية بضغطة واحدة (الأعمال ذات النسبة % مستبعدة بالإعدادات)'
                    : 'تسجيل جميع الأعمال المتبقية في هذه الفترة بضغطة واحدة'
              }
            >
              <button
                type="button"
                className={`btn ${hasMosqueActions ? '' : 'btn-live'}`}
                data-testid="btn-period-done"
                data-period-id={period.id}
                aria-busy={isPeriodBusy}
                disabled={eligiblePeriodCount === 0 || bulkBusyKey !== null}
                onClick={() =>
                  onBulkPeriod(period.id, period.side, includeBoundInPeriod)
                }
              >
                {isPeriodBusy ? (
                  <span className="btn-spinner" aria-hidden="true" />
                ) : (
                  <IconCheckAll size="sm" />
                )}
                <span>
                  {isPeriodBusy
                    ? 'جاري التسجيل...'
                    : eligiblePeriodCount > 0 && excludedPctCount > 0
                      ? `${AR_STRINGS.street.periodDoneButton} (${eligiblePeriodCount} — عدا النسب)`
                      : eligiblePeriodCount > 0
                        ? `${AR_STRINGS.street.periodDoneButton} (${eligiblePeriodCount})`
                        : excludedPctCount > 0
                          ? 'المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات'
                          : 'تم تسجيل الفترة بالكامل'}
                </span>
              </button>
            </Tooltip>
          </div>
        )}

      {periodActions.length === 0 ? (
        <div className="empty-state">
          <span>لا توجد أعمال مفعّلة في هذه الفترة لهذا اليوم</span>
        </div>
      ) : visiblePeriodActions.length === 0 ? (
        <div className="empty-state" data-testid="now-period-remaining-empty">
          <span>أتممت جميع أعمال هذه الفترة — لا يوجد متبقٍ</span>
        </div>
      ) : (
        <div
          className="action-list"
          data-tour={!isFullDayItem ? 'now-logging' : undefined}
        >
          {visiblePeriodActions.map((act, idx) => (
            <React.Fragment key={act.id}>
              {renderActionRow(act, { isFirstInPanel: idx === 0 })}
            </React.Fragment>
          ))}
        </div>
      )}

      {visibleBoundLeftActions.length > 0 && (
        <>
          <div className="sub-band">
            <span>{AR_STRINGS.street.boundHabitsHeading}</span>
            <span>خارج زر المسجد وإحصاء الفترة</span>
          </div>
          <div className="action-list">
            {visibleBoundLeftActions.map((act, idx) => (
              <React.Fragment key={act.id}>
                {renderActionRow(act, {
                  isFirstInPanel:
                    visiblePeriodActions.length === 0 && idx === 0,
                })}
              </React.Fragment>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
