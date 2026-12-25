'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { apiFetch } from '../../../api/api-client';
import { openExternalUrl } from '../../../runtime/external-url';
import { isNativeRuntime } from '../../../runtime/platform';
import { useOptionalMohasba } from '../../../store/mohasba-provider';
import {
  getIosSafariSnapshot,
  getStandaloneSnapshot,
  subscribeDisplayMode,
  subscribeNoop,
  type BeforeInstallPromptEvent,
} from './general-options';

export function HelpInstallSupportCard({
  onInstallFeedback,
}: {
  onInstallFeedback: (text: string) => void;
}) {
  const [installPromptEvent, setInstallPromptEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [installedManually, setInstalledManually] = useState(false);
  const isStandaloneDisplay = useSyncExternalStore(
    subscribeDisplayMode,
    getStandaloneSnapshot,
    () => false,
  );
  const isStandalonePwa = isStandaloneDisplay || installedManually;
  const isIosSafari = useSyncExternalStore(
    subscribeNoop,
    getIosSafariSnapshot,
    () => false,
  );
  const [supportUrl, setSupportUrl] = useState<string | null>(null);
  const [configFeedbackEnabled, setConfigFeedbackEnabled] = useState(false);
  const mohasbaCtx = useOptionalMohasba();
  const feedbackEnabled = Boolean(
    mohasbaCtx?.feedbackEnabled || configFeedbackEnabled,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstalledManually(true);
      setInstallPromptEvent(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch('/api/auth/config')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: { support_url?: string | null; feedback_enabled?: boolean } | null,
        ) => {
          if (!active || !data) return;
          if (typeof data.support_url === 'string' && data.support_url.trim()) {
            setSupportUrl(data.support_url.trim());
          }
          if (typeof data.feedback_enabled === 'boolean') {
            setConfigFeedbackEnabled(data.feedback_enabled);
          }
        },
      )
      .catch(() => {
        // Optional support link; ignore offline/network errors
      });
    return () => {
      active = false;
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!installPromptEvent) return;
    try {
      await installPromptEvent.prompt();
      const choice = await installPromptEvent.userChoice;
      if (choice.outcome === 'accepted') {
        setInstalledManually(true);
        setInstallPromptEvent(null);
        onInstallFeedback('تم تثبيت جدول المحاسبة على جهازك.');
      }
    } catch {
      // User dismissed or browser blocked prompt
    }
  };

  return (
    <section className="settings-group" aria-labelledby="group-help-tutorial">
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="group-help-tutorial" className="settings-group-title">
            المساعدة والتثبيت
          </h3>
          <p className="settings-group-desc">
            الجولة التعريفية السريعة وتثبيت التطبيق على جهازك للعمل دون إنترنت.
          </p>
        </div>
      </div>

      <div className="settings-group-body">
        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-title">
              إعادة عرض الجولة التعريفية التفاعلية
            </span>
            <span className="settings-row-desc">
              تفتح الجولة التوجيهية من البداية لاستعراض المزايا الأساسية وطريقة التسجيل السريع.
            </span>
          </div>
          <div className="settings-row-control">
            <button
              type="button"
              className="btn"
              data-testid="replay-tutorial-btn"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('mohasba:start-tutorial'));
              }}
            >
              إعادة الجولة التعريفية
            </button>
          </div>
        </div>

        {!isNativeRuntime() && (
          <div
            className="settings-row"
            data-testid="pwa-install-card"
            data-setting-id="pref-pwa-install"
          >
            <div className="settings-row-info">
              <span className="settings-row-title">
                تثبيت التطبيق على الجهاز (<bdi dir="ltr">PWA</bdi>)
              </span>
              <span className="settings-row-desc">
                {isStandalonePwa
                  ? 'التطبيق مثبّت ويعمل في نافذة مستقلة مع دعم كامل دون إنترنت.'
                  : isIosSafari
                    ? 'على آيفون (Safari): 1. اضغط زر المشاركة (Share) أسفل الشاشة — 2. اختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).'
                    : installPromptEvent
                      ? 'ثبّت «جدول المحاسبة» على شاشتك الرئيسية لتسجيل أسرع وإشعارات أدق.'
                      : 'لتثبيت التطبيق افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».'}
              </span>
            </div>
            <div className="settings-row-control">
              {isStandalonePwa ? (
                <span className="rate-pill good">مثبّت على هذا الجهاز</span>
              ) : installPromptEvent ? (
                <button
                  type="button"
                  className="btn btn-live"
                  data-testid="pwa-install-btn"
                  onClick={() => {
                    void handleInstallPwa();
                  }}
                >
                  تثبيت التطبيق
                </button>
              ) : null}
            </div>
          </div>
        )}

        {(feedbackEnabled || supportUrl) && (
          <div className="settings-row" data-testid="support-report-card">
            <div className="settings-row-info">
              <span className="settings-row-title">إبلاغ عن مشكلة أو اقتراح</span>
              <span className="settings-row-desc">
                {feedbackEnabled
                  ? 'أرسل بلاغ عطل أو اقتراح ميزة مباشرة من داخل التطبيق للمطوّر.'
                  : 'يمكنك نسخ تقرير التشخيص التقني من قسم «النسخ الاحتياطي والسجلات» وإرساله عبر رابط الدعم.'}
              </span>
            </div>
            <div className="settings-row-control flex flex-wrap gap-2">
              {feedbackEnabled && (
                <button
                  type="button"
                  className="btn btn-live min-h-[44px]"
                  data-testid="settings-feedback-btn"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('mohasba:open-feedback'));
                  }}
                >
                  إرسال بلاغ أو اقتراح
                </button>
              )}
              {supportUrl && (
                <a
                  href={supportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={feedbackEnabled ? 'btn min-h-[44px]' : 'btn btn-live min-h-[44px]'}
                  data-testid="support-external-link"
                  onClick={(e) => {
                    e.preventDefault();
                    void openExternalUrl(supportUrl);
                  }}
                >
                  فتح رابط الدعم
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
