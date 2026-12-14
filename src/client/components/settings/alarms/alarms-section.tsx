'use client';

import React, { useMemo, useState } from 'react';
import type { AlarmRule, PrayerQuietWindows, QuietWindow } from '@/domain';
import { useMohasba } from '../../../store/mohasba-provider';
import { SettingsAdvancedDrawer } from '../settings-advanced-drawer';
import { AlarmRuleDialog } from './alarm-rule-dialog';
import { AlarmRulesCard } from './alarm-rules-card';
import { CustomQuietCard } from './custom-quiet-card';
import { PrayerQuietCard } from './prayer-quiet-card';
import { SchedulePreviewCard } from './schedule-preview-card';

interface AlarmsSectionProps {
  onStatusMessage?: (msg: string) => void;
}

export function AlarmsSection({ onStatusMessage }: AlarmsSectionProps) {
  const {
    isOnline,
    settings,
    periods,
    actions,
    targetVersions,
    logs,
    alarmRules,
    updateSettings,
    createAlarmRule,
    updateAlarmRule,
    deleteAlarmRule,
  } = useMohasba();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<AlarmRule | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const timeBoundPeriods = useMemo(
    () =>
      periods.filter(
        (p) => p.archived_at === null && p.side === 'TIME_BOUND',
      ),
    [periods],
  );

  const reportFeedback = (text: string, isError: boolean) => {
    setFeedback({ text, isError });
    if (!isError) {
      onStatusMessage?.(text);
    }
  };

  if (!settings) {
    return (
      <div className="panel">
        <div className="empty-state">جاري تحميل إعدادات المنبهات...</div>
      </div>
    );
  }

  const handleSavePrayerQuiet = async (patch: {
    prayer_quiet_enabled: boolean;
    prayer_quiet_windows: PrayerQuietWindows;
  }): Promise<boolean> => {
    const res = await updateSettings(patch, { optimistic: false });
    if (!res.ok) {
      reportFeedback(
        res.errorMessage ?? 'تعذر حفظ أوقات هدوء الصلوات.',
        true,
      );
      return false;
    }
    reportFeedback('تم حفظ أوقات هدوء الصلوات بنجاح.', false);
    return true;
  };

  const handleSaveCustomQuiet = async (
    windows: QuietWindow[],
  ): Promise<boolean> => {
    const res = await updateSettings(
      { quiet_windows: windows },
      { optimistic: false },
    );
    if (!res.ok) {
      reportFeedback(
        res.errorMessage ?? 'تعذر حفظ أوقات الهدوء المخصصة.',
        true,
      );
      return false;
    }
    reportFeedback('تم تحديث أوقات الهدوء المخصصة بنجاح.', false);
    return true;
  };

  const handleSubmitAlarmRule = async (
    payload: Record<string, unknown>,
    editingId: string | null,
  ): Promise<string | null> => {
    setRuleBusy(true);
    try {
      const res = editingId
        ? await updateAlarmRule(editingId, payload)
        : await createAlarmRule(payload);
      if (!res.ok) {
        return res.errorMessage ?? 'تعذر حفظ المنبه.';
      }
      setDialogOpen(false);
      setEditingRule(null);
      reportFeedback(
        editingId ? 'تم تحديث المنبه بنجاح.' : 'تم إنشاء المنبه بنجاح.',
        false,
      );
      return null;
    } finally {
      setRuleBusy(false);
    }
  };

  const handleToggleRuleEnabled = async (rule: AlarmRule) => {
    if (ruleBusy) return;
    setRuleBusy(true);
    try {
      const res = await updateAlarmRule(rule.id, { enabled: !rule.enabled });
      if (!res.ok) {
        reportFeedback(res.errorMessage ?? 'تعذر تحديث حالة المنبه.', true);
      }
    } finally {
      setRuleBusy(false);
    }
  };

  const handleDeleteRule = async (rule: AlarmRule) => {
    if (ruleBusy) return;
    setRuleBusy(true);
    try {
      const res = await deleteAlarmRule(rule.id);
      if (!res.ok) {
        reportFeedback(res.errorMessage ?? 'تعذر حذف المنبه.', true);
      } else {
        reportFeedback(`تم حذف المنبه «${rule.title}».`, false);
      }
    } finally {
      setRuleBusy(false);
    }
  };

  return (
    <div
      className="flex flex-col gap-5"
      data-testid="settings-alarms-content"
    >
      {feedback && (
        <p
          role="status"
          className="m-0 text-xs px-3.5 py-2.5 rounded-[var(--r-control)]"
          style={{
            background: feedback.isError
              ? 'var(--missed-fill)'
              : 'var(--done-fill)',
            color: feedback.isError ? 'var(--missed-ink)' : 'var(--done-ink)',
          }}
        >
          {feedback.text}
        </p>
      )}

      <AlarmRulesCard
        alarmRules={alarmRules}
        periods={periods}
        isOnline={isOnline}
        busy={ruleBusy}
        onAddNew={() => {
          setEditingRule(null);
          setDialogOpen(true);
        }}
        onEdit={(rule) => {
          setEditingRule(rule);
          setDialogOpen(true);
        }}
        onToggleEnabled={handleToggleRuleEnabled}
        onDelete={handleDeleteRule}
      />

      <PrayerQuietCard
        settings={settings}
        isOnline={isOnline}
        onSave={handleSavePrayerQuiet}
      />

      <CustomQuietCard
        settings={settings}
        isOnline={isOnline}
        onSaveQuietWindows={handleSaveCustomQuiet}
      />

      <SettingsAdvancedDrawer
        id="alarms-preview"
        title="معاينة جدول المنبهات المحلي (7 / 14 يوماً)"
        subtitle="عرض المواعيد القادمة المحسوبة محلياً بعد تطبيق أوقات الهدوء."
      >
        <SchedulePreviewCard
          settings={settings}
          periods={periods}
          actions={actions}
          targetVersions={targetVersions}
          logs={logs}
          alarmRules={alarmRules}
        />
      </SettingsAdvancedDrawer>

      <AlarmRuleDialog
        open={dialogOpen}
        editingRule={editingRule}
        timeBoundPeriods={timeBoundPeriods}
        allPeriods={periods}
        busy={ruleBusy}
        onClose={() => {
          setDialogOpen(false);
          setEditingRule(null);
        }}
        onSubmit={handleSubmitAlarmRule}
      />
    </div>
  );
}
