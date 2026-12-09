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
import { DEFAULT_UNDO_HOLD_MS } from '../../sync/outbox-engine';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../utils/arabic-plural';
import { Tooltip } from '../tooltip';
import { QadaaCatchUpTab } from './qadaa/qadaa-catchup-tab';
import {
  buildBulkPendingQadaaMutations,
  buildCatchUpBulkMutations,
  groupCatchUpItemsByDate,
} from './qadaa/qadaa-mutations';
import { QadaaNonRecoverableTab } from './qadaa/qadaa-nonrecoverable-tab';
import { QadaaPendingTab } from './qadaa/qadaa-pending-tab';
import {
  QADAA_PAGE_SIZE,
  normalizeQadaaTab,
  type QadaaViewProps,
} from './qadaa/qadaa-types';

export type { QadaaTabId } from './qadaa/qadaa-types';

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

  const catchUpGroups = useMemo(
    () => groupCatchUpItemsByDate(catchUp48hItems),
    [catchUp48hItems],
  );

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
    onActionFeedback?.(
      `تم تجاوز قضاء ${action.title} هذه المرة (يبقى فائتاً في الإحصائيات)`,
    );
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
      const mutations = buildBulkPendingQadaaMutations(
        validSelectedPendingItems,
        mode,
        nowIso,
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
      const mutations = buildCatchUpBulkMutations(items, status);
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

      {currentTab === 'pending' && (
        <QadaaPendingTab
          openQadaaQueue={openQadaaQueue}
          filteredPendingQueue={filteredPendingQueue}
          visiblePendingItems={visiblePendingItems}
          pendingDateGroups={pendingDateGroups}
          pendingPeriods={pendingPeriods}
          pendingPeriodFilter={pendingPeriodFilter}
          selectedPendingKeys={selectedPendingKeys}
          validSelectedPendingCount={validSelectedPendingItems.length}
          visibleQadaaCount={visibleQadaaCount}
          bulkQadaaBusy={bulkQadaaBusy}
          onChangePeriodFilter={setPendingPeriodFilter}
          onToggleSelectAllVisible={toggleSelectAllVisiblePending}
          onToggleItemSelection={togglePendingItemSelection}
          onBulkPendingAction={(mode) => {
            void handleBulkPendingAction(mode);
          }}
          onResolveQadaa={(...args) => {
            void handleResolveQadaa(...args);
          }}
          onDismissQadaa={(...args) => {
            void handleDismissQadaa(...args);
          }}
          onLoadMore={() => setVisibleQadaaCount((c) => c + QADAA_PAGE_SIZE)}
          onOpenCellEditor={onOpenCellEditor}
        />
      )}

      {currentTab === 'catchup' && (
        <QadaaCatchUpTab
          catchUp48hItems={catchUp48hItems}
          recoverableCatchUpItems={recoverableCatchUpItems}
          catchUpGroups={catchUpGroups}
          deferBusy={deferBusy}
          multiBatchUndoIds={multiBatchUndoIds}
          undoFeedback={undoFeedback}
          catchUpTriageOpen={catchUpTriageOpen}
          onSetCatchUpTriageOpen={setCatchUpTriageOpen}
          onUndoMultiDefer={() => {
            void handleUndoMultiDefer();
          }}
          onCatchUpTap={(...args) => {
            void handleCatchUpTap(...args);
          }}
          onCatchUpItemsBulk={(...args) => {
            void handleCatchUpItemsBulk(...args);
          }}
          onDeferAllCatchUp={() => {
            void handleDeferAllCatchUp();
          }}
          onOpenCellEditor={onOpenCellEditor}
        />
      )}

      {currentTab === 'nonrecoverable' && (
        <QadaaNonRecoverableTab
          nonRecoverableMisses={nonRecoverableMisses}
          visibleNonRecCount={visibleNonRecCount}
          onRestoreQadaa={(...args) => {
            void handleRestoreQadaa(...args);
          }}
          onLoadMore={() => setVisibleNonRecCount((n) => n + QADAA_PAGE_SIZE)}
          onOpenCellEditor={onOpenCellEditor}
        />
      )}
    </section>
  );
}
