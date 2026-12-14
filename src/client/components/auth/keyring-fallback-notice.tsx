'use client';

import React, { useSyncExternalStore } from 'react';
import {
  getTauriKeyringStatus,
  subscribeTauriKeyringStatus,
} from '../../runtime/tauri/tauri-token-storage';

const SERVER_SNAPSHOT = false;

function getClientSnapshot(): boolean {
  return getTauriKeyringStatus().ramFallbackActive;
}

/**
 * Non-dismissible security notice shown on Tauri Desktop when no OS Keyring / Secret Service
 * daemon is available (e.g. headless Linux WM). Sessions remain strictly in process RAM.
 */
export function KeyringFallbackNotice() {
  const ramFallbackActive = useSyncExternalStore(
    subscribeTauriKeyringStatus,
    getClientSnapshot,
    () => SERVER_SNAPSHOT,
  );

  if (!ramFallbackActive) return null;

  return (
    <div
      role="status"
      data-testid="tauri-keyring-ram-notice"
      className="px-3 py-2.5 rounded-[var(--r-control)] border text-xs leading-relaxed mb-3"
      style={{
        background: 'var(--qadaa-fill)',
        color: 'var(--qadaa-ink)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      <strong>تنبيه أمان (خزينة النظام غير متوفرة):</strong> تعذر الوصول إلى
      خزينة كلمات المرور في نظام التشغيل (مثل GNOME Keyring أو KWallet). سيتم
      حفظ جلستك في الذاكرة المؤقتة فقط (RAM) دون تخزينها على القرص، وستحتاج
      لتسجيل الدخول مجدداً بعد إغلاق التطبيق.
    </div>
  );
}
