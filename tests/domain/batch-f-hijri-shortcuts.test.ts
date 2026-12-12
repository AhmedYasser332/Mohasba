import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYBOARD_SHORTCUTS,
  MATRIX_GRID_SHORTCUTS,
  findShortcutConflict,
  formatHijriDateAr,
  formatWhiteDayLabelAr,
  getHijriDateParts,
  isReservedGridShortcut,
  isWhiteDayHijri,
  type Period,
} from '@/domain';
import { formatArabicDateRange } from '@/client/components/cell-display';
import { resolveNowSwipeNavigation } from '@/client/utils/now-swipe';

describe('Batch F domain & client UX utilities', () => {
  describe('formatHijriDateAr (Q5)', () => {
    it('formats a valid ISO date into an Arabic Umm al-Qura Hijri string with Western digits', () => {
      const formatted = formatHijriDateAr('2026-03-01');
      expect(formatted).not.toBeNull();
      expect(formatted!.length).toBeGreaterThan(5);
      // Must contain Western ASCII digits (nu-latn), not Eastern Arabic-Indic digits
      expect(/[0-9]/.test(formatted!)).toBe(true);
      expect(/[٠-٩]/.test(formatted!)).toBe(false);
    });

    it('returns distinct strings for dates in different months and null for invalid input', () => {
      const a = formatHijriDateAr('2026-01-15');
      const b = formatHijriDateAr('2026-06-15');
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      expect(a).not.toBe(b);
      expect(formatHijriDateAr('not-a-date')).toBeNull();
    });
  });

  describe('getHijriDateParts & isWhiteDayHijri (QF-010)', () => {
    it('flags 13, 14, and 15 of regular Hijri months (e.g. Rajab 1448) as White Days', () => {
      // 2026-12-21..25 corresponds to 12..16 Rajab 1448 in Umm al-Qura
      expect(isWhiteDayHijri('2026-12-21')).toBe(false);
      for (const [iso, expectedDay] of [
        ['2026-12-22', 13],
        ['2026-12-23', 14],
        ['2026-12-24', 15],
      ] as const) {
        const parts = getHijriDateParts(iso);
        expect(parts).not.toBeNull();
        expect(parts?.day).toBe(expectedDay);
        expect(parts?.month).toBe(7);
        expect(parts?.isWhiteDay).toBe(true);
        expect(isWhiteDayHijri(iso)).toBe(true);
        expect(formatWhiteDayLabelAr(parts!)).toContain('الأيام البيض');
        expect(formatWhiteDayLabelAr(parts!)).toContain(String(expectedDay));
      }
      expect(isWhiteDayHijri('2026-12-25')).toBe(false);
    });

    it('excludes 13 Dhul-Hijjah (Ayyam al-Tashriq) while keeping 14 and 15 Dhul-Hijjah highlighted', () => {
      // 2026-05-30..2026-06-01 corresponds to 13..15 Dhul-Hijjah 1447
      const dhulHijjah13 = getHijriDateParts('2026-05-30');
      expect(dhulHijjah13?.month).toBe(12);
      expect(dhulHijjah13?.day).toBe(13);
      expect(dhulHijjah13?.isWhiteDay).toBe(false);
      expect(isWhiteDayHijri('2026-05-30')).toBe(false);

      expect(isWhiteDayHijri('2026-05-31')).toBe(true);
      expect(isWhiteDayHijri('2026-06-01')).toBe(true);
    });

    it('excludes Ramadan (month 9) and returns null/false safely on invalid dates', () => {
      // 2026-03-02 corresponds to 13 Ramadan 1447
      const ramadan13 = getHijriDateParts('2026-03-02');
      expect(ramadan13?.month).toBe(9);
      expect(ramadan13?.day).toBe(13);
      expect(ramadan13?.isWhiteDay).toBe(false);

      expect(getHijriDateParts('invalid')).toBeNull();
      expect(isWhiteDayHijri('invalid')).toBe(false);
    });
  });

  describe('MATRIX_GRID_SHORTCUTS & isReservedGridShortcut (UX-P3-02)', () => {
    it('exposes fixed matrix grid shortcuts for the ? help modal', () => {
      expect(MATRIX_GRID_SHORTCUTS.length).toBeGreaterThanOrEqual(5);
      expect(MATRIX_GRID_SHORTCUTS.some((s) => s.id === 'grid_escape')).toBe(
        true,
      );
      expect(MATRIX_GRID_SHORTCUTS.some((s) => s.id === 'grid_copy_paste')).toBe(
        true,
      );
    });

    it('blocks reserved clipboard & row-reorder shortcuts from being assigned', () => {
      expect(isReservedGridShortcut({ code: 'KeyC', ctrl: true })).toBe(true);
      expect(isReservedGridShortcut({ code: 'KeyV', ctrl: true })).toBe(true);
      expect(isReservedGridShortcut({ code: 'KeyX', ctrl: true })).toBe(true);
      expect(isReservedGridShortcut({ code: 'KeyA', ctrl: true })).toBe(true);
      expect(isReservedGridShortcut({ code: 'ArrowUp', alt: true })).toBe(true);
      expect(isReservedGridShortcut({ code: 'ArrowDown', alt: true })).toBe(
        true,
      );
      expect(isReservedGridShortcut({ code: 'KeyK', alt: true })).toBe(false);

      const conflict = findShortcutConflict(
        'nav_now',
        { code: 'KeyC', ctrl: true },
        DEFAULT_KEYBOARD_SHORTCUTS,
      );
      expect(conflict?.conflictingActionId).toBe('matrix_grid');
    });
  });

  describe('formatArabicDateRange year display (UX-P2-02)', () => {
    it('omits year when within referenceYear and includes year when non-current or cross-year', () => {
      const sameYear = formatArabicDateRange('2026-05-02', '2026-05-08', 2026);
      expect(sameYear).not.toContain('2026');

      const pastYear = formatArabicDateRange('2025-05-03', '2025-05-09', 2026);
      expect(pastYear).toContain('2025');

      const crossYear = formatArabicDateRange('2026-12-28', '2027-01-03', 2026);
      expect(crossYear).toContain('2026');
      expect(crossYear).toContain('2027');
    });
  });

  describe('resolveNowSwipeNavigation overlapping live-period chronology (UX-05)', () => {
    const makePeriod = (id: string, sort_order: number): Period => ({
      id,
      title: id,
      side: 'TIME_BOUND',
      sort_order,
      start_anchor: 'FAJR',
      start_offset_min: 0,
      start_fixed_hhmm: null,
      end_anchor: 'SUNRISE',
      end_offset_min: 0,
      end_fixed_hhmm: null,
      ntfy_enabled: true,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 20,
      active_from: '2026-01-01',
      archived_at: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });

    const periods: Period[] = [
      makePeriod('fajr', 1),
      makePeriod('duha', 2),
      makePeriod('dhuhr', 3),
      makePeriod('asr', 4),
    ];

    it('moves to the period before the earliest live period on prev and after the latest on next', () => {
      const orderedTabIds: Array<string | null> = [
        null,
        'fajr',
        'duha',
        'dhuhr',
        'asr',
      ];

      const prevTarget = resolveNowSwipeNavigation({
        selectedDate: '2026-05-10',
        currentTabId: null,
        orderedTabIds,
        periods,
        direction: 'prev',
        fullDayMode: false,
        livePeriodIds: ['duha', 'dhuhr'],
      });
      expect(prevTarget).toEqual({
        date: '2026-05-10',
        periodId: 'fajr',
        crossedDay: false,
      });

      const nextTarget = resolveNowSwipeNavigation({
        selectedDate: '2026-05-10',
        currentTabId: null,
        orderedTabIds,
        periods,
        direction: 'next',
        fullDayMode: false,
        livePeriodIds: ['duha', 'dhuhr'],
      });
      expect(nextTarget).toEqual({
        date: '2026-05-10',
        periodId: 'asr',
        crossedDay: false,
      });
    });

    it('crosses to yesterday when earliest live period is the first tab', () => {
      const orderedTabIds: Array<string | null> = [
        null,
        'fajr',
        'duha',
        'dhuhr',
        'asr',
      ];
      const prevTarget = resolveNowSwipeNavigation({
        selectedDate: '2026-05-10',
        currentTabId: null,
        orderedTabIds,
        periods,
        direction: 'prev',
        fullDayMode: false,
        livePeriodIds: ['fajr', 'duha'],
      });
      expect(prevTarget).toEqual({
        date: '2026-05-09',
        periodId: 'asr',
        crossedDay: true,
      });
    });
  });
});
