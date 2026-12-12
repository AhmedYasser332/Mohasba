import { parseIsoDateParts } from './prayer-engine';

export interface HijriDateParts {
  day: number;
  month: number;
  monthName: string;
  year: number;
  /**
   * True for the recommended fasting White Days (13th, 14th, 15th of the Hijri month),
   * excluding Ramadan (month 9, obligatory fasting already active) and 13 Dhul-Hijjah
   * (month 12 day 13, the 3rd day of Ayyam al-Tashriq where fasting is prohibited).
   */
  isWhiteDay: boolean;
}

let cachedHijriFormatter: Intl.DateTimeFormat | null | undefined;
let cachedHijriNumericFormatter: Intl.DateTimeFormat | null | undefined;

const HIJRI_AR_LOCALES = [
  'ar-SA-u-ca-islamic-umalqura-nu-latn',
  'ar-SA-u-ca-islamic-nu-latn',
] as const;

const HIJRI_NUM_LOCALES = [
  'en-US-u-ca-islamic-umalqura-nu-latn',
  'en-US-u-ca-islamic-nu-latn',
] as const;

function createIslamicFormatter(
  locales: readonly string[],
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat | null {
  for (const locale of locales) {
    try {
      const formatter = new Intl.DateTimeFormat(locale, options);
      const calendar = formatter.resolvedOptions().calendar?.toLowerCase() ?? '';
      if (calendar.startsWith('islamic')) {
        return formatter;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function getHijriFormatter(): Intl.DateTimeFormat | null {
  if (cachedHijriFormatter !== undefined) {
    return cachedHijriFormatter;
  }
  cachedHijriFormatter = createIslamicFormatter(HIJRI_AR_LOCALES, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return cachedHijriFormatter;
}

function getHijriNumericFormatter(): Intl.DateTimeFormat | null {
  if (cachedHijriNumericFormatter !== undefined) {
    return cachedHijriNumericFormatter;
  }
  cachedHijriNumericFormatter = createIslamicFormatter(HIJRI_NUM_LOCALES, {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return cachedHijriNumericFormatter;
}

function normalizeAsciiDigits(raw: string): string {
  return raw.replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660));
}

/**
 * Extracts structured Hijri date parts (Umm al-Qura calendar) from an ISO date (`YYYY-MM-DD`),
 * including whether the date falls on the recommended White Days (`13`, `14`, `15` Hijri).
 * Returns `null` safely if `isoDate` is invalid or `Intl` Islamic calendar is unavailable.
 */
export function getHijriDateParts(isoDate: string): HijriDateParts | null {
  try {
    const { year, month, day } = parseIsoDateParts(isoDate);
    const numFormatter = getHijriNumericFormatter();
    const arFormatter = getHijriFormatter();
    if (!numFormatter) return null;
    // Anchor at 12:00 UTC so timezone offsets never drift the calendar day
    const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const numParts = numFormatter.formatToParts(date);
    const dayRaw = numParts.find((p) => p.type === 'day')?.value;
    const monthRaw = numParts.find((p) => p.type === 'month')?.value;
    const yearRaw = numParts.find((p) => p.type === 'year')?.value;
    if (!dayRaw || !monthRaw || !yearRaw) return null;

    const hDay = Number.parseInt(normalizeAsciiDigits(dayRaw), 10);
    const hMonth = Number.parseInt(normalizeAsciiDigits(monthRaw), 10);
    const hYear = Number.parseInt(normalizeAsciiDigits(yearRaw), 10);
    if (
      !Number.isFinite(hDay) ||
      !Number.isFinite(hMonth) ||
      !Number.isFinite(hYear) ||
      hDay < 1 ||
      hDay > 30 ||
      hMonth < 1 ||
      hMonth > 12
    ) {
      return null;
    }

    const monthName =
      arFormatter
        ?.formatToParts(date)
        .find((p) => p.type === 'month')
        ?.value.trim() ?? '';

    const isWhiteDay =
      (hDay === 13 || hDay === 14 || hDay === 15) &&
      hMonth !== 9 &&
      !(hMonth === 12 && hDay === 13);

    return {
      day: hDay,
      month: hMonth,
      monthName,
      year: hYear,
      isWhiteDay,
    };
  } catch {
    return null;
  }
}

export function isWhiteDayHijri(isoDate: string): boolean {
  return getHijriDateParts(isoDate)?.isWhiteDay ?? false;
}

export function formatWhiteDayLabelAr(parts: HijriDateParts): string {
  return parts.monthName
    ? `الأيام البيض (${parts.day} ${parts.monthName})`
    : `الأيام البيض (${parts.day} هـ)`;
}

/**
 * Formats a calendar ISO date (`YYYY-MM-DD`) into a subtle Arabic Hijri date
 * (Umm al-Qura calendar with Western numerals, zero external library weight).
 * Returns `null` safely if `isoDate` is invalid or `Intl` Islamic calendar is unavailable.
 */
export function formatHijriDateAr(isoDate: string): string | null {
  try {
    const { year, month, day } = parseIsoDateParts(isoDate);
    const formatter = getHijriFormatter();
    if (!formatter) return null;
    // Anchor at 12:00 UTC so timezone offsets never drift the calendar day
    const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const formatted = formatter.format(date).trim();
    return formatted.length > 0 ? formatted : null;
  } catch {
    return null;
  }
}
