'use client';

import React, { useMemo, useState } from 'react';
import {
  ALL_DAYS_OF_WEEK,
  MAX_QUIET_WINDOWS_PER_USER,
  type AppSettings,
  type QuietBehavior,
  type QuietWindow,
  type QuietWindowKind,
} from '@/domain';
import { IconPlus, IconTrash } from '../../icons';
import {
  formatDaysSummaryAr,
  generateClientUuid,
  QUIET_BEHAVIOR_SHORT_AR,
  toggleWeekdaySelection,
  WEEKDAY_CHIPS,
} from './alarms-ui-constants';

interface CustomQuietCardProps {
  settings: AppSettings;
  isOnline: boolean;
  onSaveQuietWindows: (windows: QuietWindow[]) => Promise<boolean>;
}

interface QuietWindowDraft {
  id: string | null;
  label: string;
  kind: QuietWindowKind;
  start_hhmm: string;
  end_hhmm: string;
  days_of_week: number[];
  behavior: QuietBehavior;
  enabled: boolean;
}

function createEmptyDraft(): QuietWindowDraft {
  return {
    id: null,
    label: '',
    kind: 'custom',
    start_hhmm: '09:00',
    end_hhmm: '11:00',
    days_of_week: [...ALL_DAYS_OF_WEEK],
    behavior: 'skip',
    enabled: true,
  };
}

export function CustomQuietCard({
  settings,
  isOnline,
  onSaveQuietWindows,
}: CustomQuietCardProps) {
  const quietWindows = useMemo(
    () => settings.quiet_windows ?? [],
    [settings.quiet_windows],
  );
  const [draft, setDraft] = useState<QuietWindowDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canAddMore = quietWindows.length < MAX_QUIET_WINDOWS_PER_USER;

  const openCreateForm = () => {
    setFormError(null);
    setDraft(createEmptyDraft());
  };

  const openEditForm = (win: QuietWindow) => {
    setFormError(null);
    setDraft({
      id: win.id,
      label: win.label,
      kind: win.kind,
      start_hhmm: win.start_hhmm,
      end_hhmm: win.end_hhmm,
      days_of_week: [...win.days_of_week],
      behavior: win.behavior,
      enabled: win.enabled,
    });
  };

  const handleToggleWindow = async (win: QuietWindow) => {
    if (!isOnline || busy) return;
    setBusy(true);
    try {
      const next = quietWindows.map((item) =>
        item.id === win.id ? { ...item, enabled: !item.enabled } : item,
      );
      await onSaveQuietWindows(next);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteWindow = async (win: QuietWindow) => {
    if (!isOnline || busy) return;
    setBusy(true);
    try {
      const next = quietWindows.filter((item) => item.id !== win.id);
      const ok = await onSaveQuietWindows(next);
      if (ok && draft?.id === win.id) {
        setDraft(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || !isOnline || busy) return;
    const trimmedLabel = draft.label.trim();
    if (!trimmedLabel) {
      setFormError('اكتب اسماً لوقت الهدوء (مثل: محاضرات الجامعة أو النوم).');
      return;
    }
    if (draft.start_hhmm === draft.end_hhmm) {
      setFormError('وقت البداية والنهاية لا يمكن أن يكونا متطابقين.');
      return;
    }
    if (draft.days_of_week.length === 0) {
      setFormError('اختر يوماً واحداً على الأقل.');
      return;
    }

    setFormError(null);
    setBusy(true);
    try {
      const nextItem: QuietWindow = {
        id: draft.id ?? generateClientUuid(),
        label: trimmedLabel.slice(0, 60),
        kind: draft.kind,
        enabled: draft.enabled,
        start_hhmm: draft.start_hhmm,
        end_hhmm: draft.end_hhmm,
        days_of_week: [...draft.days_of_week].sort((a, b) => a - b),
        behavior: draft.behavior,
      };
      const exists = quietWindows.some((w) => w.id === nextItem.id);
      if (!exists && !canAddMore) {
        setFormError(
          `تم الوصول إلى الحد الأقصى (${MAX_QUIET_WINDOWS_PER_USER} فترة هدوء).`,
        );
        return;
      }
      const nextList = exists
        ? quietWindows.map((w) => (w.id === nextItem.id ? nextItem : w))
        : [...quietWindows, nextItem];
      const ok = await onSaveQuietWindows(nextList);
      if (ok) {
        setDraft(null);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="custom-quiet-heading"
      data-testid="settings-custom-quiet-card"
      data-setting-id="alarms-custom-quiet"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="custom-quiet-heading" className="settings-group-title">
            أوقات الهدوء المخصصة (محاضرات، عمل، نوم)
          </h3>
          <p className="settings-group-desc">
            أضف أوقاتاً لا تريد فيها إزعاجاً في أيام محددة. أول فترة نوم مُفعّلة
            تتزامن تلقائياً مع ساعات هدوء التنبيهات.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm min-h-[44px] inline-flex items-center gap-1.5"
          disabled={!isOnline || busy || !canAddMore}
          data-testid="custom-quiet-add-btn"
          onClick={openCreateForm}
        >
          <IconPlus size="sm" />
          <span>إضافة وقت هدوء</span>
        </button>
      </div>

      <div className="settings-group-body">
        {quietWindows.length === 0 && !draft && (
          <div className="settings-row">
            <span className="settings-row-desc">
              لا توجد أوقات هدوء مخصصة بعد. يمكنك إضافة أوقات المحاضرات أو العمل
              أو النوم (حتى {MAX_QUIET_WINDOWS_PER_USER} فترة).
            </span>
          </div>
        )}

        {quietWindows.map((win) => (
          <div
            key={win.id}
            className="settings-row"
            data-testid={`custom-quiet-row-${win.id}`}
          >
            <div className="settings-row-info">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 cursor-pointer min-h-[44px]">
                  <input
                    type="checkbox"
                    className="settings-switch"
                    checked={win.enabled}
                    disabled={!isOnline || busy}
                    onChange={() => {
                      void handleToggleWindow(win);
                    }}
                  />
                  <span className="settings-row-title">{win.label}</span>
                </label>
                <span className="count-chip">
                  {win.kind === 'sleep' ? 'نوم' : 'مخصص'}
                </span>
                <span className="count-chip">
                  {QUIET_BEHAVIOR_SHORT_AR[win.behavior]}
                </span>
              </div>
              <span className="settings-row-desc">
                <bdi dir="ltr">
                  {win.start_hhmm} – {win.end_hhmm}
                </bdi>{' '}
                · {formatDaysSummaryAr(win.days_of_week)}
              </span>
            </div>

            <div className="settings-row-control flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={!isOnline || busy}
                onClick={() => openEditForm(win)}
              >
                تعديل
              </button>
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={!isOnline || busy}
                aria-label={`حذف وقت الهدوء ${win.label}`}
                onClick={() => {
                  void handleDeleteWindow(win);
                }}
              >
                <IconTrash size="sm" />
              </button>
            </div>
          </div>
        ))}

        {draft && (
          <form
            onSubmit={handleSubmitDraft}
            className="p-3.5 flex flex-col gap-3 border-t border-[var(--border-hairline)] bg-[var(--bg-subtle)]"
            data-testid="custom-quiet-form"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="text-sm">
                {draft.id ? 'تعديل وقت الهدوء' : 'إضافة وقت هدوء جديد'}
              </strong>
              <span className="text-xs text-[var(--ink-secondary)]">
                ({quietWindows.length} / {MAX_QUIET_WINDOWS_PER_USER})
              </span>
            </div>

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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--ink-secondary)]">الاسم</span>
                <input
                  type="text"
                  maxLength={60}
                  required
                  value={draft.label}
                  placeholder="مثال: محاضرات الأحد والثلاثاء"
                  data-testid="custom-quiet-label-input"
                  className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                  onChange={(e) =>
                    setDraft({ ...draft, label: e.target.value })
                  }
                />
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--ink-secondary)]">النوع</span>
                <select
                  value={draft.kind}
                  data-testid="custom-quiet-kind-select"
                  className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      kind: e.target.value as QuietWindowKind,
                    })
                  }
                >
                  <option value="custom">وقت مخصص (محاضرات / عمل)</option>
                  <option value="sleep">وقت نوم (يمكن لمنبه الفجر تجاوزه)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--ink-secondary)]">من الساعة</span>
                <input
                  type="time"
                  required
                  value={draft.start_hhmm}
                  data-testid="custom-quiet-start-input"
                  className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] nums"
                  dir="ltr"
                  onChange={(e) =>
                    setDraft({ ...draft, start_hhmm: e.target.value })
                  }
                />
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-[var(--ink-secondary)]">إلى الساعة</span>
                <input
                  type="time"
                  required
                  value={draft.end_hhmm}
                  data-testid="custom-quiet-end-input"
                  className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] nums"
                  dir="ltr"
                  onChange={(e) =>
                    setDraft({ ...draft, end_hhmm: e.target.value })
                  }
                />
              </label>
            </div>

            <div className="flex flex-col gap-1.5 text-xs">
              <span className="text-[var(--ink-secondary)]">الأيام</span>
              <div className="flex flex-wrap gap-1.5">
                {WEEKDAY_CHIPS.map((chip) => {
                  const selected = draft.days_of_week.includes(chip.day);
                  return (
                    <button
                      key={chip.day}
                      type="button"
                      aria-pressed={selected}
                      className={`btn btn-sm min-h-[44px] px-3 ${selected ? 'btn-primary' : ''}`}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          days_of_week: toggleWeekdaySelection(
                            draft.days_of_week,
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

            <label className="flex flex-col gap-1 text-xs">
              <span className="text-[var(--ink-secondary)]">
                السلوك عند تداخل منبه مع هذا الوقت
              </span>
              <select
                value={draft.behavior}
                data-testid="custom-quiet-behavior-select"
                className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    behavior: e.target.value as QuietBehavior,
                  })
                }
              >
                <option value="skip">كتم وتخطي المنبه</option>
                <option value="defer">تأجيل لبعد انتهاء وقت الهدوء</option>
              </select>
            </label>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  setFormError(null);
                }}
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-sm min-h-[44px]"
                disabled={!isOnline || busy}
                data-testid="custom-quiet-submit-btn"
              >
                {busy ? 'جاري الحفظ...' : 'حفظ وقت الهدوء'}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
