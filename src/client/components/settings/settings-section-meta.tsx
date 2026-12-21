'use client';

import React from 'react';
import type { AlarmRule, AppSettings } from '@/domain';
import { HOME_VIEW_LABELS, type SettingsSectionKey } from './settings-nav-config';

export interface SettingsSectionMetaInput {
  settings: AppSettings | null;
  currentUser: { username?: string | null; google_linked?: boolean } | null;
  activePeriodsCount: number;
  activeActionsCount: number;
  alarmRules: readonly AlarmRule[];
  customShortcutsCount: number;
  attentionCount: number;
  notificationsConfigured: boolean;
}

export function renderSettingsNavMeta(
  key: SettingsSectionKey,
  ctx: SettingsSectionMetaInput,
): React.ReactNode {
  switch (key) {
    case 'periods':
      return (
        <span className="settings-nav-badge nums">{ctx.activePeriodsCount}</span>
      );
    case 'actions':
      return (
        <span className="settings-nav-badge nums">{ctx.activeActionsCount}</span>
      );
    case 'rollover':
      return ctx.settings?.city_name ? (
        <span className="settings-nav-badge">{ctx.settings.city_name}</span>
      ) : (
        <span className="settings-nav-badge">
          {ctx.settings?.rollover_mode === 'MIDNIGHT'
            ? '00:00'
            : ctx.settings?.rollover_mode === 'MAGHRIB'
              ? 'المغرب'
              : 'الفجر'}
        </span>
      );
    case 'alarms':
      return ctx.alarmRules.length > 0 ? (
        <span className="settings-nav-badge nums">{ctx.alarmRules.length}</span>
      ) : (
        <span
          className={`settings-status-dot ${ctx.settings?.prayer_quiet_enabled !== false ? 'is-on' : 'is-off'}`}
          aria-label={
            ctx.settings?.prayer_quiet_enabled !== false
              ? 'هدوء الصلوات مُفعّل'
              : 'هدوء الصلوات مُعطّل'
          }
        />
      );
    case 'notifications':
      return (
        <span
          className={`settings-status-dot ${ctx.notificationsConfigured ? 'is-on' : 'is-off'}`}
          aria-label={ctx.notificationsConfigured ? 'مُفعّل' : 'غير مُهيّأ'}
        />
      );
    case 'shortcuts':
      return ctx.customShortcutsCount > 0 ? (
        <span className="settings-nav-badge nums">
          {ctx.customShortcutsCount}
        </span>
      ) : null;
    case 'backup':
      return ctx.attentionCount > 0 ? (
        <span className="settings-nav-badge is-alert nums">
          {ctx.attentionCount}
        </span>
      ) : null;
    case 'account':
      return ctx.currentUser?.google_linked ? (
        <span className="settings-status-dot is-on" aria-label="Google مرتبط" />
      ) : null;
    case 'owner':
      return <span className="settings-nav-badge">مالك</span>;
    default:
      return null;
  }
}

export function renderSettingsPaneMeta(
  key: SettingsSectionKey,
  ctx: SettingsSectionMetaInput,
): React.ReactNode {
  switch (key) {
    case 'general':
      return (
        <span className="count-chip">
          الافتراضية:{' '}
          {HOME_VIEW_LABELS[ctx.settings?.default_home_view ?? 'now']}
        </span>
      );
    case 'periods':
      return (
        <span className="count-chip nums">{ctx.activePeriodsCount} نشطة</span>
      );
    case 'actions':
      return (
        <span className="count-chip nums">{ctx.activeActionsCount} عمل</span>
      );
    case 'rollover':
      return (
        <>
          <span className="count-chip">
            {ctx.settings?.rollover_mode === 'MIDNIGHT'
              ? 'منتصف الليل'
              : ctx.settings?.rollover_mode === 'MAGHRIB'
                ? 'من المغرب'
                : 'من الفجر'}
          </span>
          {ctx.settings?.city_name && (
            <span className="count-chip">{ctx.settings.city_name}</span>
          )}
        </>
      );
    case 'alarms':
      return (
        <>
          <span className="count-chip nums">{ctx.alarmRules.length} منبه</span>
          <span
            className={`rate-pill ${ctx.settings?.prayer_quiet_enabled !== false ? 'good' : 'warn'}`}
          >
            {ctx.settings?.prayer_quiet_enabled !== false
              ? 'هدوء الصلوات مُفعّل'
              : 'هدوء الصلوات مُعطّل'}
          </span>
        </>
      );
    case 'desktop':
      return <span className="count-chip">سطح المكتب</span>;
    case 'android':
      return <span className="count-chip">أندرويد</span>;
    case 'notifications':
      return (
        <span
          className={`rate-pill ${ctx.notificationsConfigured ? 'good' : 'warn'}`}
        >
          {ctx.notificationsConfigured ? 'مُفعّل' : 'غير مُهيّأ'}
        </span>
      );
    case 'shortcuts':
      return (
        <span className="count-chip nums">
          {ctx.customShortcutsCount > 0
            ? `${ctx.customShortcutsCount} مخصص`
            : 'الافتراضية'}
        </span>
      );
    case 'backup':
      return (
        <>
          {ctx.attentionCount > 0 && (
            <span className="count-chip alert nums">
              {ctx.attentionCount} تنبيه مزامنة
            </span>
          )}
          <span className="count-chip">JSON</span>
        </>
      );
    case 'account':
      return (
        <>
          {ctx.currentUser?.username && (
            <span className="count-chip">
              <bdi dir="ltr">@{ctx.currentUser.username}</bdi>
            </span>
          )}
          <span
            className={`rate-pill ${ctx.currentUser?.google_linked ? 'good' : 'warn'}`}
          >
            {ctx.currentUser?.google_linked ? 'Google مرتبط' : 'بدون Google'}
          </span>
        </>
      );
    case 'owner':
      return <span className="rate-pill good">مدير السيرفر</span>;
  }
}

export function formatSettingsMobileSummary(
  key: SettingsSectionKey,
  ctx: SettingsSectionMetaInput,
): React.ReactNode {
  switch (key) {
    case 'general':
      return `الشاشة الرئيسية: ${HOME_VIEW_LABELS[ctx.settings?.default_home_view ?? 'now']}`;
    case 'actions':
      return `${ctx.activeActionsCount} عمل نشط`;
    case 'periods':
      return `${ctx.activePeriodsCount} فترة ومجموعة نشطة`;
    case 'rollover': {
      const mode =
        ctx.settings?.rollover_mode === 'MIDNIGHT'
          ? 'منتصف الليل'
          : ctx.settings?.rollover_mode === 'MAGHRIB'
            ? 'من المغرب'
            : 'من الفجر';
      return ctx.settings?.city_name
        ? `${ctx.settings.city_name} · ${mode}`
        : mode;
    }
    case 'alarms': {
      const quiet =
        ctx.settings?.prayer_quiet_enabled !== false
          ? 'هدوء الصلوات مُفعّل'
          : 'هدوء الصلوات مُعطّل';
      return `${ctx.alarmRules.length} منبه · ${quiet}`;
    }
    case 'account':
      return ctx.currentUser?.username ? (
        <>
          <bdi dir="ltr">@{ctx.currentUser.username}</bdi>
          {ctx.currentUser.google_linked ? ' · Google مرتبط' : ''}
        </>
      ) : (
        'إدارة الهوية والأمان'
      );
    case 'desktop':
      return 'صينية النظام، التشغيل التلقائي، والصوت';
    case 'android':
      return 'موثوقية المنبهات، الويدجت، والتحديثات';
    case 'shortcuts':
      return ctx.customShortcutsCount > 0
        ? `${ctx.customShortcutsCount} اختصار مُخصّص`
        : 'الاختصارات الافتراضية';
    case 'backup':
      return ctx.attentionCount > 0
        ? `${ctx.attentionCount} تنبيه مزامنة · JSON`
        : 'تصدير واستيراد JSON والسجلات';
    case 'notifications':
      return ctx.notificationsConfigured
        ? 'إشعارات المتصفح مُفعّلة'
        : 'غير مُهيّأ بعد';
    case 'owner':
      return 'الدعوات والأعضاء وصحة الخادم';
  }
}
