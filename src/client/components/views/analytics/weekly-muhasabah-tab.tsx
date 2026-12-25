'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDaysIso,
  computeWeeklyMuhasabah,
  getWeekStartIso,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
  type WeeklyReflection,
} from '@/domain';
import { apiFetchJson } from '../../../api/api-client';

function formatRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '-';
  return `${Math.round(rate * 100)}%`;
}

function getDraftStorageKey(userId: string, weekStartIso: string): string {
  return `mohasba:reflection-draft:${userId}:${weekStartIso}`;
}

interface StoredReflectionDraft {
  reflection_text: string;
  next_week_intention: string;
  base_version: number | null;
}

function readLocalDraft(
  userId: string,
  weekStartIso: string,
): StoredReflectionDraft | null {
  try {
    const raw = sessionStorage.getItem(getDraftStorageKey(userId, weekStartIso));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredReflectionDraft>;
    return {
      reflection_text:
        typeof parsed.reflection_text === 'string' ? parsed.reflection_text : '',
      next_week_intention:
        typeof parsed.next_week_intention === 'string'
          ? parsed.next_week_intention
          : '',
      base_version:
        typeof parsed.base_version === 'number' ? parsed.base_version : null,
    };
  } catch {
    return null;
  }
}

export interface WeeklyMuhasabahTabProps {
  userId: string;
  isOnline: boolean;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  logs: readonly DailyLog[];
  todayIslamicDate: string;
  settings: AppSettings;
  ensureRangeLoaded: (
    fromIso: string,
    toIso: string,
    opts?: { includeQadaaContext?: boolean },
  ) => Promise<boolean>;
  onRefreshBootstrap: () => Promise<boolean>;
  onNavigate?: (
    view: 'now' | 'qadaa' | 'settings',
    tab?: string | null,
    section?: string | null,
  ) => void;
}

export function WeeklyMuhasabahTab({
  userId,
  isOnline,
  periods,
  actions,
  targetVersions,
  logs,
  todayIslamicDate,
  settings,
  ensureRangeLoaded,
  onRefreshBootstrap,
  onNavigate,
}: WeeklyMuhasabahTabProps) {
  const weekStartDay = settings.week_start_day ?? 6;
  const currentWeekStart = useMemo(
    () => getWeekStartIso(todayIslamicDate, weekStartDay),
    [todayIslamicDate, weekStartDay],
  );

  const [selectedWeekStart, setSelectedWeekStart] =
    useState<string>(currentWeekStart);
  const [reflectionText, setReflectionText] = useState('');
  const [intentionText, setIntentionText] = useState('');
  const [reflectionVersion, setReflectionVersion] = useState<number>(0);
  const [reflectionLoading, setReflectionLoading] = useState(isOnline);
  const [reflectionLoadFailed, setReflectionLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<
    'version' | 'epoch' | null
  >(null);

  const reqSeqRef = useRef(0);
  const editSeqRef = useRef(0);
  const selectedWeekEnd = useMemo(
    () => addDaysIso(selectedWeekStart, 6),
    [selectedWeekStart],
  );
  const canGoNext = selectedWeekStart < currentWeekStart;

  const selectWeek = (nextWeekStart: string) => {
    if (nextWeekStart === selectedWeekStart) return;
    editSeqRef.current += 1;
    setSelectedWeekStart(nextWeekStart);
    setReflectionText('');
    setIntentionText('');
    setReflectionVersion(0);
    setReflectionLoadFailed(false);
    setConflictPrompt(null);
    setSaveMessage(null);
    setReflectionLoading(isOnline);
  };

  const fetchAndHydrateReflection = useCallback(
    async (
      weekStart: string,
      opts?: { discardLocalDraft?: boolean; isCancelled?: () => boolean },
    ) => {
      const seq = ++reqSeqRef.current;
      const startEditSeq = editSeqRef.current;
      const localDraft = opts?.discardLocalDraft
        ? null
        : readLocalDraft(userId, weekStart);

      if (!isOnline) {
        await Promise.resolve();
        if (opts?.isCancelled?.() || seq !== reqSeqRef.current) return;
        setConflictPrompt(null);
        setSaveMessage(null);
        setReflectionLoadFailed(false);
        if (editSeqRef.current === startEditSeq) {
          setReflectionText(localDraft?.reflection_text ?? '');
          setIntentionText(localDraft?.next_week_intention ?? '');
          setReflectionVersion(localDraft?.base_version ?? 0);
        }
        setReflectionLoading(false);
        return;
      }

      const res = await apiFetchJson<{ reflections?: WeeklyReflection[] }>(
        `/api/reflections?from=${encodeURIComponent(weekStart)}&to=${encodeURIComponent(weekStart)}`,
        { method: 'GET' },
      );
      if (opts?.isCancelled?.() || seq !== reqSeqRef.current) return;

      if (!res.ok) {
        setReflectionLoadFailed(true);
        setSaveMessage({
          text: res.errorMessage ?? 'تعذر تحميل تأمل هذا الأسبوع — أعد المحاولة قبل الحفظ.',
          isError: true,
        });
        setReflectionLoading(false);
        return;
      }

      // Remove local draft strictly AFTER confirmed server fetch when user clicked Reload Latest
      if (opts?.discardLocalDraft) {
        try {
          sessionStorage.removeItem(getDraftStorageKey(userId, weekStart));
        } catch {
          // ignore
        }
      }

      setReflectionLoadFailed(false);
      const found = (res.data.reflections ?? []).find(
        (r) => r.week_start_date === weekStart,
      );
      const serverVersion = found?.version ?? 0;

      // Never clobber live keystrokes typed while GET was in flight
      if (editSeqRef.current !== startEditSeq && !opts?.discardLocalDraft) {
        setReflectionLoading(false);
        return;
      }

      if (localDraft && !opts?.discardLocalDraft) {
        const draftBase = localDraft.base_version ?? 0;
        setReflectionText(localDraft.reflection_text);
        setIntentionText(localDraft.next_week_intention);
        setReflectionVersion(draftBase);
        if (serverVersion !== draftBase) {
          setConflictPrompt('version');
          setSaveMessage({
            text: 'تم تعديل تأمل هذا الأسبوع من جهاز آخر بينما كانت لديك مسودة محلية — اضغط «إعادة تحميل أحدث نسخة» لجلب التعديل الأحدث.',
            isError: true,
          });
        } else {
          setConflictPrompt(null);
          setSaveMessage(null);
        }
      } else {
        setConflictPrompt(null);
        setSaveMessage(null);
        setReflectionText(found?.reflection_text ?? '');
        setIntentionText(found?.next_week_intention ?? '');
        setReflectionVersion(serverVersion);
      }
      setReflectionLoading(false);
    },
    [isOnline, userId],
  );

  // Separate effect for historical logs so reflection typing isn't interrupted by log-range updates
  useEffect(() => {
    const fetchFrom = addDaysIso(selectedWeekStart, -14);
    void ensureRangeLoaded(fetchFrom, selectedWeekEnd, {
      includeQadaaContext: true,
    });
  }, [ensureRangeLoaded, selectedWeekEnd, selectedWeekStart]);

  // Separate effect for reflection hydration
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      return fetchAndHydrateReflection(selectedWeekStart, {
        isCancelled: () => cancelled,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [fetchAndHydrateReflection, selectedWeekStart]);

  const persistLocalDraft = (
    refl: string,
    intent: string,
    baseVersion: number | null,
  ) => {
    try {
      const payload: StoredReflectionDraft = {
        reflection_text: refl,
        next_week_intention: intent,
        base_version: baseVersion,
      };
      sessionStorage.setItem(
        getDraftStorageKey(userId, selectedWeekStart),
        JSON.stringify(payload),
      );
    } catch {
      // ignore storage quota errors
    }
  };

  const handleSaveReflection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!isOnline) {
      persistLocalDraft(reflectionText, intentionText, reflectionVersion);
      setSaveMessage({
        text: 'تم حفظ المسودة محلياً في جلستك — اضغط حفظ عند عودة الاتصال لمزامنتها.',
        isError: false,
      });
      return;
    }

    setSaving(true);
    setSaveMessage(null);
    setConflictPrompt(null);
    try {
      const res = await apiFetchJson<{ reflection: WeeklyReflection }>(
        '/api/reflections',
        {
          method: 'PUT',
          body: JSON.stringify({
            week_start_date: selectedWeekStart,
            reflection_text: reflectionText,
            next_week_intention: intentionText,
            expected_workspace_epoch: settings.workspace_epoch,
            expected_version: reflectionVersion,
          }),
        },
      );
      if (res.ok) {
        setReflectionVersion(res.data.reflection.version);
        try {
          sessionStorage.removeItem(
            getDraftStorageKey(userId, selectedWeekStart),
          );
        } catch {
          // ignore
        }
        setSaveMessage({
          text: 'تم حفظ تأمل الأسبوع ونيتك بنجاح.',
          isError: false,
        });
      } else if (res.errorCode === 'WORKSPACE_EPOCH_MISMATCH') {
        setConflictPrompt('epoch');
        setSaveMessage({
          text: 'تم تحديث بنية الجدول من جهاز آخر — اضغط «مزامنة وتحديث» ثم احفظ.',
          isError: true,
        });
      } else if (res.errorCode === 'REFLECTION_VERSION_CONFLICT') {
        setConflictPrompt('version');
        setSaveMessage({
          text: 'تم تعديل تأمل هذا الأسبوع من جهاز آخر — اضغط «إعادة تحميل أحدث نسخة» لجلب التعديل الأحدث.',
          isError: true,
        });
      } else {
        setSaveMessage({
          text: res.errorMessage ?? 'تعذر حفظ التأمل الأسبوعي.',
          isError: true,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const summary = useMemo(
    () =>
      computeWeeklyMuhasabah({
        periods,
        actions,
        targetVersions,
        logs,
        weekStartIso: selectedWeekStart,
        todayIso: todayIslamicDate,
        weekStartDay,
      }),
    [
      actions,
      logs,
      periods,
      selectedWeekStart,
      targetVersions,
      todayIslamicDate,
      weekStartDay,
    ],
  );

  const deltaPp =
    summary.deltaRate !== null ? Math.round(summary.deltaRate * 100) : null;

  return (
    <div className="view-stack" data-testid="weekly-muhasabah-tab">
      {/* Unlimited Historical Week Navigator */}
      <section className="panel">
        <div className="panel-header flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="panel-title m-0">المراجعة الأسبوعية (المحاسبة)</h3>
            <span className="panel-meta nums">
              <bdi dir="ltr">{summary.weekStartIso}</bdi> ←{' '}
              <bdi dir="ltr">{summary.weekEndIso}</bdi>
              {summary.isCurrentWeek ? ' · الأسبوع الحالي' : ''}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              data-testid="muhasabah-prev-week-btn"
              onClick={() => selectWeek(addDaysIso(selectedWeekStart, -7))}
            >
              الأسبوع السابق
            </button>
            <input
              type="date"
              dir="ltr"
              max={todayIslamicDate}
              aria-label="الانتقال لأي تاريخ في الأرشيف"
              className="field-input nums min-h-[44px] w-[150px]"
              data-testid="muhasabah-date-jump"
              value={selectedWeekStart}
              onChange={(e) => {
                const val = e.target.value;
                if (/^\d{4}-\d{2}-\d{2}$/.test(val) && val <= todayIslamicDate) {
                  selectWeek(getWeekStartIso(val, weekStartDay));
                }
              }}
            />
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              data-testid="muhasabah-next-week-btn"
              disabled={!canGoNext}
              onClick={() => {
                const next = addDaysIso(selectedWeekStart, 7);
                selectWeek(next <= currentWeekStart ? next : currentWeekStart);
              }}
            >
              الأسبوع التالي
            </button>
            {!summary.isCurrentWeek && (
              <button
                type="button"
                className="btn btn-sm btn-live min-h-[44px]"
                onClick={() => selectWeek(currentWeekStart)}
              >
                هذا الأسبوع
              </button>
            )}
          </div>
        </div>

        {/* Week KPI Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-4">
          <div className="p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            <span className="panel-meta text-xs">نسبة الأسبوع</span>
            <div className="flex items-center gap-2 mt-1">
              <strong className="text-xl nums">
                {formatRate(summary.overallRate)}
              </strong>
              {deltaPp !== null && (
                <span
                  className={`rate-pill nums ${deltaPp > 0 ? 'good' : deltaPp < 0 ? 'bad' : ''}`}
                >
                  <bdi dir="ltr">
                    {deltaPp > 0 ? `+${deltaPp}%` : `${deltaPp}%`}
                  </bdi>
                </span>
              )}
            </div>
          </div>

          <div className="p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            <span className="panel-meta text-xs">الأعمال المسجّلة</span>
            <div className="text-xl font-bold nums mt-1">
              {summary.totalLoggedCells}
            </div>
          </div>

          <div className="p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
            <span className="panel-meta text-xs">حركة القضاء في الأسبوع</span>
            <div className="text-xs nums mt-1 flex flex-wrap gap-2">
              <span>بداية: {summary.qadaaMovement.openingBalance}</span>
              <span>
                مضاف: <bdi dir="ltr">+{summary.qadaaMovement.addedInWeek}</bdi>
              </span>
              <span>
                مقضي:{' '}
                <bdi dir="ltr">-{summary.qadaaMovement.clearedInWeek}</bdi>
              </span>
              <strong>نهاية: {summary.qadaaMovement.closingBalance}</strong>
            </div>
          </div>
        </div>
      </section>

      {/* Strongest 3 & Weakest 3 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <section className="panel">
          <div className="panel-header">
            <h3 className="panel-title m-0">أقوى 3 أعمال هذا الأسبوع</h3>
          </div>
          {summary.strongestActions.length === 0 ? (
            <div className="empty-state">لا توجد سجلات كافية في هذا الأسبوع.</div>
          ) : (
            <div className="action-list">
              {summary.strongestActions.map((item) => (
                <div key={item.action.id} className="qadaa-row">
                  <div className="qadaa-info">
                    <span className="action-title">{item.action.title}</span>
                    <span className="panel-meta text-xs nums">
                      {item.period?.title ?? ''} · {item.doneCount} تم من{' '}
                      {item.loggedCount}
                    </span>
                  </div>
                  <span className="rate-pill good nums">
                    {formatRate(item.rate)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-header">
            <h3 className="panel-title m-0">تحتاج عناية (&lt; 85%)</h3>
          </div>
          {summary.weakestActions.length === 0 ? (
            <div className="empty-state">
              ما شاء الله — لا توجد أعمال متعثرة دون 85% في هذا الأسبوع.
            </div>
          ) : (
            <div className="action-list">
              {summary.weakestActions.map((item) => (
                <div key={item.action.id} className="qadaa-row">
                  <div className="qadaa-info">
                    <span className="action-title">{item.action.title}</span>
                    <span className="panel-meta text-xs nums">
                      {item.period?.title ?? ''} · {item.missedCount} فات من{' '}
                      {item.loggedCount}
                    </span>
                  </div>
                  <span className="rate-pill bad nums">
                    {formatRate(item.rate)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Rule-Based Target Evolution Suggestions */}
      {summary.suggestions.length > 0 && (
        <section className="panel" data-testid="muhasabah-suggestions">
          <div className="panel-header flex flex-wrap items-center justify-between gap-2">
            <h3 className="panel-title m-0">مقترحات تطوير الأهداف (تلقائية)</h3>
            {onNavigate && (
              <button
                type="button"
                className="btn btn-sm min-h-[36px]"
                onClick={() => onNavigate('settings', null, 'actions')}
              >
                إدارة الأهداف
              </button>
            )}
          </div>
          <div className="action-list">
            {summary.suggestions.map((sug) => (
              <div key={sug.action.id} className="qadaa-row">
                <div className="qadaa-info">
                  <div className="action-title-line">
                    <span className="action-title">{sug.action.title}</span>
                    <span
                      className={`rate-pill ${sug.direction === 'level_up' ? 'good' : 'warn'}`}
                    >
                      {sug.direction === 'level_up'
                        ? 'مقترح التدرّج للأعلى'
                        : 'مقترح التخفيف المؤقت'}
                    </span>
                  </div>
                  <p className="panel-meta text-xs m-0 mt-1">{sug.reasonAr}</p>
                </div>
                <span className="count-chip nums">
                  {formatRate(sug.trailing14dRate)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Weekly Reflection & Next-Week Intention Journal */}
      <section className="panel" data-testid="muhasabah-reflection-card">
        <div className="panel-header">
          <h3 className="panel-title m-0">وقفة محاسبة ونية الأسبوع القادم</h3>
          <span className="panel-meta">
            خاصة بك وحدك — تُحفظ مع نسختك الاحتياطية
          </span>
        </div>

        <form
          onSubmit={(e) => {
            void handleSaveReflection(e);
          }}
          className="p-4 flex flex-col gap-3"
        >
          {reflectionLoading ? (
            <p className="panel-meta text-xs m-0">جاري تحميل تأمل هذا الأسبوع...</p>
          ) : (
            <>
              <label className="field-label">
                <span>ماذا أنجزت؟ وما أبرز عقبة واجهتك هذا الأسبوع؟</span>
                <textarea
                  className="field-input min-h-[96px] resize-y"
                  maxLength={2000}
                  data-testid="muhasabah-reflection-input"
                  placeholder="اكتب خلاصة الأسبوع بصدق وهدوء..."
                  value={reflectionText}
                  onChange={(e) => {
                    editSeqRef.current += 1;
                    setReflectionText(e.target.value);
                    persistLocalDraft(
                      e.target.value,
                      intentionText,
                      reflectionVersion,
                    );
                  }}
                />
              </label>

              <label className="field-label">
                <span>نية واحدة عملية للأسبوع القادم</span>
                <input
                  type="text"
                  className="field-input min-h-[44px]"
                  maxLength={500}
                  data-testid="muhasabah-intention-input"
                  placeholder="مثال: المحافظة على أذكار المساء فور العصر..."
                  value={intentionText}
                  onChange={(e) => {
                    editSeqRef.current += 1;
                    setIntentionText(e.target.value);
                    persistLocalDraft(
                      reflectionText,
                      e.target.value,
                      reflectionVersion,
                    );
                  }}
                />
              </label>

              {saveMessage && (
                <div
                  className={`status-note ${saveMessage.isError ? 'is-error' : ''}`}
                  role="status"
                >
                  {saveMessage.text}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                {(conflictPrompt || reflectionLoadFailed) && (
                  <button
                    type="button"
                    className="btn min-h-[44px]"
                    onClick={async () => {
                      if (conflictPrompt === 'epoch') {
                        const ok = await onRefreshBootstrap();
                        if (!ok) {
                          setSaveMessage({
                            text: 'تعذرت المزامنة حالياً — تحقق من الاتصال وأعد المحاولة.',
                            isError: true,
                          });
                          return;
                        }
                      }
                      setReflectionLoading(true);
                      await fetchAndHydrateReflection(selectedWeekStart, {
                        discardLocalDraft: conflictPrompt === 'version',
                      });
                    }}
                  >
                    {conflictPrompt === 'epoch'
                      ? 'مزامنة وتحديث'
                      : 'إعادة تحميل أحدث نسخة'}
                  </button>
                )}
                <button
                  type="submit"
                  className="btn btn-live min-h-[44px]"
                  data-testid="muhasabah-save-btn"
                  disabled={saving || reflectionLoading || reflectionLoadFailed}
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ التأمل الأسبوعي'}
                </button>
              </div>
            </>
          )}
        </form>
      </section>
    </div>
  );
}
