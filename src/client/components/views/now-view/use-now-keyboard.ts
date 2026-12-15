'use client';

import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import {
  clearPendingNowFocusRequest,
  createNowFocusSettleController,
  hasPendingNowFocusRequest,
  requestNowFocusFirstUnlogged,
} from './now-focus-settle';
import {
  computeNextRovingIndex,
  isEditableOrModalActive,
  isMenuOrListWidget,
  isNestedInteractiveControl,
  resolveNowRowKeyIntent,
  type MinimalKeyEventLike,
  type NowRowKeyIntent,
} from './now-key-intents';

export {
  clearPendingNowFocusRequest,
  computeNextRovingIndex,
  hasPendingNowFocusRequest,
  requestNowFocusFirstUnlogged,
  resolveNowRowKeyIntent,
  type MinimalKeyEventLike,
  type NowRowKeyIntent,
};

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
  requestedResetSeqRef?: React.RefObject<number>;
  liveResetSeq?: number;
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
  requestedResetSeqRef,
  liveResetSeq = 0,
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

  const focusRowElementWithoutScroll = useCallback(
    (el: HTMLElement | undefined) => {
      if (!el) return;
      const actionId = el.getAttribute('data-action-id');
      if (actionId) {
        setFocusedActionId(actionId);
      }
      el.focus({ preventScroll: true });
    },
    [setFocusedActionId],
  );

  const focusRowElement = useCallback(
    (el: HTMLElement | undefined) => {
      if (!el) return;
      focusRowElementWithoutScroll(el);
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest' });
      }
    },
    [focusRowElementWithoutScroll],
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
    },
    [
      logCellTap,
      logsByKey,
      nowMs,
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
    },
    [
      logCellTap,
      logsByKey,
      nowMs,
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

    window.addEventListener('mohasba:now-bulk-mosque', onBulkMosqueShortcut);
    window.addEventListener('mohasba:now-bulk-period', onBulkPeriodShortcut);
    return () => {
      window.removeEventListener(
        'mohasba:now-bulk-mosque',
        onBulkMosqueShortcut,
      );
      window.removeEventListener(
        'mohasba:now-bulk-period',
        onBulkPeriodShortcut,
      );
    };
  }, [
    entityMenu,
    fullDayMode,
    onActionFeedback,
    onBulkMosque,
    onBulkPeriod,
    renamingTarget,
    resolveBulkTargetPeriod,
  ]);

  const settleControllerRef = useRef<ReturnType<
    typeof createNowFocusSettleController
  > | null>(null);
  const lastStartedTriggerSeqRef = useRef<number>(-1);
  const [focusTriggerSeq, setFocusTriggerSeq] = useState(0);

  useEffect(() => {
    return () => {
      settleControllerRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    const onFocusFirstUnlogged = () => {
      setFocusTriggerSeq((prev) => prev + 1);
    };
    window.addEventListener(
      'mohasba:now-focus-first-unlogged',
      onFocusFirstUnlogged,
    );
    return () => {
      window.removeEventListener(
        'mohasba:now-focus-first-unlogged',
        onFocusFirstUnlogged,
      );
    };
  }, []);

  useEffect(() => {
    if (
      requestedResetSeqRef !== undefined &&
      liveResetSeq < requestedResetSeqRef.current
    ) {
      return;
    }
    if (!hasPendingNowFocusRequest()) return;

    if (!settleControllerRef.current) {
      settleControllerRef.current = createNowFocusSettleController();
    }
    const controller = settleControllerRef.current;
    if (
      controller.isActive() &&
      lastStartedTriggerSeqRef.current === focusTriggerSeq
    ) {
      return;
    }
    lastStartedTriggerSeqRef.current = focusTriggerSeq;
    controller.start({
      queryVisibleRowElements,
      focusRowElementWithoutScroll,
    });
  }, [
    actions.length,
    focusRowElementWithoutScroll,
    focusTriggerSeq,
    fullDayMode,
    isDailyWrapUpView,
    isMultiLiveView,
    liveOpenEntries.length,
    liveResetSeq,
    nowRemainingOnly,
    queryVisibleRowElements,
    requestedResetSeqRef,
    selectedDate,
    selectedPeriodId,
    wrapUpRemainingOnly,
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
