/**
 * Pluggable Native Google OAuth bridge for Tauri v2 (v2.3) and Capacitor Android (v2.4).
 * When no native shell bridge is registered, Native UI cleanly hides/disables browser-redirect
 * Google buttons instead of navigating the WebView to a dead relative `/api/auth/google/*` URL.
 */

export type NativeOAuthPurpose = 'login' | 'link' | 'reauth';

export interface NativeOAuthBridge {
  startGoogleOAuth: (params: {
    purpose: NativeOAuthPurpose;
    inviteCode?: string;
    currentPassword?: string;
  }) => Promise<{ ok: boolean; errorMessage?: string }>;
}

let registeredBridge: NativeOAuthBridge | null = null;

export function registerNativeOAuthBridge(
  bridge: NativeOAuthBridge | null,
): void {
  registeredBridge = bridge;
}

export function getNativeOAuthBridge(): NativeOAuthBridge | null {
  return registeredBridge;
}

export function hasNativeOAuthBridge(): boolean {
  return registeredBridge !== null;
}
