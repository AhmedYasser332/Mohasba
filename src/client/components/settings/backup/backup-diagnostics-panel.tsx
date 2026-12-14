'use client';

import React, { useMemo, useState, useSyncExternalStore } from 'react';
import {
  clearDebugEvents,
  computeDebugLatencyStats,
  formatDebugReportText,
  getDebugEvents,
  getEmptyDebugEvents,
  subscribeDebugEvents,
} from '../../../observability/debug-log';
import { IconCopy, IconTrash } from '../../icons';

export function BackupDiagnosticsPanel() {
  const [diagOpen, setDiagOpen] = useState(false);
  const diagEvents = useSyncExternalStore(
    subscribeDebugEvents,
    getDebugEvents,
    getEmptyDebugEvents,
  );
  const [diagCopyFeedback, setDiagCopyFeedback] = useState<string | null>(null);

  const diagStats = useMemo(
    () => computeDebugLatencyStats(diagEvents),
    [diagEvents],
  );

  const handleCopyDebugReport = async () => {
    const report = formatDebugReportText(diagEvents);
    try {
      if (
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(report);
        setDiagCopyFeedback('تم نسخ تقرير التشخيص والأداء للحافظة.');
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = report;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setDiagCopyFeedback('تم نسخ تقرير التشخيص والأداء للحافظة.');
    } catch {
      setDiagCopyFeedback('تعذر النسخ التلقائي — حاول مرة أخرى.');
    }
  };

  return (
    <div
      className="settings-row is-vertical"
      data-testid="settings-diagnostics-section"
      data-setting-id="backup-debug-report"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="settings-row-info">
          <div className="flex flex-wrap items-center gap-2">
            <span className="settings-row-title">
              سجل التشخيص والأداء (محلي)
            </span>
            <span className="target-tag nums">
              {diagStats.totalEvents} حدث
              {diagStats.errorCount > 0 ? ` · ${diagStats.errorCount} خطأ` : ''}
            </span>
          </div>
          <span className="settings-row-desc">
            يسجل أزمنة الشبكة والخادم وقاعدة البيانات والأخطاء محلياً على جهازك فقط (بدون أي بيانات شخصية أو كلمات سر).
          </span>
        </div>
        <button
          type="button"
          className="btn"
          data-testid="toggle-diagnostics-btn"
          onClick={() => setDiagOpen((prev) => !prev)}
        >
          <span>{diagOpen ? 'إخفاء' : 'عرض السجل'}</span>
        </button>
      </div>

      {diagOpen && (
        <div className="flex flex-col gap-3">
          <div className="diag-metrics-grid nums">
            <div className="diag-metric-cell">
              <span className="panel-meta">متوسط الشبكة</span>
              <strong>
                {diagStats.avgNetMs !== null ? `${diagStats.avgNetMs} ms` : '—'}
              </strong>
            </div>
            <div className="diag-metric-cell">
              <span className="panel-meta">أقصى استجابة</span>
              <strong>
                {diagStats.maxNetMs !== null ? `${diagStats.maxNetMs} ms` : '—'}
              </strong>
            </div>
            <div className="diag-metric-cell">
              <span className="panel-meta">متوسط DB</span>
              <strong>
                {diagStats.avgDbMs !== null ? `${diagStats.avgDbMs} ms` : '—'}
              </strong>
            </div>
            <div className="diag-metric-cell">
              <span className="panel-meta">التخزين المحلي</span>
              <strong>
                {diagStats.avgIdbMs !== null ? `${diagStats.avgIdbMs} ms` : '—'}
              </strong>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-live"
              data-testid="copy-diagnostics-btn"
              disabled={diagEvents.length === 0}
              onClick={() => {
                void handleCopyDebugReport();
              }}
            >
              <IconCopy size="sm" />
              <span>نسخ التقرير للمطور</span>
            </button>
            <button
              type="button"
              className="btn"
              data-testid="clear-diagnostics-btn"
              disabled={diagEvents.length === 0}
              onClick={() => {
                clearDebugEvents();
                setDiagCopyFeedback('تم مسح السجل المحلي.');
              }}
            >
              <IconTrash size="sm" />
              <span>مسح السجل</span>
            </button>
            {diagCopyFeedback && (
              <span className="panel-meta" role="status">
                {diagCopyFeedback}
              </span>
            )}
          </div>

          {diagEvents.length === 0 ? (
            <span className="panel-meta">
              لا توجد أحداث مسجلة بعد في هذه الجلسة.
            </span>
          ) : (
            <div className="diag-events-list" dir="ltr">
              {[...diagEvents]
                .reverse()
                .slice(0, 40)
                .map((ev) => (
                  <div key={ev.id} className={`diag-event-row is-${ev.level}`}>
                    <span className="diag-ev-time nums">
                      {ev.ts.slice(11, 19)}
                    </span>
                    <span className={`diag-ev-level is-${ev.level}`}>
                      {ev.level.toUpperCase()}
                    </span>
                    <span className="diag-ev-name">{ev.name}</span>
                    {ev.status !== undefined && (
                      <span className="diag-ev-chip nums">HTTP {ev.status}</span>
                    )}
                    {ev.netMs !== undefined && (
                      <span className="diag-ev-chip nums">net {ev.netMs}ms</span>
                    )}
                    {ev.serverMs !== undefined && (
                      <span className="diag-ev-chip nums">
                        srv {ev.serverMs}ms
                      </span>
                    )}
                    {ev.dbMs !== undefined && (
                      <span className="diag-ev-chip nums">db {ev.dbMs}ms</span>
                    )}
                    {ev.idbMs !== undefined && (
                      <span className="diag-ev-chip nums">idb {ev.idbMs}ms</span>
                    )}
                    {ev.detail && (
                      <span className="diag-ev-detail">{ev.detail}</span>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
