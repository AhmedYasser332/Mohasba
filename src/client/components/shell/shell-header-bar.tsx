'use client';

import React from 'react';
import type { Action, AuthUser } from '@/domain';
import type { OutboxItem } from '../../db/idb';
import type { AuthStatus } from '../../store/mohasba-provider';
import type { BellInboxTab } from '../bell-inbox';
import { CompactNowHeader } from './compact-now-header';
import type { ThemeMode } from './shell-nav-config';
import { TopBarHeader } from './top-bar-header';

export interface ShellHeaderBarProps {
  isCompactNow: boolean;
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
  onExpandToFull: () => void;
  onHideToTray: () => void;
  onToggleTheme: () => void;
  onNavigateHref: (href: string) => void;
  onTriggerManualSync: () => void;
  onRetryAttentionItem: (mutationId: string) => void;
  onExportAndDiscardItem: (mutationId: string) => void;
  onDiscardAttentionItem: (mutationId: string) => void;
}

export function ShellHeaderBar({
  isCompactNow,
  topBarRef,
  showWorkspaceViews,
  pageTitle,
  bellOpen,
  bellTab,
  setBellOpen,
  setBellTab,
  onOpenSidebar,
  onEnterCompactNow,
  onOpenAccountSettings,
  onOpenFeedback,
  onExpandToFull,
  onHideToTray,
  onNavigateHref,
  ...shared
}: ShellHeaderBarProps) {
  if (isCompactNow) {
    return (
      <CompactNowHeader
        {...shared}
        topBarRef={topBarRef}
        onOpenAccountSettings={onOpenAccountSettings}
        onExpandToFull={onExpandToFull}
        onHideToTray={onHideToTray}
      />
    );
  }

  return (
    <TopBarHeader
      {...shared}
      topBarRef={topBarRef}
      showWorkspaceViews={showWorkspaceViews}
      pageTitle={pageTitle}
      bellOpen={bellOpen}
      bellTab={bellTab}
      setBellOpen={setBellOpen}
      setBellTab={setBellTab}
      onOpenSidebar={onOpenSidebar}
      onEnterCompactNow={onEnterCompactNow}
      onOpenAccountSettings={onOpenAccountSettings}
      onOpenFeedback={onOpenFeedback}
      onNavigateHref={onNavigateHref}
    />
  );
}
