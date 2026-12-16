import {
  getMohasbaAppUpdaterPlugin,
  isCapacitorNativeRuntime,
  type NativeAndroidUpdateCheckResult,
  type NativeAndroidUpdateDownloadResult,
  type NativeAndroidUpdateInstallResult,
  type NativeAndroidUpdaterCapabilities,
} from './capacitor-plugins';

export async function getAndroidUpdaterCapabilities(): Promise<NativeAndroidUpdaterCapabilities | null> {
  if (!isCapacitorNativeRuntime()) return null;
  try {
    return await getMohasbaAppUpdaterPlugin().getUpdateCapabilities();
  } catch {
    return null;
  }
}

export async function checkAndroidApkUpdate(): Promise<NativeAndroidUpdateCheckResult | null> {
  if (!isCapacitorNativeRuntime()) return null;
  return getMohasbaAppUpdaterPlugin().checkForUpdate();
}

export async function downloadAndVerifyAndroidApk(options: {
  apkUrl: string;
  sha256: string;
  versionCode: number;
  minAndroidSdk: number;
}): Promise<NativeAndroidUpdateDownloadResult> {
  if (!isCapacitorNativeRuntime()) {
    return {
      ok: false,
      verifiedSha256: null,
      errorCode: 'NOT_CAPACITOR',
      errorMessage: 'هذه الميزة متاحة داخل تطبيق أندرويد فقط.',
    };
  }
  return getMohasbaAppUpdaterPlugin().downloadAndVerifyUpdate(options);
}

export async function installVerifiedAndroidApk(): Promise<NativeAndroidUpdateInstallResult> {
  if (!isCapacitorNativeRuntime()) {
    return {
      ok: false,
      needsUnknownSourcesPermission: false,
      errorCode: 'NOT_CAPACITOR',
      errorMessage: 'هذه الميزة متاحة داخل تطبيق أندرويد فقط.',
    };
  }
  return getMohasbaAppUpdaterPlugin().installVerifiedUpdate();
}

export async function openAndroidUnknownSourcesSettings(): Promise<boolean> {
  if (!isCapacitorNativeRuntime()) return false;
  const res = await getMohasbaAppUpdaterPlugin().openUnknownSourcesSettings();
  return Boolean(res.ok);
}
