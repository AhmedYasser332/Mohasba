'use client';

import React from 'react';
import {
  formatWhiteDayLabelAr,
  type HijriDateParts,
} from '@/domain';
import { formatArabicDateFull } from '../../cell-display';

interface CompactNowSubbarProps {
  selectedDate: string;
  hijriText: string | null;
  selectedHijriParts: HijriDateParts | null;
  isStaleDate: boolean;
  showReturnToLiveBtn: boolean;
  isAwayFromLiveNow: boolean;
  showCatchUpBadge: boolean;
  catchUpCount: number;
  compactFiltersOpen: boolean;
  onToggleFilters: () => void;
  onReturnToLive: () => void;
  children: React.ReactNode;
}

export function CompactNowSubbar({
  selectedDate,
  hijriText,
  selectedHijriParts,
  isStaleDate,
  showReturnToLiveBtn,
  isAwayFromLiveNow,
  showCatchUpBadge,
  catchUpCount,
  compactFiltersOpen,
  onToggleFilters,
  onReturnToLive,
  children,
}: CompactNowSubbarProps) {
  return (
    <>
      <div className="compact-now-subbar" data-testid="compact-now-subbar">
        <div className="compact-now-date-summary">
          <span className="compact-now-date-text">
            {hijriText
              ? `${formatArabicDateFull(selectedDate)} · ${hijriText}`
              : formatArabicDateFull(selectedDate)}
          </span>
          {selectedHijriParts?.isWhiteDay && (
            <span
              className="white-day-badge"
              data-testid="compact-now-white-day-badge"
              title={formatWhiteDayLabelAr(selectedHijriParts)}
            >
              الأيام البيض
            </span>
          )}
        </div>

        <div className="compact-now-subbar-actions">
          {!isStaleDate && showReturnToLiveBtn && (
            <button
              type="button"
              className="btn now-return-live-btn compact-now-live-btn"
              data-testid="compact-now-return-live-btn"
              onClick={onReturnToLive}
            >
              <span className="live-indicator" aria-hidden="true" />
              <span>
                {isAwayFromLiveNow ? 'العودة للآن' : 'الفترة الحالية'}
              </span>
            </button>
          )}

          <button
            type="button"
            className={`btn compact-now-filters-toggle ${compactFiltersOpen ? 'is-open' : ''}`}
            data-testid="compact-now-filters-toggle"
            aria-expanded={compactFiltersOpen}
            aria-controls="compact-now-filters-drawer"
            onClick={onToggleFilters}
          >
            <span>
              {compactFiltersOpen ? 'إخفاء الأيام والفترات' : 'الأيام والفترات'}
            </span>
            {showCatchUpBadge && (
              <span
                className="compact-now-catchup-badge nums"
                data-testid="compact-now-catchup-badge"
              >
                {catchUpCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {compactFiltersOpen && (
        <div
          id="compact-now-filters-drawer"
          className="compact-now-filters-drawer"
          data-testid="compact-now-filters-drawer"
        >
          {children}
        </div>
      )}
    </>
  );
}
