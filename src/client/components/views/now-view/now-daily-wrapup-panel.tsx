'use client';

import React from 'react';
import {
  countExcludedPercentageInPeriod,
  planPeriodDone,
  type Action,
  type DailyGroupWrapUpSummary,
  type Period,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import { NowGroupBulkDoneButton } from './now-period-panel';

interface NowDailyWrapUpPanelProps {
  dailyWrapUp: DailyGroupWrapUpSummary;
  wrapUpRemainingOnly: boolean;
  onSetWrapUpRemainingOnly: (remainingOnly: boolean) => void;
  recentlyLoggedActionIds: Readonly<Record<string, boolean>>;
  selectedDate: string;
  actions: Action[];
  periods: Period[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  excludePercentageFromBulkDone: boolean;
  bulkBusyKey: string | null;
  onBulkPeriod: (
    periodId: string,
    side?: Period['side'],
    includeBoundActions?: boolean,
  ) => void;
  renderActionRow: (action: Action, options?: { isFirstInPanel?: boolean }) => React.ReactNode;
}

export function NowDailyWrapUpPanel({
  dailyWrapUp,
  wrapUpRemainingOnly,
  onSetWrapUpRemainingOnly,
  recentlyLoggedActionIds,
  selectedDate,
  actions,
  periods,
  logsByKey,
  excludePercentageFromBulkDone,
  bulkBusyKey,
  onBulkPeriod,
  renderActionRow,
}: NowDailyWrapUpPanelProps) {
  return (
    <section
      className="panel"
      data-testid="now-daily-wrapup-panel"
      aria-label="أعمال اليوم المرنة (ختام اليوم)"
    >
      <div className="now-wrapup-header">
        <div className="flex flex-col gap-1">
          <h2 className="window-title">أعمال اليوم المرنة (ختام اليوم)</h2>
          <div className="now-wrapup-progress">
            <span className="nums">
              تم {dailyWrapUp.loggedCount} من {dailyWrapUp.totalCount}
            </span>
            <div className="now-wrapup-progress-track" aria-hidden="true">
              <div
                className={`now-wrapup-progress-fill ${
                  dailyWrapUp.remainingCount === 0 ? 'is-complete' : ''
                }`}
                style={{
                  width: `${Math.round(
                    (dailyWrapUp.loggedCount /
                      Math.max(1, dailyWrapUp.totalCount)) *
                      100,
                  )}%`,
                }}
              />
            </div>
          </div>
        </div>

        <div
          className="now-wrapup-filter"
          role="group"
          aria-label="تصفية أعمال اليوم"
          data-testid="wrapup-filter-remaining"
        >
          <button
            type="button"
            className={`now-wrapup-filter-btn nums ${
              wrapUpRemainingOnly ? 'is-active' : ''
            }`}
            aria-pressed={wrapUpRemainingOnly}
            onClick={() => onSetWrapUpRemainingOnly(true)}
          >
            المتبقي فقط ({dailyWrapUp.remainingCount})
          </button>
          <button
            type="button"
            className={`now-wrapup-filter-btn nums ${
              !wrapUpRemainingOnly ? 'is-active' : ''
            }`}
            aria-pressed={!wrapUpRemainingOnly}
            onClick={() => onSetWrapUpRemainingOnly(false)}
          >
            الكل ({dailyWrapUp.totalCount})
          </button>
        </div>
      </div>

      {dailyWrapUp.totalCount === 0 ? (
        <div className="empty-state" data-testid="now-daily-wrapup-empty">
          <span>لا توجد أعمال يومية مفعّلة لهذا اليوم</span>
        </div>
      ) : wrapUpRemainingOnly && dailyWrapUp.remainingCount === 0 ? (
        <div className="empty-state" data-testid="now-daily-wrapup-complete">
          <span>أتممت جميع أعمالك اليومية المرنة لهذا اليوم — تقبل الله</span>
          <button
            type="button"
            className="btn"
            onClick={() => onSetWrapUpRemainingOnly(false)}
          >
            عرض كل الأعمال ({dailyWrapUp.totalCount})
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 p-3">
          {dailyWrapUp.groups.map((group) => {
            const visibleItems = wrapUpRemainingOnly
              ? group.items.filter(
                  (item) =>
                    !item.isLogged ||
                    Boolean(recentlyLoggedActionIds[item.action.id]),
                )
              : group.items;
            if (visibleItems.length === 0) return null;
            const eligibleGroupCount = planPeriodDone({
              periodId: group.period.id,
              logDate: selectedDate,
              actions,
              periods,
              logsByKey,
              excludePercentageFromBulkDone,
            }).length;
            const excludedPctCount = excludePercentageFromBulkDone
              ? countExcludedPercentageInPeriod({
                  periodId: group.period.id,
                  logDate: selectedDate,
                  actions,
                  periods,
                  logsByKey,
                })
              : 0;
            return (
              <div key={group.period.id} className="now-wrapup-group">
                <div className="window-header">
                  <div className="window-header-start">
                    <h3 className="window-title">{group.period.title}</h3>
                  </div>
                  <div className="window-header-end">
                    <span className="panel-meta nums">
                      {wrapUpRemainingOnly
                        ? `${group.remainingCount} متبقي`
                        : `${group.loggedCount}/${group.totalCount}`}
                    </span>
                    <NowGroupBulkDoneButton
                      period={group.period}
                      eligibleCount={eligibleGroupCount}
                      excludedPctCount={excludedPctCount}
                      bulkBusyKey={bulkBusyKey}
                      onBulkPeriod={onBulkPeriod}
                    />
                  </div>
                </div>
                <div className="action-list">
                  {visibleItems.map((item, idx) => (
                    <React.Fragment key={item.action.id}>
                      {renderActionRow(item.action, {
                        isFirstInPanel: idx === 0,
                      })}
                    </React.Fragment>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
