'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { isTauriDesktopRuntime } from '../../runtime/tauri/tauri-invoke';
import {
  checkDesktopUpdatesNow,
  downloadDesktopUpdate,
  formatTauriError,
  getDesktopUpdateStatusServerSnapshot,
  getDesktopUpdateStatusSnapshot,
  installDesktopUpdateAndRestart,
  openDesktopReleasesPage,
  subscribeDesktopUpdateStatus,
  type DesktopUpdateStatus,
} from '../../runtime/tauri/tauri-updater';
import { IconDownload, IconX } from '../icons';

function getPreviewUpdateStatus(): DesktopUpdateStatus | null {
  if (typeof window === 'undefined' || isTauriDesktopRuntime()) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.get('preview') !== 'update-banner') return null;
  return {
    state: 'ready',
    version: '2.3.1',
    notes: 'تحسينات استقرار المنبهات على سطح المكتب.',
    progressPercent: 100,
    error: null,
    releaseUrl: 'https://github.com/AhmedYasser332/Mohasba/releases/latest',
    canAutoInstallOnQuit: false,
  };
}

/**
 * Calm top banner displayed inside `WorkspaceBanners` when a signed Tauri v2 desktop
 * update is available, downloading, or staged and verified ready to install.
 */
export function DesktopUpdateBanner() {
  const liveStatus = useSyncExternalStore(
    subscribeDesktopUpdateStatus,
    getDesktopUpdateStatusSnapshot,
    getDesktopUpdateStatusServerSnapshot,
  );
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const previewStatus = getPreviewUpdateStatus();
  const status = previewStatus ?? liveStatus;

  if (!previewStatus && !isTauriDesktopRuntime()) {
    return null;
  }

  const visibleState =
    status.state === 'available' ||
    status.state === 'downloading' ||
    status.state === 'ready' ||
    status.state === 'installing' ||
    status.state === 'error' ||
    (status.state === 'unsupported_package' && Boolean(status.version));

  if (!visibleState) {
    return null;
  }

  const versionKey = `${status.state}:${status.version ?? ''}`;
  if (dismissedVersion === versionKey && status.state !== 'installing') {
    return null;
  }

  const handleInstall = async () => {
    if (busy || previewStatus) return;
    setBusy(true);
    setLocalError(null);
    try {
      await installDesktopUpdateAndRestart();
    } catch (err) {
      setLocalError(formatTauriError(err, 'تعذر تثبيت التحديث الآن.'));
      setBusy(false);
    }
  };

  const handleDownload = async () => {
    if (busy || previewStatus) return;
    setBusy(true);
    setLocalError(null);
    try {
      await downloadDesktopUpdate();
    } catch (err) {
      setLocalError(formatTauriError(err, 'تعذر تنزيل التحديث.'));
    } finally {
      setBusy(false);
    }
  };

  const handleRetryCheck = async () => {
    if (busy || previewStatus) return;
    setBusy(true);
    setLocalError(null);
    try {
      await checkDesktopUpdatesNow(true);
    } catch (err) {
      setLocalError(formatTauriError(err, 'تعذر فحص التحديثات.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="notice-bar"
      data-testid="desktop-update-banner"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col gap-0.5">
        {status.state === 'ready' && (
          <span>
            تحديث جديد جاهز (
            <bdi dir="ltr">v{status.version}</bdi>) — أعد التشغيل الآن لتطبيقه.
          </span>
        )}
        {status.state === 'available' && (
          <span>
            يتوفر إصدار جديد لسطح المكتب (<bdi dir="ltr">v{status.version}</bdi>
            ).
          </span>
        )}
        {status.state === 'downloading' && (
          <span className="nums">
            جاري تنزيل تحديث سطح المكتب (<bdi dir="ltr">v{status.version}</bdi>)
            {status.progressPercent !== null
              ? ` · ${status.progressPercent}%`
              : '...'}
          </span>
        )}
        {status.state === 'installing' && (
          <span>جاري حفظ بياناتك وتطبيق التحديث...</span>
        )}
        {status.state === 'unsupported_package' && status.version && (
          <span>
            يتوفر إصدار أحدث (<bdi dir="ltr">v{status.version}</bdi>) — يمكنك
            تنزيل الحزمة المحدثة من صفحة الإصدارات.
          </span>
        )}
        {status.state === 'error' && (
          <span>
            {localError ?? status.error ?? 'تعذر إكمال عملية التحديث.'}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        {status.state === 'error' && (
          <button
            type="button"
            className="btn btn-sm min-h-[44px]"
            disabled={busy}
            onClick={() => void handleRetryCheck()}
          >
            إعادة المحاولة
          </button>
        )}
        {status.state === 'ready' && (
          <button
            type="button"
            className="btn btn-live min-h-[44px]"
            data-testid="desktop-update-install-btn"
            disabled={busy}
            onClick={() => void handleInstall()}
          >
            <IconDownload size="sm" />
            <span>تحديث وإعادة تشغيل</span>
          </button>
        )}

        {status.state === 'available' && (
          <button
            type="button"
            className="btn btn-live min-h-[44px]"
            data-testid="desktop-update-download-btn"
            disabled={busy}
            onClick={() => void handleDownload()}
          >
            <IconDownload size="sm" />
            <span>تنزيل التحديث</span>
          </button>
        )}

        {status.state === 'unsupported_package' && (
          <button
            type="button"
            className="btn btn-sm min-h-[44px]"
            onClick={() => void openDesktopReleasesPage()}
          >
            فتح صفحة الإصدارات
          </button>
        )}

        {status.state !== 'installing' && (
          <button
            type="button"
            className="btn btn-icon notice-dismiss-btn"
            aria-label="تأجيل إشعار التحديث"
            onClick={() => setDismissedVersion(versionKey)}
          >
            <IconX size="sm" />
          </button>
        )}
      </div>
    </div>
  );
}
