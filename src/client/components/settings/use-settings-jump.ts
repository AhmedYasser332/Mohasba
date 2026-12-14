'use client';

import { useEffect, useRef } from 'react';
import type { PendingSettingJump } from './settings-advanced-drawer';
import type { SettingsSectionKey } from './settings-nav-config';

interface UseSettingsJumpHighlightArgs {
  paneRef: React.RefObject<HTMLElement | null>;
  pendingJump: PendingSettingJump | null;
  activeSection: SettingsSectionKey;
  isCompactViewport: boolean;
  mobileView: 'home' | 'detail';
  clearPendingJump: (nonce?: number) => void;
}

const HIGHLIGHT_OBSERVER_TIMEOUT_MS = 4000;
const HIGHLIGHT_DURATION_MS = 2200;

/**
 * Single bounded highlight runner:
 * 1) Immediate synchronous querySelector
 * 2) Single requestAnimationFrame check
 * 3) Bounded (4s) MutationObserver over the active pane
 * Waits for lazy section chunks (`[aria-busy="true"]`) before settling section-level jumps,
 * and cleans up prior highlight timers cleanly on rapid re-jumps or unmount.
 */
export function useSettingsJumpHighlight({
  paneRef,
  pendingJump,
  activeSection,
  isCompactViewport,
  mobileView,
  clearPendingJump,
}: UseSettingsJumpHighlightArgs): void {
  const highlightCleanupRef = useRef<{
    timerId: number;
    el: HTMLElement;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (highlightCleanupRef.current) {
        window.clearTimeout(highlightCleanupRef.current.timerId);
        highlightCleanupRef.current.el.classList.remove('is-search-highlight');
        highlightCleanupRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!pendingJump) return;
    if (isCompactViewport && mobileView !== 'detail') return;
    if (typeof window === 'undefined') return;

    const jump = pendingJump;
    const selector =
      jump.targetSelector ??
      `[data-setting-id="${CSS.escape(jump.settingId)}"]`;
    let settled = false;
    let observer: MutationObserver | null = null;
    let timeoutId: number | null = null;

    const tryHighlight = (): boolean => {
      const root = paneRef.current;
      if (!root) return false;

      let matched: HTMLElement | null = null;
      if (root.matches(selector)) {
        // Wait for lazy chunk loading or nested drawer mount before settling on pane root
        if (root.querySelector('[aria-busy="true"]')) {
          return false;
        }
        if (jump.drawerId) {
          const drawerBody = root.querySelector<HTMLElement>(
            `[data-testid="settings-drawer-${CSS.escape(jump.drawerId)}-body"]`,
          );
          if (!drawerBody) return false;
          matched = drawerBody;
        } else {
          matched = root;
        }
      } else {
        matched = root.querySelector<HTMLElement>(selector);
      }
      if (!matched) return false;

      settled = true;
      const isRootMatch = matched === root;
      const highlightEl = isRootMatch
        ? root
        : (matched.closest<HTMLElement>(
            '.settings-row, .settings-group, .panel',
          ) ?? matched);
      const reducedMotion =
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (highlightCleanupRef.current) {
        window.clearTimeout(highlightCleanupRef.current.timerId);
        highlightCleanupRef.current.el.classList.remove('is-search-highlight');
        highlightCleanupRef.current = null;
      }

      highlightEl.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: isRootMatch ? 'start' : 'center',
      });
      highlightEl.classList.remove('is-search-highlight');
      void highlightEl.offsetWidth;
      highlightEl.classList.add('is-search-highlight');
      const cleanupTimerId = window.setTimeout(() => {
        highlightEl.classList.remove('is-search-highlight');
        if (highlightCleanupRef.current?.timerId === cleanupTimerId) {
          highlightCleanupRef.current = null;
        }
      }, HIGHLIGHT_DURATION_MS);
      highlightCleanupRef.current = {
        timerId: cleanupTimerId,
        el: highlightEl,
      };
      clearPendingJump(jump.nonce);
      return true;
    };

    if (tryHighlight()) return;

    const rafId = window.requestAnimationFrame(() => {
      if (settled || tryHighlight()) return;
      const root = paneRef.current;
      if (!root) {
        clearPendingJump(jump.nonce);
        return;
      }
      observer = new MutationObserver(() => {
        if (tryHighlight()) {
          observer?.disconnect();
          observer = null;
          if (timeoutId !== null) {
            window.clearTimeout(timeoutId);
            timeoutId = null;
          }
        }
      });
      observer.observe(root, { childList: true, subtree: true });
      timeoutId = window.setTimeout(() => {
        observer?.disconnect();
        observer = null;
        clearPendingJump(jump.nonce);
      }, HIGHLIGHT_OBSERVER_TIMEOUT_MS);
    });

    return () => {
      settled = true;
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  }, [
    activeSection,
    clearPendingJump,
    isCompactViewport,
    mobileView,
    paneRef,
    pendingJump,
  ]);
}
