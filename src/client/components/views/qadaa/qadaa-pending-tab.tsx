'use client';

import React from 'react';
import { AR_STRINGS, type Action, type QadaaQueueItem } from '@/domain';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../../utils/arabic-plural';
import { formatArabicDateFull } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import { IconMoreDots, IconQadaa } from '../../icons';
import { Tooltip } from '../../tooltip';
import { QADAA_PAGE_SIZE, formatAgeDays } from './qadaa-types';

interface QadaaPendingTabProps {
  openQadaaQueue: readonly QadaaQueueItem[];
  filteredPendingQueue: readonly QadaaQueueItem[];
  visiblePendingItems: readonly QadaaQueueItem[];
  pendingDateGroups: ReadonlyArray<{
    logDate: string;
    items: readonly QadaaQueueItem[];
  }>;
  pendingPeriods: ReadonlyArray<{ id: string; title: string }>;
  pendingPeriodFilter: string;
  selectedPendingKeys: ReadonlySet<string>;
  validSelectedPendingCount: number;
  visibleQadaaCount: number;
  bulkQadaaBusy: boolean;
  onChangePeriodFilter: (periodId: string) => void;
  onToggleSelectAllVisible: () => void;
  onToggleItemSelection: (key: string) => void;
  onBulkPendingAction: (mode: 'resolve' | 'dismiss' | 'excuse') => void;
  onResolveQadaa: (
    action: Action,
    logDate: string,
    historicalTargetVersionId: string | null,
    existingAvailabilityOverride: 'ENABLED' | 'DISABLED' | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => void;
  onDismissQadaa: (
    action: Action,
    logDate: string,
    historicalTargetVersionId: string | null,
    existingAvailabilityOverride: 'ENABLED' | 'DISABLED' | null,
    existingNote: string | null,
    existingNoteUpdatedAt: string | null,
  ) => void;
  onLoadMore: () => void;
  onOpenCellEditor?: (target: CellEditorTarget) => void;
}

export function QadaaPendingTab({
  openQadaaQueue,
  filteredPendingQueue,
  visiblePendingItems,
  pendingDateGroups,
  pendingPeriods,
  pendingPeriodFilter,
  selectedPendingKeys,
  validSelectedPendingCount,
  visibleQadaaCount,
  bulkQadaaBusy,
  onChangePeriodFilter,
  onToggleSelectAllVisible,
  onToggleItemSelection,
  onBulkPendingAction,
  onResolveQadaa,
  onDismissQadaa,
  onLoadMore,
  onOpenCellEditor,
}: QadaaPendingTabProps) {
  return (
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
                onChange={(e) => onChangePeriodFilter(e.target.value)}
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
              onClick={onToggleSelectAllVisible}
            >
              {visiblePendingItems.length > 0 &&
              visiblePendingItems.every((it) =>
                selectedPendingKeys.has(`${it.action.id}::${it.logDate}`),
              )
                ? 'إلغاء تحديد الظاهر'
                : `تحديد الظاهر (${visiblePendingItems.length})`}
            </button>

            {validSelectedPendingCount > 0 && (
              <div
                className="flex flex-wrap items-center gap-2"
                data-testid="qadaa-bulk-selection-bar"
              >
                <button
                  type="button"
                  className="btn btn-sm btn-live"
                  disabled={bulkQadaaBusy}
                  onClick={() => onBulkPendingAction('resolve')}
                >
                  تم القضاء للمحدد ({validSelectedPendingCount})
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={bulkQadaaBusy}
                  onClick={() => onBulkPendingAction('dismiss')}
                >
                  تجاوز للمحدد
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={bulkQadaaBusy}
                  onClick={() => onBulkPendingAction('excuse')}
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
                            onChange={() => onToggleItemSelection(itemKey)}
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
                          onClick={() =>
                            onResolveQadaa(
                              item.action,
                              item.logDate,
                              item.targetVersion?.id ??
                                item.log.target_version_id ??
                                null,
                              item.log.availability_override,
                              item.log.note,
                              item.log.note_updated_at,
                            )
                          }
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
                            onClick={() =>
                              onDismissQadaa(
                                item.action,
                                item.logDate,
                                item.targetVersion?.id ??
                                  item.log.target_version_id ??
                                  null,
                                item.log.availability_override,
                                item.log.note,
                                item.log.note_updated_at,
                              )
                            }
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
                onClick={onLoadMore}
              >
                عرض المزيد ({filteredPendingQueue.length - visibleQadaaCount}{' '}
                متبقٍ)
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export { QADAA_PAGE_SIZE };
