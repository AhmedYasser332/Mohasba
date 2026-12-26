'use client';

import React, { useEffect, useRef } from 'react';
import { AR_STRINGS, type Action, type AuthUser } from '@/domain';
import type { OutboxItem } from '../../db/idb';
import type { AuthStatus } from '../../store/mohasba-provider';
import {
  IconCross,
  IconExpandFull,
  IconMoon,
  IconRefresh,
  IconSun,
} from '../icons';
import { Tooltip } from '../tooltip';
import type { ThemeMode } from './shell-nav-config';

interface CompactNowHeaderProps {
  topBarRef: React.RefObject<HTMLElement | null>;
  authStatus: AuthStatus;
  currentUser: AuthUser | null;
  isOnline: boolean;
  isSyncing: boolean;
  manualSyncing: boolean;
  outboxLength: number;
  syncBadge: {
    state: 'synced' | 'syncing' | 'offline_pending' | 'attention_needed';
    activeCount: number;
    attentionCount: number;
  };
  syncLabel: string;
  lastSyncedLabel: string;
  syncPopoverOpen: boolean;
  setSyncPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  theme: ThemeMode;
  themeTooltipLabel: string;
  attentionItems: readonly OutboxItem[];
  actionsById: ReadonlyMap<string, Action>;
  onOpenAccountSettings?: () => void;
  onToggleTheme: () => void;
  onExpandToFull: () => void;
  onHideToTray: () => void;
  onTriggerManualSync: () => void;
  onRetryAttentionItem: (mutationId: string) => void;
  onExportAndDiscardItem: (mutationId: string) => void;
  onDiscardAttentionItem: (mutationId: string) => void;
}

export function CompactNowHeader({
  topBarRef,
  authStatus,
  currentUser,
  isOnline,
  isSyncing,
  manualSyncing,
  outboxLength,
  syncBadge,
  syncLabel,
  lastSyncedLabel,
  syncPopoverOpen,
  setSyncPopoverOpen,
  theme,
  themeTooltipLabel,
  attentionItems,
  actionsById,
  onOpenAccountSettings,
  onToggleTheme,
  onExpandToFull,
  onHideToTray,
  onTriggerManualSync,
  onRetryAttentionItem,
  onExportAndDiscardItem,
  onDiscardAttentionItem,
}: CompactNowHeaderProps) {
  const syncWrapRef = useRef<HTMLDivElement | null>(null);
  const syncBadgeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!syncPopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        syncWrapRef.current &&
        !syncWrapRef.current.contains(e.target as Node)
      ) {
        setSyncPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSyncPopoverOpen(false);
        syncBadgeBtnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [setSyncPopoverOpen, syncPopoverOpen]);

  return (
    <header
      ref={topBarRef}
      className="compact-now-header"
      data-testid="compact-now-header"
    >
      <div className="compact-now-header-inner">
        <div className="compact-now-start">
          <h1 className="compact-now-title">الآن</h1>
          {(authStatus === 'unlocked' || outboxLength > 0) && (
            <div className="compact-now-sync-wrap" ref={syncWrapRef}>
              <Tooltip
                content={syncLabel}
                description={`آخر مزامنة: ${lastSyncedLabel}`}
              >
                <button
                  ref={syncBadgeBtnRef}
                  type="button"
                  className="sync-btn sync-btn-compact compact-now-icon-btn"
                  data-testid="compact-sync-badge-btn"
                  data-sync={syncBadge.state}
                  aria-label={syncLabel}
                  aria-expanded={syncPopoverOpen}
                  aria-controls="sync-popover-panel"
                  onClick={() => setSyncPopoverOpen((prev) => !prev)}
                >
                  {syncBadge.state === 'syncing' ? (
                    <span className="sync-spinner" aria-hidden="true" />
                  ) : (
                    <span className="sync-dot" aria-hidden="true" />
                  )}
                  {syncBadge.state === 'offline_pending' &&
                    syncBadge.activeCount > 0 && (
                      <span className="sync-count-badge nums" aria-hidden="true">
                        {syncBadge.activeCount}
                      </span>
                    )}
                  {syncBadge.state === 'attention_needed' && (
                    <span className="sync-count-badge nums" aria-hidden="true">
                      {syncBadge.attentionCount > 0
                        ? syncBadge.attentionCount
                        : '!'}
                    </span>
                  )}
                </button>
              </Tooltip>

              {syncPopoverOpen && (
                <div id="sync-popover-panel" className="sync-popover compact-sync-popover">
                  <div className="sync-popover-head">
                    <div className="flex flex-col gap-0.5">
                      <strong className="text-sm">حالة المزامنة المحلية</strong>
                      {currentUser && (
                        <button
                          type="button"
                          className="btn-link text-start p-0 text-xs text-[var(--accent-live)] font-semibold hover:underline"
                          data-testid="compact-user-account-link"
                          onClick={() => {
                            setSyncPopoverOpen(false);
                            onExpandToFull();
                            onOpenAccountSettings?.();
                          }}
                        >
                          <bdi dir="ltr" className="nums">
                            @{currentUser.username}
                          </bdi>{' '}
                          — فتح الحساب
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="btn btn-icon"
                      aria-label="إغلاق"
                      onClick={() => {
                        setSyncPopoverOpen(false);
                        syncBadgeBtnRef.current?.focus();
                      }}
                    >
                      <IconCross size="sm" />
                    </button>
                  </div>
                  <div className="sync-popover-body">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-col gap-0.5">
                        <span className="panel-meta nums">الحالة: {syncLabel}</span>
                        <span className="panel-meta nums">
                          آخر مزامنة: {lastSyncedLabel}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        aria-busy={isSyncing || manualSyncing}
                        disabled={
                          !isOnline ||
                          isSyncing ||
                          manualSyncing ||
                          authStatus !== 'unlocked'
                        }
                        onClick={onTriggerManualSync}
                      >
                        {isSyncing || manualSyncing ? (
                          <span className="btn-spinner" aria-hidden="true" />
                        ) : (
                          <IconRefresh size="sm" />
                        )}
                        <span>مزامنة الآن</span>
                      </button>
                    </div>
                    {attentionItems.length === 0 ? (
                      <span className="panel-meta">
                        لا توجد عناصر متعثرة في طابور المزامنة.
                      </span>
                    ) : (
                      attentionItems.map((item) => {
                        const act = actionsById.get(item.action_id);
                        return (
                          <div key={item.mutation_id} className="attention-card">
                            <div className="flex items-center justify-between gap-2">
                              <strong>{act?.title ?? item.action_id}</strong>
                              <span className="nums">{item.log_date}</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                className="btn"
                                onClick={() => onRetryAttentionItem(item.mutation_id)}
                              >
                                {AR_STRINGS.sync.retryItem}
                              </button>
                              <button
                                type="button"
                                className="btn"
                                onClick={() =>
                                  onExportAndDiscardItem(item.mutation_id)
                                }
                              >
                                {AR_STRINGS.sync.exportAndDiscardItem}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger"
                                onClick={() =>
                                  onDiscardAttentionItem(item.mutation_id)
                                }
                              >
                                {AR_STRINGS.sync.discardItem}
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="compact-now-end">
          <Tooltip content={themeTooltipLabel}>
            <button
              type="button"
              className="btn btn-icon compact-now-icon-btn"
              data-testid="compact-theme-toggle-btn"
              aria-label={themeTooltipLabel}
              onClick={onToggleTheme}
            >
              {theme === 'light' ? <IconMoon size="sm" /> : <IconSun size="sm" />}
            </button>
          </Tooltip>

          <Tooltip
            content="توسيع للنافذة الكاملة"
            description="العودة للوضع الكامل مع حفظ تفضيلك للفتح القادم"
          >
            <button
              type="button"
              className="btn btn-icon compact-now-icon-btn"
              data-testid="compact-expand-full-btn"
              aria-label="توسيع للنافذة الكاملة"
              onClick={onExpandToFull}
            >
              <IconExpandFull size="sm" />
            </button>
          </Tooltip>

          <Tooltip
            content="إخفاء للصينية"
            description="إخفاء النافذة المصغّرة إلى صينية النظام"
            shortcut="Esc"
          >
            <button
              type="button"
              className="btn btn-icon compact-now-icon-btn"
              data-testid="compact-hide-tray-btn"
              aria-label="إخفاء للصينية"
              onClick={onHideToTray}
            >
              <IconCross size="sm" />
            </button>
          </Tooltip>
        </div>
      </div>
    </header>
  );
}
