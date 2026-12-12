'use client';

import React from 'react';
import {
  AR_STRINGS,
  formatWhiteDayLabelAr,
  getIsoDayOfWeek,
  parseIsoDateParts,
  resolveActiveTargetVersion,
  type Action,
  type HijriDateParts,
  type Period,
  type ResolvedPeriodWindow,
  type TargetVersion,
} from '@/domain';
import type { usePointerDnd } from '../../../hooks/use-pointer-dnd';
import { formatArabicDateFull, formatHhmmInTz } from '../../cell-display';
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconGripVertical,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import {
  TableCrosshairStage,
  type createCrosshairCoordinator,
} from '../table-crosshair-stage';
import {
  DesktopMatrixCell,
  type DesktopMatrixCellSharedProps,
} from './week-view-desktop-cell';
import {
  InlineRenameInput,
  type InlineRenameState,
  type InlineRenameSurface,
} from './week-view-utils';

interface WeekViewStandardTableProps {
  crosshairCoordinator: ReturnType<typeof createCrosshairCoordinator>;
  weekDates: readonly string[];
  whiteDaysByIso: ReadonlyMap<string, HijriDateParts>;
  todayIslamicDate: string;
  todayColIdx: number;
  activeDayCol: number;
  activeDayDate: string;
  effectiveBulkDate: string;
  ianaTimezone: string;
  isOnline: boolean;
  showNormalDayBadge: boolean;
  activeGroups: { right: readonly Period[]; left: readonly Period[] };
  actionsByPeriodId: ReadonlyMap<string, Action[]>;
  rowIndexByActionId: ReadonlyMap<string, number>;
  targetVersions: readonly TargetVersion[];
  collapsedGroups: Record<string, boolean>;
  livePeriodIds: ReadonlySet<string>;
  todayWindowsByPeriodId: ReadonlyMap<string, ResolvedPeriodWindow>;
  dnd: Pick<
    ReturnType<typeof usePointerDnd<Action>>,
    'getGroupDropProps' | 'getItemProps' | 'getHandleProps'
  >;
  inlineRename: InlineRenameState | null;
  inlineRenameSaving: boolean;
  setInlineRename: React.Dispatch<
    React.SetStateAction<InlineRenameState | null>
  >;
  cellSharedProps: DesktopMatrixCellSharedProps;
  isRowFullySelected: (rowIndex: number) => boolean;
  isColFullySelected: (
    colIdx: number,
    startRow: number,
    endRow: number,
  ) => boolean;
  isPeriodFullySelected: (periodId: string, colIdx?: number) => boolean;
  getPeriodQuickDoneState: (
    group: Period,
    logDate: string,
  ) => { hasEditable: boolean; allDone: boolean };
  computeWeekRate: (action: Action) => string;
  toggleGroup: (periodId: string) => void;
  startInlineRename: (
    kind: 'period' | 'action',
    id: string,
    title: string,
    surface: InlineRenameSurface,
  ) => void;
  commitInlineRename: () => Promise<void>;
  cancelInlineRename: () => void;
  openPeriodEntityMenu: (
    period: Period,
    position: { x: number; y: number },
    surface: InlineRenameSurface,
    options?: { showCollapseToggle?: boolean },
  ) => void;
  openActionEntityMenu: (
    action: Action,
    position: { x: number; y: number },
    surface: InlineRenameSurface,
  ) => void;
  handleSelectDayColumn: (
    colIdx: number,
    side: 'TIME_BOUND' | 'DAILY_GROUP' | undefined,
    e: React.MouseEvent,
  ) => void;
  handlePeriodHeaderPointerDown: (
    e: React.PointerEvent,
    group: Period,
    colIdx: number,
  ) => void;
  onPeriodSelectClick: (
    group: Period,
    isCollapsed: boolean,
    e: React.MouseEvent,
  ) => void;
  handleQuickCompletePeriod: (group: Period, logDate: string) => Promise<void>;
  handleRowHeaderPointerDown: (e: React.PointerEvent, rowIndex: number) => void;
  onRowTitleClick: (rowIndex: number, e: React.MouseEvent) => void;
  handleAltArrowReorder: (
    actionId: string,
    direction: 'up' | 'down',
    col: number,
  ) => void;
}

export function WeekViewStandardTable({
  crosshairCoordinator,
  weekDates,
  whiteDaysByIso,
  todayIslamicDate,
  todayColIdx,
  activeDayCol,
  activeDayDate,
  effectiveBulkDate,
  ianaTimezone,
  isOnline,
  showNormalDayBadge,
  activeGroups,
  actionsByPeriodId,
  rowIndexByActionId,
  targetVersions,
  collapsedGroups,
  livePeriodIds,
  todayWindowsByPeriodId,
  dnd,
  inlineRename,
  inlineRenameSaving,
  setInlineRename,
  cellSharedProps,
  isRowFullySelected,
  isColFullySelected,
  isPeriodFullySelected,
  getPeriodQuickDoneState,
  computeWeekRate,
  toggleGroup,
  startInlineRename,
  commitInlineRename,
  cancelInlineRename,
  openPeriodEntityMenu,
  openActionEntityMenu,
  handleSelectDayColumn,
  handlePeriodHeaderPointerDown,
  onPeriodSelectClick,
  handleQuickCompletePeriod,
  handleRowHeaderPointerDown,
  onRowTitleClick,
  handleAltArrowReorder,
}: WeekViewStandardTableProps) {
  const { crosshairCoord, effectiveFocusedCell, visibleGridRows } =
    cellSharedProps;

  const renderStandardGroupRows = (group: Period) => {
    const groupActions = actionsByPeriodId.get(group.id) ?? [];
    if (groupActions.length === 0) return null;
    const isCollapsed = Boolean(collapsedGroups[group.id]);
    const isLive =
      weekDates.includes(todayIslamicDate) && livePeriodIds.has(group.id);
    const liveWin = isLive ? todayWindowsByPeriodId.get(group.id) : undefined;
    const groupDropProps = dnd.getGroupDropProps(group.id);
    const periodDoneState = getPeriodQuickDoneState(group, activeDayDate);
    const isPeriodSelected =
      !isCollapsed && isPeriodFullySelected(group.id, activeDayCol);

    const isRenamingGroup =
      inlineRename?.kind === 'period' &&
      inlineRename.id === group.id &&
      inlineRename.surface === 'desktop-std';

    return (
      <React.Fragment key={group.id}>
        <tr
          className="group-row"
          role="row"
          data-period-id={group.id}
          data-period-side={group.side}
          {...groupDropProps}
        >
          <td colSpan={9} role="gridcell">
            <div
              className="group-row-bar"
              onContextMenu={(e) => {
                e.preventDefault();
                openPeriodEntityMenu(
                  group,
                  { x: e.clientX, y: e.clientY },
                  'desktop-std',
                  { showCollapseToggle: true },
                );
              }}
            >
              <div className="group-toggle-wrap">
                <Tooltip
                  content={
                    isCollapsed ? `توسيع ${group.title}` : `طي ${group.title}`
                  }
                  description={
                    isCollapsed
                      ? 'إظهار صفوف هذه المجموعة'
                      : 'إخفاء صفوف هذه المجموعة مؤقتاً'
                  }
                >
                  <button
                    type="button"
                    className="group-chevron-btn"
                    aria-expanded={!isCollapsed}
                    aria-label={
                      isCollapsed ? `توسيع ${group.title}` : `طي ${group.title}`
                    }
                    onClick={() => toggleGroup(group.id)}
                  >
                    {isCollapsed ? (
                      <IconChevronLeft size="sm" />
                    ) : (
                      <IconChevronDown size="sm" />
                    )}
                  </button>
                </Tooltip>

                {isRenamingGroup ? (
                  <InlineRenameInput
                    value={inlineRename.draft}
                    maxLength={80}
                    disabled={inlineRenameSaving}
                    ariaLabel={`إعادة تسمية فترة ${group.title}`}
                    onChange={(next) =>
                      setInlineRename((prev) =>
                        prev ? { ...prev, draft: next } : prev,
                      )
                    }
                    onCommit={() => {
                      void commitInlineRename();
                    }}
                    onCancel={cancelInlineRename}
                  />
                ) : (
                  <Tooltip
                    content={group.title}
                    description="انقر مرتين لإعادة التسمية أو انقر باليمين للخيارات"
                  >
                    <span
                      className="group-title-text"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startInlineRename(
                          'period',
                          group.id,
                          group.title,
                          'desktop-std',
                        );
                      }}
                    >
                      {group.title}
                    </span>
                  </Tooltip>
                )}

                <button
                  type="button"
                  className="group-toggle-rest"
                  aria-expanded={!isCollapsed}
                  aria-label={
                    isCollapsed ? `توسيع ${group.title}` : `طي ${group.title}`
                  }
                  onClick={() => toggleGroup(group.id)}
                >
                  <span className="panel-meta nums">
                    ({groupActions.length})
                  </span>

                  {liveWin && (
                    <span className="panel-meta nums" dir="ltr">
                      {formatHhmmInTz(liveWin.startInstant, ianaTimezone)} -{' '}
                      {formatHhmmInTz(liveWin.endInstant, ianaTimezone)}
                    </span>
                  )}

                  {liveWin && (
                    <span className="horizon-track" aria-hidden="true">
                      <span
                        className={`horizon-fill ${liveWin.isPreExpiry ? 'closing' : ''}`}
                        style={{
                          width: `${Math.round(liveWin.elapsedRatio * 100)}%`,
                        }}
                      />
                    </span>
                  )}
                </button>
              </div>

              <div className="group-row-actions">
                <Tooltip
                  content={`تحديد ${group.title}`}
                  description="تحديد خلايا هذه الفترة (اضغط مرتين أو اسحب لتحديد كامل الأسبوع)"
                >
                  <button
                    type="button"
                    className={`btn group-select-btn ${isPeriodSelected ? 'is-period-selected' : ''}`}
                    data-period-id={group.id}
                    data-period-side={group.side}
                    aria-label={`تحديد جميع أيام مجموعة ${group.title}`}
                    onPointerDown={(e) => {
                      if (!isCollapsed) {
                        handlePeriodHeaderPointerDown(e, group, activeDayCol);
                      }
                    }}
                    onClick={(e) => onPeriodSelectClick(group, isCollapsed, e)}
                  >
                    تحديد
                  </button>
                </Tooltip>
                <Tooltip
                  content={
                    periodDoneState.allDone
                      ? `إلغاء إكمال ${group.title}`
                      : `إكمال ${group.title}`
                  }
                  description={`تبديل إكمال جميع أعمال الفترة ليوم ${formatArabicDateFull(activeDayDate)}`}
                >
                  <button
                    type="button"
                    className={`period-quick-done-btn group-quick-done-btn ${
                      periodDoneState.allDone ? 'is-all-done' : ''
                    }`}
                    aria-pressed={periodDoneState.allDone}
                    aria-label={
                      periodDoneState.allDone
                        ? `إلغاء إكمال جميع أعمال ${group.title} ليوم ${formatArabicDateFull(activeDayDate)}`
                        : `إكمال جميع أعمال ${group.title} ليوم ${formatArabicDateFull(activeDayDate)}`
                    }
                    onClick={() => {
                      void handleQuickCompletePeriod(group, activeDayDate);
                    }}
                  >
                    <IconCheck size="sm" />
                  </button>
                </Tooltip>
              </div>
            </div>
          </td>
        </tr>

        {!isCollapsed &&
          groupActions.map((action) => {
            const tv = resolveActiveTargetVersion(
              targetVersions,
              action.id,
              effectiveBulkDate,
            );
            const rowIndex = rowIndexByActionId.get(action.id) ?? 0;
            const rowSide = visibleGridRows[rowIndex]?.side ?? group.side;
            const itemProps = dnd.getItemProps(action.id);
            const handleProps = dnd.getHandleProps(action.id);
            const isRowSelected = isRowFullySelected(rowIndex);
            const isRowCrosshair =
              crosshairCoord !== null && crosshairCoord.row === rowIndex;

            return (
              <tr
                key={action.id}
                className={`data-row ${isRowSelected ? 'is-row-selected' : ''} ${
                  isRowCrosshair ? 'is-row-crosshair' : ''
                }`}
                role="row"
                data-grid-row={rowIndex}
                data-period-id={group.id}
                data-period-side={group.side}
                {...itemProps}
              >
                <td
                  className="cell-title"
                  role="rowheader"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openActionEntityMenu(
                      action,
                      { x: e.clientX, y: e.clientY },
                      'desktop-std',
                    );
                  }}
                >
                  <div className="cell-title-inner">
                    <Tooltip
                      content="إعادة ترتيب الصف"
                      description={
                        isOnline
                          ? 'اسحب لأعلى أو لأسفل لتغيير الترتيب'
                          : 'إعادة الترتيب متاحة عند الاتصال بالإنترنت فقط'
                      }
                      shortcut={['Alt', '↑ / ↓']}
                    >
                      <button
                        type="button"
                        className="dnd-handle-btn"
                        data-testid={`dnd-handle-${action.id}`}
                        aria-label={`إعادة ترتيب ${action.title}`}
                        {...handleProps}
                      >
                        <IconGripVertical size="sm" />
                      </button>
                    </Tooltip>
                    {inlineRename?.kind === 'action' &&
                    inlineRename.id === action.id &&
                    inlineRename.surface === 'desktop-std' ? (
                      <InlineRenameInput
                        value={inlineRename.draft}
                        maxLength={120}
                        disabled={inlineRenameSaving}
                        ariaLabel={`إعادة تسمية عمل ${action.title}`}
                        onChange={(next) =>
                          setInlineRename((prev) =>
                            prev ? { ...prev, draft: next } : prev,
                          )
                        }
                        onCommit={() => {
                          void commitInlineRename();
                        }}
                        onCancel={cancelInlineRename}
                      />
                    ) : (
                      <button
                        type="button"
                        className={`row-title-btn ${isRowSelected ? 'is-row-selected' : ''} ${
                          isRowCrosshair ? 'is-row-crosshair' : ''
                        }`}
                        aria-label={`تحديد صف ${action.title}${
                          showNormalDayBadge &&
                          action.include_in_normal_day_preset
                            ? ' — مشمول في يوم اعتيادي'
                            : ''
                        }`}
                        onPointerDown={(e) =>
                          handleRowHeaderPointerDown(e, rowIndex)
                        }
                        onClick={(e) => onRowTitleClick(rowIndex, e)}
                        onKeyDown={(e) => {
                          if (
                            e.altKey &&
                            !e.ctrlKey &&
                            !e.metaKey &&
                            !e.shiftKey &&
                            (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                          ) {
                            e.preventDefault();
                            e.stopPropagation();
                            handleAltArrowReorder(
                              action.id,
                              e.key === 'ArrowUp' ? 'up' : 'down',
                              effectiveFocusedCell?.col ?? todayColIdx,
                            );
                          }
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startInlineRename(
                            'action',
                            action.id,
                            action.title,
                            'desktop-std',
                          );
                        }}
                      >
                        {showNormalDayBadge &&
                          action.include_in_normal_day_preset && (
                            <span
                              className="normal-day-badge"
                              data-testid={`normal-day-badge-${action.id}`}
                              title="مشمول في زر يوم اعتيادي"
                              aria-hidden="true"
                            />
                          )}
                        <span className="cell-title-text">
                          {action.title}
                        </span>
                        {tv && (
                          <span className="target-tag nums ms-1">
                            {tv.target_label}
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                </td>

                {weekDates.map((d, colIdx) => {
                  const dowName =
                    AR_STRINGS.week.weekdaysAr[getIsoDayOfWeek(d)] ?? d;
                  return (
                    <DesktopMatrixCell
                      key={d}
                      {...cellSharedProps}
                      action={action}
                      logDate={d}
                      rowIndex={rowIndex}
                      colIndex={colIdx}
                      dayLabel={dowName}
                      rowSide={rowSide}
                    />
                  );
                })}

                <td className="cell-rate nums" role="gridcell">
                  {computeWeekRate(action)}
                </td>
              </tr>
            );
          })}
      </React.Fragment>
    );
  };

  return (
    <TableCrosshairStage
      coordinator={crosshairCoordinator}
      focusTarget={
        crosshairCoord !== null
          ? { rowIndex: crosshairCoord.row, colIndex: crosshairCoord.col }
          : null
      }
      layoutKey={`std:${weekDates[0] ?? ''}:${visibleGridRows.length}:${Object.entries(
        collapsedGroups,
      )
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(',')}`}
    >
      <table
        className={`ledger-table ${
          showNormalDayBadge ? 'show-normal-day-slot' : ''
        }`}
        role="grid"
        aria-multiselectable="true"
        aria-label="الجدول الأسبوعي"
      >
        <thead>
          <tr role="row">
            <th className="col-action" scope="col">
              العمل
            </th>
            {weekDates.map((d, colIdx) => {
              const { day } = parseIsoDateParts(d);
              const dowName =
                AR_STRINGS.week.weekdaysAr[getIsoDayOfWeek(d)] ?? '';
              const isToday = d === todayIslamicDate;
              const whiteDay = whiteDaysByIso.get(d);
              const whiteDayLabel = whiteDay
                ? formatWhiteDayLabelAr(whiteDay)
                : null;
              const isColSelected = isColFullySelected(
                colIdx,
                0,
                visibleGridRows.length - 1,
              );
              const isColCrosshair =
                crosshairCoord !== null && crosshairCoord.col === colIdx;
              return (
                <th
                  key={d}
                  className={`col-day ${isToday ? 'is-today' : ''} ${
                    whiteDay ? 'is-white-day' : ''
                  } ${isColCrosshair ? 'is-col-crosshair' : ''}`}
                  data-col-index={colIdx}
                  data-white-day={whiteDay ? 'true' : undefined}
                  scope="col"
                >
                  <button
                    type="button"
                    className={`col-day-btn ${isColSelected ? 'is-col-selected' : ''}`}
                    title={whiteDayLabel ?? undefined}
                    aria-label={
                      whiteDayLabel
                        ? `تحديد عمود ${formatArabicDateFull(d)} — ${whiteDayLabel}`
                        : `تحديد عمود ${formatArabicDateFull(d)}`
                    }
                    onClick={(e) => handleSelectDayColumn(colIdx, undefined, e)}
                  >
                    <span>{dowName}</span>
                    <span className="nums">{day}</span>
                    {whiteDay && (
                      <span className="white-day-chip nums">
                        {whiteDay.day} هـ
                      </span>
                    )}
                  </button>
                </th>
              );
            })}
            <th className="col-rate" scope="col">
              النسبة
            </th>
          </tr>
        </thead>

        <tbody>
          <tr className="side-label-row" role="presentation">
            <td colSpan={9}>{AR_STRINGS.week.rightSideTitle}</td>
          </tr>
          {activeGroups.right.map(renderStandardGroupRows)}

          <tr className="side-divider" aria-hidden="true">
            <td colSpan={9} />
          </tr>

          <tr className="side-label-row" role="presentation">
            <td colSpan={9}>{AR_STRINGS.week.leftSideTitle}</td>
          </tr>
          {activeGroups.left.map(renderStandardGroupRows)}
        </tbody>
      </table>
    </TableCrosshairStage>
  );
}
