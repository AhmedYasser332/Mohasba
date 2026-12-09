'use client';

import React, { useState } from 'react';
import type { Period } from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { AppDialog } from '../app-dialog';
import { IconCross } from '../icons';

interface QuickActionCreateDialogProps {
  period: Period | null;
  onClose: () => void;
  onCreated?: (title: string) => void;
}

function QuickActionCreateContent({
  period,
  onClose,
  onCreated,
}: {
  period: Period;
  onClose: () => void;
  onCreated?: (title: string) => void;
}) {
  const { actions, createAction, isOnline } = useMohasba();
  const [title, setTitle] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [supportsQadaa, setSupportsQadaa] = useState(
    period.side === 'TIME_BOUND',
  );
  const [supportsPercentage, setSupportsPercentage] = useState(false);
  const [isMosqueAction, setIsMosqueAction] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setError('أدخل اسم العمل أولاً.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const periodMaxSort = actions
        .filter((a) => a.period_id === period.id)
        .reduce((max, a) => Math.max(max, a.sort_order), 0);
      const trimmedTarget = targetLabel.trim();
      const res = await createAction({
        period_id: period.id,
        title: trimmed,
        sort_order: periodMaxSort + 1,
        is_qadaa_eligible: supportsQadaa,
        supports_percentage: supportsPercentage,
        is_mosque_action: period.side === 'TIME_BOUND' ? isMosqueAction : false,
        ...(trimmedTarget
          ? {
              initial_target: {
                target_label: trimmedTarget,
                target_value: null,
                target_unit: null,
                direction: 'level_up',
              },
            }
          : {}),
      });
      if (!res.ok) {
        setError(res.errorMessage ?? 'تعذر إضافة العمل.');
        return;
      }
      onCreated?.(trimmed);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppDialog
      open
      onRequestClose={() => {
        if (!busy) onClose();
      }}
      aria-labelledby="quick-action-create-title"
      data-testid="quick-action-create-dialog"
    >
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <div className="dialog-head">
          <h2 className="dialog-title" id="quick-action-create-title">
            إضافة عمل جديد في «{period.title}»
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            disabled={busy}
            onClick={onClose}
          >
            <IconCross size="sm" />
          </button>
        </div>
        <div className="dialog-body dialog-body-scroll">
          {error && (
            <div className="status-note is-error" role="alert">
              {error}
            </div>
          )}
          <label className="field-label">
            <span>اسم العمل</span>
            <input
              type="text"
              className="field-input"
              data-testid="quick-create-action-title"
              required
              maxLength={120}
              autoFocus
              placeholder="مثال: ركعتا الضحى أو ورد القرآن"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>الهدف الحالي (اختياري)</span>
            <input
              type="text"
              className="field-input"
              data-testid="quick-create-action-target"
              maxLength={80}
              placeholder="مثال: 4 صفحات / 15 دقيقة"
              value={targetLabel}
              onChange={(e) => setTargetLabel(e.target.value)}
            />
          </label>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={supportsQadaa}
                onChange={(e) => setSupportsQadaa(e.target.checked)}
              />
              <span>يدعم القضاء عند فوات وقته</span>
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={supportsPercentage}
                onChange={(e) => setSupportsPercentage(e.target.checked)}
              />
              <span>يدعم الإنجاز الجزئي بالنسبة المئوية (%)</span>
            </label>
            {period.side === 'TIME_BOUND' && (
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={isMosqueAction}
                  onChange={(e) => setIsMosqueAction(e.target.checked)}
                />
                <span>ضمن أعمال المسجد (يُسجّل بضغطة «تم المسجد»)</span>
              </label>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onClose}
          >
            إلغاء
          </button>
          <button
            type="submit"
            className="btn btn-live"
            data-testid="quick-create-action-submit"
            disabled={!isOnline || busy || !title.trim()}
          >
            {busy ? 'جاري الإضافة...' : 'إضافة العمل'}
          </button>
        </div>
      </form>
    </AppDialog>
  );
}

export function QuickActionCreateDialog({
  period,
  onClose,
  onCreated,
}: QuickActionCreateDialogProps): React.JSX.Element | null {
  if (!period) return null;
  return (
    <QuickActionCreateContent
      key={period.id}
      period={period}
      onClose={onClose}
      onCreated={onCreated}
    />
  );
}
