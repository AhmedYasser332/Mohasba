'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  addDaysIso,
  buildFilteredExportCsv,
  computeFilteredExportReport,
  computeWeeklyOneGlancePages,
  diffDaysIso,
  getWeekStartIso,
  listActiveEntitiesInRange,
  type Action,
  type DailyLog,
  type ExportFilterConfig,
  type ExportLayoutMode,
  type Period,
  type TargetVersion,
  type WeeklyReflection,
} from '@/domain';
import { apiFetchJson } from '../../../api/api-client';
import { useModalBodyLock } from '../../../hooks/use-modal-body-lock';
import {
  exportTextFileCrossPlatform,
  printReportWindow,
} from '../../../runtime/external-url';
import { IconCross } from '../../icons';
import {
  ExportControlsPanel,
  type SavedExportPreset,
} from './export-controls-panel';
import { ExportOneGlanceSheet } from './export-one-glance-sheet';

function getPresetStorageKey(userId: string): string {
  return `mohasba:export-presets:v1:${userId}`;
}

function normalizeLoadedPreset(raw: unknown): SavedExportPreset | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : String(Date.now());
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;

  // Support legacy v2.6.0 `{ id, name, filter: ExportFilterConfig }` and v2.6.1 flat shape
  const src =
    obj.filter && typeof obj.filter === 'object'
      ? (obj.filter as Record<string, unknown>)
      : obj;

  const rawLayout = obj.layoutMode ?? src.layoutMode;
  const layoutMode: ExportLayoutMode =
    rawLayout === 'one_glance_only' ||
    rawLayout === 'summary_only' ||
    rawLayout === 'one_glance_plus_summary'
      ? rawLayout
      : 'one_glance_plus_summary';

  return {
    id,
    name,
    hiddenPeriodIds: Array.isArray(src.hiddenPeriodIds)
      ? src.hiddenPeriodIds.filter((x): x is string => typeof x === 'string')
      : [],
    hiddenActionIds: Array.isArray(src.hiddenActionIds)
      ? src.hiddenActionIds.filter((x): x is string => typeof x === 'string')
      : [],
    includeNotes: Boolean(src.includeNotes),
    includeDailyTable:
      typeof src.includeDailyTable === 'boolean' ? src.includeDailyTable : true,
    includeQadaa:
      typeof src.includeQadaa === 'boolean' ? src.includeQadaa : true,
    includeUserName:
      typeof src.includeUserName === 'boolean' ? src.includeUserName : true,
    layoutMode,
    includeWeeklyReflection:
      typeof obj.includeWeeklyReflection === 'boolean'
        ? obj.includeWeeklyReflection
        : true,
  };
}

function loadSavedPresets(userId: string): SavedExportPreset[] {
  try {
    const raw = localStorage.getItem(getPresetStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeLoadedPreset)
      .filter((x): x is SavedExportPreset => x !== null)
      .slice(0, 10);
  } catch {
    return [];
  }
}

export interface ExportPreviewModalProps {
  open: boolean;
  isOnline?: boolean;
  userId: string;
  userDisplayName: string;
  weekStartDay: number;
  todayIslamicDate: string;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions?: readonly TargetVersion[];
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
  isOnline = true,
  userId,
  userDisplayName,
  weekStartDay,
  todayIslamicDate,
  periods,
  actions,
  targetVersions = [],
  logs,
  loadingRange,
  rangeError = null,
  offlineRangeNotice = false,
  truncated = false,
  ensureRangeLoaded,
  onClose,
}: ExportPreviewModalProps) {
  const currentWeekStart = useMemo(
    () => getWeekStartIso(todayIslamicDate, weekStartDay),
    [todayIslamicDate, weekStartDay],
  );
  const fourWeeksStart = useMemo(
    () => addDaysIso(currentWeekStart, -21),
    [currentWeekStart],
  );
  const thirtyDaysStart = useMemo(
    () => addDaysIso(todayIslamicDate, -29),
    [todayIslamicDate],
  );

  // Default to Current Week (1 clean Islamic week)
  const [fromIso, setFromIso] = useState(() => currentWeekStart);
  const [toIso, setToIso] = useState(() => todayIslamicDate);
  const [layoutMode, setLayoutMode] = useState<ExportLayoutMode>(
    'one_glance_plus_summary',
  );
  const [hiddenPeriodIds, setHiddenPeriodIds] = useState<string[]>([]);
  const [hiddenActionIds, setHiddenActionIds] = useState<string[]>([]);
  const [includeNotes, setIncludeNotes] = useState(false);
  const [includeDailyTable, setIncludeDailyTable] = useState(false);
  const [includeQadaa, setIncludeQadaa] = useState(true);
  const [includeUserName, setIncludeUserName] = useState(true);
  const [includeWeeklyReflection, setIncludeWeeklyReflection] = useState(true);

  const [reflections, setReflections] = useState<WeeklyReflection[]>([]);
  const reflectionSeqRef = useRef(0);

  const [presets, setPresets] = useState<SavedExportPreset[]>(() =>
    loadSavedPresets(userId),
  );
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);

  useModalBodyLock(open, onClose);

  // Scope @media print hiding strictly while ExportPreviewModal is mounted/open
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    document.body.classList.add('mohasba-print-active');
    return () => {
      document.body.classList.remove('mohasba-print-active');
    };
  }, [open]);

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
  }, [
    effectiveToIso,
    ensureRangeLoaded,
    fromIso,
    includeQadaa,
    open,
    rangeValid,
  ]);

  // Fetch ranged weekly reflections aligned to week_start_date (non-fatal if offline/error; never leaks out-of-range reflections)
  useEffect(() => {
    if (!open || !rangeValid || !includeWeeklyReflection) return;
    const seq = ++reflectionSeqRef.current;
    if (!isOnline) {
      void Promise.resolve().then(() => {
        if (seq === reflectionSeqRef.current) setReflections([]);
      });
      return;
    }
    const reflFrom = getWeekStartIso(fromIso, weekStartDay);
    void (async () => {
      try {
        const res = await apiFetchJson<{ reflections?: WeeklyReflection[] }>(
          `/api/reflections?from=${encodeURIComponent(reflFrom)}&to=${encodeURIComponent(effectiveToIso)}`,
          { method: 'GET' },
        );
        if (seq !== reflectionSeqRef.current) return;
        if (res.ok && Array.isArray(res.data.reflections)) {
          setReflections(res.data.reflections);
        } else {
          setReflections([]);
        }
      } catch {
        if (seq === reflectionSeqRef.current) {
          setReflections([]);
        }
      }
    })();
  }, [
    effectiveToIso,
    fromIso,
    includeWeeklyReflection,
    isOnline,
    open,
    rangeValid,
    weekStartDay,
  ]);

  const scopedReflections = useMemo(() => {
    if (!rangeValid || !includeWeeklyReflection || !isOnline) return [];
    const reflFrom = getWeekStartIso(fromIso, weekStartDay);
    return reflections.filter(
      (r) => r.week_start_date >= reflFrom && r.week_start_date <= effectiveToIso,
    );
  }, [
    effectiveToIso,
    fromIso,
    includeWeeklyReflection,
    isOnline,
    rangeValid,
    reflections,
    weekStartDay,
  ]);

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

  const oneGlance = useMemo(
    () =>
      computeWeeklyOneGlancePages({
        periods,
        actions,
        logs,
        targetVersions,
        fromIso,
        toIso: effectiveToIso,
        weekStartDay,
        filter: filterConfig,
      }),
    [
      actions,
      effectiveToIso,
      filterConfig,
      fromIso,
      logs,
      periods,
      targetVersions,
      weekStartDay,
    ],
  );

  if (!open) return null;

  const hiddenPeriodSet = new Set(hiddenPeriodIds);
  const hiddenActionSet = new Set(hiddenActionIds);

  const activePresetTag: 'week' | '4w' | '30d' | 'custom' =
    toIso === todayIslamicDate && fromIso === currentWeekStart
      ? 'week'
      : toIso === todayIslamicDate && fromIso === fourWeeksStart
        ? '4w'
        : toIso === todayIslamicDate && fromIso === thirtyDaysStart
          ? '30d'
          : 'custom';

  const applyDatePreset = (preset: 'week' | '4w' | '30d') => {
    setToIso(todayIslamicDate);
    if (preset === 'week') {
      setFromIso(currentWeekStart);
    } else if (preset === '4w') {
      setFromIso(fourWeeksStart);
    } else {
      setFromIso(thirtyDaysStart);
    }
  };

  const togglePeriod = (id: string) => {
    setHiddenPeriodIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleAction = (id: string) => {
    const targetAction = activeEntities.actions.find((a) => a.id === id);
    if (targetAction && hiddenPeriodSet.has(targetAction.period_id)) {
      // Un-hide the parent period while hiding all sibling actions except the clicked one
      const siblingIds = activeEntities.actions
        .filter((a) => a.period_id === targetAction.period_id && a.id !== id)
        .map((a) => a.id);
      setHiddenPeriodIds((prev) =>
        prev.filter((pid) => pid !== targetAction.period_id),
      );
      setHiddenActionIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        for (const sid of siblingIds) next.add(sid);
        return Array.from(next);
      });
      return;
    }
    setHiddenActionIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSavePreset = () => {
    const clean = presetNameDraft.trim();
    if (!clean) return;
    const next: SavedExportPreset[] = [
      ...presets.filter((p) => p.name !== clean),
      {
        id: `${Date.now()}`,
        name: clean,
        hiddenPeriodIds: [...hiddenPeriodIds],
        hiddenActionIds: [...hiddenActionIds],
        includeNotes,
        includeDailyTable,
        includeQadaa,
        includeUserName,
        layoutMode,
        includeWeeklyReflection,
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

  const handleApplyPreset = (preset: SavedExportPreset) => {
    setHiddenPeriodIds([...preset.hiddenPeriodIds]);
    setHiddenActionIds([...preset.hiddenActionIds]);
    setIncludeNotes(preset.includeNotes);
    setIncludeDailyTable(preset.includeDailyTable);
    setIncludeQadaa(preset.includeQadaa);
    setIncludeUserName(preset.includeUserName);
    setLayoutMode(preset.layoutMode ?? 'one_glance_plus_summary');
    setIncludeWeeklyReflection(preset.includeWeeklyReflection ?? true);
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
        ? 'تم تصدير ملف CSV بنجاح (متوافق مع Excel والعربية).'
        : 'تعذر تصدير ملف CSV على هذا الجهاز.',
    );
  };

  const handlePrintPdf = async () => {
    setPrinting(true);
    setExportStatus(null);
    try {
      const ok = await printReportWindow(
        `جدول المحاسبة — ${report.fromIso} إلى ${report.toIso}`,
      );
      if (!ok) {
        setExportStatus(
          'تعذر فتح نافذة الطباعة على هذا الجهاز — يمكنك استخدام تصدير CSV.',
        );
      }
    } finally {
      setPrinting(false);
    }
  };

  const exportDisabled = !rangeValid || loadingRange || Boolean(rangeError);

  const modalNode = (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card w-full max-w-[1160px] max-h-[92dvh] flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-preview-title"
        data-testid="export-preview-modal"
      >
        <div className="panel-header flex items-center justify-between gap-2 shrink-0">
          <div>
            <h2 id="export-preview-title" className="panel-title m-0">
              معاينة وتصدير جدول المحاسبة
            </h2>
            <span className="panel-meta text-xs">
              يُصدَّر افتراضياً بوضع «نظرة واحدة» (أسبوع لكل صفحة) مع إمكانية
              إخفاء أي عمل خاص مباشرةً من المعاينة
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

        {(loadingRange ||
          rangeError ||
          offlineRangeNotice ||
          truncated ||
          wasClampedTo366 ||
          !rangeValid) && (
          <div className="px-4 py-2 text-xs border-b border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex flex-col gap-1 shrink-0">
            {!rangeValid && (
              <span className="text-[var(--missed-ink)] font-semibold">
                تأكد من أن تاريخ البداية أقدم من أو يساوي تاريخ النهاية.
              </span>
            )}
            {loadingRange && <span>جاري تحميل سجلات النطاق المحدد...</span>}
            {rangeError && (
              <span className="text-[var(--missed-ink)] font-semibold">
                {rangeError} — أعد المحاولة قبل التصدير لضمان اكتمال الأرقام.
              </span>
            )}
            {(offlineRangeNotice || (!isOnline && includeWeeklyReflection)) && (
              <span>
                أنت غير متصل حالياً — قد تقتصر المعاينة على السجلات المحفوظة
                محلياً، ولا تُضمَّن التأملات الأسبوعية إلا عند الاتصال بالإنترنت.
              </span>
            )}
            {truncated && (
              <span>
                تنبيه: تجاوز النطاق الحد الأقصى للسجلات — يُنصح بتضييق المدة
                الزمنية.
              </span>
            )}
            {wasClampedTo366 && (
              <span>
                تم تقييد التصدير بـ 366 يوماً كحد أقصى من تاريخ البداية.
              </span>
            )}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto p-4 grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Controls Column (Start / Right in RTL) */}
          <div className="lg:col-span-4 min-w-0">
            <ExportControlsPanel
              fromIso={fromIso}
              toIso={toIso}
              todayIslamicDate={todayIslamicDate}
              activePresetTag={activePresetTag}
              onApplyDatePreset={applyDatePreset}
              onChangeFromIso={setFromIso}
              onChangeToIso={setToIso}
              layoutMode={layoutMode}
              onChangeLayoutMode={setLayoutMode}
              includeUserName={includeUserName}
              onToggleUserName={() => setIncludeUserName((v) => !v)}
              includeQadaa={includeQadaa}
              onToggleQadaa={() => setIncludeQadaa((v) => !v)}
              includeDailyTable={includeDailyTable}
              onToggleDailyTable={() => setIncludeDailyTable((v) => !v)}
              includeNotes={includeNotes}
              onToggleNotes={() => setIncludeNotes((v) => !v)}
              includeWeeklyReflection={includeWeeklyReflection}
              onToggleWeeklyReflection={() =>
                setIncludeWeeklyReflection((v) => !v)
              }
              rangePeriods={activeEntities.periods}
              rangeActions={activeEntities.actions}
              hiddenPeriods={hiddenPeriodSet}
              hiddenActions={hiddenActionSet}
              onTogglePeriod={togglePeriod}
              onToggleAction={toggleAction}
              onShowAll={() => {
                setHiddenPeriodIds([]);
                setHiddenActionIds([]);
              }}
              onHideAll={() => {
                setHiddenPeriodIds(activeEntities.periods.map((p) => p.id));
              }}
              presets={presets}
              presetNameDraft={presetNameDraft}
              onChangePresetNameDraft={setPresetNameDraft}
              onSavePreset={handleSavePreset}
              onApplyPreset={handleApplyPreset}
              onDeletePreset={handleDeletePreset}
              exportDisabled={exportDisabled}
              printing={printing}
              onPrintPdf={() => {
                void handlePrintPdf();
              }}
              onExportCsv={() => {
                void handleExportCsv();
              }}
              statusMessage={exportStatus}
            />
          </div>

          {/* Live A4 Paper Preview Column */}
          <div className="lg:col-span-8 min-w-0">
            <div
              className="p-4 sm:p-5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-sm"
              data-testid="export-live-preview-pane"
            >
              <ExportOneGlanceSheet
                interactive
                layoutMode={layoutMode}
                report={report}
                oneGlance={oneGlance}
                reflections={scopedReflections}
                includeUserName={includeUserName}
                userDisplayName={userDisplayName}
                includeQadaa={includeQadaa}
                includeDailyTable={includeDailyTable}
                includeNotes={includeNotes}
                includeWeeklyReflection={includeWeeklyReflection}
                onHidePeriod={togglePeriod}
                onHideAction={toggleAction}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  const printPortal =
    typeof document !== 'undefined'
      ? createPortal(
          <div className="mohasba-print-portal" aria-hidden="true">
            <ExportOneGlanceSheet
              interactive={false}
              layoutMode={layoutMode}
              report={report}
              oneGlance={oneGlance}
              reflections={reflections}
              includeUserName={includeUserName}
              userDisplayName={userDisplayName}
              includeQadaa={includeQadaa}
              includeDailyTable={includeDailyTable}
              includeNotes={includeNotes}
              includeWeeklyReflection={includeWeeklyReflection}
            />
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      {typeof document !== 'undefined'
        ? createPortal(modalNode, document.body)
        : modalNode}
      {printPortal}
    </>
  );
}
