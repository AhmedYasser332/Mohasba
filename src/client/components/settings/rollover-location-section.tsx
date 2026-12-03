'use client';

import React, { useMemo, useState } from 'react';
import {
  AR_STRINGS,
  computePrayerTimesForDay,
  formatLocalIsoDate,
  type AsrMadhhab,
  type CalcMethod,
  type PrayerOffsets,
  type RolloverMode,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { CALC_METHODS, CITY_PRESETS } from '../../utils/presets';
import { Tooltip } from '../tooltip';
import { formatInstant12hAr } from './period-schedule-fields';
import '../../../app/ux-periods.css';

interface RolloverFormDraft {
  rolloverMode?: RolloverMode;
  weekStartDay?: number;
  cityName?: string;
  ianaTimezone?: string;
  latitude?: string;
  longitude?: string;
  calcMethod?: CalcMethod;
  asrMadhhab?: AsrMadhhab;
  offsets?: PrayerOffsets;
}

const OFFSET_FIELDS: ReadonlyArray<{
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

function clampOffsetMinutes(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(180, Math.max(-180, Math.round(value)));
}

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
  return {
    text: 'بالضبط',
    toneClass: '',
  };
}

function findMatchingPresetId(params: {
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

export function RolloverLocationSection() {
  const { settings, isOnline, nowMs, todayIslamicDate, updateSettings } =
    useMohasba();

  const [draft, setDraft] = useState<RolloverFormDraft>({});
  const [draftOffsetText, setDraftOffsetText] = useState<
    Partial<Record<keyof PrayerOffsets, string>>
  >({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const rolloverMode = draft.rolloverMode ?? settings?.rollover_mode ?? 'FAJR';
  const weekStartDay = draft.weekStartDay ?? settings?.week_start_day ?? 6;
  const cityName = draft.cityName ?? settings?.city_name ?? '';
  const ianaTimezone =
    draft.ianaTimezone ?? settings?.iana_timezone ?? 'Africa/Cairo';
  const latitude = draft.latitude ?? String(settings?.latitude ?? 30.0444);
  const longitude = draft.longitude ?? String(settings?.longitude ?? 31.2357);
  const calcMethod = draft.calcMethod ?? settings?.calc_method ?? 'Egyptian';
  const asrMadhhab = draft.asrMadhhab ?? settings?.asr_madhhab ?? 'Shafi';
  const offsets = useMemo(
    () =>
      draft.offsets ??
      settings?.prayer_offsets ?? {
        fajr: 0,
        sunrise: 0,
        dhuhr: 0,
        asr: 0,
        maghrib: 0,
        isha: 0,
      },
    [draft.offsets, settings?.prayer_offsets],
  );

  const livePrayerTimes = useMemo(() => {
    if (!settings) return null;
    const latNum = Number(latitude);
    const lonNum = Number(longitude);
    if (
      !Number.isFinite(latNum) ||
      latNum < -90 ||
      latNum > 90 ||
      !Number.isFinite(lonNum) ||
      lonNum < -180 ||
      lonNum > 180 ||
      !ianaTimezone.trim()
    ) {
      return null;
    }
    try {
      const tz = ianaTimezone.trim();
      const isoDate =
        todayIslamicDate ?? formatLocalIsoDate(nowMs, tz);
      return computePrayerTimesForDay(isoDate, {
        rollover_mode: rolloverMode,
        iana_timezone: tz,
        latitude: latNum,
        longitude: lonNum,
        calc_method: calcMethod,
        asr_madhhab: asrMadhhab,
        prayer_offsets: offsets,
      });
    } catch {
      return null;
    }
  }, [
    asrMadhhab,
    calcMethod,
    ianaTimezone,
    latitude,
    longitude,
    nowMs,
    offsets,
    rolloverMode,
    settings,
    todayIslamicDate,
  ]);

  if (!settings) return null;

  const selectedPreset = findMatchingPresetId({
    city_name: cityName,
    iana_timezone: ianaTimezone,
    latitude: Number(latitude),
    longitude: Number(longitude),
    calc_method: calcMethod,
  });

  const applyPreset = (presetId: string) => {
    const preset = CITY_PRESETS.find((c) => c.id === presetId);
    if (!preset) return;
    setDraft((prev) => ({
      ...prev,
      cityName: preset.city_name,
      ianaTimezone: preset.iana_timezone,
      latitude: String(preset.latitude),
      longitude: String(preset.longitude),
      calcMethod: preset.calc_method,
    }));
  };

  const updateSingleOffset = (key: keyof PrayerOffsets, nextValue: number) => {
    const clamped = clampOffsetMinutes(nextValue);
    setDraft((prev) => ({
      ...prev,
      offsets: {
        ...(prev.offsets ?? settings.prayer_offsets),
        [key]: clamped,
      },
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy) return;

    const latNum = Number(latitude);
    const lonNum = Number(longitude);
    if (
      !Number.isFinite(latNum) ||
      latNum < -90 ||
      latNum > 90 ||
      !Number.isFinite(lonNum) ||
      lonNum < -180 ||
      lonNum > 180
    ) {
      setFeedback({
        text: 'إحداثيات خط العرض والطول غير صالحة.',
        isError: true,
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateSettings({
        rollover_mode: rolloverMode,
        week_start_day: weekStartDay,
        city_name: cityName.trim(),
        iana_timezone: ianaTimezone.trim(),
        latitude: latNum,
        longitude: lonNum,
        calc_method: calcMethod,
        asr_madhhab: asrMadhhab,
        prayer_offsets: offsets,
      });

      if (res.ok) {
        setDraft({});
        setDraftOffsetText({});
        setFeedback({
          text: 'تم حفظ إعدادات اليوم المحاسبي والموقع والمواقيت.',
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ الإعدادات.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="settings-body rollover-groups-stack"
      onSubmit={(e) => {
        void handleSave(e);
      }}
    >
      {feedback && (
        <div
          className={`status-note ${feedback.isError ? 'is-error' : ''}`}
          role="status"
        >
          {feedback.text}
        </div>
      )}

      {/* Group 1: Rollover & Week Start */}
      <section className="settings-group" aria-labelledby="rollover-group-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 className="settings-group-title" id="rollover-group-title">
              اليوم المحاسبي وبداية الأسبوع
            </h3>
            <p className="settings-group-desc">
              تحديد لحظة انتقال الجدول إلى يوم جديد وأول يوم يظهر في الأسبوع.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">بداية اليوم المحاسبي</span>
              <span className="settings-row-desc">
                في الوضع الافتراضي «من الفجر إلى الفجر» يتبع قيام الليل والوتر يومك الحالي حتى أذان الفجر.
              </span>
            </div>
            <div className="settings-row-control">
              <Tooltip
                content="اختيار بداية اليوم المحاسبي"
                description="«من الفجر إلى الفجر» يبدأ اليوم الجديد مع أذان الفجر، بينما «منتصف الليل» يتبع الساعة 12:00 ص."
              >
                <select
                  className="field-select"
                  data-testid="settings-rollover-select"
                  aria-label="بداية اليوم المحاسبي"
                  value={rolloverMode}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      rolloverMode: e.target.value as RolloverMode,
                    }))
                  }
                >
                  <option value="FAJR">{AR_STRINGS.settings.rolloverFajr}</option>
                  <option value="MIDNIGHT">
                    {AR_STRINGS.settings.rolloverMidnight}
                  </option>
                </select>
              </Tooltip>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">بداية الأسبوع</span>
              <span className="settings-row-desc">
                أول يوم يبدأ به شريط الأيام والجدول الأسبوعي.
              </span>
            </div>
            <div className="settings-row-control">
              <Tooltip
                content="اختيار أول يوم في الأسبوع"
                description="يحدد اليوم الأول في عرض الجدول الأسبوعي وشريط السبعة أيام في شاشة «الآن»."
              >
                <select
                  className="field-select"
                  aria-label="بداية الأسبوع"
                  value={weekStartDay}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      weekStartDay: Number(e.target.value),
                    }))
                  }
                >
                  {AR_STRINGS.week.weekdaysAr.map((name, idx) => (
                    <option key={name} value={idx}>
                      {name}
                    </option>
                  ))}
                </select>
              </Tooltip>
            </div>
          </div>
        </div>
      </section>

      {/* Group 2: Location & Calculation Method */}
      <section className="settings-group" aria-labelledby="location-group-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 className="settings-group-title" id="location-group-title">
              الموقع الجغرافي وطريقة الحساب
            </h3>
            <p className="settings-group-desc">
              حساب محلي لمواقيت الصلاة دون اتصال بالإنترنت حسب إحداثيات مدينتك وطريقة الحساب المعتمدة.
            </p>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <label className="field-label">
            <span>مدينة جاهزة</span>
            <Tooltip
              content="تعبئة سريعة من قائمة المدن"
              description="يملأ اسم المدينة والمنطقة الزمنية والإحداثيات وطريقة الحساب تلقائياً، ويمكنك تعديلها يدوياً بعد ذلك."
            >
              <select
                className="field-select"
                data-testid="settings-city-preset-select"
                value={selectedPreset}
                onChange={(e) => applyPreset(e.target.value)}
              >
                <option value="">اختر مدينة لتعبئة الإحداثيات...</option>
                {CITY_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.city_name}
                  </option>
                ))}
              </select>
            </Tooltip>
          </label>

          <div className="field-grid">
            <label className="field-label">
              <span>اسم المدينة</span>
              <Tooltip
                content="اسم المدينة المعروض"
                description="يظهر للتعريف بموقعك الحالي في الإعدادات دون إرساله لأي خدمة خارجية."
              >
                <input
                  type="text"
                  className="field-input"
                  required
                  maxLength={100}
                  value={cityName}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, cityName: e.target.value }))
                  }
                />
              </Tooltip>
            </label>

            <label className="field-label">
              <span>المنطقة الزمنية (IANA)</span>
              <Tooltip
                content="معرّف المنطقة الزمنية القياسي"
                description="مثل Africa/Cairo أو Asia/Riyadh لضبط التوقيت الصيفي والشتوي بدقة."
              >
                <input
                  type="text"
                  className="field-input nums"
                  dir="ltr"
                  required
                  maxLength={64}
                  value={ianaTimezone}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      ianaTimezone: e.target.value,
                    }))
                  }
                />
              </Tooltip>
            </label>
          </div>

          <div className="field-grid">
            <label className="field-label">
              <span>خط العرض (Latitude)</span>
              <Tooltip
                content="خط العرض الجغرافي (-90 إلى 90)"
                description="تحديثه يغيّر أوقات الصلاة المحسوبة مباشرة في الجدول بالأسفل."
              >
                <input
                  type="number"
                  className="field-input nums"
                  dir="ltr"
                  step="any"
                  min={-90}
                  max={90}
                  required
                  value={latitude}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, latitude: e.target.value }))
                  }
                />
              </Tooltip>
            </label>

            <label className="field-label">
              <span>خط الطول (Longitude)</span>
              <Tooltip
                content="خط الطول الجغرافي (-180 إلى 180)"
                description="يحدد توقيت الزوال والشروق والغروب بدقة لموقعك."
              >
                <input
                  type="number"
                  className="field-input nums"
                  dir="ltr"
                  step="any"
                  min={-180}
                  max={180}
                  required
                  value={longitude}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, longitude: e.target.value }))
                  }
                />
              </Tooltip>
            </label>
          </div>

          <div className="field-grid">
            <label className="field-label">
              <span>طريقة الحساب</span>
              <Tooltip
                content="الهيئة أو المعيار الحسابي"
                description="يحدد زوايا الفجر والعشاء المعتمدة في بلدك (مثل الهيئة المصرية أو أم القرى)."
              >
                <select
                  className="field-select"
                  value={calcMethod}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      calcMethod: e.target.value as CalcMethod,
                    }))
                  }
                >
                  {CALC_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </Tooltip>
            </label>

            <label className="field-label">
              <span>مذهب العصر</span>
              <Tooltip
                content="طريقة حساب وقت العصر"
                description="مذهب الجمهور يدخل العصر عند مثل ظل الشيء، والمذهب الحنفي عند مثليه."
              >
                <select
                  className="field-select"
                  value={asrMadhhab}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      asrMadhhab: e.target.value as AsrMadhhab,
                    }))
                  }
                >
                  <option value="Shafi">
                    الجمهور (الشافعي / المالكي / الحنبلي)
                  </option>
                  <option value="Hanafi">الحنفي</option>
                </select>
              </Tooltip>
            </label>
          </div>
        </div>
      </section>

      {/* Group 3: Live Prayer Timetable & Offset Fine-Tuning */}
      <section className="settings-group" aria-labelledby="offsets-group-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 className="settings-group-title" id="offsets-group-title">
              ضبط دقيق لمواقيت الصلاة (إزاحة الدقائق)
            </h3>
            <p className="settings-group-desc">
              قارن وقت الأذان المحسوب لليوم بتقويم بلدك وقدّم أو أخّر كل صلاة بالدقائق عند الحاجة.
            </p>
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
                    <Tooltip
                      content={`وقت ${field.label} المحسوب اليوم`}
                      description="يتحدّث فورياً مع تغيير المدينة أو طريقة الحساب أو دقائق الإزاحة."
                    >
                      <span
                        className="prayer-live-time nums"
                        aria-live="polite"
                      >
                        {liveTimeText}
                      </span>
                    </Tooltip>
                  </div>

                  <div className="prayer-offset-stepper">
                    <Tooltip
                      content="تقديم دقيقة للوراء (أبكر)"
                      description={`يُنقص إزاحة ${field.label} دقيقة واحدة لتبكير وقت الأذان.`}
                    >
                      <button
                        type="button"
                        className="prayer-step-btn"
                        aria-label={`تقديم ${field.label} دقيقة للوراء`}
                        disabled={busy || offsetVal <= -180}
                        onClick={() => {
                          setDraftOffsetText((prev) => {
                            const next = { ...prev };
                            delete next[field.key];
                            return next;
                          });
                          updateSingleOffset(field.key, offsetVal - 1);
                        }}
                      >
                        -
                      </button>
                    </Tooltip>

                    <Tooltip
                      content={`إزاحة ${field.label} بالدقائق`}
                      description="أدخل رقماً سالباً للتقديم للوراء أو موجباً للتأخير للأمام (-180 إلى +180)."
                    >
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
                          setDraftOffsetText((prev) => ({
                            ...prev,
                            [field.key]: String(offsetVal),
                          }))
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          setDraftOffsetText((prev) => ({
                            ...prev,
                            [field.key]: raw,
                          }));
                          if (raw.trim() === '' || raw.trim() === '-') return;
                          const parsed = Number(raw);
                          if (Number.isFinite(parsed)) {
                            updateSingleOffset(field.key, parsed);
                          }
                        }}
                        onBlur={() => {
                          const raw = draftOffsetText[field.key];
                          setDraftOffsetText((prev) => {
                            const next = { ...prev };
                            delete next[field.key];
                            return next;
                          });
                          if (raw !== undefined) {
                            const parsed = Number(raw);
                            updateSingleOffset(
                              field.key,
                              Number.isFinite(parsed) ? parsed : 0,
                            );
                          }
                        }}
                      />
                    </Tooltip>

                    <Tooltip
                      content="تأخير دقيقة للأمام (أبعد)"
                      description={`يزيد إزاحة ${field.label} دقيقة واحدة لتأخير وقت الأذان.`}
                    >
                      <button
                        type="button"
                        className="prayer-step-btn"
                        aria-label={`تأخير ${field.label} دقيقة للأمام`}
                        disabled={busy || offsetVal >= 180}
                        onClick={() => {
                          setDraftOffsetText((prev) => {
                            const next = { ...prev };
                            delete next[field.key];
                            return next;
                          });
                          updateSingleOffset(field.key, offsetVal + 1);
                        }}
                      >
                        +
                      </button>
                    </Tooltip>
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

      <div className="flex justify-end">
        <Tooltip
          content={
            isOnline
              ? 'حفظ إعدادات اليوم والموقع والمواقيت'
              : 'الحفظ متاح عند الاتصال بالإنترنت فقط'
          }
          description="يحفظ جميع التعديلات على الموقع وطريقة الحساب وإزاحات المواقيت."
        >
          <button
            type="submit"
            className="btn btn-live"
            data-testid="settings-rollover-save"
            aria-busy={busy}
            disabled={!isOnline || busy}
          >
            {busy && <span className="btn-spinner" aria-hidden="true" />}
            <span>{busy ? 'جاري الحفظ...' : 'حفظ إعدادات اليوم والمواقيت'}</span>
          </button>
        </Tooltip>
      </div>
    </form>
  );
}
