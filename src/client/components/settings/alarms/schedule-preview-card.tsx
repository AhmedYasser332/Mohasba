'use client';

import React, { useMemo, useState } from 'react';
import {
  buildNativeSchedulerSnapshot,
  type Action,
  type AlarmRule,
  type AppSettings,
  type DailyLog,
  type Period,
  type ScheduledAlarmSource,
  type TargetVersion,
} from '@/domain';
import {
  ALERT_STYLE_LABELS_AR,
  getAlarmSoundLabelAr,
} from './alarms-ui-constants';

interface SchedulePreviewCardProps {
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  logs: readonly DailyLog[];
  alarmRules: readonly AlarmRule[];
}

const SOURCE_LABELS_AR: Record<ScheduledAlarmSource, string> = {
  custom_rule: 'منبه مخصص',
  period_legacy: 'تذكير فترة',
  nightly_digest: 'ملخص ليلي',
};

function formatTriggerInTimezone(ms: number, ianaTimezone: string): string {
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      timeZone: ianaTimezone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function SchedulePreviewCard({
  settings,
  periods,
  actions,
  targetVersions,
  logs,
  alarmRules,
}: SchedulePreviewCardProps) {
  const [horizonDays, setHorizonDays] = useState<7 | 14>(7);
  const [referenceNowMs, setReferenceNowMs] = useState<number>(() =>
    Date.now(),
  );

  const snapshot = useMemo(
    () =>
      buildNativeSchedulerSnapshot({
        nowMs: referenceNowMs,
        horizonDays,
        maxAlarms: 120,
        includeLegacyPeriodReminders: true,
        hasLocalCustomAudio: false,
        settings,
        periods,
        actions,
        targetVersions,
        dailyLogs: logs,
        alarmRules,
      }),
    [
      actions,
      alarmRules,
      horizonDays,
      logs,
      periods,
      referenceNowMs,
      settings,
      targetVersions,
    ],
  );

  const deferredCount = useMemo(
    () => snapshot.alarms.filter((a) => a.deferredByQuiet).length,
    [snapshot.alarms],
  );

  const visibleAlarms = snapshot.alarms.slice(0, 12);

  return (
    <section
      className="settings-group"
      aria-labelledby="schedule-preview-heading"
      data-testid="settings-schedule-preview-card"
      data-setting-id="alarms-preview"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="schedule-preview-heading" className="settings-group-title">
            معاينة الجدول المحلي القادم (Offline)
          </h3>
          <p className="settings-group-desc">
            يعرض المنبهات القادمة المحسوبة محلياً بنفس محرك تطبيقات سطح المكتب
            وأندرويد، بعد تطبيق أوقات هدوء الصلوات والأوقات المخصصة.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-[var(--r-control)] border border-[var(--border-hairline)] overflow-hidden">
            <button
              type="button"
              className={`btn btn-sm min-h-[44px] border-0 rounded-none ${horizonDays === 7 ? 'btn-primary' : ''}`}
              onClick={() => {
                setHorizonDays(7);
                setReferenceNowMs(Date.now());
              }}
            >
              7 أيام
            </button>
            <button
              type="button"
              className={`btn btn-sm min-h-[44px] border-0 rounded-none ${horizonDays === 14 ? 'btn-primary' : ''}`}
              onClick={() => {
                setHorizonDays(14);
                setReferenceNowMs(Date.now());
              }}
            >
              14 يوماً
            </button>
          </div>
        </div>
      </div>

      <div className="settings-group-body">
        <div className="settings-row">
          <div className="flex flex-wrap items-center gap-2">
            <span className="count-chip nums">
              الإجمالي: {snapshot.alarms.length} تنبيه
            </span>
            {deferredCount > 0 && (
              <span className="rate-pill warn nums">
                تم تأجيل {deferredCount} بسبب أوقات الهدوء
              </span>
            )}
            <span className="count-chip">
              <bdi dir="ltr">{settings.iana_timezone}</bdi>
            </span>
          </div>
        </div>

        {visibleAlarms.length === 0 ? (
          <div className="settings-row">
            <span className="settings-row-desc">
              لا توجد منبهات مجدولة خلال الـ {horizonDays} أيام القادمة. أضف
              منبهاً مخصصاً أو فعّل تذكير الفترات لرؤية المعاينة هنا.
            </span>
          </div>
        ) : (
          visibleAlarms.map((ev) => (
            <div
              key={ev.alarmKey}
              className="settings-row"
              data-testid="schedule-preview-row"
            >
              <div className="settings-row-info">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="settings-row-title">{ev.titleAr}</span>
                  <span className="count-chip">
                    {SOURCE_LABELS_AR[ev.source]}
                  </span>
                  {ev.deferredByQuiet && (
                    <span className="rate-pill warn">مؤجل عن وقت الهدوء</span>
                  )}
                </div>
                <span className="settings-row-desc">
                  {ALERT_STYLE_LABELS_AR[ev.alertStyle]} ·{' '}
                  {getAlarmSoundLabelAr(ev.soundId)}
                  {ev.deferredReason ? ` · ${ev.deferredReason}` : ''}
                </span>
              </div>
              <div className="settings-row-control">
                <span className="count-chip nums">
                  <bdi>
                    {formatTriggerInTimezone(
                      ev.triggerInstantMs,
                      settings.iana_timezone,
                    )}
                  </bdi>
                </span>
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
