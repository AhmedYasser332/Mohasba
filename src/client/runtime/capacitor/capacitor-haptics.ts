import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import {
  isCapacitorNativeRuntime,
  isCapacitorPluginAvailable,
} from './capacitor-plugins';

const HAPTICS_ENABLED_KEY = 'mohasba.android.haptics_enabled';

export type MohasbaHapticKind = 'light' | 'medium' | 'success' | 'warning';

export interface CapacitorHapticsDriver {
  impact: (style: ImpactStyle) => Promise<void>;
  notification: (type: NotificationType) => Promise<void>;
}

const defaultHapticsDriver: CapacitorHapticsDriver = {
  impact: (style) => Haptics.impact({ style }),
  notification: (type) => Haptics.notification({ type }),
};

let driverOverride: CapacitorHapticsDriver | null = null;

export function isCapacitorHapticsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(HAPTICS_ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setCapacitorHapticsEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HAPTICS_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export async function triggerCapacitorHaptic(
  kind: MohasbaHapticKind = 'light',
): Promise<boolean> {
  if (!isCapacitorNativeRuntime()) return false;
  if (!isCapacitorHapticsEnabled()) return false;
  if (!driverOverride && !isCapacitorPluginAvailable('Haptics')) return false;

  const driver = driverOverride ?? defaultHapticsDriver;
  try {
    if (kind === 'success') {
      await driver.notification(NotificationType.Success);
    } else if (kind === 'warning') {
      await driver.notification(NotificationType.Warning);
    } else if (kind === 'medium') {
      await driver.impact(ImpactStyle.Medium);
    } else {
      await driver.impact(ImpactStyle.Light);
    }
    return true;
  } catch {
    return false;
  }
}

export function setCapacitorHapticsDriverForTests(
  driver: CapacitorHapticsDriver | null,
): void {
  driverOverride = driver;
}
