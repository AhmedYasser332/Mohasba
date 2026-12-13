import { APP_VERSION, compareSemver } from '@/domain';
import { isNativeRuntime } from './platform';
import { getConfiguredServerOrigin, probeServerHealth } from './server-config';

export interface UpdateCheckOutcome {
  message: string;
  isError: boolean;
  autoClear: boolean;
}

/**
 * Unified update checker across Web PWA (Service Worker `registration.update()`)
 * and Native shells (`probeServerHealth` comparing server `app_version` / `min_client_version`).
 */
export async function checkAppForUpdates(
  swUpdateAvailable: boolean,
): Promise<UpdateCheckOutcome> {
  if (isNativeRuntime()) {
    const probe = await probeServerHealth(getConfiguredServerOrigin());
    if (!probe.ok) {
      return {
        message: probe.errorMessage ?? 'تعذر التحقق من الخادم حالياً.',
        isError: true,
        autoClear: true,
      };
    }
    if (!probe.clientSupported) {
      return {
        message: `يلزم تحديث التطبيق إلى الإصدار v${probe.minClientVersion} أو أحدث.`,
        isError: true,
        autoClear: true,
      };
    }
    if (probe.appVersion && compareSemver(probe.appVersion, APP_VERSION) > 0) {
      return {
        message: `يتوفر إصدار أحدث من جدول المحاسبة (v${probe.appVersion}).`,
        isError: false,
        autoClear: true,
      };
    }
    return {
      message: 'تم التحقق — تطبيقك محدّث على آخر إصدار.',
      isError: false,
      autoClear: true,
    };
  }

  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return {
      message: 'أنت تستخدم أحدث إصدار متاح من التطبيق.',
      isError: false,
      autoClear: true,
    };
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) {
      return {
        message: 'أنت تستخدم أحدث إصدار متاح من التطبيق.',
        isError: false,
        autoClear: true,
      };
    }
    await reg.update();
    if (reg.waiting || swUpdateAvailable) {
      return {
        message: 'يتوفر تحديث جديد — اضغط «تحديث الآن» في أعلى الصفحة.',
        isError: false,
        autoClear: false,
      };
    }
    return {
      message: 'تم التحقق — تطبيقك محدّث على آخر إصدار.',
      isError: false,
      autoClear: true,
    };
  } catch {
    return {
      message: 'تعذر التحقق من التحديثات حالياً — حاول لاحقاً.',
      isError: true,
      autoClear: true,
    };
  }
}
