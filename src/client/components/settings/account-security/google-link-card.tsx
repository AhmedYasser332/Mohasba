'use client';

import React, { useEffect, useState } from 'react';
import { apiFetch } from '../../../api/api-client';
import {
  getNativeOAuthBridge,
  hasNativeOAuthBridge,
} from '../../../runtime/native-oauth-bridge';
import { isNativeRuntime } from '../../../runtime/platform';
import { useMohasba } from '../../../store/mohasba-provider';
import {
  NativeOAuthWaitingBar,
  useNativeOAuthFlow,
} from '../../auth/use-native-oauth-flow';
import { GoogleGlyph, type FeedbackMessage } from './google-shared';

interface GoogleLinkCardProps {
  hasPassword: boolean;
  googleLinked: boolean;
  googleFeedback: FeedbackMessage | null;
  setGoogleFeedback: React.Dispatch<
    React.SetStateAction<FeedbackMessage | null>
  >;
  onStatusMessage?: (msg: string) => void;
}

export function GoogleLinkCard({
  hasPassword,
  googleLinked,
  googleFeedback,
  setGoogleFeedback,
  onStatusMessage,
}: GoogleLinkCardProps) {
  const {
    currentUser,
    isOnline,
    startGoogleLink,
    unlinkGoogle,
    refreshBootstrap,
  } = useMohasba();

  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [googleConfigLoaded, setGoogleConfigLoaded] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const nativeOAuth = useNativeOAuthFlow();
  const [confirmUnlinkGoogle, setConfirmUnlinkGoogle] = useState(false);
  const [unlinkPassword, setUnlinkPassword] = useState('');
  const [confirmLinkGoogle, setConfirmLinkGoogle] = useState(false);
  const [linkPassword, setLinkPassword] = useState('');

  useEffect(() => {
    if (!isOnline) {
      return;
    }
    const controller = new AbortController();
    apiFetch('/api/auth/config', {
      method: 'GET',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as { google_enabled?: boolean };
        setGoogleEnabled(Boolean(json.google_enabled));
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setGoogleConfigLoaded(true);
        }
      });

    return () => controller.abort();
  }, [isOnline]);

  const effectiveGoogleConfigLoaded = !isOnline || googleConfigLoaded;

  const handleStartGoogleLink = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!isOnline || googleBusy) return;
    if (!linkPassword) {
      setGoogleFeedback({
        text: 'أدخل كلمة المرور الحالية لتأكيد ربط حساب Google.',
        isError: true,
      });
      return;
    }
    setGoogleBusy(true);
    setGoogleFeedback(null);
    try {
      if (isNativeRuntime()) {
        const bridge = getNativeOAuthBridge();
        if (!bridge || !hasNativeOAuthBridge()) {
          setGoogleFeedback({
            text: 'ربط حساب Google من تطبيقات الأجهزة سيكون متاحاً في إصدار v2.3 — يمكنك إتمام الربط من المتصفح الآن.',
            isError: true,
          });
          setGoogleBusy(false);
          return;
        }
        const nativeRes = await nativeOAuth.run({
          purpose: 'link',
          currentPassword: linkPassword,
        });
        if (!nativeRes || !nativeRes.ok) {
          setGoogleFeedback({
            text: nativeRes?.errorMessage ?? 'تعذر ربط حساب Google.',
            isError: true,
          });
        } else {
          setLinkPassword('');
          setConfirmLinkGoogle(false);
          setGoogleFeedback({
            text: nativeRes.googleEmail
              ? `تم ربط حساب Google (${nativeRes.googleEmail}) بنجاح.`
              : 'تم ربط حساب Google بنجاح.',
            isError: false,
          });
          await refreshBootstrap({ full: false });
        }
        setGoogleBusy(false);
        return;
      }
      const res = await startGoogleLink(linkPassword);
      if (res.ok && res.data?.authorize_url) {
        setLinkPassword('');
        setConfirmLinkGoogle(false);
        window.location.assign(res.data.authorize_url);
        return;
      }
      if (res.errorCode === 'INVALID_CURRENT_PASSWORD') {
        setGoogleFeedback({
          text: 'كلمة المرور الحالية غير صحيحة.',
          isError: true,
        });
      } else if (res.errorCode === 'RATE_LIMITED') {
        setGoogleFeedback({
          text: res.retryAfterSec
            ? `محاولات متكررة — انتظر ${res.retryAfterSec} ثانية.`
            : 'محاولات متكررة — انتظر قليلاً قبل المحاولة مجدداً.',
          isError: true,
        });
      } else {
        setGoogleFeedback({
          text: res.errorMessage ?? 'تعذر بدء ربط حساب Google.',
          isError: true,
        });
      }
      setGoogleBusy(false);
    } catch {
      setGoogleFeedback({
        text: 'تعذر الاتصال بالخادم لبدء ربط حساب Google.',
        isError: true,
      });
      setGoogleBusy(false);
    }
  };

  const handleConfirmUnlinkGoogle = async () => {
    if (!isOnline || googleBusy || !hasPassword) return;
    if (!unlinkPassword) {
      setGoogleFeedback({
        text: 'أدخل كلمة المرور الحالية لتأكيد فك ربط Google.',
        isError: true,
      });
      return;
    }
    setGoogleBusy(true);
    setGoogleFeedback(null);
    try {
      const res = await unlinkGoogle(unlinkPassword);
      if (res.ok) {
        setConfirmUnlinkGoogle(false);
        setUnlinkPassword('');
        const msg = 'تم فك ربط حساب Google عن حسابك بنجاح.';
        setGoogleFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else if (res.errorCode === 'PASSWORD_REQUIRED_BEFORE_UNLINK') {
        setGoogleFeedback({
          text: 'ضع كلمة مرور لحسابك أولاً قبل فك ربط Google.',
          isError: true,
        });
      } else if (res.errorCode === 'INVALID_CURRENT_PASSWORD') {
        setGoogleFeedback({
          text: 'كلمة المرور الحالية غير صحيحة.',
          isError: true,
        });
      } else {
        setGoogleFeedback({
          text: res.errorMessage ?? 'تعذر فك ربط حساب Google.',
          isError: true,
        });
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      data-testid="settings-google-link-section"
      data-setting-id="account-google-link"
      aria-labelledby="account-google-group"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="account-google-group" className="settings-group-title">
            ربط حساب Google
          </h3>
          <p className="settings-group-desc">
            سجّل الدخول بنقرة واحدة عبر Google دون التأثير على بيانات جدولك أو
            حسابك الحالي.
          </p>
        </div>
        <div className="settings-group-actions">
          <span className={`rate-pill ${googleLinked ? 'good' : 'warn'}`}>
            {googleLinked ? 'مرتبط' : 'غير مرتبط'}
          </span>
        </div>
      </div>

      <div className="settings-group-body">
        <NativeOAuthWaitingBar
          waiting={nativeOAuth.oauthWaiting}
          onCancel={nativeOAuth.cancel}
        />
        {googleFeedback && (
          <div className="settings-row is-vertical">
            <div
              className={`status-note ${googleFeedback.isError ? 'is-error' : ''}`}
              data-testid="google-link-feedback"
              role="status"
            >
              {googleFeedback.text}
            </div>
          </div>
        )}

        {googleLinked ? (
          <div className="settings-row is-vertical">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="settings-row-info">
                <span className="settings-row-title flex items-center gap-2">
                  <GoogleGlyph />
                  <span>الحساب المرتبط</span>
                </span>
                <span className="settings-row-desc">
                  {currentUser?.google_email ? (
                    <bdi dir="ltr">{currentUser.google_email}</bdi>
                  ) : (
                    'حساب Google مرتبط بهذا الحساب.'
                  )}
                </span>
              </div>
              <div className="settings-row-control">
                {!confirmUnlinkGoogle && (
                  <button
                    type="button"
                    className="btn"
                    data-testid="google-unlink-btn"
                    disabled={!isOnline || googleBusy || !hasPassword}
                    onClick={() => setConfirmUnlinkGoogle(true)}
                  >
                    فك ربط Google
                  </button>
                )}
              </div>
            </div>

            {!hasPassword && (
              <div
                className="notice-bar"
                data-testid="google-unlink-password-hint"
                role="note"
              >
                <span>ضع كلمة مرور لحسابك أولاً قبل فك ربط Google</span>
              </div>
            )}

            {confirmUnlinkGoogle && hasPassword && (
              <div
                className="confirm-banner flex flex-col gap-2"
                role="alert"
              >
                <span>
                  هل تريد فك ربط حساب Google؟ أدخل كلمة مرورك الحالية للتأكيد.
                </span>
                <input
                  type="password"
                  className="field-input max-w-xs"
                  dir="ltr"
                  autoComplete="current-password"
                  placeholder="كلمة المرور الحالية"
                  value={unlinkPassword}
                  disabled={googleBusy}
                  onChange={(e) => setUnlinkPassword(e.target.value)}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-danger"
                    data-testid="google-unlink-confirm-btn"
                    disabled={!isOnline || googleBusy || !unlinkPassword}
                    onClick={() => {
                      void handleConfirmUnlinkGoogle();
                    }}
                  >
                    {googleBusy ? 'جاري فك الربط...' : 'تأكيد فك الربط'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={googleBusy}
                    onClick={() => {
                      setConfirmUnlinkGoogle(false);
                      setUnlinkPassword('');
                    }}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="settings-row is-vertical">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="settings-row-info">
                <span className="settings-row-title flex items-center gap-2">
                  <GoogleGlyph />
                  <span>تسجيل الدخول عبر Google</span>
                </span>
                <span className="settings-row-desc">
                  {isNativeRuntime() && !hasNativeOAuthBridge()
                    ? 'ربط حساب Google من تطبيقات الأجهزة سيكون متاحاً في إصدار v2.3 — يمكنك إتمام الربط من المتصفح الآن.'
                    : googleEnabled
                      ? 'اربط حسابك في Google لتسجيل الدخول السريع من أي جهاز.'
                      : effectiveGoogleConfigLoaded
                        ? 'ربط Google غير مفعّل في إعدادات الخادم حالياً.'
                        : 'جاري التحقق من إعدادات Google...'}
                </span>
              </div>
              <div className="settings-row-control">
                {googleEnabled &&
                  !(isNativeRuntime() && !hasNativeOAuthBridge()) &&
                  !confirmLinkGoogle && (
                    <button
                      type="button"
                      className="btn btn-live"
                      data-testid="google-link-start-btn"
                      disabled={!isOnline || googleBusy}
                      aria-busy={googleBusy}
                      onClick={() => {
                        setGoogleFeedback(null);
                        setConfirmLinkGoogle(true);
                      }}
                    >
                      <GoogleGlyph />
                      <span>ربط حساب Google</span>
                    </button>
                  )}
              </div>
            </div>

            {googleEnabled &&
              !(isNativeRuntime() && !hasNativeOAuthBridge()) &&
              confirmLinkGoogle && (
              <form
                className="confirm-banner flex flex-col gap-2"
                data-testid="google-link-confirm-form"
                onSubmit={(e) => {
                  void handleStartGoogleLink(e);
                }}
              >
                <span>
                  أدخل كلمة مرورك الحالية لتأكيد هويتك قبل التحويل لربط حساب
                  Google.
                </span>
                <input
                  type="password"
                  className="field-input max-w-xs"
                  dir="ltr"
                  autoComplete="current-password"
                  data-testid="google-link-password-input"
                  placeholder="كلمة المرور الحالية"
                  value={linkPassword}
                  disabled={googleBusy}
                  onChange={(e) => setLinkPassword(e.target.value)}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    className="btn btn-live"
                    data-testid="google-link-confirm-btn"
                    disabled={!isOnline || googleBusy || !linkPassword}
                    aria-busy={googleBusy}
                  >
                    <GoogleGlyph />
                    <span>
                      {googleBusy
                        ? 'جاري التحويل...'
                        : 'تأكيد والمتابعة إلى Google'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={googleBusy}
                    onClick={() => {
                      setConfirmLinkGoogle(false);
                      setLinkPassword('');
                      setGoogleFeedback(null);
                    }}
                  >
                    إلغاء
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
