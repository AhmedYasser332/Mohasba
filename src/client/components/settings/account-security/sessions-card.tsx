'use client';

import React, { useState } from 'react';
import { AR_STRINGS } from '@/domain';
import { useMohasba } from '../../../store/mohasba-provider';
import { IconDownload, IconExpiredAlert, IconLogOut } from '../../icons';
import type { FeedbackMessage } from './google-shared';

interface SessionsCardProps {
  sessionFeedback: FeedbackMessage | null;
  setSessionFeedback: React.Dispatch<
    React.SetStateAction<FeedbackMessage | null>
  >;
  onEmergencyExport: () => Promise<void>;
  onGoogleReauthConsumed: () => void;
  onStatusMessage?: (msg: string) => void;
}

export function SessionsCard({
  sessionFeedback,
  setSessionFeedback,
  onEmergencyExport,
  onGoogleReauthConsumed,
  onStatusMessage,
}: SessionsCardProps) {
  const {
    isOnline,
    isIosA2hsPromptVisible,
    syncBadge,
    signOutAllDevices,
    signOut,
  } = useMohasba();

  const [signOutAllBusy, setSignOutAllBusy] = useState(false);
  const [confirmSignOutAll, setConfirmSignOutAll] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOutAllDevices = async () => {
    if (!isOnline || signOutAllBusy) return;
    setSignOutAllBusy(true);
    setSessionFeedback(null);
    try {
      const res = await signOutAllDevices();
      if (res.ok) {
        setConfirmSignOutAll(false);
        onGoogleReauthConsumed();
        const msg =
          'تم إنهاء جميع الجلسات على الأجهزة الأخرى بنجاح مع إبقاء هذا الجهاز مسجّلاً.';
        setSessionFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else {
        setSessionFeedback({
          text: res.errorMessage ?? 'تعذر إنهاء الجلسات على الأجهزة الأخرى.',
          isError: true,
        });
      }
    } finally {
      setSignOutAllBusy(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const res = await signOut();
      if (res.ok) {
        setConfirmSignOut(false);
        onStatusMessage?.('تم تسجيل الخروج بنجاح ومسح البيانات المحلية.');
      } else {
        onStatusMessage?.(res.errorMessage ?? 'تعذر تسجيل الخروج.');
      }
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="account-sessions-group"
      data-setting-id="account-sessions"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="account-sessions-group" className="settings-group-title">
            الجلسات وتسجيل الخروج
          </h3>
          <p className="settings-group-desc">
            إدارة الجلسات المفتوحة على أجهزتك الأخرى أو الخروج الآمن من هذا
            المتصفح.
          </p>
        </div>
      </div>

      <div className="settings-group-body">
        {sessionFeedback && (
          <div className="settings-row is-vertical">
            <div
              className={`status-note ${sessionFeedback.isError ? 'is-error' : ''}`}
              data-testid="account-session-feedback"
              role="status"
            >
              {sessionFeedback.text}
            </div>
          </div>
        )}

        <div className="settings-row is-vertical">
          {confirmSignOutAll ? (
            <div className="confirm-banner" role="alert">
              <span>
                سيتم إنهاء جميع الجلسات واشتراكات الإشعارات على الأجهزة الأخرى
                مع إبقاء هذا الجهاز فقط متصلاً. هل تريد المتابعة؟
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn btn-live"
                  data-testid="signout-all-devices-confirm-btn"
                  disabled={!isOnline || signOutAllBusy}
                  onClick={() => {
                    void handleSignOutAllDevices();
                  }}
                >
                  {signOutAllBusy
                    ? 'جاري الإنهاء...'
                    : 'تأكيد إنهاء الجلسات الأخرى'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={signOutAllBusy}
                  onClick={() => setConfirmSignOutAll(false)}
                >
                  إلغاء
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="settings-row-info">
                <span className="settings-row-title">
                  تسجيل الخروج من كل الأجهزة الأخرى
                </span>
                <span className="settings-row-desc">
                  يبطل جميع جلساتك واشتراكات الإشعارات على الأجهزة الأخرى ويبقي
                  هذا الجهاز فقط متصلاً.
                </span>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="btn"
                  data-testid="signout-all-devices-btn"
                  disabled={!isOnline || signOutAllBusy}
                  aria-busy={signOutAllBusy}
                  onClick={() => setConfirmSignOutAll(true)}
                >
                  <IconLogOut size="sm" />
                  <span>تسجيل الخروج من كل الأجهزة الأخرى</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {isIosA2hsPromptVisible && (
          <div className="settings-row is-vertical">
            <div className="confirm-banner" role="note">
              <strong>{AR_STRINGS.sync.iosAddToHomeTitle}</strong>
              <span>{AR_STRINGS.sync.iosAddToHomeBody}</span>
            </div>
          </div>
        )}

        {syncBadge.activeCount > 0 && (
          <div className="settings-row is-vertical">
            <div
              className="confirm-banner"
              data-testid="signout-unsynced-warning"
              role="alert"
            >
              <div className="flex items-center gap-2">
                <IconExpiredAlert size="sm" />
                <span>{AR_STRINGS.settings.signOutUnsyncedWarning}</span>
              </div>
              <div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void onEmergencyExport();
                  }}
                >
                  <IconDownload size="sm" />
                  <span>{AR_STRINGS.settings.exportEmergencyButton}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="settings-row is-vertical">
          {confirmSignOut ? (
            <div
              className="confirm-banner"
              data-testid="signout-confirm-banner"
              role="alert"
            >
              <span>
                هل تريد تأكيد تسجيل الخروج؟ سيتم إنهاء الجلسة ومسح البيانات
                المخزنة محلياً على هذا المتصفح.
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid="signout-confirm-btn"
                  disabled={signingOut}
                  onClick={() => {
                    void handleSignOut();
                  }}
                >
                  <IconLogOut size="sm" />
                  <span>
                    {signingOut
                      ? 'جاري تسجيل الخروج...'
                      : 'تأكيد تسجيل الخروج'}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={signingOut}
                  onClick={() => setConfirmSignOut(false)}
                >
                  إلغاء
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="settings-row-info">
                <span className="settings-row-title">
                  تسجيل الخروج من هذا الجهاز
                </span>
                <span className="settings-row-desc">
                  تسجيل الخروج يمسح البيانات المخزنة محلياً على هذا المتصفح بعد
                  إنهاء الجلسة.
                </span>
              </div>

              <button
                type="button"
                className="btn btn-danger"
                data-testid="signout-btn"
                disabled={signingOut}
                onClick={() => setConfirmSignOut(true)}
              >
                <IconLogOut size="sm" />
                <span>{AR_STRINGS.settings.signOutButton}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
