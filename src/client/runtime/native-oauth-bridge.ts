/**
 * Pluggable Native Google OAuth bridge for Tauri v2 (v2.3) and Capacitor Android (v2.4).
 * When no native shell bridge is registered, Native UI cleanly hides/disables browser-redirect
 * Google buttons instead of navigating the WebView to a dead relative `/api/auth/google/*` URL.
 */

import type { AuthUser } from '@/domain';

export type NativeOAuthPurpose = 'login' | 'link' | 'reauth';

export interface NativeOAuthResult {
  ok: boolean;
  errorMessage?: string;
  authenticatedUser?: AuthUser;
  pendingToken?: string;
  codeVerifier?: string;
  googleEmail?: string;
  googleName?: string | null;
}

export interface NativeOAuthBridge {
  startGoogleOAuth: (params: {
    purpose: NativeOAuthPurpose;
    inviteCode?: string;
    currentPassword?: string;
  }) => Promise<NativeOAuthResult>;
  cancelGoogleOAuth?: () => Promise<void>;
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
