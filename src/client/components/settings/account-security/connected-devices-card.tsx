'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { apiFetchJson } from '../../../api/api-client';
import { useMohasba } from '../../../store/mohasba-provider';
import { IconRefresh } from '../../icons';

interface ConnectedDeviceItem {
  id: string;
  device_label: string;
  platform: string;
  client_version: string | null;
  last_used_at: string;
  created_at: string;
  expires_at: string;
  is_current: boolean;
}

const PLATFORM_LABELS: Record<string, string> = {
  desktop_win: 'سطح المكتب · Windows',
  desktop_linux: 'سطح المكتب · Linux',
  desktop_mac: 'سطح المكتب · macOS',
  android: 'أندرويد',
  ios: 'iOS',
  web_native_dev: 'تطبيق محلي (تطوير)',
};

function formatDeviceLastSeen(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ms));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

export function ConnectedDevicesCard({
  onStatusMessage,
}: {
  onStatusMessage?: (msg: string) => void;
}) {
  const { isOnline, signOut, syncBadge } = useMohasba();
  const [devices, setDevices] = useState<ConnectedDeviceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmCurrentId, setConfirmCurrentId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const loadDevices = useCallback(async () => {
    if (!isOnline) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res = await apiFetchJson<{ devices?: ConnectedDeviceItem[] }>(
        '/api/auth/native/devices',
        { method: 'GET' },
      );
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? 'تعذر تحميل قائمة الأجهزة المتصلة.',
          isError: true,
        });
        return;
      }
      setDevices(Array.isArray(res.data.devices) ? res.data.devices : []);
    } finally {
      setLoading(false);
    }
  }, [isOnline]);

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    void (async () => {
      const res = await apiFetchJson<{ devices?: ConnectedDeviceItem[] }>(
        '/api/auth/native/devices',
        { method: 'GET' },
      );
      if (cancelled) return;
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? 'تعذر تحميل قائمة الأجهزة المتصلة.',
          isError: true,
        });
        return;
      }
      setDevices(Array.isArray(res.data.devices) ? res.data.devices : []);
    })();
    return () => {
      cancelled = true;
    };
  }, [isOnline]);

  const handleRevoke = async (device: ConnectedDeviceItem) => {
    if (!isOnline || revokingId) return;
    setRevokingId(device.id);
    setFeedback(null);
    try {
      const res = await apiFetchJson<{ ok: true }>(
        `/api/auth/native/devices/${encodeURIComponent(device.id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? 'تعذر فصل هذا الجهاز.',
          isError: true,
        });
        return;
      }
      if (device.is_current) {
        onStatusMessage?.('تم فصل هذا الجهاز وتسجيل الخروج بنجاح.');
        await signOut();
        return;
      }
      setDevices((prev) => prev.filter((d) => d.id !== device.id));
      const msg = `تم فصل الجهاز «${device.device_label}» بنجاح.`;
      setFeedback({ text: msg, isError: false });
      onStatusMessage?.(msg);
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="connected-devices-heading"
      data-testid="settings-connected-devices-section"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="connected-devices-heading" className="settings-group-title">
            الأجهزة والتطبيقات المتصلة
          </h3>
          <p className="settings-group-desc">
            إدارة جلسات تطبيقات سطح المكتب والهاتف المرتبطة بحسابك، مع إمكانية
            فصل أي جهاز فوراً.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm min-h-[44px] flex items-center gap-1.5"
          disabled={!isOnline || loading}
          onClick={() => {
            void loadDevices();
          }}
        >
          <IconRefresh size="sm" />
          <span>{loading ? 'تحديث...' : 'تحديث'}</span>
        </button>
      </div>

      <div className="settings-group-body">
        {feedback && (
          <p
            role="status"
            className="m-0 text-xs px-3 py-2 rounded-[var(--r-control)]"
            style={{
              background: feedback.isError
                ? 'var(--missed-fill)'
                : 'var(--done-fill)',
              color: feedback.isError ? 'var(--missed-ink)' : 'var(--done-ink)',
            }}
          >
            {feedback.text}
          </p>
        )}

        {devices.length === 0 ? (
          <div className="settings-row">
            <span className="settings-row-desc">
              {loading
                ? 'جاري تحميل الأجهزة المتصلة...'
                : 'لا توجد أجهزة تطبيقات متصلة حالياً (جلسات المتصفح تُدار من زر تسجيل الخروج من جميع الأجهزة أعلاه).'}
            </span>
          </div>
        ) : (
          devices.map((device) => (
            <div
              key={device.id}
              className="settings-row"
              data-testid={`connected-device-row-${device.id}`}
            >
              <div className="settings-row-info">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="settings-row-title">
                    <bdi>{device.device_label}</bdi>
                  </span>
                  {device.is_current && (
                    <span className="rate-pill good">الجهاز الحالي</span>
                  )}
                  {device.client_version && (
                    <span className="count-chip">
                      <bdi dir="ltr">v{device.client_version}</bdi>
                    </span>
                  )}
                </div>
                <span className="settings-row-desc">
                  {PLATFORM_LABELS[device.platform] ?? device.platform} · آخر
                  نشاط: {formatDeviceLastSeen(device.last_used_at)}
                </span>
              </div>
              <div className="settings-row-control">
                {device.is_current && confirmCurrentId === device.id ? (
                  <div className="flex flex-col items-end gap-1.5">
                    {syncBadge.activeCount > 0 && (
                      <span
                        className="text-xs px-2 py-1 rounded-[var(--r-control)]"
                        style={{
                          background: 'var(--percent-fill)',
                          color: 'var(--percent-ink)',
                        }}
                      >
                        يوجد {syncBadge.activeCount} تعديل لم يُزامَن بعد
                      </span>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        className="btn btn-sm btn-danger min-h-[44px]"
                        disabled={!isOnline || revokingId === device.id}
                        data-testid={`confirm-revoke-device-btn-${device.id}`}
                        onClick={() => {
                          setConfirmCurrentId(null);
                          void handleRevoke(device);
                        }}
                      >
                        {revokingId === device.id
                          ? 'جاري الفصل...'
                          : 'تأكيد فصل الجهاز الحالي'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm min-h-[44px]"
                        onClick={() => setConfirmCurrentId(null)}
                      >
                        تراجع
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm min-h-[44px]"
                    disabled={!isOnline || revokingId === device.id}
                    data-testid={`revoke-device-btn-${device.id}`}
                    onClick={() => {
                      if (device.is_current) {
                        setConfirmCurrentId(device.id);
                        return;
                      }
                      void handleRevoke(device);
                    }}
                  >
                    {revokingId === device.id ? 'جاري الفصل...' : 'فصل الجهاز'}
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
