'use client';

import React, { useEffect, useState } from 'react';
import { APP_VERSION, compareSemver } from '@/domain';
import { useMohasba } from '../../../store/mohasba-provider';
import {
  emitAndroidUpdateResult,
  getLastAndroidUpdateResult,
  subscribeAndroidUpdateResult,
} from '../../../runtime/client-update-bus';
import {
  checkAndroidApkUpdate,
  downloadAndVerifyAndroidApk,
  installVerifiedAndroidApk,
  openAndroidUnknownSourcesSettings,
} from '../../../runtime/capacitor/capacitor-updater';
import type {
  NativeAndroidUpdateCheckResult,
  NativeAndroidUpdaterCapabilities,
} from '../../../runtime/capacitor/capacitor-plugins';

interface AndroidUpdatesCardProps {
  capabilities: NativeAndroidUpdaterCapabilities | null;
  onStatusMessage?: (msg: string) => void;
}

export function AndroidUpdatesCard({
  capabilities,
  onStatusMessage,
}: AndroidUpdatesCardProps) {
  const { serverVersion } = useMohasba();
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [checkResult, setCheckResult] =
    useState<NativeAndroidUpdateCheckResult | null>(() =>
      getLastAndroidUpdateResult(),
    );
  const [verifiedSha, setVerifiedSha] = useState<string | null>(null);
  const [needsUnknownSources, setNeedsUnknownSources] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    return subscribeAndroidUpdateResult((next) => {
      setCheckResult(next);
    });
  }, []);

  const isSelfUpdaterEnabled = Boolean(capabilities?.enabled);

  const handleCheck = async () => {
    setChecking(true);
    setErrorMsg(null);
    setVerifiedSha(null);
    setNeedsUnknownSources(false);
    try {
      const res = await checkAndroidApkUpdate();
      setCheckResult(res);
      emitAndroidUpdateResult(res);
      if (res && !res.updateAvailable && !res.incompatibleSdk) {
        if (serverVersion && compareSemver(serverVersion, APP_VERSION) > 0) {
          onStatusMessage?.(
            `الإصدار المثبّت حالياً v${APP_VERSION} — تم تحديث الخادم إلى v${serverVersion} وجارٍ تجهيز حزمة أندرويد، أعد الفحص بعد دقائق.`,
          );
        } else {
          onStatusMessage?.(
            `تطبيق أندرويد محدّث بالفعل على آخر إصدار (v${APP_VERSION}).`,
          );
        }
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر فحص التحديثات حالياً.';
      setErrorMsg(msg);
      onStatusMessage?.(msg);
    } finally {
      setChecking(false);
    }
  };

  const handleDownload = async () => {
    if (
      !checkResult?.apkUrl ||
      !checkResult.sha256 ||
      !checkResult.latestVersionCode
    ) {
      return;
    }
    setDownloading(true);
    setErrorMsg(null);
    try {
      const res = await downloadAndVerifyAndroidApk({
        apkUrl: checkResult.apkUrl,
        sha256: checkResult.sha256,
        versionCode: checkResult.latestVersionCode,
        minAndroidSdk: checkResult.minAndroidSdk ?? 24,
      });
      if (res.ok && res.verifiedSha256) {
        setVerifiedSha(res.verifiedSha256);
        onStatusMessage?.('تم تحميل التحديث والتحقق من سلامته بنجاح.');
      } else {
        const msg = res.errorMessage ?? 'فشل التحقق من ملف التحديث.';
        setErrorMsg(msg);
        onStatusMessage?.(msg);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'تعذر تحميل ملف التحديث.';
      setErrorMsg(msg);
      onStatusMessage?.(msg);
    } finally {
      setDownloading(false);
    }
  };

  const handleInstall = async () => {
    setInstalling(true);
    setErrorMsg(null);
    try {
      const res = await installVerifiedAndroidApk();
      if (res.needsUnknownSourcesPermission) {
        setNeedsUnknownSources(true);
        setErrorMsg(
          res.errorMessage ??
            'فعّل إذن «تثبيت التطبيقات غير المعروفة» ثم اضغط تثبيت مجدداً.',
        );
      } else if (!res.ok) {
        setErrorMsg(res.errorMessage ?? 'تعذر فتح مثبّت التحديث.');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'تعذر بدء تثبيت التحديث.',
      );
    } finally {
      setInstalling(false);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="android-updates-title"
      data-setting-id="android-updates"
      data-testid="android-updates-card"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="android-updates-title" className="settings-group-title">
            تحديثات تطبيق أندرويد
          </h3>
          <p className="settings-group-desc">
            {isSelfUpdaterEnabled
              ? 'فحص وتحميل إصدارات GitHub الرسمية مع التحقق التلقائي ببصمة SHA-256 قبل التثبيت.'
              : 'تُدار تحديثات هذه النسخة تلقائياً عبر متجر Google Play.'}
          </p>
        </div>
        {capabilities && (
          <span className="count-chip nums">
            <bdi dir="ltr">v{capabilities.currentVersion}</bdi>
          </span>
        )}
      </div>

      <div className="settings-group-body px-4 py-3 flex flex-col gap-3">
        {!isSelfUpdaterEnabled ? (
          <p className="text-xs text-[var(--ink-secondary)] m-0">
            لا تحتاج لتحميل ملفات <bdi dir="ltr">APK</bdi> يدوياً على هذه
            النسخة — ستصلك التحديثات مباشرة عبر متجر{' '}
            <bdi dir="ltr">Google Play</bdi>.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-sm !min-h-[44px]"
                data-testid="android-check-update-btn"
                disabled={checking || downloading || installing}
                onClick={() => void handleCheck()}
              >
                {checking ? 'جاري الفحص...' : 'فحص التحديثات الآن'}
              </button>

              {checkResult?.updateAvailable && !verifiedSha && (
                <button
                  type="button"
                  className="btn btn-sm btn-live !min-h-[44px]"
                  data-testid="android-download-update-btn"
                  disabled={downloading}
                  onClick={() => void handleDownload()}
                >
                  {downloading
                    ? 'جاري التحميل والتحقق...'
                    : `تحميل الإصدار v${checkResult.latestVersion}`}
                </button>
              )}

              {verifiedSha && (
                <button
                  type="button"
                  className="btn btn-sm btn-live !min-h-[44px]"
                  data-testid="android-install-update-btn"
                  disabled={installing}
                  onClick={() => void handleInstall()}
                >
                  {installing ? 'جاري فتح المثبّت...' : 'تثبيت التحديث الآن'}
                </button>
              )}

              {needsUnknownSources && (
                <button
                  type="button"
                  className="btn btn-sm !min-h-[44px]"
                  onClick={() => void openAndroidUnknownSourcesSettings()}
                >
                  فتح إذن التثبيت
                </button>
              )}
            </div>

            {checkResult?.incompatibleSdk && (
              <p className="text-xs text-[var(--ink-warn)] m-0">
                يتوفر الإصدار{' '}
                <bdi dir="ltr">v{checkResult.latestVersion}</bdi> لكنه يتطلب
                نسخة أندرويد أحدث (<bdi dir="ltr">API {checkResult.minAndroidSdk}</bdi>
                ).
              </p>
            )}

            {verifiedSha && (
              <p className="text-xs text-[var(--ink-secondary)] m-0 break-all">
                تم التحقق من سلامة الملف (<bdi dir="ltr">SHA-256</bdi>):{' '}
                <bdi dir="ltr" className="nums">
                  {verifiedSha.slice(0, 16)}…
                </bdi>
              </p>
            )}

            {errorMsg && (
              <p className="text-xs text-[var(--status-missed-ink)] m-0" role="alert">
                {errorMsg}
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
}
