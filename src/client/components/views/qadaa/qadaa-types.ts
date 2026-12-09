import { AR_STRINGS, type CatchUpItem } from '@/domain';
import { ARABIC_NOUN_FORMS, formatArabicCount } from '../../../utils/arabic-plural';
import type { CellEditorTarget } from '../../cell-editor-dialog';

export type QadaaTabId = 'pending' | 'catchup' | 'nonrecoverable';

export interface QadaaViewProps {
  activeTab: string | null;
  onSelectTab: (tab: QadaaTabId) => void;
  onOpenCellEditor?: (target: CellEditorTarget) => void;
  onActionFeedback?: (message: string) => void;
}

export interface CatchUpPeriodGroup {
  key: string;
  periodTitle: string;
  items: CatchUpItem[];
}

export interface CatchUpDateGroup {
  logDate: string;
  totalCount: number;
  periodGroups: CatchUpPeriodGroup[];
}

export const QADAA_PAGE_SIZE = 50;

export function normalizeQadaaTab(raw: string | null): QadaaTabId {
  if (raw === 'catchup') return 'catchup';
  if (raw === 'nonrecoverable' || raw === 'non_recoverable') {
    return 'nonrecoverable';
  }
  return 'pending';
}

export function formatAgeDays(ageDays: number): string {
  if (ageDays <= 0) return 'اليوم';
  return `${AR_STRINGS.qadaa.ageDaysLabel} ${formatArabicCount(ageDays, ARABIC_NOUN_FORMS.day)}`;
}
