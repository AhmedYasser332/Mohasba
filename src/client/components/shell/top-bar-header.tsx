'use client';

import React, { useEffect, useRef } from 'react';
import { AR_STRINGS, type Action, type AuthUser } from '@/domain';
import type { OutboxItem } from '../../db/idb';
import type { AuthStatus } from '../../store/mohasba-provider';
import { BellInbox, type BellInboxTab } from '../bell-inbox';
import {
  IconCompactOverlay,
  IconCross,
  IconMoon,
  IconRefresh,
  IconSidebar,
  IconSun,
} from '../icons';
import { Tooltip } from '../tooltip';
import type { ThemeMode } from './shell-nav-config';

interface TopBarHeaderProps {
  topBarRef: React.RefObject<HTMLElement | null>;
  showWorkspaceViews: boolean;
  pageTitle: string;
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
  bellOpen: boolean;
  bellTab: BellInboxTab;
  setBellOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setBellTab: React.Dispatch<React.SetStateAction<BellInboxTab>>;
  theme: ThemeMode;
  themeTooltipLabel: string;
  attentionItems: readonly OutboxItem[];
  actionsById: ReadonlyMap<string, Action>;
  feedbackEnabled?: boolean;
  feedbackUnreadCount?: number;
  onOpenSidebar: () => void;
  onEnterCompactNow?: () => void;
  onOpenAccountSettings?: () => void;
  onOpenFeedback?: () => void;
  onToggleTheme: () => void;
  onNavigateHref: (href: string) => void;
  onTriggerManualSync: () => void;
  onRetryAttentionItem: (mutationId: string) => void;
  onExportAndDiscardItem: (mutationId: string) => void;
  onDiscardAttentionItem: (mutationId: string) => void;
}

export function TopBarHeader({
  topBarRef,
  showWorkspaceViews,
  pageTitle,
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
  bellOpen,
  bellTab,
  setBellOpen,
  setBellTab,
  theme,
  themeTooltipLabel,
  attentionItems,
  actionsById,
  feedbackEnabled = false,
  feedbackUnreadCount = 0,
  onOpenSidebar,
  onEnterCompactNow,
  onOpenAccountSettings,
  onOpenFeedback,
  onToggleTheme,
  onNavigateHref,
  onTriggerManualSync,
  onRetryAttentionItem,
  onExportAndDiscardItem,
  onDiscardAttentionItem,
}: TopBarHeaderProps) {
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
    <header className="top-bar" ref={topBarRef}>
      <div className="top-bar-inner">
        <div className="top-bar-start">
          {showWorkspaceViews && (
            <Tooltip
              content="فتح القائمة"
              description="إظهار الشريط الجانبي للتنقل السريع"
              shortcutId="toggle_sidebar"
            >
              <button
                type="button"
                className="btn btn-icon desktop-sidebar-trigger"
                aria-label="فتح القائمة الجانبية"
                onClick={onOpenSidebar}
              >
                <IconSidebar />
              </button>
            </Tooltip>
          )}
          <h1 className="page-heading">{pageTitle}</h1>
        </div>

        <div className="top-bar-end" ref={syncWrapRef}>
          {onEnterCompactNow && (
            <Tooltip
              content="الوضع العائم المصغّر"
              description="تحويل شاشة «الآن» إلى نافذة عائمة صغيرة فوق تطبيقاتك"
            >
              <button
                type="button"
                className="btn btn-icon min-h-[44px] min-w-[44px]"
                data-testid="enter-compact-now-btn"
                aria-label="الوضع العائم المصغّر"
                onClick={onEnterCompactNow}
              >
                <IconCompactOverlay size="sm" />
              </button>
            </Tooltip>
          )}

          {authStatus === 'unlocked' && (
            <Tooltip
              content="تحديث ومزامنة فورية"
              description="جلب أحدث التغييرات ومزامنة الأعمال (Ctrl+R)"
            >
              <button
                type="button"
                className="btn btn-icon min-h-[44px] min-w-[44px]"
                data-testid="quick-refresh-btn"
                aria-label="تحديث ومزامنة فورية"
                disabled={manualSyncing || isSyncing || !isOnline}
                onClick={onTriggerManualSync}
              >
                <IconRefresh
                  size="sm"
                  className={manualSyncing || isSyncing ? 'animate-spin' : undefined}
                />
              </button>
            </Tooltip>
          )}

          {(authStatus === 'unlocked' || outboxLength > 0) && (
            <Tooltip
              content={syncLabel}
              description={`آخر مزامنة: ${lastSyncedLabel} — ${isOnline ? 'متصل — اضغط للتفاصيل أو المزامنة' : 'غير متصل بالإنترنت'}`}
              shortcutId="sync_now"
            >
              <button
                ref={syncBadgeBtnRef}
                type="button"
                className="sync-btn sync-btn-compact"
                data-testid="sync-badge-btn"
                data-sync={syncBadge.state}
                aria-label={syncLabel}
                aria-expanded={syncPopoverOpen}
                aria-controls="sync-popover-panel"
                onClick={() => {
                  setBellOpen(false);
                  setSyncPopoverOpen((prev) => !prev);
                }}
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
          )}

          {showWorkspaceViews && (
            <BellInbox
              open={bellOpen}
              activeTab={bellTab}
              onOpenChange={(next) => {
                setBellOpen(next);
                if (next) {
                  setSyncPopoverOpen(false);
                }
              }}
              onTabChange={setBellTab}
              onNavigateHref={onNavigateHref}
            />
          )}

          <Tooltip
            content={themeTooltipLabel}
            description="التبديل بين الوضع النهاري الفاتح والوضع الليلي الداكن"
            shortcutId="toggle_theme"
          >
            <button
              type="button"
              className="btn btn-icon"
              data-testid="theme-toggle-btn"
              aria-label={themeTooltipLabel}
              onClick={onToggleTheme}
            >
              {theme === 'light' ? <IconMoon /> : <IconSun />}
            </button>
          </Tooltip>

          {syncPopoverOpen && (
            <div id="sync-popover-panel" className="sync-popover">
              <div className="sync-popover-head">
                <div className="flex flex-col gap-0.5">
                  <strong className="text-sm">حالة المزامنة المحلية</strong>
                  {currentUser && (
                    <button
                      type="button"
                      className="btn-link text-start p-0 text-xs text-[var(--accent-live)] font-semibold hover:underline"
                      data-testid="topbar-user-account-link"
                      onClick={() => {
                        setSyncPopoverOpen(false);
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
                <Tooltip
                  content="إغلاق"
                  description="إغلاق نافذة تفاصيل المزامنة"
                  shortcut="Esc"
                >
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
                </Tooltip>
              </div>

              <div className="sync-popover-body">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <span className="panel-meta nums">الحالة: {syncLabel}</span>
                    <span className="panel-meta nums">
                      آخر مزامنة: {lastSyncedLabel}
                    </span>
                  </div>
                  <Tooltip
                    content="مزامنة الآن"
                    description="إرسال التعديلات المحلية المعلّقة وجلب أحدث البيانات"
                    shortcutId="sync_now"
                  >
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
                      <span>
                        {isSyncing || manualSyncing
                          ? 'جاري المزامنة...'
                          : 'مزامنة الآن'}
                      </span>
                    </button>
                  </Tooltip>
                </div>

                {feedbackEnabled && onOpenFeedback && (
                  <button
                    type="button"
                    className="btn w-full min-h-[44px] flex items-center justify-between gap-2 mt-1"
                    data-testid="topbar-feedback-btn"
                    onClick={() => {
                      setSyncPopoverOpen(false);
                      onOpenFeedback();
                    }}
                  >
                    <span>إبلاغ عن مشكلة أو اقتراح</span>
                    {feedbackUnreadCount > 0 && (
                      <span className="count-chip alert nums">
                        {feedbackUnreadCount}
                      </span>
                    )}
                  </button>
                )}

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
                        {item.last_error && (
                          <span className="text-xs">{item.last_error}</span>
                        )}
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
      </div>
    </header>
  );
}
