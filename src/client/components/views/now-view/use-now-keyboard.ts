'use client';

import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  getIsoDayOfWeek,
  resolveDisabledDaysForDate,
  type Action,
  type AppSettings,
  type Period,
  type TargetVersion,
  type WindowLookupCache,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import type { MohasbaContextValue } from '../../../store/mohasba-store-types';
import { resolveCellDisplay } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import type {
  EntityMenuState,
  LiveOpenEntry,
  RenamingTarget,
} from './now-view-types';

export type NowRowKeyIntent =
  | { kind: 'move'; delta: -1 | 1 }
  | { kind: 'move_entry'; delta: -1 | 1 }
  | { kind: 'toggle_done' }
  | { kind: 'toggle_missed' }
  | { kind: 'toggle_qadaa' }
  | { kind: 'open_percent_editor' }
  | { kind: 'toggle_disabled' }
  | { kind: 'open_editor' };

const FOCUS_REQUEST_TTL_MS = 1500;
let pendingFocusFirstUnloggedUntilMs = 0;

/**
 * Requests `NowView` to focus its first unlogged action row (or first row).
 * Survives view mount transitions and async OS window focus wakeups via a
 * `1500ms` module-level request token consumed once when rows are mounted.
 */
export function requestNowFocusFirstUnlogged(): void {
  pendingFocusFirstUnloggedUntilMs = Date.now() + FOCUS_REQUEST_TTL_MS;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mohasba:now-focus-first-unlogged'));
  }
}

export function hasPendingNowFocusRequest(nowMs = Date.now()): boolean {
  return pendingFocusFirstUnloggedUntilMs > nowMs;
}

export function clearPendingNowFocusRequest(): void {
  pendingFocusFirstUnloggedUntilMs = 0;
}

export interface MinimalKeyEventLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

/**
 * Pure physical-code keyboard intent resolver for `NowView` action rows.
 * Arabic-101 layout safe (matches `event.code`), ignores modifier combinations,
 * and respects nested interactive controls (`<button>`, `<a>`, `<input>`) for
 * `Space` / `Enter` so native button activation never double-triggers row logging.
 */
export function resolveNowRowKeyIntent(
  event: MinimalKeyEventLike,
  options: {
    hasFocusedRow: boolean;
    isTargetInsideActionRow: boolean;
    isTargetNestedInteractive: boolean;
    isTargetMenuOrListWidget?: boolean;
  },
): NowRowKeyIntent | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return null;
  }

  if (options.isTargetMenuOrListWidget) {
    return null;
  }

  if (event.code === 'ArrowDown') {
    return options.isTargetInsideActionRow
      ? { kind: 'move', delta: 1 }
      : { kind: 'move_entry', delta: 1 };
  }
  if (event.code === 'ArrowUp') {
    return options.isTargetInsideActionRow
      ? { kind: 'move', delta: -1 }
      : { kind: 'move_entry', delta: -1 };
  }

  if (!options.isTargetInsideActionRow || !options.hasFocusedRow) return null;

  if (event.code === 'Space') {
    if (options.isTargetNestedInteractive) return null;
    return { kind: 'toggle_done' };
  }
  if (event.code === 'Enter' || event.code === 'NumpadEnter') {
    if (options.isTargetNestedInteractive) return null;
    return { kind: 'open_editor' };
  }
  if (event.code === 'Digit1' || event.code === 'Numpad1') {
    return { kind: 'toggle_done' };
  }
  if (event.code === 'Digit2' || event.code === 'Numpad2') {
    return { kind: 'toggle_missed' };
  }
  if (event.code === 'Digit3' || event.code === 'Numpad3') {
    return { kind: 'toggle_qadaa' };
  }
  if (event.code === 'Digit4' || event.code === 'Numpad4') {
    return { kind: 'open_percent_editor' };
  }
  if (event.code === 'KeyX') {
    return { kind: 'toggle_disabled' };
  }
  return null;
}

export function computeNextRovingIndex(
  currentIndex: number,
  total: number,
  delta: -1 | 1,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return delta === 1 ? 0 : total - 1;
  }
  return Math.max(0, Math.min(total - 1, currentIndex + delta));
}

function isEditableOrModalActive(target: EventTarget | null): boolean {
  if (
    typeof document !== 'undefined' &&
    document.querySelector(
      'dialog[open], [role="dialog"], [role="alertdialog"], #sync-popover-panel, .bell-popover, [data-popover-open="true"]',
    ) !== null
  ) {
    return true;
  }
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return (
    el.isContentEditable ||
    el.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""]',
    ) !== null
  );
}

function isNestedInteractiveControl(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return el.closest('button, a, input, textarea, select') !== null;
}

function isMenuOrListWidget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return (
    el.closest(
      '[role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"]',
    ) !== null
  );
}

interface UseNowKeyboardArgs {
  surfaceRef: React.RefObject<HTMLDivElement | null>;
  selectedDate: string;
  selectedPeriodId: string | null;
  fullDayMode: boolean;
  nowRemainingOnly: boolean;
  wrapUpRemainingOnly: boolean;
  isMultiLiveView: boolean;
  isDailyWrapUpView: boolean;
  activePeriod: Period | null;
  liveOpenEntries: readonly LiveOpenEntry[];
  actions: readonly Action[];
  periods: Period[];
  periodsById: ReadonlyMap<string, Period>;
  targetVersions: TargetVersion[];
  targetVersionsById: ReadonlyMap<string, TargetVersion>;
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  settings: AppSettings | null;
  nowMs: number;
  renamingTarget: RenamingTarget | null;
  entityMenu: EntityMenuState | null;
  shouldHoldRecentlyLogged: boolean;
  onMarkRecentlyLoggedHold: (actionId: string) => void;
  onToggleDone: (action: Action) => Promise<void>;
  onToggleMissed: (action: Action) => Promise<void>;
  logCellTap: MohasbaContextValue['logCellTap'];
  onBulkMosque: (periodId: string) => Promise<void>;
  onBulkPeriod: (
    periodId: string,
    side?: Period['side'],
    includeBoundActions?: boolean,
  ) => Promise<void>;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

export function useNowKeyboard({
  surfaceRef,
  selectedDate,
  selectedPeriodId,
  fullDayMode,
  nowRemainingOnly,
  wrapUpRemainingOnly,
  isMultiLiveView,
  isDailyWrapUpView,
  activePeriod,
  liveOpenEntries,
  actions,
  periods,
  periodsById,
  targetVersions,
  targetVersionsById,
  logsByKey,
  settings,
  nowMs,
  renamingTarget,
  entityMenu,
  shouldHoldRecentlyLogged,
  onMarkRecentlyLoggedHold,
  onToggleDone,
  onToggleMissed,
  logCellTap,
  onBulkMosque,
  onBulkPeriod,
  onOpenCellEditor,
  onActionFeedback,
}: UseNowKeyboardArgs) {
  const scopeKey = `${selectedDate}:${selectedPeriodId ?? ''}:${fullDayMode ? 1 : 0}:${nowRemainingOnly ? 1 : 0}:${wrapUpRemainingOnly ? 1 : 0}`;
  const [focusState, setFocusState] = useState<{
    scopeKey: string;
    actionId: string;
  } | null>(null);

  const focusedActionId =
    focusState !== null && focusState.scopeKey === scopeKey
      ? focusState.actionId
      : null;

  const setFocusedActionId = useCallback(
    (actionId: string | null) => {
      if (actionId === null) {
        setFocusState(null);
      } else {
        setFocusState({ scopeKey, actionId });
      }
    },
    [scopeKey],
  );

  const actionsById = useMemo(
    () => new Map(actions.map((a) => [a.id, a])),
    [actions],
  );

  // Clear stale roving focus whenever keyboard focus leaves the action rows
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFocusIn = (e: FocusEvent) => {
      const root = surfaceRef.current;
      if (!root) return;
      const target = e.target as HTMLElement | null;
      const insideRow =
        target &&
        root.contains(target) &&
        typeof target.closest === 'function' &&
        target.closest('.action-row[data-action-id]') !== null;
      if (!insideRow) {
        setFocusState(null);
      }
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [surfaceRef]);

  const queryVisibleRowElements = useCallback((): HTMLElement[] => {
    const root = surfaceRef.current;
    if (!root) return [];
    return Array.from(
      root.querySelectorAll<HTMLElement>('.action-row[data-action-id]'),
    );
  }, [surfaceRef]);

  const focusRowElement = useCallback(
    (el: HTMLElement | undefined) => {
      if (!el) return;
      const actionId = el.getAttribute('data-action-id');
      if (actionId) {
        setFocusedActionId(actionId);
      }
      el.focus({ preventScroll: true });
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    },
    [setFocusedActionId],
  );

  const handleToggleQadaa = useCallback(
    async (action: Action) => {
      if (!settings) return;
      if (!action.is_qadaa_eligible) {
        onOpenCellEditor({ action, logDate: selectedDate });
        return;
      }
      const windowCache: WindowLookupCache = new Map();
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
      if (info.state === 'DISABLED') {
        onOpenCellEditor({ action, logDate: selectedDate });
        return;
      }
      const isClearing = info.state === 'QADAA_DONE';
      if (!isClearing && shouldHoldRecentlyLogged) {
        onMarkRecentlyLoggedHold(action.id);
      }
      const isDefaultOff = resolveDisabledDaysForDate(
        action,
        selectedDate,
      ).includes(getIsoDayOfWeek(selectedDate));
      await logCellTap({
        action,
        logDate: selectedDate,
        availability_override: isDefaultOff ? 'ENABLED' : null,
        status: isClearing ? null : 'QADAA_DONE',
        percent_value: null,
        clientTargetVersionId: info.targetVersion?.id ?? null,
      });
      onActionFeedback(
        isClearing
          ? `تم مسح قضاء ${action.title}`
          : `تم تسجيل قضاء ${action.title}`,
      );
    },
    [
      logCellTap,
      logsByKey,
      nowMs,
      onActionFeedback,
      onMarkRecentlyLoggedHold,
      onOpenCellEditor,
      periods,
      periodsById,
      selectedDate,
      settings,
      shouldHoldRecentlyLogged,
      targetVersions,
      targetVersionsById,
    ],
  );

  const handleToggleDisabled = useCallback(
    async (action: Action) => {
      if (!settings) return;
      const windowCache: WindowLookupCache = new Map();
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
      const isDefaultOff = resolveDisabledDaysForDate(
        action,
        selectedDate,
      ).includes(getIsoDayOfWeek(selectedDate));
      const isCurrentlyDisabled = info.state === 'DISABLED';
      if (!isCurrentlyDisabled && shouldHoldRecentlyLogged) {
        onMarkRecentlyLoggedHold(action.id);
      }
      const nextOverride: 'ENABLED' | 'DISABLED' | null = isCurrentlyDisabled
        ? isDefaultOff
          ? 'ENABLED'
          : null
        : 'DISABLED';

      await logCellTap({
        action,
        logDate: selectedDate,
        availability_override: nextOverride,
        status: null,
        percent_value: null,
        clientTargetVersionId: info.targetVersion?.id ?? null,
      });
      onActionFeedback(
        isCurrentlyDisabled
          ? `تم تفعيل ${action.title} اليوم`
          : `تم تعطيل ${action.title} اليوم`,
      );
    },
    [
      logCellTap,
      logsByKey,
      nowMs,
      onActionFeedback,
      onMarkRecentlyLoggedHold,
      periods,
      periodsById,
      selectedDate,
      settings,
      shouldHoldRecentlyLogged,
      targetVersions,
      targetVersionsById,
    ],
  );

  const resolveBulkTargetPeriod = useCallback((): Period | null => {
    if (isDailyWrapUpView) return null;
    if (focusedActionId && surfaceRef.current) {
      const focusedRowEl = surfaceRef.current.querySelector<HTMLElement>(
        `.action-row[data-action-id="${CSS.escape(focusedActionId)}"]`,
      );
      const panelEl = focusedRowEl?.closest<HTMLElement>('[data-panel-period-id]');
      const panelPeriodId = panelEl?.getAttribute('data-panel-period-id');
      if (panelPeriodId) {
        const panelPeriod = periodsById.get(panelPeriodId) ?? null;
        if (panelPeriod && (fullDayMode || isMultiLiveView)) {
          return panelPeriod;
        }
      }
    }
    if (isMultiLiveView) {
      return liveOpenEntries[0]?.period ?? null;
    }
    return activePeriod;
  }, [
    activePeriod,
    focusedActionId,
    fullDayMode,
    isDailyWrapUpView,
    isMultiLiveView,
    liveOpenEntries,
    periodsById,
    surfaceRef,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onBulkMosqueShortcut = () => {
      if (renamingTarget !== null || entityMenu !== null) return;
      const targetPeriod = resolveBulkTargetPeriod();
      if (!targetPeriod || targetPeriod.side !== 'TIME_BOUND') {
        onActionFeedback('اختصار «تم في المسجد» متاح داخل الفترات الموقوتة فقط.');
        return;
      }
      void onBulkMosque(targetPeriod.id);
    };

    const onBulkPeriodShortcut = () => {
      if (renamingTarget !== null || entityMenu !== null) return;
      const targetPeriod = resolveBulkTargetPeriod();
      if (!targetPeriod) return;
      void onBulkPeriod(targetPeriod.id, targetPeriod.side, !fullDayMode);
    };

    const tryFocusFirstUnloggedNow = (): boolean => {
      const rows = queryVisibleRowElements();
      if (rows.length === 0) return false;
      const firstUnlogged =
        rows.find((row) => row.getAttribute('data-unlogged') === 'true') ??
        rows[0];
      focusRowElement(firstUnlogged);
      clearPendingNowFocusRequest();
      return true;
    };

    const scheduleFocusFirstUnlogged = () => {
      requestAnimationFrame(() => {
        if (tryFocusFirstUnloggedNow()) {
          // If OS window focus is still settling right after hotkey wake, re-assert once on `focus`
          if (typeof document !== 'undefined' && !document.hasFocus()) {
            const onWinFocus = () => {
              window.removeEventListener('focus', onWinFocus);
              requestAnimationFrame(() => {
                tryFocusFirstUnloggedNow();
              });
            };
            window.addEventListener('focus', onWinFocus, { once: true });
          }
        }
      });
    };

    const onFocusFirstUnlogged = () => {
      scheduleFocusFirstUnlogged();
    };

    // Consume pending focus request if `NowView` mounted right after `open_now` / Compact entry
    if (hasPendingNowFocusRequest()) {
      scheduleFocusFirstUnlogged();
    }

    window.addEventListener('mohasba:now-bulk-mosque', onBulkMosqueShortcut);
    window.addEventListener('mohasba:now-bulk-period', onBulkPeriodShortcut);
    window.addEventListener(
      'mohasba:now-focus-first-unlogged',
      onFocusFirstUnlogged,
    );
    return () => {
      window.removeEventListener(
        'mohasba:now-bulk-mosque',
        onBulkMosqueShortcut,
      );
      window.removeEventListener(
        'mohasba:now-bulk-period',
        onBulkPeriodShortcut,
      );
      window.removeEventListener(
        'mohasba:now-focus-first-unlogged',
        onFocusFirstUnlogged,
      );
    };
  }, [
    actions.length,
    entityMenu,
    focusRowElement,
    fullDayMode,
    onActionFeedback,
    onBulkMosque,
    onBulkPeriod,
    queryVisibleRowElements,
    renamingTarget,
    resolveBulkTargetPeriod,
    scopeKey,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (renamingTarget !== null || entityMenu !== null) return;
      if (isEditableOrModalActive(e.target)) return;

      const rows = queryVisibleRowElements();
      if (rows.length === 0) return;

      const currentIndex = focusedActionId
        ? rows.findIndex(
            (row) => row.getAttribute('data-action-id') === focusedActionId,
          )
        : -1;

      const targetEl = e.target as HTMLElement | null;
      const targetRow =
        targetEl &&
        surfaceRef.current &&
        surfaceRef.current.contains(targetEl) &&
        typeof targetEl.closest === 'function'
          ? targetEl.closest<HTMLElement>('.action-row[data-action-id]')
          : null;
      const targetRowActionId = targetRow?.getAttribute('data-action-id') ?? null;
      const effectiveIndex = targetRowActionId
        ? rows.findIndex(
            (row) => row.getAttribute('data-action-id') === targetRowActionId,
          )
        : currentIndex;

      const intent = resolveNowRowKeyIntent(e, {
        hasFocusedRow: effectiveIndex >= 0,
        isTargetInsideActionRow: targetRow !== null,
        isTargetNestedInteractive: isNestedInteractiveControl(e.target),
        isTargetMenuOrListWidget: isMenuOrListWidget(e.target),
      });
      if (!intent) return;

      if (intent.kind === 'move_entry') {
        e.preventDefault();
        const entryRow =
          intent.delta === 1
            ? (rows.find((row) => row.getAttribute('data-unlogged') === 'true') ??
              rows[0])
            : rows[rows.length - 1];
        focusRowElement(entryRow);
        return;
      }

      if (intent.kind === 'move') {
        e.preventDefault();
        const nextIdx = computeNextRovingIndex(
          effectiveIndex,
          rows.length,
          intent.delta,
        );
        focusRowElement(rows[nextIdx]);
        return;
      }

      const activeRowEl = rows[effectiveIndex];
      const actionId = activeRowEl?.getAttribute('data-action-id');
      if (!actionId) return;
      const action = actionsById.get(actionId);
      if (!action) return;

      e.preventDefault();
      switch (intent.kind) {
        case 'toggle_done':
          void onToggleDone(action);
          break;
        case 'toggle_missed':
          void onToggleMissed(action);
          break;
        case 'toggle_qadaa':
          void handleToggleQadaa(action);
          break;
        case 'open_percent_editor':
        case 'open_editor':
          onOpenCellEditor({ action, logDate: selectedDate });
          break;
        case 'toggle_disabled':
          void handleToggleDisabled(action);
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    actionsById,
    entityMenu,
    focusRowElement,
    focusedActionId,
    handleToggleDisabled,
    handleToggleQadaa,
    onOpenCellEditor,
    onToggleDone,
    onToggleMissed,
    queryVisibleRowElements,
    renamingTarget,
    selectedDate,
    surfaceRef,
  ]);

  return {
    focusedActionId,
    setFocusedActionId,
  };
}
