'use client';

import React from 'react';
import type {
  AsrMadhhab,
  CalcMethod,
  PrayerOffsets,
  PrayerTimesForDay,
} from '@/domain';
import { CALC_METHODS, CITY_PRESETS } from '../../utils/presets';
import { formatInstant12hAr } from './period-schedule-fields';

export const ZERO_OFFSETS: PrayerOffsets = {
  fajr: 0,
  sunrise: 0,
  dhuhr: 0,
  asr: 0,
  maghrib: 0,
  isha: 0,
};

export function clampOffsetMinutes(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(180, Math.max(-180, Math.round(value)));
}

export function findMatchingCityPresetId(params: {
  city_name: string;
  iana_timezone: string;
  latitude: number;
  longitude: number;
  calc_method: CalcMethod;
}): string {
  if (!Number.isFinite(params.latitude) || !Number.isFinite(params.longitude)) {
    return '';
  }
  const match = CITY_PRESETS.find(
    (p) =>
      p.city_name === params.city_name &&
      p.iana_timezone === params.iana_timezone &&
      Math.abs(p.latitude - params.latitude) < 0.0001 &&
      Math.abs(p.longitude - params.longitude) < 0.0001 &&
      p.calc_method === params.calc_method,
  );
  return match?.id ?? '';
}

export function resolveOffsetsWithDraftText(
  base: PrayerOffsets,
  draftText: Partial<Record<keyof PrayerOffsets, string>>,
): PrayerOffsets {
  const next: PrayerOffsets = { ...base };
  for (const field of OFFSET_FIELDS) {
    const raw = draftText[field.key];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '-') {
      next[field.key] = 0;
    } else {
      const parsed = Number(trimmed);
      next[field.key] = Number.isFinite(parsed)
        ? clampOffsetMinutes(parsed)
        : 0;
    }
  }
  return next;
}

export const OFFSET_FIELDS: ReadonlyArray<{
  key: keyof PrayerOffsets;
  label: string;
}> = [
  { key: 'fajr', label: 'الفجر' },
  { key: 'sunrise', label: 'الشروق' },
  { key: 'dhuhr', label: 'الظهر' },
  { key: 'asr', label: 'العصر' },
  { key: 'maghrib', label: 'المغرب' },
  { key: 'isha', label: 'العشاء' },
];

function formatSignedOffsetAr(minutes: number): string {
  if (minutes > 0) return `+${minutes} د`;
  if (minutes < 0) return `${minutes} د`;
  return '0';
}

function describeOffsetDirectionAr(minutes: number): {
  text: string;
  toneClass: string;
} {
  if (minutes < 0) {
    return {
      text: `تقديم ${Math.abs(minutes)} د للوراء`,
      toneClass: 'is-earlier',
    };
  }
  if (minutes > 0) {
    return {
      text: `تأخير ${minutes} د للأمام`,
      toneClass: 'is-later',
    };
  }
  return { text: 'بالضبط', toneClass: '' };
}

interface RolloverAdvancedOffsetsCardProps {
  ianaTimezone: string;
  latitude: string;
  longitude: string;
  calcMethod: CalcMethod;
  asrMadhhab: AsrMadhhab;
  offsets: PrayerOffsets;
  draftOffsetText: Partial<Record<keyof PrayerOffsets, string>>;
  livePrayerTimes: PrayerTimesForDay | null;
  hasNonZeroOffset: boolean;
  busy: boolean;
  onChangeField: (
    patch: Partial<{
      ianaTimezone: string;
      latitude: string;
      longitude: string;
      calcMethod: CalcMethod;
      asrMadhhab: AsrMadhhab;
    }>,
  ) => void;
  onChangeOffsetText: (
    updater: (
      prev: Partial<Record<keyof PrayerOffsets, string>>,
    ) => Partial<Record<keyof PrayerOffsets, string>>,
  ) => void;
  onUpdateSingleOffset: (key: keyof PrayerOffsets, nextValue: number) => void;
  onResetOffsets: () => void;
}

export function RolloverAdvancedOffsetsCard({
  ianaTimezone,
  latitude,
  longitude,
  calcMethod,
  asrMadhhab,
  offsets,
  draftOffsetText,
  livePrayerTimes,
  hasNonZeroOffset,
  busy,
  onChangeField,
  onChangeOffsetText,
  onUpdateSingleOffset,
  onResetOffsets,
}: RolloverAdvancedOffsetsCardProps) {
  return (
    <>
      <section className="settings-group" aria-labelledby="rollover-calc-group">
        <div className="settings-group-body is-padded">
          <div className="field-grid" data-setting-id="rollover-calc-method">
            <label className="field-label">
              <span id="rollover-calc-group">طريقة الحساب</span>
              <select
                className="field-select"
                value={calcMethod}
                onChange={(e) =>
                  onChangeField({ calcMethod: e.target.value as CalcMethod })
                }
              >
                {CALC_METHODS.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field-label">
              <span>مذهب العصر</span>
              <select
                className="field-select"
                value={asrMadhhab}
                onChange={(e) =>
                  onChangeField({ asrMadhhab: e.target.value as AsrMadhhab })
                }
              >
                <option value="Shafi">
                  الجمهور (الشافعي / المالكي / الحنبلي)
                </option>
                <option value="Hanafi">الحنفي</option>
              </select>
            </label>
          </div>

          <div
            className="flex flex-col gap-3"
            data-setting-id="rollover-coords-tz"
          >
            <label className="field-label">
              <span>المنطقة الزمنية (IANA)</span>
              <input
                type="text"
                className="field-input nums"
                dir="ltr"
                required
                maxLength={64}
                value={ianaTimezone}
                onChange={(e) =>
                  onChangeField({ ianaTimezone: e.target.value })
                }
              />
            </label>

            <div className="field-grid">
              <label className="field-label">
                <span>خط العرض (Latitude)</span>
                <input
                  type="number"
                  className="field-input nums"
                  dir="ltr"
                  step="any"
                  min={-90}
                  max={90}
                  required
                  value={latitude}
                  onChange={(e) => onChangeField({ latitude: e.target.value })}
                />
              </label>

              <label className="field-label">
                <span>خط الطول (Longitude)</span>
                <input
                  type="number"
                  className="field-input nums"
                  dir="ltr"
                  step="any"
                  min={-180}
                  max={180}
                  required
                  value={longitude}
                  onChange={(e) => onChangeField({ longitude: e.target.value })}
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      <section
        className="settings-group"
        aria-labelledby="offsets-group-title"
        data-setting-id="rollover-prayer-offsets"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 className="settings-group-title" id="offsets-group-title">
              ضبط دقيق لمواقيت الصلاة (إزاحة الدقائق)
            </h3>
            <p className="settings-group-desc">
              قارن وقت الأذان المحسوب لليوم بتقويم بلدك وقدّم أو أخّر كل صلاة بالدقائق عند الحاجة.
            </p>
          </div>
          <div className="settings-group-actions">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="settings-reset-offsets-btn"
              disabled={busy || !hasNonZeroOffset}
              onClick={onResetOffsets}
            >
              تصفير الإزاحات
            </button>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <div className="prayer-offset-rule-banner" role="note">
            <span className="prayer-offset-rule-item">
              <span className="prayer-offset-rule-badge is-earlier" dir="ltr">
                -
              </span>
              <span>السالب (-) يُقدّم الأذان للوراء (أبكر)</span>
            </span>
            <span className="prayer-offset-rule-item">
              <span className="prayer-offset-rule-badge is-later" dir="ltr">
                +
              </span>
              <span>الموجب (+) يُؤخّر الأذان للأمام (أبعد)</span>
            </span>
          </div>

          <div className="prayer-offsets-grid">
            {OFFSET_FIELDS.map((field) => {
              const offsetVal = offsets[field.key];
              const liveTimeText =
                livePrayerTimes !== null
                  ? formatInstant12hAr(
                      livePrayerTimes[field.key],
                      ianaTimezone.trim(),
                    )
                  : '--:--';
              const dirInfo = describeOffsetDirectionAr(offsetVal);

              return (
                <div key={field.key} className="prayer-offset-card">
                  <div className="prayer-offset-card-head">
                    <span className="prayer-offset-name">{field.label}</span>
                    <span className="prayer-live-time nums" aria-live="polite">
                      {liveTimeText}
                    </span>
                  </div>

                  <div className="prayer-offset-stepper">
                    <button
                      type="button"
                      className="prayer-step-btn"
                      aria-label={`تقديم ${field.label} دقيقة للوراء`}
                      disabled={busy || offsetVal <= -180}
                      onClick={() => {
                        onChangeOffsetText((prev) => {
                          const next = { ...prev };
                          delete next[field.key];
                          return next;
                        });
                        onUpdateSingleOffset(field.key, offsetVal - 1);
                      }}
                    >
                      -
                    </button>

                    <input
                      type="number"
                      dir="ltr"
                      className="field-input nums prayer-offset-input"
                      aria-label={`إزاحة ${field.label} بالدقائق`}
                      min={-180}
                      max={180}
                      disabled={busy}
                      value={draftOffsetText[field.key] ?? String(offsetVal)}
                      onFocus={() =>
                        onChangeOffsetText((prev) => ({
                          ...prev,
                          [field.key]: String(offsetVal),
                        }))
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        onChangeOffsetText((prev) => ({
                          ...prev,
                          [field.key]: raw,
                        }));
                        if (raw.trim() === '' || raw.trim() === '-') return;
                        const parsed = Number(raw);
                        if (Number.isFinite(parsed)) {
                          onUpdateSingleOffset(field.key, parsed);
                        }
                      }}
                      onBlur={() => {
                        const raw = draftOffsetText[field.key];
                        onChangeOffsetText((prev) => {
                          const next = { ...prev };
                          delete next[field.key];
                          return next;
                        });
                        if (raw !== undefined) {
                          const parsed = Number(raw);
                          onUpdateSingleOffset(
                            field.key,
                            Number.isFinite(parsed) ? parsed : 0,
                          );
                        }
                      }}
                    />

                    <button
                      type="button"
                      className="prayer-step-btn"
                      aria-label={`تأخير ${field.label} دقيقة للأمام`}
                      disabled={busy || offsetVal >= 180}
                      onClick={() => {
                        onChangeOffsetText((prev) => {
                          const next = { ...prev };
                          delete next[field.key];
                          return next;
                        });
                        onUpdateSingleOffset(field.key, offsetVal + 1);
                      }}
                    >
                      +
                    </button>
                  </div>

                  <div className="prayer-offset-status-line">
                    <bdi dir="ltr" className="prayer-offset-signed nums">
                      {formatSignedOffsetAr(offsetVal)}
                    </bdi>
                    <span className={`prayer-offset-tag ${dirInfo.toneClass}`}>
                      {dirInfo.text}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </>
  );
}
