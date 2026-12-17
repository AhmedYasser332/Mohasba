import { APP_VERSION, compareSemver } from '@/domain';
import {
  emitAndroidUpdateResult,
  emitServerVersionDetected,
  getLatestDetectedServerVersion,
} from './client-update-bus';
import { isNativeRuntime } from './platform';
import { getConfiguredServerOrigin, probeServerHealth } from './server-config';
import { isTauriDesktopRuntime } from './tauri/tauri-invoke';
import {
  checkDesktopUpdatesNow,
  formatTauriError,
} from './tauri/tauri-updater';
import { isCapacitorAndroidRuntime } from './capacitor/capacitor-plugins';
import {
  checkAndroidApkUpdate,
  getAndroidUpdaterCapabilities,
} from './capacitor/capacitor-updater';

export interface UpdateCheckOutcome {
  message: string;
  isError: boolean;
  autoClear: boolean;
}

export interface CheckAppForUpdatesOptions {
  swUpdateAvailable: boolean;
  serverVersion?: string | null;
}

export type WebPwaUpdateApplyResult =
  | 'reloading'
  | 'downloading'
  | 'up_to_date';

const SW_INSTALL_WAIT_MS = 4000;

function resolveServerAheadVersion(
  explicitServerVersion?: string | null,
): string | null {
  const candidate =
    explicitServerVersion ?? getLatestDetectedServerVersion() ?? null;
  if (!candidate) return null;
  return compareSemver(candidate, APP_VERSION) > 0 ? candidate : null;
}

function triggerWaitingWorkerReload(waiting: ServiceWorker): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  let reloading = false;
  navigator.serviceWorker?.addEventListener(
    'controllerchange',
    () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    },
    { once: true },
  );
  waiting.postMessage({ type: 'SKIP_WAITING' });
}

/**
 * Safe Web PWA update activator (`[QF-018]`):
 * - Never triggers a blind `location.reload()` while an active SW controls stale cache.
 * - Attaches `controllerchange` (`{ once: true }` + `reloading` guard) BEFORE `SKIP_WAITING`.
 * - If a new worker is `installing` past 4s on slow networks, binds a `statechange` completion
 *   listener and returns `'downloading'` so the UI can show a calm non-error status.
 */
export async function applyWebPwaUpdate(
  registration?: ServiceWorkerRegistration | null,
): Promise<WebPwaUpdateApplyResult> {
  if (typeof window === 'undefined') return 'up_to_date';
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !navigator.serviceWorker.controller
  ) {
    window.location.reload();
    return 'reloading';
  }

  const reg =
    registration ?? (await navigator.serviceWorker.getRegistration().catch(() => undefined));
  if (!reg) {
    window.location.reload();
    return 'reloading';
  }

  if (reg.waiting) {
    triggerWaitingWorkerReload(reg.waiting);
    return 'reloading';
  }

  try {
    await reg.update();
  } catch {
    // Continue checking existing installing/waiting worker
  }

  if (reg.waiting) {
    triggerWaitingWorkerReload(reg.waiting);
    return 'reloading';
  }

  const installing = reg.installing;
  if (!installing) {
    return 'up_to_date';
  }

  return new Promise<WebPwaUpdateApplyResult>((resolve) => {
    let settled = false;
    const activateIfInstalled = () => {
      if (installing.state === 'installed' && reg.waiting) {
        triggerWaitingWorkerReload(reg.waiting);
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve('reloading');
        }
      } else if (installing.state === 'redundant' && !settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve('up_to_date');
      }
    };

    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        // Keep the statechange listener attached so activation completes once precaching finishes
        resolve('downloading');
      }
    }, SW_INSTALL_WAIT_MS);

    installing.addEventListener('statechange', activateIfInstalled);
    activateIfInstalled();
  });
}

/**
 * Unified, platform-truthful update checker across Tauri v2 Desktop, Capacitor 8 Android,
 * and Web PWA (`[QF-018]`).
 */
export async function checkAppForUpdates(
  optionsOrSwAvailable: boolean | CheckAppForUpdatesOptions,
): Promise<UpdateCheckOutcome> {
  const opts: CheckAppForUpdatesOptions =
    typeof optionsOrSwAvailable === 'boolean'
      ? { swUpdateAvailable: optionsOrSwAvailable }
      : optionsOrSwAvailable;

  let serverAhead = resolveServerAheadVersion(opts.serverVersion);

  // 1. Tauri v2 Desktop — real signed updater check
  if (isTauriDesktopRuntime()) {
    try {
      const st = await checkDesktopUpdatesNow(true);
      if (
        st.state === 'available' ||
        st.state === 'downloading' ||
        st.state === 'ready'
      ) {
        const verLabel = st.version ? ` (v${st.version})` : '';
        return {
          message:
            st.state === 'ready'
              ? `التحديث${verLabel} جاهز للتثبيت — اضغط «تثبيت وإعادة التشغيل» في الشريط العلوي.`
              : `يتوفر تحديث جديد لتطبيق سطح المكتب${verLabel} — يمكنك تنزيله وتثبيته من الشريط العلوي.`,
          isError: false,
          autoClear: false,
        };
      }
      if (st.state === 'unsupported_package') {
        return {
          message:
            'التحديث التلقائي غير مُفعّل في هذه الحزمة — راجع صفحة الإصدارات على GitHub.',
          isError: false,
          autoClear: true,
        };
      }
      if (st.state === 'error') {
        return {
          message: st.error ?? 'تعذر فحص تحديثات سطح المكتب حالياً.',
          isError: true,
          autoClear: true,
        };
      }
      if (!serverAhead) {
        const probe = await probeServerHealth(getConfiguredServerOrigin());
        if (probe.ok && probe.appVersion) {
          emitServerVersionDetected(probe.appVersion);
          serverAhead = resolveServerAheadVersion(probe.appVersion);
        }
      }
      if (serverAhead) {
        return {
          message: `الإصدار المثبّت حالياً v${APP_VERSION} — تم تحديث الخادم إلى v${serverAhead} وجارٍ تجهيز حزمة سطح المكتب، يُرجى إعادة الفحص بعد دقائق.`,
          isError: false,
          autoClear: false,
        };
      }
      return {
        message: `تم التحقق — تطبيق سطح المكتب محدّث على آخر إصدار (v${APP_VERSION}).`,
        isError: false,
        autoClear: true,
      };
    } catch (err) {
      return {
        message: formatTauriError(err, 'تعذر فحص تحديثات سطح المكتب حالياً.'),
        isError: true,
        autoClear: true,
      };
    }
  }

  // 2. Capacitor 8 Android — real native APK updater check (github) or Play guidance (play)
  if (isCapacitorAndroidRuntime()) {
    try {
      const caps = await getAndroidUpdaterCapabilities();
      if (!caps?.enabled) {
        return {
          message: serverAhead
            ? `الإصدار المثبّت حالياً v${APP_VERSION} — يتوفر إصدار أحدث على الخادم (v${serverAhead})؛ يُرجى التحديث عبر متجر Google Play.`
            : `أنت تستخدم أحدث إصدار من متجر Google Play (v${APP_VERSION}).`,
          isError: false,
          autoClear: true,
        };
      }
      const res = await checkAndroidApkUpdate();
      emitAndroidUpdateResult(res);
      if (res?.updateAvailable) {
        return {
          message: `يتوفر تحديث جديد لتطبيق أندرويد (v${res.latestVersion ?? ''}) — يمكنك تنزيله وتثبيته من قسم «تطبيق أندرويد» في الإعدادات.`,
          isError: false,
          autoClear: false,
        };
      }
      if (!serverAhead) {
        const probe = await probeServerHealth(getConfiguredServerOrigin());
        if (probe.ok && probe.appVersion) {
          emitServerVersionDetected(probe.appVersion);
          serverAhead = resolveServerAheadVersion(probe.appVersion);
        }
      }
      if (serverAhead) {
        return {
          message: `الإصدار المثبّت حالياً v${APP_VERSION} — تم تحديث الخادم إلى v${serverAhead} وجارٍ تجهيز حزمة أندرويد، يُرجى إعادة الفحص بعد دقائق.`,
          isError: false,
          autoClear: false,
        };
      }
      return {
        message: `تم التحقق — تطبيق أندرويد محدّث على آخر إصدار (v${APP_VERSION}).`,
        isError: false,
        autoClear: true,
      };
    } catch (err) {
      return {
        message:
          err instanceof Error
            ? err.message
            : 'تعذر فحص تحديثات أندرويد حالياً.',
        isError: true,
        autoClear: true,
      };
    }
  }

  // 3. Vite Native Dev fallback
  if (isNativeRuntime()) {
    const probe = await probeServerHealth(getConfiguredServerOrigin());
    if (!probe.ok) {
      return {
        message: probe.errorMessage ?? 'تعذر التحقق من الخادم حالياً.',
        isError: true,
        autoClear: true,
      };
    }
    if (probe.appVersion) {
      emitServerVersionDetected(probe.appVersion);
      serverAhead = resolveServerAheadVersion(probe.appVersion);
    }
    if (!probe.clientSupported) {
      return {
        message: `يلزم تحديث التطبيق إلى الإصدار v${probe.minClientVersion} أو أحدث.`,
        isError: true,
        autoClear: true,
      };
    }
    if (serverAhead) {
      return {
        message: `الإصدار الحالي v${APP_VERSION} — يتوفر إصدار أحدث على الخادم (v${serverAhead}).`,
        isError: false,
        autoClear: true,
      };
    }
    return {
      message: `تم التحقق — تطبيقك محدّث على آخر إصدار (v${APP_VERSION}).`,
      isError: false,
      autoClear: true,
    };
  }

  // 4. Web PWA — Service Worker update check + server health comparison
  try {
    const reg =
      typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        ? await navigator.serviceWorker.getRegistration()
        : undefined;
    if (reg) {
      await reg.update();
    }
    if (reg?.waiting || opts.swUpdateAvailable) {
      return {
        message: 'يتوفر تحديث جديد — اضغط «تحديث الآن» في أعلى الصفحة.',
        isError: false,
        autoClear: false,
      };
    }

    if (!serverAhead) {
      const probe = await probeServerHealth('');
      if (probe.ok && probe.appVersion) {
        emitServerVersionDetected(probe.appVersion);
        serverAhead = resolveServerAheadVersion(probe.appVersion);
      }
    }

    if (serverAhead) {
      if (reg?.installing) {
        return {
          message: `جارٍ تحميل ملفات التحديث الجديد (v${serverAhead}) في الخلفية...`,
          isError: false,
          autoClear: true,
        };
      }
      if (
        typeof navigator === 'undefined' ||
        !('serviceWorker' in navigator) ||
        !navigator.serviceWorker.controller
      ) {
        return {
          message: `يتوفر تحديث جديد (v${serverAhead}) — اضغط «تحديث الآن» في أعلى الصفحة.`,
          isError: false,
          autoClear: false,
        };
      }
      return {
        message: `تم رصد إصدار جديد على الخادم (v${serverAhead}) — جارٍ تجهيز نسخة المتصفح، أعد الفحص بعد لحظات.`,
        isError: false,
        autoClear: true,
      };
    }

    return {
      message: `تم التحقق — تطبيقك محدّث على آخر إصدار (v${APP_VERSION}).`,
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
