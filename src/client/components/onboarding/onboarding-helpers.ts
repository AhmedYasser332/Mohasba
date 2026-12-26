import type React from 'react';
import type { AuthUser, Period, UserProfilePatchInput } from '@/domain';
import type {
  CrudResponse,
  InitOnboardingPayload,
} from '../../store/mohasba-provider';

export interface OnboardingWizardProps {
  busy: boolean;
  error: string | null;
  user?: AuthUser | null;
  isOnline?: boolean;
  onComplete: (payload: InitOnboardingPayload) => Promise<boolean | void>;
  onImportFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  onSaveProfile?: (
    patch: UserProfilePatchInput,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onProfileSessionDismissed?: () => void;
  onProfileWarning?: (msg: string) => void;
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
