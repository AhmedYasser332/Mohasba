'use client';

import React from 'react';
import { AR_STRINGS, type Action, type CatchUpItem } from '@/domain';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../../utils/arabic-plural';
import { AppDialog } from '../../app-dialog';
import { formatArabicDateFull } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import {
  IconCheck,
  IconCross,
  IconMoreDots,
  IconQadaa,
  IconUndo,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import type { CatchUpDateGroup } from './qadaa-types';

interface QadaaCatchUpTabProps {
  catchUp48hItems: readonly CatchUpItem[];
  recoverableCatchUpItems: readonly CatchUpItem[];
  catchUpGroups: readonly CatchUpDateGroup[];
  deferBusy: boolean;
  multiBatchUndoIds: readonly string[] | null;
  undoFeedback: { text: string; isError: boolean } | null;
  catchUpTriageOpen: boolean;
  onSetCatchUpTriageOpen: (open: boolean) => void;
  onUndoMultiDefer: () => void;
  onCatchUpTap: (
    action: Action,
    logDate: string,
    status: 'DONE' | 'MISSED',
    targetVersionId: string | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => void;
  onCatchUpItemsBulk: (
    items: readonly CatchUpItem[],
    status: 'DONE' | 'MISSED' | 'DISABLED',
    label: string,
  ) => void;
  onDeferAllCatchUp: () => void;
  onOpenCellEditor?: (target: CellEditorTarget) => void;
}

export function QadaaCatchUpTab({
  catchUp48hItems,
  recoverableCatchUpItems,
  catchUpGroups,
  deferBusy,
  multiBatchUndoIds,
  undoFeedback,
  catchUpTriageOpen,
  onSetCatchUpTriageOpen,
  onUndoMultiDefer,
  onCatchUpTap,
  onCatchUpItemsBulk,
  onDeferAllCatchUp,
  onOpenCellEditor,
}: QadaaCatchUpTabProps) {
  return (
    <>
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
            <span className="panel-meta">
              تم ترحيل جميع الخانات غير المسجلة للقضاء.
            </span>
            <button
              type="button"
              className="btn"
              data-testid="qadaa-multi-undo-btn"
              onClick={onUndoMultiDefer}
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
                  onClick={() => onSetCatchUpTriageOpen(true)}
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
                        onClick={() =>
                          onCatchUpItemsBulk(
                            allDateItems,
                            'DONE',
                            `تم تسجيل يوم ${formatArabicDateFull(dateGroup.logDate)}`,
                          )
                        }
                      >
                        <IconCheck size="sm" />
                        <span>تم الكل</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid={`catchup-excuse-day-${dateGroup.logDate}`}
                        disabled={deferBusy}
                        onClick={() =>
                          onCatchUpItemsBulk(
                            allDateItems,
                            'DISABLED',
                            `تم إعذار الخانات المنتهية ليوم ${formatArabicDateFull(dateGroup.logDate)}`,
                          )
                        }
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
                              onClick={() =>
                                onCatchUpItemsBulk(
                                  periodGroup.items,
                                  'DONE',
                                  `تم تسجيل ${periodGroup.periodTitle}`,
                                )
                              }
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
                                  onClick={() =>
                                    onCatchUpTap(
                                      item.action,
                                      item.logDate,
                                      'DONE',
                                      item.targetVersion?.id ?? null,
                                      item.log?.note ?? null,
                                      item.log?.note_updated_at ?? null,
                                    )
                                  }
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
                                  onClick={() =>
                                    onCatchUpTap(
                                      item.action,
                                      item.logDate,
                                      'MISSED',
                                      item.targetVersion?.id ?? null,
                                      item.log?.note ?? null,
                                      item.log?.note_updated_at ?? null,
                                    )
                                  }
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

      {/* Calm 3-Choice Catch-Up Triage Confirmation Dialog (UX-04, M-13) */}
      <AppDialog
        open={catchUpTriageOpen}
        onRequestClose={() => {
          if (!deferBusy) onSetCatchUpTriageOpen(false);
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
            onClick={() => onSetCatchUpTriageOpen(false)}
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
                  onSetCatchUpTriageOpen(false);
                  onCatchUpItemsBulk(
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
                onSetCatchUpTriageOpen(false);
                onCatchUpItemsBulk(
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
                onSetCatchUpTriageOpen(false);
                onDeferAllCatchUp();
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
            onClick={() => onSetCatchUpTriageOpen(false)}
          >
            إلغاء
          </button>
        </div>
      </AppDialog>
    </>
  );
}
