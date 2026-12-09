'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  getIsoDayOfWeek,
  resolveDisabledDaysForDate,
  type Action,
  type CatchUpItem,
} from '@/domain';
import { getNonRecoverableMisses } from '@/domain/qadaa';
import { useMohasba, useMohasbaClock } from '../../store/mohasba-provider';
import {
  DEFAULT_UNDO_HOLD_MS,
  type CellMutationInput,
} from '../../sync/outbox-engine';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../utils/arabic-plural';
import { AppDialog } from '../app-dialog';
import { formatArabicDateFull } from '../cell-display';
import type { CellEditorTarget } from '../cell-editor-dialog';
import { IconCheck, IconCross, IconMoreDots, IconQadaa, IconUndo } from '../icons';
import { Tooltip } from '../tooltip';

export type QadaaTabId = 'pending' | 'catchup' | 'nonrecoverable';

interface QadaaViewProps {
  activeTab: string | null;
  onSelectTab: (tab: QadaaTabId) => void;
  onOpenCellEditor?: (target: CellEditorTarget) => void;
  onActionFeedback?: (message: string) => void;
}

interface CatchUpPeriodGroup {
  key: string;
  periodTitle: string;
  items: CatchUpItem[];
}

interface CatchUpDateGroup {
  logDate: string;
  totalCount: number;
  periodGroups: CatchUpPeriodGroup[];
}

function normalizeQadaaTab(raw: string | null): QadaaTabId {
  if (raw === 'catchup') return 'catchup';
  if (raw === 'nonrecoverable' || raw === 'non_recoverable') {
    return 'nonrecoverable';
  }
  return 'pending';
}

function formatAgeDays(ageDays: number): string {
  if (ageDays <= 0) return 'اليوم';
  return `${AR_STRINGS.qadaa.ageDaysLabel} ${formatArabicCount(ageDays, ARABIC_NOUN_FORMS.day)}`;
}

export function QadaaView({
  activeTab,
  onSelectTab,
  onOpenCellEditor,
  onActionFeedback,
}: QadaaViewProps) {
  const {
    actions,
    periods,
    targetVersions,
    logs,
    todayIslamicDate,
    openQadaaQueue,
    logCellTap,
    logCellBatch,
    logBulkDeferToQadaa,
    undoMutation,
    undoBatch,
  } = useMohasba();
  const { catchUp48hItems } = useMohasbaClock();

  const QADAA_PAGE_SIZE = 50;
  const [visibleQadaaCount, setVisibleQadaaCount] = useState(QADAA_PAGE_SIZE);
  const [visibleNonRecCount, setVisibleNonRecCount] = useState(QADAA_PAGE_SIZE);
  const [pendingPeriodFilter, setPendingPeriodFilter] = useState<string>('all');
  const [selectedPendingKeys, setSelectedPendingKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [bulkQadaaBusy, setBulkQadaaBusy] = useState(false);
  const [catchUpTriageOpen, setCatchUpTriageOpen] = useState(false);

  const nonRecoverableMisses = useMemo(() => {
    if (!todayIslamicDate) return [];
    return getNonRecoverableMisses({
      actions,
      periods,
      targetVersions,
      logs,
      todayIslamicDate,
    });
  }, [actions, logs, periods, targetVersions, todayIslamicDate]);

  const [deferBusy, setDeferBusy] = useState(false);
  const [multiBatchUndoIds, setMultiBatchUndoIds] = useState<string[] | null>(
    null,
  );
  const [undoFeedback, setUndoFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearMultiBatchUndo = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setMultiBatchUndoIds(null);
  }, []);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current !== null) {
        clearTimeout(undoTimerRef.current);
      }
    };
  }, []);

  const currentTab = normalizeQadaaTab(activeTab);

  const pendingPeriods = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of openQadaaQueue) {
      if (item.period) {
        map.set(item.period.id, item.period.title);
      }
    }
    return Array.from(map.entries()).map(([id, title]) => ({ id, title }));
  }, [openQadaaQueue]);

  const filteredPendingQueue = useMemo(() => {
    if (pendingPeriodFilter === 'all') return openQadaaQueue;
    return openQadaaQueue.filter(
      (item) => item.period?.id === pendingPeriodFilter,
    );
  }, [openQadaaQueue, pendingPeriodFilter]);

  const visiblePendingItems = useMemo(
    () => filteredPendingQueue.slice(0, visibleQadaaCount),
    [filteredPendingQueue, visibleQadaaCount],
  );

  const pendingDateGroups = useMemo(() => {
    const byDate = new Map<string, typeof visiblePendingItems>();
    for (const item of visiblePendingItems) {
      const list = byDate.get(item.logDate) ?? [];
      list.push(item);
      byDate.set(item.logDate, list);
    }
    return Array.from(byDate.entries()).map(([logDate, items]) => ({
      logDate,
      items,
    }));
  }, [visiblePendingItems]);

  const validSelectedPendingItems = useMemo(() => {
    if (selectedPendingKeys.size === 0) return [];
    return openQadaaQueue.filter((item) =>
      selectedPendingKeys.has(`${item.action.id}::${item.logDate}`),
    );
  }, [openQadaaQueue, selectedPendingKeys]);

  const recoverableCatchUpItems = useMemo(
    () => catchUp48hItems.filter((item) => item.action.is_qadaa_eligible),
    [catchUp48hItems],
  );

  const catchUpGroups = useMemo<CatchUpDateGroup[]>(() => {
    const byDate = new Map<string, CatchUpItem[]>();
    for (const item of catchUp48hItems) {
      const list = byDate.get(item.logDate) ?? [];
      list.push(item);
      byDate.set(item.logDate, list);
    }

    const result: CatchUpDateGroup[] = [];
    for (const [logDate, dateItems] of byDate.entries()) {
      const byPeriod = new Map<string, CatchUpPeriodGroup>();
      for (const item of dateItems) {
        const p = item.governingPeriod ?? item.period;
        const pKey = p?.id ?? '__other__';
        let group = byPeriod.get(pKey);
        if (!group) {
          group = {
            key: `${logDate}::${pKey}`,
            periodTitle: p?.title ?? 'أعمال أخرى',
            items: [],
          };
          byPeriod.set(pKey, group);
        }
        group.items.push(item);
      }
      result.push({
        logDate,
        totalCount: dateItems.length,
        periodGroups: Array.from(byPeriod.values()),
      });
    }
    return result;
  }, [catchUp48hItems]);

  const handleResolveQadaa = async (
    action: Action,
    logDate: string,
    historicalTargetVersionId: string | null,
    existingAvailabilityOverride: 'ENABLED' | 'DISABLED' | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => {
    await logCellTap(
      {
        action,
        logDate,
        availability_override: existingAvailabilityOverride,
        status: 'QADAA_DONE',
        percent_value: null,
        qadaa_resolved_at: new Date().toISOString(),
        clientTargetVersionId: historicalTargetVersionId,
        note: existingNote,
        note_updated_at: existingNoteUpdatedAt,
      },
      DEFAULT_UNDO_HOLD_MS,
      true,
    );
    onActionFeedback?.(`تم القضاء: ${action.title}`);
  };

  const handleDismissQadaa = async (
    action: Action,
    logDate: string,
    historicalTargetVersionId: string | null,
    existingAvailabilityOverride: 'ENABLED' | 'DISABLED' | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => {
    await logCellTap(
      {
        action,
        logDate,
        availability_override: existingAvailabilityOverride,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: new Date().toISOString(),
        clientTargetVersionId: historicalTargetVersionId,
        note: existingNote,
        note_updated_at: existingNoteUpdatedAt,
      },
      DEFAULT_UNDO_HOLD_MS,
      true,
    );
    onActionFeedback?.(`تم تجاوز قضاء ${action.title} هذه المرة (يبقى فائتاً في الإحصائيات)`);
  };

  const handleRestoreQadaa = async (
    action: Action,
    logDate: string,
    historicalTargetVersionId: string | null,
    existingAvailabilityOverride: 'ENABLED' | 'DISABLED' | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => {
    await logCellTap(
      {
        action,
        logDate,
        availability_override: existingAvailabilityOverride,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        clientTargetVersionId: historicalTargetVersionId,
        note: existingNote,
        note_updated_at: existingNoteUpdatedAt,
      },
      DEFAULT_UNDO_HOLD_MS,
      true,
    );
    onActionFeedback?.(`تم إرجاع ${action.title} إلى قائمة القضاء`);
  };

  const togglePendingItemSelection = (key: string) => {
    setSelectedPendingKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAllVisiblePending = () => {
    const visibleKeys = visiblePendingItems.map(
      (item) => `${item.action.id}::${item.logDate}`,
    );
    const allSelected =
      visibleKeys.length > 0 &&
      visibleKeys.every((k) => selectedPendingKeys.has(k));
    setSelectedPendingKeys((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        for (const k of visibleKeys) next.delete(k);
      } else {
        for (const k of visibleKeys) next.add(k);
      }
      return next;
    });
  };

  const handleBulkPendingAction = async (
    mode: 'resolve' | 'dismiss' | 'excuse',
  ) => {
    if (bulkQadaaBusy || validSelectedPendingItems.length === 0) return;
    setBulkQadaaBusy(true);
    try {
      const nowIso = new Date().toISOString();
      const mutations: CellMutationInput[] = validSelectedPendingItems.map(
        (item) => {
          if (mode === 'resolve') {
            return {
              action: item.action,
              logDate: item.logDate,
              availability_override: item.log.availability_override,
              status: 'QADAA_DONE',
              percent_value: null,
              qadaa_resolved_at: nowIso,
              qadaa_dismissed_at: null,
              clientTargetVersionId:
                item.targetVersion?.id ?? item.log.target_version_id ?? null,
              note: item.log.note,
              note_updated_at: item.log.note_updated_at,
            };
          }
          if (mode === 'dismiss') {
            return {
              action: item.action,
              logDate: item.logDate,
              availability_override: item.log.availability_override,
              status: 'MISSED',
              percent_value: null,
              qadaa_resolved_at: null,
              qadaa_dismissed_at: nowIso,
              clientTargetVersionId:
                item.targetVersion?.id ?? item.log.target_version_id ?? null,
              note: item.log.note,
              note_updated_at: item.log.note_updated_at,
            };
          }
          return {
            action: item.action,
            logDate: item.logDate,
            availability_override: 'DISABLED',
            status: null,
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            clientTargetVersionId:
              item.targetVersion?.id ?? item.log.target_version_id ?? null,
            note: item.log.note,
            note_updated_at: item.log.note_updated_at,
          };
        },
      );
      const res = await logCellBatch(mutations, DEFAULT_UNDO_HOLD_MS, true);
      setSelectedPendingKeys(new Set());
      if (res.items.length > 0) {
        const countStr = formatArabicCount(
          res.items.length,
          ARABIC_NOUN_FORMS.action,
        );
        if (mode === 'resolve') {
          onActionFeedback?.(`تم تسجيل قضاء ${countStr}`);
        } else if (mode === 'dismiss') {
          onActionFeedback?.(`تم تجاوز قضاء ${countStr} هذه المرة`);
        } else {
          onActionFeedback?.(`تم إعذار ${countStr}`);
        }
      }
    } finally {
      setBulkQadaaBusy(false);
    }
  };

  const handleCatchUpTap = async (
    action: Action,
    logDate: string,
    status: 'DONE' | 'MISSED',
    targetVersionId: string | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => {
    const isDefaultOff = resolveDisabledDaysForDate(action, logDate).includes(
      getIsoDayOfWeek(logDate),
    );
    await logCellTap(
      {
        action,
        logDate,
        availability_override: isDefaultOff ? 'ENABLED' : null,
        status,
        percent_value: null,
        clientTargetVersionId: targetVersionId,
        note: existingNote,
        note_updated_at: existingNoteUpdatedAt,
      },
      DEFAULT_UNDO_HOLD_MS,
      true,
    );
    onActionFeedback?.(
      status === 'DONE'
        ? `تم تسجيل ${action.title}`
        : `تم تسجيل فوات ${action.title}`,
    );
  };

  const handleCatchUpItemsBulk = async (
    items: readonly CatchUpItem[],
    status: 'DONE' | 'MISSED' | 'DISABLED',
    label: string,
  ) => {
    if (deferBusy || items.length === 0) return;
    setDeferBusy(true);
    try {
      const mutations: CellMutationInput[] = items.map((item) => {
        if (status === 'DISABLED') {
          return {
            action: item.action,
            logDate: item.logDate,
            availability_override: 'DISABLED',
            status: null,
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            clientTargetVersionId: item.targetVersion?.id ?? null,
            note: item.log?.note ?? null,
            note_updated_at: item.log?.note_updated_at ?? null,
          };
        }
        const isDefaultOff = resolveDisabledDaysForDate(
          item.action,
          item.logDate,
        ).includes(getIsoDayOfWeek(item.logDate));
        return {
          action: item.action,
          logDate: item.logDate,
          availability_override: isDefaultOff ? 'ENABLED' : null,
          status,
          percent_value: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          clientTargetVersionId: item.targetVersion?.id ?? null,
          note: item.log?.note ?? null,
          note_updated_at: item.log?.note_updated_at ?? null,
        };
      });
      const res = await logCellBatch(mutations, DEFAULT_UNDO_HOLD_MS, true);
      if (res.items.length > 0) {
        onActionFeedback?.(
          `${label} (${formatArabicCount(res.items.length, ARABIC_NOUN_FORMS.cell)})`,
        );
      }
    } finally {
      setDeferBusy(false);
    }
  };

  const handleDeferAllCatchUp = async () => {
    if (deferBusy || catchUp48hItems.length === 0) return;
    setDeferBusy(true);
    clearMultiBatchUndo();
    setUndoFeedback(null);
    try {
      const uniqueDates = Array.from(
        new Set(catchUp48hItems.map((item) => item.logDate)),
      );
      // Enqueue all catch-up dates in one atomic batch so global Undo reverts everything (REL-P2-05)
      const res = await logBulkDeferToQadaa(uniqueDates);
      const totalMoved = res.items.length;

      if (totalMoved > 0) {
        onActionFeedback?.(
          `تم ترحيل ${formatArabicCount(totalMoved, ARABIC_NOUN_FORMS.cell)} للقضاء`,
        );
        const undoTargetKey = res.batchId
          ? `batch:${res.batchId}`
          : res.items[0]?.mutation_id
            ? `mut:${res.items[0].mutation_id}`
            : null;
        if (undoTargetKey) {
          setMultiBatchUndoIds([undoTargetKey]);
          undoTimerRef.current = setTimeout(() => {
            undoTimerRef.current = null;
            setMultiBatchUndoIds(null);
          }, DEFAULT_UNDO_HOLD_MS);
        }
      }
    } finally {
      setDeferBusy(false);
    }
  };

  const handleUndoMultiDefer = async () => {
    if (!multiBatchUndoIds || multiBatchUndoIds.length === 0) return;
    const ids = [...multiBatchUndoIds];
    clearMultiBatchUndo();
    const results = [];
    for (const key of ids) {
      if (key.startsWith('mut:')) {
        results.push(await undoMutation(key.slice(4)));
      } else {
        results.push(await undoBatch(key.startsWith('batch:') ? key.slice(6) : key));
      }
    }
    const allUndone =
      results.length === ids.length &&
      results.every((res) => res.undoneCount > 0);
    const message = allUndone
      ? 'تم التراجع عن ترحيل الخانات'
      : 'تمت مزامنة التعديل بالفعل — يمكنك تعديله من الجدول';
    setUndoFeedback({ text: message, isError: !allUndone });
    onActionFeedback?.(message);
  };

  return (
    <section className="panel" aria-label={AR_STRINGS.qadaa.title}>
      <div className="panel-header">
        <h2 className="panel-title">{AR_STRINGS.qadaa.title}</h2>
        <div
          className="seg-tabs"
          role="tablist"
          aria-label="أقسام القضاء والاستدراك"
        >
          <Tooltip
            content={AR_STRINGS.qadaa.tabOpenQadaa}
            description="الأعمال الفائتة القابلة للقضاء والتي لم تُقضَ ولم تُتجاوز بعد"
          >
            <button
              type="button"
              role="tab"
              className="seg-tab"
              data-testid="qadaa-tab-pending"
              aria-selected={currentTab === 'pending'}
              onClick={() => onSelectTab('pending')}
            >
              <span>{AR_STRINGS.qadaa.tabOpenQadaa}</span>
              <span
                className={`count-chip nums ${openQadaaQueue.length > 0 ? 'alert' : ''}`}
              >
                {openQadaaQueue.length}
              </span>
            </button>
          </Tooltip>

          <Tooltip
            content={AR_STRINGS.qadaa.tabCatchUp48h}
            description="الفترات المنتهية خلال آخر 48 ساعة ولم تُسجّل حالتها بعد"
          >
            <button
              type="button"
              role="tab"
              className="seg-tab"
              data-testid="qadaa-tab-catchup"
              aria-selected={currentTab === 'catchup'}
              onClick={() => onSelectTab('catchup')}
            >
              <span>{AR_STRINGS.qadaa.tabCatchUp48h}</span>
              <span className="count-chip nums">{catchUp48hItems.length}</span>
            </button>
          </Tooltip>

          <Tooltip
            content={AR_STRINGS.qadaa.tabNonRecoverable}
            description="الأعمال الفائتة غير القابلة للقضاء أو التي تم تجاوز قضائها للمراجعة"
          >
            <button
              type="button"
              role="tab"
              className="seg-tab"
              data-testid="qadaa-tab-nonrecoverable"
              aria-selected={currentTab === 'nonrecoverable'}
              onClick={() => onSelectTab('nonrecoverable')}
            >
              <span>{AR_STRINGS.qadaa.tabNonRecoverable}</span>
              <span className="count-chip nums">
                {nonRecoverableMisses.length}
              </span>
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Tab 1: Pending Open Qadaa */}
      {currentTab === 'pending' && (
        <div role="tabpanel" aria-label={AR_STRINGS.qadaa.tabOpenQadaa}>
          <div className="catchup-bulk-bar">
            <span className="panel-meta">
              الأعمال الفائتة القابلة للقضاء — سجّل قضاءها هنا أو تجاوزها هذه المرة بهدوء.
            </span>
          </div>

          {openQadaaQueue.length >= 20 && (
            <div className="notice-bar mx-3 mb-2" data-testid="qadaa-compassion-note">
              <span>
                رصيد القضاء متراكم قليلاً — ابدأ بأهم عملين اليوم، أو استخدم التحديد الجماعي لإعادة الترتيب دون ضغط.
              </span>
            </div>
          )}

          {openQadaaQueue.length === 0 ? (
            <div className="empty-state" data-testid="qadaa-empty-pending">
              <span>{AR_STRINGS.qadaa.emptyOpenQadaa}</span>
            </div>
          ) : (
            <>
              <div className="catchup-bulk-bar flex-wrap gap-2">
                {pendingPeriods.length > 1 && (
                  <select
                    className="field-select"
                    aria-label="تصفية القضاء حسب الفترة"
                    value={pendingPeriodFilter}
                    onChange={(e) => setPendingPeriodFilter(e.target.value)}
                    style={{ maxWidth: '210px' }}
                  >
                    <option value="all">
                      كل الفترات ({openQadaaQueue.length})
                    </option>
                    {pendingPeriods.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="qadaa-select-visible-btn"
                  onClick={toggleSelectAllVisiblePending}
                >
                  {visiblePendingItems.length > 0 &&
                  visiblePendingItems.every((it) =>
                    selectedPendingKeys.has(`${it.action.id}::${it.logDate}`),
                  )
                    ? 'إلغاء تحديد الظاهر'
                    : `تحديد الظاهر (${visiblePendingItems.length})`}
                </button>

                {validSelectedPendingItems.length > 0 && (
                  <div
                    className="flex flex-wrap items-center gap-2"
                    data-testid="qadaa-bulk-selection-bar"
                  >
                    <button
                      type="button"
                      className="btn btn-sm btn-live"
                      disabled={bulkQadaaBusy}
                      onClick={() => {
                        void handleBulkPendingAction('resolve');
                      }}
                    >
                      تم القضاء للمحدد ({validSelectedPendingItems.length})
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={bulkQadaaBusy}
                      onClick={() => {
                        void handleBulkPendingAction('dismiss');
                      }}
                    >
                      تجاوز للمحدد
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={bulkQadaaBusy}
                      onClick={() => {
                        void handleBulkPendingAction('excuse');
                      }}
                    >
                      إعذار المحدد
                    </button>
                  </div>
                )}
              </div>

              {pendingDateGroups.map((group) => (
                <div key={group.logDate} className="qadaa-group">
                  <div className="qadaa-group-head">
                    <strong>{formatArabicDateFull(group.logDate)}</strong>
                    <span className="count-chip nums">
                      {formatArabicCount(
                        group.items.length,
                        ARABIC_NOUN_FORMS.action,
                      )}
                    </span>
                  </div>
                  <div className="action-list">
                    {group.items.map((item) => {
                      const itemKey = `${item.action.id}::${item.logDate}`;
                      const isChecked = selectedPendingKeys.has(itemKey);
                      return (
                        <div
                          key={itemKey}
                          className="qadaa-row"
                          data-testid={`qadaa-pending-item-${item.action.id}-${item.logDate}`}
                        >
                          <div className="qadaa-info">
                            <div className="action-title-line">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                aria-label={`تحديد ${item.action.title} ليوم ${formatArabicDateFull(item.logDate)}`}
                                onChange={() => togglePendingItemSelection(itemKey)}
                              />
                              <span className="action-title">
                                {item.action.title}
                              </span>
                              {item.targetLabel && (
                                <span
                                  className="target-tag"
                                  data-testid="qadaa-historical-target"
                                >
                                  {AR_STRINGS.qadaa.originalTargetPrefix}{' '}
                                  {item.targetLabel}
                                </span>
                              )}
                            </div>
                            <div className="qadaa-meta-row">
                              {item.period && <span>{item.period.title}</span>}
                              <span>{formatArabicDateFull(item.logDate)}</span>
                              <span className="target-tag nums">
                                {formatAgeDays(item.ageDays)}
                              </span>
                            </div>
                            {item.log.note && (
                              <span className="row-note-preview">
                                {item.log.note}
                              </span>
                            )}
                          </div>

                          <div className="qadaa-actions">
                            <button
                              type="button"
                              className="btn btn-live qadaa-resolve-btn"
                              data-testid={`qadaa-resolve-${item.action.id}-${item.logDate}`}
                              onClick={() => {
                                void handleResolveQadaa(
                                  item.action,
                                  item.logDate,
                                  item.targetVersion?.id ??
                                    item.log.target_version_id ??
                                    null,
                                  item.log.availability_override,
                                  item.log.note,
                                  item.log.note_updated_at,
                                );
                              }}
                            >
                              <IconQadaa size="sm" />
                              <span>{AR_STRINGS.qadaa.resolveQadaaButton}</span>
                            </button>

                            <Tooltip
                              content="إعفاء من القضاء هذه المرة"
                              description="يبقى محسوباً فائتاً في الإحصائيات دون أن يظهر في قائمة القضاء"
                            >
                              <button
                                type="button"
                                className="btn qadaa-dismiss-btn"
                                data-testid={`qadaa-dismiss-${item.action.id}-${item.logDate}`}
                                onClick={() => {
                                  void handleDismissQadaa(
                                    item.action,
                                    item.logDate,
                                    item.targetVersion?.id ??
                                      item.log.target_version_id ??
                                      null,
                                    item.log.availability_override,
                                    item.log.note,
                                    item.log.note_updated_at,
                                  );
                                }}
                              >
                                <span>تجاوز هذه المرة</span>
                              </button>
                            </Tooltip>

                            {onOpenCellEditor && (
                              <Tooltip
                                content="تعديل تفاصيل الخلية"
                                description="فتح المحرر لتغيير الحالة أو إضافة ملاحظة لهذا اليوم"
                              >
                                <button
                                  type="button"
                                  className="tap-btn tap-btn-more"
                                  aria-label={`تعديل تفاصيل ${item.action.title} ليوم ${formatArabicDateFull(item.logDate)}`}
                                  onClick={() =>
                                    onOpenCellEditor({
                                      action: item.action,
                                      logDate: item.logDate,
                                    })
                                  }
                                >
                                  <IconMoreDots size="sm" />
                                </button>
                              </Tooltip>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {filteredPendingQueue.length > visibleQadaaCount && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setVisibleQadaaCount((c) => c + QADAA_PAGE_SIZE)
                    }
                  >
                    عرض المزيد ({filteredPendingQueue.length - visibleQadaaCount}{' '}
                    متبقٍ)
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Tab 2: 48h Unlogged Catch-Up */}
      {currentTab === 'catchup' && (
        <div role="tabpanel" aria-label={AR_STRINGS.qadaa.tabCatchUp48h}>
          <div className="catchup-bulk-bar">
            <span className="panel-meta">
              الفترات المنتهية خلال آخر 48 ساعة ولم تُسجّل بعد — سجّلها، أو اعذر اليوم في حال السفر أو المرض.
            </span>
          </div>
          {undoFeedback && (
            <div className="catchup-bulk-bar">
              <div
                className={`status-note ${undoFeedback.isError ? 'is-error' : ''}`}
                data-testid="qadaa-undo-feedback"
                role="status"
              >
                {undoFeedback.text}
              </div>
            </div>
          )}

          {multiBatchUndoIds && multiBatchUndoIds.length > 0 && (
            <div className="catchup-bulk-bar" data-testid="qadaa-multi-undo-bar">
              <span className="panel-meta">تم ترحيل جميع الخانات غير المسجلة للقضاء.</span>
              <button
                type="button"
                className="btn"
                data-testid="qadaa-multi-undo-btn"
                onClick={() => {
                  void handleUndoMultiDefer();
                }}
              >
                <IconUndo size="sm" />
                <span>تراجع عن الكل</span>
              </button>
            </div>
          )}

          {catchUp48hItems.length === 0 ? (
            <div className="empty-state" data-testid="qadaa-empty-catchup">
              <span>{AR_STRINGS.qadaa.emptyCatchUp}</span>
            </div>
          ) : (
            <>
              <div className="catchup-bulk-bar">
                <span className="panel-meta nums">
                  {formatArabicCount(
                    catchUp48hItems.length,
                    ARABIC_NOUN_FORMS.cell,
                  )}{' '}
                  منتهية غير مسجلة
                </span>
                <Tooltip
                  content="خيارات تسوية الخانات المنتهية"
                  description="اختر بين ترحيل القابلة للقضاء فقط أو إعذار الأيام أو ترحيل الكل"
                >
                  <button
                    type="button"
                    className="btn"
                    data-testid="qadaa-defer-all-btn"
                    disabled={deferBusy}
                    onClick={() => setCatchUpTriageOpen(true)}
                  >
                    <IconQadaa size="sm" />
                    <span>تسوية الكل ({catchUp48hItems.length})</span>
                  </button>
                </Tooltip>
              </div>

              {catchUpGroups.map((dateGroup) => {
                const allDateItems = dateGroup.periodGroups.flatMap(
                  (pg) => pg.items,
                );
                return (
                  <div key={dateGroup.logDate} className="qadaa-group">
                    <div className="qadaa-group-head flex-wrap gap-2">
                      <div className="flex items-center gap-2">
                        <strong>{formatArabicDateFull(dateGroup.logDate)}</strong>
                        <span className="count-chip nums">
                          {formatArabicCount(
                            dateGroup.totalCount,
                            ARABIC_NOUN_FORMS.cell,
                          )}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={deferBusy}
                          onClick={() => {
                            void handleCatchUpItemsBulk(
                              allDateItems,
                              'DONE',
                              `تم تسجيل يوم ${formatArabicDateFull(dateGroup.logDate)}`,
                            );
                          }}
                        >
                          <IconCheck size="sm" />
                          <span>تم الكل</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`catchup-excuse-day-${dateGroup.logDate}`}
                          disabled={deferBusy}
                          onClick={() => {
                            void handleCatchUpItemsBulk(
                              allDateItems,
                              'DISABLED',
                              `تم إعذار الخانات المنتهية ليوم ${formatArabicDateFull(dateGroup.logDate)}`,
                            );
                          }}
                        >
                          <span>إعذار المنتهي</span>
                        </button>
                      </div>
                    </div>

                    {dateGroup.periodGroups.map((periodGroup) => (
                      <div key={periodGroup.key} className="qadaa-subgroup">
                        <div className="qadaa-subgroup-head">
                          <span>{periodGroup.periodTitle}</span>
                          <div className="flex items-center gap-2">
                            <span className="panel-meta nums">
                              {formatArabicCount(
                                periodGroup.items.length,
                                ARABIC_NOUN_FORMS.cell,
                              )}
                            </span>
                            {periodGroup.items.length > 1 && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={deferBusy}
                                onClick={() => {
                                  void handleCatchUpItemsBulk(
                                    periodGroup.items,
                                    'DONE',
                                    `تم تسجيل ${periodGroup.periodTitle}`,
                                  );
                                }}
                              >
                                تم الكل
                              </button>
                            )}
                          </div>
                        </div>

                      <div className="action-list">
                        {periodGroup.items.map((item) => (
                          <div
                            key={`${item.action.id}::${item.logDate}`}
                            className="qadaa-row"
                            data-testid={`qadaa-catchup-item-${item.action.id}-${item.logDate}`}
                          >
                            <div className="qadaa-info">
                              <div className="action-title-line">
                                <span className="action-title">
                                  {item.action.title}
                                </span>
                                {item.targetLabel && (
                                  <span className="target-tag">
                                    {item.targetLabel}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="qadaa-actions">
                              <Tooltip
                                content="تسجيل «تم»"
                                description={`تأكيد إتمام «${item.action.title}» في وقته`}
                              >
                                <button
                                  type="button"
                                  className="tap-btn"
                                  data-testid={`catchup-done-${item.action.id}-${item.logDate}`}
                                  aria-label={`تسجيل تم للعمل ${item.action.title}`}
                                  onClick={() => {
                                    void handleCatchUpTap(
                                      item.action,
                                      item.logDate,
                                      'DONE',
                                      item.targetVersion?.id ?? null,
                                      item.log?.note ?? null,
                                      item.log?.note_updated_at ?? null,
                                    );
                                  }}
                                >
                                  <IconCheck size="sm" />
                                </button>
                              </Tooltip>

                              <Tooltip
                                content="تسجيل «فات»"
                                description={`تسجيل فوات «${item.action.title}» وإضافته للقضاء إن كان قابلاً`}
                              >
                                <button
                                  type="button"
                                  className="tap-btn"
                                  data-testid={`catchup-missed-${item.action.id}-${item.logDate}`}
                                  aria-label={`تسجيل فات للعمل ${item.action.title}`}
                                  onClick={() => {
                                    void handleCatchUpTap(
                                      item.action,
                                      item.logDate,
                                      'MISSED',
                                      item.targetVersion?.id ?? null,
                                      item.log?.note ?? null,
                                      item.log?.note_updated_at ?? null,
                                    );
                                  }}
                                >
                                  <IconCross size="sm" />
                                </button>
                              </Tooltip>

                              {onOpenCellEditor && (
                                <Tooltip
                                  content="تعديل تفاصيل الخلية"
                                  description="تحديد نسبة مئوية أو قضاء أو تعطيل أو كتابة ملاحظة"
                                >
                                  <button
                                    type="button"
                                    className="tap-btn tap-btn-more"
                                    aria-label={`تعديل تفاصيل ${item.action.title} ليوم ${formatArabicDateFull(item.logDate)}`}
                                    onClick={() =>
                                      onOpenCellEditor({
                                        action: item.action,
                                        logDate: item.logDate,
                                      })
                                    }
                                  >
                                    <IconMoreDots size="sm" />
                                  </button>
                                </Tooltip>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    ))}
                  </div>
                );
              })}
            </>
          )}
        </div>
      )}

      {/* Tab 3: Non-Recoverable Misses (Awareness) */}
      {currentTab === 'nonrecoverable' && (
        <div role="tabpanel" aria-label={AR_STRINGS.qadaa.tabNonRecoverable}>
          <div className="catchup-bulk-bar">
            <span className="panel-meta">
              أعمال فائتة غير قابلة للقضاء أو تجاوزتَ قضاءها — محفوظة هنا للمراجعة فقط دون أن تثقل قائمة القضاء.
            </span>
          </div>
          {nonRecoverableMisses.length === 0 ? (
            <div
              className="empty-state"
              data-testid="qadaa-empty-nonrecoverable"
            >
              <span>{AR_STRINGS.qadaa.emptyNonRecoverable}</span>
            </div>
          ) : (
            <div className="action-list">
              {nonRecoverableMisses.slice(0, visibleNonRecCount).map((item) => (
                <div
                  key={`${item.action.id}::${item.logDate}`}
                  className="qadaa-row"
                  data-testid={`qadaa-nonrecoverable-item-${item.action.id}-${item.logDate}`}
                >
                  <div className="qadaa-info">
                    <div className="action-title-line">
                      <span className="action-title">{item.action.title}</span>
                      {item.isDismissedQadaa && (
                        <span className="target-tag">تم تجاوز القضاء</span>
                      )}
                      {item.action.analytics_role === 'core_jamaah' && (
                        <span className="target-tag">
                          {AR_STRINGS.analytics.coreJamaahLabel}
                        </span>
                      )}
                      {item.action.analytics_role === 'core_habit' && (
                        <span className="target-tag">عادة أساسية</span>
                      )}
                    </div>
                    <div className="qadaa-meta-row">
                      {item.period && <span>{item.period.title}</span>}
                      <span>{formatArabicDateFull(item.logDate)}</span>
                      <span className="nums">{formatAgeDays(item.ageDays)}</span>
                    </div>
                    {item.log.note && (
                      <span className="row-note-preview">{item.log.note}</span>
                    )}
                  </div>

                  <div className="qadaa-actions">
                    {item.isDismissedQadaa && (
                      <button
                        type="button"
                        className="btn"
                        data-testid={`qadaa-restore-${item.action.id}-${item.logDate}`}
                        onClick={() => {
                          void handleRestoreQadaa(
                            item.action,
                            item.logDate,
                            item.targetVersion?.id ??
                              item.log.target_version_id ??
                              null,
                            item.log.availability_override,
                            item.log.note,
                            item.log.note_updated_at,
                          );
                        }}
                      >
                        <IconQadaa size="sm" />
                        <span>إرجاع للقضاء</span>
                      </button>
                    )}
                    {onOpenCellEditor && (
                      <Tooltip
                        content="تعديل تفاصيل الخلية"
                        description="تعديل الحالة أو الملاحظة المسجلة لهذا اليوم"
                      >
                        <button
                          type="button"
                          className="tap-btn tap-btn-more"
                          aria-label={`تعديل تفاصيل ${item.action.title} ليوم ${formatArabicDateFull(item.logDate)}`}
                          onClick={() =>
                            onOpenCellEditor({
                              action: item.action,
                              logDate: item.logDate,
                            })
                          }
                        >
                          <IconMoreDots size="sm" />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              ))}
              {nonRecoverableMisses.length > visibleNonRecCount && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="qadaa-nonrec-load-more"
                    onClick={() =>
                      setVisibleNonRecCount((n) => n + QADAA_PAGE_SIZE)
                    }
                  >
                    عرض المزيد ({nonRecoverableMisses.length - visibleNonRecCount}{' '}
                    متبقي)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Calm 3-Choice Catch-Up Triage Confirmation Dialog (UX-04, M-13) */}
      <AppDialog
        open={catchUpTriageOpen}
        onRequestClose={() => {
          if (!deferBusy) setCatchUpTriageOpen(false);
        }}
        className="app-dialog"
        aria-labelledby="catchup-triage-title"
      >
        <div className="dialog-head">
          <h2 className="dialog-title" id="catchup-triage-title">
            تسوية الخانات المنتهية غير المسجلة
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            disabled={deferBusy}
            onClick={() => setCatchUpTriageOpen(false)}
          >
            <IconCross size="sm" />
          </button>
        </div>

        <div className="dialog-body">
          <p className="m-0">
            لديك{' '}
            <strong className="nums">
              {formatArabicCount(catchUp48hItems.length, ARABIC_NOUN_FORMS.cell)}
            </strong>{' '}
            منتهية خلال آخر 48 ساعة (منها{' '}
            <strong className="nums">{recoverableCatchUpItems.length}</strong>{' '}
            قابلة للقضاء). كيف تفضل تسويتها؟
          </p>
          <div className="flex flex-col gap-2 mt-3">
            {recoverableCatchUpItems.length > 0 && (
              <button
                type="button"
                className="btn btn-live"
                data-testid="qadaa-triage-recoverable-btn"
                disabled={deferBusy}
                onClick={() => {
                  setCatchUpTriageOpen(false);
                  void handleCatchUpItemsBulk(
                    recoverableCatchUpItems,
                    'MISSED',
                    'تم ترحيل الأعمال القابلة للقضاء فقط',
                  );
                }}
              >
                ترحيل القابلة للقضاء فقط ({recoverableCatchUpItems.length})
              </button>
            )}
            <button
              type="button"
              className="btn"
              data-testid="qadaa-triage-excuse-btn"
              disabled={deferBusy}
              onClick={() => {
                setCatchUpTriageOpen(false);
                void handleCatchUpItemsBulk(
                  catchUp48hItems,
                  'DISABLED',
                  'تم إعذار الخانات المنتهية (سفر / مرض)',
                );
              }}
            >
              إعذار هذه الخانات — سفر أو مرض ({catchUp48hItems.length})
            </button>
            <button
              type="button"
              className="btn"
              data-testid="qadaa-triage-defer-all-btn"
              disabled={deferBusy}
              onClick={() => {
                setCatchUpTriageOpen(false);
                void handleDeferAllCatchUp();
              }}
            >
              ترحيل الكل كفائت ({catchUp48hItems.length})
            </button>
          </div>
        </div>

        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            disabled={deferBusy}
            onClick={() => setCatchUpTriageOpen(false)}
          >
            إلغاء
          </button>
        </div>
      </AppDialog>
    </section>
  );
}
