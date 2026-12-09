'use client';

import React, { useEffect, useMemo, useRef } from 'react';
import {
  makeCellKey,
  resolveActiveTargetVersion,
  resolveCellAvailability,
  type Period,
  type TargetVersion,
} from '@/domain';
import type { LocalDailyLog } from '../db/idb';
import { useMohasba } from '../store/mohasba-provider';
import { AppDialog } from './app-dialog';
import { CellEditorContent } from './cell-editor/cell-editor-content';
import type {
  CellEditorDialogProps,
  CellEditorTarget,
} from './cell-editor/cell-editor-types';

export type { CellEditorTarget } from './cell-editor/cell-editor-types';

export function CellEditorDialog({
  target,
  onClose,
  onSaved,
}: CellEditorDialogProps) {
  const { actions, logsByKey, periods, targetVersions } = useMohasba();
  const requestCloseRef = useRef<() => void>(onClose);
  const initialFocusRef = useRef<HTMLElement | null>(null);

  const activeResolution = useMemo<{
    target: CellEditorTarget;
    parentPeriod: Period | null;
  } | null>(() => {
    if (!target) return null;
    const liveAction = actions.find((a) => a.id === target.action.id) ?? null;
    if (!liveAction) return null;
    const parentPeriod =
      periods.find((p) => p.id === liveAction.period_id) ?? null;
    const avail = resolveCellAvailability(
      liveAction,
      undefined,
      target.logDate,
      parentPeriod,
    );
    return avail.isActive
      ? { target: { action: liveAction, logDate: target.logDate }, parentPeriod }
      : null;
  }, [actions, periods, target]);
  const activeTarget = activeResolution?.target ?? null;
  const activeParentPeriod = activeResolution?.parentPeriod ?? null;

  useEffect(() => {
    if (target && !activeTarget) {
      onClose();
    }
  }, [activeTarget, onClose, target]);

  const existingLog: LocalDailyLog | undefined = useMemo(() => {
    if (!activeTarget) return undefined;
    return logsByKey.get(makeCellKey(activeTarget.action.id, activeTarget.logDate));
  }, [logsByKey, activeTarget]);

  const historicalTarget: TargetVersion | null = useMemo(() => {
    if (!activeTarget) return null;
    if (existingLog?.target_version_id) {
      const exact = targetVersions.find(
        (v) =>
          v.id === existingLog.target_version_id &&
          v.action_id === activeTarget.action.id,
      );
      if (exact) return exact;
    }
    return resolveActiveTargetVersion(
      targetVersions,
      activeTarget.action.id,
      activeTarget.logDate,
    );
  }, [existingLog, activeTarget, targetVersions]);

  useEffect(() => {
    if (!activeTarget) {
      requestCloseRef.current = onClose;
    }
  }, [onClose, activeTarget]);

  return (
    <AppDialog
      open={Boolean(activeTarget)}
      initialFocusRef={initialFocusRef}
      onRequestClose={() => requestCloseRef.current()}
      onNativeClose={onClose}
      className="app-dialog"
      aria-labelledby="cell-editor-title"
    >
      {activeTarget && (
        <CellEditorContent
          key={`${activeTarget.action.id}::${activeTarget.logDate}`}
          target={activeTarget}
          parentPeriod={activeParentPeriod}
          existingLog={existingLog}
          historicalTarget={historicalTarget}
          initialFocusRef={initialFocusRef}
          requestCloseRef={requestCloseRef}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </AppDialog>
  );
}
