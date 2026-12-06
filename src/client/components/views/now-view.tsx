'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  DAILY_WRAPUP_TAB_ID,
  addDaysIso,
  computeHistorySafeArchiveDate,
  formatHijriDateAr,
  getActionBoundPeriodIds,
  getDailyGroupWrapUpSummary,
  getIsoDayOfWeek,
  getWeekDates,
  isActionArchivedOnDate,
  isPeriodArchivedOnDate,
  makeCellKey,
  parseIsoDateParts,
  planMosqueDone,
  planPeriodDone,
  resolveActionEffectiveBoundPeriodId,
  resolveDisabledDaysForDate,
  resolvePeriodWindowsForDay,
  type Action,
  type Period,
  type ResolvedPeriodWindow,
  type WindowLookupCache,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../utils/arabic-plural';
import { usePersistedBoolean } from '../../utils/disclosure-storage';
import {
  resolveNowSwipeNavigation,
  type SwipeDirection,
} from '../../utils/now-swipe';
import {
  formatArabicDateFull,
  formatHhmmInTz,
  getWeekDotClass,
  resolveCellDisplay,
} from '../cell-display';
import type { CellEditorTarget } from '../cell-editor-dialog';
import {
  EntityContextMenu,
  QuickActionCreateDialog,
  QuickActionEditDialog,
  QuickPeriodEditDialog,
  type EntityContextMenuItem,
} from '../quick-edit-dialogs';
import {
  IconCheck,
  IconCheckAll,
  IconChevronLeft,
  IconChevronRight,
  IconCross,
  IconEdit,
  IconExpiredAlert,
  IconMoreDots,
  IconMosque,
  IconQadaa,
} from '../icons';
import { PeriodCountdown } from '../period-countdown';
import { Tooltip } from '../tooltip';

interface NowViewProps {
  selectedDate: string;
  onSelectDate: (date: string) => void;
  selectedPeriodId: string | null;
  onSelectPeriodId: (periodId: string | null) => void;
  onSelectDateAndPeriod: (date: string, periodId: string | null) => void;
  onResetToToday: () => void;
  onNavigateToCatchUp: () => void;
  onNavigateToSettings?: (section: 'periods' | 'backup') => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

type RenamingTarget =
  | { kind: 'action'; id: string; originalTitle: string }
  | { kind: 'period'; id: string; originalTitle: string };

interface EntityMenuState {
  position: { x: number; y: number };
  title: string;
  items: EntityContextMenuItem[];
}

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
}: NowViewProps) {
  const {
    settings,
    periods,
    actions,
    targetVersions,
    logsByKey,
    nowMs,
    isOnline,
    activeWindowResolution,
    todayIslamicDate,
    catchUp48hItems,
    adaptingActionIds,
    logCellTap,
    logBulkMosqueDone,
    logBulkPeriodDone,
    updateAction,
    updatePeriod,
  } = useMohasba();

  const periodStripRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSavingRef = useRef(false);
  const fullDayPanelRefs = useRef<Map<string, HTMLElement>>(new Map());
  const prevFullDayModeRef = useRef<boolean>(false);
  const pendingScrollToLiveRef = useRef<boolean>(false);
  const touchSwipeRef = useRef<{
    startX: number;
    startY: number;
    startTime: number;
    ignored: boolean;
  } | null>(null);
  const [swipeFeedback, setSwipeFeedback] = useState<{
    dir: SwipeDirection;
    seq: number;
  } | null>(null);
  const [stripFade, setStripFade] = useState({ start: false, end: false });
  const [fullDayMode, setFullDayMode] = usePersistedBoolean(
    'mohasba.ui.now-full-day-mode',
    false,
  );
  const [renamingTarget, setRenamingTarget] = useState<RenamingTarget | null>(
    null,
  );
  const [renameDraft, setRenameDraft] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [bulkBusyKey, setBulkBusyKey] = useState<string | null>(null);
  const [editingActionId, setEditingActionId] = useState<string | null>(null);
  const [editingPeriodId, setEditingPeriodId] = useState<string | null>(null);
  const [createActionPeriodId, setCreateActionPeriodId] = useState<string | null>(
    null,
  );
  const [entityMenu, setEntityMenu] = useState<EntityMenuState | null>(null);
  const [wrapUpRemainingOnly, setWrapUpRemainingOnly] = useState(true);
  const [nowRemainingOnly, setNowRemainingOnly] = useState(false);
  const [recentlyLoggedActionIds, setRecentlyLoggedActionIds] = useState<
    Record<string, boolean>
  >({});
  const recentHoldTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const prevSelectedPeriodIdRef = useRef<string | null>(null);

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
    if (prevTimer) {
      clearTimeout(prevTimer);
    }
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

  const periodsById = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods],
  );
  const targetVersionsById = useMemo(
    () => new Map(targetVersions.map((v) => [v.id, v])),
    [targetVersions],
  );

  const activeTimePeriods = useMemo(
    () =>
      periods
        .filter((p) => p.side === 'TIME_BOUND' && !isPeriodArchivedOnDate(p, selectedDate))
        .sort((a, b) => a.sort_order - b.sort_order),
    [periods, selectedDate],
  );

  const activeDailyGroups = useMemo(
    () =>
      periods
        .filter((p) => p.side === 'DAILY_GROUP' && !isPeriodArchivedOnDate(p, selectedDate))
        .sort((a, b) => a.sort_order - b.sort_order),
    [periods, selectedDate],
  );

  const dailyWrapUp = useMemo(
    () =>
      getDailyGroupWrapUpSummary({
        actions,
        periods,
        logs: logsByKey,
        dateIso: selectedDate,
      }),
    [actions, logsByKey, periods, selectedDate],
  );

  useEffect(() => {
    const onToggleMode = () => {
      setFullDayMode((prev) => !prev);
    };
    window.addEventListener('mohasba:toggle-now-mode', onToggleMode);
    return () => {
      window.removeEventListener('mohasba:toggle-now-mode', onToggleMode);
    };
  }, [setFullDayMode]);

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

  const liveOpenEntries = useMemo(() => {
    const primaryWindowDate = activeWindowResolution?.primaryWindow?.islamicDate;
    const isLiveDate =
      selectedDate === todayIslamicDate ||
      (Boolean(primaryWindowDate) && selectedDate === primaryWindowDate);
    if (!activeWindowResolution || !todayIslamicDate || !isLiveDate) {
      return [] as Array<{ period: Period; window: ResolvedPeriodWindow }>;
    }
    const allOpen = activeWindowResolution.activeWindows;
    if (allOpen.length === 0) return [];
    const selectedDayMatches = allOpen.filter(
      (w) => w.islamicDate === selectedDate,
    );
    const pool = selectedDayMatches.length > 0 ? selectedDayMatches : allOpen;
    const windowByPeriodId = new Map<string, ResolvedPeriodWindow>();
    for (const w of pool) {
      if (!windowByPeriodId.has(w.periodId)) {
        windowByPeriodId.set(w.periodId, w);
      }
    }
    return activeTimePeriods
      .filter((p) => windowByPeriodId.has(p.id))
      .map((p) => ({ period: p, window: windowByPeriodId.get(p.id)! }));
  }, [
    activeTimePeriods,
    activeWindowResolution,
    selectedDate,
    todayIslamicDate,
  ]);

  const hasMultiLiveTab = liveOpenEntries.length > 1;
  const isMultiLiveView = hasMultiLiveTab && selectedPeriodId === null;
  const isDailyWrapUpView =
    !fullDayMode &&
    selectedPeriodId === DAILY_WRAPUP_TAB_ID &&
    activeDailyGroups.length > 0;

  const activePeriod: Period | null = useMemo(() => {
    const allActive = [...activeTimePeriods, ...activeDailyGroups];
    if (selectedPeriodId) {
      const matched = allActive.find((p) => p.id === selectedPeriodId);
      if (matched) return matched;
    }
    const primaryWindowDate = activeWindowResolution?.primaryWindow?.islamicDate;
    if (
      (selectedDate === todayIslamicDate ||
        (Boolean(primaryWindowDate) && selectedDate === primaryWindowDate)) &&
      activeWindowResolution?.primaryWindow
    ) {
      const liveMatch = activeTimePeriods.find(
        (p) => p.id === activeWindowResolution.primaryWindow?.periodId,
      );
      if (liveMatch) return liveMatch;
    }
    return activeTimePeriods[0] ?? activeDailyGroups[0] ?? null;
  }, [
    activeDailyGroups,
    activeTimePeriods,
    activeWindowResolution,
    selectedDate,
    selectedPeriodId,
    todayIslamicDate,
  ]);

  const weekDates = useMemo(() => {
    if (!settings) return [selectedDate];
    return getWeekDates(selectedDate, settings.week_start_day);
  }, [selectedDate, settings]);

  const dayWindowsByPeriodId = useMemo(() => {
    if (!settings) return new Map<string, ResolvedPeriodWindow>();
    const resolved = resolvePeriodWindowsForDay(
      selectedDate,
      periods,
      settings,
      nowMs,
      { includeInactive: true },
    );
    return new Map(resolved.map((w) => [w.periodId, w]));
  }, [nowMs, periods, selectedDate, settings]);

  const openLivePeriodIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeWindowResolution) return set;
    for (const w of activeWindowResolution.activeWindows) {
      set.add(w.periodId);
    }
    return set;
  }, [activeWindowResolution]);

  const effectiveBoundPeriodByActionId = useMemo(() => {
    const map = new Map<string, string | null>();
    const isToday = Boolean(todayIslamicDate && selectedDate === todayIslamicDate);
    const isPastDay = Boolean(todayIslamicDate && selectedDate < todayIslamicDate);
    for (const action of actions) {
      if (isActionArchivedOnDate(action, selectedDate)) continue;
      const log = logsByKey.get(makeCellKey(action.id, selectedDate)) ?? null;
      map.set(
        action.id,
        resolveActionEffectiveBoundPeriodId({
          action,
          activeTimePeriods,
          windowLookup: dayWindowsByPeriodId,
          liveOpenPeriodIds: isToday ? openLivePeriodIds : undefined,
          log,
          isToday,
          isPastDay,
          nowMs,
        }),
      );
    }
    return map;
  }, [
    actions,
    activeTimePeriods,
    dayWindowsByPeriodId,
    logsByKey,
    nowMs,
    openLivePeriodIds,
    selectedDate,
    todayIslamicDate,
  ]);

  const orderedTabIds = useMemo<Array<string | null>>(
    () => [
      ...(hasMultiLiveTab ? [null] : []),
      ...activeTimePeriods.map((p) => p.id),
      ...(activeDailyGroups.length > 0 ? [DAILY_WRAPUP_TAB_ID] : []),
      ...activeDailyGroups.map((g) => g.id),
    ],
    [activeDailyGroups, activeTimePeriods, hasMultiLiveTab],
  );

  const startRename = useCallback(
    (kind: 'action' | 'period', id: string, title: string) => {
      if (!isOnline) {
        onActionFeedback('إعادة التسمية متاحة عند الاتصال بالإنترنت فقط', {
          isError: true,
        });
        return;
      }
      if (kind === 'period') {
        const isDisplayed = isMultiLiveView
          ? liveOpenEntries.some((entry) => entry.period.id === id)
          : activePeriod?.id === id;
        if (!isDisplayed) {
          onSelectPeriodId(id);
        }
      }
      renameSavingRef.current = false;
      setRenameDraft(title);
      setRenamingTarget({ kind, id, originalTitle: title });
    },
    [
      activePeriod?.id,
      isMultiLiveView,
      isOnline,
      liveOpenEntries,
      onActionFeedback,
      onSelectPeriodId,
    ],
  );

  const cancelRename = useCallback(() => {
    renameSavingRef.current = true;
    setRenamingTarget(null);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renamingTarget || renameSavingRef.current) return;
    const target = renamingTarget;
    if (!isOnline) {
      setRenamingTarget(null);
      onActionFeedback('إعادة التسمية متاحة عند الاتصال بالإنترنت فقط', {
        isError: true,
      });
      return;
    }
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === target.originalTitle.trim()) {
      setRenamingTarget(null);
      return;
    }
    renameSavingRef.current = true;
    setRenameSaving(true);
    try {
      const res =
        target.kind === 'action'
          ? await updateAction(target.id, { title: trimmed })
          : await updatePeriod(target.id, { title: trimmed });
      setRenamingTarget(null);
      if (res.ok) {
        onActionFeedback(`تم تغيير الاسم إلى «${trimmed}»`);
      } else {
        onActionFeedback(res.errorMessage ?? 'تعذر حفظ الاسم الجديد', {
          isError: true,
        });
      }
    } finally {
      renameSavingRef.current = false;
      setRenameSaving(false);
    }
  }, [
    isOnline,
    onActionFeedback,
    renameDraft,
    renamingTarget,
    updateAction,
    updatePeriod,
  ]);

  useEffect(() => {
    if (!renamingTarget) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renamingTarget, activePeriod?.id, isMultiLiveView]);

  const handleQuickArchiveAction = useCallback(
    async (action: Action) => {
      if (!isOnline) {
        onActionFeedback('الأرشفة متاحة عند الاتصال بالإنترنت فقط', {
          isError: true,
        });
        return;
      }
      const refToday = todayIslamicDate ?? selectedDate;
      const archivedAt = computeHistorySafeArchiveDate(
        action.active_from,
        refToday,
      );
      const res = await updateAction(action.id, { archived_at: archivedAt });
      if (res.ok) {
        onActionFeedback(`تمت أرشفة العمل: ${action.title}`);
      } else {
        onActionFeedback(res.errorMessage ?? 'تعذر أرشفة العمل', {
          isError: true,
        });
      }
    },
    [isOnline, onActionFeedback, selectedDate, todayIslamicDate, updateAction],
  );

  const openActionContextMenuAt = useCallback(
    (position: { x: number; y: number }, action: Action) => {
      setEntityMenu({
        position,
        title: action.title,
        items: [
          {
            id: 'edit-action',
            label: 'تعديل العمل...',
            onSelect: () => setEditingActionId(action.id),
          },
          {
            id: 'rename-action',
            label: 'إعادة تسمية',
            disabled: !isOnline,
            onSelect: () => startRename('action', action.id, action.title),
          },
          {
            id: 'open-cell-editor',
            label: 'تفاصيل وملاحظة اليوم',
            onSelect: () => onOpenCellEditor({ action, logDate: selectedDate }),
          },
          {
            id: 'archive-action',
            label: 'أرشفة العمل',
            danger: true,
            disabled: !isOnline,
            onSelect: () => {
              void handleQuickArchiveAction(action);
            },
          },
        ],
      });
    },
    [
      handleQuickArchiveAction,
      isOnline,
      onOpenCellEditor,
      selectedDate,
      startRename,
    ],
  );

  const openActionContextMenu = useCallback(
    (e: React.MouseEvent, action: Action) => {
      e.preventDefault();
      e.stopPropagation();
      openActionContextMenuAt({ x: e.clientX, y: e.clientY }, action);
    },
    [openActionContextMenuAt],
  );

  const openPeriodContextMenuAt = useCallback(
    (position: { x: number; y: number }, period: Period) => {
      setEntityMenu({
        position,
        title: period.title,
        items: [
          {
            id: 'add-action',
            label: '+ إضافة عمل لهذه الفترة',
            disabled: !isOnline,
            onSelect: () => setCreateActionPeriodId(period.id),
          },
          {
            id: 'edit-period',
            label: 'تعديل الفترة...',
            onSelect: () => setEditingPeriodId(period.id),
          },
          {
            id: 'rename-period',
            label: 'إعادة تسمية',
            disabled: !isOnline,
            onSelect: () => startRename('period', period.id, period.title),
          },
        ],
      });
    },
    [isOnline, startRename],
  );

  const openPeriodContextMenu = useCallback(
    (e: React.MouseEvent, period: Period) => {
      e.preventDefault();
      e.stopPropagation();
      openPeriodContextMenuAt({ x: e.clientX, y: e.clientY }, period);
    },
    [openPeriodContextMenuAt],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (renamingTarget !== null || entityMenu !== null) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.closest(
            'input, textarea, select, [contenteditable="true"], [contenteditable=""]',
          ) !== null)
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onSelectDate(addDaysIso(selectedDate, 1));
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          onSelectDate(addDaysIso(selectedDate, -1));
          return;
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (fullDayMode || orderedTabIds.length === 0) return;

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const currentTabId = isMultiLiveView
          ? null
          : isDailyWrapUpView
            ? DAILY_WRAPUP_TAB_ID
            : (activePeriod?.id ?? null);
        const nextTarget = resolveNowSwipeNavigation({
          selectedDate,
          currentTabId,
          orderedTabIds,
          periods,
          direction: e.key === 'ArrowLeft' ? 'next' : 'prev',
          fullDayMode: false,
          livePeriodIds: liveOpenEntries.map((entry) => entry.period.id),
        });
        if (nextTarget && !nextTarget.crossedDay) {
          onSelectPeriodId(nextTarget.periodId);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activePeriod?.id,
    entityMenu,
    fullDayMode,
    isDailyWrapUpView,
    isMultiLiveView,
    liveOpenEntries,
    onSelectDate,
    onSelectPeriodId,
    orderedTabIds,
    periods,
    renamingTarget,
    selectedDate,
  ]);

  // Gently scroll the first currently open period into view when toggling Full Day mode or clicking Return-to-Now
  useEffect(() => {
    const justEnteredFullDay = fullDayMode && !prevFullDayModeRef.current;
    prevFullDayModeRef.current = fullDayMode;
    if (!fullDayMode) {
      pendingScrollToLiveRef.current = false;
      return;
    }
    const shouldScroll = justEnteredFullDay || pendingScrollToLiveRef.current;
    if (!shouldScroll) return;
    if (selectedDate !== todayIslamicDate) return;
    pendingScrollToLiveRef.current = false;
    const firstLiveId = liveOpenEntries[0]?.period.id;
    if (!firstLiveId) return;
    const targetEl = fullDayPanelRefs.current.get(firstLiveId);
    if (!targetEl || typeof targetEl.scrollIntoView !== 'function') return;
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    targetEl.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  }, [fullDayMode, liveOpenEntries, selectedDate, todayIslamicDate]);

  // Keep the active period pill visible horizontally inside .period-strip without yanking vertical page scroll
  useEffect(() => {
    const strip = periodStripRef.current;
    if (!strip || fullDayMode) return;
    const selectedBtn = strip.querySelector<HTMLElement>(
      '.period-pill[aria-selected="true"]',
    );
    if (!selectedBtn) return;
    const stripRect = strip.getBoundingClientRect();
    const btnRect = selectedBtn.getBoundingClientRect();
    if (btnRect.left >= stripRect.left && btnRect.right <= stripRect.right) {
      return;
    }
    const delta =
      btnRect.left < stripRect.left
        ? btnRect.left - stripRect.left - 12
        : btnRect.right - stripRect.right + 12;
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (typeof strip.scrollBy === 'function') {
      strip.scrollBy({
        left: delta,
        behavior: reduceMotion ? 'auto' : 'smooth',
      });
    } else {
      strip.scrollLeft += delta;
    }
  }, [activePeriod?.id, fullDayMode, isDailyWrapUpView, isMultiLiveView, selectedDate]);

  useEffect(() => {
    if (!swipeFeedback) return;
    const timer = setTimeout(() => setSwipeFeedback(null), 220);
    return () => clearTimeout(timer);
  }, [swipeFeedback]);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length !== 1) {
        touchSwipeRef.current = null;
        return;
      }
      if (renamingTarget !== null || entityMenu !== null) {
        touchSwipeRef.current = null;
        return;
      }
      if (
        typeof document !== 'undefined' &&
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null
      ) {
        touchSwipeRef.current = null;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target?.closest(
          '.period-strip, .day-strip, input, textarea, select, [contenteditable="true"], [contenteditable=""]',
        )
      ) {
        touchSwipeRef.current = null;
        return;
      }
      const touch = e.touches[0]!;
      touchSwipeRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        ignored: false,
      };
    },
    [entityMenu, renamingTarget],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = touchSwipeRef.current;
      if (!state || state.ignored || e.touches.length !== 1) return;
      const touch = e.touches[0]!;
      const dx = Math.abs(touch.clientX - state.startX);
      const dy = Math.abs(touch.clientY - state.startY);
      if (dy > 24 && dy > dx) {
        state.ignored = true;
      }
    },
    [],
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const state = touchSwipeRef.current;
      touchSwipeRef.current = null;
      if (!state || state.ignored || e.changedTouches.length === 0) return;

      const touch = e.changedTouches[0]!;
      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      const elapsed = Date.now() - state.startTime;

      if (
        Math.abs(dx) < 56 ||
        Math.abs(dx) <= Math.abs(dy) * 1.4 ||
        elapsed > 700
      ) {
        return;
      }

      // RTL book direction: dragging right (dx > 0) reveals next period; dragging left (dx < 0) reveals previous
      const direction: SwipeDirection = dx > 0 ? 'next' : 'prev';
      const currentTabId = isMultiLiveView
        ? null
        : isDailyWrapUpView
          ? DAILY_WRAPUP_TAB_ID
          : (activePeriod?.id ?? null);
      const next = resolveNowSwipeNavigation({
        selectedDate,
        currentTabId,
        orderedTabIds,
        periods,
        direction,
        fullDayMode,
        livePeriodIds: liveOpenEntries.map((entry) => entry.period.id),
      });
      if (!next) return;

      onSelectDateAndPeriod(next.date, next.periodId);
      setSwipeFeedback((prev) => ({ dir: direction, seq: (prev?.seq ?? 0) + 1 }));
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(8);
        }
      } catch {
        // Ignore haptics unsupported
      }
    },
    [
      activePeriod?.id,
      fullDayMode,
      isDailyWrapUpView,
      isMultiLiveView,
      liveOpenEntries,
      onSelectDateAndPeriod,
      orderedTabIds,
      periods,
      selectedDate,
    ],
  );

  const handleTouchCancel = useCallback(() => {
    touchSwipeRef.current = null;
  }, []);

  const updateStripFade = useCallback(() => {
    const el = periodStripRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 2) {
      setStripFade((prev) =>
        prev.start || prev.end ? { start: false, end: false } : prev,
      );
      return;
    }
    const scrolled = Math.abs(el.scrollLeft);
    const start = scrolled > 4;
    const end = scrolled < maxScroll - 4;
    setStripFade((prev) =>
      prev.start === start && prev.end === end ? prev : { start, end },
    );
  }, []);

  useEffect(() => {
    const el = periodStripRef.current;
    if (!el) return;
    const activeTab = el.querySelector<HTMLElement>('[aria-selected="true"]');
    if (activeTab && typeof activeTab.scrollIntoView === 'function') {
      const reduceMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      activeTab.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
    updateStripFade();
  }, [
    activePeriod?.id,
    isMultiLiveView,
    selectedDate,
    selectedPeriodId,
    updateStripFade,
  ]);

  useEffect(() => {
    updateStripFade();
    if (typeof window === 'undefined') return;
    window.addEventListener('resize', updateStripFade);
    return () => window.removeEventListener('resize', updateStripFade);
  }, [
    activeTimePeriods.length,
    activeDailyGroups.length,
    hasMultiLiveTab,
    updateStripFade,
  ]);

  const editingAction = useMemo(
    () =>
      editingActionId
        ? (actions.find((a) => a.id === editingActionId) ?? null)
        : null,
    [actions, editingActionId],
  );

  const editingPeriod = useMemo(
    () =>
      editingPeriodId
        ? (periods.find((p) => p.id === editingPeriodId) ?? null)
        : null,
    [editingPeriodId, periods],
  );
  const createActionPeriod = useMemo(
    () =>
      createActionPeriodId
        ? (periods.find((p) => p.id === createActionPeriodId) ?? null)
        : null,
    [createActionPeriodId, periods],
  );

  if (!settings) {
    return null;
  }

  const windowCache: WindowLookupCache = new Map();

  const handleToggleDone = async (action: Action) => {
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

    if (info.state === 'QADAA_DONE' || info.state === 'DISABLED') {
      onOpenCellEditor({ action, logDate: selectedDate });
      return;
    }

    const isClearing = info.state === 'DONE';
    if (!isClearing && (wrapUpRemainingOnly || nowRemainingOnly)) {
      markRecentlyLoggedHold(action.id);
    }
    const isDefaultOff = resolveDisabledDaysForDate(action, selectedDate).includes(
      getIsoDayOfWeek(selectedDate),
    );
    await logCellTap({
      action,
      logDate: selectedDate,
      availability_override: isDefaultOff ? 'ENABLED' : null,
      status: isClearing ? null : 'DONE',
      percent_value: null,
      clientTargetVersionId: info.targetVersion?.id ?? null,
    });
    onActionFeedback(
      isClearing
        ? `تم مسح تسجيل ${action.title}`
        : `تم تسجيل ${action.title}`,
    );
  };

  const handleToggleMissed = async (action: Action) => {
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

    if (info.state === 'QADAA_DONE' || info.state === 'DISABLED') {
      onOpenCellEditor({ action, logDate: selectedDate });
      return;
    }

    const isClearing = info.state === 'MISSED';
    if (!isClearing && (wrapUpRemainingOnly || nowRemainingOnly)) {
      markRecentlyLoggedHold(action.id);
    }
    const isDefaultOff = resolveDisabledDaysForDate(action, selectedDate).includes(
      getIsoDayOfWeek(selectedDate),
    );
    await logCellTap({
      action,
      logDate: selectedDate,
      availability_override: isDefaultOff ? 'ENABLED' : null,
      status: isClearing ? null : 'MISSED',
      percent_value: null,
      clientTargetVersionId: info.targetVersion?.id ?? null,
    });
    onActionFeedback(
      isClearing
        ? `تم مسح تسجيل ${action.title}`
        : `تم تسجيل فوات ${action.title}`,
    );
  };

  const handleBulkMosque = async (periodId: string) => {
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
  };

  const handleBulkPeriod = async (
    periodId: string,
    side: Period['side'] = 'TIME_BOUND',
    includeBoundActions = true,
  ) => {
    const key = `period:${periodId}`;
    if (bulkBusyKey !== null) return;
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
        onActionFeedback(
          side === 'TIME_BOUND'
            ? `تم تسجيل الفترة بالكامل (${formatArabicCount(res.items.length, ARABIC_NOUN_FORMS.action)})`
            : `تم تسجيل المجموعة بالكامل (${formatArabicCount(res.items.length, ARABIC_NOUN_FORMS.action)})`,
        );
      }
    } finally {
      setBulkBusyKey(null);
    }
  };

  const scrollToFullDayPeriod = (periodId: string) => {
    const el = fullDayPanelRefs.current.get(periodId);
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  const renderActionRow = (action: Action) => {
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
    const showGrace = adaptingActionIds.has(action.id);
    const isRenamingAction =
      renamingTarget?.kind === 'action' && renamingTarget.id === action.id;

    let doneCount = 0;
    let qadaaCount = 0;
    let percentCount = 0;
    let missedCount = 0;
    let expiredCount = 0;
    const weekDotItems = weekDates.map((d) => {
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
      return {
        date: d,
        dotCls: getWeekDotClass(dayDisplay.state),
        dowName: AR_STRINGS.week.weekdaysAr[getIsoDayOfWeek(d)] ?? d,
        stateLabel: dotStateLabel,
      };
    });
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

    const isRecentlyHeld = Boolean(recentlyLoggedActionIds[action.id]);
    return (
      <div
        key={action.id}
        data-testid={`now-action-${action.id}`}
        className={`action-row ${isDisabled ? 'is-disabled' : ''} ${isExpired ? 'is-expired' : ''} ${isDoneRow ? 'is-done-row' : ''} ${isRecentlyHeld ? 'is-recent-hold' : ''}`}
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
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        void commitRename();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelRename();
                      }
                    }}
                    onBlur={() => {
                      void commitRename();
                    }}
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
                      startRename('action', action.id, action.title);
                    }}
                    onContextMenu={(e) => openActionContextMenu(e, action)}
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
                      openActionContextMenuAt(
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
                  onClick={() => onOpenCellEditor({ action, logDate: selectedDate })}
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
                  onClick={() => onOpenCellEditor({ action, logDate: selectedDate })}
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
                aria-pressed={info.state === 'DONE' || info.state === 'QADAA_DONE'}
                onClick={() => {
                  void handleToggleDone(action);
                }}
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
                onClick={() => {
                  void handleToggleMissed(action);
                }}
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
                onClick={() => onOpenCellEditor({ action, logDate: selectedDate })}
              >
                <IconMoreDots />
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    );
  };

  const renderGroupBulkDoneButton = (
    period: Period,
    eligibleCount: number,
    options?: { includeTourAnchor?: boolean },
  ) => {
    const isGroupBusy = bulkBusyKey === `period:${period.id}`;
    return (
      <Tooltip
        content="تسجيل جميع الأعمال المتبقية في هذه المجموعة"
        description="تحديد الأعمال المتبقية غير النسبية في هذه المجموعة بحالة «تم»"
      >
        <button
          type="button"
          className={`btn btn-bulk-group-done ${eligibleCount > 0 ? 'btn-live' : ''}`}
          data-testid={`bulk-group-done-${period.id}`}
          data-tour={options?.includeTourAnchor ? 'now-bulk-actions' : undefined}
          aria-label={`تم الكل لمجموعة ${period.title}`}
          aria-busy={isGroupBusy}
          disabled={eligibleCount === 0 || bulkBusyKey !== null}
          onClick={() => {
            void handleBulkPeriod(period.id, 'DAILY_GROUP');
          }}
        >
          {isGroupBusy ? (
            <span className="btn-spinner" aria-hidden="true" />
          ) : (
            <IconCheckAll size="sm" />
          )}
          <span>
            {isGroupBusy
              ? 'جاري التسجيل...'
              : eligibleCount > 0
                ? `تم الكل (${eligibleCount})`
                : 'تم الكل'}
          </span>
        </button>
      </Tooltip>
    );
  };

  const renderPeriodPanel = (
    period: Period,
    windowOverride?: ResolvedPeriodWindow | null,
    options?: { isFullDayItem?: boolean },
  ) => {
    const periodWindow =
      windowOverride ??
      (period.side === 'TIME_BOUND'
        ? (dayWindowsByPeriodId.get(period.id) ?? null)
        : null);

    const isLivePeriod =
      selectedDate === todayIslamicDate && openLivePeriodIds.has(period.id);
    const isClosing = Boolean(periodWindow?.isPreExpiry);
    const horizonPct = periodWindow
      ? periodWindow.isExpired
        ? 100
        : periodWindow.isOpen
          ? Math.round(periodWindow.elapsedRatio * 100)
          : 0
      : 0;

    const timeStatusText = periodWindow
      ? periodWindow.isExpired
        ? 'انتهى الوقت'
        : 'قادم'
      : '';

    const periodActions = actions
      .filter(
        (a) =>
          a.period_id === period.id &&
          !isActionArchivedOnDate(a, selectedDate),
      )
      .sort((a, b) => a.sort_order - b.sort_order);

    const includeBoundInPeriod = !options?.isFullDayItem;
    const boundLeftActions =
      period.side === 'TIME_BOUND' && includeBoundInPeriod
        ? actions
            .filter((a) => {
              if (effectiveBoundPeriodByActionId.get(a.id) !== period.id) {
                return false;
              }
              if (a.period_id === period.id) return false;
              if (isActionArchivedOnDate(a, selectedDate)) return false;
              const parentPeriod = periodsById.get(a.period_id);
              if (!parentPeriod || isPeriodArchivedOnDate(parentPeriod, selectedDate)) {
                return false;
              }
              return true;
            })
            .sort((a, b) => a.sort_order - b.sort_order)
        : [];

    let expiredUnloggedCount = 0;
    for (const act of periodActions) {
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
      if (display.state === 'UNLOGGED_EXPIRED') {
        expiredUnloggedCount += 1;
      }
    }

    const hasMosqueActions = periodActions.some(
      (a) => a.is_mosque_action && !a.supports_percentage,
    );

    const eligibleMosqueCount =
      period.side === 'TIME_BOUND' && hasMosqueActions
        ? planMosqueDone({
            periodId: period.id,
            logDate: selectedDate,
            actions,
            periods,
            logsByKey,
          }).length
        : 0;

    const eligiblePeriodCount =
      period.side === 'TIME_BOUND'
        ? planPeriodDone({
            periodId: period.id,
            logDate: selectedDate,
            actions,
            periods,
            logsByKey,
            includeBoundActions: includeBoundInPeriod,
            effectiveBoundPeriodByActionId,
            excludeMultiBoundFromBulkDone:
              settings.exclude_multi_bound_from_bulk_done ?? false,
            windowLookup: dayWindowsByPeriodId,
          }).length
        : planPeriodDone({
            periodId: period.id,
            logDate: selectedDate,
            actions,
            periods,
            logsByKey,
          }).length;

    const isRenamingPeriod =
      renamingTarget?.kind === 'period' && renamingTarget.id === period.id;
    const isMosqueBusy = bulkBusyKey === `mosque:${period.id}`;
    const isPeriodBusy = bulkBusyKey === `period:${period.id}`;
    const showFullDayHighlight = Boolean(options?.isFullDayItem);

    const isActionUnloggedForFilter = (act: Action): boolean => {
      if (!nowRemainingOnly || recentlyLoggedActionIds[act.id]) return true;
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
      return display.state === 'PENDING' || display.state === 'UNLOGGED_EXPIRED';
    };

    const visiblePeriodActions = nowRemainingOnly
      ? periodActions.filter(isActionUnloggedForFilter)
      : periodActions;
    const visibleBoundLeftActions = nowRemainingOnly
      ? boundLeftActions.filter(isActionUnloggedForFilter)
      : boundLeftActions;

    return (
      <section
        key={period.id}
        ref={(el) => {
          if (el) {
            fullDayPanelRefs.current.set(period.id, el);
          } else {
            fullDayPanelRefs.current.delete(period.id);
          }
        }}
        className={`panel ${
          showFullDayHighlight && isLivePeriod ? 'is-live-period' : ''
        } ${
          showFullDayHighlight && !isLivePeriod && expiredUnloggedCount > 0
            ? 'has-expired-unlogged'
            : ''
        }`}
        data-testid={`now-period-panel-${period.id}`}
        data-live-period={isLivePeriod ? 'true' : undefined}
        data-expired-count={expiredUnloggedCount > 0 ? expiredUnloggedCount : undefined}
        aria-label={`أعمال ${period.title}`}
      >
        <div className="window-header">
          <div className="window-header-start">
            {isRenamingPeriod ? (
              <span className="inline-rename-wrap">
                <input
                  ref={renameInputRef}
                  type="text"
                  maxLength={80}
                  disabled={renameSaving}
                  className="inline-rename-input inline-rename-input-title"
                  aria-label={`إعادة تسمية ${period.title}`}
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      void commitRename();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelRename();
                    }
                  }}
                  onBlur={() => {
                    void commitRename();
                  }}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                />
                {renameSaving && (
                  <span className="btn-spinner" aria-hidden="true" />
                )}
              </span>
            ) : (
              <Tooltip
                content="إعادة تسمية أو تعديل الفترة"
                description="انقر مرتين لإعادة التسمية، أو بزر الفأرة الأيمن للخيارات"
              >
                <h2
                  className="window-title is-editable-title"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startRename('period', period.id, period.title);
                  }}
                  onContextMenu={(e) => openPeriodContextMenu(e, period)}
                >
                  {period.side === 'TIME_BOUND'
                    ? `فترة ${period.title}`
                    : period.title}
                </h2>
              </Tooltip>
            )}
            {isLivePeriod && showFullDayHighlight && (
              <span
                className="now-live-badge"
                data-testid={`now-live-badge-${period.id}`}
              >
                <span className="live-indicator" aria-hidden="true" />
                <span>الفترة الحالية</span>
              </span>
            )}
            {expiredUnloggedCount > 0 && showFullDayHighlight && (
              <span
                className="now-expired-badge nums"
                data-testid={`now-expired-badge-${period.id}`}
              >
                {expiredUnloggedCount} فات وقته
              </span>
            )}
          </div>

          <div className="window-header-end">
            {periodWindow ? (
              <div className="window-time-meta nums">
                <span dir="ltr">
                  {formatHhmmInTz(
                    periodWindow.startInstant,
                    settings.iana_timezone,
                  )}{' '}
                  -{' '}
                  {formatHhmmInTz(
                    periodWindow.endInstant,
                    settings.iana_timezone,
                  )}
                </span>
                {periodWindow.isOpen ? (
                  <PeriodCountdown
                    endInstant={periodWindow.endInstant}
                    isClosing={isClosing}
                    ianaTimezone={settings.iana_timezone}
                  />
                ) : (
                  <span className="window-countdown">{timeStatusText}</span>
                )}
              </div>
            ) : (
              <span className="panel-meta">
                {formatArabicDateFull(selectedDate)}
              </span>
            )}

            {period.side === 'DAILY_GROUP' &&
              renderGroupBulkDoneButton(period, eligiblePeriodCount, {
                includeTourAnchor: !options?.isFullDayItem,
              })}

            <Tooltip
              content={`خيارات ${period.title}`}
              description="تعديل اسم الفترة أو أوقاتها وتنبيهاتها"
            >
              <button
                type="button"
                className="window-edit-btn"
                aria-label={`خيارات الفترة ${period.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  openPeriodContextMenuAt(
                    { x: rect.left + rect.width / 2, y: rect.bottom + 6 },
                    period,
                  );
                }}
              >
                <IconMoreDots size="sm" />
              </button>
            </Tooltip>
          </div>

          {period.side === 'TIME_BOUND' && (
            <div className="horizon-track" aria-hidden="true">
              <div
                className={`horizon-fill ${isClosing ? 'closing' : ''}`}
                style={{ width: `${horizonPct}%` }}
              />
            </div>
          )}
        </div>

        {period.side === 'TIME_BOUND' &&
          (hasMosqueActions || periodActions.length + boundLeftActions.length > 1) && (
          <div
            className={`quick-split ${hasMosqueActions ? '' : 'quick-split-single'}`}
            data-tour="now-bulk-actions"
          >
            {hasMosqueActions && (
              <Tooltip
                content={AR_STRINGS.street.mosqueDoneButton}
                description="تسجيل أعمال المسجد غير المسجلة في هذه الفترة دفعة واحدة بضغطة"
              >
                <button
                  type="button"
                  className="btn btn-live"
                  data-testid="btn-mosque-done"
                  data-period-id={period.id}
                  aria-busy={isMosqueBusy}
                  disabled={eligibleMosqueCount === 0 || bulkBusyKey !== null}
                  onClick={() => {
                    void handleBulkMosque(period.id);
                  }}
                >
                  {isMosqueBusy ? (
                    <span className="btn-spinner" aria-hidden="true" />
                  ) : (
                    <IconMosque size="sm" />
                  )}
                  <span>
                    {isMosqueBusy
                      ? 'جاري التسجيل...'
                      : eligibleMosqueCount > 0
                        ? `${AR_STRINGS.street.mosqueDoneButton} (${eligibleMosqueCount})`
                        : 'تم تسجيل أعمال المسجد'}
                  </span>
                </button>
              </Tooltip>
            )}

            <Tooltip
              content={AR_STRINGS.street.periodDoneButton}
              description="تسجيل جميع الأعمال المتبقية في هذه الفترة بضغطة واحدة"
            >
              <button
                type="button"
                className={`btn ${hasMosqueActions ? '' : 'btn-live'}`}
                data-testid="btn-period-done"
                data-period-id={period.id}
                aria-busy={isPeriodBusy}
                disabled={eligiblePeriodCount === 0 || bulkBusyKey !== null}
                onClick={() => {
                  void handleBulkPeriod(period.id, period.side, includeBoundInPeriod);
                }}
              >
                {isPeriodBusy ? (
                  <span className="btn-spinner" aria-hidden="true" />
                ) : (
                  <IconCheckAll size="sm" />
                )}
                <span>
                  {isPeriodBusy
                    ? 'جاري التسجيل...'
                    : eligiblePeriodCount > 0
                      ? `${AR_STRINGS.street.periodDoneButton} (${eligiblePeriodCount})`
                      : 'تم تسجيل الفترة بالكامل'}
                </span>
              </button>
            </Tooltip>
          </div>
        )}

        {periodActions.length === 0 ? (
          <div className="empty-state">
            <span>لا توجد أعمال مفعّلة في هذه الفترة لهذا اليوم</span>
          </div>
        ) : visiblePeriodActions.length === 0 ? (
          <div className="empty-state" data-testid="now-period-remaining-empty">
            <span>أتممت جميع أعمال هذه الفترة — لا يوجد متبقٍ</span>
          </div>
        ) : (
          <div className="action-list">
            {visiblePeriodActions.map(renderActionRow)}
          </div>
        )}

        {visibleBoundLeftActions.length > 0 && (
          <>
            <div className="sub-band">
              <span>{AR_STRINGS.street.boundHabitsHeading}</span>
              <span>خارج زر المسجد وإحصاء الفترة</span>
            </div>
            <div className="action-list">
              {visibleBoundLeftActions.map(renderActionRow)}
            </div>
          </>
        )}
      </section>
    );
  };

  const isStaleDate = Boolean(
    todayIslamicDate && selectedDate && selectedDate !== todayIslamicDate,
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
        !isActionArchivedOnDate(a, selectedDate),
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
      return display.state !== 'PENDING' && display.state !== 'UNLOGGED_EXPIRED';
    });
  })();

  const handleOpenDailyWrapUp = (remainingOnly?: boolean) => {
    if (remainingOnly !== undefined) {
      setWrapUpRemainingOnly(remainingOnly);
    }
    setFullDayMode(false);
    onSelectPeriodId(DAILY_WRAPUP_TAB_ID);
  };

  const handleReturnToLiveNow = () => {
    if (fullDayMode) {
      if (!isStaleDate && liveOpenEntries[0]?.period.id) {
        const targetEl = fullDayPanelRefs.current.get(liveOpenEntries[0].period.id);
        if (targetEl && typeof targetEl.scrollIntoView === 'function') {
          const reduceMotion =
            typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
          targetEl.scrollIntoView({
            behavior: reduceMotion ? 'auto' : 'smooth',
            block: 'start',
          });
        }
      } else {
        pendingScrollToLiveRef.current = true;
      }
    }
    onResetToToday();
  };

  return (
    <>
      {isStaleDate && (
        <div
          className="stale-date-banner"
          data-testid="stale-date-banner"
          role="region"
          aria-label="تنبيه التاريخ المحدد"
        >
          <span className="stale-date-text">
            أنت تسجّل ليوم <strong>{formatArabicDateFull(selectedDate)}</strong>
          </span>
          <Tooltip
            content="العودة لليوم"
            description="الانتقال مباشرة إلى تاريخ اليوم والفترة المفتوحة الآن"
            shortcutId="jump_today"
          >
            <button
              type="button"
              className="btn btn-live"
              data-testid="stale-date-reset-btn"
              onClick={handleReturnToLiveNow}
            >
              العودة لليوم
            </button>
          </Tooltip>
        </div>
      )}

      {settings.show_hijri_date !== false && (() => {
        const hijriText = formatHijriDateAr(selectedDate);
        if (!hijriText) return null;
        return (
          <div className="now-date-companion" data-testid="now-hijri-date">
            <span className="now-date-gregorian">
              {formatArabicDateFull(selectedDate)}
            </span>
            <span className="now-date-sep" aria-hidden="true">—</span>
            <span className="now-date-hijri nums">{hijriText}</span>
          </div>
        );
      })()}

      <div className="day-strip-bar">
        <Tooltip
          content={AR_STRINGS.week.previousWeek}
          description="الانتقال لعرض أيام الأسبوع السابق"
        >
          <button
            type="button"
            className="day-strip-nav-btn"
            aria-label={AR_STRINGS.week.previousWeek}
            onClick={() => onSelectDate(addDaysIso(selectedDate, -7))}
          >
            <IconChevronRight size="sm" />
          </button>
        </Tooltip>

        <section className="day-strip" aria-label="أيام الأسبوع">
          {weekDates.map((d) => {
            const dow = getIsoDayOfWeek(d);
            const { day } = parseIsoDateParts(d);
            const isSelected = d === selectedDate;
            const isToday = d === todayIslamicDate;
            return (
              <button
                key={d}
                type="button"
                className="day-tile"
                aria-label={formatArabicDateFull(d)}
                aria-pressed={isSelected}
                onClick={() => onSelectDate(d)}
              >
                <span className="day-tile-name">
                  {AR_STRINGS.week.weekdaysAr[dow]}
                </span>
                <span className="day-tile-num nums">{day}</span>
                {isToday ? (
                  <span className="day-tile-dot" aria-hidden="true" />
                ) : (
                  <span className="day-tile-spacer" />
                )}
              </button>
            );
          })}
        </section>

        <Tooltip
          content={AR_STRINGS.week.nextWeek}
          description="الانتقال لعرض أيام الأسبوع التالي"
        >
          <button
            type="button"
            className="day-strip-nav-btn"
            aria-label={AR_STRINGS.week.nextWeek}
            onClick={() => onSelectDate(addDaysIso(selectedDate, 7))}
          >
            <IconChevronLeft size="sm" />
          </button>
        </Tooltip>
      </div>

      {catchUp48hItems.length > 0 && settings.show_catchup_banner !== false && (
        <div
          className="catchup-bar"
          role="region"
          aria-label={AR_STRINGS.street.catchUpBannerTitle}
        >
          <span className="catchup-text">
            <IconExpiredAlert size="sm" />
            <span>
              لديك{' '}
              <strong className="nums">
                {formatArabicCount(catchUp48hItems.length, ARABIC_NOUN_FORMS.cell)}
              </strong>{' '}
              منتهية غير مسجلة خلال آخر 48 ساعة
            </span>
          </span>
          <button
            type="button"
            className="btn"
            onClick={onNavigateToCatchUp}
          >
            {AR_STRINGS.street.catchUpBannerCta}
          </button>
        </div>
      )}

      <div className="now-toolbar-row">
        <div className="now-toolbar-controls">
          <div
            className="now-mode-switch"
            role="group"
            aria-label="طريقة عرض فترات اليوم"
            data-testid="now-mode-toggle"
          >
            <Tooltip
              content="عرض فترة محددة"
              description="عرض فترة واحدة أو الفترات المفتوحة حالياً فقط"
              shortcutId="toggle_now_mode"
            >
              <button
                type="button"
                className={`now-mode-btn ${!fullDayMode ? 'is-active' : ''}`}
                data-testid="now-mode-single"
                aria-pressed={!fullDayMode}
                onClick={() => setFullDayMode(false)}
              >
                فترة محددة
              </button>
            </Tooltip>
            <Tooltip
              content="عرض اليوم كامل"
              description="عرض جميع فترات اليوم ومجموعاته في شاشة واحدة"
              shortcutId="toggle_now_mode"
            >
              <button
                type="button"
                className={`now-mode-btn ${fullDayMode ? 'is-active' : ''}`}
                data-testid="now-mode-fullday"
                aria-pressed={fullDayMode}
                onClick={() => setFullDayMode(true)}
              >
                اليوم كامل
              </button>
            </Tooltip>
          </div>

          {dailyWrapUp.totalCount > 0 && (
            <Tooltip
              content="أعمال اليوم المرنة (ختام اليوم)"
              description="الانتقال السريع لجميع الأعمال غير المقيدة بوقت لإتمام المتبقي منها"
            >
              <button
                type="button"
                className="now-wrapup-pill"
                data-testid="now-daily-wrapup-btn"
                data-tour="now-wrapup-pill"
                aria-pressed={isDailyWrapUpView}
                onClick={() => handleOpenDailyWrapUp()}
              >
                {dailyWrapUp.remainingCount > 0 ? (
                  <>
                    <span className="live-indicator" aria-hidden="true" />
                    <span className="nums">
                      أعمال اليوم ({dailyWrapUp.remainingCount} متبقي)
                    </span>
                  </>
                ) : (
                  <span className="nums">
                    ✓ أعمال اليوم ({dailyWrapUp.totalCount}/
                    {dailyWrapUp.totalCount})
                  </span>
                )}
              </button>
            </Tooltip>
          )}

          {!isDailyWrapUpView && (
            <Tooltip
              content="عرض المتبقي فقط"
              description="إخفاء الأعمال المسجّلة والتركيز على المتبقي فقط"
            >
              <button
                type="button"
                className={`now-wrapup-pill ${nowRemainingOnly ? 'is-active' : ''}`}
                data-testid="now-remaining-only-toggle"
                aria-pressed={nowRemainingOnly}
                onClick={() => setNowRemainingOnly((prev) => !prev)}
              >
                <span>المتبقي فقط</span>
              </button>
            </Tooltip>
          )}

          {showReturnToLiveBtn && (
            <Tooltip
              content={isAwayFromLiveNow ? 'العودة للآن' : 'الفترة الحالية'}
              description="الانتقال مباشرة إلى تاريخ اليوم والفترة المفتوحة الآن"
              shortcutId="jump_today"
            >
              <button
                type="button"
                className="btn now-return-live-btn"
                data-testid="now-return-live-btn"
                onClick={handleReturnToLiveNow}
              >
                <span className="live-indicator" aria-hidden="true" />
                <span>{isAwayFromLiveNow ? 'العودة للآن' : 'الفترة الحالية'}</span>
              </button>
            </Tooltip>
          )}
        </div>

        <div
          className={`period-strip-wrap ${stripFade.start ? 'fade-start' : ''} ${
            stripFade.end ? 'fade-end' : ''
          }`}
        >
          <div
            ref={periodStripRef}
            className="period-strip"
            role="tablist"
            aria-label="فترات اليوم والمجموعات"
            data-tour="now-period-strip"
            onScroll={updateStripFade}
          >
            {!fullDayMode && hasMultiLiveTab && (
              <Tooltip
                content="الفترات المفتوحة الآن"
                description="عرض جميع الفترات المتداخلة المفتوحة حالياً في وقت واحد"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="period-pill-live-all"
                  className="period-pill period-pill-live-all"
                  aria-selected={selectedPeriodId === null}
                  onClick={() => onSelectPeriodId(null)}
                >
                  <span className="live-indicator" />
                  <span className="nums">الآن ({liveOpenEntries.length})</span>
                </button>
              </Tooltip>
            )}

            {activeTimePeriods.map((p) => {
              const isSelected =
                !fullDayMode &&
                !isMultiLiveView &&
                !isDailyWrapUpView &&
                activePeriod?.id === p.id;
              const isLive =
                selectedDate === todayIslamicDate && openLivePeriodIds.has(p.id);
              const win = dayWindowsByPeriodId.get(p.id);
              const winDesc = win
                ? `النافذة: ${formatHhmmInTz(win.startInstant, settings.iana_timezone)} - ${formatHhmmInTz(win.endInstant, settings.iana_timezone)}`
                : 'فترة موقوتة';
              return (
                <Tooltip key={p.id} content={p.title} description={winDesc}>
                  <button
                    type="button"
                    role="tab"
                    className="period-pill"
                    aria-selected={isSelected}
                    onClick={() => {
                      onSelectPeriodId(p.id);
                      if (fullDayMode) {
                        scrollToFullDayPeriod(p.id);
                      }
                    }}
                    onContextMenu={(e) => openPeriodContextMenu(e, p)}
                  >
                    {isLive && <span className="live-indicator" />}
                    <span>{p.title}</span>
                  </button>
                </Tooltip>
              );
            })}

            {activeTimePeriods.length > 0 && activeDailyGroups.length > 0 && (
              <span className="period-divider" aria-hidden="true" />
            )}

            {activeDailyGroups.length > 0 && dailyWrapUp.totalCount === 0 && (
              <Tooltip
                content="أعمال اليوم (ختام اليوم)"
                description="قائمة موحدة لجميع المجموعات اليومية المرنة غير المقيدة بوقت"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="period-pill-daily-wrapup"
                  data-tour="now-wrapup-pill"
                  className="period-pill now-wrapup-pill"
                  aria-selected={isDailyWrapUpView}
                  onClick={() => handleOpenDailyWrapUp()}
                >
                  <span>أعمال اليوم</span>
                </button>
              </Tooltip>
            )}

            {activeDailyGroups.map((g) => {
              const isSelected =
                !fullDayMode &&
                !isMultiLiveView &&
                !isDailyWrapUpView &&
                activePeriod?.id === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  className="period-pill"
                  aria-selected={isSelected}
                  onClick={() => {
                    onSelectPeriodId(g.id);
                    if (fullDayMode) {
                      scrollToFullDayPeriod(g.id);
                    }
                  }}
                  onContextMenu={(e) => openPeriodContextMenu(e, g)}
                >
                  <span>{g.title}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div
        className={`now-swipe-surface ${
          swipeFeedback ? `is-swipe-${swipeFeedback.dir}` : ''
        }`}
        data-testid="now-swipe-surface"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        {fullDayMode ? (
          <div className="now-fullday-stack" data-testid="now-fullday-stack">
            {activeTimePeriods.length === 0 && activeDailyGroups.length === 0 ? (
              <section className="panel">
                <div className="empty-state" data-testid="now-blank-slate">
                  <span>جدولك فارغ حالياً — ابدأ بإضافة أول فترة أو استيراد قالب جاهز.</span>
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
                {activeTimePeriods.length > 0 && activeDailyGroups.length > 0 && (
                  <div className="now-fullday-divider" role="separator">
                    <span className="now-concurrent-divider-rule" aria-hidden="true" />
                    <span className="now-fullday-divider-label">
                      أعمال يومية مرنة (غير مقيدة بوقت)
                    </span>
                    <span className="now-concurrent-divider-rule" aria-hidden="true" />
                  </div>
                )}
                {activeDailyGroups.map((group) =>
                  renderPeriodPanel(group, undefined, { isFullDayItem: true }),
                )}
              </>
            )}
          </div>
        ) : isDailyWrapUpView ? (
          <section
            className="panel"
            data-testid="now-daily-wrapup-panel"
            aria-label="أعمال اليوم المرنة (ختام اليوم)"
          >
            <div className="now-wrapup-header">
              <div className="flex flex-col gap-1">
                <h2 className="window-title">أعمال اليوم المرنة (ختام اليوم)</h2>
                <div className="now-wrapup-progress">
                  <span className="nums">
                    تم {dailyWrapUp.loggedCount} من {dailyWrapUp.totalCount}
                  </span>
                  <div className="now-wrapup-progress-track" aria-hidden="true">
                    <div
                      className={`now-wrapup-progress-fill ${
                        dailyWrapUp.remainingCount === 0 ? 'is-complete' : ''
                      }`}
                      style={{
                        width: `${Math.round(
                          (dailyWrapUp.loggedCount /
                            Math.max(1, dailyWrapUp.totalCount)) *
                            100,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              </div>

              <div
                className="now-wrapup-filter"
                role="group"
                aria-label="تصفية أعمال اليوم"
                data-testid="wrapup-filter-remaining"
              >
                <button
                  type="button"
                  className={`now-wrapup-filter-btn nums ${
                    wrapUpRemainingOnly ? 'is-active' : ''
                  }`}
                  aria-pressed={wrapUpRemainingOnly}
                  onClick={() => setWrapUpRemainingOnly(true)}
                >
                  المتبقي فقط ({dailyWrapUp.remainingCount})
                </button>
                <button
                  type="button"
                  className={`now-wrapup-filter-btn nums ${
                    !wrapUpRemainingOnly ? 'is-active' : ''
                  }`}
                  aria-pressed={!wrapUpRemainingOnly}
                  onClick={() => setWrapUpRemainingOnly(false)}
                >
                  الكل ({dailyWrapUp.totalCount})
                </button>
              </div>
            </div>

            {dailyWrapUp.totalCount === 0 ? (
              <div className="empty-state" data-testid="now-daily-wrapup-empty">
                <span>لا توجد أعمال يومية مفعّلة لهذا اليوم</span>
              </div>
            ) : wrapUpRemainingOnly && dailyWrapUp.remainingCount === 0 ? (
              <div className="empty-state" data-testid="now-daily-wrapup-complete">
                <span>أتممت جميع أعمالك اليومية المرنة لهذا اليوم — تقبل الله</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setWrapUpRemainingOnly(false)}
                >
                  عرض كل الأعمال ({dailyWrapUp.totalCount})
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 p-3">
                {dailyWrapUp.groups.map((group) => {
                  const visibleItems = wrapUpRemainingOnly
                    ? group.items.filter(
                        (item) =>
                          !item.isLogged ||
                          Boolean(recentlyLoggedActionIds[item.action.id]),
                      )
                    : group.items;
                  if (visibleItems.length === 0) return null;
                  const eligibleGroupCount = planPeriodDone({
                    periodId: group.period.id,
                    logDate: selectedDate,
                    actions,
                    periods,
                    logsByKey,
                  }).length;
                  return (
                    <div key={group.period.id} className="now-wrapup-group">
                      <div className="window-header">
                        <div className="window-header-start">
                          <h3 className="window-title">{group.period.title}</h3>
                        </div>
                        <div className="window-header-end">
                          <span className="panel-meta nums">
                            {wrapUpRemainingOnly
                              ? `${group.remainingCount} متبقي`
                              : `${group.loggedCount}/${group.totalCount}`}
                          </span>
                          {renderGroupBulkDoneButton(
                            group.period,
                            eligibleGroupCount,
                          )}
                        </div>
                      </div>
                      <div className="action-list">
                        {visibleItems.map((item) => renderActionRow(item.action))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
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
                    <span className="now-concurrent-divider-rule" aria-hidden="true" />
                    <span className="now-concurrent-divider-label">
                      <span className="live-indicator" aria-hidden="true" />
                      <span>فترة مفتوحة بالتوازي — {entry.period.title}</span>
                    </span>
                    <span className="now-concurrent-divider-rule" aria-hidden="true" />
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
                    لا تنسَ ختام اليوم — متبقي {dailyWrapUp.remainingCount} من أعمال اليوم المرنة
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
        position={entityMenu?.position ?? null}
        title={entityMenu?.title}
        items={entityMenu?.items ?? []}
        onClose={() => setEntityMenu(null)}
      />

      <QuickActionEditDialog
        action={editingAction}
        onClose={() => setEditingActionId(null)}
      />

      <QuickPeriodEditDialog
        period={editingPeriod}
        onClose={() => setEditingPeriodId(null)}
      />

      <QuickActionCreateDialog
        period={createActionPeriod}
        onClose={() => setCreateActionPeriodId(null)}
        onCreated={(title) => onActionFeedback(`تمت إضافة العمل: ${title}`)}
      />
    </>
  );
}
