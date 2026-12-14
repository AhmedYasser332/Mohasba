'use client';

import React from 'react';
import {
  AR_STRINGS,
  getActionBoundPeriodIds,
  getIsoDayOfWeek,
  type Action,
  type AppSettings,
  type Period,
  type TargetVersion,
  type WindowLookupCache,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import {
  formatArabicDateFull,
  getWeekDotClass,
  resolveCellDisplay,
} from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import {
  IconCheck,
  IconCross,
  IconEdit,
  IconMoreDots,
  IconQadaa,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import type { RenamingTarget } from './now-view-types';

export interface NowActionRowProps {
  action: Action;
  selectedDate: string;
  weekDates: string[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  periodsById: ReadonlyMap<string, Period>;
  periods: Period[];
  targetVersions: TargetVersion[];
  targetVersionsById: ReadonlyMap<string, TargetVersion>;
  settings: AppSettings;
  nowMs: number;
  windowCache: WindowLookupCache;
  adaptingActionIds: ReadonlySet<string>;
  isRecentlyHeld: boolean;
  renamingTarget: RenamingTarget | null;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  renameDraft: string;
  renameSaving: boolean;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onStartRename: (kind: 'action' | 'period', id: string, title: string) => void;
  onOpenActionContextMenu: (e: React.MouseEvent, action: Action) => void;
  onOpenActionContextMenuAt: (
    position: { x: number; y: number },
    action: Action,
  ) => void;
  onToggleDone: (action: Action) => void;
  onToggleMissed: (action: Action) => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  isKeyboardFocused?: boolean;
  isTabStop?: boolean;
  onRowFocus?: (actionId: string) => void;
}

export function NowActionRow({
  action,
  selectedDate,
  weekDates,
  logsByKey,
  periodsById,
  periods,
  targetVersions,
  targetVersionsById,
  settings,
  nowMs,
  windowCache,
  adaptingActionIds,
  isRecentlyHeld,
  renamingTarget,
  renameInputRef,
  renameDraft,
  renameSaving,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onOpenActionContextMenu,
  onOpenActionContextMenuAt,
  onToggleDone,
  onToggleMissed,
  onOpenCellEditor,
  isKeyboardFocused = false,
  isTabStop = false,
  onRowFocus,
}: NowActionRowProps) {
  const info = resolveCellDisplay({
    action,
    logDate: selectedDate,
    logsByKey,
    periodsById,
    periods,
    targetVersions,
    targetVersionsById,
    settings,
    nowMs,
    windowCache,
  });
  const isDisabled = info.state === 'DISABLED';
  const isExpired = info.state === 'UNLOGGED_EXPIRED';
  const isDoneRow = info.state === 'DONE' || info.state === 'QADAA_DONE';
  const isUnlogged =
    info.state === 'PENDING' || info.state === 'UNLOGGED_EXPIRED';
  const showGrace = adaptingActionIds.has(action.id);
  const isRenamingAction =
    renamingTarget?.kind === 'action' && renamingTarget.id === action.id;

  let doneCount = 0;
  let qadaaCount = 0;
  let percentCount = 0;
  let missedCount = 0;
  let expiredCount = 0;
  const weekDotItems: Array<{
    date: string;
    dotCls: string;
    dowName: string;
    stateLabel: string;
  }> = [];
  for (const d of weekDates) {
    const dayDisplay = resolveCellDisplay({
      action,
      logDate: d,
      logsByKey,
      periodsById,
      periods,
      targetVersions,
      targetVersionsById,
      settings,
      nowMs,
      windowCache,
    });
    if (dayDisplay.state === 'DONE') doneCount += 1;
    else if (dayDisplay.state === 'QADAA_DONE') qadaaCount += 1;
    else if (dayDisplay.state === 'PERCENT') percentCount += 1;
    else if (dayDisplay.state === 'MISSED') missedCount += 1;
    else if (dayDisplay.state === 'UNLOGGED_EXPIRED') expiredCount += 1;
    const dotStateLabel =
      dayDisplay.state === 'DONE'
        ? AR_STRINGS.statuses.DONE
        : dayDisplay.state === 'QADAA_DONE'
          ? AR_STRINGS.statuses.QADAA_DONE
          : dayDisplay.state === 'PERCENT'
            ? `${dayDisplay.percentValue ?? 0}%`
            : dayDisplay.state === 'MISSED'
              ? AR_STRINGS.statuses.MISSED
              : dayDisplay.state === 'DISABLED'
                ? 'معذور'
                : dayDisplay.state === 'UNLOGGED_EXPIRED'
                  ? 'غير مسجل (انتهى وقته)'
                  : 'فارغ';
    weekDotItems.push({
      date: d,
      dotCls: getWeekDotClass(dayDisplay.state),
      dowName: AR_STRINGS.week.weekdaysAr[getIsoDayOfWeek(d)] ?? d,
      stateLabel: dotStateLabel,
    });
  }
  const summaryParts: string[] = [];
  if (doneCount > 0) summaryParts.push(`${doneCount} تم`);
  if (qadaaCount > 0) summaryParts.push(`${qadaaCount} قضاء`);
  if (percentCount > 0) summaryParts.push(`${percentCount} نسبة`);
  if (missedCount > 0) summaryParts.push(`${missedCount} فات`);
  if (expiredCount > 0) summaryParts.push(`${expiredCount} غير مسجل`);
  const weekDotsAriaLabel =
    summaryParts.length > 0
      ? `ملخص الأسبوع: ${summaryParts.join('، ')}`
      : 'ملخص الأسبوع: لا توجد سجلات بعد';

  return (
    <div
      data-testid={`now-action-${action.id}`}
      data-action-id={action.id}
      data-unlogged={isUnlogged ? 'true' : undefined}
      tabIndex={isKeyboardFocused || isTabStop ? 0 : -1}
      onFocus={() => onRowFocus?.(action.id)}
      onClick={() => onRowFocus?.(action.id)}
      className={`action-row ${isDisabled ? 'is-disabled' : ''} ${isExpired ? 'is-expired' : ''} ${isDoneRow ? 'is-done-row' : ''} ${isRecentlyHeld ? 'is-recent-hold' : ''} ${isKeyboardFocused ? 'is-kbd-focused' : ''}`}
    >
      <div className="action-row-main">
        <div className="action-info">
          <div className="action-title-line">
            {isRenamingAction ? (
              <span className="inline-rename-wrap">
                <input
                  ref={renameInputRef}
                  type="text"
                  maxLength={120}
                  disabled={renameSaving}
                  className="inline-rename-input"
                  aria-label={`إعادة تسمية ${action.title}`}
                  value={renameDraft}
                  onChange={(e) => onRenameDraftChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      onCommitRename();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      onCancelRename();
                    }
                  }}
                  onBlur={onCommitRename}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                />
                {renameSaving && (
                  <span className="btn-spinner" aria-hidden="true" />
                )}
              </span>
            ) : (
              <Tooltip
                content="إعادة تسمية أو تعديل العمل"
                description="انقر مرتين لإعادة التسمية، أو بزر الفأرة الأيمن للخيارات"
              >
                <span
                  className="action-title is-editable-title"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onStartRename('action', action.id, action.title);
                  }}
                  onContextMenu={(e) => onOpenActionContextMenu(e, action)}
                >
                  {action.title}
                </span>
              </Tooltip>
            )}
            {!isRenamingAction && (
              <Tooltip
                content="خيارات العمل"
                description="تعديل تفاصيل العمل أو إعادة تسميته أو فتح محرر الخلية"
              >
                <button
                  type="button"
                  className="window-edit-btn now-action-menu-btn"
                  aria-label={`تعديل وإعادة تسمية ${action.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    onOpenActionContextMenuAt(
                      { x: rect.left + rect.width / 2, y: rect.bottom + 4 },
                      action,
                    );
                  }}
                >
                  <IconEdit size="sm" />
                </button>
              </Tooltip>
            )}
            {info.targetVersion && (
              <span className="target-tag nums">
                {info.targetVersion.target_label}
              </span>
            )}
            {getActionBoundPeriodIds(action).length > 1 && (
              <span className="target-tag nums">
                مرتبط بـ {getActionBoundPeriodIds(action).length} فترات
              </span>
            )}
            {showGrace && (
              <span className="target-tag new-target-tag">
                {AR_STRINGS.analytics.newTargetBadge}
              </span>
            )}
            {isExpired && (
              <span className="target-tag expired-tag">فات وقته</span>
            )}
            {isDisabled && <span className="target-tag">معذور اليوم</span>}
          </div>

          <div className="action-sub-line">
            <span
              className="week-dots"
              role="img"
              aria-label={weekDotsAriaLabel}
            >
              {weekDotItems.map((dot) => (
                <Tooltip
                  key={dot.date}
                  content={dot.dowName}
                  description={`${formatArabicDateFull(dot.date)} · ${dot.stateLabel}`}
                >
                  <span className={`w-dot ${dot.dotCls}`} />
                </Tooltip>
              ))}
            </span>
            {info.note && (
              <Tooltip content="ملاحظة اليوم" description={info.note}>
                <span className="row-note-preview">{info.note}</span>
              </Tooltip>
            )}
          </div>
        </div>

        <div className="action-controls">
          {info.state === 'PERCENT' ? (
            <Tooltip
              content={`نسبة الإنجاز: ${info.percentValue ?? 0}%`}
              description="اضغط لتعديل النسبة المئوية أو الملاحظة"
            >
              <button
                type="button"
                className="tap-pct-badge nums"
                aria-label={`تعديل نسبة الإنجاز (${info.percentValue ?? 0}%) للعمل ${action.title}`}
                onClick={() =>
                  onOpenCellEditor({ action, logDate: selectedDate })
                }
              >
                {info.percentValue ?? 0}%
              </button>
            </Tooltip>
          ) : action.supports_percentage &&
            (info.state === 'PENDING' || info.state === 'UNLOGGED_EXPIRED') ? (
            <Tooltip
              content="تسجيل نسبة مئوية"
              description="اضغط لتسجيل إنجاز جزئي بنسبة مئوية لهذا العمل"
            >
              <button
                type="button"
                className="tap-pct-badge nums"
                aria-label={`تسجيل نسبة مئوية للعمل ${action.title}`}
                onClick={() =>
                  onOpenCellEditor({ action, logDate: selectedDate })
                }
              >
                %
              </button>
            </Tooltip>
          ) : null}

          <Tooltip
            content={
              info.state === 'DONE'
                ? 'إلغاء تسجيل «تم»'
                : info.state === 'QADAA_DONE'
                  ? 'تعديل حالة القضاء'
                  : 'تسجيل «تم»'
            }
            description={
              info.state === 'DONE'
                ? `مسح تسجيل «${action.title}» لهذا اليوم`
                : `تسجيل إنجاز «${action.title}» في وقته`
            }
          >
            <button
              type="button"
              className={`tap-btn ${
                info.state === 'DONE'
                  ? 'active-done'
                  : info.state === 'QADAA_DONE'
                    ? 'active-qadaa'
                    : ''
              }`}
              aria-label={`تسجيل تم للعمل ${action.title}`}
              aria-pressed={
                info.state === 'DONE' || info.state === 'QADAA_DONE'
              }
              onClick={() => onToggleDone(action)}
            >
              {info.state === 'QADAA_DONE' ? <IconQadaa /> : <IconCheck />}
            </button>
          </Tooltip>

          <Tooltip
            content={
              info.state === 'MISSED' ? 'إلغاء تسجيل «فات»' : 'تسجيل «فات»'
            }
            description={
              info.state === 'MISSED'
                ? `مسح تسجيل الفوات لعمل «${action.title}»`
                : `تسجيل فوات «${action.title}» وإضافته للقضاء إن كان قابلاً`
            }
          >
            <button
              type="button"
              className={`tap-btn ${info.state === 'MISSED' ? 'active-missed' : ''}`}
              aria-label={`تسجيل فات للعمل ${action.title}`}
              aria-pressed={info.state === 'MISSED'}
              onClick={() => onToggleMissed(action)}
            >
              <IconCross />
            </button>
          </Tooltip>

          <Tooltip
            content={
              action.supports_percentage
                ? 'تحديد نسبة مئوية أو ملاحظة أو تعطيل'
                : 'ملاحظة أو قضاء أو تعطيل اليوم'
            }
            description="فتح محرر الخلية للخيارات المتقدمة وتفاصيل اليوم"
          >
            <button
              type="button"
              className="tap-btn tap-btn-more"
              aria-label={
                action.supports_percentage
                  ? `تحديد نسبة مئوية أو خيارات إضافية للعمل ${action.title}`
                  : `خيارات إضافية للعمل ${action.title}`
              }
              onClick={() =>
                onOpenCellEditor({ action, logDate: selectedDate })
              }
            >
              <IconMoreDots />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}
