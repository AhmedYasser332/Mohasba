import type { Period, ResolvedPeriodWindow } from '@/domain';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import type { EntityContextMenuItem } from '../../quick-edit-dialogs';

export interface NowViewProps {
  selectedDate: string;
  onSelectDate: (date: string) => void;
  selectedPeriodId: string | null;
  onSelectPeriodId: (periodId: string | null) => void;
  onSelectDateAndPeriod: (date: string, periodId: string | null) => void;
  onResetToToday: () => void;
  onNavigateToCatchUp: () => void;
  onNavigateToSettings?: (section: 'periods' | 'backup' | 'rollover') => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
  isCompactNow?: boolean;
}

export type RenamingTarget =
  | { kind: 'action'; id: string; originalTitle: string }
  | { kind: 'period'; id: string; originalTitle: string };

export interface EntityMenuState {
  position: { x: number; y: number };
  title: string;
  items: EntityContextMenuItem[];
}

export interface LiveOpenEntry {
  period: Period;
  window: ResolvedPeriodWindow;
}
