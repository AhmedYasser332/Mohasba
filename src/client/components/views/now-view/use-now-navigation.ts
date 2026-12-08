'use client';

import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DAILY_WRAPUP_TAB_ID,
  addDaysIso,
  type Period,
} from '@/domain';
import {
  resolveNowSwipeNavigation,
  type SwipeDirection,
} from '../../../utils/now-swipe';
import type {
  EntityMenuState,
  LiveOpenEntry,
  RenamingTarget,
} from './now-view-types';

interface UseNowNavigationArgs {
  selectedDate: string;
  selectedPeriodId: string | null;
  todayIslamicDate: string | null;
  isStaleDate: boolean;
  fullDayMode: boolean;
  isMultiLiveView: boolean;
  isDailyWrapUpView: boolean;
  hasMultiLiveTab: boolean;
  activePeriodId: string | null;
  activeTimePeriodsCount: number;
  activeDailyGroupsCount: number;
  periods: Period[];
  orderedTabIds: Array<string | null>;
  liveOpenEntries: LiveOpenEntry[];
  renamingTarget: RenamingTarget | null;
  entityMenu: EntityMenuState | null;
  onSelectDate: (date: string) => void;
  onSelectPeriodId: (periodId: string | null) => void;
  onSelectDateAndPeriod: (date: string, periodId: string | null) => void;
  onResetToToday: () => void;
}

export function useNowNavigation({
  selectedDate,
  selectedPeriodId,
  todayIslamicDate,
  isStaleDate,
  fullDayMode,
  isMultiLiveView,
  isDailyWrapUpView,
  hasMultiLiveTab,
  activePeriodId,
  activeTimePeriodsCount,
  activeDailyGroupsCount,
  periods,
  orderedTabIds,
  liveOpenEntries,
  renamingTarget,
  entityMenu,
  onSelectDate,
  onSelectPeriodId,
  onSelectDateAndPeriod,
  onResetToToday,
}: UseNowNavigationArgs) {
  const periodStripRef = useRef<HTMLDivElement | null>(null);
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

  const registerFullDayPanelRef = useCallback(
    (periodId: string, el: HTMLElement | null) => {
      if (el) {
        fullDayPanelRefs.current.set(periodId, el);
      } else {
        fullDayPanelRefs.current.delete(periodId);
      }
    },
    [],
  );

  const scrollToFullDayPeriod = useCallback((periodId: string) => {
    const el = fullDayPanelRefs.current.get(periodId);
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const reduceMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({
      behavior: reduceMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  }, []);

  const handleReturnToLiveNow = useCallback(() => {
    if (fullDayMode) {
      const firstLiveId = liveOpenEntries[0]?.period.id;
      if (!isStaleDate && firstLiveId) {
        scrollToFullDayPeriod(firstLiveId);
      } else {
        pendingScrollToLiveRef.current = true;
      }
    }
    onResetToToday();
  }, [
    fullDayMode,
    isStaleDate,
    liveOpenEntries,
    onResetToToday,
    scrollToFullDayPeriod,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (renamingTarget !== null || entityMenu !== null) return;
      if (
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]',
        ) !== null
      ) {
        return;
      }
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
            : activePeriodId;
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
    activePeriodId,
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
    scrollToFullDayPeriod(firstLiveId);
  }, [
    fullDayMode,
    liveOpenEntries,
    scrollToFullDayPeriod,
    selectedDate,
    todayIslamicDate,
  ]);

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
  }, [
    activePeriodId,
    fullDayMode,
    isDailyWrapUpView,
    isMultiLiveView,
    selectedDate,
  ]);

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
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]',
        ) !== null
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

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const state = touchSwipeRef.current;
    if (!state || state.ignored || e.touches.length !== 1) return;
    const touch = e.touches[0]!;
    const dx = Math.abs(touch.clientX - state.startX);
    const dy = Math.abs(touch.clientY - state.startY);
    if (dy > 24 && dy > dx) {
      state.ignored = true;
    }
  }, []);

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

      const direction: SwipeDirection = dx > 0 ? 'next' : 'prev';
      const currentTabId = isMultiLiveView
        ? null
        : isDailyWrapUpView
          ? DAILY_WRAPUP_TAB_ID
          : activePeriodId;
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
      setSwipeFeedback((prev) => ({
        dir: direction,
        seq: (prev?.seq ?? 0) + 1,
      }));
      try {
        if (
          typeof navigator !== 'undefined' &&
          typeof navigator.vibrate === 'function'
        ) {
          navigator.vibrate(8);
        }
      } catch {
        // Ignore haptics unsupported
      }
    },
    [
      activePeriodId,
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
    activePeriodId,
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
    activeTimePeriodsCount,
    activeDailyGroupsCount,
    hasMultiLiveTab,
    updateStripFade,
  ]);

  return {
    periodStripRef,
    stripFade,
    swipeFeedback,
    updateStripFade,
    registerFullDayPanelRef,
    scrollToFullDayPeriod,
    handleReturnToLiveNow,
    handleTouchStart,
    handleTouchMove,
    handleTouchEnd,
    handleTouchCancel,
  };
}
