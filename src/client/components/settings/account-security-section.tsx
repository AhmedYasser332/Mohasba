'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetchJson } from '../../api/http-client';
import {
  getNativeOAuthBridge,
  hasNativeOAuthBridge,
} from '../../runtime/native-oauth-bridge';
import { isNativeRuntime } from '../../runtime/platform';
import {
  NativeOAuthWaitingBar,
  useNativeOAuthFlow,
} from '../auth/use-native-oauth-flow';
import { useMohasba } from '../../store/mohasba-provider';
import { downloadJsonBlob } from '../../utils/download';
import { DeleteAccountCard } from './account-security/delete-account-card';
import { ConnectedDevicesCard } from './account-security/connected-devices-card';
import { GoogleLinkCard } from './account-security/google-link-card';
import {
  readGoogleCallbackBanner,
  type FeedbackMessage,
} from './account-security/google-shared';
import { PasswordCard } from './account-security/password-card';
import { ProfileIdentityCard } from './account-security/profile-identity-card';
import { RecoveryCodesCard } from './account-security/recovery-codes-card';
import { SessionsCard } from './account-security/sessions-card';
import { SettingsAdvancedDrawer } from './settings-advanced-drawer';

interface AccountSecuritySectionProps {
  onStatusMessage?: (msg: string) => void;
}

export function AccountSecuritySection({
  onStatusMessage,
}: AccountSecuritySectionProps) {
  const { currentUser, isOnline, buildOfflineExport } = useMohasba();

  const [googleFeedback, setGoogleFeedback] =
    useState<FeedbackMessage | null>(() => readGoogleCallbackBanner());
  const notifiedMountBannerRef = useRef(false);

  const [sessionFeedback, setSessionFeedback] =
    useState<FeedbackMessage | null>(null);
  const [recoveryRemainingCount, setRecoveryRemainingCount] = useState<
    number | null
  >(null);
  const [googleReauthActive, setGoogleReauthActive] = useState(false);
  const [reauthBusy, setReauthBusy] = useState(false);
  const {
    oauthWaiting: nativeReauthWaiting,
    run: runNativeOAuth,
    cancel: cancelNativeOAuth,
  } = useNativeOAuthFlow();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (
        !url.searchParams.has('google_linked') &&
        !url.searchParams.has('google_reauth') &&
        !url.searchParams.has('google_error')
      ) {
        return;
      }
      url.searchParams.delete('google_linked');
      url.searchParams.delete('google_reauth');
      url.searchParams.delete('google_error');
      const nextSearch = url.searchParams.toString();
      const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // Ignore history errors
    }
  }, []);

  useEffect(() => {
    if (!notifiedMountBannerRef.current) {
      notifiedMountBannerRef.current = true;
      if (googleFeedback) {
        onStatusMessage?.(googleFeedback.text);
      }
    }
  }, [googleFeedback, onStatusMessage]);

  const currentUserId = currentUser?.id ?? null;

  useEffect(() => {
    if (!isOnline || !currentUserId) return;
    let cancelled = false;
    void apiFetchJson<{
      ok: true;
      remaining_count: number;
      google_reauth_active?: boolean;
    }>('/api/auth/recovery-codes', { method: 'GET' }).then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      setRecoveryRemainingCount(res.data.remaining_count);
      setGoogleReauthActive(Boolean(res.data.google_reauth_active));
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, isOnline]);

  const hasPassword = currentUser?.has_password !== false;
  const googleLinked = Boolean(currentUser?.google_linked);
  const needsGoogleReauth = !hasPassword && googleLinked && !googleReauthActive;
  const canSkipCurrentPassword =
    !hasPassword && googleLinked && googleReauthActive;

  const handleStartGoogleReauth = useCallback(async () => {
    if (!isOnline || reauthBusy) return;
    setReauthBusy(true);
    setGoogleFeedback(null);
    try {
      if (isNativeRuntime()) {
        const bridge = getNativeOAuthBridge();
        if (!bridge || !hasNativeOAuthBridge()) {
          setGoogleFeedback({
            text: 'تأكيد الهوية عبر Google من تطبيقات الأجهزة سيكون متاحاً في إصدار v2.3 — يمكنك إتمامه من المتصفح الآن.',
            isError: true,
          });
          setReauthBusy(false);
          return;
        }
        const nativeRes = await runNativeOAuth({ purpose: 'reauth' });
        if (!nativeRes || !nativeRes.ok) {
          setGoogleFeedback({
            text: nativeRes?.errorMessage ?? 'تعذر تأكيد الهوية عبر Google.',
            isError: true,
          });
        } else {
          setGoogleReauthActive(true);
          setGoogleFeedback({
            text: 'تم تأكيد هويتك عبر Google بنجاح — يمكنك الآن إكمال الإجراء.',
            isError: false,
          });
        }
        setReauthBusy(false);
        return;
      }
      const res = await apiFetchJson<{ authorize_url: string }>(
        '/api/auth/google/reauth-start',
        { method: 'POST' },
      );
      if (res.ok && res.data?.authorize_url) {
        window.location.assign(res.data.authorize_url);
        return;
      }
      setGoogleFeedback({
        text:
          (!res.ok ? res.errorMessage : undefined) ??
          'تعذر بدء تأكيد الهوية عبر Google.',
        isError: true,
      });
      setReauthBusy(false);
    } catch {
      setGoogleFeedback({
        text: 'تعذر الاتصال بالخادم لتأكيد الهوية عبر Google.',
        isError: true,
      });
      setReauthBusy(false);
    }
  }, [isOnline, reauthBusy, runNativeOAuth]);

  const handleGoogleReauthConsumed = useCallback(() => {
    setGoogleReauthActive(false);
  }, []);

  const handleEmergencyExport = useCallback(async () => {
    const data = await buildOfflineExport();
    downloadJsonBlob(
      data,
      `mohasba-emergency-${new Date().toISOString().slice(0, 10)}.json`,
    );
    setSessionFeedback({
      text: `تم تنزيل نسخة الطوارئ المحلية (${data.daily_logs.length} سجل / ${data.pending_outbox.length} معلق).`,
      isError: false,
    });
  }, [buildOfflineExport]);

  return (
    <div className="settings-sections-stack">
      <NativeOAuthWaitingBar
        waiting={nativeReauthWaiting}
        onCancel={cancelNativeOAuth}
      />
      <ProfileIdentityCard onStatusMessage={onStatusMessage} />

      <GoogleLinkCard
        hasPassword={hasPassword}
        googleLinked={googleLinked}
        googleFeedback={googleFeedback}
        setGoogleFeedback={setGoogleFeedback}
        onStatusMessage={onStatusMessage}
      />

      <PasswordCard
        hasPassword={hasPassword}
        needsGoogleReauth={needsGoogleReauth}
        canSkipCurrentPassword={canSkipCurrentPassword}
        reauthBusy={reauthBusy}
        onStartGoogleReauth={() => {
          void handleStartGoogleReauth();
        }}
        onGoogleReauthConsumed={handleGoogleReauthConsumed}
        onStatusMessage={onStatusMessage}
      />

      <SessionsCard
        sessionFeedback={sessionFeedback}
        setSessionFeedback={setSessionFeedback}
        onEmergencyExport={handleEmergencyExport}
        onGoogleReauthConsumed={handleGoogleReauthConsumed}
        onStatusMessage={onStatusMessage}
      />

      <ConnectedDevicesCard onStatusMessage={onStatusMessage} />

      <RecoveryCodesCard
        recoveryRemainingCount={recoveryRemainingCount}
        setRecoveryRemainingCount={setRecoveryRemainingCount}
        needsGoogleReauth={needsGoogleReauth}
        canSkipCurrentPassword={canSkipCurrentPassword}
        reauthBusy={reauthBusy}
        onStartGoogleReauth={() => {
          void handleStartGoogleReauth();
        }}
        onGoogleReauthConsumed={handleGoogleReauthConsumed}
      />

      <SettingsAdvancedDrawer
        id="account-danger"
        variant="danger"
        title="منطقة الخطر — حذف الحساب نهائياً"
        subtitle="إزالة الحساب وجميع بياناته من الخادم بشكل دائم لا يمكن التراجع عنه."
      >
        <DeleteAccountCard
          hasPassword={hasPassword}
          needsGoogleReauth={needsGoogleReauth}
          reauthBusy={reauthBusy}
          onStartGoogleReauth={() => {
            void handleStartGoogleReauth();
          }}
          onGoogleReauthConsumed={handleGoogleReauthConsumed}
          onEmergencyExport={handleEmergencyExport}
          onStatusMessage={onStatusMessage}
        />
      </SettingsAdvancedDrawer>
    </div>
  );
}
