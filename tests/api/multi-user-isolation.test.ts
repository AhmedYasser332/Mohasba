import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as actionsPost } from '@/app/api/actions/route';
import {
  DELETE as actionDelete,
  PATCH as actionPatch,
} from '@/app/api/actions/[id]/route';
import { GET as auditLogsGet } from '@/app/api/audit-logs/route';
import { POST as changePasswordPost } from '@/app/api/auth/change-password/route';
import { POST as loginPost } from '@/app/api/auth/login/route';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { GET as bootstrapGet } from '@/app/api/bootstrap/route';
import { POST as initPost } from '@/app/api/bootstrap/init/route';
import { POST as resetPost } from '@/app/api/bootstrap/reset/route';
import { GET as exportGet } from '@/app/api/export/route';
import { POST as importPost } from '@/app/api/import/route';
import { GET as logsGet } from '@/app/api/logs/route';
import {
  DELETE as periodDelete,
  PATCH as periodPatch,
} from '@/app/api/periods/[id]/route';
import { POST as reorderPost } from '@/app/api/schema/reorder/route';
import { PATCH as settingsPatch } from '@/app/api/settings/route';
import { POST as ntfyRevealPost } from '@/app/api/settings/ntfy-reveal/route';
import { POST as syncPost } from '@/app/api/sync/route';
import { POST as targetVersionsPost } from '@/app/api/target-versions/route';
import {
  DELETE as targetVersionDelete,
  PATCH as targetVersionPatch,
} from '@/app/api/target-versions/[id]/route';
import type {
  Action,
  DailyLog,
  ExportSnapshot,
  Period,
  SyncResultItem,
  TargetVersion,
} from '@/domain/types';
import { loadRuntimeConfig } from '@/server/config';
import { runCronTick } from '@/server/services/ntfy-dispatcher';
import {
  configureMultiUserTestEnv,
  extractCookiePair,
  loginTestUser,
  makeAuthedGetRequest,
  makeAuthedJsonRequest,
  makeJsonRequest,
  registerTestUser,
  restoreEnv,
  snapshotEnv,
  TEST_INVITE_CODE,
  type EnvSnapshot,
} from '../helpers/api-test-client';
import { createTestAdminClient, resetTestDb } from '../helpers/reset-test-db';

describe('Multi-User Accounts: Registration Gate, Session Revocation, IDOR Matrix, Cross-User Import & Cron Fan-Out', () => {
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

  it('1. Enforces registration invite-code gate, case-insensitive username uniqueness, and per-IP rate limiting', async () => {
    // Unset INVITE_CODE -> 403 REGISTRATION_DISABLED
    const savedInvite = process.env.INVITE_CODE;
    delete process.env.INVITE_CODE;
    const disabledRes = await registerPost(
      makeJsonRequest('/api/auth/register', 'POST', {
        username: 'friend_one',
        password: 'password123',
        invite_code: TEST_INVITE_CODE,
      }),
    );
    expect(disabledRes.status).toBe(403);
    expect(
      ((await disabledRes.json()) as { error: { code: string } }).error.code,
    ).toBe('REGISTRATION_DISABLED');
    process.env.INVITE_CODE = savedInvite;

    // Valid registration -> 201 + v2 cookie + lowercase normalization
    const okRes = await registerPost(
      makeJsonRequest('/api/auth/register', 'POST', {
        username: 'Friend_One',
        password: 'password123',
        invite_code: TEST_INVITE_CODE,
      }),
    );
    expect(okRes.status).toBe(201);
    expect(okRes.headers.get('set-cookie')).toContain('mohasba_session=v2.');
    const okBody = (await okRes.json()) as { user: { id: string; username: string } };
    expect(okBody.user.username).toBe('friend_one');

    // Wrong invite code on existing username -> 403 INVALID_INVITE_CODE (no username enumeration!)
    const wrongInviteExisting = await registerPost(
      makeJsonRequest(
        '/api/auth/register',
        'POST',
        {
          username: 'friend_one',
          password: 'password123',
          invite_code: 'WRONG-CODE',
        },
        { 'cf-connecting-ip': '198.51.100.1' },
      ),
    );
    expect(wrongInviteExisting.status).toBe(403);
    expect(
      ((await wrongInviteExisting.json()) as { error: { code: string } }).error
        .code,
    ).toBe('INVALID_INVITE_CODE');

    // Duplicate username with valid invite code -> 409 USERNAME_TAKEN
    const dupRes = await registerPost(
      makeJsonRequest(
        '/api/auth/register',
        'POST',
        {
          username: 'FRIEND_ONE',
          password: 'password123',
          invite_code: TEST_INVITE_CODE,
        },
        { 'cf-connecting-ip': '198.51.100.2' },
      ),
    );
    expect(dupRes.status).toBe(409);
    expect(
      ((await dupRes.json()) as { error: { code: string } }).error.code,
    ).toBe('USERNAME_TAKEN');

    // Repeated failed registration attempts from same IP -> 429 + Retry-After
    const floodIp = '198.51.100.99';
    let lastStatus = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 12; i += 1) {
      const res = await registerPost(
        makeJsonRequest(
          '/api/auth/register',
          'POST',
          {
            username: `flood_user_${i}`,
            password: 'password123',
            invite_code: 'BAD-INVITE',
          },
          { 'cf-connecting-ip': floodIp },
        ),
      );
      lastStatus = res.status;
      retryAfter = res.headers.get('retry-after');
      if (lastStatus === 429) break;
    }
    expect(lastStatus).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it('2. Revokes all other device sessions immediately on password change while keeping session on wrong current_password', async () => {
    const dev1 = await registerTestUser('multi_dev', 'oldpass123');
    const dev2 = await loginTestUser('multi_dev', 'oldpass123');

    // Wrong password on login -> 401 INVALID_CREDENTIALS
    const badLogin = await loginPost(
      makeJsonRequest('/api/auth/login', 'POST', {
        username: 'multi_dev',
        password: 'wrong-password',
      }),
    );
    expect(badLogin.status).toBe(401);
    expect(
      ((await badLogin.json()) as { error: { code: string } }).error.code,
    ).toBe('INVALID_CREDENTIALS');

    // Both devices work before password change
    expect(
      (await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', dev1.cookie)))
        .status,
    ).toBe(200);
    expect(
      (await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', dev2.cookie)))
        .status,
    ).toBe(200);

    // Wrong current_password -> 401 INVALID_CURRENT_PASSWORD, sessions stay alive
    const wrongCurrent = await changePasswordPost(
      makeAuthedJsonRequest('/api/auth/change-password', 'POST', dev1.cookie, {
        current_password: 'not-the-password',
        new_password: 'newpass456',
      }),
    );
    expect(wrongCurrent.status).toBe(401);
    expect(
      ((await wrongCurrent.json()) as { error: { code: string } }).error.code,
    ).toBe('INVALID_CURRENT_PASSWORD');
    expect(
      (await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', dev1.cookie)))
        .status,
    ).toBe(200);
    expect(
      (await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', dev2.cookie)))
        .status,
    ).toBe(200);

    // Valid password change -> Device 1 gets fresh cookie, Device 2 + old Device 1 cookies immediately 401 AUTH_REQUIRED
    const changeRes = await changePasswordPost(
      makeAuthedJsonRequest('/api/auth/change-password', 'POST', dev1.cookie, {
        current_password: 'oldpass123',
        new_password: 'newpass456',
      }),
    );
    expect(changeRes.status).toBe(200);
    const dev1NewCookie = extractCookiePair(changeRes.headers.get('set-cookie'));

    const dev1NewBoot = await bootstrapGet(
      makeAuthedGetRequest('/api/bootstrap', dev1NewCookie),
    );
    expect(dev1NewBoot.status).toBe(200);

    const dev2Revoked = await bootstrapGet(
      makeAuthedGetRequest('/api/bootstrap', dev2.cookie),
    );
    expect(dev2Revoked.status).toBe(401);
    expect(
      ((await dev2Revoked.json()) as { error: { code: string } }).error.code,
    ).toBe('AUTH_REQUIRED');

    const dev1OldRevoked = await bootstrapGet(
      makeAuthedGetRequest('/api/bootstrap', dev1.cookie),
    );
    expect(dev1OldRevoked.status).toBe(401);

    // Old password login fails; new password login succeeds
    const oldPwLogin = await loginPost(
      makeJsonRequest('/api/auth/login', 'POST', {
        username: 'multi_dev',
        password: 'oldpass123',
      }),
    );
    expect(oldPwLogin.status).toBe(401);

    const newPwLogin = await loginTestUser('multi_dev', 'newpass456');
    expect(newPwLogin.user.username).toBe('multi_dev');
  });

  it('3 & 4. Guarantees zero UUID collisions on identical templates AND blocks the full cross-tenant IDOR matrix', async () => {
    const userA = await registerTestUser('tenant_a', 'password123');
    const userB = await registerTestUser('tenant_b', 'password123');

    // Both onboard with identical level_1 template -> zero UUID collisions!
    const initA = await initPost(
      makeAuthedJsonRequest('/api/bootstrap/init', 'POST', userA.cookie, {
        mode: 'template',
        level: 'level_1',
        active_from: '2026-11-01',
      }),
    );
    expect(initA.status).toBe(200);

    const initB = await initPost(
      makeAuthedJsonRequest('/api/bootstrap/init', 'POST', userB.cookie, {
        mode: 'template',
        level: 'level_1',
        active_from: '2026-11-01',
      }),
    );
    expect(initB.status).toBe(200);

    const bootA = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userA.cookie))
    ).json()) as {
      periods: Period[];
      actions: Action[];
      target_versions: TargetVersion[];
    };
    const bootB = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userB.cookie))
    ).json()) as {
      periods: Period[];
      actions: Action[];
      target_versions: TargetVersion[];
    };

    expect(bootA.periods.length).toBeGreaterThan(0);
    expect(bootA.periods.length).toBe(bootB.periods.length);
    expect(bootA.actions.length).toBe(bootB.actions.length);

    const aPeriodIds = new Set(bootA.periods.map((p) => p.id));
    const aActionIds = new Set(bootA.actions.map((a) => a.id));
    const aTvIds = new Set(bootA.target_versions.map((t) => t.id));

    expect(bootB.periods.every((p) => !aPeriodIds.has(p.id))).toBe(true);
    expect(bootB.actions.every((a) => !aActionIds.has(a.id))).toBe(true);
    expect(bootB.target_versions.every((t) => !aTvIds.has(t.id))).toBe(true);

    // User A configures private ntfy + logs a private note
    const aTimePeriod = bootA.periods.find((p) => p.side === 'TIME_BOUND')!;
    const aAction = bootA.actions[0]!;
    const aTv = bootA.target_versions[0]!;
    const bDailyGroup = bootB.periods.find((p) => p.side === 'DAILY_GROUP')!;

    await settingsPatch(
      makeAuthedJsonRequest('/api/settings', 'PATCH', userA.cookie, {
        ntfy_topic_url: 'https://ntfy.sh/tenant-a-secret-9999',
        ntfy_access_token: 'tk_tenant_a_secret',
      }),
    );

    const syncA = await syncPost(
      makeAuthedJsonRequest('/api/sync', 'POST', userA.cookie, {
        device_id: crypto.randomUUID(),
        expected_user_id: userA.user.id,
        mutations: [
          {
            mutation_id: crypto.randomUUID(),
            device_id: crypto.randomUUID(),
            parent_mutation_id: null,
            action_id: aAction.id,
            log_date: '2026-11-20',
            base_row_version: null,
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            client_target_version_id: null,
            note: 'ملاحظة خاصة بالمستخدم أ فقط',
            note_updated_at: '2026-11-20T06:00:00.000Z',
            client_updated_at: '2026-11-20T06:00:00.000Z',
          },
        ],
      }),
    );
    expect(syncA.status).toBe(200);

    // --- IDOR Attack Matrix by User B against User A's UUIDs ---
    expect(
      (
        await periodPatch(
          makeAuthedJsonRequest(
            `/api/periods/${aTimePeriod.id}`,
            'PATCH',
            userB.cookie,
            { title: 'Hacked' },
          ),
          { params: Promise.resolve({ id: aTimePeriod.id }) },
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await periodDelete(
          makeAuthedJsonRequest(
            `/api/periods/${aTimePeriod.id}?force=true`,
            'DELETE',
            userB.cookie,
          ),
          { params: Promise.resolve({ id: aTimePeriod.id }) },
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await actionPatch(
          makeAuthedJsonRequest(
            `/api/actions/${aAction.id}`,
            'PATCH',
            userB.cookie,
            { title: 'Hacked' },
          ),
          { params: Promise.resolve({ id: aAction.id }) },
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await actionDelete(
          makeAuthedJsonRequest(
            `/api/actions/${aAction.id}?force=true`,
            'DELETE',
            userB.cookie,
          ),
          { params: Promise.resolve({ id: aAction.id }) },
        )
      ).status,
    ).toBe(404);

    // POST /api/actions referencing User A's period_id or bound_time_period_id
    const crossPeriodCreate = await actionsPost(
      makeAuthedJsonRequest('/api/actions', 'POST', userB.cookie, {
        period_id: aTimePeriod.id,
        title: 'IDOR Action',
        active_from: '2026-11-01',
      }),
    );
    expect([400, 404]).toContain(crossPeriodCreate.status);

    const crossBoundCreate = await actionsPost(
      makeAuthedJsonRequest('/api/actions', 'POST', userB.cookie, {
        period_id: bDailyGroup.id,
        bound_time_period_id: aTimePeriod.id,
        title: 'IDOR Bound Action',
        active_from: '2026-11-01',
      }),
    );
    expect([400, 404]).toContain(crossBoundCreate.status);

    // Target version IDOR
    expect(
      (
        await targetVersionsPost(
          makeAuthedJsonRequest('/api/target-versions', 'POST', userB.cookie, {
            action_id: aAction.id,
            effective_from: '2026-11-25',
            target_label: 'IDOR target',
          }),
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await targetVersionPatch(
          makeAuthedJsonRequest(
            `/api/target-versions/${aTv.id}`,
            'PATCH',
            userB.cookie,
            { target_label: 'IDOR edit' },
          ),
          { params: Promise.resolve({ id: aTv.id }) },
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await targetVersionDelete(
          makeAuthedJsonRequest(
            `/api/target-versions/${aTv.id}`,
            'DELETE',
            userB.cookie,
          ),
          { params: Promise.resolve({ id: aTv.id }) },
        )
      ).status,
    ).toBe(404);

    // Reorder IDOR
    const crossReorder = await reorderPost(
      makeAuthedJsonRequest('/api/schema/reorder', 'POST', userB.cookie, {
        target: 'actions',
        items: [{ id: aAction.id, sort_order: 999 }],
      }),
    );
    const crossReorderBody = (await crossReorder.json()) as {
      updated_count?: number;
      failed_ids?: string[];
    };
    if (crossReorder.status === 200) {
      expect(crossReorderBody.updated_count).toBe(0);
      expect(crossReorderBody.failed_ids).toContain(aAction.id);
    } else {
      expect([400, 404]).toContain(crossReorder.status);
    }

    // Sync IDOR: User B submits mutation for User A's action_id -> rejected without existence oracle!
    const unknownActionId = crypto.randomUUID();
    const syncIdorRes = await syncPost(
      makeAuthedJsonRequest('/api/sync', 'POST', userB.cookie, {
        device_id: crypto.randomUUID(),
        mutations: [
          {
            mutation_id: crypto.randomUUID(),
            device_id: crypto.randomUUID(),
            parent_mutation_id: null,
            action_id: aAction.id,
            log_date: '2026-11-20',
            base_row_version: null,
            availability_override: null,
            status: 'MISSED',
            percent_value: null,
            qadaa_resolved_at: null,
            client_target_version_id: null,
            note: null,
            note_updated_at: null,
            client_updated_at: '2026-11-20T07:00:00.000Z',
          },
          {
            mutation_id: crypto.randomUUID(),
            device_id: crypto.randomUUID(),
            parent_mutation_id: null,
            action_id: unknownActionId,
            log_date: '2026-11-20',
            base_row_version: null,
            availability_override: null,
            status: 'MISSED',
            percent_value: null,
            qadaa_resolved_at: null,
            client_target_version_id: null,
            note: null,
            note_updated_at: null,
            client_updated_at: '2026-11-20T07:00:00.000Z',
          },
        ],
      }),
    );
    expect(syncIdorRes.status).toBe(200);
    const syncIdorBody = (await syncIdorRes.json()) as {
      results: SyncResultItem[];
    };
    expect(syncIdorBody.results[0]?.outcome).toBe('rejected');
    expect(syncIdorBody.results[1]?.outcome).toBe('rejected');
    expect(syncIdorBody.results[0]?.error).toBe(`Unknown action_id ${aAction.id}`);
    expect(syncIdorBody.results[1]?.error).toBe(
      `Unknown action_id ${unknownActionId}`,
    );

    // Sync expected_user_id mismatch -> 409 USER_MISMATCH
    const mismatchRes = await syncPost(
      makeAuthedJsonRequest('/api/sync', 'POST', userB.cookie, {
        device_id: crypto.randomUUID(),
        expected_user_id: userA.user.id,
        mutations: [
          {
            mutation_id: crypto.randomUUID(),
            device_id: crypto.randomUUID(),
            parent_mutation_id: null,
            action_id: bootB.actions[0]!.id,
            log_date: '2026-11-20',
            base_row_version: null,
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            client_target_version_id: null,
            note: null,
            note_updated_at: null,
            client_updated_at: '2026-11-20T07:00:00.000Z',
          },
        ],
      }),
    );
    expect(mismatchRes.status).toBe(409);
    expect(
      ((await mismatchRes.json()) as { error: { code: string } }).error.code,
    ).toBe('USER_MISMATCH');

    // Read endpoints strictly isolated
    const bLogsText = await (
      await logsGet(
        makeAuthedGetRequest(
          '/api/logs?from=2026-11-01&to=2026-11-30',
          userB.cookie,
        ),
      )
    ).text();
    expect(bLogsText).not.toContain('ملاحظة خاصة بالمستخدم أ فقط');
    expect(bLogsText).not.toContain(aAction.id);

    const bExportText = await (
      await exportGet(makeAuthedGetRequest('/api/export', userB.cookie))
    ).text();
    expect(bExportText).not.toContain('ملاحظة خاصة بالمستخدم أ فقط');
    expect(bExportText).not.toContain('tenant-a-secret-9999');

    const bRevealRes = await ntfyRevealPost(
      makeAuthedJsonRequest('/api/settings/ntfy-reveal', 'POST', userB.cookie, {}),
    );
    const bRevealText = await bRevealRes.text();
    expect(bRevealText).not.toContain('tenant-a-secret-9999');

    const bAuditText = await (
      await auditLogsGet(
        makeAuthedGetRequest('/api/audit-logs?limit=50', userB.cookie),
      )
    ).text();
    expect(bAuditText).not.toContain(userA.user.id);

    // User B resets their workspace -> User A stays 100% intact!
    const resetB = await resetPost(
      makeAuthedJsonRequest('/api/bootstrap/reset', 'POST', userB.cookie, {
        confirm: 'RESET_WORKSPACE',
      }),
    );
    expect(resetB.status).toBe(200);

    const bootAAfter = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userA.cookie))
    ).json()) as {
      periods: Period[];
      actions: Action[];
      daily_logs: DailyLog[];
    };
    expect(bootAAfter.periods).toHaveLength(bootA.periods.length);
    expect(bootAAfter.actions).toHaveLength(bootA.actions.length);
    expect(bootAAfter.daily_logs).toHaveLength(1);
    expect(bootAAfter.daily_logs[0]?.note).toBe('ملاحظة خاصة بالمستخدم أ فقط');
  });

  it('5. Safely imports User A exported JSON into User B via deterministic remapping and stays idempotent even after User A resets', async () => {
    const userA = await registerTestUser('exporter_a', 'password123');
    const userB = await registerTestUser('importer_b', 'password123');

    await initPost(
      makeAuthedJsonRequest('/api/bootstrap/init', 'POST', userA.cookie, {
        mode: 'template',
        level: 'level_1',
        active_from: '2026-11-01',
      }),
    );

    const bootA = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userA.cookie))
    ).json()) as {
      actions: Action[];
      target_versions: TargetVersion[];
    };
    const quranAction = bootA.actions.find((a) => a.title === 'قراءة القرآن')!;
    const quranTv = bootA.target_versions.find(
      (tv) => tv.action_id === quranAction.id,
    )!;

    await syncPost(
      makeAuthedJsonRequest('/api/sync', 'POST', userA.cookie, {
        device_id: crypto.randomUUID(),
        mutations: [
          {
            mutation_id: crypto.randomUUID(),
            device_id: crypto.randomUUID(),
            parent_mutation_id: null,
            action_id: quranAction.id,
            log_date: '2026-11-18',
            base_row_version: null,
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            client_target_version_id: quranTv.id,
            note: 'نسخة احتياطية للمشاركة',
            note_updated_at: '2026-11-18T12:00:00.000Z',
            client_updated_at: '2026-11-18T12:00:00.000Z',
          },
        ],
      }),
    );

    const snapshot = (await (
      await exportGet(makeAuthedGetRequest('/api/export', userA.cookie))
    ).json()) as ExportSnapshot;
    expect(snapshot.daily_logs).toHaveLength(1);

    // Chunk 1: User B imports User A's schema -> auto-detects cross-tenant collision and remaps deterministically
    const chunk1Res = await importPost(
      makeAuthedJsonRequest('/api/import', 'POST', userB.cookie, {
        schema_version: 1,
        settings: snapshot.settings,
        periods: snapshot.periods,
        actions: snapshot.actions,
        target_versions: snapshot.target_versions,
        daily_logs: [],
      }),
    );
    expect(chunk1Res.status).toBe(200);
    const chunk1Body = (await chunk1Res.json()) as {
      remap_mode: string;
    };
    expect(chunk1Body.remap_mode).toBe('deterministic_user_scope');

    // Chunk 2: User B imports daily_logs WITHOUT even passing remap_mode (tests stateless fallback!)
    const chunk2Res = await importPost(
      makeAuthedJsonRequest('/api/import', 'POST', userB.cookie, {
        schema_version: 1,
        daily_logs: snapshot.daily_logs,
      }),
    );
    expect(chunk2Res.status).toBe(200);

    const bootB1 = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userB.cookie))
    ).json()) as {
      periods: Period[];
      actions: Action[];
      target_versions: TargetVersion[];
      daily_logs: DailyLog[];
    };
    expect(bootB1.periods).toHaveLength(snapshot.periods.length);
    expect(bootB1.actions).toHaveLength(snapshot.actions.length);
    expect(bootB1.target_versions).toHaveLength(snapshot.target_versions.length);
    expect(bootB1.daily_logs).toHaveLength(1);
    expect(bootB1.daily_logs[0]?.note).toBe('نسخة احتياطية للمشاركة');
    // User B's imported action IDs are disjoint from User A's
    expect(bootB1.daily_logs[0]?.action_id).not.toBe(quranAction.id);
    expect(bootB1.daily_logs[0]?.target_version_id).not.toBe(quranTv.id);

    // User A still has their exact untouched data
    const bootAAfterImport = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userA.cookie))
    ).json()) as { daily_logs: DailyLog[] };
    expect(bootAAfterImport.daily_logs).toHaveLength(1);
    expect(bootAAfterImport.daily_logs[0]?.action_id).toBe(quranAction.id);

    // Now User A resets their workspace! User B re-imports the SAME snapshot -> STILL idempotent (0 duplicates)!
    await resetPost(
      makeAuthedJsonRequest('/api/bootstrap/reset', 'POST', userA.cookie, {
        confirm: 'RESET_WORKSPACE',
      }),
    );

    const reImportSchema = await importPost(
      makeAuthedJsonRequest('/api/import', 'POST', userB.cookie, {
        schema_version: 1,
        periods: snapshot.periods,
        actions: snapshot.actions,
        target_versions: snapshot.target_versions,
        daily_logs: snapshot.daily_logs,
      }),
    );
    expect(reImportSchema.status).toBe(200);
    const reImportBody = (await reImportSchema.json()) as {
      remap_mode: string;
    };
    expect(reImportBody.remap_mode).toBe('deterministic_user_scope');

    const bootB2 = (await (
      await bootstrapGet(makeAuthedGetRequest('/api/bootstrap', userB.cookie))
    ).json()) as {
      periods: Period[];
      actions: Action[];
      target_versions: TargetVersion[];
      daily_logs: DailyLog[];
    };
    expect(bootB2.periods).toHaveLength(snapshot.periods.length);
    expect(bootB2.actions).toHaveLength(snapshot.actions.length);
    expect(bootB2.target_versions).toHaveLength(snapshot.target_versions.length);
    expect(bootB2.daily_logs).toHaveLength(1);
  });

  it('6. Runs multi-user Cron fan-out with per-user error isolation, global system_state prune, and zero nightly_digest collisions', async () => {
    const userA = await registerTestUser('cron_fail_user', 'password123');
    const userB = await registerTestUser('cron_ok_user', 'password123');

    const failUrl = 'https://ntfy.sh/cron-user-a-fail-1111';
    const okUrl = 'https://ntfy.sh/cron-user-b-ok-2222';

    for (const [auth, url] of [
      [userA, failUrl],
      [userB, okUrl],
    ] as const) {
      await initPost(
        makeAuthedJsonRequest('/api/bootstrap/init', 'POST', auth.cookie, {
          mode: 'template',
          level: 'level_1',
          active_from: '2026-11-01',
        }),
      );
      await settingsPatch(
        makeAuthedJsonRequest('/api/settings', 'PATCH', auth.cookie, {
          ntfy_master_enabled: true,
          ntfy_topic_url: url,
          digest_enabled: true,
          digest_hhmm: '22:00',
          backup_reminder_enabled: false,
          quiet_start_hhmm: null,
          quiet_end_hhmm: null,
        }),
      );
    }

    const hitUrls: string[] = [];
    const config = loadRuntimeConfig();
    // 2026-11-25 22:10 Africa/Cairo (UTC+2) = 2026-11-25T20:10:00.000Z -> triggers nightly_digest for both users!
    const digestNowMs = Date.parse('2026-11-25T20:10:00.000Z');

    const summary = await runCronTick(config, admin, {
      now: digestNowMs,
      fetchImpl: async (input) => {
        const url = String(input);
        hitUrls.push(url);
        if (url === failUrl) {
          return new Response('upstream failure', { status: 500 });
        }
        return new Response('ok', { status: 200 });
      },
    });

    expect(summary.ok).toBe(true);
    expect(summary.pruned).toBe(true);
    expect(summary.dispatched_count).toBeGreaterThanOrEqual(1);
    expect(summary.failed_count).toBeGreaterThanOrEqual(1);
    expect(hitUrls).toContain(failUrl);
    expect(hitUrls).toContain(okUrl);

    // system_state.last_pruned_date stamped globally
    const { data: sysState } = await admin
      .from('system_state')
      .select('last_pruned_date')
      .eq('id', 1)
      .single();
    expect(sysState?.last_pruned_date).toBe('2026-11-25');

    // Both users got their own reminder_dispatches rows (userB = sent, userA = failed) with zero UNIQUE collision!
    const { data: dispatches } = await admin
      .from('reminder_dispatches')
      .select('user_id, reminder_kind, dispatch_status')
      .eq('reminder_kind', 'nightly_digest');
    expect(dispatches).toHaveLength(2);
    expect(
      dispatches?.find((d) => d.user_id === userA.user.id)?.dispatch_status,
    ).toBe('failed');
    expect(
      dispatches?.find((d) => d.user_id === userB.user.id)?.dispatch_status,
    ).toBe('sent');
  });
});
