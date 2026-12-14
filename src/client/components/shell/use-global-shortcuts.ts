'use client';

import { useEffect } from 'react';
import {
  matchesShortcutEvent,
  type KeyboardShortcutBinding,
  type KnownShortcutActionId,
} from '@/domain';
import {
  isEditableElement,
  type AppView,
  type UrlParamsState,
} from './shell-nav-config';

interface UseGlobalShortcutsParams {
  showWorkspaceViews: boolean;
  effectiveShortcuts: Record<KnownShortcutActionId, KeyboardShortcutBinding>;
  isCtrlCommaBoundElsewhere: boolean;
  effectiveUrlState: UrlParamsState;
  sidebarCollapsed: boolean;
  oneGlanceMode: boolean;
  todayIslamicDate: string | null;
  hasActiveUndoToast: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleTheme: () => void;
  triggerManualSync: (announce?: boolean) => Promise<void>;
  handleSetOneGlance: (enabled: boolean) => void;
  handleNavigate: (
    view: AppView,
    tab?: string | null,
    section?: string | null,
  ) => void;
  updateUrlState: (next: UrlParamsState, mode?: 'push' | 'replace') => void;
  handleUndoClick: () => Promise<void>;
  undoLastAction: () => Promise<unknown>;
  onOpenShortcutsHelp: () => void;
}

export function useGlobalShortcuts({
  showWorkspaceViews,
  effectiveShortcuts,
  isCtrlCommaBoundElsewhere,
  effectiveUrlState,
  sidebarCollapsed,
  oneGlanceMode,
  todayIslamicDate,
  hasActiveUndoToast,
  setSidebarCollapsed,
  toggleTheme,
  triggerManualSync,
  handleSetOneGlance,
  handleNavigate,
  updateUrlState,
  handleUndoClick,
  undoLastAction,
  onOpenShortcutsHelp,
}: UseGlobalShortcutsParams): void {
  useEffect(() => {
    if (!showWorkspaceViews) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.isComposing) return;
      if (isEditableElement(e.target)) return;
      if (
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]',
        ) !== null
      ) {
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.toggle_sidebar)) {
        e.preventDefault();
        setSidebarCollapsed(!sidebarCollapsed);
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.toggle_theme)) {
        e.preventDefault();
        toggleTheme();
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.sync_now)) {
        e.preventDefault();
        void triggerManualSync(true);
        return;
      }

      if (
        effectiveUrlState.view === 'now' &&
        matchesShortcutEvent(e, effectiveShortcuts.toggle_now_mode)
      ) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('mohasba:toggle-now-mode'));
        return;
      }

      if (
        effectiveUrlState.view === 'now' &&
        matchesShortcutEvent(e, effectiveShortcuts.now_bulk_mosque)
      ) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('mohasba:now-bulk-mosque'));
        return;
      }

      if (
        effectiveUrlState.view === 'now' &&
        matchesShortcutEvent(e, effectiveShortcuts.now_bulk_period)
      ) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('mohasba:now-bulk-period'));
        return;
      }

      if (
        effectiveUrlState.view === 'week' &&
        matchesShortcutEvent(e, effectiveShortcuts.toggle_one_glance)
      ) {
        e.preventDefault();
        handleSetOneGlance(!oneGlanceMode);
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.nav_now)) {
        e.preventDefault();
        handleNavigate('now');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_week)) {
        e.preventDefault();
        handleNavigate('week');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_qadaa)) {
        e.preventDefault();
        handleNavigate('qadaa');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_analytics)) {
        e.preventDefault();
        handleNavigate('analytics');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_settings)) {
        e.preventDefault();
        handleNavigate('settings');
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.jump_today)) {
        if (effectiveUrlState.view === 'now' && todayIslamicDate) {
          e.preventDefault();
          updateUrlState(
            {
              ...effectiveUrlState,
              view: 'now',
              date: null,
              period: null,
              section: null,
            },
            'replace',
          );
        } else if (effectiveUrlState.view === 'week') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('mohasba:jump-today'));
        }
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.undo)) {
        e.preventDefault();
        if (hasActiveUndoToast) {
          void handleUndoClick();
        } else {
          void undoLastAction();
        }
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.open_shortcuts_help)) {
        e.preventDefault();
        onOpenShortcutsHelp();
        return;
      }

      if (
        !isCtrlCommaBoundElsewhere &&
        e.code === 'Comma' &&
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey
      ) {
        e.preventDefault();
        handleNavigate('settings');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    effectiveShortcuts,
    effectiveUrlState,
    handleNavigate,
    handleSetOneGlance,
    handleUndoClick,
    hasActiveUndoToast,
    isCtrlCommaBoundElsewhere,
    oneGlanceMode,
    onOpenShortcutsHelp,
    setSidebarCollapsed,
    showWorkspaceViews,
    sidebarCollapsed,
    todayIslamicDate,
    toggleTheme,
    triggerManualSync,
    undoLastAction,
    updateUrlState,
  ]);
}
