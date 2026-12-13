'use client';

import React, { useState } from 'react';
import { exportLocalEmergencyBackupFromIdb } from '../../db/emergency-export';
import { DEFAULT_DB_NAME, runReadOnlyTx } from '../../db/idb';
import { isNativeRuntime } from '../../runtime/platform';
import {
  getConfiguredServerOrigin,
  probeServerHealth,
  setConfiguredServerOrigin,
} from '../../runtime/server-config';
import { downloadJsonBlob } from '../../utils/download';

interface ServerSelectorCardProps {
  onBeforeServerSwitch?: () => Promise<void>;
  onServerOriginChanged?: (nextOrigin: string) => void;
}

async function countPendingLocalOutbox(): Promise<number> {
  try {
    return await runReadOnlyTx(
      ['outbox'],
      async (tx) => await tx.objectStore('outbox').count(),
      DEFAULT_DB_NAME,
    );
  } catch {
    return 0;
  }
}

export function ServerSelectorCard({
  onBeforeServerSwitch,
  onServerOriginChanged,
}: ServerSelectorCardProps) {
  const native = isNativeRuntime();
  const [currentOrigin, setCurrentOrigin] = useState<string>(() =>
    getConfiguredServerOrigin(),
  );
  const [editing, setEditing] = useState(false);
  const [draftOrigin, setDraftOrigin] = useState<string>(() =>
    getConfiguredServerOrigin(),
  );
  const [probing, setProbing] = useState(false);
  const [pendingSwitchConfirm, setPendingSwitchConfirm] = useState<{
    origin: string;
    appVersion: string | null;
    outboxCount: number;
  } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  if (!native) {
    return null;
  }

  const commitOriginChange = async (
    nextOrigin: string,
    appVersion: string | null,
  ) => {
    const isChanging = nextOrigin !== currentOrigin;
    if (isChanging && onBeforeServerSwitch) {
      await onBeforeServerSwitch();
    }
    const saved = await setConfiguredServerOrigin(nextOrigin);
    if (!saved.ok) {
      setFeedback({ text: saved.message, isError: true });
      return;
    }
    setCurrentOrigin(saved.origin);
    setDraftOrigin(saved.origin);
    setEditing(false);
    setPendingSwitchConfirm(null);
    setFeedback({
      text: appVersion
        ? `تم الاتصال بالخادم بنجاح (v${appVersion}).`
        : 'تم حفظ عنوان الخادم بنجاح.',
      isError: false,
    });
    onServerOriginChanged?.(saved.origin);
  };

  const handleSaveOrigin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (probing) return;
    setProbing(true);
    setFeedback(null);
    setPendingSwitchConfirm(null);
    try {
      const probe = await probeServerHealth(draftOrigin);
      if (!probe.ok) {
        setFeedback({
          text: probe.errorMessage ?? 'تعذر التحقق من الخادم.',
          isError: true,
        });
        return;
      }
      if (!probe.clientSupported) {
        setFeedback({
          text:
            probe.errorMessage ??
            'إصدار هذا التطبيق أقدم من الحد الأدنى الذي يتطلبه الخادم.',
          isError: true,
        });
        return;
      }

      if (probe.origin !== currentOrigin) {
        const outboxCount = await countPendingLocalOutbox();
        if (outboxCount > 0) {
          setPendingSwitchConfirm({
            origin: probe.origin,
            appVersion: probe.appVersion,
            outboxCount,
          });
          return;
        }
      }

      await commitOriginChange(probe.origin, probe.appVersion);
    } finally {
      setProbing(false);
    }
  };

  const handleEmergencyBackup = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const backup = await exportLocalEmergencyBackupFromIdb();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadJsonBlob(backup, `mohasba-pre-switch-backup-${stamp}.json`);
      setFeedback({
        text: 'تم حفظ نسخة احتياطية محلية بنجاح. يمكنك الآن متابعة تغيير الخادم بأمان.',
        isError: false,
      });
    } catch {
      setFeedback({
        text: 'تعذر تجهيز النسخة الاحتياطية المحلية.',
        isError: true,
      });
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <div
      className="panel auth-gate-wrap mb-3"
      data-testid="native-server-selector"
      aria-label="إعدادات الخادم"
    >
      <div className="p-3.5 flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0 flex-1">
            <span className="text-xs font-semibold text-[var(--ink-secondary)]">
              خادم المزامنة المتصل
            </span>
            <span className="text-sm font-medium break-all leading-snug">
              <bdi dir="ltr">{currentOrigin}</bdi>
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm min-h-[44px] shrink-0"
            data-testid="native-server-toggle-btn"
            onClick={() => {
              setEditing((prev) => !prev);
              setDraftOrigin(currentOrigin);
              setPendingSwitchConfirm(null);
              setFeedback(null);
            }}
          >
            {editing ? 'إلغاء' : 'تغيير الخادم'}
          </button>
        </div>

        {editing && (
          <form
            onSubmit={(e) => {
              void handleSaveOrigin(e);
            }}
            className="flex flex-col gap-2.5 pt-2.5 border-t border-[var(--border-hairline)]"
          >
            <label
              htmlFor="native-server-origin-input"
              className="text-xs text-[var(--ink-secondary)]"
            >
              عنوان الخادم (نطاق رئيسي فقط مثل{' '}
              <bdi dir="ltr">https://mohasba.example.com</bdi>)
            </label>
            <input
              id="native-server-origin-input"
              type="url"
              dir="ltr"
              className="input text-end min-h-[44px] w-full"
              value={draftOrigin}
              onChange={(e) => setDraftOrigin(e.target.value)}
              placeholder="https://mohasba.medolingo.me"
              required
              disabled={probing}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="btn btn-primary min-h-[44px]"
                disabled={probing}
                data-testid="native-server-save-btn"
              >
                {probing ? 'جاري فحص الخادم...' : 'فحص الاتصال والحفظ'}
              </button>
            </div>
          </form>
        )}

        {pendingSwitchConfirm && (
          <div
            role="alert"
            className="p-3 rounded-[var(--r-control)] flex flex-col gap-2 text-xs"
            style={{
              background: 'var(--percent-fill)',
              color: 'var(--percent-ink)',
              border: '1px solid var(--percent-border)',
            }}
          >
            <p className="m-0 font-medium">
              يوجد {pendingSwitchConfirm.outboxCount} تعديل محلي لم يُزامَن مع
              الخادم السابق بعد. يُنصح بتنزيل نسخة احتياطية قبل التبديل إلى{' '}
              <bdi dir="ltr">{pendingSwitchConfirm.origin}</bdi>.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={exportBusy}
                onClick={() => {
                  void handleEmergencyBackup();
                }}
              >
                {exportBusy ? 'جاري التصدير...' : 'تنزيل نسخة احتياطية أولاً'}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm min-h-[44px]"
                onClick={() => {
                  void commitOriginChange(
                    pendingSwitchConfirm.origin,
                    pendingSwitchConfirm.appVersion,
                  );
                }}
              >
                متابعة تغيير الخادم
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p
            role={feedback.isError ? 'alert' : 'status'}
            className="m-0 text-xs"
            style={{
              color: feedback.isError ? 'var(--missed-ink)' : 'var(--done-ink)',
            }}
          >
            {feedback.text}
          </p>
        )}
      </div>
    </div>
  );
}
