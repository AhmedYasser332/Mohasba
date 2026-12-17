'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AR_STRINGS,
  countExcludedPercentageInPeriod,
  DAILY_WRAPUP_TAB_ID,
  getIsoDayOfWeek,
  isActionActiveOnDate,
  resolveDisabledDaysForDate,
  type Action,
  type Period,
  type ResolvedPeriodWindow,
  type WindowLookupCache,
} from '@/domain';
import { useMohasba, useMohasbaClock } from '../../store/mohasba-provider';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../utils/arabic-plural';
import { usePersistedBoolean } from '../../utils/disclosure-storage';
import { resolveCellDisplay } from '../cell-display';
import {
  EntityContextMenu,
  QuickActionCreateDialog,
  QuickActionEditDialog,
  QuickPeriodEditDialog,
} from '../quick-edit-dialogs';
import { NowActionRow } from './now-view/now-action-row';
import { NowDailyWrapUpPanel } from './now-view/now-daily-wrapup-panel';
import { NowPeriodPanel } from './now-view/now-period-panel';
import { NowViewHeader } from './now-view/now-view-header';
import type { NowViewProps } from './now-view/now-view-types';
import { consumeNowLiveReset } from './now-view/now-focus-settle';
import { useNowEntityActions } from './now-view/use-now-entity-actions';
import { useNowKeyboard } from './now-view/use-now-keyboard';
import { useNowNavigation } from './now-view/use-now-navigation';
import { useNowViewModel } from './now-view/use-now-view-model';

export function NowView({
  selectedDate,
  onSelectDate,
  selectedPeriodId,
  onSelectPeriodId,
  onSelectDateAndPeriod,
  onResetToToday,
  onNavigateToCatchUp,
  onNavigateToSettings,
  onOpenCellEditor,
  onActionFeedback,
  isCompactNow = false,
}: NowViewProps) {
  const {
    settings,
    periods,
    actions,
    targetVersions,
    logsByKey,
    isOnline,
    todayIslamicDate,
    adaptingActionIds,
    logCellTap,
    logBulkMosqueDone,
    logBulkPeriodDone,
    updateAction,
    updatePeriod,
  } = useMohasba();
  const { nowMs, activeWindowResolution, catchUp48hItems } = useMohasbaClock();

  const [fullDayMode, setFullDayMode] = usePersistedBoolean(
    'mohasba.ui.now-full-day-mode',
    false,
  );
  const [bulkBusyKey, setBulkBusyKey] = useState<string | null>(null);
  const [wrapUpRemainingOnly, setWrapUpRemainingOnly] = useState(true);
  const [nowRemainingOnly, setNowRemainingOnly] = useState(false);
  const [recentlyLoggedActionIds, setRecentlyLoggedActionIds] = useState<
    Record<string, boolean>
  >({});
  const recentHoldTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const prevSelectedPeriodIdRef = useRef<string | null>(null);
  const nowSurfaceRef = useRef<HTMLDivElement | null>(null);
  const requestedResetSeqRef = useRef(0);
  const pendingMountResetRef = useRef(false);
  const [liveResetSeq, setLiveResetSeq] = useState(0);

  useEffect(() => {
    const timers = recentHoldTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const markRecentlyLoggedHold = useCallback((actionId: string) => {
    const timers = recentHoldTimersRef.current;
    const prevTimer = timers.get(actionId);
    if (prevTimer) clearTimeout(prevTimer);
    setRecentlyLoggedActionIds((prev) =>
      prev[actionId] ? prev : { ...prev, [actionId]: true },
    );
    const timer = setTimeout(() => {
      timers.delete(actionId);
      setRecentlyLoggedActionIds((prev) => {
        if (!prev[actionId]) return prev;
        const next = { ...prev };
        delete next[actionId];
        return next;
      });
    }, 1200);
    timers.set(actionId, timer);
  }, []);

  useEffect(() => {
    const onToggleMode = () => setFullDayMode((prev) => !prev);
    window.addEventListener('mohasba:toggle-now-mode', onToggleMode);
    return () => {
      window.removeEventListener('mohasba:toggle-now-mode', onToggleMode);
    };
  }, [setFullDayMode]);

  // One-shot Android widget percentage deep-link: `/?view=now&actionId=<uuid>&openPercent=1`
  const primaryWindow = activeWindowResolution?.primaryWindow ?? null;
  const openPercentActionById = useCallback(
    (actionId: string) => {
      const targetAction = actions.find((a) => a.id === actionId);
      if (!targetAction) return false;
      const liveDate = primaryWindow?.islamicDate ?? todayIslamicDate;
      if (liveDate && liveDate !== selectedDate) {
        onSelectDate(liveDate);
      }
      const parentPeriod = periods.find((p) => p.id === targetAction.period_id);
      if (parentPeriod?.side === 'TIME_BOUND') {
        onSelectPeriodId(parentPeriod.id);
      } else if (primaryWindow?.periodId) {
        onSelectPeriodId(primaryWindow.periodId);
      }
      onOpenCellEditor({ action: targetAction, logDate: liveDate || selectedDate });
      return true;
    },
    [
      actions,
      onOpenCellEditor,
      onSelectDate,
      onSelectPeriodId,
      periods,
      primaryWindow,
      selectedDate,
      todayIslamicDate,
    ],
  );

  useEffect(() => {
    if (typeof window === 'undefined' || actions.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const actionId = params.get('actionId')?.trim();
    const openPercent = params.get('openPercent') === '1';
    if (!actionId || !openPercent) return;
    if (openPercentActionById(actionId)) {
      params.delete('actionId');
      params.delete('openPercent');
      const qs = params.toString();
      window.history.replaceState(null, '', qs ? `?${qs}` : '/');
    }
  }, [actions.length, openPercentActionById]);

  useEffect(() => {
    const onOpenActionPercent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ actionId?: string }>).detail;
      if (detail?.actionId) {
        openPercentActionById(detail.actionId);
      }
    };
    window.addEventListener('mohasba:open-action-percent', onOpenActionPercent);
    return () => {
      window.removeEventListener(
        'mohasba:open-action-percent',
        onOpenActionPercent,
      );
    };
  }, [openPercentActionById]);

  useEffect(() => {
    if (
      prevSelectedPeriodIdRef.current !== DAILY_WRAPUP_TAB_ID &&
      selectedPeriodId === DAILY_WRAPUP_TAB_ID &&
      fullDayMode
    ) {
      setFullDayMode(false);
    }
    prevSelectedPeriodIdRef.current = selectedPeriodId;
  }, [fullDayMode, selectedPeriodId, setFullDayMode]);

  const {
    periodsById,
    targetVersionsById,
    activeTimePeriods,
    activeDailyGroups,
    dailyWrapUp,
    liveOpenEntries,
    hasMultiLiveTab,
    isMultiLiveView,
    isDailyWrapUpView,
    activePeriod,
    weekDates,
    dayWindowsByPeriodId,
    openLivePeriodIds,
    effectiveBoundPeriodByActionId,
    orderedTabIds,
    isStaleDate,
  } = useNowViewModel({
    settings,
    periods,
    actions,
    targetVersions,
    logsByKey,
    nowMs,
    activeWindowResolution,
    todayIslamicDate,
    selectedDate,
    selectedPeriodId,
    fullDayMode,
  });

  const entityActions = useNowEntityActions({
    actions,
    periods,
    selectedDate,
    todayIslamicDate,
    isOnline,
    isMultiLiveView,
    activePeriodId: activePeriod?.id ?? null,
    liveOpenEntries,
    onSelectPeriodId,
    onNavigateToSettings,
    onOpenCellEditor,
    onActionFeedback,
    updateAction,
    updatePeriod,
  });

  const nav = useNowNavigation({
    selectedDate,
    selectedPeriodId,
    todayIslamicDate,
    isStaleDate,
    fullDayMode,
    isMultiLiveView,
    isDailyWrapUpView,
    hasMultiLiveTab,
    activePeriodId: activePeriod?.id ?? null,
    activeTimePeriodsCount: activeTimePeriods.length,
    activeDailyGroupsCount: activeDailyGroups.length,
    periods,
    orderedTabIds,
    liveOpenEntries,
    renamingTarget: entityActions.renamingTarget,
    entityMenu: entityActions.entityMenu,
    onSelectDate,
    onSelectPeriodId,
    onSelectDateAndPeriod,
    onResetToToday,
  });

  useEffect(() => {
    const applyLiveReset = () => {
      consumeNowLiveReset();
      pendingMountResetRef.current = false;
      requestedResetSeqRef.current += 1;
      const nextSeq = requestedResetSeqRef.current;
      setFullDayMode(false);
      onResetToToday();
      setLiveResetSeq(nextSeq);
    };

    let rafId: number | null = null;
    if (pendingMountResetRef.current || consumeNowLiveReset()) {
      pendingMountResetRef.current = true;
      requestedResetSeqRef.current += 1;
      const targetSeq = requestedResetSeqRef.current;
      const schedule =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame
          : (cb: () => void) => window.setTimeout(cb, 0);
      rafId = schedule(() => {
        rafId = null;
        pendingMountResetRef.current = false;
        setFullDayMode(false);
        onResetToToday();
        setLiveResetSeq(targetSeq);
      });
    }

    window.addEventListener('mohasba:now-reset-live', applyLiveReset);
    return () => {
      if (rafId !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        } else {
          clearTimeout(rafId);
        }
      }
      window.removeEventListener('mohasba:now-reset-live', applyLiveReset);
    };
  }, [onResetToToday, setFullDayMode]);

  const handleToggleDone = useCallback(
    async (action: Action) => {
      if (!settings) return;
      const cache: WindowLookupCache = new Map();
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
        windowCache: cache,
      });
      if (info.state === 'QADAA_DONE' || info.state === 'DISABLED') {
        onOpenCellEditor({ action, logDate: selectedDate });
        return;
      }
      const isClearing = info.state === 'DONE';
      if (!isClearing && (wrapUpRemainingOnly || nowRemainingOnly)) {
        markRecentlyLoggedHold(action.id);
      }
      const isDefaultOff = resolveDisabledDaysForDate(
        action,
        selectedDate,
      ).includes(getIsoDayOfWeek(selectedDate));
      await logCellTap({
        action,
        logDate: selectedDate,
        availability_override: isDefaultOff ? 'ENABLED' : null,
        status: isClearing ? null : 'DONE',
        percent_value: null,
        clientTargetVersionId: info.targetVersion?.id ?? null,
      });
    },
    [
      logCellTap,
      logsByKey,
      markRecentlyLoggedHold,
      nowMs,
      nowRemainingOnly,
      onOpenCellEditor,
      periods,
      periodsById,
      selectedDate,
      settings,
      targetVersions,
      targetVersionsById,
      wrapUpRemainingOnly,
    ],
  );

  const handleToggleMissed = useCallback(
    async (action: Action) => {
      if (!settings) return;
      const cache: WindowLookupCache = new Map();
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
        windowCache: cache,
      });
      if (info.state === 'QADAA_DONE' || info.state === 'DISABLED') {
        onOpenCellEditor({ action, logDate: selectedDate });
        return;
      }
      const isClearing = info.state === 'MISSED';
      if (!isClearing && (wrapUpRemainingOnly || nowRemainingOnly)) {
        markRecentlyLoggedHold(action.id);
      }
      const isDefaultOff = resolveDisabledDaysForDate(
        action,
        selectedDate,
      ).includes(getIsoDayOfWeek(selectedDate));
      await logCellTap({
        action,
        logDate: selectedDate,
        availability_override: isDefaultOff ? 'ENABLED' : null,
        status: isClearing ? null : 'MISSED',
        percent_value: null,
        clientTargetVersionId: info.targetVersion?.id ?? null,
      });
    },
    [
      logCellTap,
      logsByKey,
      markRecentlyLoggedHold,
      nowMs,
      nowRemainingOnly,
      onOpenCellEditor,
      periods,
      periodsById,
      selectedDate,
      settings,
      targetVersions,
      targetVersionsById,
      wrapUpRemainingOnly,
    ],
  );

  const handleBulkMosque = useCallback(
    async (periodId: string) => {
      const key = `mosque:${periodId}`;
      if (bulkBusyKey !== null) return;
      setBulkBusyKey(key);
      try {
        const res = await logBulkMosqueDone(periodId, selectedDate);
        if (res.items.length > 0) {
          onActionFeedback(
            `تم تسجيل ${formatArabicCount(res.items.length, ARABIC_NOUN_FORMS.action)} في المسجد`,
          );
        }
      } finally {
        setBulkBusyKey(null);
      }
    },
    [bulkBusyKey, logBulkMosqueDone, onActionFeedback, selectedDate],
  );

  const handleBulkPeriod = useCallback(
    async (
      periodId: string,
      side: Period['side'] = 'TIME_BOUND',
      includeBoundActions = true,
    ) => {
      const key = `period:${periodId}`;
      if (bulkBusyKey !== null) return;
      const excludedPct = settings?.exclude_percentage_from_bulk_done
        ? side === 'TIME_BOUND'
          ? countExcludedPercentageInPeriod({
              periodId,
              logDate: selectedDate,
              actions,
              periods,
              logsByKey,
              includeBoundActions,
              effectiveBoundPeriodByActionId,
              excludeMultiBoundFromBulkDone:
                settings.exclude_multi_bound_from_bulk_done ?? false,
              windowLookup: dayWindowsByPeriodId,
            })
          : countExcludedPercentageInPeriod({
              periodId,
              logDate: selectedDate,
              actions,
              periods,
              logsByKey,
            })
        : 0;
      setBulkBusyKey(key);
      try {
        const res =
          side === 'TIME_BOUND'
            ? await logBulkPeriodDone(periodId, selectedDate, {
                includeBoundActions,
                effectiveBoundPeriodByActionId,
                windowLookup: dayWindowsByPeriodId,
              })
            : await logBulkPeriodDone(periodId, selectedDate);
        if (res.items.length > 0) {
          const countLabel = formatArabicCount(
            res.items.length,
            ARABIC_NOUN_FORMS.action,
          );
          const excludedSuffix = excludedPct > 0 ? ' — عدا النسب' : '';
          onActionFeedback(
            side === 'TIME_BOUND'
              ? `تم تسجيل الفترة بالكامل (${countLabel}${excludedSuffix})`
              : `تم تسجيل المجموعة بالكامل (${countLabel}${excludedSuffix})`,
          );
        } else if (excludedPct > 0) {
          onActionFeedback('المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات');
        }
      } finally {
        setBulkBusyKey(null);
      }
    },
    [
      actions,
      bulkBusyKey,
      dayWindowsByPeriodId,
      effectiveBoundPeriodByActionId,
      logBulkPeriodDone,
      logsByKey,
      onActionFeedback,
      periods,
      selectedDate,
      settings?.exclude_multi_bound_from_bulk_done,
      settings?.exclude_percentage_from_bulk_done,
    ],
  );

  const kbd = useNowKeyboard({
    surfaceRef: nowSurfaceRef,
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
    renamingTarget: entityActions.renamingTarget,
    entityMenu: entityActions.entityMenu,
    shouldHoldRecentlyLogged: wrapUpRemainingOnly || nowRemainingOnly,
    onMarkRecentlyLoggedHold: markRecentlyLoggedHold,
    onToggleDone: handleToggleDone,
    onToggleMissed: handleToggleMissed,
    logCellTap,
    onBulkMosque: handleBulkMosque,
    onBulkPeriod: handleBulkPeriod,
    onOpenCellEditor,
    onActionFeedback,
    requestedResetSeqRef,
    liveResetSeq,
  });

  if (!settings) {
    return null;
  }

  const windowCache: WindowLookupCache = new Map();

  const renderActionRow = (
    action: Action,
    options?: { isFirstInPanel?: boolean },
  ) => (
    <NowActionRow
      action={action}
      selectedDate={selectedDate}
      weekDates={weekDates}
      logsByKey={logsByKey}
      periodsById={periodsById}
      periods={periods}
      targetVersions={targetVersions}
      targetVersionsById={targetVersionsById}
      settings={settings}
      nowMs={nowMs}
      windowCache={windowCache}
      adaptingActionIds={adaptingActionIds}
      isRecentlyHeld={Boolean(recentlyLoggedActionIds[action.id])}
      renamingTarget={entityActions.renamingTarget}
      renameInputRef={entityActions.renameInputRef}
      renameDraft={entityActions.renameDraft}
      renameSaving={entityActions.renameSaving}
      onRenameDraftChange={entityActions.setRenameDraft}
      onCommitRename={() => {
        void entityActions.commitRename();
      }}
      onCancelRename={entityActions.cancelRename}
      onStartRename={entityActions.startRename}
      onOpenActionContextMenu={entityActions.openActionContextMenu}
      onOpenActionContextMenuAt={entityActions.openActionContextMenuAt}
      onToggleDone={(act) => {
        void handleToggleDone(act);
      }}
      onToggleMissed={(act) => {
        void handleToggleMissed(act);
      }}
      onOpenCellEditor={onOpenCellEditor}
      isKeyboardFocused={kbd.focusedActionId === action.id}
      isTabStop={kbd.focusedActionId === null && Boolean(options?.isFirstInPanel)}
      onRowFocus={kbd.setFocusedActionId}
    />
  );

  const renderPeriodPanel = (
    period: Period,
    windowOverride?: ResolvedPeriodWindow | null,
    options?: { isFullDayItem?: boolean },
  ) => (
    <NowPeriodPanel
      key={period.id}
      period={period}
      windowOverride={windowOverride}
      isFullDayItem={options?.isFullDayItem}
      selectedDate={selectedDate}
      todayIslamicDate={todayIslamicDate}
      actions={actions}
      periods={periods}
      periodsById={periodsById}
      targetVersions={targetVersions}
      targetVersionsById={targetVersionsById}
      logsByKey={logsByKey}
      settings={settings}
      nowMs={nowMs}
      windowCache={windowCache}
      dayWindowsByPeriodId={dayWindowsByPeriodId}
      openLivePeriodIds={openLivePeriodIds}
      effectiveBoundPeriodByActionId={effectiveBoundPeriodByActionId}
      nowRemainingOnly={nowRemainingOnly}
      recentlyLoggedActionIds={recentlyLoggedActionIds}
      bulkBusyKey={bulkBusyKey}
      renamingTarget={entityActions.renamingTarget}
      renameInputRef={entityActions.renameInputRef}
      renameDraft={entityActions.renameDraft}
      renameSaving={entityActions.renameSaving}
      onRenameDraftChange={entityActions.setRenameDraft}
      onCommitRename={() => {
        void entityActions.commitRename();
      }}
      onCancelRename={entityActions.cancelRename}
      onStartRename={entityActions.startRename}
      onOpenPeriodContextMenu={entityActions.openPeriodContextMenu}
      onOpenPeriodContextMenuAt={entityActions.openPeriodContextMenuAt}
      onRegisterFullDayPanelRef={nav.registerFullDayPanelRef}
      onBulkMosque={(periodId) => {
        void handleBulkMosque(periodId);
      }}
      onBulkPeriod={(periodId, side, includeBound) => {
        void handleBulkPeriod(periodId, side, includeBound);
      }}
      renderActionRow={renderActionRow}
    />
  );

  const primaryLivePeriodId =
    activeWindowResolution?.primaryWindow?.periodId ?? null;
  const isAwayFromLivePeriod =
    !isStaleDate &&
    !fullDayMode &&
    ((hasMultiLiveTab && selectedPeriodId !== null) ||
      (!hasMultiLiveTab &&
        primaryLivePeriodId !== null &&
        (isDailyWrapUpView || activePeriod?.id !== primaryLivePeriodId)));
  const isAwayFromLiveNow = isStaleDate || isAwayFromLivePeriod;
  const showReturnToLiveBtn =
    Boolean(todayIslamicDate) &&
    (isAwayFromLiveNow || (fullDayMode && liveOpenEntries.length > 0));

  const lastTimePeriod =
    activeTimePeriods.length > 0
      ? activeTimePeriods[activeTimePeriods.length - 1]!
      : null;
  const isViewingLastTimePeriod =
    !fullDayMode &&
    !isMultiLiveView &&
    !isDailyWrapUpView &&
    lastTimePeriod !== null &&
    activePeriod?.id === lastTimePeriod.id;
  const isLastTimePeriodAllLogged = (() => {
    if (!isViewingLastTimePeriod || !lastTimePeriod) return false;
    const periodActions = actions.filter(
      (a) =>
        a.period_id === lastTimePeriod.id &&
        isActionActiveOnDate(a, selectedDate),
    );
    if (periodActions.length === 0) return false;
    return periodActions.every((act) => {
      const display = resolveCellDisplay({
        action: act,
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
      return (
        display.state !== 'PENDING' && display.state !== 'UNLOGGED_EXPIRED'
      );
    });
  })();

  const handleOpenDailyWrapUp = (remainingOnly?: boolean) => {
    if (remainingOnly !== undefined) {
      setWrapUpRemainingOnly(remainingOnly);
    }
    setFullDayMode(false);
    onSelectPeriodId(DAILY_WRAPUP_TAB_ID);
  };

  return (
    <>
      <NowViewHeader
        selectedDate={selectedDate}
        selectedPeriodId={selectedPeriodId}
        todayIslamicDate={todayIslamicDate}
        settings={settings}
        weekDates={weekDates}
        isStaleDate={isStaleDate}
        catchUpCount={catchUp48hItems.length}
        fullDayMode={fullDayMode}
        onSetFullDayMode={setFullDayMode}
        dailyWrapUpTotalCount={dailyWrapUp.totalCount}
        dailyWrapUpRemainingCount={dailyWrapUp.remainingCount}
        isDailyWrapUpView={isDailyWrapUpView}
        isMultiLiveView={isMultiLiveView}
        hasMultiLiveTab={hasMultiLiveTab}
        liveOpenEntries={liveOpenEntries}
        nowRemainingOnly={nowRemainingOnly}
        onToggleNowRemainingOnly={() => setNowRemainingOnly((prev) => !prev)}
        showReturnToLiveBtn={showReturnToLiveBtn}
        isAwayFromLiveNow={isAwayFromLiveNow}
        onReturnToLiveNow={nav.handleReturnToLiveNow}
        onOpenDailyWrapUp={handleOpenDailyWrapUp}
        onSelectDate={onSelectDate}
        onSelectPeriodId={onSelectPeriodId}
        onNavigateToCatchUp={onNavigateToCatchUp}
        activeTimePeriods={activeTimePeriods}
        activeDailyGroups={activeDailyGroups}
        activePeriodId={activePeriod?.id ?? null}
        openLivePeriodIds={openLivePeriodIds}
        dayWindowsByPeriodId={dayWindowsByPeriodId}
        periodStripRef={nav.periodStripRef}
        stripFade={nav.stripFade}
        onStripScroll={nav.updateStripFade}
        onScrollToFullDayPeriod={nav.scrollToFullDayPeriod}
        onOpenPeriodContextMenu={entityActions.openPeriodContextMenu}
        isCompactNow={isCompactNow}
        compactResetToken={liveResetSeq}
      />

      <div
        ref={nowSurfaceRef}
        className={`now-swipe-surface ${
          nav.swipeFeedback ? `is-swipe-${nav.swipeFeedback.dir}` : ''
        }`}
        data-testid="now-swipe-surface"
        onTouchStart={nav.handleTouchStart}
        onTouchMove={nav.handleTouchMove}
        onTouchEnd={nav.handleTouchEnd}
        onTouchCancel={nav.handleTouchCancel}
      >
        {fullDayMode ? (
          <div className="now-fullday-stack" data-testid="now-fullday-stack">
            {activeTimePeriods.length === 0 && activeDailyGroups.length === 0 ? (
              <section className="panel">
                <div className="empty-state" data-testid="now-blank-slate">
                  <span>
                    جدولك فارغ حالياً — ابدأ بإضافة أول فترة أو استيراد قالب
                    جاهز.
                  </span>
                  {onNavigateToSettings && (
                    <div className="flex flex-wrap justify-center gap-2 mt-3">
                      <button
                        type="button"
                        className="btn btn-live"
                        onClick={() => onNavigateToSettings('periods')}
                      >
                        إضافة أول فترة
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => onNavigateToSettings('backup')}
                      >
                        استيراد قالب جاهز
                      </button>
                    </div>
                  )}
                </div>
              </section>
            ) : (
              <>
                {activeTimePeriods.map((period) =>
                  renderPeriodPanel(period, undefined, { isFullDayItem: true }),
                )}
                {activeTimePeriods.length > 0 &&
                  activeDailyGroups.length > 0 && (
                    <div className="now-fullday-divider" role="separator">
                      <span
                        className="now-concurrent-divider-rule"
                        aria-hidden="true"
                      />
                      <span className="now-fullday-divider-label">
                        أعمال يومية مرنة (غير مقيدة بوقت)
                      </span>
                      <span
                        className="now-concurrent-divider-rule"
                        aria-hidden="true"
                      />
                    </div>
                  )}
                {activeDailyGroups.map((group) =>
                  renderPeriodPanel(group, undefined, { isFullDayItem: true }),
                )}
              </>
            )}
          </div>
        ) : isDailyWrapUpView ? (
          <NowDailyWrapUpPanel
            dailyWrapUp={dailyWrapUp}
            wrapUpRemainingOnly={wrapUpRemainingOnly}
            onSetWrapUpRemainingOnly={setWrapUpRemainingOnly}
            recentlyLoggedActionIds={recentlyLoggedActionIds}
            selectedDate={selectedDate}
            actions={actions}
            periods={periods}
            logsByKey={logsByKey}
            excludePercentageFromBulkDone={
              settings.exclude_percentage_from_bulk_done ?? false
            }
            bulkBusyKey={bulkBusyKey}
            onBulkPeriod={(periodId, side, includeBound) => {
              void handleBulkPeriod(periodId, side, includeBound);
            }}
            renderActionRow={renderActionRow}
          />
        ) : isMultiLiveView ? (
          <div className="now-concurrent-stack">
            {liveOpenEntries.map((entry, idx) => (
              <React.Fragment key={entry.period.id}>
                {idx > 0 && (
                  <div
                    className="now-concurrent-divider"
                    data-testid="now-concurrent-divider"
                    role="separator"
                  >
                    <span
                      className="now-concurrent-divider-rule"
                      aria-hidden="true"
                    />
                    <span className="now-concurrent-divider-label">
                      <span className="live-indicator" aria-hidden="true" />
                      <span>فترة مفتوحة بالتوازي — {entry.period.title}</span>
                    </span>
                    <span
                      className="now-concurrent-divider-rule"
                      aria-hidden="true"
                    />
                  </div>
                )}
                {renderPeriodPanel(entry.period, entry.window)}
              </React.Fragment>
            ))}
            {lastTimePeriod &&
              openLivePeriodIds.has(lastTimePeriod.id) &&
              dailyWrapUp.remainingCount > 0 && (
                <div
                  className="now-wrapup-banner"
                  data-testid="now-eod-wrapup-banner"
                >
                  <span className="text-sm font-medium nums">
                    لا تنسَ ختام اليوم — متبقي {dailyWrapUp.remainingCount} من
                    أعمال اليوم المرنة
                  </span>
                  <button
                    type="button"
                    className="btn btn-live min-h-[44px]"
                    data-testid="now-eod-wrapup-cta"
                    onClick={() => handleOpenDailyWrapUp(true)}
                  >
                    إتمام أعمال اليوم الآن
                  </button>
                </div>
              )}
          </div>
        ) : activePeriod ? (
          <div className="flex flex-col gap-3">
            {renderPeriodPanel(activePeriod)}
            {isViewingLastTimePeriod && dailyWrapUp.remainingCount > 0 && (
              <div
                className="now-wrapup-banner"
                data-testid="now-eod-wrapup-banner"
              >
                <span className="text-sm font-medium nums">
                  {isLastTimePeriodAllLogged
                    ? `أتممت «${activePeriod.title}» — متبقي ${dailyWrapUp.remainingCount} من أعمال اليوم المرنة`
                    : `لا تنسَ ختام اليوم — متبقي ${dailyWrapUp.remainingCount} من أعمال اليوم المرنة`}
                </span>
                <button
                  type="button"
                  className="btn btn-live min-h-[44px]"
                  data-testid="now-eod-wrapup-cta"
                  onClick={() => handleOpenDailyWrapUp(true)}
                >
                  إتمام أعمال اليوم الآن
                </button>
              </div>
            )}
          </div>
        ) : (
          <section className="panel">
            <div className="empty-state" data-testid="now-blank-slate">
              <span>
                {periods.length === 0
                  ? 'جدولك فارغ حالياً — ابدأ بإضافة أول فترة أو استيراد قالب جاهز.'
                  : AR_STRINGS.street.activeWindowEmpty}
              </span>
              {periods.length === 0 && onNavigateToSettings && (
                <div className="flex flex-wrap justify-center gap-2 mt-3">
                  <button
                    type="button"
                    className="btn btn-live"
                    onClick={() => onNavigateToSettings('periods')}
                  >
                    إضافة أول فترة
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => onNavigateToSettings('backup')}
                  >
                    استيراد قالب جاهز
                  </button>
                </div>
              )}
            </div>
          </section>
        )}
      </div>

      <EntityContextMenu
        position={entityActions.entityMenu?.position ?? null}
        title={entityActions.entityMenu?.title}
        items={entityActions.entityMenu?.items ?? []}
        onClose={() => entityActions.setEntityMenu(null)}
      />

      <QuickActionEditDialog
        action={entityActions.editingAction}
        onClose={() => entityActions.setEditingActionId(null)}
      />

      <QuickPeriodEditDialog
        period={entityActions.editingPeriod}
        onClose={() => entityActions.setEditingPeriodId(null)}
      />

      <QuickActionCreateDialog
        period={entityActions.createActionPeriod}
        onClose={() => entityActions.setCreateActionPeriodId(null)}
        onCreated={(title) => onActionFeedback(`تمت إضافة العمل: ${title}`)}
      />
    </>
  );
}
