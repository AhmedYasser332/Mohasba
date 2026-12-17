'use client';

import React, { useState } from 'react';
import { APP_VERSION, compareSemver } from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import type { DesktopPrefs } from '../../runtime/tauri/tauri-desktop-prefs';
import {
  checkDesktopUpdatesNow,
  formatTauriError,
} from '../../runtime/tauri/tauri-updater';

interface DesktopUpdatesCardProps {
  isTauri: boolean;
  saving: boolean;
  autoDownloadUpdates: boolean;
  autoInstallOnQuit: boolean;
  onPersistPrefs: (
    patch: Partial<DesktopPrefs>,
    successMsg?: string,
  ) => Promise<void>;
  onStatusMessage?: (msg: string) => void;
}

export function DesktopUpdatesCard({
  isTauri,
  saving,
  autoDownloadUpdates,
  autoInstallOnQuit,
  onPersistPrefs,
  onStatusMessage,
}: DesktopUpdatesCardProps) {
  const { serverVersion } = useMohasba();
  const [checking, setChecking] = useState(false);

  const handleManualCheck = async () => {
    if (!isTauri || checking) return;
    setChecking(true);
    try {
      const st = await checkDesktopUpdatesNow(true);
      if (st.state === 'up_to_date') {
        if (serverVersion && compareSemver(serverVersion, APP_VERSION) > 0) {
          onStatusMessage?.(
            `الإصدار المثبّت حالياً v${APP_VERSION} — تم تحديث الخادم إلى v${serverVersion} وجارٍ تجهيز حزمة سطح المكتب، أعد الفحص بعد دقائق.`,
          );
        } else {
          onStatusMessage?.(
            `أنت تستخدم أحدث إصدار من تطبيق سطح المكتب (v${APP_VERSION}).`,
          );
        }
      } else if (st.state === 'unsupported_package') {
        onStatusMessage?.(
          'التحديث التلقائي غير مُفعّل في هذه الحزمة — راجع صفحة الإصدارات على GitHub.',
        );
      } else if (st.state === 'error' && st.error) {
        onStatusMessage?.(st.error);
      }
    } catch (err) {
      onStatusMessage?.(
        formatTauriError(err, 'تعذر فحص تحديثات سطح المكتب.'),
      );
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="settings-group" aria-labelledby="desktop-updates-title">
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="desktop-updates-title" className="settings-group-title">
            التحديثات التلقائية
          </h3>
          <p className="settings-group-desc">
            فحص صامت لإصدارات سطح المكتب الموقّعة رقمياً دون مقاطعة عملك.
          </p>
        </div>
      </div>

      <div className="settings-group-body">
        <div className="settings-row">
          <div className="settings-row-info">
            <label
              htmlFor="desktop-auto-download-input"
              className="settings-row-title"
            >
              تنزيل التحديثات تلقائياً في الخلفية
            </label>
            <span className="settings-row-desc">
              يُجهّز الحزمة الموقّعة بالخلفية لتكون جاهزة للتثبيت فوراً.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="desktop-auto-download-input"
                type="checkbox"
                className="settings-switch"
                checked={autoDownloadUpdates}
                disabled={saving}
                onChange={(e) =>
                  void onPersistPrefs({ autoDownloadUpdates: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <label
              htmlFor="desktop-auto-install-input"
              className="settings-row-title"
            >
              تطبيق التحديث تلقائياً عند الخروج{' '}
              <bdi dir="ltr" className="whitespace-nowrap">
                (macOS / Linux)
              </bdi>
            </label>
            <span className="settings-row-desc">
              على <bdi dir="ltr">Windows</bdi> يظهر شريط هادئ لتأكيد التثبيت
              وإعادة التشغيل بضغطة واحدة.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="desktop-auto-install-input"
                type="checkbox"
                className="settings-switch"
                checked={autoInstallOnQuit}
                disabled={saving}
                onChange={(e) =>
                  void onPersistPrefs({ autoInstallOnQuit: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="px-4 py-3">
          <button
            type="button"
            className="btn btn-sm min-h-[44px]"
            data-testid="desktop-check-updates-btn"
            disabled={!isTauri || checking}
            onClick={() => void handleManualCheck()}
          >
            {checking ? 'جاري فحص التحديثات...' : 'فحص تحديثات سطح المكتب الآن'}
          </button>
        </div>
      </div>
    </section>
  );
}
