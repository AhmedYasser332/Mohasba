import {
  computePrayerTimesForDay,
  type AppSettings,
  type Period,
  type PrayerAnchor,
  type PrayerTimesForDay,
} from '@/domain';
import { formatInstant12hAr } from '../../settings/period-schedule-fields';

export interface PeriodOffsetHint {
  shortLabel: string;
  tooltipTitle: string;
  tooltipDescription: string;
}

const ANCHOR_LABELS_AR: Record<PrayerAnchor, string> = {
  FAJR: 'الفجر',
  SUNRISE: 'الشروق',
  DHUHR: 'الظهر',
  ASR: 'العصر',
  MAGHRIB: 'المغرب',
  ISHA: 'العشاء',
  FIXED_TIME: 'وقت ثابت',
};

function anchorInstantForPrayer(
  anchor: PrayerAnchor,
  prayers: PrayerTimesForDay,
): number | null {
  switch (anchor) {
    case 'FAJR':
      return prayers.fajr;
    case 'SUNRISE':
      return prayers.sunrise;
    case 'DHUHR':
      return prayers.dhuhr;
    case 'ASR':
      return prayers.asr;
    case 'MAGHRIB':
      return prayers.maghrib;
    case 'ISHA':
      return prayers.isha;
    default:
      return null;
  }
}

function formatOffsetShort(anchor: PrayerAnchor, offsetMin: number): string {
  const label = ANCHOR_LABELS_AR[anchor];
  if (offsetMin > 0) return `${label} +${offsetMin}د`;
  if (offsetMin < 0) return `${label} −${Math.abs(offsetMin)}د`;
  return label;
}

function formatOffsetSentence(
  edge: 'تبدأ' | 'تنتهي',
  anchor: PrayerAnchor,
  offsetMin: number,
  prayers: PrayerTimesForDay,
  ianaTimezone: string,
): string | null {
  if (offsetMin === 0) return null;
  const label = ANCHOR_LABELS_AR[anchor];
  const abs = Math.abs(offsetMin);
  const direction = offsetMin > 0 ? 'بعد' : 'قبل';
  const instant = anchorInstantForPrayer(anchor, prayers);
  const timeSuffix =
    instant !== null
      ? ` (وقت ${label} ${formatInstant12hAr(instant, ianaTimezone)})`
      : '';
  return `${edge} ${direction} ${label} بـ ${abs} د${timeSuffix}`;
}

export function describePeriodWindowOffsetsAr(
  period: Period,
  settings: AppSettings,
  selectedDate: string,
): PeriodOffsetHint | null {
  if (period.side !== 'TIME_BOUND') return null;
  const startOff = period.start_offset_min ?? 0;
  const endOff = period.end_offset_min ?? 0;
  if (startOff === 0 && endOff === 0) return null;

  const prayers = computePrayerTimesForDay(selectedDate, settings);
  const shortParts: string[] = [];
  if (startOff !== 0 && period.start_anchor) {
    shortParts.push(formatOffsetShort(period.start_anchor, startOff));
  }
  if (endOff !== 0 && period.end_anchor) {
    shortParts.push(formatOffsetShort(period.end_anchor, endOff));
  }
  if (shortParts.length === 0) return null;

  const descParts: string[] = [];
  if (period.start_anchor) {
    const startDesc = formatOffsetSentence(
      'تبدأ',
      period.start_anchor,
      startOff,
      prayers,
      settings.iana_timezone,
    );
    if (startDesc) descParts.push(startDesc);
  }

  if (period.end_anchor) {
    const endDesc = formatOffsetSentence(
      'تنتهي',
      period.end_anchor,
      endOff,
      prayers,
      settings.iana_timezone,
    );
    if (endDesc) descParts.push(endDesc);
  }

  return {
    shortLabel: shortParts.join(' · '),
    tooltipTitle: 'إزاحة حدود هذه الفترة عن وقت الصلاة',
    tooltipDescription: `${descParts.join(' — ')}. يمكنك تعديلها من قائمة ⋮ أو ضبط مواقيت الصلاة في الإعدادات.`,
  };
}
