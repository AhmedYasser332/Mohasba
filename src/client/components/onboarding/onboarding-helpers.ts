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
