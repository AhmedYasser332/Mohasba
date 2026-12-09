'use client';

import React from 'react';
import { AR_STRINGS, type Action } from '@/domain';
import type { NonRecoverableMissItem } from '@/domain/qadaa';
import { formatArabicDateFull } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import { IconMoreDots, IconQadaa } from '../../icons';
import { Tooltip } from '../../tooltip';
import { formatAgeDays } from './qadaa-types';

interface QadaaNonRecoverableTabProps {
  nonRecoverableMisses: readonly NonRecoverableMissItem[];
  visibleNonRecCount: number;
  onRestoreQadaa: (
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

export function QadaaNonRecoverableTab({
  nonRecoverableMisses,
  visibleNonRecCount,
  onRestoreQadaa,
  onLoadMore,
  onOpenCellEditor,
}: QadaaNonRecoverableTabProps) {
  return (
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
                    onClick={() =>
                      onRestoreQadaa(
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
                onClick={onLoadMore}
              >
                عرض المزيد ({nonRecoverableMisses.length - visibleNonRecCount}{' '}
                متبقي)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
