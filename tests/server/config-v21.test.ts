import { describe, expect, it } from 'vitest';
import {
  isGoogleOAuthConfigured,
  isWebPushConfigured,
  loadRuntimeConfig,
} from '@/server/config';

const BASE_ENV = {
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
};

describe('server/config (v2.1 runtime configuration)', () => {
  it('normalizes OWNER_USERNAME to trimmed lowercase and defaults optional v2.1 fields to null', () => {
    const empty = loadRuntimeConfig({ ...BASE_ENV, OWNER_USERNAME: '   ' });
    expect(empty.ownerUsername).toBeNull();
    expect(empty.googleClientId).toBeNull();
    expect(empty.googleClientSecret).toBeNull();
    expect(empty.vapidPublicKey).toBeNull();
    expect(empty.vapidPrivateKey).toBeNull();
    expect(empty.vapidSubject).toBeNull();

    const populated = loadRuntimeConfig({
      ...BASE_ENV,
      OWNER_USERNAME: '  Ahmed_Owner  ',
      GOOGLE_CLIENT_ID: '  client-id.apps.googleusercontent.com ',
      GOOGLE_CLIENT_SECRET: '  client-secret ',
      VAPID_PUBLIC_KEY: '  pub-key ',
      VAPID_PRIVATE_KEY: '  priv-key ',
      VAPID_SUBJECT: '  mailto:admin@example.com ',
    });

    expect(populated.ownerUsername).toBe('ahmed_owner');
    expect(populated.googleClientId).toBe(
      'client-id.apps.googleusercontent.com',
    );
    expect(populated.googleClientSecret).toBe('client-secret');
    expect(populated.vapidPublicKey).toBe('pub-key');
    expect(populated.vapidPrivateKey).toBe('priv-key');
    expect(populated.vapidSubject).toBe('mailto:admin@example.com');
  });

  it('isGoogleOAuthConfigured requires googleClientId, googleClientSecret, and valid http(s) appUrl', () => {
    const validHttps = loadRuntimeConfig({
      ...BASE_ENV,
      APP_URL: 'https://mohasba.example.com',
      GOOGLE_CLIENT_ID: 'cid',
      GOOGLE_CLIENT_SECRET: 'csec',
    });
    expect(isGoogleOAuthConfigured(validHttps)).toBe(true);

    const validLocalHttp = loadRuntimeConfig({
      ...BASE_ENV,
      APP_URL: 'http://localhost:3000',
      GOOGLE_CLIENT_ID: 'cid',
      GOOGLE_CLIENT_SECRET: 'csec',
    });
    expect(isGoogleOAuthConfigured(validLocalHttp)).toBe(true);

    // Missing appUrl
    expect(
      isGoogleOAuthConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          GOOGLE_CLIENT_ID: 'cid',
          GOOGLE_CLIENT_SECRET: 'csec',
        }),
      ),
    ).toBe(false);

    // Invalid / non-http(s) appUrl
    for (const badAppUrl of [
      'not-a-url',
      'javascript:alert(1)',
      'ftp://example.com',
      '   ',
    ]) {
      expect(
        isGoogleOAuthConfigured(
          loadRuntimeConfig({
            ...BASE_ENV,
            APP_URL: badAppUrl,
            GOOGLE_CLIENT_ID: 'cid',
            GOOGLE_CLIENT_SECRET: 'csec',
          }),
        ),
      ).toBe(false);
    }

    // Missing clientId or clientSecret
    expect(
      isGoogleOAuthConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          APP_URL: 'https://mohasba.example.com',
          GOOGLE_CLIENT_ID: 'cid',
        }),
      ),
    ).toBe(false);

    expect(
      isGoogleOAuthConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          APP_URL: 'https://mohasba.example.com',
          GOOGLE_CLIENT_SECRET: 'csec',
        }),
      ),
    ).toBe(false);
  });

  it('isWebPushConfigured requires vapidPublicKey, vapidPrivateKey, and valid mailto:/https: vapidSubject', () => {
    expect(
      isWebPushConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          VAPID_PUBLIC_KEY: 'pub',
          VAPID_PRIVATE_KEY: 'priv',
          VAPID_SUBJECT: 'mailto:admin@example.com',
        }),
      ),
    ).toBe(true);

    expect(
      isWebPushConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          VAPID_PUBLIC_KEY: 'pub',
          VAPID_PRIVATE_KEY: 'priv',
          VAPID_SUBJECT: 'https://mohasba.example.com',
        }),
      ),
    ).toBe(true);

    // Missing keys or subject
    expect(
      isWebPushConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          VAPID_PUBLIC_KEY: 'pub',
          VAPID_PRIVATE_KEY: 'priv',
        }),
      ),
    ).toBe(false);

    expect(
      isWebPushConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          VAPID_PUBLIC_KEY: 'pub',
          VAPID_SUBJECT: 'mailto:admin@example.com',
        }),
      ),
    ).toBe(false);

    expect(
      isWebPushConfigured(
        loadRuntimeConfig({
          ...BASE_ENV,
          VAPID_PRIVATE_KEY: 'priv',
          VAPID_SUBJECT: 'mailto:admin@example.com',
        }),
      ),
    ).toBe(false);

    // Invalid VAPID subjects (RFC 8292 requires https: or mailto:)
    for (const badSubject of [
      'http://mohasba.example.com',
      'mailto:',
      'mailto:   ',
      'admin@example.com',
      'ftp://example.com',
    ]) {
      expect(
        isWebPushConfigured(
          loadRuntimeConfig({
            ...BASE_ENV,
            VAPID_PUBLIC_KEY: 'pub',
            VAPID_PRIVATE_KEY: 'priv',
            VAPID_SUBJECT: badSubject,
          }),
        ),
      ).toBe(false);
    }
  });
});
