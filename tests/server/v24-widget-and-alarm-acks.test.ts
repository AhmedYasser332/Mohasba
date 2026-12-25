import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PRAYER_QUIET_WINDOWS } from '@/domain';
import { GET as alarmAckGet, POST as alarmAckPost } from '@/app/api/alarms/ack/route';
import { GET as widgetSnapshotGet } from '@/app/api/widget/snapshot/route';
import * as configMod from '@/server/config';
import * as supabaseDb from '@/server/db/supabase';
import { jsonOk } from '@/server/http/response';
import {
  doesRouteAffectWidgetSnapshot,
  handleAuthedAppRoute,
} from '@/server/http/route-handler';
import {
  NATIVE_CORS_ALLOW_HEADERS,
  NATIVE_CORS_EXPOSE_HEADERS,
  applyNativeCorsHeaders,
} from '@/server/security/cors';
import {
  DEVICE_TOKEN_PREFIX,
  clearBearerTokenCacheForTests,
  hashDeviceTokenSecret,
  invalidateBearerCacheForDevice,
  invalidateBearerCacheForUser,
  revokeUserDevice,
  verifyDeviceBearerToken,
} from '@/server/services/auth/device-token-service';
import {
  bumpUserWidgetRevision,
  commitUserWidgetSnapshotCache,
  getOrCreateUserWidgetEntry,
  resetWidgetCacheForTests,
  weakEtagMatches,
} from '@/server/services/widget-cache';
import {
  checkAlarmAckStatus,
  recordAlarmAck,
} from '@/server/services/alarm-ack-service';
import { deleteOwnerUser } from '@/server/services/owner/owner-users-service';
import {
  loadUnifiedWidgetSnapshot,
  tryResolveWidgetSnapshot304,
} from '@/server/services/widget-snapshot-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_A_ID = '22222222-2222-4222-8222-222222222222';
const DEVICE_B_ID = '33333333-3333-4333-8333-333333333333';
const FAJR_PERIOD_ID = '44444444-4444-4444-8444-444444444444';
const ACTION_FAJR_ID = '55555555-5555-4555-8555-555555555555';
const SECRET_A = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
const SECRET_B = 'ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210abcdef';
const BEARER_A = `${DEVICE_TOKEN_PREFIX}${DEVICE_A_ID}.${SECRET_A}`;
const BEARER_B = `${DEVICE_TOKEN_PREFIX}${DEVICE_B_ID}.${SECRET_B}`;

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

function makeWorkspaceSupabaseMock(opts: {
  onPeriodsQuery?: () => Promise<void> | void;
  onDeviceTokenQuery?: () => Promise<void> | void;
  onAlarmAckSelect?: () => Promise<void> | void;
  rolloverMode?: 'FAJR' | 'MIDNIGHT';
  dailyLogs?: Array<Record<string, unknown>>;
  reauthUntil?: string | null;
} = {}) {
  let dbCalls = 0;
  const ackStore = new Map<
    string,
    {
      action: string;
      source_device_id: string | null;
      acked_at: string;
      expires_at: string;
    }
  >();

  const userRow = {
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

  const deviceRows: Record<string, Record<string, unknown>> = {
    [DEVICE_A_ID]: {
      id: DEVICE_A_ID,
      user_id: USER_ID,
      token_hash: hashDeviceTokenSecret(SECRET_A),
      session_version: 2,
      client_version: '2.4.0',
      last_used_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      reauth_verified_until: opts.reauthUntil ?? null,
      revoked_at: null,
      users: userRow,
    },
    [DEVICE_B_ID]: {
      id: DEVICE_B_ID,
      user_id: USER_ID,
      token_hash: hashDeviceTokenSecret(SECRET_B),
      session_version: 2,
      client_version: '2.4.0',
      last_used_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      reauth_verified_until: null,
      revoked_at: null,
      users: userRow,
    },
  };

  const settingsRow = {
    id: 1,
    user_id: USER_ID,
    rollover_mode: opts.rolloverMode ?? 'FAJR',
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
    digest_enabled: false,
    digest_hhmm: '22:00',
    backup_reminder_enabled: false,
    onboarding_completed: true,
    last_pruned_date: null,
    show_catchup_banner: true,
    show_normal_day_badge: true,
    show_hijri_date: true,
    exclude_multi_bound_from_bulk_done: false,
    exclude_percentage_from_bulk_done: false,
    ntfy_multi_bound_last_only: false,
    tutorial_completed_at: null,
    default_home_view: 'now',
    default_week_mode: 'standard',
    enter_key_mode: 'editor',
    keyboard_shortcuts: {},
    workspace_epoch: 3,
    web_push_enabled: false,
    app_badge_mode: 'current_period',
    last_seen_changelog_version: null,
    prayer_quiet_enabled: false,
    prayer_quiet_windows: DEFAULT_PRAYER_QUIET_WINDOWS,
    quiet_windows: [],
  };

  const periodRows = [
    {
      id: FAJR_PERIOD_ID,
      user_id: USER_ID,
      title: 'الفجر',
      side: 'TIME_BOUND',
      sort_order: 1,
      start_anchor: 'FAJR',
      start_offset_min: 0,
      start_fixed_hhmm: null,
      end_anchor: 'SUNRISE',
      end_offset_min: 0,
      end_fixed_hhmm: null,
      ntfy_enabled: true,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 15,
      active_from: '2026-01-01',
      archived_at: null,
    },
  ];

  const actionRows = [
    {
      id: ACTION_FAJR_ID,
      user_id: USER_ID,
      period_id: FAJR_PERIOD_ID,
      bound_time_period_id: null,
      bound_time_period_ids: [],
      title: 'صلاة الفجر',
      sort_order: 1,
      is_mosque_action: true,
      is_qadaa_eligible: true,
      supports_percentage: false,
      include_in_normal_day_preset: true,
      analytics_role: 'core_jamaah',
      default_disabled_days: [],
      disabled_days_schedule: [],
      active_from: '2026-01-01',
      archived_at: null,
    },
  ];

  function createQueryBuilder(table: string) {
    const filters: Record<string, unknown> = {};
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (col: string, val: unknown) => {
        filters[col] = val;
        return builder;
      },
      gte: () => builder,
      gt: () => builder,
      is: () => builder,
      in: () => builder,
      or: () => builder,
      order: () => builder,
      limit: () => builder,
      update: () => ({
        eq: () => ({
          eq: () => ({
            is: () => ({
              select: () => ({
                maybeSingle: async () => {
                  dbCalls += 1;
                  return {
                    data: { id: DEVICE_A_ID, device_label: 'Phone', platform: 'android' },
                    error: null,
                  };
                },
              }),
            }),
          }),
        }),
      }),
      insert: async () => ({ data: null, error: null }),
      single: async () => {
        dbCalls += 1;
        if (table === 'app_settings') {
          return { data: settingsRow, error: null };
        }
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        dbCalls += 1;
        if (table === 'device_tokens') {
          await opts.onDeviceTokenQuery?.();
          const id = String(filters.id ?? '');
          return { data: deviceRows[id] ?? null, error: null };
        }
        if (table === 'users') {
          return {
            data: { id: USER_ID, username: 'ahmed', is_active: true },
            error: null,
          };
        }
        if (table === 'app_settings') {
          return { data: settingsRow, error: null };
        }
        if (table === 'alarm_acks') {
          const key = `${String(filters.user_id)}|${String(filters.alarm_key)}`;
          // Capture pre-await snapshot to faithfully simulate MVCC read starting before concurrent POST
          const snapshotRow = ackStore.get(key) ?? null;
          await opts.onAlarmAckSelect?.();
          return { data: snapshotRow, error: null };
        }
        return { data: null, error: null };
      },
      then: (
        resolve: (value: { data: unknown[]; error: null }) => void,
        reject?: (reason: unknown) => void,
      ) => {
        void (async () => {
          dbCalls += 1;
          if (table === 'periods') {
            await opts.onPeriodsQuery?.();
            resolve({ data: periodRows, error: null });
            return;
          }
          if (table === 'actions') {
            resolve({ data: actionRows, error: null });
            return;
          }
          if (table === 'daily_logs') {
            resolve({ data: opts.dailyLogs ?? [], error: null });
            return;
          }
          resolve({ data: [], error: null });
        })().catch(reject);
      },
    };
    return builder;
  }

  const client = {
    from: (table: string) => createQueryBuilder(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      dbCalls += 1;
      if (fn === 'delete_user_account_atomic') {
        return { data: { outcome: 'deleted' }, error: null };
      }
      if (fn === 'upsert_alarm_ack_atomic') {
        const nowIso = new Date().toISOString();
        const expiresIso = new Date(Date.now() + 24 * 3600_000).toISOString();
        const key = `${String(args.p_user_id)}|${String(args.p_alarm_key)}`;
        ackStore.set(key, {
          action: String(args.p_action),
          source_device_id: (args.p_source_device_id as string | null) ?? null,
          acked_at: nowIso,
          expires_at: expiresIso,
        });
        return {
          data: {
            outcome: 'ok',
            alarm_key: args.p_alarm_key,
            action: args.p_action,
            source_device_id: args.p_source_device_id ?? null,
            acked_at: nowIso,
            expires_at: expiresIso,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;

  return {
    client,
    getDbCalls: () => dbCalls,
    resetDbCalls: () => {
      dbCalls = 0;
    },
    setReauthUntil: (val: string | null) => {
      deviceRows[DEVICE_A_ID]!.reauth_verified_until = val;
    },
  };
}

describe('v2.4 Zero-DB-Hit Widget Snapshot, CAS Cache & Alarm Ack APIs', () => {
  beforeEach(() => {
    resetWidgetCacheForTests({ bootId: 'boot1111' });
    clearBearerTokenCacheForTests();
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(makeConfig());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns true 0-DB-hit 304 Not Modified with verbatim weak ETag, and invalidates cleanly on mutation or bootId change', async () => {
    const mock = makeWorkspaceSupabaseMock();
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mock.client,
    );

    const firstRes = await widgetSnapshotGet(
      new Request('https://mohasba.example.com/api/widget/snapshot', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'x-mohasba-client-version': '2.4.0',
        },
      }),
    );

    expect(firstRes.status).toBe(200);
    const etag = firstRes.headers.get('etag');
    expect(etag).toMatch(/^W\/"v2:boot1111:3:\d+:/);
    expect(firstRes.headers.get('x-mohasba-widget-next-transition-ms')).toBeTruthy();

    const body = (await firstRes.json()) as {
      serverRevision: number;
      widgetHorizon: { version: number };
      schedulerSnapshot: { version: number };
    };
    expect(body.widgetHorizon.version).toBe(2);
    expect(body.schedulerSnapshot.version).toBe(1);

    // Second request with verbatim If-None-Match MUST hit 304 with ZERO DB queries!
    mock.resetDbCalls();
    const secondRes = await widgetSnapshotGet(
      new Request('https://mohasba.example.com/api/widget/snapshot', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'if-none-match': etag!,
          'x-mohasba-client-version': '2.4.0',
        },
      }),
    );
    expect(secondRes.status).toBe(304);
    expect(mock.getDbCalls()).toBe(0);

    // Mutation bumps revision + atomically clears ETag -> old ETag MUST return 200 (never stale 304!)
    bumpUserWidgetRevision(USER_ID);
    const afterMutationRes = await widgetSnapshotGet(
      new Request('https://mohasba.example.com/api/widget/snapshot', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'if-none-match': etag!,
        },
      }),
    );
    expect(afterMutationRes.status).toBe(200);
    const nextEtag = afterMutationRes.headers.get('etag');
    expect(nextEtag).not.toBe(etag);

    // Post-restart bootId reset -> old ETag MUST return 200
    resetWidgetCacheForTests({ bootId: 'boot2222' });
    const afterRestartRes = await widgetSnapshotGet(
      new Request('https://mohasba.example.com/api/widget/snapshot', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'if-none-match': nextEtag!,
        },
      }),
    );
    expect(afterRestartRes.status).toBe(200);
    expect(afterRestartRes.headers.get('etag')).toMatch(/^W\/"v2:boot2222:/);
  });

  it('prevents read-then-write cache poisoning via CAS when a mutation lands mid-snapshot load', async () => {
    let bumpedMidRead = false;
    const mock = makeWorkspaceSupabaseMock({
      onPeriodsQuery: () => {
        if (!bumpedMidRead) {
          bumpedMidRead = true;
          // Simulate concurrent Desktop /api/sync commit arriving mid-DB-read
          bumpUserWidgetRevision(USER_ID);
        }
      },
    });
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mock.client,
    );

    const first = await loadUnifiedWidgetSnapshot({
      supabase: mock.client,
      userId: USER_ID,
    });
    expect(bumpedMidRead).toBe(true);

    // Because revision moved mid-read, CAS MUST NOT have cached the stale ETag
    expect(getOrCreateUserWidgetEntry(USER_ID).etag).toBeNull();

    // Next HTTP poll with that stale ETag MUST return 200, NOT 304
    const nextRes = await widgetSnapshotGet(
      new Request('https://mohasba.example.com/api/widget/snapshot', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'if-none-match': first.etag,
        },
      }),
    );
    expect(nextRes.status).toBe(200);
    expect(nextRes.headers.get('etag')).not.toBe(first.etag);
  });

  it('keeps Bearer cache strictly opt-in (preserving live step-up reauth) and invalidates immediately on revoke/user eviction', async () => {
    const mock = makeWorkspaceSupabaseMock({ reauthUntil: null });
    const config = makeConfig();

    // Prime opt-in Bearer cache
    const cached1 = await verifyDeviceBearerToken({
      supabase: mock.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(cached1.ok).toBe(true);

    // Step-up reauth happens in DB
    const freshReauth = new Date(Date.now() + 600_000).toISOString();
    mock.setReauthUntil(freshReauth);

    // Default (allowBearerCache: false) MUST read live DB and see fresh reauth immediately!
    mock.resetDbCalls();
    const liveCheck = await verifyDeviceBearerToken({
      supabase: mock.client,
      config,
      rawToken: BEARER_A,
    });
    expect(liveCheck.ok).toBe(true);
    expect(mock.getDbCalls()).toBeGreaterThan(0);
    if (liveCheck.ok) {
      expect(liveCheck.user.reauthVerifiedUntil).toBe(freshReauth);
    }

    // Opt-in cache hit has 0 DB calls before invalidation
    mock.resetDbCalls();
    const cached2 = await verifyDeviceBearerToken({
      supabase: mock.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(cached2.ok).toBe(true);
    expect(mock.getDbCalls()).toBe(0);

    // Revoking device or invalidating device/user immediately forces DB lookup
    await revokeUserDevice({
      supabase: mock.client,
      userId: USER_ID,
      deviceId: DEVICE_A_ID,
      requestId: 'req-revoke',
    });
    mock.resetDbCalls();
    await verifyDeviceBearerToken({
      supabase: mock.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(mock.getDbCalls()).toBeGreaterThan(0);

    invalidateBearerCacheForDevice(DEVICE_A_ID);
    invalidateBearerCacheForUser(USER_ID);
  });

  it('coordinates cross-device Synced Dismiss without self-invalidating widget cache or starving POST on GET 429', async () => {
    const mock = makeWorkspaceSupabaseMock();
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mock.client,
    );

    // Prime widget ETag & completedPeriodKeys first
    const snapRes = await widgetSnapshotGet(
      new Request('https://mohasba.example.com/api/widget/snapshot', {
        method: 'GET',
        headers: { authorization: `Bearer ${BEARER_A}` },
      }),
    );
    expect(snapRes.status).toBe(200);
    const etagBeforeAck = snapRes.headers.get('etag')!;
    const revBeforeAck = getOrCreateUserWidgetEntry(USER_ID).revision;

    // Device A dismisses alarm
    const postRes = await alarmAckPost(
      new Request('https://mohasba.example.com/api/alarms/ack', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          alarm_key: 'custom:rule1:2026-06-15|snooze:1',
          action: 'dismissed',
        }),
      }),
    );
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get('cache-control')).toBe('private, no-store');

    // POST /api/alarms/ack MUST NOT bump widget revision or clear ETag!
    expect(getOrCreateUserWidgetEntry(USER_ID).revision).toBe(revBeforeAck);
    expect(getOrCreateUserWidgetEntry(USER_ID).etag).toBe(etagBeforeAck);

    // Device A polling its own ack -> acked: true, ackedByOtherDevice: false (0 DB queries!)
    mock.resetDbCalls();
    const selfCheck = await alarmAckGet(
      new Request(
        'https://mohasba.example.com/api/alarms/ack?alarmKey=custom:rule1:2026-06-15|snooze:1',
        {
          method: 'GET',
          headers: { authorization: `Bearer ${BEARER_A}` },
        },
      ),
    );
    expect(selfCheck.status).toBe(200);
    expect(mock.getDbCalls()).toBe(0);
    expect(await selfCheck.json()).toMatchObject({
      acked: true,
      ackedByOtherDevice: false,
      action: 'dismissed',
    });

    // Device B polling -> acked: true, ackedByOtherDevice: true!
    const peerCheck = await alarmAckGet(
      new Request(
        'https://mohasba.example.com/api/alarms/ack?alarmKey=custom:rule1:2026-06-15|snooze:1',
        {
          method: 'GET',
          headers: { authorization: `Bearer ${BEARER_B}` },
        },
      ),
    );
    expect(peerCheck.status).toBe(200);
    expect(await peerCheck.json()).toMatchObject({
      acked: true,
      ackedByOtherDevice: true,
      action: 'dismissed',
    });

    // Exhaust GET rate limit (240/5m) for Device A -> GET hits 429, but POST still returns 200!
    for (let i = 0; i < 239; i += 1) {
      const r = await alarmAckGet(
        new Request(
          'https://mohasba.example.com/api/alarms/ack?alarmKey=custom:rule1:2026-06-15|snooze:1',
          {
            method: 'GET',
            headers: { authorization: `Bearer ${BEARER_A}` },
          },
        ),
      );
      expect(r.status).toBe(200);
    }
    const throttledGet = await alarmAckGet(
      new Request(
        'https://mohasba.example.com/api/alarms/ack?alarmKey=custom:rule1:2026-06-15|snooze:1',
        {
          method: 'GET',
          headers: { authorization: `Bearer ${BEARER_A}` },
        },
      ),
    );
    expect(throttledGet.status).toBe(429);

    const postStillWorks = await alarmAckPost(
      new Request('https://mohasba.example.com/api/alarms/ack', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          alarm_key: 'custom:rule1:2026-06-15|snooze:2',
          action: 'snoozed',
        }),
      }),
    );
    expect(postStillWorks.status).toBe(200);
  });

  it('bumps widget revision ONLY on 2xx responses for workspace routes and exposes ETag/If-None-Match in CORS', async () => {
    const mock = makeWorkspaceSupabaseMock();
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mock.client,
    );

    const rev0 = getOrCreateUserWidgetEntry(USER_ID).revision;
    commitUserWidgetSnapshotCache({
      userId: USER_ID,
      expectedRevision: rev0,
      etag: 'W/"v2:boot1111:3:1:p:d"',
      nextTransitionMs: Date.now() + 60_000,
      completedPeriodKeys: new Set(),
      completedExpiresAtMs: Date.now() + 60_000,
    });

    // 4xx validation error MUST NOT bump revision
    const errRes = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/sync', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'content-type': 'application/json',
        },
      }),
      { route: '/api/sync' },
      async () => new Response('bad', { status: 400 }),
    );
    expect(errRes.status).toBe(400);
    expect(getOrCreateUserWidgetEntry(USER_ID).revision).toBe(rev0);

    // Unhandled 500 on a mutating workspace route MUST bump revision to guard against partial commits
    const crashRes = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/sync', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'content-type': 'application/json',
        },
      }),
      { route: '/api/sync' },
      async () => {
        throw new Error('post-write audit failure');
      },
    );
    expect(crashRes.status).toBe(500);
    const revAfterCrash = getOrCreateUserWidgetEntry(USER_ID).revision;
    expect(revAfterCrash).toBeGreaterThan(rev0);
    expect(getOrCreateUserWidgetEntry(USER_ID).etag).toBeNull();

    // 2xx workspace mutation MUST bump revision and clear cached ETag
    const okRes = await handleAuthedAppRoute(
      new Request('https://mohasba.example.com/api/sync', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${BEARER_A}`,
          'content-type': 'application/json',
        },
      }),
      { route: '/api/sync' },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(okRes.status).toBe(200);
    expect(getOrCreateUserWidgetEntry(USER_ID).revision).toBeGreaterThan(revAfterCrash);
    expect(getOrCreateUserWidgetEntry(USER_ID).etag).toBeNull();

    // RFC 9110 weak ETag comparison & CORS header exposure
    expect(weakEtagMatches('W/"abc"', 'W/"abc"')).toBe(true);
    expect(weakEtagMatches('"abc"', 'W/"abc"')).toBe(true);
    expect(weakEtagMatches('"W/"abc""', 'W/"abc"')).toBe(false);

    const corsHeaders = new Headers();
    applyNativeCorsHeaders(corsHeaders, 'https://localhost', true);
    expect(NATIVE_CORS_ALLOW_HEADERS).toContain('If-None-Match');
    expect(NATIVE_CORS_EXPOSE_HEADERS).toContain('ETag');
    expect(NATIVE_CORS_EXPOSE_HEADERS).toContain(
      'X-Mohasba-Widget-Next-Transition-Ms',
    );
    expect(corsHeaders.get('access-control-allow-credentials')).toBeNull();
  });

  it('Route-Inventory Guard: every workspace mutating route uses handleAuthedAppRoute and bumps widget revision', () => {
    const apiRoot = join(process.cwd(), 'src', 'app', 'api');
    const routeFiles: string[] = [];

    function walk(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.name === 'route.ts') {
          routeFiles.push(full);
        }
      }
    }
    walk(apiRoot);

    const publicOrSystemAllowlist = new Set([
      '/api/cron/tick',
      '/api/logout',
      '/api/unlock',
    ]);

    const unbumpedWorkspaceRoutes: string[] = [];

    for (const file of routeFiles) {
      const content = readFileSync(file, 'utf8');
      const hasMutationExport =
        /export\s+async\s+function\s+(POST|PATCH|DELETE)\b/.test(content);
      if (!hasMutationExport) continue;

      const rel = relative(apiRoot, file).replace(/\\/g, '/');
      const routePath = `/api/${rel.replace(/\/route\.ts$/, '')}`;

      if (publicOrSystemAllowlist.has(routePath)) continue;
      if (!doesRouteAffectWidgetSnapshot(routePath)) continue;

      const usesCentralHandler =
        content.includes('handleAuthedAppRoute') ||
        content.includes('handleAppRoute');
      if (!usesCentralHandler) {
        unbumpedWorkspaceRoutes.push(routePath);
      }
    }

    expect(unbumpedWorkspaceRoutes).toEqual([]);
  });

  it('Migration 0017 Static Security Guard: default-deny RLS, SECURITY INVOKER, SET search_path = "", service_role-only RPCs', () => {
    const sqlPath = join(
      process.cwd(),
      'supabase',
      'migrations',
      '0017_v24_android_widget_and_alarm_acks.sql',
    );
    const sql = readFileSync(sqlPath, 'utf8');

    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).not.toMatch(/CREATE\s+POLICY/i);
    expect(sql).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).toContain("SET search_path = ''");
    expect(sql).toContain(
      'REVOKE ALL ON TABLE public.alarm_acks FROM PUBLIC, anon, authenticated;',
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.upsert_alarm_ack_atomic(UUID, TEXT, TEXT, UUID) TO service_role;',
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.cleanup_expired_alarm_acks_atomic(INTEGER) TO service_role;',
    );
    // Concurrency guard: never lock public.users FOR UPDATE (conflicts with child FK FOR KEY SHARE)
    expect(sql).not.toMatch(/FROM\s+public\.users[\s\S]*FOR\s+UPDATE/i);
    expect(sql).toContain('FOR KEY SHARE');
    expect(sql).toContain('pg_advisory_xact_lock');
  });

  it('evicts bearerAuthCache on deleteOwnerUser and blocks in-flight verifyDeviceBearerToken cache poisoning on concurrent revocation', async () => {
    const config = makeConfig();

    // (a) deleteOwnerUser MUST immediately evict target user's cached Bearer tokens
    const mockDelete = makeWorkspaceSupabaseMock();
    await verifyDeviceBearerToken({
      supabase: mockDelete.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    mockDelete.resetDbCalls();
    await verifyDeviceBearerToken({
      supabase: mockDelete.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(mockDelete.getDbCalls()).toBe(0);

    await deleteOwnerUser({
      supabase: mockDelete.client,
      ownerUserId: '99999999-9999-4999-8999-999999999999',
      targetUserId: USER_ID,
      confirmUsername: 'ahmed',
      requestId: 'req-del-owner',
    });

    mockDelete.resetDbCalls();
    await verifyDeviceBearerToken({
      supabase: mockDelete.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(mockDelete.getDbCalls()).toBeGreaterThan(0);

    // (b) In-flight DB verify MUST NOT re-poison bearerAuthCache if revocation happens mid-query
    clearBearerTokenCacheForTests();
    let invalidatedMidVerify = false;
    const mockRace = makeWorkspaceSupabaseMock({
      onDeviceTokenQuery: () => {
        if (!invalidatedMidVerify) {
          invalidatedMidVerify = true;
          invalidateBearerCacheForDevice(DEVICE_A_ID);
        }
      },
    });
    const res1 = await verifyDeviceBearerToken({
      supabase: mockRace.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(res1.ok).toBe(true);
    expect(invalidatedMidVerify).toBe(true);

    // Next check MUST miss cache and hit DB (cache was NOT poisoned)
    mockRace.resetDbCalls();
    await verifyDeviceBearerToken({
      supabase: mockRace.client,
      config,
      rawToken: BEARER_A,
      allowBearerCache: true,
    });
    expect(mockRace.getDbCalls()).toBeGreaterThan(0);
  });

  it('prevents slow GET /api/alarms/ack from overwriting a concurrent POST ack with a negative cache entry, and expires 304 + completedPeriodKeys at MIDNIGHT rollover', async () => {
    const authUserA = {
      id: USER_ID,
      username: 'ahmed',
      sessionVersion: 2,
      displayName: 'أحمد',
      isOwner: true,
      hasPassword: true,
      googleLinked: false,
      googleEmail: null,
      lastSeenAt: null,
      authMode: 'bearer' as const,
      deviceTokenId: DEVICE_A_ID,
      reauthVerifiedUntil: null,
    };
    const authUserB = { ...authUserA, deviceTokenId: DEVICE_B_ID };

    // (a) Interleave POST /api/alarms/ack during GET cache-miss DB read
    let releaseSelect!: () => void;
    const selectBlocker = new Promise<void>((resolve) => {
      releaseSelect = resolve;
    });
    let selectStarted!: () => void;
    const selectStartedPromise = new Promise<void>((resolve) => {
      selectStarted = resolve;
    });

    const mockRace = makeWorkspaceSupabaseMock({
      onAlarmAckSelect: async () => {
        selectStarted();
        await selectBlocker;
      },
    });

    const alarmKey = 'period:fajr:2026-06-15|snooze:0';
    // Kick off GET (misses cache, pauses inside DB SELECT where row does not exist yet)
    const slowGetPromise = checkAlarmAckStatus({
      supabase: mockRace.client,
      user: authUserB,
      alarmKey,
    });
    await selectStartedPromise;

    // Concurrent POST from Device A commits and caches acked: true
    await recordAlarmAck({
      supabase: mockRace.client,
      user: authUserA,
      alarmKey,
      action: 'dismissed',
    });

    // Release slow GET; its DB read resolves AFTER POST, but even if it saw null, CAS MUST NOT overwrite the positive cache!
    releaseSelect();
    await slowGetPromise;

    // Immediate subsequent poll MUST observe acked: true from cache with 0 DB calls
    mockRace.resetDbCalls();
    const afterRace = await checkAlarmAckStatus({
      supabase: mockRace.client,
      user: authUserB,
      alarmKey,
    });
    expect(mockRace.getDbCalls()).toBe(0);
    expect(afterRace.acked).toBe(true);
    expect(afterRace.ackedByOtherDevice).toBe(true);
    expect(afterRace.action).toBe('dismissed');

    // (b) MIDNIGHT rollover expires BOTH widget 304 fast path AND cached completedPeriodKeys
    resetWidgetCacheForTests({ bootId: 'boot3333' });
    const mockRollover = makeWorkspaceSupabaseMock({ rolloverMode: 'MIDNIGHT' });
    // 2026-06-15 23:55 Cairo = 20:55 UTC (5 minutes before midnight rollover; no period boundary at 00:00)
    const beforeMidnightMs = Date.parse('2026-06-15T20:55:00Z');
    const afterMidnightMs = Date.parse('2026-06-15T21:00:01Z');

    const snap = await loadUnifiedWidgetSnapshot({
      supabase: mockRollover.client,
      userId: USER_ID,
      nowMs: beforeMidnightMs,
    });

    // Before midnight: 304 hits
    expect(
      tryResolveWidgetSnapshot304({
        userId: USER_ID,
        ifNoneMatchHeader: snap.etag,
        nowMs: beforeMidnightMs + 60_000,
      }).hit,
    ).toBe(true);

    // At 00:00:01 local (after midnight): 304 MUST miss!
    expect(
      tryResolveWidgetSnapshot304({
        userId: USER_ID,
        ifNoneMatchHeader: snap.etag,
        nowMs: afterMidnightMs,
      }).hit,
    ).toBe(false);

    // And checkAlarmAckStatus with periodKey AFTER midnight MUST re-query DB instead of returning stale Day D completedPeriodKeys
    mockRollover.resetDbCalls();
    await checkAlarmAckStatus({
      supabase: mockRollover.client,
      user: authUserA,
      alarmKey: 'period:fajr:2026-06-16|snooze:0',
      periodKey: `2026-06-16:${FAJR_PERIOD_ID}`,
      nowMs: afterMidnightMs,
    });
    expect(mockRollover.getDbCalls()).toBeGreaterThan(1);
  });
});
