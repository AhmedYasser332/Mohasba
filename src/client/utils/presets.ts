import type { CalcMethod } from '@/domain';

export interface CityPreset {
  id: string;
  city_name: string;
  iana_timezone: string;
  latitude: number;
  longitude: number;
  calc_method: CalcMethod;
}

export const CITY_PRESETS: readonly CityPreset[] = [
  {
    id: 'cairo',
    city_name: 'القاهرة',
    iana_timezone: 'Africa/Cairo',
    latitude: 30.0444,
    longitude: 31.2357,
    calc_method: 'Egyptian',
  },
  {
    id: 'alexandria',
    city_name: 'الإسكندرية',
    iana_timezone: 'Africa/Cairo',
    latitude: 31.2001,
    longitude: 29.9187,
    calc_method: 'Egyptian',
  },
  {
    id: 'mansoura',
    city_name: 'المنصورة',
    iana_timezone: 'Africa/Cairo',
    latitude: 31.0409,
    longitude: 31.3785,
    calc_method: 'Egyptian',
  },
  {
    id: 'makkah',
    city_name: 'مكة المكرمة',
    iana_timezone: 'Asia/Riyadh',
    latitude: 21.4225,
    longitude: 39.8262,
    calc_method: 'UmmAlQura',
  },
  {
    id: 'madinah',
    city_name: 'المدينة المنورة',
    iana_timezone: 'Asia/Riyadh',
    latitude: 24.4672,
    longitude: 39.6112,
    calc_method: 'UmmAlQura',
  },
  {
    id: 'riyadh',
    city_name: 'الرياض',
    iana_timezone: 'Asia/Riyadh',
    latitude: 24.7136,
    longitude: 46.6753,
    calc_method: 'UmmAlQura',
  },
  {
    id: 'jeddah',
    city_name: 'جدة',
    iana_timezone: 'Asia/Riyadh',
    latitude: 21.5433,
    longitude: 39.1728,
    calc_method: 'UmmAlQura',
  },
  {
    id: 'dubai',
    city_name: 'دبي',
    iana_timezone: 'Asia/Dubai',
    latitude: 25.2048,
    longitude: 55.2708,
    calc_method: 'Dubai',
  },
  {
    id: 'kuwait',
    city_name: 'الكويت',
    iana_timezone: 'Asia/Kuwait',
    latitude: 29.3759,
    longitude: 47.9774,
    calc_method: 'Kuwait',
  },
  {
    id: 'doha',
    city_name: 'الدوحة',
    iana_timezone: 'Asia/Qatar',
    latitude: 25.2854,
    longitude: 51.531,
    calc_method: 'Qatar',
  },
  {
    id: 'amman',
    city_name: 'عمّان',
    iana_timezone: 'Asia/Amman',
    latitude: 31.9539,
    longitude: 35.9106,
    calc_method: 'MWL',
  },
  {
    id: 'casablanca',
    city_name: 'الدار البيضاء',
    iana_timezone: 'Africa/Casablanca',
    latitude: 33.5731,
    longitude: -7.5898,
    calc_method: 'MWL',
  },
  {
    id: 'algiers',
    city_name: 'الجزائر',
    iana_timezone: 'Africa/Algiers',
    latitude: 36.7538,
    longitude: 3.0588,
    calc_method: 'MWL',
  },
  {
    id: 'tunis',
    city_name: 'تونس',
    iana_timezone: 'Africa/Tunis',
    latitude: 36.8065,
    longitude: 10.1815,
    calc_method: 'MWL',
  },
  {
    id: 'istanbul',
    city_name: 'إسطنبول',
    iana_timezone: 'Europe/Istanbul',
    latitude: 41.0082,
    longitude: 28.9784,
    calc_method: 'Turkey',
  },
  {
    id: 'kuala_lumpur',
    city_name: 'كوالالمبور',
    iana_timezone: 'Asia/Kuala_Lumpur',
    latitude: 3.139,
    longitude: 101.6869,
    calc_method: 'Singapore',
  },
  {
    id: 'london',
    city_name: 'لندن',
    iana_timezone: 'Europe/London',
    latitude: 51.5072,
    longitude: -0.1276,
    calc_method: 'MWL',
  },
  {
    id: 'paris',
    city_name: 'باريس',
    iana_timezone: 'Europe/Paris',
    latitude: 48.8566,
    longitude: 2.3522,
    calc_method: 'MWL',
  },
  {
    id: 'new_york',
    city_name: 'نيويورك',
    iana_timezone: 'America/New_York',
    latitude: 40.7128,
    longitude: -74.006,
    calc_method: 'ISNA',
  },
] as const;

export function detectNearestCityPresetId(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const exact = CITY_PRESETS.find((c) => c.iana_timezone === tz);
    if (exact) return exact.id;
  } catch {
    // fallback to cairo
  }
  return 'cairo';
}

export const CALC_METHODS: ReadonlyArray<{ value: CalcMethod; label: string }> = [
  { value: 'Egyptian', label: 'الهيئة المصرية العامة للمساحة' },
  { value: 'UmmAlQura', label: 'أم القرى' },
  { value: 'MWL', label: 'رابطة العالم الإسلامي' },
  { value: 'ISNA', label: 'الجمعية الإسلامية لأمريكا الشمالية (ISNA)' },
  { value: 'Karachi', label: 'جامعة العلوم الإسلامية بكراتشي' },
  { value: 'Dubai', label: 'دائرة الشؤون الإسلامية بدبي' },
  { value: 'Kuwait', label: 'الكويت' },
  { value: 'Qatar', label: 'قطر' },
  { value: 'Turkey', label: 'رئاسة الشؤون الدينية التركية' },
  { value: 'Singapore', label: 'سنغافورة' },
  { value: 'MoonsightingCommittee', label: 'لجنة تحري الهلال' },
];

export function generateSecureNtfyTopicUrl(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `https://ntfy.sh/mohasba-${hex}`;
}
