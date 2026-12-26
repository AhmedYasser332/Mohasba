'use client';

import React, { useState } from 'react';
import { AR_STRINGS } from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { AnalyticsOverviewTab } from './analytics/analytics-overview-tab';
import { ExportPreviewModal } from './analytics/export-preview-modal';
import { NotesJournalTab } from './analytics/notes-journal-tab';
import { useAnalyticsLogHistory } from './analytics/use-analytics-log-history';
import { WeeklyMuhasabahTab } from './analytics/weekly-muhasabah-tab';

type AnalyticsTabId = 'overview' | 'muhasabah' | 'notes';

interface AnalyticsViewProps {
  onNavigate?: (
    view: 'now' | 'qadaa' | 'settings',
    tab?: string | null,
    section?: string | null,
  ) => void;
}

export function AnalyticsView({ onNavigate }: AnalyticsViewProps = {}) {
  const { currentUser } = useMohasba();
  const userKey = currentUser?.id ?? 'local';
  return <AnalyticsViewInner key={userKey} onNavigate={onNavigate} />;
}

function AnalyticsViewInner({ onNavigate }: AnalyticsViewProps) {
  const {
    currentUser,
    isOnline,
    periods,
    actions,
    targetVersions,
    logs,
    todayIslamicDate,
    windowBoundaryNowMs,
    settings,
    refreshBootstrap,
  } = useMohasba();

  const [activeTab, setActiveTab] = useState<AnalyticsTabId>('overview');
  const [exportModalOpen, setExportModalOpen] = useState(false);

  const {
    mergedLogs,
    loadingRange,
    truncated,
    offlineRangeNotice,
    rangeError,
    ensureRangeLoaded,
  } = useAnalyticsLogHistory({
    localLogs: logs,
    isOnline,
    todayIslamicDate,
    workspaceEpoch: settings?.workspace_epoch ?? 1,
  });

  if (periods.length === 0) {
    return (
      <section className="panel" aria-label={AR_STRINGS.analytics.title}>
        <div className="empty-state" data-testid="analytics-blank-slate">
          <span>
            جدولك فارغ حالياً — أضف أول فترة أو استورد قالباً لتبدأ إحصائياتك بالظهور.
          </span>
          {onNavigate && (
            <div className="flex flex-wrap justify-center gap-2 mt-3">
              <button
                type="button"
                className="btn btn-live min-h-[44px]"
                onClick={() => onNavigate('settings', null, 'periods')}
              >
                إضافة أول فترة
              </button>
              <button
                type="button"
                className="btn min-h-[44px]"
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

  if (!settings || !todayIslamicDate) {
    return (
      <section className="panel" aria-label={AR_STRINGS.analytics.title}>
        <div className="empty-state">
          <span>لا توجد بيانات تحليلية متاحة حالياً.</span>
        </div>
      </section>
    );
  }

  return (
    <div className="view-stack" aria-label={AR_STRINGS.analytics.title}>
      {/* Unified Analytics v2 Header + 3 Tabs + Interactive Export Preview Button */}
      <section className="panel">
        <div className="panel-header flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="panel-title m-0">{AR_STRINGS.analytics.title}</h2>
            {loadingRange && (
              <span className="panel-meta text-xs">جاري تحميل الأرشيف...</span>
            )}
          </div>

          <button
            type="button"
            className="btn btn-live min-h-[44px]"
            data-testid="analytics-open-export-preview-btn"
            onClick={() => setExportModalOpen(true)}
          >
            معاينة وتصدير ملخص
          </button>
        </div>

        <div
          className="auth-gate-tabs"
          role="tablist"
          aria-label="أقسام التحليلات"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'overview'}
            className={`auth-tab-btn min-h-[44px] ${activeTab === 'overview' ? 'is-active' : ''}`}
            data-testid="analytics-tab-overview"
            onClick={() => setActiveTab('overview')}
          >
            نظرة عامة والخريطة
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'muhasabah'}
            className={`auth-tab-btn min-h-[44px] ${activeTab === 'muhasabah' ? 'is-active' : ''}`}
            data-testid="analytics-tab-muhasabah"
            onClick={() => setActiveTab('muhasabah')}
          >
            المراجعة الأسبوعية
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'notes'}
            className={`auth-tab-btn min-h-[44px] ${activeTab === 'notes' ? 'is-active' : ''}`}
            data-testid="analytics-tab-notes"
            onClick={() => setActiveTab('notes')}
          >
            سجل الملاحظات
          </button>
        </div>

        {(truncated || offlineRangeNotice || rangeError) && (
          <div className="px-4 py-2 text-xs panel-meta border-t border-[var(--border-hairline)] flex flex-col gap-1">
            {rangeError && (
              <span className="text-[var(--missed-ink)]">{rangeError}</span>
            )}
            {truncated && (
              <span>
                تنبيه: النطاق المحدد ضخم جداً — تم عرض أحدث 15,000 سجل، اختر نطاقاً أصغر لدقة كاملة.
              </span>
            )}
            {offlineRangeNotice && (
              <span>
                أنت غير متصل بالإنترنت — تُعرض البيانات المحفوظة محلياً فقط حالياً.
              </span>
            )}
          </div>
        )}
      </section>

      {activeTab === 'overview' && (
        <AnalyticsOverviewTab
          periods={periods}
          actions={actions}
          targetVersions={targetVersions}
          logs={mergedLogs}
          todayIslamicDate={todayIslamicDate}
          windowBoundaryNowMs={windowBoundaryNowMs}
          settings={settings}
          ensureRangeLoaded={ensureRangeLoaded}
          onNavigate={onNavigate}
        />
      )}

      {activeTab === 'muhasabah' && (
        <WeeklyMuhasabahTab
          userId={currentUser?.id ?? 'local'}
          isOnline={isOnline}
          periods={periods}
          actions={actions}
          targetVersions={targetVersions}
          logs={mergedLogs}
          todayIslamicDate={todayIslamicDate}
          settings={settings}
          ensureRangeLoaded={ensureRangeLoaded}
          onRefreshBootstrap={() => refreshBootstrap({ full: true })}
          onNavigate={onNavigate}
        />
      )}

      {activeTab === 'notes' && (
        <NotesJournalTab
          periods={periods}
          actions={actions}
          logs={mergedLogs}
          todayIslamicDate={todayIslamicDate}
          loadingRange={loadingRange}
          ensureRangeLoaded={ensureRangeLoaded}
        />
      )}

      {exportModalOpen && (
        <ExportPreviewModal
          key={`${currentUser?.id ?? 'local'}:${todayIslamicDate}`}
          open
          isOnline={isOnline}
          userId={currentUser?.id ?? 'local'}
          userDisplayName={
            currentUser?.display_name ?? currentUser?.username ?? ''
          }
          weekStartDay={settings.week_start_day ?? 6}
          todayIslamicDate={todayIslamicDate}
          periods={periods}
          actions={actions}
          targetVersions={targetVersions}
          logs={mergedLogs}
          loadingRange={loadingRange}
          rangeError={rangeError}
          offlineRangeNotice={offlineRangeNotice}
          truncated={truncated}
          ensureRangeLoaded={ensureRangeLoaded}
          onClose={() => setExportModalOpen(false)}
        />
      )}
    </div>
  );
}
