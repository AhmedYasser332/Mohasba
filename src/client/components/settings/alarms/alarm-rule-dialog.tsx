'use client';

import React, { useEffect, useState } from 'react';
import {
  ALL_DAYS_OF_WEEK,
  DEFAULT_ALARM_MAX_SNOOZES,
  DEFAULT_ALARM_SOUND_ID,
  normalizeAlarmRuleDefaults,
  type AlarmAlertStyle,
  type AlarmAnchorType,
  type AlarmPeriodEdge,
  type AlarmPrayerAnchor,
  type AlarmRule,
  type AlarmSoundId,
  type AlarmTargetDevices,
  type Period,
} from '@/domain';
import {
  previewNaturalSound,
  stopActiveSoundPreview,
} from '../../../runtime/audio-preview';
import { AppDialog } from '../../app-dialog';
import { IconCross } from '../../icons';
import {
  generateClientUuid,
  toggleWeekdaySelection,
  WEEKDAY_CHIPS,
} from './alarms-ui-constants';
import { AlarmAnchorFields } from './alarm-anchor-fields';
import { AlarmDeliveryFields } from './alarm-delivery-fields';
import { AlarmSoundPicker } from './alarm-sound-picker';

export interface AlarmRuleDialogProps {
  open: boolean;
  editingRule: AlarmRule | null;
  timeBoundPeriods: readonly Period[];
  allPeriods: readonly Period[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (
    payload: Record<string, unknown>,
    editingId: string | null,
  ) => Promise<string | null>;
}

interface AlarmFormState {
  title: string;
  enabled: boolean;
  anchor_type: AlarmAnchorType;
  prayer_anchor: AlarmPrayerAnchor;
  period_id: string;
  period_edge: AlarmPeriodEdge;
  offsetStr: string;
  fixed_hhmm: string;
  days_of_week: number[];
  alert_style: AlarmAlertStyle;
  snoozeStr: string;
  sound_id: AlarmSoundId;
  only_if_unlogged: boolean;
  bypass_sleep_quiet: boolean;
  respect_prayer_quiet: boolean;
  respectPrayerQuietTouched: boolean;
  target_devices: AlarmTargetDevices;
  max_snoozes: number | null;
  follow_up_check_min: number | null;
}

function clampIntFromString(
  raw: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '-') return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function buildInitialState(
  editingRule: AlarmRule | null,
  firstPeriodId: string,
): AlarmFormState {
  if (editingRule) {
    return {
      title: editingRule.title,
      enabled: editingRule.enabled,
      anchor_type: editingRule.anchor_type,
      prayer_anchor: editingRule.prayer_anchor ?? 'FAJR',
      period_id: editingRule.period_id ?? firstPeriodId,
      period_edge: editingRule.period_edge ?? 'start',
      offsetStr: String(editingRule.offset_min),
      fixed_hhmm: editingRule.fixed_hhmm ?? '06:00',
      days_of_week: [...editingRule.days_of_week],
      alert_style: editingRule.alert_style,
      snoozeStr: String(editingRule.snooze_min),
      sound_id: editingRule.sound_id,
      only_if_unlogged: editingRule.only_if_unlogged,
      bypass_sleep_quiet: editingRule.bypass_sleep_quiet,
      respect_prayer_quiet: editingRule.respect_prayer_quiet,
      respectPrayerQuietTouched: true,
      target_devices: editingRule.target_devices ?? 'all',
      max_snoozes:
        editingRule.max_snoozes === undefined
          ? DEFAULT_ALARM_MAX_SNOOZES
          : editingRule.max_snoozes,
      follow_up_check_min:
        editingRule.alert_style === 'alarm'
          ? (editingRule.follow_up_check_min ?? null)
          : null,
    };
  }

  return {
    title: '',
    enabled: true,
    anchor_type: 'prayer',
    prayer_anchor: 'FAJR',
    period_id: firstPeriodId,
    period_edge: 'start',
    offsetStr: '-15',
    fixed_hhmm: '07:00',
    days_of_week: [...ALL_DAYS_OF_WEEK],
    alert_style: 'gentle',
    snoozeStr: '5',
    sound_id: DEFAULT_ALARM_SOUND_ID,
    only_if_unlogged: true,
    bypass_sleep_quiet: false,
    respect_prayer_quiet: false,
    respectPrayerQuietTouched: false,
    target_devices: 'all',
    max_snoozes: DEFAULT_ALARM_MAX_SNOOZES,
    follow_up_check_min: null,
  };
}

export function AlarmRuleDialog({
  open,
  editingRule,
  timeBoundPeriods,
  allPeriods,
  busy,
  onClose,
  onSubmit,
}: AlarmRuleDialogProps) {
  const firstPeriodId = timeBoundPeriods[0]?.id ?? '';

  const handleClose = () => {
    stopActiveSoundPreview();
    onClose();
  };

  return (
    <AppDialog
      open={open}
      onRequestClose={handleClose}
      canDismiss={!busy}
      className="app-dialog dialog-wide"
      aria-labelledby="alarm-rule-dialog-title"
    >
      {open && (
        <AlarmRuleDialogForm
          key={`${editingRule?.id ?? 'new'}:${firstPeriodId}`}
          editingRule={editingRule}
          firstPeriodId={firstPeriodId}
          timeBoundPeriods={timeBoundPeriods}
          allPeriods={allPeriods}
          busy={busy}
          onClose={handleClose}
          onSubmit={onSubmit}
        />
      )}
    </AppDialog>
  );
}

interface AlarmRuleDialogFormProps {
  editingRule: AlarmRule | null;
  firstPeriodId: string;
  timeBoundPeriods: readonly Period[];
  allPeriods: readonly Period[];
  busy: boolean;
  onClose: () => void;
  onSubmit: AlarmRuleDialogProps['onSubmit'];
}

function AlarmRuleDialogForm({
  editingRule,
  firstPeriodId,
  timeBoundPeriods,
  allPeriods,
  busy,
  onClose,
  onSubmit,
}: AlarmRuleDialogFormProps) {
  const [form, setForm] = useState<AlarmFormState>(() =>
    buildInitialState(editingRule, firstPeriodId),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [playingSoundId, setPlayingSoundId] = useState<AlarmSoundId | null>(
    null,
  );

  useEffect(() => {
    return () => {
      stopActiveSoundPreview();
    };
  }, []);

  const handleClose = () => {
    stopActiveSoundPreview();
    setPlayingSoundId(null);
    onClose();
  };

  const archivedSelectedPeriod =
    form.period_id && !timeBoundPeriods.some((p) => p.id === form.period_id)
      ? allPeriods.find((p) => p.id === form.period_id) ?? null
      : null;

  const handleAnchorTypeChange = (nextAnchor: AlarmAnchorType) => {
    setForm((prev) => ({
      ...prev,
      anchor_type: nextAnchor,
      offsetStr: nextAnchor === 'fixed_time' ? '0' : prev.offsetStr,
      only_if_unlogged: nextAnchor === 'period' ? prev.only_if_unlogged : false,
      respect_prayer_quiet: prev.respectPrayerQuietTouched
        ? prev.respect_prayer_quiet
        : nextAnchor !== 'prayer',
    }));
  };

  const handlePreviewSound = async (soundId: AlarmSoundId) => {
    if (playingSoundId === soundId) {
      stopActiveSoundPreview();
      setPlayingSoundId(null);
      return;
    }
    setPlayingSoundId(soundId);
    const res = await previewNaturalSound(soundId, () => {
      setPlayingSoundId((cur) => (cur === soundId ? null : cur));
    });
    if (!res.ok) {
      setPlayingSoundId(null);
      if (res.error) setFormError(res.error);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmedTitle = form.title.trim();
    if (!trimmedTitle) {
      setFormError('اكتب عنواناً واضحاً للمنبه (مثل: استيقاظ الفجر).');
      return;
    }
    if (form.anchor_type === 'period' && !form.period_id) {
      setFormError('اختر فترة موقوتة صالحة لربط المنبه بها.');
      return;
    }
    if (form.days_of_week.length === 0) {
      setFormError('اختر يوماً واحداً على الأقل.');
      return;
    }

    try {
      const parsedOffset = clampIntFromString(form.offsetStr, -360, 360, 0);
      const parsedSnooze = clampIntFromString(form.snoozeStr, 1, 30, 5);
      const normalized = normalizeAlarmRuleDefaults({
        id: editingRule?.id ?? generateClientUuid(),
        title: trimmedTitle,
        enabled: form.enabled,
        anchor_type: form.anchor_type,
        prayer_anchor:
          form.anchor_type === 'prayer' ? form.prayer_anchor : null,
        period_id: form.anchor_type === 'period' ? form.period_id : null,
        period_edge: form.anchor_type === 'period' ? form.period_edge : null,
        offset_min: form.anchor_type === 'fixed_time' ? 0 : parsedOffset,
        fixed_hhmm: form.anchor_type === 'fixed_time' ? form.fixed_hhmm : null,
        days_of_week: form.days_of_week,
        alert_style: form.alert_style,
        snooze_min: parsedSnooze,
        sound_id: form.sound_id,
        only_if_unlogged:
          form.anchor_type === 'period' ? form.only_if_unlogged : false,
        bypass_sleep_quiet: form.bypass_sleep_quiet,
        respect_prayer_quiet: form.respect_prayer_quiet,
        target_devices: form.target_devices,
        max_snoozes: form.max_snoozes,
        follow_up_check_min:
          form.alert_style === 'alarm' ? form.follow_up_check_min : null,
        sort_order: editingRule?.sort_order ?? 0,
      });

      const payload: Record<string, unknown> = {
        title: normalized.title,
        enabled: normalized.enabled,
        anchor_type: normalized.anchor_type,
        prayer_anchor: normalized.prayer_anchor,
        period_id: normalized.period_id,
        period_edge: normalized.period_edge,
        offset_min: normalized.offset_min,
        fixed_hhmm: normalized.fixed_hhmm,
        days_of_week: normalized.days_of_week,
        alert_style: normalized.alert_style,
        snooze_min: normalized.snooze_min,
        sound_id: normalized.sound_id,
        only_if_unlogged: normalized.only_if_unlogged,
        bypass_sleep_quiet: normalized.bypass_sleep_quiet,
        respect_prayer_quiet: normalized.respect_prayer_quiet,
        target_devices: normalized.target_devices,
        max_snoozes: normalized.max_snoozes,
        follow_up_check_min: normalized.follow_up_check_min,
      };
      if (!editingRule) {
        payload.id = normalized.id;
      }

      setFormError(null);
      const err = await onSubmit(payload, editingRule?.id ?? null);
      if (err) {
        setFormError(err);
      } else {
        stopActiveSoundPreview();
        setPlayingSoundId(null);
      }
    } catch {
      setFormError('تحقق من صحة الحقول المدخلة قبل الحفظ.');
    }
  };

  return (
    <form onSubmit={handleSubmit} data-testid="alarm-rule-dialog-form">
          <div className="dialog-head">
            <div className="dialog-head-main">
              <h2 className="dialog-title" id="alarm-rule-dialog-title">
                {editingRule ? 'تعديل المنبه' : 'إضافة منبه مخصص'}
              </h2>
            </div>
            <button
              type="button"
              className="btn-icon min-h-[44px] min-w-[44px]"
              aria-label="إغلاق"
              disabled={busy}
              onClick={handleClose}
            >
              <IconCross size="sm" />
            </button>
          </div>

          <div className="dialog-body flex flex-col gap-4">
            {formError && (
              <p
                role="alert"
                className="m-0 text-xs px-3 py-2 rounded-[var(--r-control)]"
                style={{
                  background: 'var(--missed-fill)',
                  color: 'var(--missed-ink)',
                }}
              >
                {formError}
              </p>
            )}

            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[var(--ink-secondary)]">عنوان المنبه</span>
              <input
                type="text"
                maxLength={80}
                required
                value={form.title}
                placeholder="مثال: استيقاظ قبل الفجر بربع ساعة"
                data-testid="alarm-rule-title-input"
                className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </label>

            <AlarmAnchorFields
              anchorType={form.anchor_type}
              prayerAnchor={form.prayer_anchor}
              periodId={form.period_id}
              periodEdge={form.period_edge}
              offsetStr={form.offsetStr}
              fixedHhmm={form.fixed_hhmm}
              timeBoundPeriods={timeBoundPeriods}
              archivedSelectedPeriod={archivedSelectedPeriod}
              onAnchorTypeChange={handleAnchorTypeChange}
              onPrayerAnchorChange={(next) =>
                setForm({ ...form, prayer_anchor: next })
              }
              onPeriodIdChange={(next) => setForm({ ...form, period_id: next })}
              onPeriodEdgeChange={(next) =>
                setForm({ ...form, period_edge: next })
              }
              onOffsetStrChange={(next) =>
                setForm({ ...form, offsetStr: next })
              }
              onOffsetBlur={() =>
                setForm((prev) => ({
                  ...prev,
                  offsetStr: String(
                    clampIntFromString(prev.offsetStr, -360, 360, 0),
                  ),
                }))
              }
              onFixedHhmmChange={(next) =>
                setForm({ ...form, fixed_hhmm: next })
              }
            />

            <div className="flex flex-col gap-1.5 text-xs">
              <span className="text-[var(--ink-secondary)]">أيام التكرار</span>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_CHIPS.map((chip) => {
                  const selected = form.days_of_week.includes(chip.day);
                  return (
                    <button
                      key={chip.day}
                      type="button"
                      aria-pressed={selected}
                      className={`btn btn-sm min-h-[44px] px-3 ${selected ? 'btn-primary' : ''}`}
                      onClick={() =>
                        setForm({
                          ...form,
                          days_of_week: toggleWeekdaySelection(
                            form.days_of_week,
                            chip.day,
                          ),
                        })
                      }
                    >
                      {chip.shortAr}
                    </button>
                  );
                })}
              </div>
            </div>

            <AlarmDeliveryFields
              alertStyle={form.alert_style}
              snoozeStr={form.snoozeStr}
              targetDevices={form.target_devices}
              maxSnoozes={form.max_snoozes}
              followUpCheckMin={form.follow_up_check_min}
              onAlertStyleChange={(next) =>
                setForm((prev) => ({
                  ...prev,
                  alert_style: next,
                  follow_up_check_min:
                    next === 'alarm' ? prev.follow_up_check_min : null,
                }))
              }
              onSnoozeStrChange={(next) =>
                setForm({ ...form, snoozeStr: next })
              }
              onSnoozeBlur={() =>
                setForm((prev) => ({
                  ...prev,
                  snoozeStr: String(
                    clampIntFromString(prev.snoozeStr, 1, 30, 5),
                  ),
                }))
              }
              onTargetDevicesChange={(next) =>
                setForm({ ...form, target_devices: next })
              }
              onMaxSnoozesChange={(next) =>
                setForm({ ...form, max_snoozes: next })
              }
              onFollowUpCheckMinChange={(next) =>
                setForm({ ...form, follow_up_check_min: next })
              }
            />

            <AlarmSoundPicker
              selectedSoundId={form.sound_id}
              playingSoundId={playingSoundId}
              onSelect={(soundId) => setForm({ ...form, sound_id: soundId })}
              onPreview={(soundId) => {
                void handlePreviewSound(soundId);
              }}
            />

            <div className="flex flex-col gap-2 text-xs p-3 rounded-[var(--r-control)] border border-[var(--border-hairline)]">
              {form.anchor_type === 'period' && (
                <label className="inline-flex items-center gap-2 cursor-pointer min-h-[38px]">
                  <input
                    type="checkbox"
                    checked={form.only_if_unlogged}
                    onChange={(e) =>
                      setForm({ ...form, only_if_unlogged: e.target.checked })
                    }
                  />
                  <span>التنبيه فقط إذا بقيت أعمال غير مسجلة في هذه الفترة</span>
                </label>
              )}

              <label className="inline-flex items-center gap-2 cursor-pointer min-h-[38px]">
                <input
                  type="checkbox"
                  checked={form.respect_prayer_quiet}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      respect_prayer_quiet: e.target.checked,
                      respectPrayerQuietTouched: true,
                    })
                  }
                />
                <span>
                  احترام أوقات هدوء الصلوات (تأجيل المنبه إن صادف وقت صلاة)
                </span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer min-h-[38px]">
                <input
                  type="checkbox"
                  checked={form.bypass_sleep_quiet}
                  onChange={(e) =>
                    setForm({ ...form, bypass_sleep_quiet: e.target.checked })
                  }
                />
                <span>
                  تجاوز وقت هدوء النوم (مفيد لمنبهات الاستيقاظ مثل الفجر)
                </span>
              </label>
            </div>
          </div>

          <div className="dialog-actions mt-3 pt-3 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              className="btn min-h-[44px]"
              disabled={busy}
              onClick={handleClose}
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="btn btn-primary min-h-[44px]"
              disabled={busy}
              data-testid="alarm-rule-submit-btn"
            >
              {busy
                ? 'جاري الحفظ...'
                : editingRule
                  ? 'حفظ التعديلات'
                  : 'إنشاء المنبه'}
            </button>
      </div>
    </form>
  );
}
