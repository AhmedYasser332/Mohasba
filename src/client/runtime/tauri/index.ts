import { registerOriginSwitchCleanup } from '../server-config';
import { isTauriDesktopRuntime } from './tauri-invoke';
import { registerTauriOAuthBridge } from './tauri-oauth-bridge';
import { clearDesktopSchedulerState } from './tauri-scheduler-bridge';
import { registerTauriTokenStorage } from './tauri-token-storage';

let bootstrapped = false;

/**
 * Registers Tauri v2 Desktop runtime adapters (OS Keyring Bearer storage + loopback
 * PKCE Google OAuth + scheduler origin-switch cleanup) synchronously before `MohasbaProvider`
 * mounts in `src/native-app/main.tsx`.
 */
export function bootstrapTauriRuntime(): void {
  if (bootstrapped || !isTauriDesktopRuntime()) return;
  bootstrapped = true;
  registerTauriTokenStorage();
  registerTauriOAuthBridge();
  registerOriginSwitchCleanup(() => clearDesktopSchedulerState());
}
