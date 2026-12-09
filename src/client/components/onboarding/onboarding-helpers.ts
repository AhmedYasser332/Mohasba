import type React from 'react';
import type { Period } from '@/domain';
import type { InitOnboardingPayload } from '../../store/mohasba-provider';

export interface OnboardingWizardProps {
  busy: boolean;
  error: string | null;
  onComplete: (payload: InitOnboardingPayload) => Promise<void>;
  onImportFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
}

export interface QuickCustomAction {
  localId: string;
  periodId: string;
  title: string;
}

const ANCHOR_LABELS: Record<string, string> = {
  FAJR: 'الفجر',
  SUNRISE: 'الشروق',
  DHUHR: 'الظهر',
  ASR: 'العصر',
  MAGHRIB: 'المغرب',
  ISHA: 'العشاء',
  FIXED_TIME: 'وقت ثابت',
};

export function formatPeriodWindowBrief(period: Period): string {
  if (period.side !== 'TIME_BOUND') return 'مجموعة يومية';
  const start = ANCHOR_LABELS[period.start_anchor ?? ''] ?? 'الفجر';
  const end = ANCHOR_LABELS[period.end_anchor ?? ''] ?? 'الشروق';
  return `من ${start} إلى ${end}`;
}

export function validateClientNtfyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      return 'يجب أن يبدأ رابط قناة ntfy بـ https://';
    }
    if (!parsed.pathname || parsed.pathname === '/') {
      return 'أضف اسم القناة في نهاية الرابط مثل https://ntfy.sh/mohasba-...';
    }
    return null;
  } catch {
    return 'رابط القناة غير صالح، مثال: https://ntfy.sh/mohasba-...';
  }
}
