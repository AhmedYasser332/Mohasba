import type { CapacitorConfig } from '@capacitor/cli';

const devServerUrl = process.env.CAP_DEV_SERVER_URL?.trim();
const isDevLiveReload = Boolean(devServerUrl && devServerUrl.length > 0);

const config: CapacitorConfig = {
  appId: 'me.medolingo.mohasba.android',
  appName: 'جدول المحاسبة',
  webDir: 'dist-native',
  server: {
    androidScheme: 'https',
    ...(isDevLiveReload
      ? {
          url: devServerUrl,
          cleartext: devServerUrl?.startsWith('http://') ?? false,
        }
      : {}),
  },
  android: {
    allowMixedContent: false,
    ...(isDevLiveReload ? { webContentsDebuggingEnabled: true } : {}),
  },
  plugins: {
    SystemBars: {
      initialViewportFitValueHint: 'cover',
    },
  },
};

export default config;
