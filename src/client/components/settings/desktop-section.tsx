'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  addQuickDesktopAlarm,
  cancelQuickDesktopAlarm,
  clearCustomDesktopSound,
  DEFAULT_DESKTOP_PREFS,
  getDesktopPrefs,
  getHotkeysStatus,
  listQuickDesktopAlarms,
  pickCustomDesktopSound,
  rebindHotkeys,
  setDesktopPrefs,
  triggerTestDesktopAlarm,
  type DesktopHotkeysConfig,
  type DesktopPrefs,
  type DesktopPresenceMode,
  type HotkeysStatusResponse,
  type QuickAlarmEntry,
} from '../../runtime/tauri/tauri-desktop-prefs';
import { isTauriDesktopRuntime } from '../../runtime/tauri/tauri-invoke';
import { DesktopHotkeysQuickCards } from './desktop-hotkeys-quick-cards';
import { DesktopUpdatesCard } from './desktop-updates-card';

interface DesktopSectionProps {
  onStatusMessage?: (msg: string) => void;
}

const CONTROL_FIELD_CLASS =
  'w-full min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] text-sm';

function broadcastPrefsUpdated(updated: DesktopPrefs): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<DesktopPrefs>('mohasba:desktop-prefs-updated', {
      detail: updated,
    }),
  );
}

export function DesktopSection({ onStatusMessage }: DesktopSectionProps) {
  const isTauri = isTauriDesktopRuntime();
  const [prefs, setPrefs] = useState<DesktopPrefs>(DEFAULT_DESKTOP_PREFS);
  const [idleDraft, setIdleDraft] = useState<string>(
    String(DEFAULT_DESKTOP_PREFS.idleThresholdMin),
  );
  const [hotkeysStatus, setHotkeysStatus] =
    useState<HotkeysStatusResponse | null>(null);
  const [quickAlarms, setQuickAlarms] = useState<QuickAlarmEntry[]>([]);
  const [loading, setLoading] = useState(isTauri);
  const [saving, setSaving] = useState(false);

  const latestPrefsRef = useRef<DesktopPrefs>(DEFAULT_DESKTOP_PREFS);
  const lastCommittedRef = useRef<DesktopPrefs>(DEFAULT_DESKTOP_PREFS);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const applySyncedPrefs = useCallback((loaded: DesktopPrefs) => {
    latestPrefsRef.current = loaded;
    lastCommittedRef.current = loaded;
    setPrefs(loaded);
    setIdleDraft(String(loaded.idleThresholdMin));
  }, []);

  const refreshAll = useCallback(async () => {
    if (!isTauri) return;
    try {
      const [loadedPrefs, loadedHotkeys, loadedQuick] = await Promise.all([
        getDesktopPrefs(),
        getHotkeysStatus(),
        listQuickDesktopAlarms(),
      ]);
      applySyncedPrefs(loadedPrefs);
      setHotkeysStatus(loadedHotkeys);
      setQuickAlarms(loadedQuick);
    } catch (err) {
      onStatusMessage?.(
        err instanceof Error ? err.message : 'تعذر تحميل إعدادات سطح المكتب.',
      );
    }
  }, [applySyncedPrefs, isTauri, onStatusMessage]);

  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    void Promise.all([
      getDesktopPrefs(),
      getHotkeysStatus(),
      listQuickDesktopAlarms(),
    ])
      .then(([loadedPrefs, loadedHotkeys, loadedQuick]) => {
        if (!active) return;
        applySyncedPrefs(loadedPrefs);
        setHotkeysStatus(loadedHotkeys);
        setQuickAlarms(loadedQuick);
      })
      .catch((err: unknown) => {
        if (!active) return;
        onStatusMessage?.(
          err instanceof Error ? err.message : 'تعذر تحميل إعدادات سطح المكتب.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applySyncedPrefs, isTauri, onStatusMessage]);

  const persistPrefs = useCallback(
    (patch: Partial<DesktopPrefs>, successMsg?: string): Promise<void> => {
      const next: DesktopPrefs = { ...latestPrefsRef.current, ...patch };
      latestPrefsRef.current = next;
      setPrefs(next);
      setIdleDraft(String(next.idleThresholdMin));
      if (!isTauri) {
        lastCommittedRef.current = next;
        return Promise.resolve();
      }
      const run = async () => {
        setSaving(true);
        try {
          const payload = latestPrefsRef.current;
          const saved = await setDesktopPrefs(payload);
          lastCommittedRef.current = saved;
          const merged: DesktopPrefs = {
            ...saved,
            volumePercent: latestPrefsRef.current.volumePercent,
            fadeInSec: latestPrefsRef.current.fadeInSec,
            idleThresholdMin: latestPrefsRef.current.idleThresholdMin,
          };
          latestPrefsRef.current = merged;
          setPrefs(merged);
          broadcastPrefsUpdated(saved);
          if (successMsg) onStatusMessage?.(successMsg);
        } catch (err) {
          onStatusMessage?.(
            err instanceof Error ? err.message : 'تعذر حفظ إعدادات سطح المكتب.',
          );
          await refreshAll();
        } finally {
          setSaving(false);
        }
      };
      saveChainRef.current = saveChainRef.current.then(run, run);
      return saveChainRef.current;
    },
    [isTauri, onStatusMessage, refreshAll],
  );

  const handleHotkeyRebind = useCallback(
    async (nextConfig: DesktopHotkeysConfig) => {
      if (!isTauri) {
        setPrefs((p) => ({ ...p, hotkeys: nextConfig }));
        return;
      }
      setSaving(true);
      try {
        const status = await rebindHotkeys(nextConfig);
        setHotkeysStatus(status);
        const refreshed = await getDesktopPrefs();
        applySyncedPrefs(refreshed);
        broadcastPrefsUpdated(refreshed);
        onStatusMessage?.('تم تحديث الاختصارات العالمية بنجاح.');
      } catch (err) {
        onStatusMessage?.(
          err instanceof Error
            ? err.message
            : 'تعذر تسجيل الاختصار العالمي — قد يكون مستخدماً من تطبيق آخر.',
        );
      } finally {
        setSaving(false);
      }
    },
    [applySyncedPrefs, isTauri, onStatusMessage],
  );

  const handlePickCustomSound = async () => {
    if (!isTauri) return;
    setSaving(true);
    try {
      const picked = await pickCustomDesktopSound();
      if (picked) {
        const refreshed = await getDesktopPrefs();
        applySyncedPrefs(refreshed);
        broadcastPrefsUpdated(refreshed);
        onStatusMessage?.(`تم حفظ الصوت المحلي بنجاح (${picked}).`);
      }
    } catch (err) {
      onStatusMessage?.(
        err instanceof Error ? err.message : 'تعذر تحميل الملف الصوتي المخصص.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleClearCustomSound = async () => {
    if (!isTauri) return;
    setSaving(true);
    try {
      await clearCustomDesktopSound();
      const refreshed = await getDesktopPrefs();
      applySyncedPrefs(refreshed);
      broadcastPrefsUpdated(refreshed);
      onStatusMessage?.(
        'تمت إزالة الصوت المحلي والعودة للأصوات الطبيعية المدمجة.',
      );
    } catch (err) {
      onStatusMessage?.(
        err instanceof Error ? err.message : 'تعذر حذف الصوت المحلي.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAddQuickAlarm = async (minutes: number, label: string) => {
    if (!isTauri) return;
    try {
      const added = await addQuickDesktopAlarm(minutes, label);
      if (added) {
        setQuickAlarms((prev) => [...prev, added]);
        onStatusMessage?.(`تم ضبط منبّه سريع بعد ${minutes} دقيقة.`);
      }
    } catch (err) {
      onStatusMessage?.(
        err instanceof Error ? err.message : 'تعذر إضافة المنبّه السريع.',
      );
    }
  };

  const handleCancelQuickAlarm = async (quickId: string) => {
    if (!isTauri) return;
    try {
      await cancelQuickDesktopAlarm(quickId);
      setQuickAlarms((prev) => prev.filter((q) => q.quickId !== quickId));
    } catch {
      // ignore
    }
  };

  if (loading) {
    return (
      <div className="panel" aria-busy="true">
        <div className="empty-state">جاري تحميل إعدادات سطح المكتب...</div>
      </div>
    );
  }

  return (
    <div
      className="settings-sections-stack"
      data-testid="desktop-settings-section"
    >
      {!isTauri && (
        <div className="offline-banner" role="status">
          <span>
            وضع المعاينة: هذه الإعدادات تُطبّق فعلياً داخل تطبيق سطح المكتب (
            <bdi dir="ltr">Tauri</bdi>).
          </span>
        </div>
      )}

      {/* 1. Window, Tray & Autostart */}
      <section className="settings-group" aria-labelledby="desktop-tray-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="desktop-tray-title" className="settings-group-title">
              النافذة وصينية النظام
            </h3>
            <p className="settings-group-desc">
              التحكم في بقاء التطبيق بالخلفية لتشغيل المنبهات حتى بعد إغلاق
              النافذة.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <label className="settings-row cursor-pointer">
            <div className="settings-row-info">
              <span className="settings-row-title">
                الإخفاء إلى صينية النظام عند إغلاق النافذة
              </span>
              <span className="settings-row-desc">
                يبقي محرك المنبهات والاختصارات العالمية نشطاً في الخلفية (يمكنك
                الخروج النهائي من قائمة الصينية).
              </span>
            </div>
            <div className="settings-row-control">
              <input
                type="checkbox"
                className="w-5 h-5 accent-[var(--accent-live)]"
                checked={prefs.closeToTray}
                disabled={saving}
                onChange={(e) =>
                  void persistPrefs({ closeToTray: e.target.checked })
                }
              />
            </div>
          </label>

          <label className="settings-row cursor-pointer">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تشغيل التطبيق تلقائياً مع بداية النظام
              </span>
              <span className="settings-row-desc">
                يضمن عمل منبهات اليوم فور تشغيل الجهاز بدون فتح يدوي.
              </span>
            </div>
            <div className="settings-row-control">
              <input
                type="checkbox"
                className="w-5 h-5 accent-[var(--accent-live)]"
                checked={prefs.autostartEnabled}
                disabled={saving}
                onChange={(e) =>
                  void persistPrefs(
                    { autostartEnabled: e.target.checked },
                    e.target.checked
                      ? 'تم تفعيل التشغيل التلقائي مع النظام.'
                      : 'تم تعطيل التشغيل التلقائي.',
                  )
                }
              />
            </div>
          </label>

          <label className="settings-row cursor-pointer">
            <div className="settings-row-info">
              <span className="settings-row-title">
                البدء مخفياً في صينية النظام عند التشغيل التلقائي
              </span>
              <span className="settings-row-desc">
                لا يفتح نافذة فوق عملك عند تشغيل الحاسوب.
              </span>
            </div>
            <div className="settings-row-control">
              <input
                type="checkbox"
                className="w-5 h-5 accent-[var(--accent-live)]"
                checked={prefs.autostartHidden}
                disabled={saving || !prefs.autostartEnabled}
                onChange={(e) =>
                  void persistPrefs({ autostartHidden: e.target.checked })
                }
              />
            </div>
          </label>

          <label className="settings-row cursor-pointer">
            <div className="settings-row-info">
              <span className="settings-row-title">
                مفتاح <bdi dir="ltr">Esc</bdi> يخفي النافذة إلى الصينية
              </span>
              <span className="settings-row-desc">
                اختياري: يعمل فقط عندما لا تكون هناك نافذة منبثقة أو حقل كتابة
                مفتوح.
              </span>
            </div>
            <div className="settings-row-control">
              <input
                type="checkbox"
                className="w-5 h-5 accent-[var(--accent-live)]"
                checked={prefs.escHidesToTray}
                disabled={saving}
                onChange={(e) =>
                  void persistPrefs({ escHidesToTray: e.target.checked })
                }
              />
            </div>
          </label>
        </div>
      </section>

      {/* 2. Presence & Multi-Device Control */}
      <section className="settings-group" aria-labelledby="desktop-presence-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="desktop-presence-title" className="settings-group-title">
              التواجد على الجهاز وتعدد الأجهزة
            </h3>
            <p className="settings-group-desc">
              يمنع إزعاجك برنين سطح المكتب وأنت بعيد عن الحاسوب أو أثناء قفل
              الشاشة.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="grid grid-cols-1 sm:grid-cols-2 items-end gap-3 px-4 py-3">
            <label className="flex flex-col gap-1.5 text-xs">
              <span className="text-[var(--ink-secondary)]">
                متى تعمل منبهات هذا الجهاز؟
              </span>
              <select
                className={CONTROL_FIELD_CLASS}
                value={prefs.presenceMode}
                disabled={saving}
                onChange={(e) =>
                  void persistPrefs({
                    presenceMode: e.target.value as DesktopPresenceMode,
                  })
                }
              >
                <option value="active_only">
                  عندما أكون نشطاً على الجهاز فقط (مُوصى به)
                </option>
                <option value="always">
                  دائماً حتى مع الخمول أو قفل الشاشة
                </option>
                <option value="off">كتم جميع المنبهات على هذا الجهاز</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="text-[var(--ink-secondary)]">
                عتبة الخمول (بالدقائق — من 1 إلى 60)
              </span>
              <input
                type="number"
                className={`${CONTROL_FIELD_CLASS} nums`}
                min={1}
                max={60}
                value={idleDraft}
                disabled={prefs.presenceMode !== 'active_only'}
                onChange={(e) => {
                  setIdleDraft(e.target.value);
                }}
                onBlur={() => {
                  const parsed = Number.parseInt(idleDraft.trim(), 10);
                  const clamped = Number.isFinite(parsed)
                    ? Math.max(1, Math.min(60, parsed))
                    : lastCommittedRef.current.idleThresholdMin;
                  setIdleDraft(String(clamped));
                  if (clamped !== lastCommittedRef.current.idleThresholdMin) {
                    void persistPrefs({ idleThresholdMin: clamped });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
              />
            </label>
          </div>

          <label className="settings-row cursor-pointer">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تحويل المنبّه الكامل إلى تذكير هادئ على هذا الجهاز
              </span>
              <span className="settings-row-desc">
                مناسب لجهاز العمل أو الاجتماعات: يعرض إشعاراً لطيفاً بنبرة قصيرة
                بدلاً من النافذة المستمرة.
              </span>
            </div>
            <div className="settings-row-control">
              <input
                type="checkbox"
                className="w-5 h-5 accent-[var(--accent-live)]"
                checked={prefs.downgradeAlarmToGentle}
                disabled={saving}
                onChange={(e) =>
                  void persistPrefs({
                    downgradeAlarmToGentle: e.target.checked,
                  })
                }
              />
            </div>
          </label>
        </div>
      </section>

      {/* 3. Audio & Tests */}
      <section className="settings-group" aria-labelledby="desktop-audio-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="desktop-audio-title" className="settings-group-title">
              الصوت وتجربة المنبهات
            </h3>
            <p className="settings-group-desc">
              أصوات طبيعية خالية تماماً من الموسيقى، مع إمكانية اختيار ملف صوت
              محلي خاص بك (حتى 5 ميجابايت).
            </p>
          </div>
        </div>

        <div className="settings-group-body flex flex-col gap-4 px-4 py-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="flex flex-col gap-2 text-xs">
              <span className="text-[var(--ink-secondary)]">
                مستوى الصوت:{' '}
                <strong className="text-[var(--ink-primary)] nums">
                  {prefs.volumePercent}%
                </strong>
              </span>
              <input
                type="range"
                className="w-full accent-[var(--accent-live)]"
                min={10}
                max={100}
                step={5}
                value={prefs.volumePercent}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  latestPrefsRef.current = {
                    ...latestPrefsRef.current,
                    volumePercent: val,
                  };
                  setPrefs((prev) => ({ ...prev, volumePercent: val }));
                }}
                onPointerUp={(e) => {
                  const val = Number(e.currentTarget.value);
                  if (val !== lastCommittedRef.current.volumePercent) {
                    void persistPrefs({ volumePercent: val });
                  }
                }}
                onKeyUp={(e) => {
                  if (
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    e.key === 'ArrowUp' ||
                    e.key === 'ArrowDown' ||
                    e.key === 'Home' ||
                    e.key === 'End'
                  ) {
                    const val = Number(e.currentTarget.value);
                    if (val !== lastCommittedRef.current.volumePercent) {
                      void persistPrefs({ volumePercent: val });
                    }
                  }
                }}
                onBlur={(e) => {
                  const val = Number(e.currentTarget.value);
                  if (val !== lastCommittedRef.current.volumePercent) {
                    void persistPrefs({ volumePercent: val });
                  }
                }}
              />
            </label>

            <label className="flex flex-col gap-2 text-xs">
              <span className="text-[var(--ink-secondary)]">
                تدرّج الصوت (<bdi dir="ltr">Fade-in</bdi>):{' '}
                <strong className="text-[var(--ink-primary)] nums">
                  {prefs.fadeInSec} ث
                </strong>
              </span>
              <input
                type="range"
                className="w-full accent-[var(--accent-live)]"
                min={0}
                max={30}
                step={1}
                value={prefs.fadeInSec}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  latestPrefsRef.current = {
                    ...latestPrefsRef.current,
                    fadeInSec: val,
                  };
                  setPrefs((prev) => ({ ...prev, fadeInSec: val }));
                }}
                onPointerUp={(e) => {
                  const val = Number(e.currentTarget.value);
                  if (val !== lastCommittedRef.current.fadeInSec) {
                    void persistPrefs({ fadeInSec: val });
                  }
                }}
                onKeyUp={(e) => {
                  if (
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    e.key === 'ArrowUp' ||
                    e.key === 'ArrowDown' ||
                    e.key === 'Home' ||
                    e.key === 'End'
                  ) {
                    const val = Number(e.currentTarget.value);
                    if (val !== lastCommittedRef.current.fadeInSec) {
                      void persistPrefs({ fadeInSec: val });
                    }
                  }
                }}
                onBlur={(e) => {
                  const val = Number(e.currentTarget.value);
                  if (val !== lastCommittedRef.current.fadeInSec) {
                    void persistPrefs({ fadeInSec: val });
                  }
                }}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              disabled={saving || !isTauri}
              onClick={() => void handlePickCustomSound()}
            >
              {prefs.customSoundFile ? (
                <>
                  تغيير الصوت المحلي (
                  <bdi dir="ltr">{prefs.customSoundFile}</bdi>)
                </>
              ) : (
                <>
                  اختيار ملف صوت محلي (<bdi dir="ltr">WAV / OGG / MP3</bdi>)
                </>
              )}
            </button>
            {prefs.customSoundFile && (
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={saving || !isTauri}
                onClick={() => void handleClearCustomSound()}
              >
                حذف الصوت المحلي
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              data-testid="desktop-test-gentle-btn"
              disabled={!isTauri}
              onClick={() =>
                void triggerTestDesktopAlarm('gentle', 'water_drop')
              }
            >
              تجربة تذكير هادئ
            </button>
            <button
              type="button"
              className="btn btn-sm btn-live min-h-[44px]"
              data-testid="desktop-test-alarm-btn"
              disabled={!isTauri}
              onClick={() =>
                void triggerTestDesktopAlarm('alarm', 'water_drop')
              }
            >
              تجربة منبّه كامل
            </button>
          </div>
        </div>
      </section>

      <DesktopHotkeysQuickCards
        isTauri={isTauri}
        saving={saving}
        hotkeys={prefs.hotkeys}
        hotkeysStatus={hotkeysStatus}
        quickAlarms={quickAlarms}
        onRebindHotkeys={handleHotkeyRebind}
        onAddQuickAlarm={handleAddQuickAlarm}
        onCancelQuickAlarm={handleCancelQuickAlarm}
      />

      <DesktopUpdatesCard
        isTauri={isTauri}
        saving={saving}
        autoDownloadUpdates={prefs.autoDownloadUpdates}
        autoInstallOnQuit={prefs.autoInstallOnQuit}
        onPersistPrefs={persistPrefs}
        onStatusMessage={onStatusMessage}
      />
    </div>
  );
}
