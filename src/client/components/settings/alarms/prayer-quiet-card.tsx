'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  cloneDefaultPrayerQuietWindows,
  QUIET_PRAYER_KEYS,
  type AppSettings,
  type PrayerQuietRule,
  type PrayerQuietWindows,
  type QuietBehavior,
  type QuietPrayerKey,
} from '@/domain';
import {
  SettingsAdvancedDrawer,
  useSettingsNavigation,
} from '../settings-advanced-drawer';
import {
  QUIET_BEHAVIOR_SHORT_AR,
  QUIET_PRAYER_LABELS_AR,
} from './alarms-ui-constants';

interface PrayerQuietCardProps {
  settings: AppSettings;
  isOnline: boolean;
  onSave: (patch: {
    prayer_quiet_enabled: boolean;
    prayer_quiet_windows: PrayerQuietWindows;
  }) => Promise<boolean>;
}

function clonePrayerQuietWindows(src: PrayerQuietWindows): PrayerQuietWindows {
  return {
    fajr: { ...src.fajr },
    dhuhr: { ...src.dhuhr },
    asr: { ...src.asr },
    maghrib: { ...src.maghrib },
    isha: { ...src.isha },
  };
}

function arePrayerWindowsEqual(
  a: PrayerQuietWindows,
  b: PrayerQuietWindows,
): boolean {
  for (const key of QUIET_PRAYER_KEYS) {
    const ra = a[key];
    const rb = b[key];
    if (
      ra.enabled !== rb.enabled ||
      ra.start_offset_min !== rb.start_offset_min ||
      ra.duration_min !== rb.duration_min ||
      ra.behavior !== rb.behavior
    ) {
      return false;
    }
  }
  return true;
}

export function PrayerQuietCard({
  settings,
  isOnline,
  onSave,
}: PrayerQuietCardProps) {
  const { setUnsavedGuard } = useSettingsNavigation();
  const savedEnabled = settings.prayer_quiet_enabled ?? true;
  const savedWindows = useMemo(
    () => settings.prayer_quiet_windows ?? cloneDefaultPrayerQuietWindows(),
    [settings.prayer_quiet_windows],
  );

  const [draftEnabled, setDraftEnabled] = useState<boolean | null>(null);
  const [draftWindows, setDraftWindows] = useState<PrayerQuietWindows | null>(
    null,
  );
  const [rawNums, setRawNums] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const effectiveEnabled = draftEnabled ?? savedEnabled;
  const effectiveWindows = draftWindows ?? savedWindows;

  const resolvedWindows = useMemo(() => {
    const finalized = clonePrayerQuietWindows(effectiveWindows);
    for (const [rawKey, rawVal] of Object.entries(rawNums)) {
      const [pKey, field] = rawKey.split(':') as [
        QuietPrayerKey,
        'duration_min' | 'start_offset_min',
      ];
      const min = field === 'duration_min' ? 5 : -30;
      const max = field === 'duration_min' ? 120 : 60;
      const trimmed = rawVal.trim();
      const parsed = trimmed === '' || trimmed === '-' ? NaN : Number(trimmed);
      if (Number.isFinite(parsed)) {
        finalized[pKey][field] = Math.max(
          min,
          Math.min(max, Math.round(parsed)),
        );
      }
    }
    return finalized;
  }, [effectiveWindows, rawNums]);

  const isDirty =
    effectiveEnabled !== savedEnabled ||
    !arePrayerWindowsEqual(resolvedWindows, savedWindows);

  useEffect(() => {
    setUnsavedGuard(
      isDirty
        ? {
            isDirty: true,
            message: 'تغييرات غير محفوظة في أوقات هدوء الصلوات — تجاهلها والمغادرة؟',
          }
        : null,
    );
    return () => setUnsavedGuard(null);
  }, [isDirty, setUnsavedGuard]);

  const updatePrayerRule = (
    key: QuietPrayerKey,
    patch: Partial<PrayerQuietRule>,
  ) => {
    const base = clonePrayerQuietWindows(effectiveWindows);
    base[key] = { ...base[key], ...patch };
    setDraftWindows(base);
  };

  const commitRawNumber = (
    key: QuietPrayerKey,
    field: 'duration_min' | 'start_offset_min',
    rawValue: string,
  ) => {
    const rawKey = `${key}:${field}`;
    const min = field === 'duration_min' ? 5 : -30;
    const max = field === 'duration_min' ? 120 : 60;
    const trimmed = rawValue.trim();
    const parsed = trimmed === '' || trimmed === '-' ? NaN : Number(trimmed);
    const clamped = Number.isFinite(parsed)
      ? Math.max(min, Math.min(max, Math.round(parsed)))
      : effectiveWindows[key][field];
    updatePrayerRule(key, { [field]: clamped });
    setRawNums((prev) => {
      if (!(rawKey in prev)) return prev;
      const next = { ...prev };
      delete next[rawKey];
      return next;
    });
  };

  const handleSave = async () => {
    if (!isOnline || saving || !isDirty) return;
    setSaving(true);
    try {
      const ok = await onSave({
        prayer_quiet_enabled: effectiveEnabled,
        prayer_quiet_windows: resolvedWindows,
      });
      if (ok) {
        setDraftEnabled(null);
        setDraftWindows(null);
        setRawNums({});
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    setDraftEnabled(null);
    setDraftWindows(null);
    setRawNums({});
  };

  const handleResetDefaults = () => {
    setDraftEnabled(true);
    setDraftWindows(cloneDefaultPrayerQuietWindows());
    setRawNums({});
  };

  const defaultWindows = useMemo(() => cloneDefaultPrayerQuietWindows(), []);
  const customizedPrayersCount = useMemo(() => {
    let count = 0;
    for (const key of QUIET_PRAYER_KEYS) {
      const curr = resolvedWindows[key];
      const def = defaultWindows[key];
      if (
        curr.enabled !== def.enabled ||
        curr.start_offset_min !== def.start_offset_min ||
        curr.duration_min !== def.duration_min ||
        curr.behavior !== def.behavior
      ) {
        count += 1;
      }
    }
    return count;
  }, [defaultWindows, resolvedWindows]);

  return (
    <section
      className="settings-group"
      aria-labelledby="prayer-quiet-heading"
      data-testid="settings-prayer-quiet-card"
      data-setting-id="alarms-prayer-quiet-toggle"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="prayer-quiet-heading" className="settings-group-title">
            أوقات الهدوء أثناء الصلوات
          </h3>
          <p className="settings-group-desc">
            يؤجّل المنبهات تلقائياً طوال وقت الصلاة حتى لا يرن منبه أثناء وقوفك
            في المسجد. يمكنك تخصيص المدة لكل صلاة على حدة.
          </p>
        </div>
        <label className="settings-switch-wrap inline-flex items-center gap-2 text-xs font-medium cursor-pointer min-h-[44px]">
          <input
            type="checkbox"
            className="settings-switch"
            aria-labelledby="prayer-quiet-heading"
            checked={effectiveEnabled}
            disabled={!isOnline || saving}
            data-testid="prayer-quiet-master-toggle"
            onChange={(e) => setDraftEnabled(e.target.checked)}
          />
          <span>{effectiveEnabled ? 'مُفعّل' : 'مُعطّل'}</span>
        </label>
      </div>

      <div className="settings-group-body">
        <div className="p-3">
          <SettingsAdvancedDrawer
            id="alarms-prayer-quiet-details"
            title="تخصيص مدة وسلوك كل صلاة"
            subtitle="الافتراضي: الفجر 40 د، الظهر والعصر والعشاء 30 د، المغرب 25 د."
            modifiedCount={customizedPrayersCount}
          >
            <div data-setting-id="alarms-prayer-quiet-details">
              {QUIET_PRAYER_KEYS.map((prayerKey) => {
                const rule = effectiveWindows[prayerKey];
                const rowDisabled = !isOnline || saving || !effectiveEnabled;
                return (
                  <div
                    key={prayerKey}
                    className="settings-row"
                    data-testid={`prayer-quiet-row-${prayerKey}`}
                    style={{ opacity: effectiveEnabled ? 1 : 0.6 }}
                  >
                    <div className="settings-row-info">
                      <label className="inline-flex items-center gap-2 cursor-pointer min-h-[44px]">
                        <input
                          type="checkbox"
                          className="settings-switch"
                          checked={rule.enabled}
                          disabled={rowDisabled}
                          data-testid={`prayer-quiet-enable-${prayerKey}`}
                          onChange={(e) =>
                            updatePrayerRule(prayerKey, {
                              enabled: e.target.checked,
                            })
                          }
                        />
                        <span className="settings-row-title">
                          صلاة {QUIET_PRAYER_LABELS_AR[prayerKey]}
                        </span>
                      </label>
                      <span className="settings-row-desc">
                        يبدأ{' '}
                        {rule.start_offset_min === 0
                          ? 'عند الأذان'
                          : rule.start_offset_min > 0
                            ? `بعد الأذان بـ ${rule.start_offset_min} د`
                            : `قبل الأذان بـ ${Math.abs(rule.start_offset_min)} د`}{' '}
                        ولمدة <bdi dir="ltr">{rule.duration_min}</bdi> دقيقة (
                        {QUIET_BEHAVIOR_SHORT_AR[rule.behavior]})
                      </span>
                    </div>

                    <div className="settings-row-control flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-xs">
                        <span className="text-[var(--ink-secondary)]">
                          المدة (د)
                        </span>
                        <input
                          type="number"
                          min={5}
                          max={120}
                          step={5}
                          value={
                            rawNums[`${prayerKey}:duration_min`] ??
                            String(rule.duration_min)
                          }
                          disabled={rowDisabled || !rule.enabled}
                          data-testid={`prayer-quiet-duration-${prayerKey}`}
                          aria-label={`مدة هدوء صلاة ${QUIET_PRAYER_LABELS_AR[prayerKey]} بالدقائق`}
                          className="min-h-[44px] w-20 px-2 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-center nums"
                          dir="ltr"
                          onChange={(e) =>
                            setRawNums((prev) => ({
                              ...prev,
                              [`${prayerKey}:duration_min`]: e.target.value,
                            }))
                          }
                          onBlur={(e) =>
                            commitRawNumber(
                              prayerKey,
                              'duration_min',
                              e.target.value,
                            )
                          }
                        />
                      </label>

                      <label className="inline-flex items-center gap-1.5 text-xs">
                        <span className="text-[var(--ink-secondary)]">
                          البداية
                        </span>
                        <input
                          type="number"
                          min={-30}
                          max={60}
                          step={5}
                          value={
                            rawNums[`${prayerKey}:start_offset_min`] ??
                            String(rule.start_offset_min)
                          }
                          disabled={rowDisabled || !rule.enabled}
                          data-testid={`prayer-quiet-offset-${prayerKey}`}
                          aria-label={`بداية هدوء صلاة ${QUIET_PRAYER_LABELS_AR[prayerKey]} بالنسبة للأذان`}
                          className="min-h-[44px] w-20 px-2 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-center nums"
                          dir="ltr"
                          onChange={(e) =>
                            setRawNums((prev) => ({
                              ...prev,
                              [`${prayerKey}:start_offset_min`]: e.target.value,
                            }))
                          }
                          onBlur={(e) =>
                            commitRawNumber(
                              prayerKey,
                              'start_offset_min',
                              e.target.value,
                            )
                          }
                        />
                      </label>

                      <select
                        value={rule.behavior}
                        disabled={rowDisabled || !rule.enabled}
                        data-testid={`prayer-quiet-behavior-${prayerKey}`}
                        aria-label={`سلوك الهدوء لصلاة ${QUIET_PRAYER_LABELS_AR[prayerKey]}`}
                        className="min-h-[44px] px-2.5 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs"
                        onChange={(e) =>
                          updatePrayerRule(prayerKey, {
                            behavior: e.target.value as QuietBehavior,
                          })
                        }
                      >
                        <option value="defer">تأجيل لبعد الصلاة</option>
                        <option value="skip">كتم وتخطي</option>
                      </select>
                    </div>
                  </div>
                );
              })}
            </div>
          </SettingsAdvancedDrawer>
        </div>

        <div className="settings-row">
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && (
              <span className="settings-dirty-pill">تغييرات غير محفوظة</span>
            )}
            <span className="settings-row-desc">
              الافتراضي: الفجر 40 د، الظهر 30 د، العصر 30 د، المغرب 25 د، العشاء
              30 د.
            </span>
          </div>
          <div className="settings-row-control flex flex-wrap items-center gap-2">
            {isDirty && (
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={saving}
                data-testid="prayer-quiet-discard-btn"
                onClick={handleDiscard}
              >
                تراجع
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              disabled={!isOnline || saving}
              data-testid="prayer-quiet-reset-btn"
              onClick={handleResetDefaults}
            >
              استعادة الافتراضي
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm min-h-[44px]"
              disabled={!isOnline || saving || !isDirty}
              data-testid="prayer-quiet-save-btn"
              onClick={() => {
                void handleSave();
              }}
            >
              {saving ? 'جاري الحفظ...' : 'حفظ أوقات الصلاة'}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
