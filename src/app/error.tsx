'use client';

import React, { useEffect, useState } from 'react';

const CHUNK_RELOAD_KEY = 'mohasba.chunk-error-reloaded';

function isChunkLoadError(err: Error | undefined): boolean {
  if (!err) return false;
  const msg = `${err.name} ${err.message}`;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
    msg,
  );
}

export default function RouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isChunkLoadError(error)) return;
    try {
      if (sessionStorage.getItem(CHUNK_RELOAD_KEY) !== '1') {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
        window.location.reload();
      }
    } catch {
      // ignore storage errors
    }
  }, [error]);

  const handleCopyReport = async () => {
    const report = JSON.stringify(
      {
        at: new Date().toISOString(),
        name: error?.name ?? 'Error',
        message: error?.message ?? 'Unknown error',
        digest: error?.digest ?? null,
        url: typeof window !== 'undefined' ? window.location.pathname : null,
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <main
      dir="rtl"
      lang="ar"
      className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
    >
      <div className="w-full max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-sm space-y-4">
        <h1 className="text-lg font-bold m-0">حدث خطأ غير متوقع في الصفحة</h1>
        <p className="text-sm text-[var(--ink-secondary)] m-0 leading-relaxed">
          بياناتك المحلية محفوظة بأمان. يمكنك إعادة المحاولة أو تحديث الصفحة
          للمتابعة.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => reset()}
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
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void handleCopyReport()}
          >
            {copied ? 'تم نسخ التقرير' : 'نسخ تقرير التشخيص'}
          </button>
        </div>
      </div>
    </main>
  );
}
