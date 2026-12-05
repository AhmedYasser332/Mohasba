'use client';

import React, { useState } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopyReport = async () => {
    const report = JSON.stringify(
      {
        at: new Date().toISOString(),
        scope: 'global',
        name: error?.name ?? 'Error',
        message: error?.message ?? 'Unknown error',
        digest: error?.digest ?? null,
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <html lang="ar" dir="rtl">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '1rem',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          background: '#f7f8f7',
          color: '#172026',
        }}
      >
        <main
          style={{
            width: '100%',
            maxWidth: '420px',
            background: '#ffffff',
            border: '1px solid #d9e0e3',
            borderRadius: '12px',
            padding: '1.5rem',
          }}
        >
          <h1 style={{ margin: '0 0 0.5rem', fontSize: '1.125rem' }}>
            تعذر عرض جدول المحاسبة
          </h1>
          <p
            style={{
              margin: '0 0 1rem',
              fontSize: '0.9rem',
              lineHeight: 1.6,
              color: '#4a5560',
            }}
          >
            حدث خطأ عام أثناء تحميل التطبيق. بياناتك المحلية لم تُمس؛ جرّب تحديث
            الصفحة.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: '0.5rem 1rem',
                borderRadius: '8px',
                border: 'none',
                background: '#0F5257',
                color: '#ffffff',
                cursor: 'pointer',
              }}
            >
              إعادة المحاولة
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                padding: '0.5rem 1rem',
                borderRadius: '8px',
                border: '1px solid #c5cfd4',
                background: '#ffffff',
                color: '#172026',
                cursor: 'pointer',
              }}
            >
              تحديث الصفحة
            </button>
            <button
              type="button"
              onClick={() => void handleCopyReport()}
              style={{
                padding: '0.5rem 1rem',
                borderRadius: '8px',
                border: '1px solid transparent',
                background: 'transparent',
                color: '#0F5257',
                cursor: 'pointer',
              }}
            >
              {copied ? 'تم نسخ التقرير' : 'نسخ تقرير التشخيص'}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
