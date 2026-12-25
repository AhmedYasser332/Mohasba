import { Capacitor, registerPlugin } from '@capacitor/core';
import type { AvailabilityOverride, CellStatus } from '@/domain';
import { detectClientRuntime } from '../platform';

export interface SecureStorageProbeResponse {
  available: boolean;
  degradedToMemory: boolean;
  reason?: string | null;
}

export interface SecureStorageGetResponse {
  token: string | null;
  deviceId: string | null;
  degradedToMemory: boolean;
}

export interface SecureStorageSetResponse {
  ok: boolean;
  degradedToMemory: boolean;
}

export interface MohasbaSecureStoragePluginContract {
  probe(options?: { serverOrigin?: string }): Promise<SecureStorageProbeResponse>;
  getToken(options: { serverOrigin: string }): Promise<SecureStorageGetResponse>;
  setToken(options: {
    serverOrigin: string;
    token: string;
    deviceId?: string | null;
  }): Promise<SecureStorageSetResponse>;
  clearToken(options: { serverOrigin: string }): Promise<{ ok: boolean }>;
}

export interface NativePendingWidgetMutation {
  mutation_id: string;
  device_id: string;
  parent_mutation_id: string | null;
  action_id: string;
  log_date: string;
  base_row_version: number | null;
  availability_override: AvailabilityOverride | null;
  status: CellStatus | null;
  percent_value: number | null;
  qadaa_resolved_at: string | null;
  qadaa_dismissed_at: string | null;
  client_target_version_id: string | null;
  note: string | null;
  note_updated_at: string | null;
  client_updated_at: string;
  attention_needed: boolean;
  updated_at_ms: number;
}

export interface NativeDeepLinkPayload {
  view: 'now' | 'week' | 'analytics' | 'qadaa' | 'settings';
  actionId: string | null;
  openPercent: boolean;
  appUrl: string;
}

export interface MohasbaWidgetBridgePluginContract {
  syncWidgetHorizon(options: {
    serverOrigin: string;
    userId: string;
    widgetHorizonJson: string;
    schedulerSnapshotJson?: string | null;
  }): Promise<{ ok: boolean; sessionEpoch: number }>;
  clearWidgetState(): Promise<{ ok: boolean; sessionEpoch: number }>;
  acquirePendingQueueForHandoff(options: {
    serverOrigin: string;
    userId: string;
  }): Promise<{
    unsentMutations: NativePendingWidgetMutation[];
    backgroundSyncedSinceLastWebViewOpen: boolean;
  }>;
  confirmPendingQueueHandoff(options: {
    serverOrigin: string;
    userId: string;
    mutationIds: string[];
  }): Promise<{ ok: boolean }>;
  consumePendingDeepLink(): Promise<{ deepLink: NativeDeepLinkPayload | null }>;
  forceRefreshWidgets(): Promise<{ ok: boolean }>;
  getWidgetStatus(): Promise<{
    sessionEpoch: number;
    authRequired: boolean;
    clientUpdateRequired: boolean;
    pendingCount: number;
    attentionCount: number;
    widgetPrivacyDefault: boolean;
    compactWidgetPrivacyDefault: boolean;
  }>;
  setWidgetPrivacyDefault(options: {
    widgetPrivacyDefault?: boolean;
    compactWidgetPrivacyDefault?: boolean;
  }): Promise<{
    ok: boolean;
    widgetPrivacyDefault: boolean;
    compactWidgetPrivacyDefault: boolean;
  }>;
  addListener?(
    eventName: 'deepLinkReceived',
    listenerFunc: (payload: NativeDeepLinkPayload) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

export interface NativeAndroidAlarmPrefs {
  autoSilenceSec: number;
  gentleVolumeRampEnabled: boolean;
  desktopPriorityDelaySec: number;
  alarmVolume: number;
  alarmVibrate: boolean;
  hapticsEnabled: boolean;
  mutedUntilMs: number | null;
  alarmPrivacyMode: boolean;
}

export interface NativeAndroidReliabilityStatus {
  exactAlarmGranted: boolean;
  batteryOptimizationIgnored: boolean;
  notificationsGranted: boolean;
  fullScreenIntentGranted: boolean;
  oemVendorHint: string | null;
  sdkInt: number;
  flavor: 'github' | 'play' | string;
  enableSelfUpdater: boolean;
}

export type AndroidReliabilitySettingTarget =
  | 'exact_alarm'
  | 'battery'
  | 'notifications'
  | 'full_screen_intent'
  | 'app_details';

export interface MohasbaAlarmSchedulerPluginContract {
  getAlarmPrefs(): Promise<NativeAndroidAlarmPrefs>;
  updateAlarmPrefs(
    options: Partial<NativeAndroidAlarmPrefs>,
  ): Promise<NativeAndroidAlarmPrefs>;
  rescheduleAlarms(): Promise<{ scheduledCount: number }>;
  cancelAllAlarms(): Promise<{ ok: boolean }>;
  testNaturalSound(options: {
    soundId: string;
    volume?: number;
  }): Promise<{ ok: boolean }>;
  getReliabilityStatus(): Promise<NativeAndroidReliabilityStatus>;
  openReliabilitySetting(options: {
    target: AndroidReliabilitySettingTarget;
  }): Promise<{ ok: boolean }>;
}

export interface NativeAndroidUpdaterCapabilities {
  enabled: boolean;
  flavor: 'github' | 'play' | string;
  currentVersion: string;
  currentVersionCode: number;
  canRequestPackageInstalls: boolean;
}

export interface NativeAndroidUpdateCheckResult {
  enabled: boolean;
  updateAvailable: boolean;
  currentVersion: string;
  currentVersionCode: number;
  latestVersion: string | null;
  latestVersionCode: number | null;
  apkUrl: string | null;
  sha256: string | null;
  minAndroidSdk: number | null;
  publishedAt: string | null;
  incompatibleSdk: boolean;
}

export interface NativeAndroidUpdateDownloadResult {
  ok: boolean;
  verifiedSha256: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface NativeAndroidUpdateInstallResult {
  ok: boolean;
  needsUnknownSourcesPermission: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface MohasbaAppUpdaterPluginContract {
  getUpdateCapabilities(): Promise<NativeAndroidUpdaterCapabilities>;
  checkForUpdate(): Promise<NativeAndroidUpdateCheckResult>;
  downloadAndVerifyUpdate(options: {
    apkUrl: string;
    sha256: string;
    versionCode: number;
    minAndroidSdk: number;
  }): Promise<NativeAndroidUpdateDownloadResult>;
  installVerifiedUpdate(): Promise<NativeAndroidUpdateInstallResult>;
  openUnknownSourcesSettings(): Promise<{ ok: boolean }>;
}

export interface NativeAndroidPushStatus {
  fcmCompiled: boolean;
  fcmToken: string | null;
  announcementsEnabled: boolean;
}

export interface MohasbaPushPluginContract {
  getPushStatus(): Promise<NativeAndroidPushStatus>;
  setAnnouncementsEnabled(options: {
    enabled: boolean;
  }): Promise<{ ok: boolean; announcementsEnabled: boolean }>;
  setPendingLogout(options: { pending: boolean }): Promise<{ ok: boolean }>;
  savePendingOAuthPkce(options: { payloadJson: string }): Promise<{ ok: boolean }>;
  getPendingOAuthPkce(): Promise<{ payloadJson: string | null }>;
  clearPendingOAuthPkce(): Promise<{ ok: boolean }>;
  consumePendingOAuthCallbackUrl(): Promise<{ url: string | null }>;
}

export interface MohasbaPrintPluginContract {
  printCurrentWebView(options?: { jobName?: string }): Promise<{ ok: boolean }>;
  shareTextFile(options: {
    filename: string;
    mimeType: 'text/csv' | 'application/json';
    content: string;
  }): Promise<{ ok: boolean }>;
}

const nativeSecureStoragePlugin =
  registerPlugin<MohasbaSecureStoragePluginContract>('MohasbaSecureStorage');
const nativeWidgetBridgePlugin =
  registerPlugin<MohasbaWidgetBridgePluginContract>('MohasbaWidgetBridge');
const nativeAlarmSchedulerPlugin =
  registerPlugin<MohasbaAlarmSchedulerPluginContract>('MohasbaAlarmScheduler');
const nativeAppUpdaterPlugin =
  registerPlugin<MohasbaAppUpdaterPluginContract>('MohasbaAppUpdater');
const nativePushPlugin =
  registerPlugin<MohasbaPushPluginContract>('MohasbaPush');
const nativePrintPlugin =
  registerPlugin<MohasbaPrintPluginContract>('MohasbaPrint');

let secureStorageOverride: MohasbaSecureStoragePluginContract | null = null;
let widgetBridgeOverride: MohasbaWidgetBridgePluginContract | null = null;
let alarmSchedulerOverride: MohasbaAlarmSchedulerPluginContract | null = null;
let appUpdaterOverride: MohasbaAppUpdaterPluginContract | null = null;
let pushPluginOverride: MohasbaPushPluginContract | null = null;
let printPluginOverride: MohasbaPrintPluginContract | null = null;

export function isCapacitorNativeRuntime(): boolean {
  return detectClientRuntime() === 'capacitor';
}

export function isCapacitorAndroidRuntime(): boolean {
  if (!isCapacitorNativeRuntime()) return false;
  if (typeof window !== 'undefined' && typeof window.Capacitor?.getPlatform === 'function') {
    return window.Capacitor.getPlatform() === 'android';
  }
  return Capacitor.getPlatform() === 'android';
}

export function isCapacitorPluginAvailable(pluginName: string): boolean {
  if (secureStorageOverride && pluginName === 'MohasbaSecureStorage') {
    return true;
  }
  if (widgetBridgeOverride && pluginName === 'MohasbaWidgetBridge') {
    return true;
  }
  if (alarmSchedulerOverride && pluginName === 'MohasbaAlarmScheduler') {
    return true;
  }
  if (appUpdaterOverride && pluginName === 'MohasbaAppUpdater') {
    return true;
  }
  if (pushPluginOverride && pluginName === 'MohasbaPush') {
    return true;
  }
  if (printPluginOverride && pluginName === 'MohasbaPrint') {
    return true;
  }
  try {
    return Capacitor.isPluginAvailable(pluginName);
  } catch {
    return false;
  }
}

export function getMohasbaSecureStoragePlugin(): MohasbaSecureStoragePluginContract {
  return secureStorageOverride ?? nativeSecureStoragePlugin;
}

export function setMohasbaSecureStoragePluginForTests(
  plugin: MohasbaSecureStoragePluginContract | null,
): void {
  secureStorageOverride = plugin;
}

export function getMohasbaWidgetBridgePlugin(): MohasbaWidgetBridgePluginContract {
  return widgetBridgeOverride ?? nativeWidgetBridgePlugin;
}

export function setMohasbaWidgetBridgePluginForTests(
  plugin: MohasbaWidgetBridgePluginContract | null,
): void {
  widgetBridgeOverride = plugin;
}

export function getMohasbaAlarmSchedulerPlugin(): MohasbaAlarmSchedulerPluginContract {
  return alarmSchedulerOverride ?? nativeAlarmSchedulerPlugin;
}

export function setMohasbaAlarmSchedulerPluginForTests(
  plugin: MohasbaAlarmSchedulerPluginContract | null,
): void {
  alarmSchedulerOverride = plugin;
}

export function getMohasbaAppUpdaterPlugin(): MohasbaAppUpdaterPluginContract {
  return appUpdaterOverride ?? nativeAppUpdaterPlugin;
}

export function setMohasbaAppUpdaterPluginForTests(
  plugin: MohasbaAppUpdaterPluginContract | null,
): void {
  appUpdaterOverride = plugin;
}

export function getMohasbaPushPlugin(): MohasbaPushPluginContract {
  return pushPluginOverride ?? nativePushPlugin;
}

export function setMohasbaPushPluginForTests(
  plugin: MohasbaPushPluginContract | null,
): void {
  pushPluginOverride = plugin;
}

export function getMohasbaPrintPlugin(): MohasbaPrintPluginContract {
  return printPluginOverride ?? nativePrintPlugin;
}

export function setMohasbaPrintPluginForTests(
  plugin: MohasbaPrintPluginContract | null,
): void {
  printPluginOverride = plugin;
}
