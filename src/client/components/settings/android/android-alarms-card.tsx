'use client';

import React from 'react';
import {
  ANDROID_AUTO_SILENCE_OPTIONS,
  ANDROID_DESKTOP_PRIORITY_DELAY_OPTIONS,
} from '@/domain';
import { useMohasbaClock } from '../../../store/mohasba-provider';
import type { NativeAndroidAlarmPrefs } from '../../../runtime/capacitor/capacitor-plugins';

interface AndroidAlarmsCardProps {
  prefs: NativeAndroidAlarmPrefs;
  saving: boolean;
  onUpdatePrefs: (patch: Partial<NativeAndroidAlarmPrefs>, msg?: string) => void;
  onTestSound: () => void;
  onRescheduleNow: () => void;
}

const CONTROL_FIELD_CLASS =
  'w-full min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] text-sm';

function formatAutoSilenceOption(sec: number): string {
  if (sec < 60) return `${sec} ثانية`;
  if (sec === 60) return 'دقيقة واحدة';
  if (sec === 120) return 'دقيقتان (مُوصى به)';
  return `${Math.round(sec / 60)} دقائق`;
}

function formatPriorityDelayOption(sec: number): string {
  if (sec === 0) return 'فوراً بدون انتظار';
  if (sec === 15) return '15 ثانية (مُوصى به)';
  return `${sec} ثانية`;
}

export function AndroidAlarmsCard({
  prefs,
  saving,
  onUpdatePrefs,
  onTestSound,
  onRescheduleNow,
}: AndroidAlarmsCardProps) {
  const { nowMs } = useMohasbaClock();
  const volumePercent = Math.round(prefs.alarmVolume * 100);
  const isMutedNow =
    typeof prefs.mutedUntilMs === 'number' && prefs.mutedUntilMs > nowMs;

  return (
    <section
      className="settings-group"
      aria-labelledby="android-alarms-title"
      data-setting-id="android-alarms"
      data-testid="android-alarms-card"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="android-alarms-title" className="settings-group-title">
            منبهات الهاتف والصوت الطبيعي
          </h3>
          <p className="settings-group-desc">
            إعدادات خاصة بهذا الهاتف فقط: الإيقاف التلقائي، تدرّج الصوت، أولوية
            سطح المكتب، وخصوصية شاشة القفل.
          </p>
        </div>
      </div>

      <div className="settings-group-body">
        <div className="px-4 py-3 flex flex-col gap-3 border-b border-[var(--border-hairline)]">
          <label className="flex flex-col gap-1.5 text-xs">
            <span className="text-[var(--ink-secondary)]">
              الإيقاف التلقائي لصوت المنبه عند عدم الرد
            </span>
            <select
              className={CONTROL_FIELD_CLASS}
              data-testid="android-auto-silence-select"
              value={prefs.autoSilenceSec}
              disabled={saving}
              onChange={(e) =>
                onUpdatePrefs({ autoSilenceSec: Number(e.target.value) })
              }
            >
              {ANDROID_AUTO_SILENCE_OPTIONS.map((sec) => (
                <option key={sec} value={sec}>
                  {formatAutoSilenceOption(sec)}
                </option>
              ))}
            </select>
          </label>

          <label
            className="flex flex-col gap-1.5 text-xs"
            data-setting-id="android-desktop-delay"
          >
            <span className="text-[var(--ink-secondary)]">
              مهلة أولوية سطح المكتب (للمنبهات المشتركة بين الأجهزة)
            </span>
            <select
              className={CONTROL_FIELD_CLASS}
              data-testid="android-desktop-delay-select"
              value={prefs.desktopPriorityDelaySec}
              disabled={saving}
              onChange={(e) =>
                onUpdatePrefs({
                  desktopPriorityDelaySec: Number(e.target.value),
                })
              }
            >
              {ANDROID_DESKTOP_PRIORITY_DELAY_OPTIONS.map((sec) => (
                <option key={sec} value={sec}>
                  {formatPriorityDelayOption(sec)}
                </option>
              ))}
            </select>
            <span className="text-[var(--ink-muted)]">
              عند الاتصال بالإنترنت، ينتظر الهاتف هذه المهلة لإعطاء الأولوية
              للحاسوب؛ وإن كنت غير متصل يرن فوراً.
            </span>
          </label>
        </div>

        <div className="px-4 py-3 flex flex-col gap-3 border-b border-[var(--border-hairline)]">
          <label className="flex flex-col gap-2 text-xs">
            <span className="text-[var(--ink-secondary)]">
              شدة صوت المنبه:{' '}
              <strong className="text-[var(--ink-primary)] nums">
                {volumePercent}%
              </strong>
            </span>
            <input
              type="range"
              className="w-full min-h-[44px] accent-[var(--accent-live)]"
              data-testid="android-volume-slider"
              min={10}
              max={100}
              step={5}
              value={volumePercent}
              disabled={saving}
              onChange={(e) => {
                const nextVol = Math.round(Number(e.target.value)) / 100;
                onUpdatePrefs({ alarmVolume: nextVol });
              }}
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-sm !min-h-[44px]"
              data-testid="android-test-sound-btn"
              onClick={onTestSound}
            >
              تجربة صوت قطرة الماء الطبيعي
            </button>
            <button
              type="button"
              className="btn btn-sm !min-h-[44px]"
              data-testid="android-reschedule-btn"
              onClick={onRescheduleNow}
            >
              إعادة جدولة المنبهات الآن
            </button>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <label htmlFor="android-gentle-ramp" className="settings-row-title">
              تدرّج الصوت الهادئ (15 ثانية)
            </label>
            <span className="settings-row-desc">
              يبدأ الصوت منخفضاً ثم يرتفع تدريجياً حتى لا يسبب إزعاجاً مفاجئاً.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="android-gentle-ramp"
                type="checkbox"
                className="settings-switch"
                checked={prefs.gentleVolumeRampEnabled}
                disabled={saving}
                onChange={(e) =>
                  onUpdatePrefs({ gentleVolumeRampEnabled: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <label htmlFor="android-alarm-vibrate" className="settings-row-title">
              الاهتزاز مع المنبه
            </label>
            <span className="settings-row-desc">
              يشغّل نمط اهتزاز واضح مع الصوت (ويتحول لاهتزاز فقط تلقائياً أثناء
              المكالمات).
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="android-alarm-vibrate"
                type="checkbox"
                className="settings-switch"
                checked={prefs.alarmVibrate}
                disabled={saving}
                onChange={(e) =>
                  onUpdatePrefs({ alarmVibrate: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <label htmlFor="android-haptics-toggle" className="settings-row-title">
              الاهتزاز اللمسي عند التسجيل السريع
            </label>
            <span className="settings-row-desc">
              استجابة لمسية خفيفة عند إتمام الأعمال أو الفترات داخل التطبيق.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="android-haptics-toggle"
                type="checkbox"
                className="settings-switch"
                checked={prefs.hapticsEnabled}
                disabled={saving}
                onChange={(e) =>
                  onUpdatePrefs({ hapticsEnabled: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="settings-row" data-setting-id="android-alarm-privacy">
          <div className="settings-row-info">
            <label htmlFor="android-alarm-privacy" className="settings-row-title">
              إخفاء تفاصيل الأعمال على شاشة القفل (حماية من الرياء)
            </label>
            <span className="settings-row-desc">
              يعرض عنواناً محايداً «تنبيه جدول المحاسبة» على شاشة القفل دون كشف
              أسماء العبادات أو الفترات.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="android-alarm-privacy"
                type="checkbox"
                className="settings-switch"
                checked={prefs.alarmPrivacyMode}
                disabled={saving}
                onChange={(e) =>
                  onUpdatePrefs({ alarmPrivacyMode: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="px-4 py-3 border-t border-[var(--border-hairline)] flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-medium text-[var(--ink-primary)]">
              كتم مؤقت لمنبهات هذا الهاتف
            </span>
            {isMutedNow && (
              <span className="rate-pill warn">مكتوم مؤقتاً</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-sm !min-h-[44px]"
              disabled={saving}
              onClick={() =>
                onUpdatePrefs(
                  { mutedUntilMs: Date.now() + 30 * 60_000 },
                  'تم كتم منبهات الهاتف لمدة 30 دقيقة.',
                )
              }
            >
              كتم 30 دقيقة
            </button>
            <button
              type="button"
              className="btn btn-sm !min-h-[44px]"
              disabled={saving}
              onClick={() =>
                onUpdatePrefs(
                  { mutedUntilMs: Date.now() + 2 * 60 * 60_000 },
                  'تم كتم منبهات الهاتف لمدة ساعتين.',
                )
              }
            >
              كتم ساعتين
            </button>
            {isMutedNow && (
              <button
                type="button"
                className="btn btn-sm btn-live !min-h-[44px]"
                disabled={saving}
                onClick={() =>
                  onUpdatePrefs(
                    { mutedUntilMs: null },
                    'تم إلغاء الكتم المؤقت وتفعيل المنبهات.',
                  )
                }
              >
                إلغاء الكتم الآن
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
