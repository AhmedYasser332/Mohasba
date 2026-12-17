'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthStatus } from '../../store/mohasba-provider';
import { isTauriDesktopRuntime } from '../../runtime/tauri/tauri-invoke';
import {
  DEFAULT_DESKTOP_WINDOW_STATE,
  enterCompactNow,
  exitCompactNow,
  getDesktopWindowState,
  handleDesktopEscape,
  listenDesktopWindowState,
  setDesktopZoom,
  toggleDesktopFullscreen,
  type DesktopWindowState,
} from '../../runtime/tauri/tauri-window-controls';
import { requestNowFocusFirstUnlogged } from '../views/now-view/use-now-keyboard';
import { isEditableElement, type AppView } from './shell-nav-config';

const ZOOM_STEP_PERCENT = 10;
const MIN_ZOOM_PERCENT = 70;
const MODAL_OR_POPOVER_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-testid="tutorial-card"], #sync-popover-panel, .bell-popover, .modal-backdrop, .dialog-backdrop';

function broadcastWindowState(next: DesktopWindowState): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<DesktopWindowState>('mohasba:desktop-window-state', {
      detail: next,
    }),
  );
}

interface UseDesktopWindowControlsArgs {
  hydrated: boolean;
  authStatus: AuthStatus;
  settingsLoaded?: boolean;
  showWorkspaceViews: boolean;
  onNavigate: (view: AppView, tab?: string | null, section?: string | null) => void;
  onNavigateInternalHref: (href: string) => void;
  onTourNavigate: (view: AppView) => void;
}

/**
 * Unconditionally mounted desktop window ergonomics controller (Zoom, Fullscreen `F11`,
 * sole authoritative `Esc` handler, and stateful `CompactNow` overlay mode).
 * Active strictly inside Tauri v2 Desktop; safe zero-cost no-op on Web/PWA.
 */
export function useDesktopWindowControls({
  hydrated,
  authStatus,
  settingsLoaded = true,
  showWorkspaceViews,
  onNavigate,
  onNavigateInternalHref,
  onTourNavigate,
}: UseDesktopWindowControlsArgs) {
  const [windowState, setWindowState] = useState<DesktopWindowState>(
    DEFAULT_DESKTOP_WINDOW_STATE,
  );
  const stateRef = useRef<DesktopWindowState>(DEFAULT_DESKTOP_WINDOW_STATE);
  const prevModeRef = useRef<DesktopWindowState['mode']>('full');

  const commitState = useCallback((next: DesktopWindowState) => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = next.mode;
    stateRef.current = next;
    setWindowState(next);
    broadcastWindowState(next);
    if (prevMode !== 'compact_now' && next.mode === 'compact_now') {
      requestNowFocusFirstUnlogged();
    }
  }, []);

  // 1. Hydrate initial window state + subscribe to Rust `mohasba://window-state-changed`
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    void getDesktopWindowState()
      .then((initial) => {
        if (active && initial) {
          commitState(initial);
        }
      })
      .catch(() => {});

    void listenDesktopWindowState((next) => {
      if (active) {
        commitState(next);
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, [commitState]);

  // 2. Auth / Onboarding safety guard: never strand AuthGate or OnboardingWizard in CompactNow
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    const isResolvingWorkspace =
      authStatus === 'checking' ||
      (authStatus === 'unlocked' && !settingsLoaded);
    if (
      windowState.mode === 'compact_now' &&
      hydrated &&
      !isResolvingWorkspace &&
      !showWorkspaceViews
    ) {
      void exitCompactNow(false)
        .then((next) => commitState(next))
        .catch(() => {});
    }
  }, [
    authStatus,
    commitState,
    hydrated,
    settingsLoaded,
    showWorkspaceViews,
    windowState.mode,
  ]);

  // 3. Global Desktop keyboard (`F11`, `Ctrl/Cmd +/-/0`, sole `Esc`) & `Ctrl+Wheel` zoom
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;

    const applySteppedZoom = (delta: number) => {
      const cur = stateRef.current;
      const base =
        cur.mode === 'compact_now' ? cur.effectiveZoomPercent : cur.zoomPercent;
      const maxCap = cur.maxEffectiveZoomPercent;
      const nextTarget = Math.max(
        MIN_ZOOM_PERCENT,
        Math.min(maxCap, Math.round((base + delta) / 5) * 5),
      );
      if (cur.mode === 'compact_now' && nextTarget === cur.effectiveZoomPercent) {
        return;
      }
      if (cur.mode === 'full' && nextTarget === cur.zoomPercent) {
        return;
      }
      void setDesktopZoom(nextTarget)
        .then((updated) => commitState(updated))
        .catch(() => {});
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;

      // F11 toggles OS fullscreen (exits CompactNow cleanly in Rust if needed)
      if (e.code === 'F11' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        void toggleDesktopFullscreen().catch(() => {});
        return;
      }

      // Ctrl/Cmd + Equal/NumpadAdd / Minus/NumpadSubtract / Digit0/Numpad0 (reject Alt/AltGr)
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.code === 'Equal' || e.code === 'NumpadAdd') {
          e.preventDefault();
          applySteppedZoom(ZOOM_STEP_PERCENT);
          return;
        }
        if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          applySteppedZoom(-ZOOM_STEP_PERCENT);
          return;
        }
        if (e.code === 'Digit0' || e.code === 'Numpad0') {
          e.preventDefault();
          void setDesktopZoom(100)
            .then((updated) => commitState(updated))
            .catch(() => {});
          return;
        }
      }

      // Sole authoritative Desktop `Esc` handler (strictly after modals/popovers/inputs)
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (isEditableElement(e.target)) return;
        if (document.querySelector(MODAL_OR_POPOVER_SELECTOR)) return;
        e.preventDefault();
        void handleDesktopEscape().catch(() => {});
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.deltaY === 0) return;
      e.preventDefault();
      applySteppedZoom(e.deltaY < 0 ? ZOOM_STEP_PERCENT : -ZOOM_STEP_PERCENT);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: false });

    // Exit CompactNow cleanly if WebView2 Back/Forward (`popstate`) or notification deep-links
    // navigate to a non-`now` view
    const onPopState = () => {
      if (stateRef.current.mode !== 'compact_now') return;
      const view = new URLSearchParams(window.location.search).get('view');
      if (view && view !== 'now') {
        void exitCompactNow(false)
          .then((updated) => commitState(updated))
          .catch(() => {});
      }
    };
    const onNotificationNavigate = (ev: Event) => {
      if (stateRef.current.mode !== 'compact_now') return;
      const rawUrl = (ev as CustomEvent<{ url?: string }>).detail?.url ?? '';
      if (
        rawUrl.includes('view=week') ||
        rawUrl.includes('view=qadaa') ||
        rawUrl.includes('view=analytics') ||
        rawUrl.includes('view=settings')
      ) {
        void exitCompactNow(false)
          .then((updated) => commitState(updated))
          .catch(() => {});
      }
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener(
      'mohasba:notification-navigate',
      onNotificationNavigate,
    );

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener(
        'mohasba:notification-navigate',
        onNotificationNavigate,
      );
    };
  }, [commitState]);

  const handleEnterCompactNow = useCallback(
    (persistPref = true) => {
      if (!isTauriDesktopRuntime()) return;
      void enterCompactNow(persistPref)
        .then((next) => commitState(next))
        .catch(() => {});
    },
    [commitState],
  );

  const handleExitCompactNow = useCallback(
    (persistPref = true) => {
      if (!isTauriDesktopRuntime()) return;
      if (stateRef.current.mode !== 'compact_now' && !persistPref) return;
      void exitCompactNow(persistPref)
        .then((next) => commitState(next))
        .catch(() => {});
    },
    [commitState],
  );

  const isCompactNow =
    isTauriDesktopRuntime() &&
    windowState.mode === 'compact_now' &&
    showWorkspaceViews;

  const handleShellNavigate = useCallback(
    (view: AppView, tab?: string | null, section?: string | null) => {
      if (isCompactNow && view !== 'now') {
        handleExitCompactNow(false);
      }
      onNavigate(view, tab, section);
    },
    [handleExitCompactNow, isCompactNow, onNavigate],
  );

  const handleShellNavigateHref = useCallback(
    (href: string) => {
      if (
        isCompactNow &&
        (href.includes('view=week') ||
          href.includes('view=qadaa') ||
          href.includes('view=analytics') ||
          href.includes('view=settings'))
      ) {
        handleExitCompactNow(false);
      }
      onNavigateInternalHref(href);
    },
    [handleExitCompactNow, isCompactNow, onNavigateInternalHref],
  );

  const handleShellTourNavigate = useCallback(
    (view: AppView) => {
      if (isCompactNow && view !== 'now') {
        handleExitCompactNow(false);
      }
      onTourNavigate(view);
    },
    [handleExitCompactNow, isCompactNow, onTourNavigate],
  );

  return {
    windowState,
    isCompactNow,
    enterCompactNow: handleEnterCompactNow,
    exitCompactNow: handleExitCompactNow,
    handleShellNavigate,
    handleShellNavigateHref,
    handleShellTourNavigate,
  };
}
