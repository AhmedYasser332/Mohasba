'use client';

import React from 'react';
import { AR_STRINGS, isValidCalendarIsoDate } from '@/domain';
import {
  IconAnalytics,
  IconMatrix,
  IconNow,
  IconQadaa,
  IconSettings,
} from '../icons';

export type AppView = 'now' | 'week' | 'qadaa' | 'analytics' | 'settings';
export type ThemeMode = 'light' | 'dark';

export interface UrlParamsState {
  view: AppView;
  period: string | null;
  date: string | null;
  tab: string | null;
  section: string | null;
}

export const VALID_VIEWS = new Set<AppView>([
  'now',
  'week',
  'qadaa',
  'analytics',
  'settings',
]);

export const NOW_IDLE_SNAP_MS = 20 * 60 * 1000;

export function parseUrlParams(search: string): UrlParamsState {
  const params = new URLSearchParams(search);
  const rawView = params.get('view');
  const view: AppView =
    rawView && VALID_VIEWS.has(rawView as AppView)
      ? (rawView as AppView)
      : 'now';
  const rawDate = params.get('date');
  const date =
    rawDate && isValidCalendarIsoDate(rawDate) ? rawDate : null;
  return {
    view,
    period: params.get('period'),
    date,
    tab: params.get('tab'),
    section: params.get('section'),
  };
}

export function buildSearchString(state: UrlParamsState): string {
  const params = new URLSearchParams();
  if (state.view !== 'now') {
    params.set('view', state.view);
  }
  if (state.view === 'now') {
    if (state.period) params.set('period', state.period);
    if (state.date) params.set('date', state.date);
  } else if (state.view === 'qadaa' && state.tab) {
    params.set('tab', state.tab);
  } else if (state.view === 'settings' && state.section) {
    params.set('section', state.section);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '/';
}

export const NAV_ITEMS: ReadonlyArray<{
  id: AppView;
  shortcutId:
    | 'nav_now'
    | 'nav_week'
    | 'nav_qadaa'
    | 'nav_analytics'
    | 'nav_settings';
  mobileLabel: string;
  desktopLabel: string;
}> = [
  {
    id: 'now',
    shortcutId: 'nav_now',
    mobileLabel: AR_STRINGS.nav.now,
    desktopLabel: AR_STRINGS.nav.now,
  },
  {
    id: 'week',
    shortcutId: 'nav_week',
    mobileLabel: 'الجدول',
    desktopLabel: AR_STRINGS.nav.week,
  },
  {
    id: 'qadaa',
    shortcutId: 'nav_qadaa',
    mobileLabel: AR_STRINGS.nav.qadaa,
    desktopLabel: AR_STRINGS.nav.qadaa,
  },
  {
    id: 'analytics',
    shortcutId: 'nav_analytics',
    mobileLabel: AR_STRINGS.nav.analytics,
    desktopLabel: AR_STRINGS.nav.analytics,
  },
  {
    id: 'settings',
    shortcutId: 'nav_settings',
    mobileLabel: AR_STRINGS.nav.settings,
    desktopLabel: AR_STRINGS.nav.settings,
  },
];

export function renderNavIcon(id: AppView) {
  switch (id) {
    case 'now':
      return <IconNow />;
    case 'week':
      return <IconMatrix />;
    case 'qadaa':
      return <IconQadaa />;
    case 'analytics':
      return <IconAnalytics />;
    case 'settings':
      return <IconSettings />;
  }
}

export function formatLastSynced(iso: string | null): string {
  if (!iso) return 'لم تتم المزامنة بعد';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'لم تتم المزامنة بعد';
  const timeText = date.toLocaleTimeString('ar-EG-u-nu-latn', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) {
    return `اليوم ${timeText}`;
  }
  const dateText = date.toLocaleDateString('ar-EG-u-nu-latn', {
    month: 'short',
    day: 'numeric',
  });
  return `${dateText} ${timeText}`;
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

export function subscribeThemeChange(callback: () => void): () => void {
  if (
    typeof document === 'undefined' ||
    typeof MutationObserver === 'undefined'
  ) {
    return () => {};
  }
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.attributeName === 'data-theme') {
        callback();
        break;
      }
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  return () => observer.disconnect();
}

export function getThemeSnapshot(): ThemeMode {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export function getThemeServerSnapshot(): ThemeMode {
  return 'light';
}

export function selectActiveModalAnnouncement<
  TAnn extends {
    display_mode: string;
    dismissed_at?: string | null;
    created_at: string;
  },
>(params: {
  showWorkspaceViews: boolean;
  settingsCreatedAt?: string | null;
  actions: ReadonlyArray<{ created_at?: string | null }>;
  bellAnnouncements: readonly TAnn[];
}): TAnn | null {
  const { showWorkspaceViews, settingsCreatedAt, actions, bellAnnouncements } =
    params;
  if (!showWorkspaceViews) return null;
  let accountCreatedMs: number | null =
    settingsCreatedAt && Number.isFinite(Date.parse(settingsCreatedAt))
      ? Date.parse(settingsCreatedAt)
      : null;
  if (accountCreatedMs === null) {
    for (const act of actions) {
      if (!act.created_at) continue;
      const parsed = Date.parse(act.created_at);
      if (
        Number.isFinite(parsed) &&
        (accountCreatedMs === null || parsed < accountCreatedMs)
      ) {
        accountCreatedMs = parsed;
      }
    }
  }
  const modals = bellAnnouncements.filter((item) => {
    if (item.display_mode !== 'modal' || item.dismissed_at) return false;
    if (accountCreatedMs !== null) {
      const annCreatedMs = Date.parse(item.created_at);
      if (Number.isFinite(annCreatedMs) && annCreatedMs < accountCreatedMs) {
        return false;
      }
    }
    return true;
  });
  if (modals.length === 0) return null;
  return (
    [...modals].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ??
    null
  );
}
