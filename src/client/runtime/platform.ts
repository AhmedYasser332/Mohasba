import { APP_VERSION } from '@/domain/changelog';

export type ClientRuntime = 'web' | 'tauri' | 'capacitor' | 'vite_native_dev';

export type NativeDevicePlatform =
  | 'desktop_win'
  | 'desktop_linux'
  | 'desktop_mac'
  | 'android'
  | 'ios'
  | 'web_native_dev';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
    };
    __MOHASBA_NATIVE_RUNTIME__?: boolean;
  }
}

export function detectClientRuntime(): ClientRuntime {
  if (typeof window === 'undefined') {
    return 'web';
  }
  if (
    typeof window.__TAURI_INTERNALS__ !== 'undefined' ||
    typeof window.__TAURI__ !== 'undefined'
  ) {
    return 'tauri';
  }
  if (
    typeof window.Capacitor?.isNativePlatform === 'function' &&
    window.Capacitor.isNativePlatform()
  ) {
    return 'capacitor';
  }
  const protocol = window.location?.protocol ?? '';
  if (protocol === 'tauri:' || protocol === 'capacitor:') {
    return protocol === 'tauri:' ? 'tauri' : 'capacitor';
  }
  if (window.__MOHASBA_NATIVE_RUNTIME__ === true) {
    return 'vite_native_dev';
  }
  return 'web';
}

export function isNativeRuntime(): boolean {
  return detectClientRuntime() !== 'web';
}

export function getClientPlatformTag(): NativeDevicePlatform {
  const runtime = detectClientRuntime();
  if (runtime === 'capacitor') {
    const capPlatform =
      typeof window !== 'undefined' &&
      typeof window.Capacitor?.getPlatform === 'function'
        ? window.Capacitor.getPlatform()
        : '';
    if (capPlatform === 'ios') return 'ios';
    return 'android';
  }
  if (runtime === 'tauri') {
    const ua =
      typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
    if (ua.includes('mac')) return 'desktop_mac';
    if (ua.includes('linux')) return 'desktop_linux';
    return 'desktop_win';
  }
  return 'web_native_dev';
}

export function getAppClientVersion(): string {
  return APP_VERSION;
}
