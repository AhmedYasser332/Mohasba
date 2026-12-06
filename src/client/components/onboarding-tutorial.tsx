'use client';

import '../../app/ux-tutorial.css';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMohasba } from '../store/mohasba-provider';

export type TutorialAppView =
  | 'now'
  | 'week'
  | 'qadaa'
  | 'analytics'
  | 'settings';

export interface OnboardingTutorialProps {
  activeView: TutorialAppView;
  onNavigateView: (view: TutorialAppView) => void;
}

interface TutorialStep {
  id: string;
  view: TutorialAppView | null;
  targets: readonly string[];
  title: string;
  description: string;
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

const TUTORIAL_DISMISSED_KEY = 'mohasba.ui.tutorial-dismissed';
const START_TUTORIAL_EVENT = 'mohasba:start-tutorial';
const AUTO_OPEN_DELAY_MS = 450;
const MOBILE_BREAKPOINT_PX = 768;
const SPOTLIGHT_PADDING_PX = 6;
const VIEWPORT_MARGIN_PX = 16;
const CARD_GAP_PX = 14;

const QUICK_TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: 'welcome',
    view: 'now',
    targets: ['[data-tour="now-period-strip"]'],
    title: 'أهلاً بك في جدول المحاسبة',
    description:
      'يعرض هذا الشريط فترات اليوم الموقوتة بالصلوات مع الوقت المتبقي، بالإضافة لأورادك اليومية المرنة — ويعمل بسلاسة حتى دون إنترنت.',
  },
  {
    id: 'now-logging',
    view: 'now',
    targets: ['[data-tour="now-bulk-actions"]', 'main.workspace .panel'],
    title: 'سجّل أعمالك بضغطة واحدة',
    description:
      'اضغط (✓) عند إتمام العمل أو (✕) عند فواته، واضغط زر النقاط (⋯) لتحديد نسبة مئوية أو إضافة ملاحظة أو إعذار اليوم.',
  },
  {
    id: 'navigation',
    view: 'now',
    targets: [
      '[data-tour="nav-main"]',
      '.desktop-sidebar-trigger',
      '[data-tour="mobile-nav"]',
    ],
    title: 'استكشف بقية الأقسام وقتما تشاء',
    description:
      'من هنا تنتقل للجدول الأسبوعي والقضاء والإحصائيات والإعدادات — يمكنك إعادة الجولة الكاملة في أي وقت من الإعدادات.',
  },
];

const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: 'welcome',
    view: null,
    targets: [],
    title: 'مرحباً في جدول المحاسبة',
    description:
      'نظام محاسبة يومي وأسبوعي يبدأ يومه من الفجر، مصمّم لتسجيل أعمالك في أقل من ثلاث ثوانٍ والعمل بكفاءة حتى دون اتصال بالإنترنت.',
  },
  {
    id: 'navigation',
    view: null,
    targets: [
      '[data-tour="nav-main"]',
      '.desktop-sidebar-trigger',
      '[data-tour="mobile-nav"]',
    ],
    title: 'التنقل بين أقسام التطبيق',
    description:
      'انتقل بسرعة بين شاشة «الآن» للتسجيل الفوري، والجدول الأسبوعي للمراجعة الشاملة، والقضاء والاستدراك، والإحصائيات، والإعدادات.',
  },
  {
    id: 'now-periods',
    view: 'now',
    targets: ['[data-tour="now-period-strip"]'],
    title: 'صفحة «الآن» وشريط الفترات',
    description:
      'يعرض هذا الشريط فترات الصلوات الموقوتة مع شريط الوقت المتبقي، إلى جانب المجموعات اليومية المرنة التي لا ترتبط بوقت محدد.',
  },
  {
    id: 'now-logging',
    view: 'now',
    targets: ['[data-tour="now-bulk-actions"]', 'main.workspace .panel'],
    title: 'التسجيل السريع و«تم الكل»',
    description:
      'سجّل العمل بضغطة على (✓) أو (✕)، واضغط زر النقاط (⋯) لفتح المحرر التفصيلي وإضافة ملاحظة أو نسبة مئوية أو إعذار اليوم. كما يمكنك إنهاء أعمال الفترة دفعة واحدة بضغطة على «تم الكل».',
  },
  {
    id: 'now-wrapup',
    view: 'now',
    targets: ['[data-tour="now-wrapup-pill"]', '[data-tour="now-period-strip"]'],
    title: 'ختام اليوم (لمّ الأعمال المرنة)',
    description:
      'قبل النوم، يجمع تبويب «أعمال اليوم» كل الأعمال اليومية المرنة غير المربوطة بفترات والتي لم تُسجّل بعد في قائمة واحدة لتنهي يومك دون نسيان.',
  },
  {
    id: 'week-ledger',
    view: 'week',
    targets: [
      '[data-tour="week-toolbar"]',
      '[data-tour="week-normal-day-btn"]',
      '.week-toolbar',
    ],
    title: 'الجدول الأسبوعي و«يوم اعتيادي»',
    description:
      'راجع أسبوعك كاملاً في جدول عالي الكثافة، وفعّل وضع «نظرة واحدة» أو تنقّل بأسهم لوحة المفاتيح، واستخدم زر «يوم اعتيادي» لتسجيل أعمالك المعتادة بضغطة واحدة.',
  },
  {
    id: 'qadaa',
    view: 'qadaa',
    targets: [
      'main.workspace > section.panel > .panel-header',
      'main.workspace > section.panel',
    ],
    title: 'القضاء والاستدراك',
    description:
      'ما فاتك من فترات خلال آخر 48 ساعة يظهر في «الاستدراك» لتحدّث حالته، بينما يتجمع القضاء المفتوح للأعمال القابلة للقضاء لتسديدها وتخفيف رصيدها.',
  },
  {
    id: 'analytics',
    view: 'analytics',
    targets: [
      'main.workspace .view-stack > section.panel:first-child',
      '[data-testid="analytics-weak-spots"]',
      'main.workspace > section.panel',
    ],
    title: 'الإحصائيات ونقاط الضعف',
    description:
      'تابع التزامك خلال 7 أو 30 يوماً، وراقب ثبات الصلوات الأساسية ونقاط الضعف وتطور الأهداف الزمنية دون احتساب الأيام المعذورة أو الفارغة ضدك.',
  },
  {
    id: 'settings',
    view: 'settings',
    targets: [
      '.settings-rail',
      '.settings-pane-header',
      'main.workspace .panel',
    ],
    title: 'الإعدادات والاختصارات',
    description:
      'خصص الفترات والأعمال، واربط العمل الواحد بأكثر من فترة صلاة، واضبط فوارق المواقيت وتنبيهات ntfy واختصارات لوحة المفاتيح (؟). يمكنك إعادة هذه الجولة في أي وقت من «التفضيلات والعرض» أو نافذة «؟».',
  },
];

function readTutorialDismissed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(TUTORIAL_DISMISSED_KEY) !== null;
  } catch {
    return false;
  }
}

function markTutorialDismissed(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TUTORIAL_DISMISSED_KEY, '1');
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

function isElementVisible(el: HTMLElement): boolean {
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findStepTarget(selectors: readonly string[]): HTMLElement | null {
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (el instanceof HTMLElement && isElementVisible(el)) {
      return el;
    }
  }
  return null;
}

function measureSpotlightRect(el: HTMLElement): SpotlightRect | null {
  if (!el.isConnected || !isElementVisible(el)) return null;
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(4, rect.left - SPOTLIGHT_PADDING_PX);
  const top = Math.max(4, rect.top - SPOTLIGHT_PADDING_PX);
  const right = Math.min(vw - 4, rect.right + SPOTLIGHT_PADDING_PX);
  const bottom = Math.min(vh - 4, rect.bottom + SPOTLIGHT_PADDING_PX);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width < 8 || height < 8) return null;
  return { top, left, width, height, right, bottom };
}

function computeDesktopCardPosition(
  spotlight: SpotlightRect | null,
  cardWidth: number,
  cardHeight: number,
  vw: number,
  vh: number,
): FloatingPosition | null {
  if (!spotlight) return null;

  const maxLeft = vw - cardWidth - VIEWPORT_MARGIN_PX;
  const maxTop = vh - cardHeight - VIEWPORT_MARGIN_PX;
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

  // 5. Fallback for large full-height panels: anchor cleanly inside bottom-left corner
  return {
    top: clamp(vh - cardHeight - 24, VIEWPORT_MARGIN_PX, maxTop),
    left: VIEWPORT_MARGIN_PX,
  };
}

export function OnboardingTutorial({
  activeView,
  onNavigateView,
}: OnboardingTutorialProps) {
  const { hydrated, authStatus, currentUser, settings, periods, updateSettings } =
    useMohasba();
  const rawMaskId = useId();
  const maskId = `tutorial-mask-${rawMaskId.replace(/:/g, '')}`;
  const titleId = `${maskId}-title`;
  const descId = `${maskId}-desc`;

  const [isOpen, setIsOpen] = useState(false);
  const [tourMode, setTourMode] = useState<'quick' | 'full'>('quick');
  const [openedForUserId, setOpenedForUserId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const activeSteps = tourMode === 'quick' ? QUICK_TUTORIAL_STEPS : TUTORIAL_STEPS;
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
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const returnViewRef = useRef<TutorialAppView>('now');
  const activeViewRef = useRef<TutorialAppView>(activeView);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  const isWorkspaceReady =
    hydrated &&
    authStatus === 'unlocked' &&
    settings !== null &&
    settings.onboarding_completed === true;

  const currentUserId = currentUser?.id ?? null;
  useEffect(() => {
    autoTriggeredRef.current = false;
  }, [currentUserId, isWorkspaceReady]);

  const effectiveOpen =
    isOpen && isWorkspaceReady && openedForUserId === currentUserId;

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

  const openTour = useCallback(
    (mode: 'quick' | 'full' = 'quick') => {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      returnViewRef.current = activeViewRef.current;
      lastScrolledElRef.current = null;
      targetElRef.current = null;
      setTourMode(mode);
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
    },
    [currentUserId],
  );

  const closeAndPersist = useCallback(() => {
    markTutorialDismissed();
    setIsOpen(false);
    targetElRef.current = null;
    lastScrolledElRef.current = null;

    void updateSettings({ tutorial_completed_at: new Date().toISOString() });

    const restoreView = returnViewRef.current ?? 'now';
    if (activeViewRef.current !== restoreView) {
      onNavigateView(restoreView);
    }

    const prevFocus = previousFocusRef.current;
    previousFocusRef.current = null;
    if (prevFocus && prevFocus.isConnected) {
      window.requestAnimationFrame(() => {
        prevFocus.focus({ preventScroll: true });
      });
    }
  }, [onNavigateView, updateSettings]);

  const goNext = useCallback(() => {
    if (stepIndex >= activeSteps.length - 1) {
      closeAndPersist();
      return;
    }
    const nextStep = Math.min(stepIndex + 1, activeSteps.length - 1);
    setStepIndex(nextStep);
    setSpotlightState((prev) => ({
      ...prev,
      step: nextStep,
      rect: null,
      cardPos: null,
    }));
  }, [activeSteps.length, closeAndPersist, stepIndex]);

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

  // Auto-open ONCE (calm 3-step NowView quick tour) after 450ms settle delay when periods exist (NEW-03, NEW-P2-02)
  useEffect(() => {
    if (!isWorkspaceReady || effectiveOpen || autoTriggeredRef.current) return;
    if (!settings || settings.tutorial_completed_at !== null) return;
    if (periods.length === 0) return;
    if (readTutorialDismissed()) return;

    const timer = window.setTimeout(() => {
      if (autoTriggeredRef.current) return;
      if (document.querySelector('[role="dialog"], dialog[open]') !== null) {
        return;
      }
      autoTriggeredRef.current = true;
      openTour('quick');
    }, AUTO_OPEN_DELAY_MS);

    return () => window.clearTimeout(timer);
  }, [effectiveOpen, isWorkspaceReady, openTour, periods.length, settings]);

  // Listen for manual replay requests from Settings or Shortcuts Help (full 9-step tour)
  useEffect(() => {
    const onStartTutorial = () => {
      if (!isWorkspaceReady) return;
      autoTriggeredRef.current = true;
      openTour('full');
    };
    window.addEventListener(START_TUTORIAL_EVENT, onStartTutorial);
    return () => {
      window.removeEventListener(START_TUTORIAL_EVENT, onStartTutorial);
    };
  }, [isWorkspaceReady, openTour]);

  // Move focus into tutorial card when opened
  useEffect(() => {
    if (!effectiveOpen) return;
    const raf = window.requestAnimationFrame(() => {
      cardRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [effectiveOpen]);

  // Keyboard navigation + focus trap + shortcut isolation during active tour
  useEffect(() => {
    if (!effectiveOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Tab') {
        const card = cardRef.current;
        if (!card) return;
        const focusables = Array.from(
          card.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          e.preventDefault();
          card.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !card.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !card.contains(active)) {
          e.preventDefault();
          first.focus();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeAndPersist();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        goNext();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        goPrev();
        return;
      }
      if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        goNext();
        return;
      }
      if (e.key === ' ' && e.target instanceof HTMLButtonElement) {
        return;
      }
      // Block background app/grid shortcuts while spotlight modal is open
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [closeAndPersist, effectiveOpen, goNext, goPrev]);

  // Switch active view when the current step targets another view
  const currentStep = activeSteps[stepIndex] ?? activeSteps[0]!;
  useEffect(() => {
    if (!effectiveOpen) return;
    if (currentStep.view && activeView !== currentStep.view) {
      onNavigateView(currentStep.view);
    }
  }, [activeView, currentStep.view, effectiveOpen, onNavigateView]);

  // Resolve spotlight target, scroll smoothly into view, and lock highlight + card position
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

  const totalSteps = activeSteps.length;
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
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          e.stopPropagation();
        }
      }}
    >
      <svg className="tutorial-backdrop-svg" aria-hidden="true">
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            {spotlightRect && (
              <rect
                x={spotlightRect.left}
                y={spotlightRect.top}
                width={spotlightRect.width}
                height={spotlightRect.height}
                rx={8}
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          className="tutorial-backdrop-fill"
          mask={`url(#${maskId})`}
        />
      </svg>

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
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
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
