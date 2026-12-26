'use client';

import React from 'react';
import { AR_STRINGS, getShortcutDefinition, type AuthUser } from '@/domain';
import { IconKeyboard, IconLogOut, IconSidebar } from '../icons';
import { Tooltip } from '../tooltip';
import { NAV_ITEMS, renderNavIcon, type AppView } from './shell-nav-config';

interface DesktopSidebarRailProps {
  activeView: AppView;
  qadaaCount: number;
  currentUser: AuthUser | null;
  signingOut: boolean;
  feedbackEnabled?: boolean;
  feedbackUnreadCount?: number;
  onCollapseSidebar: () => void;
  onNavigate: (view: AppView) => void;
  onOpenAccountSettings?: () => void;
  onOpenShortcutsHelp: () => void;
  onOpenFeedback?: () => void;
  onSignOut: () => void;
}

export function DesktopSidebarRail({
  activeView,
  qadaaCount,
  currentUser,
  signingOut,
  feedbackEnabled = false,
  feedbackUnreadCount = 0,
  onCollapseSidebar,
  onNavigate,
  onOpenAccountSettings,
  onOpenShortcutsHelp,
  onOpenFeedback,
  onSignOut,
}: DesktopSidebarRailProps) {
  return (
    <aside className="desktop-rail" aria-label="التنقل الرئيسي">
      <div className="brand-block">
        <div>
          <span className="brand-title">{AR_STRINGS.app.name}</span>
          <p className="brand-note">محاسبة يومية وأسبوعية</p>
        </div>
        <Tooltip
          content="طي القائمة"
          description="إخفاء الشريط الجانبي لتوسيع مساحة العرض"
          shortcutId="toggle_sidebar"
        >
          <button
            type="button"
            className="btn btn-icon"
            aria-label="طي القائمة الجانبية"
            onClick={onCollapseSidebar}
          >
            <IconSidebar />
          </button>
        </Tooltip>
      </div>

      <nav className="rail-nav" data-tour="nav-main">
        {NAV_ITEMS.map((item) => {
          const isCurrent = activeView === item.id;
          const shortcutDef = getShortcutDefinition(item.shortcutId);
          return (
            <Tooltip
              key={item.id}
              content={item.desktopLabel}
              description={shortcutDef?.descriptionAr}
              shortcutId={item.shortcutId}
              placement="inline-end"
            >
              <button
                type="button"
                className="nav-btn"
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => onNavigate(item.id)}
              >
                <span className="nav-btn-label">
                  {renderNavIcon(item.id)}
                  <span>{item.desktopLabel}</span>
                </span>
                {item.id === 'qadaa' && qadaaCount > 0 && (
                  <span className="count-chip alert nums">{qadaaCount}</span>
                )}
              </button>
            </Tooltip>
          );
        })}
      </nav>

      <div className="rail-footer">
        {currentUser && (
          <Tooltip
            content="إعدادات الحساب والملف الشخصي"
            description="فتح صفحة الحساب والبيانات الشخصية مباشرة"
            placement="inline-end"
          >
            <button
              type="button"
              className="auth-user-pill-btn"
              data-testid="sidebar-user-badge"
              onClick={() => onOpenAccountSettings?.()}
            >
              <span className="panel-meta">الحساب</span>
              <bdi dir="ltr" className="nums font-semibold truncate">
                @{currentUser.username}
              </bdi>
            </button>
          </Tooltip>
        )}
        <Tooltip
          content="خريطة الاختصارات"
          description="عرض جميع اختصارات لوحة المفاتيح الحالية والمخصصة"
          shortcutId="open_shortcuts_help"
          placement="inline-end"
        >
          <button type="button" className="btn" onClick={onOpenShortcutsHelp}>
            <IconKeyboard size="sm" />
            <span>خريطة الاختصارات</span>
          </button>
        </Tooltip>
        {feedbackEnabled && onOpenFeedback && (
          <button
            type="button"
            className="btn min-h-[44px] flex items-center justify-between gap-2"
            data-testid="sidebar-feedback-btn"
            onClick={onOpenFeedback}
          >
            <span>إبلاغ / اقتراح</span>
            {feedbackUnreadCount > 0 && (
              <span className="count-chip alert nums">{feedbackUnreadCount}</span>
            )}
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={signingOut}
          aria-busy={signingOut}
          onClick={onSignOut}
        >
          {signingOut ? (
            <span className="btn-spinner" aria-hidden="true" />
          ) : (
            <IconLogOut size="sm" />
          )}
          <span>
            {signingOut ? 'جاري الخروج...' : AR_STRINGS.settings.signOutButton}
          </span>
        </button>
      </div>
    </aside>
  );
}
