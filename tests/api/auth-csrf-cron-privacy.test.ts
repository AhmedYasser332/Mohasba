import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as auditLogsGet } from '@/app/api/audit-logs/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { GET as bootstrapGet } from '@/app/api/bootstrap/route';
import { POST as initPost } from '@/app/api/bootstrap/init/route';
import { GET as cronGet, POST as cronPost } from '@/app/api/cron/tick/route';
import { GET as exportGet } from '@/app/api/export/route';
import { GET as healthGet } from '@/app/api/health/route';
import { POST as logoutPost } from '@/app/api/logout/route';
import { PATCH as settingsPatch } from '@/app/api/settings/route';
import { POST as syncPost } from '@/app/api/sync/route';
import { POST as unlockPost } from '@/app/api/unlock/route';
import { resolveActiveWindow } from '@/domain/prayer-engine';
import {
  buildStarterPack,
  STARTER_PACK_ACTION_IDS,
  STARTER_PACK_PERIOD_IDS,
} from '@/domain/starter-pack';
import { deriveUserScopedUuid, scopeBundleForUser } from '@/domain/uuid-scope';
import { loadRuntimeConfig } from '@/server/config';
import {
  sanitizeAuditContext,
  writeAuditLog,
} from '@/server/observability/logger';
import { runCronTick } from '@/server/services/cron/cron-runner';
import {
  configureMultiUserTestEnv,
  extractCookiePair,
  makeAuthedGetRequest,
  makeAuthedJsonRequest,
  makeGetRequest,
  makeJsonRequest,
  registerTestUser,
  restoreEnv,
  snapshotEnv,
  TEST_INVITE_CODE,
  TEST_ORIGIN,
  type EnvSnapshot,
} from '../helpers/api-test-client';
import { createTestAdminClient, resetTestDb } from '../helpers/reset-test-db';

describe('Slice 2 + Multi-User: Auth, Fail-Closed 503, Rate-Limit, CSRF, Cron & Privacy', () => {
  const admin = createTestAdminClient();
  let envSnap: EnvSnapshot;

  beforeAll(() => {
    envSnap = snapshotEnv();
  });

  afterAll(async () => {
    await resetTestDb();
    restoreEnv(envSnap);
  });

  beforeEach(async () => {
    await resetTestDb();
    configureMultiUserTestEnv();
  });

  it('fails closed (503 SETUP_INCOMPLETE) in production when SESSION_SECRET is unset or too short, and retires /api/unlock (410)', async () => {
    const retiredRes = await unlockPost(
      makeJsonRequest('/api/unlock', 'POST', { passcode: 'legacy' }),
    );
    expect(retiredRes.status).toBe(410);
    const retiredBody = (await retiredRes.json()) as {
      error: { code: string };
    };
    expect(retiredBody.error.code).toBe('LEGACY_AUTH_RETIRED');

    const env = process.env as Record<string, string | undefined>;
    env.NODE_ENV = 'production';
    delete env.SESSION_SECRET;

    // Health stays 200
    const healthRes = await healthGet(makeGetRequest('/api/health'));
    expect(healthRes.status).toBe(200);

    const bootRes = await bootstrapGet(makeGetRequest('/api/bootstrap'));
    expect(bootRes.status).toBe(503);
    const bootErr = (await bootRes.json()) as { error: { code: string } };
    expect(bootErr.error.code).toBe('SETUP_INCOMPLETE');

    const loginRes = await loginPost(
      makeJsonRequest('/api/auth/login', 'POST', {
        username: 'ahmed',
        password: 'password123',
      }),
    );
    expect(loginRes.status).toBe(503);
  });

  it('completes register -> v2 cookie -> authenticated route -> logout -> 401 AUTH_REQUIRED -> login round-trip', async () => {
    const unauthBoot = await bootstrapGet(makeGetRequest('/api/bootstrap'));
    expect(unauthBoot.status).toBe(401);
    expect(
      ((await unauthBoot.json()) as { error: { code: string } }).error.code,
    ).toBe('AUTH_REQUIRED');

    const regRes = await registerPost(
      makeJsonRequest('/api/auth/register', 'POST', {
        username: 'auth_tester',
        password: 'password123',
        invite_code: TEST_INVITE_CODE,
      }),
    );
    expect(regRes.status).toBe(201);
    const setCookie = regRes.headers.get('set-cookie');
    expect(setCookie).toContain('mohasba_session=v2.');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=15552000');

    const cookiePair = extractCookiePair(setCookie);

    const authBoot = await bootstrapGet(
      makeAuthedGetRequest('/api/bootstrap', cookiePair),
    );
    expect(authBoot.status).toBe(200);
    const bootBody = (await authBoot.json()) as {
      user: { username: string };
    };
    expect(bootBody.user.username).toBe('auth_tester');

    const logoutRes = await logoutPost(
      makeAuthedJsonRequest('/api/logout', 'POST', cookiePair),
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    // Without cookie after logout -> 401 AUTH_REQUIRED
    const afterLogout = await bootstrapGet(makeGetRequest('/api/bootstrap'));
    expect(afterLogout.status).toBe(401);

    // Login again succeeds
    const loginRes = await loginPost(
      makeJsonRequest('/api/auth/login', 'POST', {
        username: 'auth_tester',
        password: 'password123',
      }),
    );
    expect(loginRes.status).toBe(200);
    const loginCookie = extractCookiePair(loginRes.headers.get('set-cookie'));
    const reAuthBoot = await bootstrapGet(
      makeAuthedGetRequest('/api/bootstrap', loginCookie),
    );
    expect(reAuthBoot.status).toBe(200);
  });

  it('enforces per-(IP, username) 429 lockout after 5 login failures without locking a second IP', async () => {
    await registerTestUser('lock_user', 'correct-pass-123');

    const ip1 = '203.0.113.10';
    const ip2 = '203.0.113.11';

    for (let i = 0; i < 4; i += 1) {
      const res = await loginPost(
        makeJsonRequest(
          '/api/auth/login',
          'POST',
          { username: 'lock_user', password: 'wrong-password' },
          { 'cf-connecting-ip': ip1 },
        ),
      );
      expect(res.status).toBe(401);
    }

    // 5th failure triggers 429 lockout for IP 1 + lock_user
    const fifthRes = await loginPost(
      makeJsonRequest(
        '/api/auth/login',
        'POST',
        { username: 'lock_user', password: 'wrong-password' },
        { 'cf-connecting-ip': ip1 },
      ),
    );
    expect(fifthRes.status).toBe(429);
    expect(Number(fifthRes.headers.get('retry-after'))).toBeGreaterThan(0);

    // Even the correct password from IP 1 stays locked out during cooldown
    const lockedRes = await loginPost(
      makeJsonRequest(
        '/api/auth/login',
        'POST',
        { username: 'lock_user', password: 'correct-pass-123' },
        { 'cf-connecting-ip': ip1 },
      ),
    );
    expect(lockedRes.status).toBe(429);

    // 2nd IP is NOT locked out and logs in cleanly
    const ip2Res = await loginPost(
      makeJsonRequest(
        '/api/auth/login',
        'POST',
        { username: 'lock_user', password: 'correct-pass-123' },
        { 'cf-connecting-ip': ip2 },
      ),
    );
    expect(ip2Res.status).toBe(200);
  });

  it('rejects cross-origin and invalid Content-Type mutating requests with 403 CSRF_REJECTED', async () => {
    const { cookie: cookiePair } = await registerTestUser(
      'csrf_user',
      'password123',
    );

    const crossOriginSync = await syncPost(
      new Request(`${TEST_ORIGIN}/api/sync`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
          cookie: cookiePair,
        },
        body: JSON.stringify({ device_id: crypto.randomUUID(), mutations: [] }),
      }),
    );
    expect(crossOriginSync.status).toBe(403);
    expect(
      ((await crossOriginSync.json()) as { error: { code: string } }).error
        .code,
    ).toBe('CSRF_REJECTED');

    const wrongCtSync = await syncPost(
      new Request(`${TEST_ORIGIN}/api/sync`, {
        method: 'POST',
        headers: {
          'content-type': 'text/plain',
          origin: TEST_ORIGIN,
          cookie: cookiePair,
        },
        body: '{}',
      }),
    );
    expect(wrongCtSync.status).toBe(403);
  });

  it('guards /api/cron/tick (GET 405, unset 503, bad token 401) and runs idempotent anti-flood per-user ntfy dispatch', async () => {
    // GET -> 405
    const getRes = await cronGet(makeGetRequest('/api/cron/tick'));
    expect(getRes.status).toBe(405);

    // Bad token -> 401
    const badCron = await cronPost(
      new Request(`${TEST_ORIGIN}/api/cron/tick`, {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-token' },
      }),
    );
    expect(badCron.status).toBe(401);

    // Unset CRON_SECRET -> 503
    const savedCron = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    const unsetCron = await cronPost(
      new Request(`${TEST_ORIGIN}/api/cron/tick`, {
        method: 'POST',
        headers: { authorization: 'Bearer anything' },
      }),
    );
    expect(unsetCron.status).toBe(503);
    process.env.CRON_SECRET = savedCron;

    // Register user, seed starter pack, and configure per-user DB ntfy topic URL
    const { user, cookie: cookiePair } = await registerTestUser(
      'cron_user',
      'password123',
    );

    await initPost(
      makeAuthedJsonRequest('/api/bootstrap/init', 'POST', cookiePair, {
        mode: 'starter_pack',
        active_from: '2026-10-01',
      }),
    );
    await settingsPatch(
      makeAuthedJsonRequest('/api/settings', 'PATCH', cookiePair, {
        ntfy_master_enabled: true,
        ntfy_topic_url: 'https://ntfy.sh/test-private-topic-0001',
        quiet_start_hhmm: null,
        quiet_end_hhmm: null,
        backup_reminder_enabled: false,
        digest_enabled: false,
      }),
    );

    // Valid POST /api/cron/tick executes keep-alive + daily prune
    const liveTickRes = await cronPost(
      new Request(`${TEST_ORIGIN}/api/cron/tick`, {
        method: 'POST',
        headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      }),
    );
    expect(liveTickRes.status).toBe(200);
    const liveTickBody = (await liveTickRes.json()) as {
      ok: boolean;
      pruned: boolean;
    };
    expect(liveTickBody.ok).toBe(true);
    expect(liveTickBody.pruned).toBe(true);

    // Clear any wall-clock dispatches triggered by the live POST above so the injected-clock check is 100% deterministic at any hour
    await admin
      .from('reminder_dispatches')
      .delete()
      .neq('id', '00000000-0000-0000-0000-000000000000');

    // Deterministic ntfy anti-flood + idempotency check via runCronTick with injected `now` & mock fetch
    const { data: settingsRow } = await admin
      .from('app_settings')
      .select('*')
      .eq('user_id', user.id)
      .single();
    const scopedBundle = scopeBundleForUser(
      buildStarterPack('2026-10-01'),
      user.id,
    );
    const middayUtc = Date.parse('2026-11-21T11:30:00.000Z');
    const resolved = resolveActiveWindow(
      middayUtc,
      scopedBundle.periods,
      settingsRow,
    );
    const activePeriodWindow =
      resolved.primaryWindow ?? resolved.activeWindows[0]!;
    expect(activePeriodWindow).toBeDefined();

    // Pick instant 10 minutes before window end (inside pre_expiry 25m window!)
    const insideTriggerMs = activePeriodWindow.endInstant - 10 * 60_000;
    const sentRequests: Array<{ url: string; body: string; click?: string }> =
      [];
    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      sentRequests.push({
        url: String(input),
        body: String(init?.body ?? ''),
        click: headers.get('Click') ?? undefined,
      });
      return new Response('ok', { status: 200 });
    };

    const config = loadRuntimeConfig();

    // First tick inside [triggerInstant, endInstant) -> dispatches 1 reminder with deep link
    const tick1 = await runCronTick(config, admin, {
      now: insideTriggerMs,
      fetchImpl: mockFetch,
    });
    expect(tick1.failed_count).toBe(0);
    expect(tick1.dispatched_count).toBe(1);
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]?.click).toContain(
      `/?period=${activePeriodWindow.periodId}&date=${activePeriodWindow.islamicDate}`,
    );

    // Second tick in the same window -> idempotent cap skips duplicate dispatch!
    const tick2 = await runCronTick(config, admin, {
      now: insideTriggerMs + 60_000,
      fetchImpl: mockFetch,
    });
    expect(tick2.dispatched_count).toBe(0);
    expect(sentRequests).toHaveLength(1);

    // Tick AFTER endInstant -> anti-flood bound skips expired window!
    const afterExpiryMs = activePeriodWindow.endInstant + 1000;
    await admin
      .from('reminder_dispatches')
      .delete()
      .neq('id', deriveUserScopedUuid(user.id, STARTER_PACK_PERIOD_IDS.FAJR));
    await runCronTick(config, admin, {
      now: afterExpiryMs,
      fetchImpl: mockFetch,
    });
    expect(
      sentRequests
        .slice(1)
        .some((r) => r.click?.includes(`period=${activePeriodWindow.periodId}`)),
    ).toBe(false);
  });

  it('scrubs all secrets and raw user note text from audit_logs, GET /api/audit-logs, and GET /api/export', async () => {
    const scrubbed = sanitizeAuditContext({
      passcode: 'my-secret-passcode',
      password_hash: 'pbkdf2_sha256$100000$aa$bb',
      invite_code: TEST_INVITE_CODE,
      current_password: 'old-pw-secret',
      new_password: 'new-pw-secret',
      cron_secret: 'secret-cron',
      authorization: 'Bearer top-secret-token',
      topic_url: 'https://ntfy.sh/private',
      service_role_key: 'service-role-xyz',
      note: 'ملاحظة خاصة في قيام الليل',
      nested: {
        note: 'nested private note',
        cookie: 'mohasba_session=abc',
      },
      safe_count: 3,
    });

    const scrubbedStr = JSON.stringify(scrubbed);
    expect(scrubbedStr).not.toContain('my-secret-passcode');
    expect(scrubbedStr).not.toContain('pbkdf2_sha256');
    expect(scrubbedStr).not.toContain(TEST_INVITE_CODE);
    expect(scrubbedStr).not.toContain('old-pw-secret');
    expect(scrubbedStr).not.toContain('new-pw-secret');
    expect(scrubbedStr).not.toContain('secret-cron');
    expect(scrubbedStr).not.toContain('top-secret-token');
    expect(scrubbedStr).not.toContain('https://ntfy.sh/private');
    expect(scrubbedStr).not.toContain('service-role-xyz');
    expect(scrubbedStr).not.toContain('ملاحظة خاصة');
    expect(scrubbedStr).not.toContain('nested private note');
    expect(scrubbed).toMatchObject({
      has_note: true,
      note_length: 'ملاحظة خاصة في قيام الليل'.length,
      safe_count: 3,
    });

    const { user, cookie: cookiePair } = await registerTestUser(
      'privacy_user',
      'my-super-secret-pw',
    );

    await writeAuditLog(admin, {
      user_id: user.id,
      level: 'INFO',
      category: 'SYNC',
      event_name: 'privacy_check',
      summary: 'Testing audit scrubbing',
      context: {
        note: 'شعور خاص بالخشوع',
        authorization: 'Bearer super-secret-jwt',
      },
    });

    await initPost(
      makeAuthedJsonRequest('/api/bootstrap/init', 'POST', cookiePair, {
        mode: 'starter_pack',
        active_from: '2026-10-01',
      }),
    );

    await settingsPatch(
      makeAuthedJsonRequest('/api/settings', 'PATCH', cookiePair, {
        ntfy_topic_url: 'https://ntfy.sh/test-private-topic-0001',
      }),
    );

    const fajrFardId = deriveUserScopedUuid(
      user.id,
      STARTER_PACK_ACTION_IDS.FAJR_FARD,
    );

    // Sync a log with personal note
    await syncPost(
      makeAuthedJsonRequest('/api/sync', 'POST', cookiePair, {
        device_id: crypto.randomUUID(),
        mutations: [
          {
            mutation_id: crypto.randomUUID(),
            device_id: crypto.randomUUID(),
            parent_mutation_id: null,
            action_id: fajrFardId,
            log_date: '2026-11-20',
            base_row_version: null,
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            client_target_version_id: null,
            note: 'تأثر خاص بالدعاء',
            note_updated_at: '2026-11-20T05:00:00.000Z',
            client_updated_at: '2026-11-20T05:00:00.000Z',
          },
        ],
      }),
    );

    const auditRes = await auditLogsGet(
      makeAuthedGetRequest('/api/audit-logs?limit=20', cookiePair),
    );
    expect(auditRes.status).toBe(200);
    const auditText = await auditRes.text();
    expect(auditText).not.toContain('شعور خاص بالخشوع');
    expect(auditText).not.toContain('super-secret-jwt');
    expect(auditText).not.toContain('تأثر خاص بالدعاء');
    expect(auditText).not.toContain('my-super-secret-pw');

    const exportRes = await exportGet(
      makeAuthedGetRequest('/api/export', cookiePair),
    );
    expect(exportRes.status).toBe(200);
    const exportText = await exportRes.text();
    expect(exportText).not.toContain('my-super-secret-pw');
    expect(exportText).not.toContain(process.env.CRON_SECRET!);
    expect(exportText).not.toContain('test-private-topic-0001');
  });
});
