'use client';

import { Browser } from '@capacitor/browser';
import {
  getMohasbaPrintPlugin,
  isCapacitorAndroidRuntime,
  isCapacitorPluginAvailable,
} from './capacitor/capacitor-plugins';
import { detectClientRuntime } from './platform';

const MAX_EXTERNAL_URL_LEN = 2048;

export function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_EXTERNAL_URL_LEN) return false;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * Cross-platform external URL opener:
 * - Tauri Desktop: calls allowlisted Rust command `open_external_url` (OS default browser)
 * - Capacitor Android: uses `@capacitor/browser` Custom Tab / system handler
 * - Web: `window.open(..., '_blank', 'noopener,noreferrer')`
 */
export async function openExternalUrl(rawUrl: string): Promise<boolean> {
  if (!isSafeExternalUrl(rawUrl)) return false;
  const url = rawUrl.trim();
  const runtime = detectClientRuntime();

  if (runtime === 'tauri') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external_url', { url });
      return true;
    } catch {
      // Fallback below if dev shim lacks command
    }
  }

  if (runtime === 'capacitor') {
    if (url.toLowerCase().startsWith('mailto:')) {
      if (typeof window !== 'undefined') {
        window.location.href = url;
        return true;
      }
      return false;
    }
    try {
      await Browser.open({ url });
      return true;
    } catch {
      // Fallback below
    }
  }

  if (typeof window !== 'undefined') {
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    return Boolean(opened);
  }
  return false;
}

/**
 * Cross-platform print / Save-as-PDF trigger:
 * - Capacitor Android: native `PrintManager` via `MohasbaPrint.printCurrentWebView`
 * - Tauri Desktop: native `print_current_window` (fixes Linux WebKitGTK!) with `window.print()` fallback
 * - Web: `window.print()`
 */
export async function printReportWindow(
  jobName = 'Mohasba-Summary',
): Promise<boolean> {
  const runtime = detectClientRuntime();

  if (
    runtime === 'capacitor' &&
    isCapacitorAndroidRuntime() &&
    isCapacitorPluginAvailable('MohasbaPrint')
  ) {
    try {
      const res = await getMohasbaPrintPlugin().printCurrentWebView({
        jobName,
      });
      if (res?.ok) return true;
    } catch {
      // Fallback to WebView print
    }
  }

  if (runtime === 'tauri') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('print_current_window');
      return true;
    } catch {
      // Fallback to window.print
    }
  }

  if (typeof window !== 'undefined' && typeof window.print === 'function') {
    window.print();
    return true;
  }
  return false;
}

/**
 * Cross-platform text file export (`text/csv` or `application/json`):
 * - Capacitor Android: native `ExportFileProvider` share sheet via `MohasbaPrint.shareTextFile`
 * - Web / Tauri Desktop: standard UTF-8 Blob download
 */
export async function exportTextFileCrossPlatform(params: {
  filename: string;
  mimeType: 'text/csv' | 'application/json';
  content: string;
}): Promise<{ ok: boolean; via: 'native_share' | 'download' | 'failed' }> {
  const { filename, mimeType, content } = params;
  const runtime = detectClientRuntime();

  if (
    runtime === 'capacitor' &&
    isCapacitorAndroidRuntime() &&
    isCapacitorPluginAvailable('MohasbaPrint')
  ) {
    try {
      const res = await getMohasbaPrintPlugin().shareTextFile({
        filename,
        mimeType,
        content,
      });
      if (res?.ok) {
        return { ok: true, via: 'native_share' };
      }
    } catch {
      // Fallback to Blob download below
    }
  }

  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return { ok: false, via: 'failed' };
  }

  try {
    const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
    return { ok: true, via: 'download' };
  } catch {
    return { ok: false, via: 'failed' };
  }
}
