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
import { useMohasba } from '../../store/mohasba-provider';
import { DEFAULT_UNDO_HOLD_MS } from '../../sync/outbox-engine';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../utils/arabic-plural';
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
    catchUp48hItems,
    logCellTap,
    logBulkDeferToQadaa,
    undoMutation,
    undoBatch,
  } = useMohasba();

  const QADAA_PAGE_SIZE = 50;
  const [visibleQadaaCount, setVisibleQadaaCount] = useState(QADAA_PAGE_SIZE);
  const [visibleNonRecCount, setVisibleNonRecCount] = useState(QADAA_PAGE_SIZE);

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
    await logCellTap({
      action,
      logDate,
      availability_override: existingAvailabilityOverride,
      status: 'QADAA_DONE',
      percent_value: null,
      qadaa_resolved_at: new Date().toISOString(),
      clientTargetVersionId: historicalTargetVersionId,
      note: existingNote,
      note_updated_at: existingNoteUpdatedAt,
    });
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
    await logCellTap({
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
    });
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
    await logCellTap({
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
    });
    onActionFeedback?.(`تم إرجاع ${action.title} إلى قائمة القضاء`);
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
    await logCellTap({
      action,
      logDate,
      availability_override: isDefaultOff ? 'ENABLED' : null,
      status,
      percent_value: null,
      clientTargetVersionId: targetVersionId,
      note: existingNote,
      note_updated_at: existingNoteUpdatedAt,
    });
    onActionFeedback?.(
      status === 'DONE'
        ? `تم تسجيل ${action.title}`
        : `تم تسجيل فوات ${action.title}`,
    );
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
          {openQadaaQueue.length === 0 ? (
            <div className="empty-state" data-testid="qadaa-empty-pending">
              <span>{AR_STRINGS.qadaa.emptyOpenQadaa}</span>
            </div>
          ) : (
            <div className="action-list">
              {openQadaaQueue.slice(0, visibleQadaaCount).map((item) => (
                <div
                  key={`${item.action.id}::${item.logDate}`}
                  className="qadaa-row"
                  data-testid={`qadaa-pending-item-${item.action.id}-${item.logDate}`}
                >
                  <div className="qadaa-info">
                    <div className="action-title-line">
                      <span className="action-title">{item.action.title}</span>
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
                      <span className="row-note-preview">{item.log.note}</span>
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
              ))}
              {openQadaaQueue.length > visibleQadaaCount && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setVisibleQadaaCount((c) => c + QADAA_PAGE_SIZE)
                    }
                  >
                    عرض المزيد ({openQadaaQueue.length - visibleQadaaCount} متبقٍ)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: 48h Unlogged Catch-Up */}
      {currentTab === 'catchup' && (
        <div role="tabpanel" aria-label={AR_STRINGS.qadaa.tabCatchUp48h}>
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
                  content="ترحيل الكل للقضاء"
                  description="تسجيل جميع الخانات المنتهية غير المسجلة كفائتة ونقلها لقائمة القضاء"
                >
                  <button
                    type="button"
                    className="btn"
                    data-testid="qadaa-defer-all-btn"
                    disabled={deferBusy}
                    onClick={() => {
                      void handleDeferAllCatchUp();
                    }}
                  >
                    <IconQadaa size="sm" />
                    <span>ترحيل الكل للقضاء</span>
                  </button>
                </Tooltip>
              </div>

              {catchUpGroups.map((dateGroup) => (
                <div key={dateGroup.logDate} className="qadaa-group">
                  <div className="qadaa-group-head">
                    <strong>{formatArabicDateFull(dateGroup.logDate)}</strong>
                    <span className="count-chip nums">
                      {formatArabicCount(
                        dateGroup.totalCount,
                        ARABIC_NOUN_FORMS.cell,
                      )}
                    </span>
                  </div>

                  {dateGroup.periodGroups.map((periodGroup) => (
                    <div key={periodGroup.key} className="qadaa-subgroup">
                      <div className="qadaa-subgroup-head">
                        <span>{periodGroup.periodTitle}</span>
                        <span className="panel-meta nums">
                          {formatArabicCount(
                            periodGroup.items.length,
                            ARABIC_NOUN_FORMS.cell,
                          )}
                        </span>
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
              ))}
            </>
          )}
        </div>
      )}

      {/* Tab 3: Non-Recoverable Misses (Awareness) */}
      {currentTab === 'nonrecoverable' && (
        <div role="tabpanel" aria-label={AR_STRINGS.qadaa.tabNonRecoverable}>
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
    </section>
  );
}
