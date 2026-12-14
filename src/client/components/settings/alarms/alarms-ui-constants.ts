import {
  ALL_DAYS_OF_WEEK,
  BUNDLED_NATURAL_SOUNDS,
  getBundledNaturalSound,
  isBundledNaturalSoundId,
  type AlarmAlertStyle,
  type AlarmPrayerAnchor,
  type AlarmRule,
  type AlarmSoundId,
  type AlarmTargetDevices,
  type NaturalSoundCategory,
  type Period,
  type QuietBehavior,
  type QuietPrayerKey,
} from '@/domain';

export const QUIET_PRAYER_LABELS_AR: Record<QuietPrayerKey, string> = {
  fajr: 'الفجر',
  dhuhr: 'الظهر',
  asr: 'العصر',
  maghrib: 'المغرب',
  isha: 'العشاء',
};

export const ALARM_PRAYER_ANCHOR_OPTIONS: ReadonlyArray<{
  value: AlarmPrayerAnchor;
  label: string;
}> = [
  { value: 'FAJR', label: 'صلاة الفجر' },
  { value: 'SUNRISE', label: 'الشروق' },
  { value: 'DHUHR', label: 'صلاة الظهر' },
  { value: 'ASR', label: 'صلاة العصر' },
  { value: 'MAGHRIB', label: 'صلاة المغرب' },
  { value: 'ISHA', label: 'صلاة العشاء' },
];

export const ALARM_PRAYER_ANCHOR_LABELS_AR: Record<AlarmPrayerAnchor, string> = {
  FAJR: 'صلاة الفجر',
  SUNRISE: 'الشروق',
  DHUHR: 'صلاة الظهر',
  ASR: 'صلاة العصر',
  MAGHRIB: 'صلاة المغرب',
  ISHA: 'صلاة العشاء',
};

/** Arabic week display order (Saturday=6 through Friday=5) matching JS `getDay()`. */
export const WEEKDAY_CHIPS: ReadonlyArray<{ day: number; shortAr: string; fullAr: string }> = [
  { day: 6, shortAr: 'سبت', fullAr: 'السبت' },
  { day: 0, shortAr: 'أحد', fullAr: 'الأحد' },
  { day: 1, shortAr: 'إثنين', fullAr: 'الإثنين' },
  { day: 2, shortAr: 'ثلاثاء', fullAr: 'الثلاثاء' },
  { day: 3, shortAr: 'أربعاء', fullAr: 'الأربعاء' },
  { day: 4, shortAr: 'خميس', fullAr: 'الخميس' },
  { day: 5, shortAr: 'جمعة', fullAr: 'الجمعة' },
];

export const QUIET_BEHAVIOR_LABELS_AR: Record<QuietBehavior, string> = {
  defer: 'تأجيل لما بعد انتهاء الهدوء',
  skip: 'كتم وتخطي المنبه',
};

export const QUIET_BEHAVIOR_SHORT_AR: Record<QuietBehavior, string> = {
  defer: 'تأجيل',
  skip: 'تخطي',
};

export const ALERT_STYLE_LABELS_AR: Record<AlarmAlertStyle, string> = {
  gentle: 'تذكير هادئ (~3 ثوانٍ)',
  alarm: 'منبه مستمر + غفوة',
};

export const TARGET_DEVICES_LABELS_AR: Record<AlarmTargetDevices, string> = {
  all: 'كل الأجهزة',
  desktop: 'سطح المكتب فقط',
  mobile: 'الموبايل فقط',
};

export const SOUND_CATEGORY_ORDER: readonly NaturalSoundCategory[] = [
  'water',
  'rain',
  'wood_stone',
  'wind_air',
];

export const SOUND_CATEGORY_LABELS_AR: Record<NaturalSoundCategory, string> = {
  water: 'أصوات المياه',
  rain: 'أصوات المطر',
  wood_stone: 'خشب وحصى وورق',
  wind_air: 'نسيم وهواء',
};

export function getSoundsGroupedByCategory() {
  return SOUND_CATEGORY_ORDER.map((category) => ({
    category,
    labelAr: SOUND_CATEGORY_LABELS_AR[category],
    sounds: BUNDLED_NATURAL_SOUNDS.filter((s) => s.category === category),
  }));
}

export function getAlarmSoundLabelAr(soundId: AlarmSoundId): string {
  if (soundId === 'silent') return 'صامت (بدون صوت)';
  if (soundId === 'custom_local') return 'ملف محلي مخصص';
  if (isBundledNaturalSoundId(soundId)) {
    return getBundledNaturalSound(soundId).labelAr;
  }
  return 'قطرة ماء هادئة';
}

export function formatOffsetAr(offsetMin: number): string {
  if (offsetMin === 0) return 'عند الموعد تماماً';
  if (offsetMin > 0) return `بعد ${offsetMin} دقيقة`;
  return `قبل ${Math.abs(offsetMin)} دقيقة`;
}

export function formatDaysSummaryAr(days: readonly number[]): string {
  if (!days || days.length === 0 || days.length >= ALL_DAYS_OF_WEEK.length) {
    return 'يومياً';
  }
  const set = new Set(days);
  return WEEKDAY_CHIPS.filter((w) => set.has(w.day))
    .map((w) => w.shortAr)
    .join('، ');
}

export function formatAnchorSummaryAr(
  rule: AlarmRule,
  periodsById: ReadonlyMap<string, Period>,
): string {
  if (rule.anchor_type === 'prayer' && rule.prayer_anchor) {
    const prayerLabel = ALARM_PRAYER_ANCHOR_LABELS_AR[rule.prayer_anchor];
    return `${prayerLabel} · ${formatOffsetAr(rule.offset_min)}`;
  }
  if (rule.anchor_type === 'period') {
    const period = rule.period_id ? periodsById.get(rule.period_id) : undefined;
    const periodName = period?.title ?? 'فترة محذوفة';
    const edgeLabel = rule.period_edge === 'end' ? 'نهاية' : 'بداية';
    return `${edgeLabel} «${periodName}» · ${formatOffsetAr(rule.offset_min)}`;
  }
  if (rule.anchor_type === 'fixed_time' && rule.fixed_hhmm) {
    return `وقت ثابت ${rule.fixed_hhmm}`;
  }
  return 'منبه مخصص';
}

export function toggleWeekdaySelection(
  current: readonly number[],
  day: number,
): number[] {
  const exists = current.includes(day);
  if (exists) {
    if (current.length <= 1) return [...current];
    return current.filter((d) => d !== day).sort((a, b) => a - b);
  }
  return [...current, day].sort((a, b) => a - b);
}

export function generateClientUuid(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
