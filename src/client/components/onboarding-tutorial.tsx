'use client';

import '../../app/ux-tutorial.css';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMohasba } from '../store/mohasba-provider';
import { isEditableElement } from './shell/shell-nav-config';
import {
  TUTORIAL_STEPS,
  type TutorialAppView,
} from './onboarding-tutorial-steps';

export type { TutorialAppView };

export interface OnboardingTutorialProps {
  activeView: TutorialAppView;
  onNavigateView: (view: TutorialAppView) => void;
  isCompactNow?: boolean;
}

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface FloatingPosition {
  top: number;
  left: number;
}

interface SpotlightState {
  step: number;
  rect: SpotlightRect | null;
  cardPos: FloatingPosition | null;
  cardH: number;
  isMobile: boolean;
}

const TUTORIAL_DISMISSED_PREFIX = 'mohasba.ui.tutorial-dismissed';
const START_TUTORIAL_EVENT = 'mohasba:start-tutorial';
const AUTO_OPEN_DELAY_MS = 450;
const MOBILE_BREAKPOINT_PX = 768;
const SPOTLIGHT_PADDING_PX = 6;
const VIEWPORT_MARGIN_PX = 16;
const CARD_GAP_PX = 14;

export function getTutorialDismissedKey(userId: string): string {
  return `${TUTORIAL_DISMISSED_PREFIX}:${userId}`;
}

export function triggerOnboardingTutorial(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(START_TUTORIAL_EVENT));
}

function readTutorialDismissed(userId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(getTutorialDismissedKey(userId)) === '1';
  } catch {
    return false;
  }
}

function markTutorialDismissed(userId: string | null): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(getTutorialDismissedKey(userId), '1');
  } catch {
    // Ignore restricted storage environments
  }
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    Number(style.opacity) === 0
  ) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findStepTarget(selectors: readonly string[]): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  for (const selector of selectors) {
    const matches = document.querySelectorAll<HTMLElement>(selector);
    for (const candidate of matches) {
      if (isElementVisible(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

function measureSpotlightRect(el: HTMLElement): SpotlightRect | null {
  const raw = el.getBoundingClientRect();
  if (raw.width <= 0 || raw.height <= 0) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = clamp(raw.left - SPOTLIGHT_PADDING_PX, 4, vw - 12);
  const top = clamp(raw.top - SPOTLIGHT_PADDING_PX, 4, vh - 12);
  const right = clamp(raw.right + SPOTLIGHT_PADDING_PX, left + 16, vw - 4);
  const bottom = clamp(raw.bottom + SPOTLIGHT_PADDING_PX, top + 16, vh - 4);
  return {
    top,
    left,
    right,
    bottom,
    width: Math.max(16, right - left),
    height: Math.max(16, bottom - top),
  };
}

function computeDesktopCardPosition(
  spotlight: SpotlightRect,
  cardWidth: number,
  cardHeight: number,
  vw: number,
  vh: number,
): FloatingPosition {
  const maxLeft = Math.max(VIEWPORT_MARGIN_PX, vw - cardWidth - VIEWPORT_MARGIN_PX);
  const maxTop = Math.max(VIEWPORT_MARGIN_PX, vh - cardHeight - VIEWPORT_MARGIN_PX);

  const centerLeft = clamp(
    spotlight.left + spotlight.width / 2 - cardWidth / 2,
    VIEWPORT_MARGIN_PX,
    maxLeft,
  );
  const centerTop = clamp(
    spotlight.top + spotlight.height / 2 - cardHeight / 2,
    VIEWPORT_MARGIN_PX,
    maxTop,
  );

  // 1. Below spotlight
  const belowTop = spotlight.bottom + CARD_GAP_PX;
  if (belowTop + cardHeight <= vh - VIEWPORT_MARGIN_PX) {
    return { top: belowTop, left: centerLeft };
  }

  // 2. Above spotlight
  const aboveTop = spotlight.top - CARD_GAP_PX - cardHeight;
  if (aboveTop >= VIEWPORT_MARGIN_PX) {
    return { top: aboveTop, left: centerLeft };
  }

  // 3. Inline-end in RTL (left side of spotlight)
  const leftSide = spotlight.left - CARD_GAP_PX - cardWidth;
  if (leftSide >= VIEWPORT_MARGIN_PX) {
    return { top: centerTop, left: leftSide };
  }

  // 4. Inline-start in RTL (right side of spotlight)
  const rightSide = spotlight.right + CARD_GAP_PX;
  if (rightSide + cardWidth <= vw - VIEWPORT_MARGIN_PX) {
    return { top: centerTop, left: rightSide };
  }

  // 5. Fallback for tall panels: non-obstructive bottom-left corner
  return {
    top: clamp(vh - cardHeight - 24, VIEWPORT_MARGIN_PX, maxTop),
    left: VIEWPORT_MARGIN_PX,
  };
}

function hasOpenInnerDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.querySelector('[role="dialog"], [aria-modal="true"], dialog[open]') !==
    null
  );
}

export function OnboardingTutorial({
  activeView,
  onNavigateView,
  isCompactNow = false,
}: OnboardingTutorialProps) {
  const { hydrated, authStatus, currentUser, settings, periods, updateSettings } =
    useMohasba();
  const rawId = useId();
  const baseId = `tutorial-${rawId.replace(/:/g, '')}`;
  const titleId = `${baseId}-title`;
  const descId = `${baseId}-desc`;

  const [isOpen, setIsOpen] = useState(false);
  const [openedForUserId, setOpenedForUserId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [spotlightState, setSpotlightState] = useState<SpotlightState>({
    step: 0,
    rect: null,
    cardPos: null,
    cardH: 240,
    isMobile: false,
  });

  const cardRef = useRef<HTMLDivElement | null>(null);
  const targetElRef = useRef<HTMLElement | null>(null);
  const lastScrolledElRef = useRef<HTMLElement | null>(null);
  const returnViewRef = useRef<TutorialAppView>('now');
  const activeViewRef = useRef<TutorialAppView>(activeView);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  const currentUserId = currentUser?.id ?? null;
  const isWorkspaceReady =
    hydrated &&
    authStatus === 'unlocked' &&
    Boolean(currentUserId) &&
    settings !== null &&
    settings.onboarding_completed === true;

  useEffect(() => {
    autoTriggeredRef.current = false;
  }, [currentUserId, isWorkspaceReady]);

  const effectiveOpen =
    isOpen &&
    isWorkspaceReady &&
    !isCompactNow &&
    openedForUserId !== null &&
    openedForUserId === currentUserId;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('mohasba:tutorial-open-change', {
        detail: { open: effectiveOpen },
      }),
    );
    return () => {
      if (effectiveOpen) {
        window.dispatchEvent(
          new CustomEvent('mohasba:tutorial-open-change', {
            detail: { open: false },
          }),
        );
      }
    };
  }, [effectiveOpen]);

  const openTour = useCallback(() => {
    if (!currentUserId) return;
    returnViewRef.current = activeViewRef.current;
    lastScrolledElRef.current = null;
    targetElRef.current = null;
    setSpotlightState({
      step: 0,
      rect: null,
      cardPos: null,
      cardH: 240,
      isMobile:
        typeof window !== 'undefined' &&
        window.innerWidth <= MOBILE_BREAKPOINT_PX,
    });
    setStepIndex(0);
    setOpenedForUserId(currentUserId);
    setIsOpen(true);
  }, [currentUserId]);

  const closeAndPersist = useCallback(() => {
    markTutorialDismissed(currentUserId);
    setIsOpen(false);
    targetElRef.current = null;
    lastScrolledElRef.current = null;

    void updateSettings({ tutorial_completed_at: new Date().toISOString() });

    const restoreView = returnViewRef.current ?? 'now';
    if (activeViewRef.current !== restoreView) {
      onNavigateView(restoreView);
    }
  }, [currentUserId, onNavigateView, updateSettings]);

  const goNext = useCallback(() => {
    if (stepIndex >= TUTORIAL_STEPS.length - 1) {
      closeAndPersist();
      return;
    }
    const nextStep = Math.min(stepIndex + 1, TUTORIAL_STEPS.length - 1);
    setStepIndex(nextStep);
    setSpotlightState((prev) => ({
      ...prev,
      step: nextStep,
      rect: null,
      cardPos: null,
    }));
  }, [closeAndPersist, stepIndex]);

  const goPrev = useCallback(() => {
    const prevStep = Math.max(stepIndex - 1, 0);
    setStepIndex(prevStep);
    setSpotlightState((prev) => ({
      ...prev,
      step: prevStep,
      rect: null,
      cardPos: null,
    }));
  }, [stepIndex]);

  // Auto-open ONCE on the unified full 9-step interactive tour for new accounts
  // (strictly suppressed in Desktop CompactNow and gated on hydrated currentUserId)
  useEffect(() => {
    if (
      !isWorkspaceReady ||
      !currentUserId ||
      isCompactNow ||
      effectiveOpen ||
      autoTriggeredRef.current
    ) {
      return;
    }
    if (!settings || settings.tutorial_completed_at !== null) return;
    if (periods.length === 0) return;
    if (readTutorialDismissed(currentUserId)) return;

    const timer = window.setTimeout(() => {
      if (autoTriggeredRef.current) return;
      if (hasOpenInnerDialog()) return;
      autoTriggeredRef.current = true;
      openTour();
    }, AUTO_OPEN_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [
    currentUserId,
    effectiveOpen,
    isCompactNow,
    isWorkspaceReady,
    openTour,
    periods.length,
    settings,
  ]);

  // Listen for manual replay requests from Settings or Shortcuts Help
  useEffect(() => {
    const onStartTutorial = () => {
      if (!isWorkspaceReady || isCompactNow) return;
      autoTriggeredRef.current = true;
      openTour();
    };
    window.addEventListener(START_TUTORIAL_EVENT, onStartTutorial);
    return () => {
      window.removeEventListener(START_TUTORIAL_EVENT, onStartTutorial);
    };
  }, [isCompactNow, isWorkspaceReady, openTour]);

  // Non-blocking keyboard support attached on `document` (bubble runs BEFORE `window`-level
  // Desktop Esc handler regardless of mount order; never locks Tab or app shortcuts).
  useEffect(() => {
    if (!effectiveOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        if (hasOpenInnerDialog() || isEditableElement(e.target)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeAndPersist();
        return;
      }

      if (hasOpenInnerDialog() || isEditableElement(e.target)) return;
      const insideGrid =
        e.target instanceof HTMLElement &&
        e.target.closest('[role="grid"], table, .week-grid') !== null;
      if (insideGrid) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goPrev();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [closeAndPersist, effectiveOpen, goNext, goPrev]);

  // Switch active view when advancing to a step in another view
  const currentStep = TUTORIAL_STEPS[stepIndex] ?? TUTORIAL_STEPS[0]!;
  useEffect(() => {
    if (!effectiveOpen) return;
    if (currentStep.view && activeView !== currentStep.view) {
      onNavigateView(currentStep.view);
    }
  }, [activeView, currentStep.view, effectiveOpen, onNavigateView]);

  // Resolve spotlight target, scroll smoothly into view, and keep ring + floating card synced
  useEffect(() => {
    if (!effectiveOpen) return;

    targetElRef.current = null;
    lastScrolledElRef.current = null;

    let rafId = 0;
    let settleRafId = 0;
    let settleUntil = 0;
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;

    const commitMeasurement = (resolved: HTMLElement | null) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const nextIsMobile = vw <= MOBILE_BREAKPOINT_PX;
      const rect = resolved ? measureSpotlightRect(resolved) : null;
      const cardEl = cardRef.current;
      const cardW = cardEl?.offsetWidth || 380;
      const cardH = cardEl?.offsetHeight || 240;
      const cardPos =
        !nextIsMobile && rect
          ? computeDesktopCardPosition(rect, cardW, cardH, vw, vh)
          : null;

      setSpotlightState({
        step: stepIndex,
        rect,
        cardPos,
        cardH,
        isMobile: nextIsMobile,
      });
    };

    const syncViewportAndRect = () => {
      if (disposed) return;
      const vw = window.innerWidth;
      const resolved = findStepTarget(currentStep.targets);
      if (resolved !== targetElRef.current) {
        targetElRef.current = resolved;
        resizeObserver?.disconnect();
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => {
            if (!disposed) {
              commitMeasurement(targetElRef.current);
            }
          });
          if (resolved) resizeObserver.observe(resolved);
          if (cardRef.current) resizeObserver.observe(cardRef.current);
          resizeObserver.observe(document.documentElement);
        }

        if (resolved && resolved !== lastScrolledElRef.current) {
          lastScrolledElRef.current = resolved;
          const style = window.getComputedStyle(resolved);
          if (style.position !== 'fixed') {
            const rawRect = resolved.getBoundingClientRect();
            const vh = window.innerHeight;
            const comfortTop = 64;
            const comfortBottom =
              vw <= MOBILE_BREAKPOINT_PX ? vh - 240 : vh - 80;
            if (rawRect.top < comfortTop || rawRect.bottom > comfortBottom) {
              const reduceMotion = window.matchMedia?.(
                '(prefers-reduced-motion: reduce)',
              ).matches;
              resolved.scrollIntoView({
                behavior: reduceMotion ? 'auto' : 'smooth',
                block: 'center',
                inline: 'nearest',
              });
              settleUntil = performance.now() + 480;
              const tickSettle = () => {
                if (disposed) return;
                commitMeasurement(targetElRef.current);
                if (performance.now() < settleUntil) {
                  settleRafId = window.requestAnimationFrame(tickSettle);
                }
              };
              window.cancelAnimationFrame(settleRafId);
              settleRafId = window.requestAnimationFrame(tickSettle);
            }
          }
        }
      }

      commitMeasurement(targetElRef.current);
    };

    const scheduleSync = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(syncViewportAndRect);
    };

    scheduleSync();
    const retryTimers = [
      window.setTimeout(syncViewportAndRect, 80),
      window.setTimeout(syncViewportAndRect, 260),
    ];

    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(() => {
        if (!targetElRef.current || !targetElRef.current.isConnected) {
          scheduleSync();
        }
      });
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    }

    window.addEventListener('resize', scheduleSync);
    window.addEventListener('scroll', scheduleSync, {
      capture: true,
      passive: true,
    });

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.cancelAnimationFrame(settleRafId);
      for (const timer of retryTimers) {
        window.clearTimeout(timer);
      }
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('scroll', scheduleSync, { capture: true });
    };
  }, [activeView, currentStep, effectiveOpen, stepIndex]);

  if (!effectiveOpen || typeof document === 'undefined') {
    return null;
  }

  const spotlightRect =
    spotlightState.step === stepIndex ? spotlightState.rect : null;
  const cardPos =
    spotlightState.step === stepIndex ? spotlightState.cardPos : null;
  const isMobile = spotlightState.isMobile;

  const totalSteps = TUTORIAL_STEPS.length;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === totalSteps - 1;
  const progressPct = Math.round(((stepIndex + 1) / totalSteps) * 100);
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const mobileSheetClearance = Math.max(220, spotlightState.cardH + 28);
  const isTopSheetOnMobile =
    isMobile &&
    spotlightRect !== null &&
    spotlightRect.bottom > vh - mobileSheetClearance &&
    spotlightRect.top > vh * 0.42;

  const isCenteredDesktop = !isMobile && (!spotlightRect || !cardPos);
  const cardStyle: React.CSSProperties | undefined =
    !isMobile && cardPos
      ? {
          top: `${Math.round(cardPos.top)}px`,
          left: `${Math.round(cardPos.left)}px`,
          right: 'auto',
          bottom: 'auto',
        }
      : undefined;

  return createPortal(
    <div
      className="tutorial-overlay"
      data-testid="onboarding-tutorial-overlay"
    >
      {spotlightRect && (
        <div
          className="tutorial-spotlight-ring"
          aria-hidden="true"
          style={{
            top: `${Math.round(spotlightRect.top)}px`,
            left: `${Math.round(spotlightRect.left)}px`,
            width: `${Math.round(spotlightRect.width)}px`,
            height: `${Math.round(spotlightRect.height)}px`,
          }}
        />
      )}

      <div
        ref={cardRef}
        role="region"
        aria-label="الجولة التعريفية"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="tutorial-card"
        className={`tutorial-card ${isCenteredDesktop ? 'is-centered' : ''} ${
          isTopSheetOnMobile ? 'is-top-sheet' : ''
        }`}
        style={cardStyle}
      >
        <div className="tutorial-card-head">
          <span
            className="tutorial-step-badge nums"
            data-testid="tutorial-step-counter"
          >
            <bdi dir="ltr">
              {stepIndex + 1} / {totalSteps}
            </bdi>
          </span>
          <button
            type="button"
            className="btn tutorial-btn tutorial-skip-btn"
            data-testid="tutorial-skip-btn"
            onClick={closeAndPersist}
          >
            تخطي
          </button>
        </div>

        <div className="tutorial-progress-track" aria-hidden="true">
          <div
            className="tutorial-progress-fill"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="tutorial-card-body">
          <h2 id={titleId} className="tutorial-card-title">
            {currentStep.title}
          </h2>
          <p id={descId} className="tutorial-card-desc">
            {currentStep.description}
          </p>
          {currentStep.actionHint && (
            <p className="tutorial-card-hint">{currentStep.actionHint}</p>
          )}
        </div>

        <div className="tutorial-card-foot">
          <button
            type="button"
            className="btn tutorial-btn"
            data-testid="tutorial-prev-btn"
            disabled={isFirst}
            onClick={goPrev}
          >
            السابق
          </button>

          <div className="tutorial-nav-actions">
            <button
              type="button"
              className="btn btn-live tutorial-btn"
              data-testid="tutorial-next-btn"
              onClick={goNext}
            >
              {isLast ? 'إنهاء' : 'التالي'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
