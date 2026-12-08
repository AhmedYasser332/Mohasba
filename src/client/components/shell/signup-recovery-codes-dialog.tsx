'use client';

import React, { useState } from 'react';
import { AppDialog } from '../app-dialog';

interface SignupRecoveryCodesDialogProps {
  pendingRecoveryCodes: readonly string[] | null;
  username: string | null | undefined;
  onDismiss: () => void;
}

export function SignupRecoveryCodesDialog({
  pendingRecoveryCodes,
  username,
  onDismiss,
}: SignupRecoveryCodesDialogProps) {
  const [recoveryCodesCopied, setRecoveryCodesCopied] = useState(false);

  return (
    <AppDialog
      open={Boolean(pendingRecoveryCodes && pendingRecoveryCodes.length > 0)}
      onRequestClose={() => {}}
      canDismiss={false}
      className="app-dialog"
      aria-labelledby="signup-recovery-codes-title"
      data-testid="signup-recovery-codes-dialog"
    >
      <div className="dialog-head">
        <h2 className="dialog-title" id="signup-recovery-codes-title">
          احفظ أكواد استرداد حسابك الآن
        </h2>
      </div>
      <div className="dialog-body dialog-body-scroll">
        <p className="m-0">
          هذه الأكواد الثمانية تُعرض <strong>مرة واحدة فقط</strong> وتُستخدم
          لاسترداد حسابك إذا نسيت كلمة المرور (بدون الحاجة لبريد إلكتروني).
        </p>
        <div
          dir="ltr"
          className="grid grid-cols-2 gap-2 p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] font-mono text-sm text-center nums"
          data-testid="signup-recovery-codes-list"
        >
          {(pendingRecoveryCodes ?? []).map((code) => (
            <span key={code}>{code}</span>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="btn"
            data-testid="signup-recovery-codes-copy-btn"
            onClick={() => {
              if (!pendingRecoveryCodes) return;
              void navigator.clipboard
                ?.writeText(pendingRecoveryCodes.join('\n'))
                .then(() => {
                  setRecoveryCodesCopied(true);
                  setTimeout(() => setRecoveryCodesCopied(false), 2500);
                })
                .catch(() => {});
            }}
          >
            {recoveryCodesCopied ? 'تم النسخ ✓' : 'نسخ جميع الأكواد'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (!pendingRecoveryCodes) return;
              const blob = new Blob(
                [
                  `Mohasba Tracker Recovery Codes (@${username ?? ''})\n` +
                    `Keep these single-use codes in a safe place:\n\n` +
                    pendingRecoveryCodes.join('\n') +
                    '\n',
                ],
                { type: 'text/plain;charset=utf-8' },
              );
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `mohasba-recovery-codes-${username ?? 'account'}.txt`;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            تنزيل ملف نصي (.txt)
          </button>
        </div>
      </div>
      <div className="dialog-foot">
        <button
          type="button"
          className="btn btn-live"
          data-testid="signup-recovery-codes-done-btn"
          onClick={() => {
            setRecoveryCodesCopied(false);
            onDismiss();
          }}
        >
          حفظت الأكواد — المتابعة للتطبيق
        </button>
      </div>
    </AppDialog>
  );
}
