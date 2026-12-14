'use client';

import React, { useState } from 'react';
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
  const [checking, setChecking] = useState(false);

  const handleManualCheck = async () => {
    if (!isTauri || checking) return;
    setChecking(true);
    try {
      const st = await checkDesktopUpdatesNow();
      if (st.state === 'up_to_date') {
        onStatusMessage?.('أنت تستخدم أحدث إصدار من تطبيق سطح المكتب.');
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
        <label className="settings-row cursor-pointer">
          <div className="settings-row-info">
            <span className="settings-row-title">
              تنزيل التحديثات تلقائياً في الخلفية
            </span>
            <span className="settings-row-desc">
              يُجهّز الحزمة الموقّعة بالخلفية لتكون جاهزة للتثبيت فوراً.
            </span>
          </div>
          <div className="settings-row-control">
            <input
              type="checkbox"
              className="w-5 h-5 accent-[var(--accent-live)]"
              checked={autoDownloadUpdates}
              disabled={saving}
              onChange={(e) =>
                void onPersistPrefs({ autoDownloadUpdates: e.target.checked })
              }
            />
          </div>
        </label>

        <label className="settings-row cursor-pointer">
          <div className="settings-row-info">
            <span className="settings-row-title">
              تطبيق التحديث تلقائياً عند الخروج{' '}
              <bdi dir="ltr" className="whitespace-nowrap">
                (macOS / Linux)
              </bdi>
            </span>
            <span className="settings-row-desc">
              على <bdi dir="ltr">Windows</bdi> يظهر شريط هادئ لتأكيد التثبيت
              وإعادة التشغيل بضغطة واحدة.
            </span>
          </div>
          <div className="settings-row-control">
            <input
              type="checkbox"
              className="w-5 h-5 accent-[var(--accent-live)]"
              checked={autoInstallOnQuit}
              disabled={saving}
              onChange={(e) =>
                void onPersistPrefs({ autoInstallOnQuit: e.target.checked })
              }
            />
          </div>
        </label>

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
