import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadTestEnv } from '../helpers/load-env';
import {
  assertSafeTestDatabase,
  createTestAdminClient,
  resetTestDb,
  seedTestUser,
} from '../helpers/reset-test-db';

loadTestEnv();

describe('Slice 0 + Multi-User 0006: mohasba-test schema, tenant composite FKs & PostgREST security lockdown', () => {
  const { supabaseUrl } = assertSafeTestDatabase();
  const admin = createTestAdminClient();
  const anonKey = process.env.SUPABASE_ANON_KEY_FOR_TESTS?.trim();
  const dummyUserId = '00000000-0000-4000-8000-000000000099';

  beforeAll(async () => {
    await resetTestDb();
  });

  afterAll(async () => {
    await resetTestDb();
  });

  describe('Direct PostgREST anon access lockdown', () => {
    const anonHeaders = () => {
      if (!anonKey) {
        throw new Error('SUPABASE_ANON_KEY_FOR_TESTS is required for anon checks');
      }
      return {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        'Content-Type': 'application/json',
      };
    };

    it('rejects anon GET on all public tables', async () => {
      const tables = [
        'app_settings',
        'periods',
        'actions',
        'target_versions',
        'daily_logs',
        'applied_mutations',
        'reminder_dispatches',
        'audit_logs',
        'unlock_rate_limits',
        'users',
        'system_state',
        'push_subscriptions',
        'invite_codes',
        'password_reset_tokens',
        'announcements',
        'user_notifications',
        'user_announcement_reads',
        'user_recovery_codes',
        'device_tokens',
        'oauth_native_flows',
        'alarm_rules',
      ];
      for (const table of tables) {
        const res = await fetch(`${supabaseUrl}/rest/v1/${table}?select=*`, {
          method: 'GET',
          headers: anonHeaders(),
        });
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        expect(res.ok).toBe(false);
        expect([401, 403]).toContain(res.status);
        if (body.code) {
          expect(body.code).toBe('42501');
        }
      }
    });

    it('rejects anon POST on all service_role RPCs', async () => {
      const rpcCases: Array<{ fn: string; payload: Record<string, unknown> }> = [
        {
          fn: 'commit_sync_batch',
          payload: { p_user_id: dummyUserId, p_items: [] },
        },
        {
          fn: 'trim_audit_logs_if_needed',
          payload: {},
        },
        {
          fn: 'delete_action_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_action_id: '00000000-0000-4000-8000-000000000001',
            p_force: false,
          },
        },
        {
          fn: 'delete_period_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_period_id: '00000000-0000-4000-8000-000000000001',
            p_force: false,
          },
        },
        {
          fn: 'reset_workspace_atomic',
          payload: { p_user_id: dummyUserId },
        },
        {
          fn: 'record_unlock_failure_atomic',
          payload: {
            p_ip_hash: 'anon-lockdown-probe',
            p_now: '2026-11-28T00:00:00.000Z',
            p_window_ms: 60_000,
            p_max_attempts: 5,
            p_lock_ms: 60_000,
          },
        },
        {
          fn: 'create_user_with_settings_atomic_v2',
          payload: {
            p_username: 'anon_evil',
            p_password_hash: 'pbkdf2_sha256$600000$00$00',
            p_display_name: null,
            p_google_sub: null,
            p_google_email: null,
            p_invite_code_id: null,
            p_enforce_max_users: true,
            p_initial_changelog_version: null,
            p_auth_method: 'password',
            p_enforce_registration_policy: true,
            p_used_env_invite_fallback: false,
          },
        },
        {
          fn: 'upsert_import_entities_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_periods: [],
            p_actions: [],
            p_target_versions: [],
            p_alarm_rules: [],
            p_replace_alarm_rules: false,
          },
        },
        {
          fn: 'issue_device_token_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_token_id: '00000000-0000-4000-8000-000000000001',
            p_token_hash: '0'.repeat(64),
            p_session_version: 1,
            p_device_label: 'Anon',
            p_platform: 'android',
            p_client_version: '2.2.0',
            p_expires_at: '2027-01-01T00:00:00.000Z',
            p_max_active: 20,
          },
        },
        {
          fn: 'advance_session_and_prune_devices_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_expected_version: 1,
          },
        },
        {
          fn: 'create_alarm_rule_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_rule: {},
          },
        },
        {
          fn: 'consume_oauth_native_ticket_atomic',
          payload: {
            p_ticket_hash: '0'.repeat(64),
            p_computed_challenge: 'a'.repeat(43),
            p_pending_token_hash: '1'.repeat(64),
          },
        },
        {
          fn: 'complete_oauth_native_register_atomic',
          payload: {
            p_pending_token_hash: '1'.repeat(64),
            p_computed_challenge: 'a'.repeat(43),
            p_username: 'anon_evil',
          },
        },
        {
          fn: 'delete_user_account_atomic',
          payload: { p_user_id: dummyUserId },
        },
        {
          fn: 'increment_workspace_epoch_atomic',
          payload: { p_user_id: dummyUserId },
        },
        {
          fn: 'claim_cron_lease_atomic',
          payload: {
            p_holder: 'anon-probe',
            p_ttl_seconds: 90,
          },
        },
        {
          fn: 'release_cron_lease_atomic',
          payload: { p_holder: 'anon-probe' },
        },
        {
          fn: 'fetch_daily_logs_by_cells',
          payload: {
            p_user_id: dummyUserId,
            p_cells: [],
          },
        },
        {
          fn: 'probe_import_ownership',
          payload: {
            p_user_id: dummyUserId,
            p_period_ids: [],
            p_action_ids: [],
            p_tv_ids: [],
          },
        },
        {
          fn: 'run_daily_maintenance_batch',
          payload: {
            p_batch_limit: 100,
          },
        },
        {
          fn: 'reorder_schema_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_target: 'periods',
            p_items: [],
          },
        },
        {
          fn: 'update_target_version_if_unreferenced_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_id: '00000000-0000-4000-8000-000000000001',
            p_patch: {},
          },
        },
        {
          fn: 'consume_recovery_code_and_reset_password_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_code_hash: '0'.repeat(64),
            p_new_password_hash: 'pbkdf2_sha256$600000$00$00',
          },
        },
        {
          fn: 'replace_user_recovery_codes_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_code_hashes: [],
          },
        },
        {
          fn: 'upsert_import_daily_logs_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_rows: [],
          },
        },
        {
          fn: 'consume_reset_token_and_reset_password_atomic',
          payload: {
            p_user_id: dummyUserId,
            p_token_hash: '0'.repeat(64),
            p_new_password_hash: 'pbkdf2_sha256$600000$00$00',
          },
        },
      ];

      for (const { fn, payload } of rpcCases) {
        const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${fn}`, {
          method: 'POST',
          headers: anonHeaders(),
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        expect(res.ok).toBe(false);
        expect([401, 403]).toContain(res.status);
        if (body.code) {
          expect(body.code).toBe('42501');
        }
      }
    });
  });

  describe('SQL 3-valued-logic CHECKs, composite tenant FKs & ON DELETE RESTRICT', () => {
    const periodId = '10000000-0000-4000-8000-000000000001';
    const actionAId = '20000000-0000-4000-8000-000000000001';
    const actionBId = '20000000-0000-4000-8000-000000000002';
    const targetAId = '30000000-0000-4000-8000-000000000001';
    const targetBId = '30000000-0000-4000-8000-000000000002';
    const nowIso = '2026-11-21T12:00:00.000Z';

    let userAId = '';
    let userBId = '';

    beforeAll(async () => {
      const userA = await seedTestUser('schema_user_a', 'password123');
      const userB = await seedTestUser('schema_user_b', 'password123');
      userAId = userA.id;
      userBId = userB.id;

      const { error: pErr } = await admin.from('periods').insert({
        id: periodId,
        user_id: userAId,
        title: 'الفجر',
        side: 'TIME_BOUND',
        sort_order: 1,
        start_anchor: 'FAJR',
        end_anchor: 'SUNRISE',
        active_from: '2026-11-01',
      });
      expect(pErr).toBeNull();

      const { error: aErr } = await admin.from('actions').insert([
        {
          id: actionAId,
          user_id: userAId,
          period_id: periodId,
          title: 'ورد القرآن',
          sort_order: 1,
          supports_percentage: true,
          is_qadaa_eligible: true,
          active_from: '2026-11-01',
        },
        {
          id: actionBId,
          user_id: userAId,
          period_id: periodId,
          title: 'أذكار الصباح',
          sort_order: 2,
          supports_percentage: false,
          is_qadaa_eligible: false,
          active_from: '2026-11-01',
        },
      ]);
      expect(aErr).toBeNull();

      const { error: tErr } = await admin.from('target_versions').insert([
        {
          id: targetAId,
          user_id: userAId,
          action_id: actionAId,
          effective_from: '2026-11-01',
          target_label: '10 صفحات',
          target_value: 10,
          target_unit: 'صفحة',
          direction: 'level_up',
        },
        {
          id: targetBId,
          user_id: userAId,
          action_id: actionBId,
          effective_from: '2026-11-01',
          target_label: 'كاملة',
          direction: 'level_up',
        },
      ]);
      expect(tErr).toBeNull();
    });

    it('rejects (status=NULL, percent_value=50)', async () => {
      const { error } = await admin.from('daily_logs').insert({
        user_id: userAId,
        action_id: actionAId,
        log_date: '2026-11-20',
        status: null,
        percent_value: 50,
        client_updated_at: nowIso,
      });
      expect(error).not.toBeNull();
      expect(error?.code).toBe('23514');
    });

    it('rejects (status=NULL, qadaa_resolved_at=now())', async () => {
      const { error } = await admin.from('daily_logs').insert({
        user_id: userAId,
        action_id: actionAId,
        log_date: '2026-11-20',
        status: null,
        qadaa_resolved_at: nowIso,
        client_updated_at: nowIso,
      });
      expect(error).not.toBeNull();
      expect(error?.code).toBe('23514');
    });

    it('rejects (status=PERCENT, percent_value=NULL)', async () => {
      const { error } = await admin.from('daily_logs').insert({
        user_id: userAId,
        action_id: actionAId,
        log_date: '2026-11-20',
        status: 'PERCENT',
        percent_value: null,
        client_updated_at: nowIso,
      });
      expect(error).not.toBeNull();
      expect(error?.code).toBe('23514');
    });

    it('rejects (availability_override=DISABLED, status=DONE)', async () => {
      const { error } = await admin.from('daily_logs').insert({
        user_id: userAId,
        action_id: actionAId,
        log_date: '2026-11-20',
        availability_override: 'DISABLED',
        status: 'DONE',
        client_updated_at: nowIso,
      });
      expect(error).not.toBeNull();
      expect(error?.code).toBe('23514');
    });

    it('rejects cross-action target_version_id', async () => {
      const { error } = await admin.from('daily_logs').insert({
        user_id: userAId,
        action_id: actionAId,
        log_date: '2026-11-20',
        status: 'DONE',
        target_version_id: targetBId,
        client_updated_at: nowIso,
      });
      expect(error).not.toBeNull();
      expect(error?.code).toBe('23503');
    });

    it('enforces cross-tenant composite FK isolation at SQL level (23503)', async () => {
      // User B cannot attach an action to User A's period
      const { error: crossPeriodErr } = await admin.from('actions').insert({
        id: '20000000-0000-4000-8000-000000000099',
        user_id: userBId,
        period_id: periodId,
        title: 'Cross-tenant action',
        sort_order: 1,
        active_from: '2026-11-01',
      });
      expect(crossPeriodErr).not.toBeNull();
      expect(crossPeriodErr?.code).toBe('23503');

      // User B cannot attach a target_version to User A's action
      const { error: crossTargetErr } = await admin
        .from('target_versions')
        .insert({
          id: '30000000-0000-4000-8000-000000000099',
          user_id: userBId,
          action_id: actionAId,
          effective_from: '2026-11-02',
          target_label: 'Cross-tenant target',
          direction: 'level_up',
        });
      expect(crossTargetErr).not.toBeNull();
      expect(crossTargetErr?.code).toBe('23503');

      // User B cannot insert a daily_log referencing User A's action
      const { error: crossLogErr } = await admin.from('daily_logs').insert({
        user_id: userBId,
        action_id: actionAId,
        log_date: '2026-11-22',
        status: 'DONE',
        client_updated_at: nowIso,
      });
      expect(crossLogErr).not.toBeNull();
      expect(crossLogErr?.code).toBe('23503');
    });

    it('blocks DELETE on a log-referenced target_version (ON DELETE RESTRICT)', async () => {
      const { error: insertErr } = await admin.from('daily_logs').insert({
        user_id: userAId,
        action_id: actionAId,
        log_date: '2026-11-21',
        status: 'DONE',
        target_version_id: targetAId,
        client_updated_at: nowIso,
      });
      expect(insertErr).toBeNull();

      const { error: delErr } = await admin
        .from('target_versions')
        .delete()
        .eq('id', targetAId);
      expect(delErr).not.toBeNull();
      expect(delErr?.code).toBe('23503');
    });

    it('enforces per-user UNIQUE NULLS NOT DISTINCT on reminder_dispatches without cross-user collision', async () => {
      const { error: firstErr } = await admin.from('reminder_dispatches').insert({
        user_id: userAId,
        period_id: null,
        islamic_date: '2026-11-21',
        reminder_kind: 'nightly_digest',
        dispatch_status: 'sent',
      });
      expect(firstErr).toBeNull();

      // Same user duplicate -> 23505
      const { error: dupErr } = await admin.from('reminder_dispatches').insert({
        user_id: userAId,
        period_id: null,
        islamic_date: '2026-11-21',
        reminder_kind: 'nightly_digest',
        dispatch_status: 'sending',
      });
      expect(dupErr).not.toBeNull();
      expect(dupErr?.code).toBe('23505');

      // Different user same date + nightly_digest -> succeeds!
      const { error: otherUserErr } = await admin
        .from('reminder_dispatches')
        .insert({
          user_id: userBId,
          period_id: null,
          islamic_date: '2026-11-21',
          reminder_kind: 'nightly_digest',
          dispatch_status: 'sent',
        });
      expect(otherUserErr).toBeNull();
    });

    it('reads per-user app_settings, runs trim_audit_logs_if_needed, and enforces 0002 CHECKs', async () => {
      const { data: settings, error: sErr } = await admin
        .from('app_settings')
        .select('user_id, rollover_mode, iana_timezone, week_start_day')
        .eq('user_id', userAId)
        .single();
      expect(sErr).toBeNull();
      expect(settings).toMatchObject({
        user_id: userAId,
        rollover_mode: 'FAJR',
        iana_timezone: 'Africa/Cairo',
        week_start_day: 6,
      });

      const { data: trimRes, error: trimErr } = await admin.rpc(
        'trim_audit_logs_if_needed',
      );
      expect(trimErr).toBeNull();
      expect(trimRes).toMatchObject({
        deleted_count: 0,
      });

      const { error: badSchemeErr } = await admin
        .from('app_settings')
        .update({ ntfy_topic_url: 'http://ntfy.sh/insecure-topic' })
        .eq('user_id', userAId);
      expect(badSchemeErr).not.toBeNull();
      expect(badSchemeErr?.code).toBe('23514');

      const { error: badHomeErr } = await admin
        .from('app_settings')
        .update({ default_home_view: 'invalid_view' })
        .eq('user_id', userAId);
      expect(badHomeErr).not.toBeNull();
      expect(badHomeErr?.code).toBe('23514');

      const { error: badEnterErr } = await admin
        .from('app_settings')
        .update({ enter_key_mode: 'invalid_enter_mode' })
        .eq('user_id', userAId);
      expect(badEnterErr).not.toBeNull();
      expect(badEnterErr?.code).toBe('23514');

      const { error: badShortcutsErr } = await admin
        .from('app_settings')
        .update({ keyboard_shortcuts: [] })
        .eq('user_id', userAId);
      expect(badShortcutsErr).not.toBeNull();
      expect(badShortcutsErr?.code).toBe('23514');
    });
  });
});
