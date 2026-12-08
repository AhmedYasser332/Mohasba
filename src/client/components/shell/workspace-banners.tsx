'use client';

import React from 'react';
import { AR_STRINGS } from '@/domain';
import type { AuthStatus } from '../../store/mohasba-provider';
import { IconX } from '../icons';
import { Tooltip } from '../tooltip';

interface WorkspaceBannersProps {
  swUpdateAvailable: boolean;
  onApplySwUpdate: () => void;
  showIosNotice: boolean;
  onDismissIosNotice: () => void;
  schemaSyncNotice: { text: string; isError: boolean } | null;
  onDismissSchemaSyncNotice: () => void;
  shellMessage: string | null;
  signedOutNotice: boolean;
  onDismissShellMessage: () => void;
  authStatus: AuthStatus;
  hydrated: boolean;
  hasSettings: boolean;
  isOnline: boolean;
  storageErrorMessage: string | null;
  onRetryBoot: () => void;
  onRefreshBootstrap: () => void;
}

export function WorkspaceBanners({
  swUpdateAvailable,
  onApplySwUpdate,
  showIosNotice,
  onDismissIosNotice,
  schemaSyncNotice,
  onDismissSchemaSyncNotice,
  shellMessage,
  signedOutNotice,
  onDismissShellMessage,
  authStatus,
  hydrated,
  hasSettings,
  isOnline,
  storageErrorMessage,
  onRetryBoot,
  onRefreshBootstrap,
}: WorkspaceBannersProps) {
  return (
    <>
      {swUpdateAvailable && (
        <div className="notice-bar" role="status">
          <span>{AR_STRINGS.app.updateAvailable}</span>
          <button
            type="button"
            className="btn btn-live"
            onClick={onApplySwUpdate}
          >
            تحديث الآن
          </button>
        </div>
      )}

      {showIosNotice && (
        <div className="notice-bar" role="note">
          <div className="flex flex-col gap-1">
            <strong>{AR_STRINGS.sync.iosAddToHomeTitle}</strong>
            <span className="panel-meta">
              {AR_STRINGS.sync.iosAddToHomeBody}
            </span>
          </div>
          <button type="button" className="btn" onClick={onDismissIosNotice}>
            إخفاء
          </button>
        </div>
      )}

      {schemaSyncNotice && (
        <div
          className={`notice-bar ${schemaSyncNotice.isError ? 'notice-bar-error' : ''}`}
          data-testid="schema-sync-notice"
          role={schemaSyncNotice.isError ? 'alert' : 'status'}
        >
          <span>{schemaSyncNotice.text}</span>
          <Tooltip content="إغلاق التنبيه" description="إخفاء إشعار المزامنة">
            <button
              type="button"
              className="btn btn-icon notice-dismiss-btn"
              aria-label="إغلاق التنبيه"
              onClick={onDismissSchemaSyncNotice}
            >
              <IconX size="sm" />
            </button>
          </Tooltip>
        </div>
      )}

      {shellMessage && (
        <div className="notice-bar" data-testid="status-message" role="status">
          <span>
            {shellMessage}
            {signedOutNotice && <span className="sr-only"> signed_out</span>}
          </span>
          <Tooltip
            content="إغلاق التنبيه"
            description="إخفاء رسالة الحالة الحالية"
            shortcut="Esc"
          >
            <button
              type="button"
              className="btn btn-icon notice-dismiss-btn"
              aria-label="إغلاق التنبيه"
              onClick={onDismissShellMessage}
            >
              <IconX size="sm" />
            </button>
          </Tooltip>
        </div>
      )}

      {authStatus === 'storage_error' && (
        <section className="panel auth-gate-wrap" role="alert">
          <div className="panel-header">
            <h2 className="panel-title">تعذر فتح التخزين المحلي في المتصفح</h2>
          </div>
          <div className="p-4 flex flex-col gap-3 text-sm">
            <p className="m-0 text-[var(--ink-secondary)] leading-relaxed">
              يحتاج جدول المحاسبة إلى IndexedDB للعمل بدون إنترنت. قد يحدث هذا
              في وضع التصفح الخاص (Incognito) أو عند امتلاء مساحة التخزين.
            </p>
            {storageErrorMessage && (
              <p className="m-0 text-xs text-[var(--ink-muted)]" dir="ltr">
                {storageErrorMessage}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-primary"
                onClick={onRetryBoot}
              >
                إعادة المحاولة
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => window.location.reload()}
              >
                تحديث الصفحة
              </button>
            </div>
          </div>
        </section>
      )}

      {authStatus === 'setup_incomplete' && (
        <section className="panel auth-gate-wrap">
          <div className="panel-header">
            <h2 className="panel-title">إعداد الخادم غير مكتمل</h2>
          </div>
          <div className="p-4 flex flex-col gap-3 text-sm">
            <p className="m-0">{AR_STRINGS.errors.setupIncomplete}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onRefreshBootstrap}
            >
              إعادة الفحص
            </button>
          </div>
        </section>
      )}

      {authStatus === 'checking' && !hydrated && (
        <section className="panel">
          <div className="empty-state">
            <span>جاري تهيئة جدول المحاسبة...</span>
          </div>
        </section>
      )}

      {authStatus === 'unlocked' && !hasSettings && hydrated && (
        <section className="panel">
          <div className="empty-state">
            <span>
              {isOnline
                ? 'جاري تحميل بيانات الجدول...'
                : 'أنت غير متصل بالإنترنت ولا توجد بيانات محفوظة محلياً بعد.'}
            </span>
          </div>
        </section>
      )}
    </>
  );
}
