'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  addDaysIso,
  buildFilteredExportCsv,
  computeFilteredExportReport,
  diffDaysIso,
  getWeekStartIso,
  listActiveEntitiesInRange,
  type Action,
  type DailyLog,
  type ExportFilterConfig,
  type Period,
} from '@/domain';
import {
  exportTextFileCrossPlatform,
  printReportWindow,
} from '../../../runtime/external-url';
import { IconCross } from '../../icons';

interface SavedExportPreset {
  id: string;
  name: string;
  filter: ExportFilterConfig;
}

function getPresetStorageKey(userId: string): string {
  return `mohasba:export-presets:v1:${userId}`;
}

function loadSavedPresets(userId: string): SavedExportPreset[] {
  try {
    const raw = localStorage.getItem(getPresetStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 10) : [];
  } catch {
    return [];
  }
}

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '-';
  return `${Math.round(rate * 100)}%`;
}

export interface ExportPreviewModalProps {
  open: boolean;
  userId: string;
  userDisplayName: string;
  weekStartDay: number;
  todayIslamicDate: string;
  periods: readonly Period[];
  actions: readonly Action[];
  logs: readonly DailyLog[];
  loadingRange: boolean;
  rangeError?: string | null;
  offlineRangeNotice?: boolean;
  truncated?: boolean;
  ensureRangeLoaded: (
    fromIso: string,
    toIso: string,
    opts?: { includeQadaaContext?: boolean },
  ) => Promise<boolean>;
  onClose: () => void;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function ExportPreviewModal({
  open,
  userId,
  userDisplayName,
  weekStartDay,
  todayIslamicDate,
  periods,
  actions,
  logs,
  loadingRange,
  rangeError = null,
  offlineRangeNotice = false,
  truncated = false,
  ensureRangeLoaded,
  onClose,
}: ExportPreviewModalProps) {
  const [fromIso, setFromIso] = useState(() =>
    addDaysIso(todayIslamicDate, -6),
  );
  const [toIso, setToIso] = useState(() => todayIslamicDate);
  const [hiddenPeriodIds, setHiddenPeriodIds] = useState<string[]>([]);
  const [hiddenActionIds, setHiddenActionIds] = useState<string[]>([]);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [includeDailyTable, setIncludeDailyTable] = useState(true);
  const [includeQadaa, setIncludeQadaa] = useState(true);
  const [includeUserName, setIncludeUserName] = useState(true);

  const [presets, setPresets] = useState<SavedExportPreset[]>(() =>
    loadSavedPresets(userId),
  );
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [exportStatus, setExportStatus] = useState<string | null>(null);

  const rangeValid =
    ISO_DATE_RE.test(fromIso) && ISO_DATE_RE.test(toIso) && fromIso <= toIso;

  const effectiveToIso = useMemo(() => {
    if (!rangeValid) return toIso;
    const rawSpan = diffDaysIso(fromIso, toIso) + 1;
    return rawSpan > 366 ? addDaysIso(fromIso, 365) : toIso;
  }, [fromIso, rangeValid, toIso]);
  const wasClampedTo366 = rangeValid && effectiveToIso !== toIso;

  useEffect(() => {
    if (!open || !rangeValid) return;
    void ensureRangeLoaded(fromIso, effectiveToIso, {
      includeQadaaContext: includeQadaa,
    });
  }, [effectiveToIso, ensureRangeLoaded, fromIso, includeQadaa, open, rangeValid]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const activeEntities = useMemo(
    () =>
      rangeValid
        ? listActiveEntitiesInRange({
            periods,
            actions,
            fromIso,
            toIso: effectiveToIso,
          })
        : { periods: [], actions: [] },
    [actions, effectiveToIso, fromIso, periods, rangeValid],
  );

  const filterConfig: ExportFilterConfig = useMemo(
    () => ({
      hiddenPeriodIds,
      hiddenActionIds,
      includeNotes,
      includeDailyTable,
      includeQadaa,
      includeUserName,
    }),
    [
      hiddenActionIds,
      hiddenPeriodIds,
      includeDailyTable,
      includeNotes,
      includeQadaa,
      includeUserName,
    ],
  );

  const report = useMemo(
    () =>
      computeFilteredExportReport({
        periods,
        actions,
        logs,
        fromIso,
        toIso: effectiveToIso,
        filter: filterConfig,
      }),
    [actions, effectiveToIso, filterConfig, fromIso, logs, periods],
  );

  if (!open) return null;

  const hiddenPeriodSet = new Set(hiddenPeriodIds);
  const hiddenActionSet = new Set(hiddenActionIds);

  const togglePeriod = (id: string) => {
    setHiddenPeriodIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleAction = (id: string) => {
    setHiddenActionIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const applyDatePreset = (kind: '7d' | '30d' | 'week') => {
    if (kind === '7d') {
      setFromIso(addDaysIso(todayIslamicDate, -6));
      setToIso(todayIslamicDate);
    } else if (kind === '30d') {
      setFromIso(addDaysIso(todayIslamicDate, -29));
      setToIso(todayIslamicDate);
    } else {
      const ws = getWeekStartIso(todayIslamicDate, weekStartDay);
      setFromIso(ws);
      setToIso(todayIslamicDate);
    }
  };

  const handleSavePreset = () => {
    const clean = presetNameDraft.trim();
    if (!clean) return;
    const next: SavedExportPreset[] = [
      ...presets.filter((p) => p.name !== clean),
      {
        id: `${Date.now()}`,
        name: clean,
        filter: filterConfig,
      },
    ].slice(-10);
    setPresets(next);
    setPresetNameDraft('');
    try {
      localStorage.setItem(getPresetStorageKey(userId), JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleLoadPreset = (preset: SavedExportPreset) => {
    setHiddenPeriodIds([...preset.filter.hiddenPeriodIds]);
    setHiddenActionIds([...preset.filter.hiddenActionIds]);
    setIncludeNotes(preset.filter.includeNotes);
    setIncludeDailyTable(preset.filter.includeDailyTable);
    setIncludeQadaa(preset.filter.includeQadaa);
    setIncludeUserName(preset.filter.includeUserName);
  };

  const handleDeletePreset = (id: string) => {
    const next = presets.filter((p) => p.id !== id);
    setPresets(next);
    try {
      localStorage.setItem(getPresetStorageKey(userId), JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleExportCsv = async () => {
    const csv = buildFilteredExportCsv(report, {
      userName: includeUserName ? userDisplayName : null,
      includeNotes,
      includeDailyTable,
      includeQadaa,
    });
    const res = await exportTextFileCrossPlatform({
      filename: `mohasba-summary-${report.fromIso}-to-${report.toIso}.csv`,
      mimeType: 'text/csv',
      content: csv,
    });
    setExportStatus(
      res.ok
        ? res.via === 'native_share'
          ? 'تم فتح نافذة مشاركة ملف CSV بنجاح.'
          : 'تم تنزيل ملف CSV (متوافق مع Excel العربي) بنجاح.'
        : 'تعذر تصدير ملف CSV حالياً.',
    );
  };

  const handlePrintPdf = async () => {
    setExportStatus(null);
    const ok = await printReportWindow(
      `Mohasba-${report.fromIso}-to-${report.toIso}`,
    );
    if (!ok) {
      setExportStatus('تعذر فتح نافذة الطباعة / PDF على هذا الجهاز.');
    }
  };

  const renderPrintableDocument = () => (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-2 border-b-2 border-[#0f5257]">
        <div>
          <h2 className="text-lg font-bold m-0">
            ملخص جدول المحاسبة
            {includeUserName && userDisplayName ? ` — ${userDisplayName}` : ''}
          </h2>
          <p className="text-xs text-[var(--ink-secondary)] m-0 nums">
            النطاق: <bdi dir="ltr">{report.fromIso}</bdi> إلى{' '}
            <bdi dir="ltr">{report.toIso}</bdi> ({report.daysCount} يوماً)
          </p>
        </div>
        <div className="text-sm font-bold nums">
          الالتزام المرجّح: {formatRate(report.overallRate)}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs nums">
        <div className="mohasba-print-card p-2 rounded border border-[var(--border-hairline)]">
          <div className="panel-meta">إجمالي المسجّل</div>
          <strong className="text-base">{report.totalLogged}</strong>
        </div>
        <div className="mohasba-print-card p-2 rounded border border-[var(--border-hairline)]">
          <div className="panel-meta">تم في الوقت</div>
          <strong className="text-base">{report.totalDone}</strong>
        </div>
        <div className="mohasba-print-card p-2 rounded border border-[var(--border-hairline)]">
          <div className="panel-meta">قضاء</div>
          <strong className="text-base">{report.totalQadaa}</strong>
        </div>
        <div className="mohasba-print-card p-2 rounded border border-[var(--border-hairline)]">
          <div className="panel-meta">
            {includeQadaa ? 'رصيد القضاء المفتوح' : 'فائت'}
          </div>
          <strong className="text-base">
            {includeQadaa ? report.openQadaaInSubset : report.totalMissed}
          </strong>
        </div>
      </div>

      {report.periods.length === 0 ? (
        <p className="text-xs text-center py-4 panel-meta">
          جميع الفترات والأعمال مخفية حالياً — فعّل عملاً واحداً على الأقل لإظهاره في الملخص.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {report.periods.map((p) => (
            <div
              key={p.periodId}
              className="border border-[var(--border-hairline)] rounded"
            >
              <div className="px-3 py-2 bg-[var(--bg-subtle)] flex items-center justify-between text-xs font-bold">
                <span>{p.periodTitle}</span>
                <span className="nums">{formatRate(p.weightedRate)}</span>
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
                  {p.actions.map((a) => (
                    <tr
                      key={a.actionId}
                      className="border-b border-[var(--border-hairline)] last:border-0"
                    >
                      <td className="p-2">{a.actionTitle}</td>
                      <td className="p-2 text-center nums font-semibold">
                        {formatRate(a.weightedRate)}
                      </td>
                      <td className="p-2 text-center nums">{a.doneCount}</td>
                      <td className="p-2 text-center nums">{a.percentCount}</td>
                      <td className="p-2 text-center nums">{a.qadaaCount}</td>
                      <td className="p-2 text-center nums">{a.missedCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {(() => {
        const loggedDailyRows = report.dailyRows.filter((d) => d.loggedCount > 0);
        if (!includeDailyTable || loggedDailyRows.length === 0) return null;
        return (
          <div className="border border-[var(--border-hairline)] rounded">
            <div className="px-3 py-2 bg-[var(--bg-subtle)] text-xs font-bold">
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
                    <td className="p-2 text-center nums">{d.percentCount}</td>
                    <td className="p-2 text-center nums">{d.qadaaCount}</td>
                    <td className="p-2 text-center nums">{d.missedCount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })()}

      {includeNotes && report.notes.length > 0 && (
        <div className="border border-[var(--border-hairline)] rounded p-3">
          <h4 className="text-xs font-bold mt-0 mb-2">الملاحظات المرفقة</h4>
          <div className="flex flex-col gap-1.5 text-xs">
            {report.notes.map((n, idx) => (
              <div key={`${n.isoDate}-${idx}`} className="mohasba-print-card">
                <strong className="nums">{n.isoDate}</strong> · {n.actionTitle}:{' '}
                {n.note}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <>
      <div
        className="modal-backdrop"
        role="presentation"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className="modal-card w-full max-w-[960px] max-h-[92dvh] overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="export-preview-title"
          data-testid="export-preview-modal"
        >
          <div className="panel-header flex items-center justify-between gap-2">
            <div>
              <h2 id="export-preview-title" className="panel-title m-0">
                معاينة وتصدير الملخص (التحكم بالخصوصية)
              </h2>
              <span className="panel-meta text-xs">
                أخفِ أي عمل خاص — تُعاد حسابات الملخص بالكامل بدون أي أثر للأعمال المخفية
              </span>
            </div>
            <button
              type="button"
              className="btn btn-icon min-h-[44px] min-w-[44px]"
              aria-label="إغلاق المعاينة"
              onClick={onClose}
            >
              <IconCross size="sm" />
            </button>
          </div>

          <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left/Start Controls Column */}
            <div className="lg:col-span-5 flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  className="btn btn-sm min-h-[36px]"
                  onClick={() => applyDatePreset('7d')}
                >
                  آخر 7 أيام
                </button>
                <button
                  type="button"
                  className="btn btn-sm min-h-[36px]"
                  onClick={() => applyDatePreset('30d')}
                >
                  آخر 30 يوماً
                </button>
                <button
                  type="button"
                  className="btn btn-sm min-h-[36px]"
                  onClick={() => applyDatePreset('week')}
                >
                  الأسبوع الحالي
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="field-label">
                  <span>من تاريخ</span>
                  <input
                    type="date"
                    dir="ltr"
                    max={toIso}
                    className="field-input nums min-h-[44px]"
                    value={fromIso}
                    onChange={(e) => setFromIso(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  <span>إلى تاريخ</span>
                  <input
                    type="date"
                    dir="ltr"
                    min={fromIso}
                    max={todayIslamicDate}
                    className="field-input nums min-h-[44px]"
                    value={toIso}
                    onChange={(e) => setToIso(e.target.value)}
                  />
                </label>
              </div>

              {/* Saved Local Presets */}
              <div className="p-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex flex-col gap-2">
                <span className="text-xs font-bold">
                  قوالب التصدير المحفوظة (مثل: ملخص للشيخ)
                </span>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    className="field-input flex-1 min-h-[38px]"
                    maxLength={40}
                    placeholder="اسم القالب..."
                    value={presetNameDraft}
                    onChange={(e) => setPresetNameDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm min-h-[38px]"
                    disabled={!presetNameDraft.trim()}
                    onClick={handleSavePreset}
                  >
                    حفظ
                  </button>
                </div>
                {presets.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {presets.map((pr) => (
                      <div
                        key={pr.id}
                        className="inline-flex items-center gap-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                      >
                        <button
                          type="button"
                          className="bg-transparent border-0 p-0 cursor-pointer font-semibold text-inherit"
                          onClick={() => handleLoadPreset(pr)}
                        >
                          {pr.name}
                        </button>
                        <button
                          type="button"
                          aria-label={`حذف قالب ${pr.name}`}
                          className="bg-transparent border-0 p-0 cursor-pointer text-[var(--ink-muted)]"
                          onClick={() => handleDeletePreset(pr.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Visibility Toggles */}
              <div className="flex flex-col gap-1.5 text-xs">
                <label className="flex items-center gap-2 min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeUserName}
                    onChange={(e) => setIncludeUserName(e.target.checked)}
                  />
                  <span>إظهار اسمي في الترويسة</span>
                </label>
                <label className="flex items-center gap-2 min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeQadaa}
                    onChange={(e) => setIncludeQadaa(e.target.checked)}
                  />
                  <span>إظهار رصيد القضاء للأعمال الظاهرة</span>
                </label>
                <label className="flex items-center gap-2 min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeDailyTable}
                    onChange={(e) => setIncludeDailyTable(e.target.checked)}
                  />
                  <span>تضمين جدول الملخص اليومي</span>
                </label>
                <label className="flex items-center gap-2 min-h-[36px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeNotes}
                    onChange={(e) => setIncludeNotes(e.target.checked)}
                  />
                  <span>تضمين الملاحظات اليومية</span>
                </label>
              </div>

              {/* Per-Period & Per-Action Privacy Checklist */}
              <div className="border border-[var(--border-hairline)] rounded p-2.5 max-h-[260px] overflow-y-auto flex flex-col gap-2">
                <span className="text-xs font-bold">
                  اختر ما يظهر في التقرير ({activeEntities.actions.length} عمل في النطاق)
                </span>
                {activeEntities.periods.map((p) => {
                  const pHidden = hiddenPeriodSet.has(p.id);
                  const pActs = activeEntities.actions.filter(
                    (a) => a.period_id === p.id,
                  );
                  return (
                    <div key={p.id} className="flex flex-col gap-1">
                      <label className="flex items-center gap-2 font-bold text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={!pHidden}
                          onChange={() => togglePeriod(p.id)}
                        />
                        <span>
                          {p.title}
                          {p.archived_at ? ' (مؤرشفة)' : ''}
                        </span>
                      </label>
                      {!pHidden && (
                        <div className="ps-5 flex flex-col gap-1">
                          {pActs.map((a) => (
                            <label
                              key={a.id}
                              className="flex items-center gap-2 text-xs cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                data-testid={`export-toggle-action-${a.id}`}
                                checked={!hiddenActionSet.has(a.id)}
                                onChange={() => toggleAction(a.id)}
                              />
                              <span>
                                {a.title}
                                {a.archived_at ? ' (مؤرشف)' : ''}
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {wasClampedTo366 && (
                <div className="confirm-banner text-xs" role="status">
                  <span>
                    الحد الأقصى للتقرير الواحد هو 366 يوماً — تم ضبط نهاية التقرير
                    تلقائياً إلى <bdi dir="ltr">{effectiveToIso}</bdi>.
                  </span>
                </div>
              )}

              {(rangeError || offlineRangeNotice || truncated) && (
                <div
                  className={`status-note text-xs ${rangeError ? 'is-error' : ''}`}
                  role={rangeError ? 'alert' : 'status'}
                >
                  {rangeError
                    ? rangeError
                    : truncated
                      ? 'تنبيه: تجاوز النطاق 15,000 سجل — اختر مدة أقصر لتقرير كامل 100%.'
                      : 'أنت غير متصل بالإنترنت — قد لا يشمل التقرير السجلات الأقدم من المخزّن محلياً.'}
                </div>
              )}

              {exportStatus && (
                <div className="status-note" role="status">
                  {exportStatus}
                </div>
              )}

              <div className="flex flex-wrap gap-2 pt-2 border-t border-[var(--border-hairline)]">
                <button
                  type="button"
                  className="btn btn-live min-h-[44px] flex-1"
                  data-testid="export-print-pdf-btn"
                  disabled={
                    !rangeValid ||
                    loadingRange ||
                    Boolean(rangeError) ||
                    report.periods.length === 0
                  }
                  onClick={() => void handlePrintPdf()}
                >
                  {loadingRange ? 'جاري تحميل السجلات...' : 'طباعة / حفظ PDF'}
                </button>
                <button
                  type="button"
                  className="btn min-h-[44px] flex-1"
                  data-testid="export-csv-btn"
                  disabled={
                    !rangeValid ||
                    loadingRange ||
                    Boolean(rangeError) ||
                    report.periods.length === 0
                  }
                  onClick={() => void handleExportCsv()}
                >
                  تصدير CSV
                </button>
              </div>
            </div>

            {/* Live Preview Pane */}
            <div
              className="lg:col-span-7 border border-[var(--border-hairline)] rounded bg-[var(--bg-surface)] max-h-[65dvh] overflow-y-auto"
              data-testid="export-live-preview-pane"
            >
              {renderPrintableDocument()}
            </div>
          </div>
        </div>
      </div>

      {/* Pure @media print portal (Web, Tauri Desktop, and async Android PrintManager) */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div className="mohasba-print-portal" aria-hidden="true">
            {renderPrintableDocument()}
          </div>,
          document.body,
        )}
    </>
  );
}
