'use client';

import React from 'react';
import type { AlarmAlertStyle, AlarmTargetDevices } from '@/domain';

interface AlarmDeliveryFieldsProps {
  alertStyle: AlarmAlertStyle;
  snoozeStr: string;
  targetDevices: AlarmTargetDevices;
  maxSnoozes: number | null;
  followUpCheckMin: number | null;
  onAlertStyleChange: (next: AlarmAlertStyle) => void;
  onSnoozeStrChange: (next: string) => void;
  onSnoozeBlur: () => void;
  onTargetDevicesChange: (next: AlarmTargetDevices) => void;
  onMaxSnoozesChange: (next: number | null) => void;
  onFollowUpCheckMinChange: (next: number | null) => void;
}

const MAX_SNOOZE_PRESETS = [0, 1, 2, 3, 5, 10] as const;
const FOLLOW_UP_PRESETS = [5, 10, 15] as const;

export function AlarmDeliveryFields({
  alertStyle,
  snoozeStr,
  targetDevices,
  maxSnoozes,
  followUpCheckMin,
  onAlertStyleChange,
  onSnoozeStrChange,
  onSnoozeBlur,
  onTargetDevicesChange,
  onMaxSnoozesChange,
  onFollowUpCheckMinChange,
}: AlarmDeliveryFieldsProps) {
  const maxSnoozeOptions: number[] =
    maxSnoozes !== null &&
    !(MAX_SNOOZE_PRESETS as readonly number[]).includes(maxSnoozes)
      ? [...MAX_SNOOZE_PRESETS, maxSnoozes].sort((a, b) => a - b)
      : [...MAX_SNOOZE_PRESETS];

  const followUpOptions: number[] =
    followUpCheckMin !== null &&
    !(FOLLOW_UP_PRESETS as readonly number[]).includes(followUpCheckMin)
      ? [...FOLLOW_UP_PRESETS, followUpCheckMin].sort((a, b) => a - b)
      : [...FOLLOW_UP_PRESETS];

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-[var(--ink-secondary)]">نمط التنبيه</span>
          <select
            value={alertStyle}
            data-testid="alarm-alert-style-select"
            className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
            onChange={(e) =>
              onAlertStyleChange(e.target.value as AlarmAlertStyle)
            }
          >
            <option value="gentle">تذكير هادئ (~3 ثوانٍ ويقف)</option>
            <option value="alarm">منبه مستمر + غفوة (توقفه بنفسك)</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs">
          <span className="text-[var(--ink-secondary)]">الأجهزة المستهدفة</span>
          <select
            value={targetDevices}
            data-testid="alarm-target-devices-select"
            className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
            onChange={(e) =>
              onTargetDevicesChange(e.target.value as AlarmTargetDevices)
            }
          >
            <option value="all">كل الأجهزة</option>
            <option value="desktop">الديسكتوب فقط</option>
            <option value="mobile">الموبايل فقط</option>
          </select>
        </label>
      </div>

      <p className="m-0 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
        ينطبق تحديد الأجهزة على تطبيقات المحاسبة المثبّتة (سطح المكتب وأندرويد)
        فقط؛ إشعارات <bdi dir="ltr">ntfy</bdi> و<bdi dir="ltr">Web Push</bdi>{' '}
        الحالية تبقى كما هي حتى التحديث <bdi dir="ltr">v2.5</bdi>.
      </p>

      {alertStyle === 'alarm' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 items-end gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">
              مدة الغفوة (1 – 30 دقيقة)
            </span>
            <input
              type="number"
              min={1}
              max={30}
              value={snoozeStr}
              data-testid="alarm-snooze-input"
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] nums"
              dir="ltr"
              onChange={(e) => onSnoozeStrChange(e.target.value)}
              onBlur={onSnoozeBlur}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">
              الحد الأقصى للغفوة
            </span>
            <select
              value={maxSnoozes === null ? 'unlimited' : String(maxSnoozes)}
              data-testid="alarm-max-snoozes-select"
              className="min-h-[44px] px-2 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              onChange={(e) => {
                const raw = e.target.value;
                onMaxSnoozesChange(
                  raw === 'unlimited' ? null : Number.parseInt(raw, 10),
                );
              }}
            >
              {maxSnoozeOptions.map((n) => (
                <option key={n} value={String(n)}>
                  {n === 0
                    ? 'بدون غفوة (0)'
                    : n === 1
                      ? 'مرة واحدة (1)'
                      : n === 3
                        ? '3 (افتراضي)'
                        : `${n} مرات`}
                </option>
              ))}
              <option value="unlimited">غير محدود</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">
              تذكير متابعة بعد الإيقاف
            </span>
            <select
              value={followUpCheckMin === null ? '' : String(followUpCheckMin)}
              data-testid="alarm-follow-up-select"
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              onChange={(e) => {
                const raw = e.target.value;
                onFollowUpCheckMinChange(
                  raw === '' ? null : Number.parseInt(raw, 10),
                );
              }}
            >
              <option value="">إيقاف</option>
              {followUpOptions.map((m) => (
                <option key={m} value={String(m)}>
                  بعد {m} دقائق
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
