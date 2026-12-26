'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  addDaysIso,
  formatHijriDateAr,
  formatWhiteDayLabelAr,
  getHijriDateParts,
  getIsoDayOfWeek,
  parseIsoDateParts,
  type AppSettings,
  type HijriDateParts,
  type Period,
  type ResolvedPeriodWindow,
} from '@/domain';
import {
  ARABIC_NOUN_FORMS,
  formatArabicCount,
} from '../../../utils/arabic-plural';
import { formatArabicDateFull, formatHhmmInTz } from '../../cell-display';
import {
  IconChevronLeft,
  IconChevronRight,
  IconExpiredAlert,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import { CompactNowSubbar } from './compact-now-subbar';
import type { LiveOpenEntry } from './now-view-types';

interface NowViewHeaderProps {
  selectedDate: string;
  selectedPeriodId: string | null;
  todayIslamicDate: string | null;
  settings: AppSettings;
  weekDates: string[];
  isStaleDate: boolean;
  catchUpCount: number;
  fullDayMode: boolean;
  onSetFullDayMode: (fullDay: boolean) => void;
  dailyWrapUpTotalCount: number;
  dailyWrapUpRemainingCount: number;
  isDailyWrapUpView: boolean;
  isMultiLiveView: boolean;
  hasMultiLiveTab: boolean;
  liveOpenEntries: LiveOpenEntry[];
  nowRemainingOnly: boolean;
  onToggleNowRemainingOnly: () => void;
  showReturnToLiveBtn: boolean;
  isAwayFromLiveNow: boolean;
  onReturnToLiveNow: () => void;
  onOpenDailyWrapUp: (remainingOnly?: boolean) => void;
  onSelectDate: (date: string) => void;
  onSelectPeriodId: (periodId: string | null) => void;
  onNavigateToCatchUp: () => void;
  activeTimePeriods: Period[];
  activeDailyGroups: Period[];
  activePeriodId: string | null;
  openLivePeriodIds: ReadonlySet<string>;
  dayWindowsByPeriodId: ReadonlyMap<string, ResolvedPeriodWindow>;
  periodStripRef: React.RefObject<HTMLDivElement | null>;
  stripFade: { start: boolean; end: boolean };
  onStripScroll: () => void;
  onScrollToFullDayPeriod: (periodId: string) => void;
  onOpenPeriodContextMenu: (e: React.MouseEvent, period: Period) => void;
  isCompactNow?: boolean;
  compactResetToken?: number;
}

export function NowViewHeader({
  selectedDate,
  selectedPeriodId,
  todayIslamicDate,
  settings,
  weekDates,
  isStaleDate,
  catchUpCount,
  fullDayMode,
  onSetFullDayMode,
  dailyWrapUpTotalCount,
  dailyWrapUpRemainingCount,
  isDailyWrapUpView,
  isMultiLiveView,
  hasMultiLiveTab,
  liveOpenEntries,
  nowRemainingOnly,
  onToggleNowRemainingOnly,
  showReturnToLiveBtn,
  isAwayFromLiveNow,
  onReturnToLiveNow,
  onOpenDailyWrapUp,
  onSelectDate,
  onSelectPeriodId,
  onNavigateToCatchUp,
  activeTimePeriods,
  activeDailyGroups,
  activePeriodId,
  openLivePeriodIds,
  dayWindowsByPeriodId,
  periodStripRef,
  stripFade,
  onStripScroll,
  onScrollToFullDayPeriod,
  onOpenPeriodContextMenu,
  isCompactNow = false,
  compactResetToken = 0,
}: NowViewHeaderProps) {
  const showHijriDate = settings.show_hijri_date !== false;
  const hijriText = showHijriDate ? formatHijriDateAr(selectedDate) : null;
  const selectedHijriParts = useMemo(
    () => (showHijriDate ? getHijriDateParts(selectedDate) : null),
    [selectedDate, showHijriDate],
  );
  const compactScopeKey = `${isCompactNow ? 1 : 0}:${compactResetToken}`;
  const [compactDrawerState, setCompactDrawerState] = useState<{
    scopeKey: string;
    open: boolean;
  }>({ scopeKey: compactScopeKey, open: false });
  const compactFiltersOpen =
    isCompactNow &&
    compactDrawerState.scopeKey === compactScopeKey &&
    compactDrawerState.open;
  const setCompactFiltersOpen = useCallback(
    (open: boolean) => {
      setCompactDrawerState({ scopeKey: compactScopeKey, open });
    },
    [compactScopeKey],
  );
  const pendingScrollRafRef = useRef<number | null>(null);
  const dayStripRef = useRef<HTMLElement | null>(null);
  const lastScrolledDateRef = useRef<string | null>(null);

  useEffect(() => {
    if (isCompactNow && !compactFiltersOpen) {
      lastScrolledDateRef.current = null;
      return;
    }
    if (lastScrolledDateRef.current === selectedDate) return;
    const strip = dayStripRef.current;
    if (!strip || strip.scrollWidth <= strip.clientWidth + 2) return;
    const activeTile = strip.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!activeTile) return;
    const stripRect = strip.getBoundingClientRect();
    const tileRect = activeTile.getBoundingClientRect();
    const delta =
      tileRect.left +
      tileRect.width / 2 -
      (stripRect.left + stripRect.width / 2);
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    strip.scrollTo({
      left: strip.scrollLeft + delta,
      behavior: reduced ? 'auto' : 'smooth',
    });
    lastScrolledDateRef.current = selectedDate;
  }, [compactFiltersOpen, isCompactNow, selectedDate, weekDates.length]);

  useEffect(() => {
    return () => {
      if (
        pendingScrollRafRef.current !== null &&
        typeof cancelAnimationFrame === 'function'
      ) {
        cancelAnimationFrame(pendingScrollRafRef.current);
        pendingScrollRafRef.current = null;
      }
    };
  }, []);

  const handleSelectPeriodFromHeader = useCallback(
    (periodId: string | null) => {
      onSelectPeriodId(periodId);
      if (isCompactNow) {
        setCompactFiltersOpen(false);
      }
      if (periodId !== null && fullDayMode) {
        if (isCompactNow && typeof requestAnimationFrame === 'function') {
          if (
            pendingScrollRafRef.current !== null &&
            typeof cancelAnimationFrame === 'function'
          ) {
            cancelAnimationFrame(pendingScrollRafRef.current);
          }
          pendingScrollRafRef.current = requestAnimationFrame(() => {
            pendingScrollRafRef.current = null;
            onScrollToFullDayPeriod(periodId);
          });
        } else {
          onScrollToFullDayPeriod(periodId);
        }
      }
    },
    [
      fullDayMode,
      isCompactNow,
      onScrollToFullDayPeriod,
      onSelectPeriodId,
      setCompactFiltersOpen,
    ],
  );
  const whiteDaysByIso = useMemo(() => {
    const map = new Map<string, HijriDateParts>();
    if (!showHijriDate) return map;
    for (const iso of weekDates) {
      const parts = getHijriDateParts(iso);
      if (parts?.isWhiteDay) {
        map.set(iso, parts);
      }
    }
    return map;
  }, [showHijriDate, weekDates]);

  const headerFilterSections = (
    <>
      <div className="now-date-nav-bar" data-testid="now-date-nav-bar">
        <Tooltip
          content={AR_STRINGS.week.previousWeek}
          description="الانتقال لعرض أيام الأسبوع السابق"
        >
          <button
            type="button"
            className="now-date-nav-btn"
            aria-label={AR_STRINGS.week.previousWeek}
            onClick={() => onSelectDate(addDaysIso(selectedDate, -7))}
          >
            <IconChevronRight size="sm" />
          </button>
        </Tooltip>

        <div
          className="now-date-nav-center"
          data-testid={hijriText ? 'now-hijri-date' : 'now-gregorian-date'}
        >
          <span className="now-date-gregorian">
            {formatArabicDateFull(selectedDate)}
          </span>
          {hijriText && (
            <>
              <span className="now-date-sep" aria-hidden="true">
                —
              </span>
              <span className="now-date-hijri nums">{hijriText}</span>
            </>
          )}
          {selectedHijriParts?.isWhiteDay && (
            <span
              className="white-day-badge"
              data-testid="now-white-day-badge"
            >
              الأيام البيض
            </span>
          )}
        </div>

        <Tooltip
          content={AR_STRINGS.week.nextWeek}
          description="الانتقال لعرض أيام الأسبوع التالي"
        >
          <button
            type="button"
            className="now-date-nav-btn"
            aria-label={AR_STRINGS.week.nextWeek}
            onClick={() => onSelectDate(addDaysIso(selectedDate, 7))}
          >
            <IconChevronLeft size="sm" />
          </button>
        </Tooltip>
      </div>

      <div className="day-strip-bar">
        <section
          ref={dayStripRef}
          className="day-strip"
          aria-label="أيام الأسبوع"
        >
          {weekDates.map((d) => {
            const dow = getIsoDayOfWeek(d);
            const { day } = parseIsoDateParts(d);
            const isSelected = d === selectedDate;
            const isToday = d === todayIslamicDate;
            const whiteDay = whiteDaysByIso.get(d);
            const whiteDayLabel = whiteDay
              ? formatWhiteDayLabelAr(whiteDay)
              : null;
            return (
              <button
                key={d}
                type="button"
                className={`day-tile ${whiteDay ? 'is-white-day' : ''}`}
                data-white-day={whiteDay ? 'true' : undefined}
                title={whiteDayLabel ?? undefined}
                aria-label={
                  whiteDayLabel
                    ? `${formatArabicDateFull(d)} — ${whiteDayLabel}`
                    : formatArabicDateFull(d)
                }
                aria-pressed={isSelected}
                onClick={() => onSelectDate(d)}
              >
                <span className="day-tile-name">
                  {AR_STRINGS.week.weekdaysAr[dow]}
                </span>
                <span className="day-tile-num nums">{day}</span>
                {isToday || whiteDay ? (
                  <span className="day-tile-dots" aria-hidden="true">
                    {isToday && <span className="day-tile-dot" />}
                    {whiteDay && <span className="day-tile-white-dot" />}
                  </span>
                ) : (
                  <span className="day-tile-spacer" />
                )}
              </button>
            );
          })}
        </section>
      </div>

      {catchUpCount > 0 && settings.show_catchup_banner !== false && (
        <div
          className="catchup-bar"
          role="region"
          aria-label={AR_STRINGS.street.catchUpBannerTitle}
        >
          <span className="catchup-text">
            <IconExpiredAlert size="sm" />
            <span>
              لديك{' '}
              <strong className="nums">
                {formatArabicCount(catchUpCount, ARABIC_NOUN_FORMS.cell)}
              </strong>{' '}
              منتهية غير مسجلة خلال آخر 48 ساعة
            </span>
          </span>
          <button type="button" className="btn" onClick={onNavigateToCatchUp}>
            {AR_STRINGS.street.catchUpBannerCta}
          </button>
        </div>
      )}

      <div className="now-toolbar-row">
        <div className="now-toolbar-controls">
          <div
            className="now-mode-switch"
            role="group"
            aria-label="طريقة عرض فترات اليوم"
            data-testid="now-mode-toggle"
          >
            <Tooltip
              content="عرض فترة محددة"
              description="عرض فترة واحدة أو الفترات المفتوحة حالياً فقط"
              shortcutId="toggle_now_mode"
            >
              <button
                type="button"
                className={`now-mode-btn ${!fullDayMode ? 'is-active' : ''}`}
                data-testid="now-mode-single"
                aria-pressed={!fullDayMode}
                onClick={() => onSetFullDayMode(false)}
              >
                فترة محددة
              </button>
            </Tooltip>
            <Tooltip
              content="عرض اليوم كامل"
              description="عرض جميع فترات اليوم ومجموعاته في شاشة واحدة"
              shortcutId="toggle_now_mode"
            >
              <button
                type="button"
                className={`now-mode-btn ${fullDayMode ? 'is-active' : ''}`}
                data-testid="now-mode-fullday"
                aria-pressed={fullDayMode}
                onClick={() => onSetFullDayMode(true)}
              >
                اليوم كامل
              </button>
            </Tooltip>
          </div>

          {dailyWrapUpTotalCount > 0 && (
            <Tooltip
              content="أعمال اليوم المرنة (ختام اليوم)"
              description="الانتقال السريع لجميع الأعمال غير المقيدة بوقت لإتمام المتبقي منها"
            >
              <button
                type="button"
                className="now-wrapup-pill"
                data-testid="now-daily-wrapup-btn"
                data-tour="now-wrapup-pill"
                aria-pressed={isDailyWrapUpView}
                onClick={() => {
                  if (isCompactNow) setCompactFiltersOpen(false);
                  onOpenDailyWrapUp();
                }}
              >
                {dailyWrapUpRemainingCount > 0 ? (
                  <>
                    <span className="live-indicator" aria-hidden="true" />
                    <span className="nums">
                      أعمال اليوم ({dailyWrapUpRemainingCount} متبقي)
                    </span>
                  </>
                ) : (
                  <span className="nums">
                    ✓ أعمال اليوم ({dailyWrapUpTotalCount}/
                    {dailyWrapUpTotalCount})
                  </span>
                )}
              </button>
            </Tooltip>
          )}

          {!isDailyWrapUpView && (
            <Tooltip
              content="عرض المتبقي فقط"
              description="إخفاء الأعمال المسجّلة والتركيز على المتبقي فقط"
            >
              <button
                type="button"
                className={`now-wrapup-pill ${nowRemainingOnly ? 'is-active' : ''}`}
                data-testid="now-remaining-only-toggle"
                aria-pressed={nowRemainingOnly}
                onClick={onToggleNowRemainingOnly}
              >
                <span>المتبقي فقط</span>
              </button>
            </Tooltip>
          )}

          {showReturnToLiveBtn && (
            <Tooltip
              content={isAwayFromLiveNow ? 'العودة للآن' : 'الفترة الحالية'}
              description="الانتقال مباشرة إلى تاريخ اليوم والفترة المفتوحة الآن"
              shortcutId="jump_today"
            >
              <button
                type="button"
                className="btn now-return-live-btn"
                data-testid="now-return-live-btn"
                onClick={() => {
                  if (isCompactNow) setCompactFiltersOpen(false);
                  onReturnToLiveNow();
                }}
              >
                <span className="live-indicator" aria-hidden="true" />
                <span>
                  {isAwayFromLiveNow ? 'العودة للآن' : 'الفترة الحالية'}
                </span>
              </button>
            </Tooltip>
          )}
        </div>

        <div
          className={`period-strip-wrap ${stripFade.start ? 'fade-start' : ''} ${
            stripFade.end ? 'fade-end' : ''
          }`}
        >
          <div
            ref={periodStripRef}
            className="period-strip"
            role="tablist"
            aria-label="فترات اليوم والمجموعات"
            data-tour="now-period-strip"
            onScroll={onStripScroll}
          >
            {!fullDayMode && hasMultiLiveTab && (
              <Tooltip
                content="الفترات المفتوحة الآن"
                description="عرض جميع الفترات المتداخلة المفتوحة حالياً في وقت واحد"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="period-pill-live-all"
                  className="period-pill period-pill-live-all"
                  aria-selected={selectedPeriodId === null}
                  onClick={() => handleSelectPeriodFromHeader(null)}
                >
                  <span className="live-indicator" />
                  <span className="nums">
                    الآن ({liveOpenEntries.length})
                  </span>
                </button>
              </Tooltip>
            )}

            {activeTimePeriods.map((p) => {
              const isSelected =
                !fullDayMode &&
                !isMultiLiveView &&
                !isDailyWrapUpView &&
                activePeriodId === p.id;
              const isLive =
                selectedDate === todayIslamicDate &&
                openLivePeriodIds.has(p.id);
              const win = dayWindowsByPeriodId.get(p.id);
              const winDesc = win
                ? `النافذة: ${formatHhmmInTz(win.startInstant, settings.iana_timezone)} - ${formatHhmmInTz(win.endInstant, settings.iana_timezone)}`
                : 'فترة موقوتة';
              return (
                <Tooltip key={p.id} content={p.title} description={winDesc}>
                  <button
                    type="button"
                    role="tab"
                    className="period-pill"
                    aria-selected={isSelected}
                    onClick={() => handleSelectPeriodFromHeader(p.id)}
                    onContextMenu={(e) => onOpenPeriodContextMenu(e, p)}
                  >
                    {isLive && <span className="live-indicator" />}
                    <span>{p.title}</span>
                  </button>
                </Tooltip>
              );
            })}

            {activeTimePeriods.length > 0 && activeDailyGroups.length > 0 && (
              <span className="period-divider" aria-hidden="true" />
            )}

            {activeDailyGroups.length > 0 && dailyWrapUpTotalCount === 0 && (
              <Tooltip
                content="أعمال اليوم (ختام اليوم)"
                description="قائمة موحدة لجميع المجموعات اليومية المرنة غير المقيدة بوقت"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="period-pill-daily-wrapup"
                  data-tour="now-wrapup-pill"
                  className="period-pill now-wrapup-pill"
                  aria-selected={isDailyWrapUpView}
                  onClick={() => {
                    if (isCompactNow) setCompactFiltersOpen(false);
                    onOpenDailyWrapUp();
                  }}
                >
                  <span>أعمال اليوم</span>
                </button>
              </Tooltip>
            )}

            {activeDailyGroups.map((g) => {
              const isSelected =
                !fullDayMode &&
                !isMultiLiveView &&
                !isDailyWrapUpView &&
                activePeriodId === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  role="tab"
                  className="period-pill"
                  aria-selected={isSelected}
                  onClick={() => handleSelectPeriodFromHeader(g.id)}
                  onContextMenu={(e) => onOpenPeriodContextMenu(e, g)}
                >
                  <span>{g.title}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );

  return (
    <>
      {isStaleDate && (
        <div
          className="stale-date-banner"
          data-testid="stale-date-banner"
          role="region"
          aria-label="تنبيه التاريخ المحدد"
        >
          <span className="stale-date-text">
            أنت تسجّل ليوم{' '}
            <strong>{formatArabicDateFull(selectedDate)}</strong>
          </span>
          <Tooltip
            content="العودة لليوم"
            description="الانتقال مباشرة إلى تاريخ اليوم والفترة المفتوحة الآن"
            shortcutId="jump_today"
          >
            <button
              type="button"
              className="btn btn-live"
              data-testid="stale-date-reset-btn"
              onClick={onReturnToLiveNow}
            >
              العودة لليوم
            </button>
          </Tooltip>
        </div>
      )}

      {isCompactNow ? (
        <CompactNowSubbar
          selectedDate={selectedDate}
          hijriText={hijriText}
          selectedHijriParts={selectedHijriParts}
          isStaleDate={isStaleDate}
          showReturnToLiveBtn={showReturnToLiveBtn}
          isAwayFromLiveNow={isAwayFromLiveNow}
          showCatchUpBadge={
            catchUpCount > 0 && settings.show_catchup_banner !== false
          }
          catchUpCount={catchUpCount}
          compactFiltersOpen={compactFiltersOpen}
          onToggleFilters={() => setCompactFiltersOpen(!compactFiltersOpen)}
          onReturnToLive={() => {
            setCompactFiltersOpen(false);
            onReturnToLiveNow();
          }}
        >
          {headerFilterSections}
        </CompactNowSubbar>
      ) : (
        headerFilterSections
      )}
    </>
  );
}
