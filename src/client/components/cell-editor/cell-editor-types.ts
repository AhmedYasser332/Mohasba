import type React from 'react';
import type { Action, Period, TargetVersion } from '@/domain';
import type { LocalDailyLog } from '../../db/idb';

export interface CellEditorTarget {
  action: Action;
  logDate: string;
}

export interface CellEditorDialogProps {
  target: CellEditorTarget | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export type EditorChoice =
  | 'DONE'
  | 'MISSED'
  | 'QADAA_DONE'
  | 'PERCENT'
  | 'DISABLED'
  | 'EMPTY';

export const PERCENT_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;

export interface CellEditorContentProps {
  target: CellEditorTarget;
  parentPeriod: Period | null;
  existingLog: LocalDailyLog | undefined;
  historicalTarget: TargetVersion | null;
  initialFocusRef: React.MutableRefObject<HTMLElement | null>;
  requestCloseRef: React.MutableRefObject<() => void>;
  onClose: () => void;
  onSaved: (message: string) => void;
}
