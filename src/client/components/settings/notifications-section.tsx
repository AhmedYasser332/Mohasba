'use client';

import React, { useMemo, useState } from 'react';
import type { NtfyMode, Period } from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { WebPushControls } from './web-push-controls';

interface NotificationsScheduleDraft {
  quietEnabled?: boolean;
  quietStart?: string;
  quietEnd?: string;
  digestEnabled?: boolean;
  digestHhmm?: string;
  backupReminderEnabled?: boolean;
}

export function NotificationsSection() {
  const {
    settings,
    periods,
    isOnline,
    updateSettings,
    updatePeriod,
    refreshBootstrap,
  } = useMohasba();

  const [draft, setDraft] = useState<NotificationsScheduleDraft>({});
  const [offsetDrafts, setOffsetDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [pushFeedback, setPushFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const timeBoundPeriods = useMemo(
    () =>
      periods
        .filter((p) => p.side === 'TIME_BOUND' && p.archived_at === null)
        .sort((a, b) => a.sort_order - b.sort_order),
    [periods],
  );

  if (!settings) return null;

  const quietEnabled =
    draft.quietEnabled ??
    Boolean(settings.quiet_start_hhmm && settings.quiet_end_hhmm);
  const quietStart = draft.quietStart ?? settings.quiet_start_hhmm ?? '23:00';
  const quietEnd = draft.quietEnd ?? settings.quiet_end_hhmm ?? '04:00';
  const digestEnabled = draft.digestEnabled ?? settings.digest_enabled;
  const digestHhmm = draft.digestHhmm ?? settings.digest_hhmm ?? '22:30';
  const backupReminderEnabled =
    draft.backupReminderEnabled ?? settings.backup_reminder_enabled;

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateSettings({
        quiet_start_hhmm: quietEnabled ? quietStart : null,
        quiet_end_hhmm: quietEnabled ? quietEnd : null,
        digest_enabled: digestEnabled,
        digest_hhmm: digestHhmm,
        backup_reminder_enabled: backupReminderEnabled,
      });
      if (res.ok) {
        setDraft({});
        setFeedback({
          text: 'تم حفظ إعدادات جدول التنبيهات والهدوء بنجاح.',
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ إعدادات التنبيهات.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePeriodReminderPatch = async (
    period: Period,
    patch: {
      ntfy_enabled?: boolean;
      ntfy_mode?: NtfyMode;
      ntfy_offset_min?: number;
    },
  ) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updatePeriod(period.id, patch, { optimistic: false });
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? `تعذر تحديث تنبيه فترة ${period.title}.`,
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const commitPeriodOffset = (period: Period) => {
    const raw = offsetDrafts[period.id];
    if (raw === undefined) return;
    const parsed = Number(raw);
    const clamped = Math.min(
      180,
      Math.max(1, Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 25),
    );
    setOffsetDrafts((prev) => {
      const next = { ...prev };
      delete next[period.id];
      return next;
    });
    if (clamped !== period.ntfy_offset_min) {
      void handlePeriodReminderPatch(period, { ntfy_offset_min: clamped });
    }
  };

  const handleToggleAllPeriodsReminders = async (enabled: boolean) => {
    if (!isOnline || busy) return;
    const targets = timeBoundPeriods.filter((p) => p.ntfy_enabled !== enabled);
    if (targets.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const results = await Promise.allSettled(
        targets.map((period) =>
          updatePeriod(
            period.id,
            { ntfy_enabled: enabled },
            { skipRefresh: true, optimistic: false },
          ),
        ),
      );
      await refreshBootstrap({ full: true });
      const failedCount = results.filter(
        (r) => r.status === 'rejected' || !r.value.ok,
      ).length;
      if (failedCount > 0) {
        const succeeded = targets.length - failedCount;
        const errMsg =
          succeeded > 0
            ? `تم تحديث ${succeeded} من ${targets.length} فترات وتعذر تحديث ${failedCount}.`
            : 'تعذر تحديث تنبيهات الفترات.';
        setFeedback({ text: errMsg, isError: true });
        setPushFeedback({ text: errMsg, isError: true });
        return;
      }
      const okMsg = enabled
        ? 'تم تفعيل التنبيهات لجميع الفترات الموقوتة.'
        : 'تم إيقاف التنبيهات لجميع الفترات الموقوتة.';
      setFeedback({ text: okMsg, isError: false });
      setPushFeedback({ text: okMsg, isError: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-sections-stack">
      <WebPushControls
        timeBoundPeriods={timeBoundPeriods}
        busy={busy}
        pushFeedback={pushFeedback}
        onPushFeedback={setPushFeedback}
        onEnableAllPeriods={() => {
          void handleToggleAllPeriodsReminders(true);
        }}
      />

      {feedback && (
        <div
          className={`status-note ${feedback.isError ? 'is-error' : ''}`}
          role="status"
        >
          {feedback.text}
        </div>
      )}

      <form
        className="settings-sections-stack"
        onSubmit={(e) => {
          void handleSaveSchedule(e);
        }}
      >
        <section
          className="settings-group"
          aria-labelledby="notifications-schedule-group"
        >
          <div className="settings-group-header">
            <div className="settings-group-heading">
              <h3
                id="notifications-schedule-group"
                className="settings-group-title"
              >
                جدول التنبيهات والهدوء
              </h3>
              <p className="settings-group-desc">
                تطبق هذه المواعيد وساعات الصمت والملخص الليلي على إشعارات الجهاز المباشرة (Web Push).
              </p>
            </div>
            <div className="settings-group-actions">
              <button
                type="submit"
                className="btn btn-live"
                data-testid="notifications-save-btn"
                aria-busy={busy}
                disabled={!isOnline || busy}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ إعدادات التنبيهات'}</span>
              </button>
            </div>
          </div>

          <div className="settings-group-body">
            <div className="settings-row">
              <div className="settings-row-info">
                <label
                  htmlFor="notifications-quiet-input"
                  className="settings-row-title"
                >
                  ساعات الهدوء
                </label>
                <span className="settings-row-desc">
                  يمنع إرسال أي إشعارات خلال فترة النوم أو الصمت المحددة يومياً.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="notifications-quiet-input"
                    type="checkbox"
                    className="settings-switch"
                    checked={quietEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        quietEnabled: e.target.checked,
                      }))
                    }
                  />
                </label>
                <label className="field-label ntfy-time-field">
                  <span>بداية الهدوء</span>
                  <input
                    type="time"
                    className="field-input nums ntfy-time-input"
                    dir="ltr"
                    disabled={!quietEnabled}
                    value={quietStart}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        quietStart: e.target.value,
                      }))
                    }
                  />
                </label>
                <label className="field-label ntfy-time-field">
                  <span>نهاية الهدوء</span>
                  <input
                    type="time"
                    className="field-input nums ntfy-time-input"
                    dir="ltr"
                    disabled={!quietEnabled}
                    value={quietEnd}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        quietEnd: e.target.value,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label
                  htmlFor="notifications-digest-input"
                  className="settings-row-title"
                >
                  الملخص الليلي (أعمال اليوم المرنة + استدراك 48 ساعة)
                </label>
                <span className="settings-row-desc">
                  يرسل تنبيهاً واحداً في الموعد المحدد إذا بقيت أعمال غير مسجّلة في المجموعات اليومية اليوم أو خانات فائتة في استدراك آخر 48 ساعة، ويفتح عند الضغط مباشرة على «أعمال اليوم».
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="notifications-digest-input"
                    type="checkbox"
                    className="settings-switch"
                    checked={digestEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        digestEnabled: e.target.checked,
                      }))
                    }
                  />
                </label>
                <label className="field-label ntfy-time-field">
                  <span>وقت الملخص الليلي</span>
                  <input
                    type="time"
                    className="field-input nums ntfy-time-input"
                    dir="ltr"
                    disabled={!digestEnabled}
                    value={digestHhmm}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        digestHhmm: e.target.value,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label
                  htmlFor="notifications-backup-nudge-input"
                  className="settings-row-title"
                >
                  تذكير النسخ الاحتياطي نصف الشهري
                </label>
                <span className="settings-row-desc">
                  يرسل تذكيراً لطيفاً كل أسبوعين لتنزيل نسخة JSON احتياطية من سجلاتك.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="notifications-backup-nudge-input"
                    type="checkbox"
                    className="settings-switch"
                    checked={backupReminderEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        backupReminderEnabled: e.target.checked,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label
                  htmlFor="notifications-multi-bound-last-only-input"
                  className="settings-row-title"
                >
                  قصر التنبيه للأعمال متعددة الفترات على آخر فترة فقط
                </label>
                <span className="settings-row-desc">
                  عند التفعيل، لا يُرسل تنبيه للعمل المرتبط بعدة فترات إلا قبل انتهاء آخر فترة مرتبطة به؛ الافتراضي التنبيه في كل فترة (يُحفظ فورياً).
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="notifications-multi-bound-last-only-input"
                    type="checkbox"
                    className="settings-switch"
                    data-testid="pref-ntfy-multi-bound-last-only"
                    checked={settings.ntfy_multi_bound_last_only ?? false}
                    disabled={!isOnline}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setFeedback({
                        text: next
                          ? 'تم قصر تنبيه الأعمال متعددة الفترات على آخر فترة فقط.'
                          : 'تم تفعيل تنبيه الأعمال متعددة الفترات في كل فترة مرتبطة.',
                        isError: false,
                      });
                      void updateSettings({ ntfy_multi_bound_last_only: next }).then(
                        (res) => {
                          if (!res.ok) {
                            setFeedback({
                              text:
                                res.errorMessage ??
                                'تعذر حفظ تفضيل تنبيه الأعمال متعددة الفترات.',
                              isError: true,
                            });
                          }
                        },
                      );
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="notice-bar w-full">
                <span>
                  نص الإشعار: اقترب انتهاء وقت [الفترة]: تذكير بالمحاسبة (تجاهله إن كنت قد سجلت دون إنترنت)
                </span>
              </div>
            </div>
          </div>
        </section>

        {timeBoundPeriods.length > 0 && (
          <section
            className="settings-group"
            aria-labelledby="notifications-periods-group"
          >
            <div className="settings-group-header">
              <div className="settings-group-heading">
                <h3
                  id="notifications-periods-group"
                  className="settings-group-title"
                >
                  تنبيهات الفترات الموقوتة
                </h3>
                <p className="settings-group-desc">
                  يُحفظ تغيير كل فترة فورياً عند تبديل النمط أو الخروج من حقل الدقائق أو الضغط على Enter (كما يُستخدم حد «قبل الانتهاء» لتلوين العداد التنازلي باللون الكهرماني).
                </p>
              </div>
              <div className="settings-group-actions">
                <button
                  type="button"
                  className="btn"
                  data-testid="notifications-enable-all-periods"
                  disabled={
                    !isOnline ||
                    busy ||
                    timeBoundPeriods.every((p) => p.ntfy_enabled)
                  }
                  onClick={() => {
                    void handleToggleAllPeriodsReminders(true);
                  }}
                >
                  تفعيل الكل
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="notifications-disable-all-periods"
                  disabled={
                    !isOnline ||
                    busy ||
                    timeBoundPeriods.every((p) => !p.ntfy_enabled)
                  }
                  onClick={() => {
                    void handleToggleAllPeriodsReminders(false);
                  }}
                >
                  إيقاف الكل
                </button>
              </div>
            </div>

            <div className="settings-group-body">
              {timeBoundPeriods.map((period) => (
                <div key={period.id} className="ntfy-period-row">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      disabled={!isOnline || busy}
                      checked={period.ntfy_enabled}
                      onChange={(e) => {
                        void handlePeriodReminderPatch(period, {
                          ntfy_enabled: e.target.checked,
                        });
                      }}
                    />
                    <span>{period.title}</span>
                  </label>

                  <div className="ntfy-period-controls">
                    <select
                      className="field-select"
                      aria-label={`نمط تنبيه ${period.title}`}
                      disabled={!isOnline || busy || !period.ntfy_enabled}
                      value={period.ntfy_mode ?? 'pre_expiry'}
                      onChange={(e) => {
                        void handlePeriodReminderPatch(period, {
                          ntfy_mode: e.target.value as NtfyMode,
                        });
                      }}
                    >
                      <option value="pre_expiry">قبل الانتهاء</option>
                      <option value="post_start">بعد البداية</option>
                    </select>

                    <div className="ntfy-offset-wrap">
                      <input
                        type="number"
                        className="field-input nums ntfy-offset-input"
                        aria-label={`دقائق تنبيه ${period.title}`}
                        min={1}
                        max={180}
                        disabled={!isOnline || busy || !period.ntfy_enabled}
                        value={
                          offsetDrafts[period.id] ??
                          String(period.ntfy_offset_min)
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          setOffsetDrafts((prev) => ({
                            ...prev,
                            [period.id]: val,
                          }));
                        }}
                        onBlur={() => commitPeriodOffset(period)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitPeriodOffset(period);
                          }
                        }}
                      />
                      <span className="panel-meta">دقيقة</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </form>
    </div>
  );
}
