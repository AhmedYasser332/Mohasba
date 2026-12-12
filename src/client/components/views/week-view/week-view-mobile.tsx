'use client';

import React from 'react';
import {
  AR_STRINGS,
  formatWhiteDayLabelAr,
  getIsoDayOfWeek,
  parseIsoDateParts,
  type Action,
  type HijriDateParts,
  type Period,
} from '@/domain';
import type { useKeyedLongPress } from '../../../hooks/use-long-press';
import {
  formatArabicDateFull,
  getCellStateClass,
  type CellDisplayInfo,
} from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import {
  IconChevronDown,
  IconChevronLeft,
  IconMoreDots,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import {
  InlineRenameInput,
  formatCellTooltipDescription,
  renderCellGlyph,
  type InlineRenameState,
  type InlineRenameSurface,
} from './week-view-utils';

interface WeekViewMobileProps {
  mobileCompactGrid: boolean;
  setMobileCompactGrid: (compact: boolean) => void;
  weekDates: readonly string[];
  whiteDaysByIso: ReadonlyMap<string, HijriDateParts>;
  todayIslamicDate: string;
  activeGroups: { right: readonly Period[]; left: readonly Period[] };
  actionsByPeriodId: ReadonlyMap<string, Action[]>;
  collapsedGroups: Record<string, boolean>;
  showNormalDayBadge: boolean;
  inlineRename: InlineRenameState | null;
  inlineRenameSaving: boolean;
  setInlineRename: React.Dispatch<
    React.SetStateAction<InlineRenameState | null>
  >;
  longPress: ReturnType<typeof useKeyedLongPress<string>>;
  resolveDisplay: (action: Action, logDate: string) => CellDisplayInfo;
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
  onOpenCellEditor: (target: CellEditorTarget) => void;
  handleCellPrimaryCycle: (
    action: Action,
    logDate: string,
    display: CellDisplayInfo,
  ) => Promise<void>;
}

export function WeekViewMobile({
  mobileCompactGrid,
  setMobileCompactGrid,
  weekDates,
  whiteDaysByIso,
  todayIslamicDate,
  activeGroups,
  actionsByPeriodId,
  collapsedGroups,
  showNormalDayBadge,
  inlineRename,
  inlineRenameSaving,
  setInlineRename,
  longPress,
  resolveDisplay,
  computeWeekRate,
  toggleGroup,
  startInlineRename,
  commitInlineRename,
  cancelInlineRename,
  openPeriodEntityMenu,
  openActionEntityMenu,
  onOpenCellEditor,
  handleCellPrimaryCycle,
}: WeekViewMobileProps) {
  const allGroups = [...activeGroups.right, ...activeGroups.left];

  const renderMobileCompactGroupRows = (group: Period) => {
    const groupActions = actionsByPeriodId.get(group.id) ?? [];
    if (groupActions.length === 0) return null;
    const isCollapsed = Boolean(collapsedGroups[group.id]);
    const isRenamingGroup =
      inlineRename?.kind === 'period' &&
      inlineRename.id === group.id &&
      inlineRename.surface === 'mobile-compact';

    return (
      <React.Fragment key={group.id}>
        <tr className="group-row">
          <td colSpan={9}>
            <div
              className="group-row-bar"
              onContextMenu={(e) => {
                e.preventDefault();
                openPeriodEntityMenu(
                  group,
                  { x: e.clientX, y: e.clientY },
                  'mobile-compact',
                  { showCollapseToggle: true },
                );
              }}
            >
              <div className="group-toggle-wrap">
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
                  <span
                    className="group-title-text"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      startInlineRename(
                        'period',
                        group.id,
                        group.title,
                        'mobile-compact',
                      );
                    }}
                  >
                    {group.title}
                  </span>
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
                </button>
              </div>
              <button
                type="button"
                className="btn btn-icon m-entity-menu-btn"
                aria-label={`خيارات فترة ${group.title}`}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  openPeriodEntityMenu(
                    group,
                    { x: r.left, y: r.bottom + 4 },
                    'mobile-compact',
                    { showCollapseToggle: true },
                  );
                }}
              >
                <IconMoreDots size="sm" />
              </button>
            </div>
          </td>
        </tr>

        {!isCollapsed &&
          groupActions.map((action) => (
            <tr key={action.id} className="data-row">
              <td
                className="cell-title"
                onContextMenu={(e) => {
                  e.preventDefault();
                  openActionEntityMenu(
                    action,
                    { x: e.clientX, y: e.clientY },
                    'mobile-compact',
                  );
                }}
              >
                <div className="cell-title-inner">
                  {inlineRename?.kind === 'action' &&
                  inlineRename.id === action.id &&
                  inlineRename.surface === 'mobile-compact' ? (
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
                    <>
                      {showNormalDayBadge &&
                        action.include_in_normal_day_preset && (
                          <span
                            className="normal-day-badge"
                            data-testid={`normal-day-badge-compact-${action.id}`}
                            title="مشمول في زر يوم اعتيادي"
                            aria-hidden="true"
                          />
                        )}
                      <span
                        className="cell-title-text"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startInlineRename(
                            'action',
                            action.id,
                            action.title,
                            'mobile-compact',
                          );
                        }}
                      >
                        {action.title}
                      </span>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-icon m-entity-menu-btn is-compact-cell"
                    aria-label={`خيارات عمل ${action.title}`}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      openActionEntityMenu(
                        action,
                        { x: r.left, y: r.bottom + 4 },
                        'mobile-compact',
                      );
                    }}
                  >
                    <IconMoreDots size="sm" />
                  </button>
                </div>
              </td>
              {weekDates.map((d) => {
                const display = resolveDisplay(action, d);
                const nonInteractive = !display.availability.isActive;
                const hasNote = display.note.trim().length > 0;
                const abbr =
                  AR_STRINGS.week.weekdaysShortAr[getIsoDayOfWeek(d)] ?? d;
                const cellKey = `mc:${action.id}:${d}`;
                const isTodayCell = d === todayIslamicDate;

                return (
                  <td
                    key={d}
                    className={`cell-status ${isTodayCell ? 'is-today' : ''}`}
                  >
                    <Tooltip
                      content={`${action.title} — ${formatArabicDateFull(d)}`}
                      description={formatCellTooltipDescription(display)}
                      disabled={nonInteractive || !hasNote}
                    >
                      <button
                        type="button"
                        disabled={nonInteractive}
                        className={`m-cell nums ${getCellStateClass(display.state)} ${
                          longPress.pressingKey === cellKey ? 'is-pressing' : ''
                        }`}
                        aria-label={`${action.title} ${abbr}${hasNote ? ' — يحتوي على ملاحظة' : ''}`}
                        onPointerDown={(e) =>
                          longPress.handlePointerDown(
                            e,
                            cellKey,
                            nonInteractive,
                            () => onOpenCellEditor({ action, logDate: d }),
                          )
                        }
                        onPointerMove={longPress.handlePointerMove}
                        onPointerUp={longPress.handlePointerUp}
                        onPointerCancel={longPress.handlePointerCancel}
                        onClick={(e) => {
                          if (nonInteractive) return;
                          if (longPress.shouldSuppressClick(e, cellKey)) return;
                          void handleCellPrimaryCycle(action, d, display);
                        }}
                        onContextMenu={(e) => {
                          if (nonInteractive) return;
                          if (longPress.shouldSuppressContextMenu(e, cellKey)) {
                            return;
                          }
                          e.preventDefault();
                          onOpenCellEditor({ action, logDate: d });
                        }}
                      >
                        {renderCellGlyph(display.state, display.percentValue)}
                        {hasNote && (
                          <span className="m-cell-note-dot" aria-hidden="true" />
                        )}
                      </button>
                    </Tooltip>
                  </td>
                );
              })}
              <td className="cell-rate nums">{computeWeekRate(action)}</td>
            </tr>
          ))}
      </React.Fragment>
    );
  };

  return (
    <div className="matrix-mobile-wrap">
      <div className="seg-tabs" role="tablist" aria-label="عرض الموبايل">
        <button
          type="button"
          role="tab"
          className="seg-tab"
          aria-selected={!mobileCompactGrid}
          onClick={() => setMobileCompactGrid(false)}
        >
          صناديق الأسبوع
        </button>
        <button
          type="button"
          role="tab"
          className="seg-tab"
          aria-selected={mobileCompactGrid}
          onClick={() => setMobileCompactGrid(true)}
        >
          جدول مضغوط
        </button>
      </div>

      <p className="matrix-mobile-hint">
        نقرة لتبديل الحالة، واضغط مطوّلاً للتعديل المفصّل أو إضافة ملاحظة
      </p>

      {!mobileCompactGrid ? (
        <div className="flex flex-col gap-3">
          {allGroups.map((group) => {
            const groupActions = actionsByPeriodId.get(group.id) ?? [];
            if (groupActions.length === 0) return null;
            const isCollapsed = Boolean(collapsedGroups[group.id]);

            const isRenamingGroup =
              inlineRename?.kind === 'period' &&
              inlineRename.id === group.id &&
              inlineRename.surface === 'mobile-cards';

            return (
              <section key={group.id} className="panel">
                <div
                  className="m-period-head"
                  style={{
                    background: 'var(--bg-subtle)',
                    borderBlockEnd: isCollapsed
                      ? 'none'
                      : '1px solid var(--border-hairline)',
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openPeriodEntityMenu(
                      group,
                      { x: e.clientX, y: e.clientY },
                      'mobile-cards',
                      { showCollapseToggle: true },
                    );
                  }}
                >
                  <div className="group-toggle-wrap">
                    <button
                      type="button"
                      className="group-chevron-btn"
                      aria-expanded={!isCollapsed}
                      aria-label={
                        isCollapsed
                          ? `توسيع ${group.title}`
                          : `طي ${group.title}`
                      }
                      onClick={() => toggleGroup(group.id)}
                    >
                      {isCollapsed ? (
                        <IconChevronLeft size="sm" />
                      ) : (
                        <IconChevronDown size="sm" />
                      )}
                    </button>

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
                      <span
                        className="group-title-text"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          startInlineRename(
                            'period',
                            group.id,
                            group.title,
                            'mobile-cards',
                          );
                        }}
                      >
                        {group.title}
                      </span>
                    )}

                    <button
                      type="button"
                      className="group-toggle-rest"
                      aria-expanded={!isCollapsed}
                      aria-label={
                        isCollapsed
                          ? `توسيع ${group.title}`
                          : `طي ${group.title}`
                      }
                      onClick={() => toggleGroup(group.id)}
                    >
                      <span className="panel-meta nums">
                        {groupActions.length} أعمال
                      </span>
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn-icon m-entity-menu-btn"
                    aria-label={`خيارات فترة ${group.title}`}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      openPeriodEntityMenu(
                        group,
                        { x: r.left, y: r.bottom + 4 },
                        'mobile-cards',
                        { showCollapseToggle: true },
                      );
                    }}
                  >
                    <IconMoreDots size="sm" />
                  </button>
                </div>

                {!isCollapsed &&
                  groupActions.map((action) => (
                    <div key={action.id} className="m-whoop-row">
                      <div
                        className="m-whoop-head"
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openActionEntityMenu(
                            action,
                            { x: e.clientX, y: e.clientY },
                            'mobile-cards',
                          );
                        }}
                      >
                        {inlineRename?.kind === 'action' &&
                        inlineRename.id === action.id &&
                        inlineRename.surface === 'mobile-cards' ? (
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
                          <div
                            className={`m-whoop-head-start ${
                              showNormalDayBadge ? 'has-normal-day-slot' : ''
                            }`}
                          >
                            {showNormalDayBadge &&
                              action.include_in_normal_day_preset && (
                                <span
                                  className="normal-day-badge"
                                  data-testid={`normal-day-badge-mobile-${action.id}`}
                                  title="مشمول في زر يوم اعتيادي"
                                  aria-hidden="true"
                                />
                              )}
                            <span
                              className="m-whoop-title text-sm font-medium"
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                startInlineRename(
                                  'action',
                                  action.id,
                                  action.title,
                                  'mobile-cards',
                                );
                              }}
                            >
                              {action.title}
                            </span>
                          </div>
                        )}
                        <div className="m-whoop-head-end">
                          <span className="panel-meta nums">
                            {computeWeekRate(action)}
                          </span>
                          <button
                            type="button"
                            className="btn btn-icon m-entity-menu-btn"
                            aria-label={`خيارات عمل ${action.title}`}
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              openActionEntityMenu(
                                action,
                                { x: r.left, y: r.bottom + 4 },
                                'mobile-cards',
                              );
                            }}
                          >
                            <IconMoreDots size="sm" />
                          </button>
                        </div>
                      </div>
                      <div className="m-whoop-days">
                        {weekDates.map((d) => {
                          const display = resolveDisplay(action, d);
                          const nonInteractive = !display.availability.isActive;
                          const hasNote = display.note.trim().length > 0;
                          const abbr =
                            AR_STRINGS.week.weekdaysShortAr[
                              getIsoDayOfWeek(d)
                            ] ?? '';
                          const cellKey = `wh:${action.id}:${d}`;
                          const isTodayCardDay = d === todayIslamicDate;
                          const whiteDay = whiteDaysByIso.get(d);
                          const whiteDayLabel = whiteDay
                            ? formatWhiteDayLabelAr(whiteDay)
                            : null;

                          return (
                            <Tooltip
                              key={d}
                              content={
                                whiteDayLabel
                                  ? `${action.title} — ${formatArabicDateFull(d)} (${whiteDayLabel})`
                                  : `${action.title} — ${formatArabicDateFull(d)}`
                              }
                              description={formatCellTooltipDescription(display)}
                              disabled={nonInteractive}
                            >
                              <button
                                type="button"
                                disabled={nonInteractive}
                                aria-disabled={nonInteractive || undefined}
                                data-white-day={whiteDay ? 'true' : undefined}
                                className={`m-whoop-day ${
                                  isTodayCardDay ? 'is-today' : ''
                                } ${whiteDay ? 'is-white-day' : ''} ${
                                  longPress.pressingKey === cellKey
                                    ? 'is-pressing'
                                    : ''
                                }`}
                                aria-label={`${action.title} ${abbr}${whiteDayLabel ? ` — ${whiteDayLabel}` : ''}${hasNote ? ' — يحتوي على ملاحظة' : ''}`}
                                onPointerDown={(e) =>
                                  longPress.handlePointerDown(
                                    e,
                                    cellKey,
                                    nonInteractive,
                                    () =>
                                      onOpenCellEditor({ action, logDate: d }),
                                  )
                                }
                                onPointerMove={longPress.handlePointerMove}
                                onPointerUp={longPress.handlePointerUp}
                                onPointerCancel={longPress.handlePointerCancel}
                                onClick={(e) => {
                                  if (nonInteractive) return;
                                  if (
                                    longPress.shouldSuppressClick(e, cellKey)
                                  ) {
                                    return;
                                  }
                                  void handleCellPrimaryCycle(
                                    action,
                                    d,
                                    display,
                                  );
                                }}
                                onContextMenu={(e) => {
                                  if (nonInteractive) return;
                                  if (
                                    longPress.shouldSuppressContextMenu(
                                      e,
                                      cellKey,
                                    )
                                  ) {
                                    return;
                                  }
                                  e.preventDefault();
                                  onOpenCellEditor({ action, logDate: d });
                                }}
                              >
                                <span className="m-whoop-day-lbl">
                                  <span>{abbr}</span>
                                  {whiteDay && (
                                    <span
                                      className="white-day-dot"
                                      aria-hidden="true"
                                    />
                                  )}
                                </span>
                                <span
                                  className={`m-whoop-box nums ${getCellStateClass(display.state)}`}
                                >
                                  {renderCellGlyph(
                                    display.state,
                                    display.percentValue,
                                  )}
                                  {hasNote && (
                                    <span
                                      className="m-cell-note-dot"
                                      aria-hidden="true"
                                    />
                                  )}
                                </span>
                              </button>
                            </Tooltip>
                          );
                        })}
                      </div>
                    </div>
                  ))}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="ledger-table-wrap mobile-compact-wrap">
          <table className="ledger-table mobile-compact-table">
            <thead>
              <tr>
                <th className="col-action">العمل</th>
                {weekDates.map((d) => {
                  const { day } = parseIsoDateParts(d);
                  const abbr =
                    AR_STRINGS.week.weekdaysShortAr[getIsoDayOfWeek(d)] ?? '';
                  const isToday = d === todayIslamicDate;
                  const whiteDay = whiteDaysByIso.get(d);
                  const whiteDayLabel = whiteDay
                    ? formatWhiteDayLabelAr(whiteDay)
                    : null;
                  return (
                    <th
                      key={d}
                      className={`col-day ${isToday ? 'is-today' : ''} ${
                        whiteDay ? 'is-white-day' : ''
                      }`}
                      data-white-day={whiteDay ? 'true' : undefined}
                      title={whiteDayLabel ?? undefined}
                    >
                      <span>{abbr}</span>
                      <div className="nums">{day}</div>
                      {whiteDay && (
                        <span className="white-day-chip is-compact nums">
                          {whiteDay.day}هـ
                        </span>
                      )}
                    </th>
                  );
                })}
                <th className="col-rate">%</th>
              </tr>
            </thead>
            <tbody>{allGroups.map(renderMobileCompactGroupRows)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
