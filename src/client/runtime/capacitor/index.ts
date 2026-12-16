import { registerOriginSwitchCleanup } from '../server-config';
import { registerCapacitorBackButtonListener } from './capacitor-back-button';
import { registerCapacitorOAuthBridge } from './capacitor-oauth-bridge';
import { isCapacitorNativeRuntime } from './capacitor-plugins';
import { clearCapacitorWidgetState } from './capacitor-scheduler-bridge';
import { registerCapacitorTokenStorage } from './capacitor-token-storage';

let bootstrapped = false;

/**
 * Registers Capacitor Android runtime adapters (AndroidKeyStore Bearer storage,
 * Chrome Custom Tabs PKCE Google OAuth, LIFO hardware back-button stack, and
 * widget/scheduler origin-switch cleanup) synchronously before `MohasbaProvider`
 * mounts in `src/native-app/main.tsx`.
 */
export function bootstrapCapacitorRuntime(): void {
  if (bootstrapped || !isCapacitorNativeRuntime()) return;
  bootstrapped = true;
  registerCapacitorTokenStorage();
  registerCapacitorOAuthBridge();
  registerCapacitorBackButtonListener();
  registerOriginSwitchCleanup(() => clearCapacitorWidgetState());
}
