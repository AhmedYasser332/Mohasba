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
  type TargetVersion,
} from '@/domain';
import { formatArabicDateFull } from '../../cell-display';
import { IconCheck } from '../../icons';
import { Tooltip } from '../../tooltip';
import {
  TableCrosshairStage,
  type CrosshairFocusTarget,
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

interface WeekViewOneGlanceTableProps {
  side: 'TIME_BOUND' | 'DAILY_GROUP';
  crosshairCoordinator: ReturnType<typeof createCrosshairCoordinator>;
  weekDates: readonly string[];
  whiteDaysByIso: ReadonlyMap<string, HijriDateParts>;
  todayIslamicDate: string;
  todayColIdx: number;
  activeDayCol: number;
  activeDayDate: string;
  effectiveBulkDate: string;
  showNormalDayBadge: boolean;
  rightRowCount: number;
  groups: readonly Period[];
  actionsByPeriodId: ReadonlyMap<string, Action[]>;
  rowIndexByActionId: ReadonlyMap<string, number>;
  targetVersions: readonly TargetVersion[];
  livePeriodIds: ReadonlySet<string>;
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
  onOneGlancePeriodClick: (group: Period, e: React.MouseEvent) => void;
  handleQuickCompletePeriod: (group: Period, logDate: string) => Promise<void>;
  handleRowHeaderPointerDown: (e: React.PointerEvent, rowIndex: number) => void;
  onRowTitleClick: (rowIndex: number, e: React.MouseEvent) => void;
  handleAltArrowReorder: (
    actionId: string,
    direction: 'up' | 'down',
    col: number,
  ) => void;
}

export function WeekViewOneGlanceTable({
  side,
  crosshairCoordinator,
  weekDates,
  whiteDaysByIso,
  todayIslamicDate,
  todayColIdx,
  activeDayCol,
  activeDayDate,
  effectiveBulkDate,
  showNormalDayBadge,
  rightRowCount,
  groups,
  actionsByPeriodId,
  rowIndexByActionId,
  targetVersions,
  livePeriodIds,
  inlineRename,
  inlineRenameSaving,
  setInlineRename,
  cellSharedProps,
  isRowFullySelected,
  isColFullySelected,
  isPeriodFullySelected,
  getPeriodQuickDoneState,
  computeWeekRate,
  startInlineRename,
  commitInlineRename,
  cancelInlineRename,
  openPeriodEntityMenu,
  openActionEntityMenu,
  handleSelectDayColumn,
  handlePeriodHeaderPointerDown,
  onOneGlancePeriodClick,
  handleQuickCompletePeriod,
  handleRowHeaderPointerDown,
  onRowTitleClick,
  handleAltArrowReorder,
}: WeekViewOneGlanceTableProps) {
  const { crosshairCoord, effectiveFocusedCell, visibleGridRows } =
    cellSharedProps;

  const populatedGroups = groups.filter(
    (g) => (actionsByPeriodId.get(g.id)?.length ?? 0) > 0,
  );
  const sideClass =
    side === 'TIME_BOUND' ? 'overview-table-time' : 'overview-table-daily';

  const sideStartRow = side === 'TIME_BOUND' ? 0 : rightRowCount;
  const sideEndRow =
    side === 'TIME_BOUND'
      ? Math.max(0, rightRowCount - 1)
      : visibleGridRows.length - 1;

  const sideFocusTarget: CrosshairFocusTarget | null =
    crosshairCoord !== null && crosshairCoord.side === side
      ? { rowIndex: crosshairCoord.row, colIndex: crosshairCoord.col }
      : null;
  const sideLayoutKey = `og:${side}:${weekDates[0] ?? ''}:${sideStartRow}:${sideEndRow}:${populatedGroups.length}`;

  return (
    <TableCrosshairStage
      coordinator={crosshairCoordinator}
      focusTarget={sideFocusTarget}
      layoutKey={sideLayoutKey}
    >
      <table
        className={`ledger-table ${sideClass} ${
          showNormalDayBadge ? 'show-normal-day-slot' : ''
        }`}
        role="grid"
        aria-multiselectable="true"
        aria-label={
          side === 'TIME_BOUND'
            ? AR_STRINGS.week.rightSideTitle
            : AR_STRINGS.week.leftSideTitle
        }
      >
        <thead>
          <tr role="row">
            <th className="col-period" scope="col">
              {side === 'TIME_BOUND' ? 'الفترة' : 'المجموعة'}
            </th>
            <th className="col-action" scope="col">
              العمل
            </th>
            {weekDates.map((d, colIdx) => {
              const { day } = parseIsoDateParts(d);
              const abbr =
                AR_STRINGS.week.weekdaysShortAr[getIsoDayOfWeek(d)] ?? '';
              const isToday = d === todayIslamicDate;
              const whiteDay = whiteDaysByIso.get(d);
              const whiteDayLabel = whiteDay
                ? formatWhiteDayLabelAr(whiteDay)
                : null;
              const isColSelected = isColFullySelected(
                colIdx,
                sideStartRow,
                sideEndRow,
              );
              const isColCrosshair =
                crosshairCoord !== null &&
                crosshairCoord.col === colIdx &&
                crosshairCoord.side === side;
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
                    onClick={(e) => handleSelectDayColumn(colIdx, side, e)}
                  >
                    <span dir="ltr" className="col-day-abbr">
                      {abbr}
                    </span>
                    <span className="col-day-num nums">{day}</span>
                    {whiteDay && (
                      <span className="white-day-chip is-compact nums">
                        {whiteDay.day}هـ
                      </span>
                    )}
                  </button>
                </th>
              );
            })}
            <th className="col-rate" scope="col">
              %
            </th>
          </tr>
        </thead>

        <tbody>
          {populatedGroups.map((group, groupIdx) => {
            const groupActions = actionsByPeriodId.get(group.id) ?? [];
            const isLive =
              weekDates.includes(todayIslamicDate) &&
              livePeriodIds.has(group.id);
            const isLastGroup = groupIdx === populatedGroups.length - 1;
            const periodDoneState = getPeriodQuickDoneState(
              group,
              activeDayDate,
            );
            const isPeriodSelected = isPeriodFullySelected(
              group.id,
              activeDayCol,
            );

            return (
              <React.Fragment key={group.id}>
                {groupActions.map((action, idx) => {
                  const isLastInGroup = idx === groupActions.length - 1;
                  const tv = resolveActiveTargetVersion(
                    targetVersions,
                    action.id,
                    effectiveBulkDate,
                  );
                  const rowIndex = rowIndexByActionId.get(action.id) ?? 0;
                  const isRowSelected = isRowFullySelected(rowIndex);
                  const isRowCrosshair =
                    crosshairCoord !== null && crosshairCoord.row === rowIndex;
                  return (
                    <tr
                      key={action.id}
                      role="row"
                      data-grid-row={rowIndex}
                      data-period-id={group.id}
                      data-period-side={side}
                      className={`data-row ${isLastInGroup ? 'period-end-row' : ''} ${
                        isRowSelected ? 'is-row-selected' : ''
                      } ${isRowCrosshair ? 'is-row-crosshair' : ''}`}
                    >
                      {idx === 0 && (
                        <td
                          className={`cell-period ${isLive ? 'is-live-period' : ''}`}
                          role="rowheader"
                          rowSpan={groupActions.length}
                          data-period-id={group.id}
                          data-period-side={side}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            openPeriodEntityMenu(
                              group,
                              { x: e.clientX, y: e.clientY },
                              'desktop-glance',
                              { showCollapseToggle: false },
                            );
                          }}
                          onPointerDown={(e) => {
                            if (
                              inlineRename?.kind === 'period' &&
                              inlineRename.id === group.id &&
                              inlineRename.surface === 'desktop-glance'
                            ) {
                              return;
                            }
                            handlePeriodHeaderPointerDown(
                              e,
                              group,
                              activeDayCol,
                            );
                          }}
                          onClick={(e) => {
                            if (
                              inlineRename?.kind === 'period' &&
                              inlineRename.id === group.id &&
                              inlineRename.surface === 'desktop-glance'
                            ) {
                              return;
                            }
                            if (
                              (e.target as Element | null)?.closest(
                                'button, input',
                              )
                            ) {
                              return;
                            }
                            onOneGlancePeriodClick(group, e);
                          }}
                        >
                          <div className="cell-period-inner">
                            {inlineRename?.kind === 'period' &&
                            inlineRename.id === group.id &&
                            inlineRename.surface === 'desktop-glance' ? (
                              <InlineRenameInput
                                value={inlineRename.draft}
                                maxLength={80}
                                disabled={inlineRenameSaving}
                                compact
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
                                description="نقرة لتحديد جميع أيام الفترة — نقرتان لإعادة التسمية"
                              >
                                <button
                                  type="button"
                                  className={`period-select-btn ${
                                    isPeriodSelected ? 'is-period-selected' : ''
                                  }`}
                                  data-period-id={group.id}
                                  data-period-side={side}
                                  aria-label={`تحديد جميع أيام فترة ${group.title}`}
                                  onClick={(e) =>
                                    onOneGlancePeriodClick(group, e)
                                  }
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    startInlineRename(
                                      'period',
                                      group.id,
                                      group.title,
                                      'desktop-glance',
                                    );
                                  }}
                                >
                                  {group.title}
                                </button>
                              </Tooltip>
                            )}
                            <Tooltip
                              content={
                                periodDoneState.allDone
                                  ? `إلغاء إكمال ${group.title}`
                                  : `إكمال ${group.title}`
                              }
                              description={`ليوم ${formatArabicDateFull(activeDayDate)}`}
                            >
                              <button
                                type="button"
                                className={`period-quick-done-btn ${
                                  periodDoneState.allDone ? 'is-all-done' : ''
                                }`}
                                aria-pressed={periodDoneState.allDone}
                                aria-label={
                                  periodDoneState.allDone
                                    ? `إلغاء إكمال جميع أعمال ${group.title} ليوم ${formatArabicDateFull(activeDayDate)}`
                                    : `إكمال جميع أعمال ${group.title} ليوم ${formatArabicDateFull(activeDayDate)}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleQuickCompletePeriod(
                                    group,
                                    activeDayDate,
                                  );
                                }}
                              >
                                <IconCheck size="sm" />
                              </button>
                            </Tooltip>
                          </div>
                        </td>
                      )}
                      <td
                        className="cell-title"
                        role="rowheader"
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openActionEntityMenu(
                            action,
                            { x: e.clientX, y: e.clientY },
                            'desktop-glance',
                          );
                        }}
                      >
                        {inlineRename?.kind === 'action' &&
                        inlineRename.id === action.id &&
                        inlineRename.surface === 'desktop-glance' ? (
                          <InlineRenameInput
                            value={inlineRename.draft}
                            maxLength={120}
                            disabled={inlineRenameSaving}
                            compact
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
                                'desktop-glance',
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
                              <span className="target-tag nums">
                                {tv.target_label}
                              </span>
                            )}
                          </button>
                        )}
                      </td>
                      {weekDates.map((d, colIdx) => {
                        const abbr =
                          AR_STRINGS.week.weekdaysShortAr[getIsoDayOfWeek(d)] ??
                          d;
                        return (
                          <DesktopMatrixCell
                            key={d}
                            {...cellSharedProps}
                            action={action}
                            logDate={d}
                            rowIndex={rowIndex}
                            colIndex={colIdx}
                            dayLabel={abbr}
                            rowSide={side}
                          />
                        );
                      })}
                      <td className="cell-rate nums" role="gridcell">
                        {computeWeekRate(action)}
                      </td>
                    </tr>
                  );
                })}
                {!isLastGroup && (
                  <tr className="period-spacer" aria-hidden="true">
                    <td colSpan={10} />
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </TableCrosshairStage>
  );
}
