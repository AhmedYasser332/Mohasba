'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AR_STRINGS,
  computePrayerTimesForDay,
  formatLocalIsoDate,
  type AsrMadhhab,
  type CalcMethod,
  type PrayerOffsets,
  type RolloverMode,
} from '@/domain';
import { useMohasba, useMohasbaClock } from '../../store/mohasba-provider';
import { CITY_PRESETS } from '../../utils/presets';
import {
  clampOffsetMinutes,
  findMatchingCityPresetId,
  OFFSET_FIELDS,
  resolveOffsetsWithDraftText,
  RolloverAdvancedOffsetsCard,
  ZERO_OFFSETS,
} from './rollover-advanced-offsets-card';
import {
  SettingsAdvancedDrawer,
  useSettingsNavigation,
} from './settings-advanced-drawer';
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

export function RolloverLocationSection() {
  const { settings, isOnline, todayIslamicDate, updateSettings } = useMohasba();
  const { nowMs } = useMohasbaClock();
  const { navigateToSection, setUnsavedGuard } = useSettingsNavigation();

  const [draft, setDraft] = useState<RolloverFormDraft>({});
  const [draftOffsetText, setDraftOffsetText] = useState<
    Partial<Record<keyof PrayerOffsets, string>>
  >({});
  const [busy, setBusy] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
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
    () => draft.offsets ?? settings?.prayer_offsets ?? ZERO_OFFSETS,
    [draft.offsets, settings?.prayer_offsets],
  );
  const resolvedOffsets = useMemo<PrayerOffsets>(
    () => resolveOffsetsWithDraftText(offsets, draftOffsetText),
    [draftOffsetText, offsets],
  );

  // Dirty check spans ALL fields (both visible essentials and hidden advanced drawer fields)
  const isDirty = useMemo(() => {
    if (!settings) return false;
    const savedOffsets = settings.prayer_offsets ?? ZERO_OFFSETS;
    const offsetsChanged = OFFSET_FIELDS.some(
      (f) => resolvedOffsets[f.key] !== savedOffsets[f.key],
    );
    return (
      rolloverMode !== settings.rollover_mode ||
      weekStartDay !== settings.week_start_day ||
      cityName.trim() !== settings.city_name.trim() ||
      ianaTimezone.trim() !== settings.iana_timezone.trim() ||
      latitude.trim() !== String(settings.latitude) ||
      longitude.trim() !== String(settings.longitude) ||
      calcMethod !== settings.calc_method ||
      asrMadhhab !== settings.asr_madhhab ||
      offsetsChanged
    );
  }, [
    asrMadhhab,
    calcMethod,
    cityName,
    ianaTimezone,
    latitude,
    longitude,
    resolvedOffsets,
    rolloverMode,
    settings,
    weekStartDay,
  ]);

  useEffect(() => {
    setUnsavedGuard(
      isDirty
        ? {
            isDirty: true,
            message: 'تغييرات غير محفوظة في المواقيت — تجاهلها والمغادرة؟',
          }
        : null,
    );
    return () => setUnsavedGuard(null);
  }, [isDirty, setUnsavedGuard]);

  const livePrayerTimes = useMemo(() => {
    if (!settings) return null;
    const latNum =
      latitude.trim() === '' ? Number.NaN : Number(latitude.trim());
    const lonNum =
      longitude.trim() === '' ? Number.NaN : Number(longitude.trim());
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
      const isoDate = todayIslamicDate ?? formatLocalIsoDate(nowMs, tz);
      return computePrayerTimesForDay(isoDate, {
        rollover_mode: rolloverMode,
        iana_timezone: tz,
        latitude: latNum,
        longitude: lonNum,
        calc_method: calcMethod,
        asr_madhhab: asrMadhhab,
        prayer_offsets: resolvedOffsets,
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
    resolvedOffsets,
    rolloverMode,
    settings,
    todayIslamicDate,
  ]);

  if (!settings) return null;

  const selectedPreset = findMatchingCityPresetId({
    city_name: cityName,
    iana_timezone: ianaTimezone,
    latitude: latitude.trim() === '' ? Number.NaN : Number(latitude.trim()),
    longitude: longitude.trim() === '' ? Number.NaN : Number(longitude.trim()),
    calc_method: calcMethod,
  });

  const nonZeroOffsetsCount = OFFSET_FIELDS.filter(
    (f) => resolvedOffsets[f.key] !== 0,
  ).length;
  const hasNonZeroOffset = nonZeroOffsetsCount > 0;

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

  const handleDetectGpsAndTimezone = () => {
    if (gpsBusy) return;
    let detectedTz: string | null = null;
    try {
      detectedTz = Intl.DateTimeFormat().resolvedOptions().timeZone || null;
    } catch {
      detectedTz = null;
    }
    if (detectedTz) {
      setDraft((prev) => ({ ...prev, ianaTimezone: detectedTz! }));
    }
    if (
      typeof navigator === 'undefined' ||
      !navigator.geolocation ||
      typeof navigator.geolocation.getCurrentPosition !== 'function'
    ) {
      setFeedback({
        text: detectedTz
          ? `تم ضبط المنطقة الزمنية (${detectedTz})، ولكن المتصفح لا يدعم تحديد الموقع GPS.`
          : 'المتصفح لا يدعم تحديد الموقع الجغرافي (GPS).',
        isError: !detectedTz,
      });
      return;
    }
    setGpsBusy(true);
    setFeedback(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(4));
        const lon = Number(pos.coords.longitude.toFixed(4));
        setDraft((prev) => ({
          ...prev,
          latitude: String(lat),
          longitude: String(lon),
          ...(detectedTz ? { ianaTimezone: detectedTz } : {}),
        }));
        setGpsBusy(false);
        setFeedback({
          text: 'تم التقاط إحداثيات موقعك والمنطقة الزمنية — اضغط «حفظ» لاعتماد التغيير.',
          isError: false,
        });
      },
      () => {
        setGpsBusy(false);
        setFeedback({
          text: detectedTz
            ? `تم ضبط المنطقة الزمنية (${detectedTz})، وتعذر الوصول للموقع الجغرافي (تأكد من إذن الموقع).`
            : 'تعذر الوصول للموقع الجغرافي — تأكد من السماح للمتصفح بإذن الموقع.',
          isError: true,
        });
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  };

  const handleResetOffsets = () => {
    setDraftOffsetText({});
    setDraft((prev) => ({ ...prev, offsets: { ...ZERO_OFFSETS } }));
    setFeedback({
      text: 'تم تصفير جميع إزاحات الدقائق — اضغط «حفظ» لاعتماد التغيير.',
      isError: false,
    });
  };

  const updateSingleOffset = (key: keyof PrayerOffsets, nextValue: number) => {
    const clamped = clampOffsetMinutes(nextValue);
    setDraft((prev) => ({
      ...prev,
      offsets: {
        ...(prev.offsets ?? settings.prayer_offsets ?? ZERO_OFFSETS),
        [key]: clamped,
      },
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy) return;

    const latNum =
      latitude.trim() === '' ? Number.NaN : Number(latitude.trim());
    const lonNum =
      longitude.trim() === '' ? Number.NaN : Number(longitude.trim());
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
      navigateToSection('rollover', {
        jump: {
          settingId: 'rollover-coords-tz',
          drawerId: 'rollover-advanced',
        },
      });
      return;
    }

    const trimmedTz = ianaTimezone.trim();
    try {
      if (!trimmedTz) throw new Error('empty');
      new Intl.DateTimeFormat('en-CA', { timeZone: trimmedTz });
    } catch {
      setFeedback({
        text: 'المنطقة الزمنية غير صالحة (مثال: Africa/Cairo أو Asia/Riyadh).',
        isError: true,
      });
      navigateToSection('rollover', {
        jump: {
          settingId: 'rollover-coords-tz',
          drawerId: 'rollover-advanced',
        },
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
        iana_timezone: trimmedTz,
        latitude: latNum,
        longitude: lonNum,
        calc_method: calcMethod,
        asr_madhhab: asrMadhhab,
        prayer_offsets: resolvedOffsets,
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

      {/* Essentials: Rollover & Week Start */}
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
          <div className="settings-row" data-setting-id="rollover-mode">
            <div className="settings-row-info">
              <span className="settings-row-title">بداية اليوم المحاسبي</span>
              <span className="settings-row-desc">
                {rolloverMode === 'MAGHRIB'
                  ? 'في الوضع الشرعي «من المغرب إلى المغرب» يبدأ اليوم الجديد عند أذان المغرب (ليلته ثم نهاره حتى المغرب التالي)، متوافقاً مع التاريخ الهجري والأيام البيض. لا يُعدّل التبديل أي سجلات سابقة.'
                  : rolloverMode === 'MIDNIGHT'
                    ? 'يبدأ اليوم المحاسبي عند منتصف الليل (00:00) بالتقويم المدني. لا يُعدّل التبديل أي سجلات سابقة.'
                    : 'في الوضع الافتراضي «من الفجر إلى الفجر» يتبع قيام الليل والوتر يومك الحالي حتى أذان الفجر. لا يُعدّل التبديل أي سجلات سابقة.'}
              </span>
            </div>
            <div className="settings-row-control">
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
                <option value="MAGHRIB">
                  {AR_STRINGS.settings.rolloverMaghrib}
                </option>
                <option value="MIDNIGHT">
                  {AR_STRINGS.settings.rolloverMidnight}
                </option>
              </select>
            </div>
          </div>

          <div className="settings-row" data-setting-id="rollover-week-start">
            <div className="settings-row-info">
              <span className="settings-row-title">بداية الأسبوع</span>
              <span className="settings-row-desc">
                أول يوم يبدأ به شريط الأيام والجدول الأسبوعي.
              </span>
            </div>
            <div className="settings-row-control">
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
            </div>
          </div>
        </div>
      </section>

      {/* Essentials: City & GPS */}
      <section
        className="settings-group"
        aria-labelledby="location-group-title"
        data-setting-id="rollover-city"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 className="settings-group-title" id="location-group-title">
              المدينة والموقع الجغرافي
            </h3>
            <p className="settings-group-desc">
              حساب محلي لمواقيت الصلاة دون اتصال بالإنترنت حسب مدينتك.
            </p>
          </div>
          <div className="settings-group-actions">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="settings-use-gps-btn"
              disabled={gpsBusy || busy}
              onClick={handleDetectGpsAndTimezone}
            >
              {gpsBusy
                ? 'جاري تحديد الموقع...'
                : 'استخدام موقعي (GPS) والمنطقة الزمنية'}
            </button>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <div className="field-grid">
            <label className="field-label">
              <span>مدينة جاهزة</span>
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
            </label>

            <label className="field-label">
              <span>اسم المدينة</span>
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
            </label>
          </div>
        </div>
      </section>

      {/* Contextual Advanced Drawer: Calc Method, Madhhab, Raw Coords, 6 Prayer Offsets */}
      <SettingsAdvancedDrawer
        id="rollover-advanced"
        title="ضبط دقيق للمواقيت وإزاحة الأذان"
        subtitle="طريقة الحساب، مذهب العصر، الإحداثيات اليدوية، وتقديم أو تأخير كل صلاة بالدقائق."
        modifiedCount={nonZeroOffsetsCount}
        defaultOpen={OFFSET_FIELDS.some(
          (f) => (settings.prayer_offsets?.[f.key] ?? 0) !== 0,
        )}
      >
        <RolloverAdvancedOffsetsCard
          ianaTimezone={ianaTimezone}
          latitude={latitude}
          longitude={longitude}
          calcMethod={calcMethod}
          asrMadhhab={asrMadhhab}
          offsets={resolvedOffsets}
          draftOffsetText={draftOffsetText}
          livePrayerTimes={livePrayerTimes}
          hasNonZeroOffset={hasNonZeroOffset}
          busy={busy}
          onChangeField={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
          onChangeOffsetText={setDraftOffsetText}
          onUpdateSingleOffset={updateSingleOffset}
          onResetOffsets={handleResetOffsets}
        />
      </SettingsAdvancedDrawer>

      {/* Persistent Save Bar outside the drawer */}
      <div
        className={`settings-sticky-save-bar ${isDirty ? 'is-dirty' : ''}`}
        data-testid="settings-rollover-save-bar"
      >
        <div className="flex flex-wrap items-center gap-2">
          {isDirty ? (
            <span
              className="settings-dirty-pill"
              data-testid="settings-rollover-dirty-badge"
            >
              تغييرات غير محفوظة
            </span>
          ) : (
            <span className="panel-meta">جميع إعدادات المواقيت محفوظة</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isDirty && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => {
                setDraft({});
                setDraftOffsetText({});
                setFeedback(null);
              }}
            >
              تراجع
            </button>
          )}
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
        </div>
      </div>
    </form>
  );
}
