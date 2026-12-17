'use client';

import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeHistorySafeArchiveDate,
  type Action,
  type Period,
} from '@/domain';
import type { CrudResponse } from '../../../store/mohasba-provider';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import type {
  EntityMenuState,
  LiveOpenEntry,
  RenamingTarget,
} from './now-view-types';

interface UseNowEntityActionsArgs {
  actions: Action[];
  periods: Period[];
  selectedDate: string;
  todayIslamicDate: string | null;
  isOnline: boolean;
  isMultiLiveView: boolean;
  activePeriodId: string | null;
  liveOpenEntries: LiveOpenEntry[];
  onSelectPeriodId: (periodId: string | null) => void;
  onNavigateToSettings?: (section: 'periods' | 'backup' | 'rollover') => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
  updateAction: (
    id: string,
    payload: Record<string, unknown>,
  ) => Promise<CrudResponse>;
  updatePeriod: (
    id: string,
    payload: Record<string, unknown>,
  ) => Promise<CrudResponse>;
}

export function useNowEntityActions({
  actions,
  periods,
  selectedDate,
  todayIslamicDate,
  isOnline,
  isMultiLiveView,
  activePeriodId,
  liveOpenEntries,
  onSelectPeriodId,
  onNavigateToSettings,
  onOpenCellEditor,
  onActionFeedback,
  updateAction,
  updatePeriod,
}: UseNowEntityActionsArgs) {
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSavingRef = useRef(false);

  const [renamingTarget, setRenamingTarget] = useState<RenamingTarget | null>(
    null,
  );
  const [renameDraft, setRenameDraft] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [editingActionId, setEditingActionId] = useState<string | null>(null);
  const [editingPeriodId, setEditingPeriodId] = useState<string | null>(null);
  const [createActionPeriodId, setCreateActionPeriodId] = useState<
    string | null
  >(null);
  const [entityMenu, setEntityMenu] = useState<EntityMenuState | null>(null);

  const startRename = useCallback(
    (kind: 'action' | 'period', id: string, title: string) => {
      if (!isOnline) {
        onActionFeedback('إعادة التسمية متاحة عند الاتصال بالإنترنت فقط', {
          isError: true,
        });
        return;
      }
      if (kind === 'period') {
        const isDisplayed = isMultiLiveView
          ? liveOpenEntries.some((entry) => entry.period.id === id)
          : activePeriodId === id;
        if (!isDisplayed) {
          onSelectPeriodId(id);
        }
      }
      renameSavingRef.current = false;
      setRenameDraft(title);
      setRenamingTarget({ kind, id, originalTitle: title });
    },
    [
      activePeriodId,
      isMultiLiveView,
      isOnline,
      liveOpenEntries,
      onActionFeedback,
      onSelectPeriodId,
    ],
  );

  const cancelRename = useCallback(() => {
    renameSavingRef.current = true;
    setRenamingTarget(null);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renamingTarget || renameSavingRef.current) return;
    const target = renamingTarget;
    if (!isOnline) {
      setRenamingTarget(null);
      onActionFeedback('إعادة التسمية متاحة عند الاتصال بالإنترنت فقط', {
        isError: true,
      });
      return;
    }
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === target.originalTitle.trim()) {
      setRenamingTarget(null);
      return;
    }
    renameSavingRef.current = true;
    setRenameSaving(true);
    try {
      const res =
        target.kind === 'action'
          ? await updateAction(target.id, { title: trimmed })
          : await updatePeriod(target.id, { title: trimmed });
      setRenamingTarget(null);
      if (res.ok) {
        onActionFeedback(`تم تغيير الاسم إلى «${trimmed}»`);
      } else {
        onActionFeedback(res.errorMessage ?? 'تعذر حفظ الاسم الجديد', {
          isError: true,
        });
      }
    } finally {
      renameSavingRef.current = false;
      setRenameSaving(false);
    }
  }, [
    isOnline,
    onActionFeedback,
    renameDraft,
    renamingTarget,
    updateAction,
    updatePeriod,
  ]);

  useEffect(() => {
    if (!renamingTarget) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renamingTarget, activePeriodId, isMultiLiveView]);

  const handleQuickArchiveAction = useCallback(
    async (action: Action) => {
      if (!isOnline) {
        onActionFeedback('الأرشفة متاحة عند الاتصال بالإنترنت فقط', {
          isError: true,
        });
        return;
      }
      const refToday = todayIslamicDate ?? selectedDate;
      const archivedAt = computeHistorySafeArchiveDate(
        action.active_from,
        refToday,
      );
      const res = await updateAction(action.id, { archived_at: archivedAt });
      if (res.ok) {
        onActionFeedback(`تمت أرشفة العمل: ${action.title}`);
      } else {
        onActionFeedback(res.errorMessage ?? 'تعذر أرشفة العمل', {
          isError: true,
        });
      }
    },
    [isOnline, onActionFeedback, selectedDate, todayIslamicDate, updateAction],
  );

  const openActionContextMenuAt = useCallback(
    (position: { x: number; y: number }, action: Action) => {
      setEntityMenu({
        position,
        title: action.title,
        items: [
          {
            id: 'edit-action',
            label: 'تعديل العمل...',
            onSelect: () => setEditingActionId(action.id),
          },
          {
            id: 'rename-action',
            label: 'إعادة تسمية',
            disabled: !isOnline,
            onSelect: () => startRename('action', action.id, action.title),
          },
          {
            id: 'open-cell-editor',
            label: 'تفاصيل وملاحظة اليوم',
            onSelect: () => onOpenCellEditor({ action, logDate: selectedDate }),
          },
          {
            id: 'archive-action',
            label: 'أرشفة العمل',
            danger: true,
            disabled: !isOnline,
            onSelect: () => {
              void handleQuickArchiveAction(action);
            },
          },
        ],
      });
    },
    [
      handleQuickArchiveAction,
      isOnline,
      onOpenCellEditor,
      selectedDate,
      startRename,
    ],
  );

  const openActionContextMenu = useCallback(
    (e: React.MouseEvent, action: Action) => {
      e.preventDefault();
      e.stopPropagation();
      openActionContextMenuAt({ x: e.clientX, y: e.clientY }, action);
    },
    [openActionContextMenuAt],
  );

  const openPeriodContextMenuAt = useCallback(
    (position: { x: number; y: number }, period: Period) => {
      setEntityMenu({
        position,
        title: period.title,
        items: [
          {
            id: 'add-action',
            label: '+ إضافة عمل لهذه الفترة',
            disabled: !isOnline,
            onSelect: () => setCreateActionPeriodId(period.id),
          },
          {
            id: 'edit-period',
            label: 'تعديل الفترة...',
            onSelect: () => setEditingPeriodId(period.id),
          },
          ...(period.side === 'TIME_BOUND' && onNavigateToSettings
            ? [
                {
                  id: 'prayer-settings',
                  label: 'ضبط مواقيت الصلاة...',
                  onSelect: () => onNavigateToSettings('rollover'),
                },
              ]
            : []),
          {
            id: 'rename-period',
            label: 'إعادة تسمية',
            disabled: !isOnline,
            onSelect: () => startRename('period', period.id, period.title),
          },
        ],
      });
    },
    [isOnline, onNavigateToSettings, startRename],
  );

  const openPeriodContextMenu = useCallback(
    (e: React.MouseEvent, period: Period) => {
      e.preventDefault();
      e.stopPropagation();
      openPeriodContextMenuAt({ x: e.clientX, y: e.clientY }, period);
    },
    [openPeriodContextMenuAt],
  );

  const editingAction = useMemo(
    () =>
      editingActionId
        ? (actions.find((a) => a.id === editingActionId) ?? null)
        : null,
    [actions, editingActionId],
  );

  const editingPeriod = useMemo(
    () =>
      editingPeriodId
        ? (periods.find((p) => p.id === editingPeriodId) ?? null)
        : null,
    [editingPeriodId, periods],
  );

  const createActionPeriod = useMemo(
    () =>
      createActionPeriodId
        ? (periods.find((p) => p.id === createActionPeriodId) ?? null)
        : null,
    [createActionPeriodId, periods],
  );

  return {
    renameInputRef,
    renamingTarget,
    renameDraft,
    setRenameDraft,
    renameSaving,
    startRename,
    cancelRename,
    commitRename,
    entityMenu,
    setEntityMenu,
    openActionContextMenu,
    openActionContextMenuAt,
    openPeriodContextMenu,
    openPeriodContextMenuAt,
    editingAction,
    setEditingActionId,
    editingPeriod,
    setEditingPeriodId,
    createActionPeriod,
    setCreateActionPeriodId,
  };
}
