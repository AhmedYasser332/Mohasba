'use client';

import React, { useId, useMemo, useState } from 'react';
import {
  computePrayerTimesForDay,
  formatLocalIsoDate,
  getLocalTimeParts,
  resolvePeriodWindowsForDay,
  type AppSettings,
  type NtfyMode,
  type Period,
  type PrayerAnchor,
  type PrayerTimesForDay,
} from '@/domain';
import { Tooltip } from '../tooltip';
import '../../../app/ux-periods.css';

export interface PeriodScheduleValue {
  start_anchor: PrayerAnchor;
  start_offset_min: number;
  start_fixed_hhmm: string;
  end_anchor: PrayerAnchor;
  end_offset_min: number;
  end_fixed_hhmm: string;
  ntfy_enabled: boolean;
  ntfy_mode: NtfyMode;
  ntfy_offset_min: number;
}

export interface PeriodScheduleFieldsProps {
  value: PeriodScheduleValue;
  onChange: (next: PeriodScheduleValue) => void;
  disabled?: boolean;
  settings: AppSettings | null;
  todayIslamicDate: string | null;
}

type PrayerKey = 'fajr' | 'sunrise' | 'dhuhr' | 'asr' | 'maghrib' | 'isha';
type OffsetDirection = 'exact' | 'before' | 'after';

const PRAYER_ANCHORS: ReadonlyArray<{
  value: Exclude<PrayerAnchor, 'FIXED_TIME'>;
  prayerKey: PrayerKey;
  label: string;
}> = [
  { value: 'FAJR', prayerKey: 'fajr', label: 'الفجر' },
  { value: 'SUNRISE', prayerKey: 'sunrise', label: 'الشروق' },
  { value: 'DHUHR', prayerKey: 'dhuhr', label: 'الظهر' },
  { value: 'ASR', prayerKey: 'asr', label: 'العصر' },
  { value: 'MAGHRIB', prayerKey: 'maghrib', label: 'المغرب' },
  { value: 'ISHA', prayerKey: 'isha', label: 'العشاء' },
];

const QUICK_MINUTE_CHIPS = [10, 15, 30, 45, 60] as const;
const MS_PER_MINUTE = 60_000;

export function getPrayerAnchorLabel(anchor: PrayerAnchor | null): string {
  if (!anchor) return '';
  if (anchor === 'FIXED_TIME') return 'ساعة محددة';
  return PRAYER_ANCHORS.find((p) => p.value === anchor)?.label ?? '';
}

export function formatHourMinute12hAr(hour24: number, minute: number): string {
  const periodLabel = hour24 >= 12 ? 'م' : 'ص';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${String(hour12).padStart(2, '0')}:${String(minute).padStart(2, '0')} ${periodLabel}`;
}

export function formatHhmm12hAr(hhmm: string | null | undefined): string | null {
  if (!hhmm) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!match) return null;
  return formatHourMinute12hAr(Number(match[1]), Number(match[2]));
}

export function formatInstant12hAr(
  instantMs: number,
  ianaTimezone: string,
): string {
  const parts = getLocalTimeParts(instantMs, ianaTimezone);
  return formatHourMinute12hAr(parts.hour, parts.minute);
}

export function formatDurationAr(totalMinutes: number): string {
  const safeMin = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safeMin / 60);
  const mins = safeMin % 60;
  if (hours > 0 && mins > 0) return `${hours} س ${mins} د`;
  if (hours > 0) return `${hours} س`;
  return `${mins} د`;
}

export function formatPeriodBoundaryAr(
  anchor: PrayerAnchor | null,
  offsetMin: number,
  fixedHhmm: string | null,
): string {
  if (anchor === 'FIXED_TIME') {
    const formatted = formatHhmm12hAr(fixedHhmm);
    return `الساعة ${formatted ?? fixedHhmm ?? '00:00'}`;
  }
  const name = getPrayerAnchorLabel(anchor);
  if (offsetMin < 0) return `${name} (قبل ${Math.abs(offsetMin)} د)`;
  if (offsetMin > 0) return `${name} (بعد ${offsetMin} د)`;
  return name;
}

export function formatAnchorSummaryAr(period: Period): string {
  if (period.side === 'DAILY_GROUP') return 'مجموعة يومية';
  const startText = formatPeriodBoundaryAr(
    period.start_anchor ?? 'FAJR',
    period.start_offset_min,
    period.start_fixed_hhmm,
  );
  const endText = formatPeriodBoundaryAr(
    period.end_anchor ?? 'SUNRISE',
    period.end_offset_min,
    period.end_fixed_hhmm,
  );
  return `من ${startText} إلى ${endText}`;
}

function getPrayerKeyForAnchor(anchor: PrayerAnchor): PrayerKey {
  return (
    PRAYER_ANCHORS.find((p) => p.value === anchor)?.prayerKey ?? 'fajr'
  );
}

function getDirectionFromOffset(offsetMin: number): OffsetDirection {
  if (offsetMin < 0) return 'before';
  if (offsetMin > 0) return 'after';
  return 'exact';
}

interface BoundaryScheduleEditorProps {
  boundary: 'start' | 'end';
  anchor: PrayerAnchor;
  offsetMin: number;
  fixedHhmm: string;
  prayerTimes: PrayerTimesForDay | null;
  ianaTimezone: string | null;
  disabled: boolean;
  onChange: (patch: {
    anchor: PrayerAnchor;
    offset_min: number;
    fixed_hhmm: string;
  }) => void;
}

function BoundaryScheduleEditor({
  boundary,
  anchor,
  offsetMin,
  fixedHhmm,
  prayerTimes,
  ianaTimezone,
  disabled,
  onChange,
}: BoundaryScheduleEditorProps) {
  const titleId = useId();
  const modeLabelId = useId();
  const dirLabelId = useId();
  const isStart = boundary === 'start';
  const isFixed = anchor === 'FIXED_TIME';
  const defaultPrayer: Exclude<PrayerAnchor, 'FIXED_TIME'> = isStart
    ? 'FAJR'
    : 'SUNRISE';

  const [lastPrayerAnchor, setLastPrayerAnchor] = useState<
    Exclude<PrayerAnchor, 'FIXED_TIME'>
  >(() => (anchor !== 'FIXED_TIME' ? anchor : defaultPrayer));
  const [lastPositiveMinutes, setLastPositiveMinutes] = useState<number>(() =>
    Math.abs(offsetMin) > 0 ? Math.min(360, Math.abs(offsetMin)) : 15,
  );
  const [draftMinutesText, setDraftMinutesText] = useState<string | null>(null);

  const direction = getDirectionFromOffset(offsetMin);
  const absMinutes = Math.min(360, Math.max(1, Math.abs(offsetMin) || lastPositiveMinutes));
  const formattedFixedTime = formatHhmm12hAr(fixedHhmm);

  const handleSelectMode = (targetMode: 'prayer' | 'fixed') => {
    if (disabled) return;
    if (targetMode === 'fixed') {
      if (anchor !== 'FIXED_TIME') {
        setLastPrayerAnchor(anchor);
      }
      setDraftMinutesText(null);
      onChange({
        anchor: 'FIXED_TIME',
        offset_min: 0,
        fixed_hhmm: fixedHhmm || (isStart ? '21:00' : '23:30'),
      });
    } else {
      setDraftMinutesText(null);
      onChange({
        anchor: lastPrayerAnchor,
        offset_min: offsetMin,
        fixed_hhmm: fixedHhmm,
      });
    }
  };

  const handleSelectDirection = (nextDir: OffsetDirection) => {
    if (disabled || isFixed) return;
    setDraftMinutesText(null);
    if (nextDir === 'exact') {
      if (offsetMin !== 0) {
        setLastPositiveMinutes(Math.min(360, Math.max(1, Math.abs(offsetMin))));
      }
      onChange({ anchor, offset_min: 0, fixed_hhmm: fixedHhmm });
      return;
    }
    const mag = Math.min(
      360,
      Math.max(1, Math.abs(offsetMin) || lastPositiveMinutes),
    );
    setLastPositiveMinutes(mag);
    onChange({
      anchor,
      offset_min: nextDir === 'before' ? -mag : mag,
      fixed_hhmm: fixedHhmm,
    });
  };

  const commitMinutesMagnitude = (rawMag: number) => {
    const clamped = Math.min(360, Math.max(1, Math.round(rawMag)));
    setLastPositiveMinutes(clamped);
    const signed = direction === 'before' ? -clamped : clamped;
    onChange({ anchor, offset_min: signed, fixed_hhmm: fixedHhmm });
  };

  const prayerLabel = getPrayerAnchorLabel(anchor);
  const basePrayerMs =
    !isFixed && prayerTimes ? prayerTimes[getPrayerKeyForAnchor(anchor)] : null;
  const shiftedMs =
    basePrayerMs !== null ? basePrayerMs + offsetMin * MS_PER_MINUTE : null;
  const resultingTimeText =
    shiftedMs !== null && ianaTimezone
      ? formatInstant12hAr(shiftedMs, ianaTimezone)
      : null;

  const explanationText = (() => {
    if (direction === 'exact') {
      return resultingTimeText
        ? `في وقت أذان ${prayerLabel} تماماً ← ${resultingTimeText}`
        : `في وقت أذان ${prayerLabel} تماماً دون تقديم أو تأخير`;
    }
    if (direction === 'before') {
      const base = `قبل ${prayerLabel} بـ ${Math.abs(offsetMin)} دقيقة (إزاحة للوراء)`;
      return resultingTimeText ? `${base} ← ${resultingTimeText}` : base;
    }
    const base = `بعد ${prayerLabel} بـ ${Math.abs(offsetMin)} دقيقة (إزاحة للأمام)`;
    return resultingTimeText ? `${base} ← ${resultingTimeText}` : base;
  })();

  return (
    <section className="period-boundary-card" aria-labelledby={titleId}>
      <div className="period-boundary-header">
        <h3 className="period-boundary-title" id={titleId}>
          {isStart ? 'بداية الفترة' : 'نهاية الفترة'}
        </h3>

        <div
          className="period-mode-seg"
          role="radiogroup"
          aria-labelledby={modeLabelId}
        >
          <span id={modeLabelId} className="sr-only">
            {isStart ? 'نوع تحديد بداية الفترة' : 'نوع تحديد نهاية الفترة'}
          </span>
          <Tooltip
            content="ربط بوقت صلاة"
            description="يتغير الموعد يومياً مع تغيّر أوقات الأذان، مع إمكانية التقديم أو التأخير بالدقائق."
          >
            <button
              type="button"
              role="radio"
              aria-checked={!isFixed}
              className="period-mode-btn"
              disabled={disabled}
              onClick={() => handleSelectMode('prayer')}
            >
              مرتبط بصلاة
            </button>
          </Tooltip>
          <Tooltip
            content="الساعة الدقيقة (وقت ثابت)"
            description="تثبيت هذه النقطة على ساعة محددة يومياً بغض النظر عن تغيّر مواقيت الصلاة."
          >
            <button
              type="button"
              role="radio"
              aria-checked={isFixed}
              className="period-mode-btn"
              disabled={disabled}
              onClick={() => handleSelectMode('fixed')}
            >
              ساعة محددة
            </button>
          </Tooltip>
        </div>
      </div>

      {isFixed ? (
        <div className="period-fixed-time-row">
          <label className="field-label">
            <span>{isStart ? 'ساعة البداية الدقيقة' : 'ساعة النهاية الدقيقة'}</span>
            <div className="period-fixed-time-input-wrap">
              <Tooltip
                content={isStart ? 'اختر ساعة البداية الثابتة' : 'اختر ساعة النهاية الثابتة'}
                description="أدخل التوقيت بنظام 24 ساعة أو من منتقي الوقت، وستظهر قراءته المباشرة بنظام 12 ساعة."
              >
                <input
                  type="time"
                  dir="ltr"
                  required
                  className="field-input nums period-time-input"
                  data-testid={
                    isStart ? 'period-start-fixed-time' : 'period-end-fixed-time'
                  }
                  disabled={disabled}
                  value={fixedHhmm}
                  onChange={(e) =>
                    onChange({
                      anchor: 'FIXED_TIME',
                      offset_min: 0,
                      fixed_hhmm: e.target.value,
                    })
                  }
                />
              </Tooltip>
              {formattedFixedTime && (
                <span
                  className="period-time-pill nums"
                  aria-live="polite"
                >
                  {formattedFixedTime}
                </span>
              )}
            </div>
          </label>
          <p className="period-boundary-helper">
            {isStart
              ? 'تبدأ في هذه الساعة الدقيقة يومياً بغض النظر عن تغيّر أوقات الصلاة.'
              : 'تنتهي في هذه الساعة الدقيقة يومياً بغض النظر عن تغيّر أوقات الصلاة.'}
          </p>
        </div>
      ) : (
        <div className="period-prayer-fields">
          <label className="field-label">
            <span>{isStart ? 'الصلاة المرجعية للبداية' : 'الصلاة المرجعية للنهاية'}</span>
            <Tooltip
              content="اختر الصلاة المرجعية"
              description="تظهر أوقات الصلاة المحسوبة لليوم بجانب كل صلاة لمساعدتك على اختيار المرجع الصحيح."
            >
              <select
                className="field-select nums"
                disabled={disabled}
                value={anchor}
                onChange={(e) => {
                  const nextAnchor = e.target.value as Exclude<
                    PrayerAnchor,
                    'FIXED_TIME'
                  >;
                  setLastPrayerAnchor(nextAnchor);
                  onChange({
                    anchor: nextAnchor,
                    offset_min: offsetMin,
                    fixed_hhmm: fixedHhmm,
                  });
                }}
              >
                {PRAYER_ANCHORS.map((opt) => {
                  const liveText =
                    prayerTimes && ianaTimezone
                      ? formatInstant12hAr(
                          prayerTimes[opt.prayerKey],
                          ianaTimezone,
                        )
                      : null;
                  return (
                    <option key={opt.value} value={opt.value}>
                      {liveText ? `${opt.label} — ${liveText}` : opt.label}
                    </option>
                  );
                })}
              </select>
            </Tooltip>
          </label>

          <div className="period-offset-block">
            <div className="period-offset-label-row">
              <span className="period-offset-label" id={dirLabelId}>
                الضبط الزمني عن الأذان
              </span>
            </div>

            <div
              className="period-direction-seg"
              role="radiogroup"
              aria-labelledby={dirLabelId}
            >
              <Tooltip
                content="في وقت الأذان تماماً"
                description="دون أي إزاحة؛ يبدأ/ينتهي مع دخول وقت الصلاة مباشرة."
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={direction === 'exact'}
                  data-direction="exact"
                  className="period-direction-btn"
                  disabled={disabled}
                  onClick={() => handleSelectDirection('exact')}
                >
                  بالضبط
                </button>
              </Tooltip>

              <Tooltip
                content="تقديم للوراء (أبكر)"
                description="يُبكر الموعد بعدد الدقائق المحدد قبل حلول وقت الأذان."
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={direction === 'before'}
                  data-direction="before"
                  className="period-direction-btn"
                  disabled={disabled}
                  onClick={() => handleSelectDirection('before')}
                >
                  قبل الصلاة
                </button>
              </Tooltip>

              <Tooltip
                content="تأخير للأمام (أبعد)"
                description="يُؤخر الموعد بعدد الدقائق المحدد بعد دخول وقت الأذان."
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={direction === 'after'}
                  data-direction="after"
                  className="period-direction-btn"
                  disabled={disabled}
                  onClick={() => handleSelectDirection('after')}
                >
                  بعد الصلاة
                </button>
              </Tooltip>
            </div>

            {direction !== 'exact' && (
              <div className="period-offset-controls">
                <div className="period-offset-input-group">
                  <Tooltip
                    content="عدد دقائق الإزاحة"
                    description="أدخل قيمة موجبة من 1 إلى 360 دقيقة؛ الاتجاه يتحدد من الزر المختار أعلاه."
                  >
                    <input
                      type="number"
                      dir="ltr"
                      min={1}
                      max={360}
                      className="field-input nums period-offset-min-input"
                      aria-label={
                        isStart
                          ? 'دقائق إزاحة بداية الفترة'
                          : 'دقائق إزاحة نهاية الفترة'
                      }
                      disabled={disabled}
                      value={draftMinutesText ?? String(absMinutes)}
                      onFocus={() => setDraftMinutesText(String(absMinutes))}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setDraftMinutesText(raw);
                        if (raw.trim() === '') return;
                        const parsed = Number(raw);
                        if (Number.isFinite(parsed) && parsed >= 1) {
                          commitMinutesMagnitude(parsed);
                        }
                      }}
                      onBlur={() => {
                        const raw = draftMinutesText;
                        setDraftMinutesText(null);
                        if (raw !== null) {
                          const parsed = Number(raw);
                          commitMinutesMagnitude(
                            Number.isFinite(parsed) && parsed >= 1
                              ? parsed
                              : lastPositiveMinutes,
                          );
                        }
                      }}
                    />
                  </Tooltip>
                  <span className="period-offset-unit">دقيقة</span>
                </div>

                <div className="period-minute-chips">
                  {QUICK_MINUTE_CHIPS.map((chipMin) => {
                    const isActive = absMinutes === chipMin;
                    return (
                      <button
                        key={chipMin}
                        type="button"
                        className={`period-minute-chip ${isActive ? 'is-active' : ''}`}
                        disabled={disabled}
                        onClick={() => {
                          setDraftMinutesText(null);
                          commitMinutesMagnitude(chipMin);
                        }}
                      >
                        {chipMin} د
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <p className="period-offset-explain nums" aria-live="polite">
              {explanationText}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}

export function PeriodScheduleFields({
  value,
  onChange,
  disabled = false,
  settings,
  todayIslamicDate,
}: PeriodScheduleFieldsProps) {
  const [mountNowMs] = useState(() => Date.now());
  const [draftNtfyMinutes, setDraftNtfyMinutes] = useState<string | null>(null);

  const effectiveIsoDate = useMemo(() => {
    if (todayIslamicDate) return todayIslamicDate;
    if (settings) return formatLocalIsoDate(mountNowMs, settings.iana_timezone);
    return new Date(mountNowMs).toISOString().slice(0, 10);
  }, [mountNowMs, settings, todayIslamicDate]);

  const prayerTimes = useMemo(() => {
    if (!settings) return null;
    try {
      return computePrayerTimesForDay(effectiveIsoDate, settings);
    } catch {
      return null;
    }
  }, [effectiveIsoDate, settings]);

  const previewWindow = useMemo(() => {
    if (!settings) return null;
    try {
      const syntheticPeriod: Period = {
        id: '00000000-0000-4000-8000-000000000000',
        title: 'معاينة',
        side: 'TIME_BOUND',
        sort_order: 1,
        start_anchor: value.start_anchor,
        start_offset_min:
          value.start_anchor === 'FIXED_TIME' ? 0 : value.start_offset_min,
        start_fixed_hhmm:
          value.start_anchor === 'FIXED_TIME' ? value.start_fixed_hhmm : null,
        end_anchor: value.end_anchor,
        end_offset_min:
          value.end_anchor === 'FIXED_TIME' ? 0 : value.end_offset_min,
        end_fixed_hhmm:
          value.end_anchor === 'FIXED_TIME' ? value.end_fixed_hhmm : null,
        ntfy_enabled: value.ntfy_enabled,
        ntfy_mode: value.ntfy_mode,
        ntfy_offset_min: Math.min(
          180,
          Math.max(1, Number(value.ntfy_offset_min) || 25),
        ),
        active_from: effectiveIsoDate,
        archived_at: null,
      };
      const resolved = resolvePeriodWindowsForDay(
        effectiveIsoDate,
        [syntheticPeriod],
        settings,
        mountNowMs,
        { includeInactive: true },
      );
      return resolved[0] ?? null;
    } catch {
      return null;
    }
  }, [effectiveIsoDate, mountNowMs, settings, value]);

  const previewSummary = useMemo(() => {
    if (!previewWindow || !settings) return null;
    const startText = formatInstant12hAr(
      previewWindow.startInstant,
      settings.iana_timezone,
    );
    const endText = formatInstant12hAr(
      previewWindow.endInstant,
      settings.iana_timezone,
    );
    const startLocalIso = formatLocalIsoDate(
      previewWindow.startInstant,
      settings.iana_timezone,
    );
    const endLocalIso = formatLocalIsoDate(
      previewWindow.endInstant,
      settings.iana_timezone,
    );
    const crossesNextDay = endLocalIso > startLocalIso;
    const durationMin = Math.max(
      0,
      Math.round((previewWindow.endInstant - previewWindow.startInstant) / MS_PER_MINUTE),
    );
    return {
      startText,
      endText,
      crossesNextDay,
      durationText: formatDurationAr(durationMin),
    };
  }, [previewWindow, settings]);

  const ntfyFireSummary = useMemo(() => {
    if (!value.ntfy_enabled || !previewWindow || !settings) return null;
    const clampedMin = Math.min(
      180,
      Math.max(1, Number(value.ntfy_offset_min) || 25),
    );
    const fireInstant =
      value.ntfy_mode === 'post_start'
        ? previewWindow.startInstant + clampedMin * MS_PER_MINUTE
        : previewWindow.endInstant - clampedMin * MS_PER_MINUTE;
    const fireText = formatInstant12hAr(fireInstant, settings.iana_timezone);
    const startLocalIso = formatLocalIsoDate(
      previewWindow.startInstant,
      settings.iana_timezone,
    );
    const fireLocalIso = formatLocalIsoDate(
      fireInstant,
      settings.iana_timezone,
    );
    const isNextDay = fireLocalIso > startLocalIso;
    const outOfWindow =
      fireInstant < previewWindow.startInstant ||
      fireInstant > previewWindow.endInstant;
    return { fireText, isNextDay, outOfWindow };
  }, [previewWindow, settings, value.ntfy_enabled, value.ntfy_mode, value.ntfy_offset_min]);

  return (
    <div className="period-schedule-stack">
      <BoundaryScheduleEditor
        boundary="start"
        anchor={value.start_anchor}
        offsetMin={value.start_offset_min}
        fixedHhmm={value.start_fixed_hhmm}
        prayerTimes={prayerTimes}
        ianaTimezone={settings?.iana_timezone ?? null}
        disabled={disabled}
        onChange={(patch) =>
          onChange({
            ...value,
            start_anchor: patch.anchor,
            start_offset_min: patch.offset_min,
            start_fixed_hhmm: patch.fixed_hhmm,
          })
        }
      />

      <BoundaryScheduleEditor
        boundary="end"
        anchor={value.end_anchor}
        offsetMin={value.end_offset_min}
        fixedHhmm={value.end_fixed_hhmm}
        prayerTimes={prayerTimes}
        ianaTimezone={settings?.iana_timezone ?? null}
        disabled={disabled}
        onChange={(patch) =>
          onChange({
            ...value,
            end_anchor: patch.anchor,
            end_offset_min: patch.offset_min,
            end_fixed_hhmm: patch.fixed_hhmm,
          })
        }
      />

      {previewSummary ? (
        <div className="period-preview-banner nums" aria-live="polite">
          <span className="period-preview-text">
            النافذة اليوم: تبدأ {previewSummary.startText} ← تنتهي{' '}
            {previewSummary.crossesNextDay ? 'غداً ' : ''}
            {previewSummary.endText}
          </span>
          <span className="period-preview-duration">
            المدة: {previewSummary.durationText}
          </span>
        </div>
      ) : (
        <div className="period-preview-banner is-muted">
          <span>أدخل توقيتاً صحيحاً لعرض معاينة النافذة اليوم.</span>
        </div>
      )}

      <div className="period-ntfy-card">
        <Tooltip
          content="تذكير ذكي عبر ntfy"
          description="يرسل الإشعار فقط إذا بقيت أعمال غير مسجلة في هذه الفترة، ويُكتم تلقائياً أثناء ساعات الهدوء."
        >
          <label className="check-row period-ntfy-toggle">
            <input
              type="checkbox"
              disabled={disabled}
              checked={value.ntfy_enabled}
              onChange={(e) =>
                onChange({
                  ...value,
                  ntfy_enabled: e.target.checked,
                })
              }
            />
            <span>تفعيل تذكير ntfy لهذه الفترة</span>
          </label>
        </Tooltip>

        {value.ntfy_enabled && (
          <>
            <div className="period-ntfy-grid">
              <label className="field-label">
                <span>نمط التذكير</span>
                <Tooltip
                  content="توقيت إرسال التذكير"
                  description="«قبل انتهاء الوقت» ينبهك قبل إغلاق الفترة، و«بعد دخول الوقت» ينبهك بعد بدايتها."
                >
                  <select
                    className="field-select"
                    disabled={disabled}
                    value={value.ntfy_mode}
                    onChange={(e) =>
                      onChange({
                        ...value,
                        ntfy_mode: e.target.value as NtfyMode,
                      })
                    }
                  >
                    <option value="pre_expiry">قبل انتهاء الوقت</option>
                    <option value="post_start">بعد دخول الوقت</option>
                  </select>
                </Tooltip>
              </label>

              <label className="field-label">
                <span>المدة (دقيقة)</span>
                <Tooltip
                  content="مدة التذكير بالدقائق (1 إلى 180)"
                  description="عدد الدقائق قبل نهاية الفترة أو بعد بدايتها لإرسال إشعار المتابعة."
                >
                  <input
                    type="number"
                    dir="ltr"
                    className="field-input nums"
                    min={1}
                    max={180}
                    disabled={disabled}
                    value={draftNtfyMinutes ?? String(value.ntfy_offset_min)}
                    onFocus={() =>
                      setDraftNtfyMinutes(String(value.ntfy_offset_min))
                    }
                    onChange={(e) => {
                      const raw = e.target.value;
                      setDraftNtfyMinutes(raw);
                      if (raw.trim() === '') return;
                      const parsed = Number(raw);
                      if (Number.isFinite(parsed) && parsed >= 1) {
                        onChange({
                          ...value,
                          ntfy_offset_min: Math.min(180, Math.round(parsed)),
                        });
                      }
                    }}
                    onBlur={() => {
                      const raw = draftNtfyMinutes;
                      setDraftNtfyMinutes(null);
                      if (raw !== null) {
                        const parsed = Number(raw);
                        const clamped =
                          Number.isFinite(parsed) && parsed >= 1
                            ? Math.min(180, Math.round(parsed))
                            : 25;
                        onChange({
                          ...value,
                          ntfy_offset_min: clamped,
                        });
                      }
                    }}
                  />
                </Tooltip>
              </label>
            </div>

            {ntfyFireSummary && (
              <p className="period-ntfy-fire-note nums" aria-live="polite">
                موعد التذكير اليوم: {ntfyFireSummary.isNextDay ? 'غداً ' : ''}
                {ntfyFireSummary.fireText}
                {ntfyFireSummary.outOfWindow
                  ? ' (خارج مدة النافذة الحالية)'
                  : ''}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
