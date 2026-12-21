'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_ANDROID_ALARM_PREFS,
  getAndroidAlarmPrefs,
  getAndroidReliabilityStatus,
  openAndroidReliabilitySetting,
  rescheduleAndroidAlarms,
  testAndroidNaturalSound,
  updateAndroidAlarmPrefs,
} from '../../../runtime/capacitor/capacitor-alarm-prefs';
import {
  getMohasbaWidgetBridgePlugin,
  isCapacitorAndroidRuntime,
  type AndroidReliabilitySettingTarget,
  type NativeAndroidAlarmPrefs,
  type NativeAndroidPushStatus,
  type NativeAndroidReliabilityStatus,
  type NativeAndroidUpdaterCapabilities,
} from '../../../runtime/capacitor/capacitor-plugins';
import {
  getAndroidPushStatus,
  setAndroidAnnouncementsPushEnabled,
} from '../../../runtime/capacitor/capacitor-push';
import { getAndroidUpdaterCapabilities } from '../../../runtime/capacitor/capacitor-updater';
import { AndroidAlarmsCard } from './android-alarms-card';
import { AndroidReliabilityCard } from './android-reliability-card';
import { AndroidUpdatesCard } from './android-updates-card';
import {
  AndroidWidgetsCard,
  type AndroidWidgetStatusSnapshot,
} from './android-widgets-card';

interface AndroidSectionProps {
  onStatusMessage?: (msg: string) => void;
}

export function AndroidSection({ onStatusMessage }: AndroidSectionProps) {
  const isAndroid = isCapacitorAndroidRuntime();
  const [alarmPrefs, setAlarmPrefs] = useState<NativeAndroidAlarmPrefs>({
    ...DEFAULT_ANDROID_ALARM_PREFS,
  });
  const [reliability, setReliability] =
    useState<NativeAndroidReliabilityStatus | null>(null);
  const [widgetStatus, setWidgetStatus] =
    useState<AndroidWidgetStatusSnapshot | null>(null);
  const [pushStatus, setPushStatus] =
    useState<NativeAndroidPushStatus | null>(null);
  const [updaterCaps, setUpdaterCaps] =
    useState<NativeAndroidUpdaterCapabilities | null>(null);
  const [loading, setLoading] = useState(isAndroid);
  const [saving, setSaving] = useState(false);

  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const loadAll = useCallback(async () => {
    if (!isAndroid) return;
    try {
      const bridge = getMohasbaWidgetBridgePlugin();
      const [loadedPrefs, loadedRel, loadedWidget, loadedPush, loadedUpdater] =
        await Promise.all([
          getAndroidAlarmPrefs().catch(() => ({ ...DEFAULT_ANDROID_ALARM_PREFS })),
          getAndroidReliabilityStatus().catch(() => null),
          bridge.getWidgetStatus().catch(() => null),
          getAndroidPushStatus().catch(() => null),
          getAndroidUpdaterCapabilities().catch(() => null),
        ]);
      setAlarmPrefs(loadedPrefs);
      setReliability(loadedRel);
      setWidgetStatus(loadedWidget);
      setPushStatus(loadedPush);
      setUpdaterCaps(loadedUpdater);
    } catch {
      onStatusMessage?.('تعذر تحميل بعض إعدادات تطبيق أندرويد.');
    } finally {
      setLoading(false);
    }
  }, [isAndroid, onStatusMessage]);

  useEffect(() => {
    if (!isAndroid) return;
    let active = true;
    const bridge = getMohasbaWidgetBridgePlugin();
    const fetchSnapshot = () =>
      Promise.all([
        getAndroidAlarmPrefs().catch(() => ({ ...DEFAULT_ANDROID_ALARM_PREFS })),
        getAndroidReliabilityStatus().catch(() => null),
        bridge.getWidgetStatus().catch(() => null),
        getAndroidPushStatus().catch(() => null),
        getAndroidUpdaterCapabilities().catch(() => null),
      ])
        .then(
          ([loadedPrefs, loadedRel, loadedWidget, loadedPush, loadedUpdater]) => {
            if (!active) return;
            setAlarmPrefs(loadedPrefs);
            setReliability(loadedRel);
            setWidgetStatus(loadedWidget);
            setPushStatus(loadedPush);
            setUpdaterCaps(loadedUpdater);
          },
        )
        .catch(() => {
          if (active) {
            onStatusMessage?.('تعذر تحميل بعض إعدادات تطبيق أندرويد.');
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });

    void fetchSnapshot();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void fetchSnapshot();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isAndroid, onStatusMessage]);

  const handleUpdateAlarmPrefs = useCallback(
    (patch: Partial<NativeAndroidAlarmPrefs>, successMsg?: string) => {
      setAlarmPrefs((prev) => ({ ...prev, ...patch }));
      const run = async () => {
        setSaving(true);
        try {
          const updated = await updateAndroidAlarmPrefs(patch);
          setAlarmPrefs(updated);
          if (successMsg) onStatusMessage?.(successMsg);
        } catch {
          onStatusMessage?.('تعذر حفظ إعدادات منبهات أندرويد.');
          await loadAll();
        } finally {
          setSaving(false);
        }
      };
      saveChainRef.current = saveChainRef.current.then(run, run);
    },
    [loadAll, onStatusMessage],
  );

  const handleOpenReliabilitySetting = useCallback(
    (target: AndroidReliabilitySettingTarget) => {
      void openAndroidReliabilitySetting(target).catch(() => {
        onStatusMessage?.('تعذر فتح صفحة إعدادات النظام على هذا الجهاز.');
      });
    },
    [onStatusMessage],
  );

  const handleTestSound = useCallback(() => {
    void testAndroidNaturalSound('water_drop', alarmPrefs.alarmVolume).catch(
      () => {
        onStatusMessage?.('تعذر تشغيل الصوت الطبيعي للتجربة.');
      },
    );
  }, [alarmPrefs.alarmVolume, onStatusMessage]);

  const handleRescheduleNow = useCallback(() => {
    void rescheduleAndroidAlarms()
      .then((count) => {
        onStatusMessage?.(`تم تحديث وجدولة ${count} منبه محلي على الجهاز.`);
      })
      .catch(() => {
        onStatusMessage?.('تعذر إعادة جدولة المنبهات المحلية.');
      });
  }, [onStatusMessage]);

  const handleUpdateWidgetPrivacy = useCallback(
    (patch: {
      widgetPrivacyDefault?: boolean;
      compactWidgetPrivacyDefault?: boolean;
    }) => {
      setWidgetStatus((prev) => (prev ? { ...prev, ...patch } : prev));
      const run = async () => {
        setSaving(true);
        try {
          const res =
            await getMohasbaWidgetBridgePlugin().setWidgetPrivacyDefault(patch);
          setWidgetStatus((prev) =>
            prev
              ? {
                  ...prev,
                  widgetPrivacyDefault: res.widgetPrivacyDefault,
                  compactWidgetPrivacyDefault: res.compactWidgetPrivacyDefault,
                }
              : prev,
          );
          onStatusMessage?.('تم تحديث إعدادات خصوصية الويدجت بنجاح.');
        } catch {
          onStatusMessage?.('تعذر تحديث خصوصية الويدجت.');
          await loadAll();
        } finally {
          setSaving(false);
        }
      };
      saveChainRef.current = saveChainRef.current.then(run, run);
    },
    [loadAll, onStatusMessage],
  );

  const handleToggleAnnouncementsPush = useCallback(
    (enabled: boolean) => {
      setPushStatus((prev) =>
        prev ? { ...prev, announcementsEnabled: enabled } : prev,
      );
      const run = async () => {
        setSaving(true);
        try {
          const res = await setAndroidAnnouncementsPushEnabled(enabled);
          setPushStatus((prev) =>
            prev
              ? { ...prev, announcementsEnabled: res.announcementsEnabled }
              : prev,
          );
          onStatusMessage?.(
            res.announcementsEnabled
              ? 'تم تفعيل إشعارات الإعلانات الهادئة.'
              : 'تم إيقاف إشعارات الإعلانات على هذا الجهاز.',
          );
        } catch {
          onStatusMessage?.('تعذر حفظ إعداد إشعارات الإعلانات.');
          await loadAll();
        } finally {
          setSaving(false);
        }
      };
      saveChainRef.current = saveChainRef.current.then(run, run);
    },
    [loadAll, onStatusMessage],
  );

  const handleForceRefreshWidgets = useCallback(() => {
    void getMohasbaWidgetBridgePlugin()
      .forceRefreshWidgets()
      .then(() => {
        onStatusMessage?.('تم تحديث ويدجت الشاشة الرئيسية.');
      })
      .catch(() => {
        onStatusMessage?.('تعذر تحديث الويدجت حالياً.');
      });
  }, [onStatusMessage]);

  if (loading) {
    return (
      <div className="panel" aria-busy="true">
        <div className="empty-state">جاري تحميل إعدادات تطبيق أندرويد...</div>
      </div>
    );
  }

  return (
    <div
      className="settings-sections-stack"
      data-testid="android-settings-section"
    >
      <AndroidReliabilityCard
        status={reliability}
        onOpenSetting={handleOpenReliabilitySetting}
        onRefresh={() => void loadAll()}
      />

      <AndroidAlarmsCard
        prefs={alarmPrefs}
        saving={saving}
        onUpdatePrefs={handleUpdateAlarmPrefs}
        onTestSound={handleTestSound}
        onRescheduleNow={handleRescheduleNow}
      />

      <AndroidWidgetsCard
        status={widgetStatus}
        pushStatus={pushStatus}
        busy={saving}
        onUpdatePrivacy={handleUpdateWidgetPrivacy}
        onToggleAnnouncementsPush={handleToggleAnnouncementsPush}
        onForceRefresh={handleForceRefreshWidgets}
      />

      <AndroidUpdatesCard
        capabilities={updaterCaps}
        onStatusMessage={onStatusMessage}
      />
    </div>
  );
}
