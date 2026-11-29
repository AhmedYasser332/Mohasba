'use client';

import type { CompletionMilestoneEvent } from '@/domain';

export const CELEBRATIONS_STORAGE_KEY = 'mohasba.ui.celebrations-enabled';
export const CELEBRATION_EVENT_NAME = 'mohasba:celebration';

export interface CelebrationPayload {
  id: number;
  tier: 'period' | 'day' | 'week';
  title: string;
  subtitle?: string;
}

const triggeredMilestoneKeys = new Set<string>();
let celebrationSeq = 1;

export function isCelebrationsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(CELEBRATIONS_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function resetCelebrationSessionHistory(): void {
  triggeredMilestoneKeys.clear();
}

function triggerHaptic(pattern: number | number[]): void {
  if (typeof navigator === 'undefined') return;
  if (typeof navigator.vibrate !== 'function') return;
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }
  try {
    navigator.vibrate(pattern);
  } catch {
    // Ignore unsupported or blocked haptic calls
  }
}

export function emitCompletionCelebration(
  milestone: CompletionMilestoneEvent,
  formattedDate?: string,
): void {
  if (typeof window === 'undefined') return;
  if (!isCelebrationsEnabled()) return;

  if (milestone.tier === 'action') {
    triggerHaptic(10);
    return;
  }

  if (milestone.dedupeKey) {
    if (triggeredMilestoneKeys.has(milestone.dedupeKey)) {
      return;
    }
    triggeredMilestoneKeys.add(milestone.dedupeKey);
  }

  let payload: CelebrationPayload;
  if (milestone.tier === 'week') {
    triggerHaptic([18, 36, 22]);
    payload = {
      id: celebrationSeq++,
      tier: 'week',
      title: 'أتممت الأسبوع بالكامل',
      subtitle: 'ثبات وإنجاز متكامل — بارك الله في وقتك',
    };
  } else if (milestone.tier === 'day') {
    triggerHaptic([14, 28, 14]);
    payload = {
      id: celebrationSeq++,
      tier: 'day',
      title: 'أتممت اليوم بالكامل',
      subtitle: formattedDate
        ? `كل أعمال ${formattedDate} منجزة`
        : 'جميع أعمال اليوم منجزة',
    };
  } else {
    triggerHaptic(16);
    payload = {
      id: celebrationSeq++,
      tier: 'period',
      title: milestone.periodTitle
        ? `أتممت فترة ${milestone.periodTitle}`
        : 'أتممت الفترة بالكامل',
      subtitle: 'خطوة ثابتة إلى الأمام',
    };
  }

  window.dispatchEvent(
    new CustomEvent<CelebrationPayload>(CELEBRATION_EVENT_NAME, {
      detail: payload,
    }),
  );
}
