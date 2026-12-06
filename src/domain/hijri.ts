import { parseIsoDateParts } from './prayer-engine';

let cachedHijriFormatter: Intl.DateTimeFormat | null | undefined;

function getHijriFormatter(): Intl.DateTimeFormat | null {
  if (cachedHijriFormatter !== undefined) {
    return cachedHijriFormatter;
  }
  try {
    cachedHijriFormatter = new Intl.DateTimeFormat(
      'ar-SA-u-ca-islamic-umalqura-nu-latn',
      {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      },
    );
  } catch {
    try {
      cachedHijriFormatter = new Intl.DateTimeFormat(
        'ar-SA-u-ca-islamic-nu-latn',
        {
          day: 'numeric',
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        },
      );
    } catch {
      cachedHijriFormatter = null;
    }
  }
  return cachedHijriFormatter;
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
