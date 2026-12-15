'use client';

import React from 'react';
import { lazyView } from '../../runtime/lazy-view';
import type { CellEditorTarget } from '../cell-editor-dialog';
import { ViewErrorBoundary } from '../view-error-boundary';
import { NowView } from '../views/now-view';
import type { AppView, UrlParamsState } from './shell-nav-config';

const ViewChunkLoading = () => (
  <section className="panel" aria-busy="true">
    <div className="empty-state">
      <span>جاري التحميل...</span>
    </div>
  </section>
);

const WeekView = lazyView(
  () => import('../views/week-view').then((m) => m.WeekView),
  ViewChunkLoading,
);
const QadaaView = lazyView(
  () => import('../views/qadaa-view').then((m) => m.QadaaView),
  ViewChunkLoading,
);
const AnalyticsView = lazyView(
  () => import('../views/analytics-view').then((m) => m.AnalyticsView),
  ViewChunkLoading,
);
const SettingsView = lazyView(
  () => import('../views/settings-view').then((m) => m.SettingsView),
  ViewChunkLoading,
);

interface WorkspaceViewRouterProps {
  effectiveUrlState: UrlParamsState;
  effectiveSelectedDate: string;
  overnightLiveDate: string;
  todayIslamicDate: string | null;
  oneGlanceMode: boolean;
  onUpdateUrlState: (next: UrlParamsState, mode?: 'push' | 'replace') => void;
  onNavigate: (
    view: AppView,
    tab?: string | null,
    section?: string | null,
  ) => void;
  onSetOneGlanceMode: (enabled: boolean) => void;
  onConsumeInitialSection: () => void;
  onOpenChangelog: () => void;
  onCheckForUpdates: () => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (msg: string, options?: { isError?: boolean }) => void;
  onSettingsStatusMessage: (msg: string) => void;
  isCompactNow?: boolean;
}

export function WorkspaceViewRouter({
  effectiveUrlState,
  effectiveSelectedDate,
  overnightLiveDate,
  todayIslamicDate,
  oneGlanceMode,
  onUpdateUrlState,
  onNavigate,
  onSetOneGlanceMode,
  onConsumeInitialSection,
  onOpenChangelog,
  onCheckForUpdates,
  onOpenCellEditor,
  onActionFeedback,
  onSettingsStatusMessage,
  isCompactNow,
}: WorkspaceViewRouterProps) {
  return (
    <ViewErrorBoundary viewName={effectiveUrlState.view}>
      {effectiveUrlState.view === 'now' && (
        <NowView
          selectedDate={effectiveSelectedDate}
          onSelectDate={(d) =>
            onUpdateUrlState(
              {
                ...effectiveUrlState,
                view: 'now',
                date:
                  d === overnightLiveDate && !effectiveUrlState.period
                    ? null
                    : d,
                section: null,
              },
              'replace',
            )
          }
          selectedPeriodId={effectiveUrlState.period}
          onSelectPeriodId={(periodId) =>
            onUpdateUrlState(
              {
                ...effectiveUrlState,
                view: 'now',
                date:
                  effectiveUrlState.date ??
                  (overnightLiveDate !== todayIslamicDate
                    ? overnightLiveDate
                    : null),
                period: periodId,
                section: null,
              },
              'replace',
            )
          }
          onSelectDateAndPeriod={(d, periodId) =>
            onUpdateUrlState(
              {
                ...effectiveUrlState,
                view: 'now',
                date: d === overnightLiveDate && !periodId ? null : d,
                period: periodId,
                section: null,
              },
              'replace',
            )
          }
          onResetToToday={() =>
            onUpdateUrlState(
              {
                ...effectiveUrlState,
                view: 'now',
                date: null,
                period: null,
                section: null,
              },
              'replace',
            )
          }
          onNavigateToCatchUp={() => onNavigate('qadaa', 'catchup')}
          onNavigateToSettings={(section) =>
            onNavigate('settings', null, section)
          }
          onOpenCellEditor={onOpenCellEditor}
          onActionFeedback={onActionFeedback}
          isCompactNow={isCompactNow}
        />
      )}

      {effectiveUrlState.view === 'week' && (
        <WeekView
          oneGlanceMode={oneGlanceMode}
          onSetOneGlanceMode={onSetOneGlanceMode}
          onNavigateToSettings={(section) =>
            onNavigate('settings', null, section)
          }
          onOpenCellEditor={onOpenCellEditor}
          onActionFeedback={onActionFeedback}
        />
      )}

      {effectiveUrlState.view === 'qadaa' && (
        <QadaaView
          activeTab={effectiveUrlState.tab}
          onSelectTab={(tab) =>
            onUpdateUrlState(
              {
                ...effectiveUrlState,
                view: 'qadaa',
                tab,
                section: null,
              },
              'replace',
            )
          }
          onOpenCellEditor={onOpenCellEditor}
          onActionFeedback={onActionFeedback}
        />
      )}

      {effectiveUrlState.view === 'analytics' && (
        <AnalyticsView onNavigate={onNavigate} />
      )}

      {effectiveUrlState.view === 'settings' && (
        <SettingsView
          initialSection={effectiveUrlState.section}
          onConsumeInitialSection={onConsumeInitialSection}
          onOpenChangelog={onOpenChangelog}
          onCheckForUpdates={onCheckForUpdates}
          onStatusMessage={onSettingsStatusMessage}
        />
      )}
    </ViewErrorBoundary>
  );
}
