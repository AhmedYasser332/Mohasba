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
import type { DesktopWindowState } from '../../runtime/tauri/tauri-window-controls';
import {
  countDesktopAdvancedModified,
  DesktopAdvancedCard,
} from './desktop-advanced-card';
import { DesktopHotkeysQuickCards } from './desktop-hotkeys-quick-cards';
import { SettingsAdvancedDrawer } from './settings-advanced-drawer';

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

  const applySyncedPrefs = useCallback(
    (loaded: DesktopPrefs, preserveLiveTuning = false) => {
      lastCommittedRef.current = loaded;
      const merged: DesktopPrefs = preserveLiveTuning
        ? {
            ...loaded,
            volumePercent: latestPrefsRef.current.volumePercent,
            fadeInSec: latestPrefsRef.current.fadeInSec,
            idleThresholdMin: latestPrefsRef.current.idleThresholdMin,
          }
        : loaded;
      latestPrefsRef.current = merged;
      setPrefs(merged);
      if (!preserveLiveTuning) {
        setIdleDraft(String(merged.idleThresholdMin));
      }
    },
    [],
  );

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
    const onWinState = (ev: Event) => {
      const detail = (ev as CustomEvent<DesktopWindowState>).detail;
      if (!detail || !active) return;
      latestPrefsRef.current = {
        ...latestPrefsRef.current,
        zoomPercent: detail.zoomPercent,
      };
      lastCommittedRef.current = {
        ...lastCommittedRef.current,
        zoomPercent: detail.zoomPercent,
      };
      setPrefs((prev) =>
        prev.zoomPercent === detail.zoomPercent
          ? prev
          : { ...prev, zoomPercent: detail.zoomPercent },
      );
    };
    window.addEventListener('mohasba:desktop-window-state', onWinState);

    return () => {
      active = false;
      window.removeEventListener('mohasba:desktop-window-state', onWinState);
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
          const payload: DesktopPrefs = { ...latestPrefsRef.current, ...patch };
          latestPrefsRef.current = payload;
          const saved = await setDesktopPrefs(payload);
          applySyncedPrefs(saved, true);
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
    [applySyncedPrefs, isTauri, onStatusMessage, refreshAll],
  );

  const handleHotkeyRebind = useCallback(
    async (nextConfig: DesktopHotkeysConfig) => {
      if (!isTauri) {
        const next: DesktopPrefs = {
          ...latestPrefsRef.current,
          hotkeys: nextConfig,
        };
        latestPrefsRef.current = next;
        lastCommittedRef.current = next;
        setPrefs(next);
        return;
      }
      const run = async () => {
        setSaving(true);
        try {
          const status = await rebindHotkeys(nextConfig);
          setHotkeysStatus(status);
          const refreshed = await getDesktopPrefs();
          applySyncedPrefs(refreshed, true);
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
      };
      saveChainRef.current = saveChainRef.current.then(run, run);
      await saveChainRef.current;
    },
    [applySyncedPrefs, isTauri, onStatusMessage],
  );

  const handlePickCustomSound = async () => {
    if (!isTauri) return;
    const run = async () => {
      setSaving(true);
      try {
        const picked = await pickCustomDesktopSound();
        if (picked) {
          const refreshed = await getDesktopPrefs();
          applySyncedPrefs(refreshed, true);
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
    saveChainRef.current = saveChainRef.current.then(run, run);
    await saveChainRef.current;
  };

  const handleClearCustomSound = async () => {
    if (!isTauri) return;
    const run = async () => {
      setSaving(true);
      try {
        await clearCustomDesktopSound();
        const refreshed = await getDesktopPrefs();
        applySyncedPrefs(refreshed, true);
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
    saveChainRef.current = saveChainRef.current.then(run, run);
    await saveChainRef.current;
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

  const advancedModifiedCount = countDesktopAdvancedModified(prefs);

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

      {/* Essentials 1: Window, Tray & Autostart */}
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
          <div className="settings-row" data-setting-id="desktop-tray-close">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-close-to-tray-input"
                className="settings-row-title"
              >
                الإخفاء إلى صينية النظام عند إغلاق النافذة
              </label>
              <span className="settings-row-desc">
                يبقي محرك المنبهات والاختصارات العالمية نشطاً في الخلفية (يمكنك
                الخروج النهائي من قائمة الصينية).
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-close-to-tray-input"
                  type="checkbox"
                  className="settings-switch"
                  checked={prefs.closeToTray}
                  disabled={saving}
                  onChange={(e) =>
                    void persistPrefs({ closeToTray: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>

          <div className="settings-row" data-setting-id="desktop-autostart">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-autostart-input"
                className="settings-row-title"
              >
                تشغيل التطبيق تلقائياً مع بداية النظام
              </label>
              <span className="settings-row-desc">
                يضمن عمل منبهات اليوم فور تشغيل الجهاز بدون فتح يدوي.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-autostart-input"
                  type="checkbox"
                  className="settings-switch"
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
              </label>
            </div>
          </div>

          <div className="settings-row" data-setting-id="desktop-compact-aot">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-compact-aot-input"
                className="settings-row-title"
              >
                تثبيت نافذة «الآن» المصغّرة فوق النوافذ (
                <bdi dir="ltr">Always on Top</bdi>)
              </label>
              <span className="settings-row-desc">
                تبقى النافذة العائمة ظاهرة فوق تطبيقاتك أثناء التسجيل السريع.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-compact-aot-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="desktop-compact-aot-input"
                  checked={prefs.compactAlwaysOnTop}
                  disabled={saving}
                  onChange={(e) =>
                    void persistPrefs({ compactAlwaysOnTop: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>

          <div className="settings-row" data-setting-id="desktop-compact-blur">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-compact-blur-input"
                className="settings-row-title"
              >
                إخفاء النافذة المصغّرة تلقائياً عند الضغط خارجها
              </label>
              <span className="settings-row-desc">
                تختفي نافذة «الآن» العائمة تلقائياً للصينية فور عودتك لتطبيق آخر.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-compact-blur-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="desktop-compact-blur-input"
                  checked={prefs.compactHideOnBlur}
                  disabled={saving}
                  onChange={(e) =>
                    void persistPrefs({ compactHideOnBlur: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* Essentials 2: Presence */}
      <section
        className="settings-group"
        aria-labelledby="desktop-presence-title"
        data-setting-id="desktop-presence-toggle"
      >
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

        <div className="settings-group-body is-padded">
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
        </div>
      </section>

      {/* Essentials 3: Audio Volume & Tests */}
      <section
        className="settings-group"
        aria-labelledby="desktop-audio-title"
        data-setting-id="desktop-audio-volume"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="desktop-audio-title" className="settings-group-title">
              الصوت وتجربة المنبهات
            </h3>
            <p className="settings-group-desc">
              أصوات طبيعية خالية تماماً من الموسيقى.
            </p>
          </div>
        </div>

        <div className="settings-group-body flex flex-col gap-4 px-4 py-3">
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

          <div className="flex flex-wrap items-center gap-2">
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

      {/* Contextual Advanced Drawer */}
      <SettingsAdvancedDrawer
        id="desktop-advanced"
        title="خيارات متقدمة لسطح المكتب"
        subtitle="البدء مخفياً، إخفاء بـ Esc، عتبة الخمول، تدرّج الصوت، الصوت المخصص، والتحديثات التلقائية."
        modifiedCount={advancedModifiedCount}
      >
        <DesktopAdvancedCard
          isTauri={isTauri}
          saving={saving}
          prefs={prefs}
          idleDraft={idleDraft}
          onChangeIdleDraft={setIdleDraft}
          onCommitIdleDraft={() => {
            const parsed = Number.parseInt(idleDraft.trim(), 10);
            const clamped = Number.isFinite(parsed)
              ? Math.max(1, Math.min(60, parsed))
              : lastCommittedRef.current.idleThresholdMin;
            setIdleDraft(String(clamped));
            if (clamped !== lastCommittedRef.current.idleThresholdMin) {
              void persistPrefs({ idleThresholdMin: clamped });
            }
          }}
          onChangeFadeInLive={(val) => {
            latestPrefsRef.current = {
              ...latestPrefsRef.current,
              fadeInSec: val,
            };
            setPrefs((prev) => ({ ...prev, fadeInSec: val }));
          }}
          onCommitFadeIn={(val) => {
            if (val !== lastCommittedRef.current.fadeInSec) {
              void persistPrefs({ fadeInSec: val });
            }
          }}
          onPersistPrefs={persistPrefs}
          onPickCustomSound={() => void handlePickCustomSound()}
          onClearCustomSound={() => void handleClearCustomSound()}
          onStatusMessage={onStatusMessage}
        />
      </SettingsAdvancedDrawer>
    </div>
  );
}
