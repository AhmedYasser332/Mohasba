'use client';

import React from 'react';
import { NAV_ITEMS, renderNavIcon, type AppView } from './shell-nav-config';

interface MobileBottomNavProps {
  activeView: AppView;
  qadaaCount: number;
  feedbackUnreadCount?: number;
  onNavigate: (view: AppView) => void;
}

export function MobileBottomNav({
  activeView,
  qadaaCount,
  feedbackUnreadCount = 0,
  onNavigate,
}: MobileBottomNavProps) {
  return (
    <nav
      className="mobile-nav"
      data-tour="mobile-nav"
      aria-label="التنقل السفلي"
    >
      {NAV_ITEMS.map((item) => {
        const isCurrent = activeView === item.id;
        return (
          <button
            key={item.id}
            type="button"
            className="mobile-nav-btn"
            aria-current={isCurrent ? 'page' : undefined}
            onClick={() => onNavigate(item.id)}
          >
            {renderNavIcon(item.id)}
            <span>{item.mobileLabel}</span>
            {item.id === 'qadaa' && qadaaCount > 0 && (
              <span className="mobile-badge nums">{qadaaCount}</span>
            )}
            {item.id === 'settings' && feedbackUnreadCount > 0 && (
              <span className="mobile-badge nums">{feedbackUnreadCount}</span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
