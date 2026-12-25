import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as configMod from '@/server/config';
import * as supabaseDb from '@/server/db/supabase';
import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  DEVICE_TOKEN_PREFIX,
  hashDeviceTokenSecret,
} from '@/server/services/auth/device-token-service';
import {
  SettingsPatchSchema,
  updateSettings,
} from '@/server/services/crud/settings-crud';
import { ImportChunkInputSchema } from '@/server/services/export-import/import-schemas';
import { resetWidgetCacheForTests } from '@/server/services/widget-cache';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const RAW_SECRET = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
const VALID_BEARER = `${DEVICE_TOKEN_PREFIX}${DEVICE_ID}.${RAW_SECRET}`;

function makeConfig(): configMod.RuntimeConfig {
  return {
    supabaseUrl: 'https://test.supabase.co',
    supabaseServiceRoleKey: 'service-role-key',
    postgrestDirectMode: false,
    sessionSecret: 'test-session-secret-with-at-least-32-bytes-len',
    cronSecret: 'test-cron-secret-with-at-least-32-bytes-len',
    inviteCode: null,
    ownerUsername: 'ahmed',
    appUrl: 'https://mohasba.example.com',
    supportUrl: null,
    googleClientId: null,
    googleClientSecret: null,
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    minClientVersion: '2.2.0',
    nativeExtraCorsOrigins: [],
    nodeEnv: 'test',
    isProduction: false,
  };
}

function makeSettingsRow(rolloverMode: 'FAJR' | 'MAGHRIB' | 'MIDNIGHT' = 'FAJR') {
  return {
    user_id: USER_ID,
    rollover_mode: rolloverMode,
    iana_timezone: 'Africa/Cairo',
    city_name: 'Cairo',
    latitude: 30.0444,
    longitude: 31.2357,
    calc_method: 'Egyptian',
    asr_madhhab: 'Shafi',
    prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
    week_start_day: 6,
    ntfy_master_enabled: false,
    quiet_start_hhmm: null,
    quiet_end_hhmm: null,
    digest_enabled: true,
    digest_hhmm: '22:00',
    backup_reminder_enabled: false,
    onboarding_completed: true,
    last_pruned_date: null,
    workspace_epoch: 1,
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    prayer_quiet_enabled: true,
    prayer_quiet_windows: { fajr: 40, dhuhr: 30, asr: 30, maghrib: 25, isha: 30 },
    quiet_windows: [],
  };
}

function makeAuthedSupabase(rolloverMode: 'FAJR' | 'MAGHRIB' | 'MIDNIGHT') {
  const defaultUser = {
    id: USER_ID,
    username: 'ahmed',
    session_version: 2,
    is_active: true,
    display_name: 'أحمد',
    google_sub: null,
    google_email: null,
    password_hash: 'pbkdf2_sha256$600000$aa$bb',
    last_seen_at: null,
  };
  const defaultDevice = {
    id: DEVICE_ID,
    user_id: USER_ID,
    token_hash: hashDeviceTokenSecret(RAW_SECRET),
    session_version: 2,
    client_version: '2.4.2',
    last_used_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    reauth_verified_until: null,
    revoked_at: null,
    users: defaultUser,
  };
  let appSettingsReads = 0;

  const client = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'device_tokens') return { data: defaultDevice, error: null };
            if (table === 'users') return { data: defaultUser, error: null };
            if (table === 'app_settings') {
              appSettingsReads += 1;
              return { data: { rollover_mode: rolloverMode }, error: null };
            }
            return { data: null, error: null };
          },
        }),
      }),
      update: () => ({ eq: async () => ({ data: null, error: null }) }),
    }),
  } as unknown as SupabaseClient;

  return { client, getAppSettingsReads: () => appSettingsReads };
}

describe('v2.5 ntfy Retirement & Legacy Payload Compatibility', () => {
  it('silently strips legacy ntfy_topic_url & ntfy_access_token in updateSettings (mixed & ntfy-only)', async () => {
    const updatePayloads: Array<Record<string, unknown>> = [];
    const supabase = {
      from: (table: string) => {
        if (table === 'app_settings') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({ data: makeSettingsRow('FAJR'), error: null }),
              }),
            }),
            update: (payload: Record<string, unknown>) => {
              updatePayloads.push(payload);
              return {
                eq: () => ({
                  select: () => ({
                    single: async () => ({
                      data: { ...makeSettingsRow('FAJR'), ...payload },
                      error: null,
                    }),
                  }),
                }),
              };
            },
          };
        }
        return { insert: async () => ({ error: null }) };
      },
    } as unknown as SupabaseClient;

    // 1. Mixed payload updates valid fields and NEVER sends dropped ntfy columns to DB
    const parsedMixed = SettingsPatchSchema.parse({
      city_name: 'Alexandria',
      rollover_mode: 'MAGHRIB',
      ntfy_topic_url: 'https://ntfy.sh/legacy-topic',
      ntfy_access_token: 'tk_legacy_secret',
    });
    const resMixed = await updateSettings({
      supabase,
      userId: USER_ID,
      patch: parsedMixed,
      requestId: 'req-1',
    });
    expect(resMixed.settings.city_name).toBe('Alexandria');
    expect(resMixed.settings.rollover_mode).toBe('MAGHRIB');
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0]).not.toHaveProperty('ntfy_topic_url');
    expect(updatePayloads[0]).not.toHaveProperty('ntfy_access_token');

    // 2. Legacy ntfy-only payload succeeds cleanly as a safe no-op without DB UPDATE
    const parsedLegacyOnly = SettingsPatchSchema.parse({
      ntfy_topic_url: 'https://ntfy.sh/old-client',
      ntfy_access_token: null,
    });
    const resLegacy = await updateSettings({
      supabase,
      userId: USER_ID,
      patch: parsedLegacyOnly,
      requestId: 'req-2',
    });
    expect(resLegacy.settings.city_name).toBe('Cairo');
    expect(updatePayloads).toHaveLength(1);
  });

  it('silently strips legacy ntfy_topic_url & ntfy_access_token in ImportChunkInputSchema', () => {
    const parsed = ImportChunkInputSchema.parse({
      schema_version: 1,
      settings: {
        rollover_mode: 'MAGHRIB',
        city_name: 'Cairo',
        ntfy_topic_url: 'https://ntfy.sh/old-backup',
        ntfy_access_token: 'tk_old',
      },
    });
    expect(parsed.settings?.rollover_mode).toBe('MAGHRIB');
    expect(parsed.settings?.city_name).toBe('Cairo');
    expect(parsed.settings).not.toHaveProperty('ntfy_topic_url');
    expect(parsed.settings).not.toHaveProperty('ntfy_access_token');
  });
});

describe('v2.5 Centralized <2.5.0 MAGHRIB 426 Guard', () => {
  afterEach(() => {
    resetWidgetCacheForTests();
    vi.restoreAllMocks();
  });

  it('returns 426 on BOTH GET and PATCH for <2.5.0 native clients on MAGHRIB workspaces, and skips DB lookup for >=2.5.0', async () => {
    const config = makeConfig();
    const { client, getAppSettingsReads } = makeAuthedSupabase('MAGHRIB');
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(client);

    // 1. GET from 2.4.2 on MAGHRIB workspace -> 426
    const getOld = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/bootstrap', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.4.2',
        },
      }),
      { route: '/api/bootstrap' },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(getOld.status).toBe(426);
    const getOldBody = (await getOld.json()) as {
      error: { code: string; details: { min_client_version: string } };
    };
    expect(getOldBody.error.code).toBe('CLIENT_UPDATE_REQUIRED');
    expect(getOldBody.error.details.min_client_version).toBe('2.5.0');

    // 2. PATCH from 2.4.2 on MAGHRIB workspace -> 426
    const patchOld = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/settings', {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'content-type': 'application/json',
          'x-mohasba-client-version': '2.4.2',
        },
        body: JSON.stringify({}),
      }),
      { route: '/api/settings', requireJsonContentType: true },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(patchOld.status).toBe(426);

    // 3. allowOutdatedClient: true (e.g. logout) is never blocked
    const logoutOld = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/auth/native/logout', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.4.2',
        },
      }),
      {
        route: '/api/auth/native/logout',
        allowOutdatedClient: true,
        requireJsonContentType: false,
      },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(logoutOld.status).toBe(200);

    // 4. >=2.5.0 client pays 0 extra app_settings queries and succeeds
    const readsBefore = getAppSettingsReads();
    const getNew = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/bootstrap', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.5.0',
        },
      }),
      { route: '/api/bootstrap' },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(getNew.status).toBe(200);
    expect(getAppSettingsReads()).toBe(readsBefore);
  });

  it('allows <2.5.0 native clients when workspace rollover_mode is FAJR', async () => {
    const config = makeConfig();
    const { client } = makeAuthedSupabase('FAJR');
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(client);

    const res = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/bootstrap', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.4.2',
        },
      }),
      { route: '/api/bootstrap' },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(res.status).toBe(200);
  });
});
