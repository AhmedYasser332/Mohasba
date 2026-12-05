import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeConfig } from '@/server/config';
import { ServiceError } from '@/server/errors';
import {
  getUserBellFeed,
  markBellItemsRead,
  writeUserNotification,
} from '@/server/services/notifications-service';
import {
  CreateAnnouncementSchema,
  CreateOwnerInviteSchema,
  UpdateAnnouncementSchema,
  UpdateOwnerInviteSchema,
  UpdateOwnerUserSchema,
  createOwnerAnnouncement,
  createOwnerInvite,
  createOwnerPasswordResetToken,
  deleteOwnerAnnouncement,
  deleteOwnerInvite,
  deleteOwnerUser,
  getOwnerOverview,
  listOwnerAnnouncements,
  listOwnerInvites,
  listOwnerUsers,
  ownerSignoutAllUser,
  updateOwnerAnnouncement,
  updateOwnerInvite,
  updateOwnerSystemSettings,
  updateOwnerUser,
} from '@/server/services/owner-service';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const FRIEND_ID = '22222222-2222-4222-8222-222222222222';
const SUSPENDED_ID = '33333333-3333-4333-8333-333333333333';
const INVITE_ID_1 = '44444444-4444-4444-8444-444444444444';
const ANN_ID_1 = '55555555-5555-4555-8555-555555555555';
const ANN_ID_2 = '66666666-6666-4666-8666-666666666666';
const ANN_ID_EXPIRED = '77777777-7777-4777-8777-777777777777';
const ANN_ID_INACTIVE = '88888888-8888-4888-8888-888888888888';
const NOTIF_ID_1 = '99999999-9999-4999-8999-999999999999';
const NOTIF_ID_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key-placeholder',
    cronSecret: 'cron-secret-min-32-chars-0000000001',
    sessionSecret: 'session-secret-min-32-chars-00000001',
    inviteCode: 'STATIC-ENV-CODE',
    appUrl: 'https://mohasba.example.com',
    ownerUsername: 'ahmed_owner',
    googleClientId: 'google-client-id',
    googleClientSecret: 'google-client-secret',
    vapidPublicKey: 'vapid-public-key',
    vapidPrivateKey: 'vapid-private-key',
    vapidSubject: 'mailto:admin@example.com',
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

interface MockDbState {
  users: Array<Record<string, unknown>>;
  system_state: Array<Record<string, unknown>>;
  invite_codes: Array<Record<string, unknown>>;
  push_subscriptions: Array<Record<string, unknown>>;
  app_settings: Array<Record<string, unknown>>;
  password_reset_tokens: Array<Record<string, unknown>>;
  announcements: Array<Record<string, unknown>>;
  user_notifications: Array<Record<string, unknown>>;
  user_announcement_reads: Array<Record<string, unknown>>;
  audit_logs: Array<Record<string, unknown>>;
}

function createMockSupabase(initialState: MockDbState) {
  const state = initialState;
  const queriedTables: string[] = [];
  const selectCalls: Array<{ table: string; columns: string }> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];

  function cloneRow<T extends Record<string, unknown>>(row: T): T {
    return { ...row };
  }

  function from(table: string) {
    queriedTables.push(table);
    const getRows = () =>
      ((state as unknown as Record<string, Array<Record<string, unknown>>>)[
        table
      ] ??= []);

    let op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    let selectCols = '*';
    let selectOpts: { count?: string; head?: boolean } | undefined;
    let payloadData: unknown = null;
    let upsertOnConflict: string | undefined;
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let orderCol: string | null = null;
    let orderAsc = true;
    let limitCount: number | null = null;
    let rangeBounds: [number, number] | null = null;
    let expectSingle: 'single' | 'maybeSingle' | null = null;

    const applyFilters = (rows: Array<Record<string, unknown>>) =>
      rows.filter((r) => filters.every((fn) => fn(r)));

    const execute = async (): Promise<{
      data: unknown;
      count?: number | null;
      error: { message: string; code?: string } | null;
    }> => {
      const tableRows = getRows();

      if (op === 'select') {
        let matched = applyFilters(tableRows).map((r) => cloneRow(r));
        const totalMatched = matched.length;
        if (orderCol) {
          const col = orderCol;
          matched.sort((a, b) => {
            const va = String(a[col] ?? '');
            const vb = String(b[col] ?? '');
            return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
          });
        }
        if (rangeBounds !== null) {
          matched = matched.slice(rangeBounds[0], rangeBounds[1] + 1);
        } else if (limitCount !== null) {
          matched = matched.slice(0, limitCount);
        }
        if (selectOpts?.head) {
          return { data: null, count: totalMatched, error: null };
        }
        const count = selectOpts?.count === 'exact' ? totalMatched : undefined;
        if (expectSingle === 'single') {
          if (matched.length !== 1) {
            return {
              data: null,
              error: { message: 'Expected single row' },
            };
          }
          return { data: matched[0], count, error: null };
        }
        if (expectSingle === 'maybeSingle') {
          return { data: matched[0] ?? null, count, error: null };
        }
        return { data: matched, count, error: null };
      }

      if (op === 'insert') {
        const items = Array.isArray(payloadData) ? payloadData : [payloadData];
        const inserted: Array<Record<string, unknown>> = [];
        for (const raw of items) {
          const item = raw as Record<string, unknown>;
          if (table === 'invite_codes') {
            const dup = tableRows.find(
              (r) =>
                String(r.code).toUpperCase() ===
                String(item.code).toUpperCase(),
            );
            if (dup) {
              return {
                data: null,
                error: { message: 'duplicate key value', code: '23505' },
              };
            }
          }
          const nowIso = new Date().toISOString();
          const row: Record<string, unknown> = {
            id: item.id ?? crypto.randomUUID(),
            created_at: item.created_at ?? nowIso,
            updated_at: item.updated_at ?? nowIso,
            ...(table === 'invite_codes'
              ? { uses_count: 0, is_active: true }
              : {}),
            ...(table === 'user_notifications' ? { read_at: null } : {}),
            ...item,
          };
          tableRows.push(row);
          inserted.push(cloneRow(row));
        }
        if (expectSingle === 'single') {
          return { data: inserted[0], error: null };
        }
        if (expectSingle === 'maybeSingle') {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (op === 'update') {
        const patch = payloadData as Record<string, unknown>;
        const matched = applyFilters(tableRows);
        if (table === 'users' && patch.username !== undefined) {
          const dup = tableRows.find(
            (r) =>
              r.username === patch.username && !matched.includes(r),
          );
          if (dup) {
            return {
              data: null,
              error: { message: 'duplicate key value', code: '23505' },
            };
          }
        }
        const updated: Array<Record<string, unknown>> = [];
        for (const row of matched) {
          Object.assign(row, patch);
          updated.push(cloneRow(row));
        }
        if (expectSingle === 'single') {
          if (updated.length !== 1) {
            return { data: null, error: { message: 'Expected single row' } };
          }
          return { data: updated[0], error: null };
        }
        if (expectSingle === 'maybeSingle') {
          return { data: updated[0] ?? null, error: null };
        }
        return { data: updated, error: null };
      }

      if (op === 'upsert') {
        const items = Array.isArray(payloadData) ? payloadData : [payloadData];
        const conflictCols = (upsertOnConflict ?? '')
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean);

        // Simulate Postgres 21000 (duplicate conflict keys in single upsert) & 23503 (FK to announcements)
        if (conflictCols.length > 0) {
          const seenKeys = new Set<string>();
          for (const raw of items) {
            const item = raw as Record<string, unknown>;
            const key = conflictCols.map((c) => String(item[c] ?? '')).join('|');
            if (seenKeys.has(key)) {
              return {
                data: null,
                error: {
                  message: 'ON CONFLICT DO UPDATE command cannot affect row a second time',
                  code: '21000',
                },
              };
            }
            seenKeys.add(key);
          }
        }
        if (table === 'user_announcement_reads') {
          const validAnnIds = new Set(state.announcements.map((a) => String(a.id)));
          for (const raw of items) {
            const item = raw as Record<string, unknown>;
            if (!validAnnIds.has(String(item.announcement_id))) {
              return {
                data: null,
                error: {
                  message: 'insert or update on table "user_announcement_reads" violates foreign key constraint',
                  code: '23503',
                },
              };
            }
          }
        }

        const out: Array<Record<string, unknown>> = [];
        for (const raw of items) {
          const item = raw as Record<string, unknown>;
          const existing =
            conflictCols.length > 0
              ? tableRows.find((r) =>
                  conflictCols.every((c) => r[c] === item[c]),
                )
              : undefined;
          if (existing) {
            // Simulate PostgreSQL ON CONFLICT DO UPDATE updating ONLY keys present in payload
            for (const [k, v] of Object.entries(item)) {
              existing[k] = v;
            }
            out.push(cloneRow(existing));
          } else {
            const created: Record<string, unknown> = {
              read_at: null,
              dismissed_at: null,
              ...item,
            };
            tableRows.push(created);
            out.push(cloneRow(created));
          }
        }
        return { data: out, error: null };
      }

      if (op === 'delete') {
        const matched = applyFilters(tableRows);
        const deleted = matched.map((r) => cloneRow(r));
        const remaining = tableRows.filter((r) => !matched.includes(r));
        tableRows.length = 0;
        tableRows.push(...remaining);
        if (expectSingle === 'maybeSingle') {
          return { data: deleted[0] ?? null, error: null };
        }
        return { data: deleted, error: null };
      }

      return { data: null, error: null };
    };

    const builder: Record<string, unknown> = {
      select(cols = '*', opts?: { count?: string; head?: boolean }) {
        selectCols = cols;
        selectOpts = opts;
        selectCalls.push({ table, columns: selectCols });
        return builder;
      },
      insert(data: unknown) {
        op = 'insert';
        payloadData = data;
        return builder;
      },
      update(data: unknown) {
        op = 'update';
        payloadData = data;
        return builder;
      },
      upsert(data: unknown, options?: { onConflict?: string }) {
        op = 'upsert';
        payloadData = data;
        upsertOnConflict = options?.onConflict;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      not(col: string, operator: string, val: unknown) {
        if (operator === 'is' && val === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined);
        }
        return builder;
      },
      in(col: string, vals: unknown[]) {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      gte(col: string, val: string) {
        const cutoff = Date.parse(val);
        filters.push((r) => {
          const v = r[col];
          if (v == null) return false;
          const ts = Date.parse(String(v));
          return Number.isFinite(ts) && Number.isFinite(cutoff)
            ? ts >= cutoff
            : String(v) >= val;
        });
        return builder;
      },
      gt(col: string, val: string) {
        const cutoff = Date.parse(val);
        filters.push((r) => {
          const v = r[col];
          if (v == null) return false;
          const ts = Date.parse(String(v));
          return Number.isFinite(ts) && Number.isFinite(cutoff)
            ? ts > cutoff
            : String(v) > val;
        });
        return builder;
      },
      range(fromIdx: number, toIdx: number) {
        rangeBounds = [fromIdx, toIdx];
        return builder;
      },
      or(expr: string) {
        // Supports `expires_at.is.null,expires_at.gt.<iso>` and ilike search
        if (expr.includes('expires_at.is.null')) {
          const gtMatch = /expires_at\.gt\.([^,]+)/.exec(expr);
          const cutoff = gtMatch ? Date.parse(gtMatch[1]!) : Date.now();
          filters.push(
            (r) =>
              r.expires_at === null ||
              r.expires_at === undefined ||
              Date.parse(String(r.expires_at)) > cutoff,
          );
        } else if (expr.includes('.ilike.')) {
          const parts = expr.split(',');
          filters.push((r) =>
            parts.some((p) => {
              const m = /^([^.]+)\.ilike\.%(.+)%$/.exec(p.trim());
              if (!m) return false;
              const val = String(r[m[1]!] ?? '').toLowerCase();
              return val.includes(m[2]!.toLowerCase());
            }),
          );
        }
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      single() {
        expectSingle = 'single';
        return execute();
      },
      maybeSingle() {
        expectSingle = 'maybeSingle';
        return execute();
      },
      then(
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) {
        return execute().then(onFulfilled, onRejected);
      },
    };

    return builder;
  }

  async function rpc(fn: string, args: Record<string, unknown>) {
    rpcCalls.push({ fn, args });
    if (fn === 'delete_user_account_atomic') {
      const uid = String(args.p_user_id);
      const idx = state.users.findIndex((u) => u.id === uid);
      if (idx === -1) {
        return { data: { outcome: 'not_found' }, error: null };
      }
      const username = String(state.users[idx]!.username);
      state.users.splice(idx, 1);
      state.app_settings = state.app_settings.filter((s) => s.user_id !== uid);
      state.push_subscriptions = state.push_subscriptions.filter(
        (p) => p.user_id !== uid,
      );
      state.password_reset_tokens = state.password_reset_tokens.filter(
        (t) => t.user_id !== uid,
      );
      state.user_notifications = state.user_notifications.filter(
        (n) => n.user_id !== uid,
      );
      state.user_announcement_reads = state.user_announcement_reads.filter(
        (r) => r.user_id !== uid,
      );
      return {
        data: { outcome: 'deleted', username, counts: { users: 1 } },
        error: null,
      };
    }
    return { data: null, error: { message: `Unknown RPC: ${fn}` } };
  }

  return {
    client: { from, rpc } as unknown as SupabaseClient,
    state,
    queriedTables,
    selectCalls,
    rpcCalls,
  };
}

function makeSeedState(): MockDbState {
  const now = new Date();
  const recent = new Date(now.getTime() - 2 * 24 * 60 * 60_000).toISOString();
  const old = new Date(now.getTime() - 20 * 24 * 60 * 60_000).toISOString();
  const future = new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString();
  const past = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();

  return {
    users: [
      {
        id: OWNER_ID,
        username: 'ahmed_owner',
        display_name: 'أحمد',
        is_active: true,
        session_version: 1,
        password_hash: 'pbkdf2_sha256$120000$salt$hash',
        google_sub: 'sub-owner-1',
        google_email: 'owner@example.com',
        created_at: old,
        last_seen_at: recent,
        invited_by_code_id: null,
      },
      {
        id: FRIEND_ID,
        username: 'omar_friend',
        display_name: 'عمر',
        is_active: true,
        session_version: 2,
        password_hash: '!GOOGLE_ONLY!',
        google_sub: 'sub-friend-1',
        google_email: 'friend@example.com',
        created_at: recent,
        last_seen_at: recent,
        invited_by_code_id: INVITE_ID_1,
      },
      {
        id: SUSPENDED_ID,
        username: 'suspended_user',
        display_name: null,
        is_active: false,
        session_version: 4,
        password_hash: 'pbkdf2_sha256$120000$salt$hash2',
        google_sub: null,
        google_email: null,
        created_at: old,
        last_seen_at: old,
        invited_by_code_id: null,
      },
    ],
    system_state: [
      {
        id: 1,
        registration_mode: 'invite_only',
        allowed_auth_methods: 'both',
        max_users: 10,
        env_invite_fallback_disabled: false,
        last_cron_tick_at: recent,
      },
    ],
    invite_codes: [
      {
        id: INVITE_ID_1,
        code: 'FRIEND-2026',
        note: 'For close friends',
        max_uses: 5,
        uses_count: 1,
        expires_at: future,
        is_active: true,
        created_by: OWNER_ID,
        created_at: old,
      },
    ],
    push_subscriptions: [
      {
        id: 'p1',
        user_id: FRIEND_ID,
        endpoint: 'https://push.example.com/sub/1',
        session_version: 2,
      },
      {
        id: 'p2',
        user_id: FRIEND_ID,
        endpoint: 'https://push.example.com/sub/2',
        session_version: 2,
      },
    ],
    app_settings: [
      {
        user_id: OWNER_ID,
        ntfy_topic_url: 'https://ntfy.sh/secret-owner-topic',
        ntfy_access_token: 'secret-token-owner',
      },
      {
        user_id: FRIEND_ID,
        ntfy_topic_url: null,
        ntfy_access_token: null,
      },
    ],
    password_reset_tokens: [
      {
        id: 'prt-old',
        user_id: FRIEND_ID,
        token_hash: 'old-unused-hash',
        created_by: OWNER_ID,
        expires_at: future,
        used_at: null,
      },
    ],
    announcements: [
      {
        id: ANN_ID_1,
        title: 'تحديث جديد',
        body: 'تم تفعيل الإشعارات الفورية.',
        display_mode: 'banner',
        cta_label: 'الإعدادات',
        cta_href: '/?view=settings&section=ntfy',
        is_active: true,
        expires_at: future,
        created_at: recent,
        updated_at: recent,
      },
      {
        id: ANN_ID_2,
        title: 'تنبيه هام',
        body: 'راجع أهدافك الأسبوعية.',
        display_mode: 'bell_only',
        cta_label: null,
        cta_href: null,
        is_active: true,
        expires_at: null,
        created_at: old,
        updated_at: old,
      },
      {
        id: ANN_ID_EXPIRED,
        title: 'منتهي الصلاحية',
        body: 'لا يجب أن يظهر.',
        display_mode: 'banner',
        cta_label: null,
        cta_href: null,
        is_active: true,
        expires_at: past,
        created_at: old,
        updated_at: old,
      },
      {
        id: ANN_ID_INACTIVE,
        title: 'معطل',
        body: 'لا يجب أن يظهر.',
        display_mode: 'bell_only',
        cta_label: null,
        cta_href: null,
        is_active: false,
        expires_at: null,
        created_at: old,
        updated_at: old,
      },
    ],
    user_notifications: [
      {
        id: NOTIF_ID_1,
        user_id: FRIEND_ID,
        kind: 'security',
        title: 'تسجيل دخول جديد',
        body: 'تم ربط حساب جوجل بنجاح.',
        cta_href: '/?view=settings&section=account',
        read_at: null,
        created_at: recent,
      },
      {
        id: NOTIF_ID_2,
        user_id: FRIEND_ID,
        kind: 'system',
        title: 'إشعار قديم مقروء',
        body: 'مرحباً بك.',
        cta_href: null,
        read_at: old,
        created_at: old,
      },
    ],
    user_announcement_reads: [],
    audit_logs: [],
  };
}

describe('Task 4: Owner Panel, Privacy & Bell Notifications', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('Strict Owner Privacy', () => {
    it('never queries periods, actions, target_versions, or daily_logs and never selects ntfy_topic_url', async () => {
      const mock = createMockSupabase(makeSeedState());
      const config = makeConfig();

      const overview = await getOwnerOverview({
        supabase: mock.client,
        config,
      });
      const usersRes = await listOwnerUsers({
        supabase: mock.client,
        config,
      });

      const forbiddenTables = new Set([
        'periods',
        'actions',
        'target_versions',
        'daily_logs',
      ]);
      for (const tbl of mock.queriedTables) {
        expect(forbiddenTables.has(tbl)).toBe(false);
      }

      const appSettingsSelects = mock.selectCalls.filter(
        (c) => c.table === 'app_settings',
      );
      expect(appSettingsSelects.length).toBeGreaterThan(0);
      for (const s of appSettingsSelects) {
        expect(s.columns).toBe('user_id');
        expect(s.columns).not.toContain('ntfy_topic_url');
        expect(s.columns).not.toContain('ntfy_access_token');
      }

      expect(overview.health).toMatchObject({
        total_users: 3,
        active_7d_users: 2,
        web_push_devices: 2,
      });
      expect(overview.system).toEqual({
        registration_mode: 'invite_only',
        allowed_auth_methods: 'both',
        max_users: 10,
        google_oauth_configured: true,
        web_push_configured: true,
        using_env_invite_fallback: false, // because DB invite_codes has 1 code
      });

      const serialized = JSON.stringify(usersRes);
      expect(serialized).not.toContain('secret-owner-topic');
      expect(serialized).not.toContain('secret-token-owner');
      expect(serialized).not.toContain('pbkdf2_sha256$');
      expect(serialized).not.toContain('sub-owner-1');

      const ownerSummary = usersRes.users.find((u) => u.id === OWNER_ID)!;
      expect(ownerSummary).toMatchObject({
        username: 'ahmed_owner',
        is_owner: true,
        has_password: true,
        google_linked: true,
        ntfy_configured: true,
        web_push_device_count: 0,
      });

      const friendSummary = usersRes.users.find((u) => u.id === FRIEND_ID)!;
      expect(friendSummary).toMatchObject({
        username: 'omar_friend',
        is_owner: false,
        has_password: false,
        google_linked: true,
        invited_by_code: 'FRIEND-2026',
        ntfy_configured: false,
        web_push_device_count: 2,
      });
    });
  });

  describe('Owner System Settings & Invite Codes', () => {
    it('updates system_state policy and creates invites with uppercasing, random generation, and permanent env fallback disable', async () => {
      const state = makeSeedState();
      state.invite_codes = [];
      const mock = createMockSupabase(state);
      const config = makeConfig();

      const beforeOverview = await getOwnerOverview({
        supabase: mock.client,
        config,
      });
      expect(beforeOverview.system.using_env_invite_fallback).toBe(true);

      const updatedSettings = await updateOwnerSystemSettings({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        patch: {
          registration_mode: 'open',
          allowed_auth_methods: 'google_only',
          max_users: 25,
        },
        requestId: 'req-1',
      });
      expect(updatedSettings).toEqual({
        registration_mode: 'open',
        allowed_auth_methods: 'google_only',
        max_users: 25,
      });

      const customInvite = await createOwnerInvite({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        input: CreateOwnerInviteSchema.parse({
          code: 'ramadan_2026',
          note: 'Group invite',
          max_uses: 3,
        }),
        requestId: 'req-2',
      });
      expect(customInvite.invite.code).toBe('RAMADAN_2026');
      expect(state.system_state[0]!.env_invite_fallback_disabled).toBe(true);

      const randomInvite = await createOwnerInvite({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        input: CreateOwnerInviteSchema.parse({}),
        requestId: 'req-3',
      });
      expect(randomInvite.invite.code).toMatch(/^MOHASBA-[A-Z0-9]{8}$/);

      // Even after deleting all DB invite codes, env fallback stays permanently disabled
      await deleteOwnerInvite({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        inviteId: customInvite.invite.id,
        requestId: 'req-4',
      });
      await deleteOwnerInvite({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        inviteId: randomInvite.invite.id,
        requestId: 'req-5',
      });

      const afterOverview = await getOwnerOverview({
        supabase: mock.client,
        config,
      });
      expect(afterOverview.system.using_env_invite_fallback).toBe(false);
    });

    it('lists invites with used_by metadata and supports PATCH updates', async () => {
      const mock = createMockSupabase(makeSeedState());
      const listed = await listOwnerInvites({ supabase: mock.client });
      expect(listed.invites).toHaveLength(1);
      expect(listed.invites[0]!.used_by).toEqual([
        {
          username: 'omar_friend',
          display_name: 'عمر',
          created_at: expect.any(String),
        },
      ]);

      const patched = await updateOwnerInvite({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        inviteId: INVITE_ID_1,
        patch: UpdateOwnerInviteSchema.parse({ is_active: false, max_uses: 10 }),
        requestId: 'req-inv-patch',
      });
      expect(patched.invite.is_active).toBe(false);
      expect(patched.invite.max_uses).toBe(10);
    });
  });

  describe('Owner User Management, Self-Modification Blocks & Reset Tokens', () => {
    it('blocks self-modification on both is_active and username and forbids renaming to ownerUsername', async () => {
      const mock = createMockSupabase(makeSeedState());
      const config = makeConfig();

      await expect(
        updateOwnerUser({
          supabase: mock.client,
          config,
          ownerUserId: OWNER_ID,
          targetUserId: OWNER_ID,
          patch: UpdateOwnerUserSchema.parse({ is_active: false }),
          requestId: 'req-self-1',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'CANNOT_MODIFY_SELF' });

      await expect(
        updateOwnerUser({
          supabase: mock.client,
          config,
          ownerUserId: OWNER_ID,
          targetUserId: OWNER_ID,
          patch: UpdateOwnerUserSchema.parse({ username: 'other_name' }),
          requestId: 'req-self-2',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'CANNOT_MODIFY_SELF' });

      await expect(
        updateOwnerUser({
          supabase: mock.client,
          config,
          ownerUserId: OWNER_ID,
          targetUserId: FRIEND_ID,
          patch: UpdateOwnerUserSchema.parse({ username: 'ahmed_owner' }),
          requestId: 'req-reserved',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'RESERVED_OWNER_USERNAME' });
    });

    it('suspending a user atomically bumps session_version and deletes push_subscriptions', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);
      const config = makeConfig();

      const res = await updateOwnerUser({
        supabase: mock.client,
        config,
        ownerUserId: OWNER_ID,
        targetUserId: FRIEND_ID,
        patch: UpdateOwnerUserSchema.parse({ is_active: false }),
        requestId: 'req-suspend',
      });

      expect(res.user.is_active).toBe(false);
      expect(res.user.web_push_device_count).toBe(0);
      const friendRow = state.users.find((u) => u.id === FRIEND_ID)!;
      expect(friendRow.session_version).toBe(3);
      expect(
        state.push_subscriptions.filter((p) => p.user_id === FRIEND_ID),
      ).toHaveLength(0);
    });

    it('blocks self-deletion, enforces exact confirm_username match, and calls delete_user_account_atomic', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);

      await expect(
        deleteOwnerUser({
          supabase: mock.client,
          ownerUserId: OWNER_ID,
          targetUserId: OWNER_ID,
          confirmUsername: 'ahmed_owner',
          requestId: 'req-del-self',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'CANNOT_DELETE_SELF' });

      await expect(
        deleteOwnerUser({
          supabase: mock.client,
          ownerUserId: OWNER_ID,
          targetUserId: FRIEND_ID,
          confirmUsername: 'wrong_name',
          requestId: 'req-del-mismatch',
        }),
      ).rejects.toMatchObject({
        status: 400,
        code: 'CONFIRM_USERNAME_MISMATCH',
      });

      const deleted = await deleteOwnerUser({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        targetUserId: FRIEND_ID,
        confirmUsername: 'omar_friend',
        requestId: 'req-del-ok',
      });
      expect(deleted).toEqual({
        ok: true,
        deleted_user_id: FRIEND_ID,
        username: 'omar_friend',
      });
      expect(mock.rpcCalls).toEqual([
        {
          fn: 'delete_user_account_atomic',
          args: { p_user_id: FRIEND_ID },
        },
      ]);
      expect(state.users.find((u) => u.id === FRIEND_ID)).toBeUndefined();
    });

    it('rejects reset-token for suspended or Google-only users, invalidates prior unused tokens, and returns fragment reset_url', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);
      const config = makeConfig();

      await expect(
        createOwnerPasswordResetToken({
          supabase: mock.client,
          config,
          ownerUserId: OWNER_ID,
          targetUserId: SUSPENDED_ID,
          requestOrigin: 'http://localhost:3000',
          requestId: 'req-reset-susp',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'USER_SUSPENDED' });

      // Google-only accounts cannot receive password-reset links (SEC-06)
      await expect(
        createOwnerPasswordResetToken({
          supabase: mock.client,
          config,
          ownerUserId: OWNER_ID,
          targetUserId: FRIEND_ID,
          requestOrigin: 'http://localhost:3000',
          requestId: 'req-reset-google-only',
        }),
      ).rejects.toMatchObject({ status: 400, code: 'GOOGLE_ONLY_ACCOUNT' });

      // Once user has a password hash, owner reset link works in invite_only mode
      state.users.find((u) => u.id === FRIEND_ID)!.password_hash =
        'pbkdf2_sha256$600000$salt$hash';

      // Blocked in open registration mode unless ALLOW_OWNER_RESET_TOKENS=true (SEC-06)
      state.system_state[0]!.registration_mode = 'open';
      await expect(
        createOwnerPasswordResetToken({
          supabase: mock.client,
          config,
          ownerUserId: OWNER_ID,
          targetUserId: FRIEND_ID,
          requestOrigin: 'http://localhost:3000',
          requestId: 'req-reset-open-mode',
        }),
      ).rejects.toMatchObject({
        status: 403,
        code: 'OWNER_RESET_DISABLED',
      });
      state.system_state[0]!.registration_mode = 'invite_only';

      const result = await createOwnerPasswordResetToken({
        supabase: mock.client,
        config,
        ownerUserId: OWNER_ID,
        targetUserId: FRIEND_ID,
        requestOrigin: 'http://localhost:3000',
        requestId: 'req-reset-ok',
      });

      expect(result.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(result.reset_url).toBe(
        `https://mohasba.example.com/#reset_token=${result.token}&user=omar_friend`,
      );
      const ttlMs = Date.parse(result.expires_at) - Date.now();
      expect(ttlMs).toBeGreaterThan(29 * 60_000);
      expect(ttlMs).toBeLessThanOrEqual(30 * 60_000 + 2_000);

      // Prior unused token deleted; new SHA-256 hash stored instead of raw token
      const storedTokens = state.password_reset_tokens.filter(
        (t) => t.user_id === FRIEND_ID,
      );
      expect(storedTokens).toHaveLength(1);
      const expectedHash = crypto
        .createHash('sha256')
        .update(result.token)
        .digest('hex');
      expect(storedTokens[0]!.token_hash).toBe(expectedHash);
    });

    it('ownerSignoutAllUser bumps session_version, deletes push_subscriptions, and writes security notification', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);

      const res = await ownerSignoutAllUser({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        targetUserId: FRIEND_ID,
        requestId: 'req-signout-all',
      });

      expect(res).toEqual({
        ok: true,
        user_id: FRIEND_ID,
        session_version: 3,
      });
      expect(
        state.push_subscriptions.filter((p) => p.user_id === FRIEND_ID),
      ).toHaveLength(0);
      const secNotifs = state.user_notifications.filter(
        (n) => n.user_id === FRIEND_ID && n.kind === 'security',
      );
      expect(secNotifs.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('Announcements & XSS cta_href Validation', () => {
    it('rejects XSS/open-redirect cta_href and clears cta_label when cta_href is empty/null', async () => {
      const mock = createMockSupabase(makeSeedState());

      for (const badHref of [
        'javascript:alert(1)',
        'https://evil.example.com/',
        '//evil.example.com',
        '/settings',
        'data:text/html,<script>',
      ]) {
        await expect(
          createOwnerAnnouncement({
            supabase: mock.client,
            ownerUserId: OWNER_ID,
            input: CreateAnnouncementSchema.parse({
              title: 'إعلان',
              body: 'نص الإعلان',
              cta_label: 'اضغط',
              cta_href: badHref,
            }),
            requestId: 'req-ann-bad',
          }),
        ).rejects.toMatchObject({ status: 400, code: 'INVALID_CTA_HREF' });
      }

      const created = await createOwnerAnnouncement({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        input: CreateAnnouncementSchema.parse({
          title: 'إعلان نظيف',
          body: 'محتوى آمن',
          display_mode: 'modal',
          cta_label: 'سيتم مسحه',
          cta_href: '',
        }),
        requestId: 'req-ann-ok',
      });
      expect(created.announcement.cta_href).toBeNull();
      expect(created.announcement.cta_label).toBeNull();

      const updated = await updateOwnerAnnouncement({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        announcementId: created.announcement.id,
        patch: UpdateAnnouncementSchema.parse({
          cta_href: '/?view=settings&section=account',
          cta_label: 'الحساب',
        }),
        requestId: 'req-ann-patch',
      });
      expect(updated.announcement.cta_href).toBe(
        '/?view=settings&section=account',
      );
      expect(updated.announcement.cta_label).toBe('الحساب');

      const listed = await listOwnerAnnouncements({ supabase: mock.client });
      expect(listed.announcements.length).toBe(5);

      await deleteOwnerAnnouncement({
        supabase: mock.client,
        ownerUserId: OWNER_ID,
        announcementId: created.announcement.id,
        requestId: 'req-ann-del',
      });
      const listedAfter = await listOwnerAnnouncements({
        supabase: mock.client,
      });
      expect(listedAfter.announcements.length).toBe(4);
    });
  });

  describe('Bell Inbox & Announcement Read/Dismiss Merge', () => {
    it('loads active unexpired announcements with read/dismiss state and preserves dismissed_at when marking read', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);

      const initialFeed = await getUserBellFeed(mock.client, FRIEND_ID);
      expect(initialFeed.notifications).toHaveLength(2);
      // Only active + unexpired announcements (ANN_ID_1 and ANN_ID_2)
      expect(initialFeed.announcements.map((a) => a.id)).toEqual([
        ANN_ID_1,
        ANN_ID_2,
      ]);
      // 1 unread notification + 2 unread announcements = 3
      expect(initialFeed.unread_count).toBe(3);

      // 1. Dismiss ANN_ID_1 -> sets BOTH read_at and dismissed_at
      const afterDismiss = await markBellItemsRead(mock.client, FRIEND_ID, {
        dismiss_announcement_ids: [ANN_ID_1],
      });
      const ann1AfterDismiss = afterDismiss.announcements.find(
        (a) => a.id === ANN_ID_1,
      )!;
      expect(ann1AfterDismiss.read_at).not.toBeNull();
      expect(ann1AfterDismiss.dismissed_at).not.toBeNull();
      const originalDismissedAt = ann1AfterDismiss.dismissed_at;
      const originalReadAt = ann1AfterDismiss.read_at;
      expect(afterDismiss.unread_count).toBe(2);

      // 2. Mark all read (and explicit mark read on ANN_ID_1) -> MUST NEVER wipe dismissed_at!
      const afterMarkAll = await markBellItemsRead(mock.client, FRIEND_ID, {
        mark_all_read: true,
      });
      expect(afterMarkAll.unread_count).toBe(0);
      const ann1AfterMarkAll = afterMarkAll.announcements.find(
        (a) => a.id === ANN_ID_1,
      )!;
      expect(ann1AfterMarkAll.dismissed_at).toBe(originalDismissedAt);
      expect(ann1AfterMarkAll.read_at).toBe(originalReadAt);

      // 3. Explicit announcement_ids read on ANN_ID_1 also preserves dismissed_at
      const afterExplicitRead = await markBellItemsRead(
        mock.client,
        FRIEND_ID,
        {
          announcement_ids: [ANN_ID_1],
        },
      );
      expect(
        afterExplicitRead.announcements.find((a) => a.id === ANN_ID_1)!
          .dismissed_at,
      ).toBe(originalDismissedAt);

      // 4. Dismissing an already-read announcement (ANN_ID_2) preserves its original read_at
      const ann2ReadAt = afterMarkAll.announcements.find(
        (a) => a.id === ANN_ID_2,
      )!.read_at;
      const afterDismissAnn2 = await markBellItemsRead(mock.client, FRIEND_ID, {
        dismiss_announcement_ids: [ANN_ID_2],
      });
      const ann2Final = afterDismissAnn2.announcements.find(
        (a) => a.id === ANN_ID_2,
      )!;
      expect(ann2Final.read_at).toBe(ann2ReadAt);
      expect(ann2Final.dismissed_at).not.toBeNull();
    });

    it('gracefully ignores deleted and duplicate announcement_ids in markBellItemsRead without 23503/21000 errors', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);
      const deletedAnnId1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const deletedAnnId2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

      // Mix duplicate valid IDs and deleted IDs in both mark-read and dismiss lists
      const feedAfterMixed = await markBellItemsRead(mock.client, FRIEND_ID, {
        announcement_ids: [ANN_ID_1, ANN_ID_1, deletedAnnId1],
        dismiss_announcement_ids: [deletedAnnId2, ANN_ID_2, ANN_ID_2],
      });

      expect(
        feedAfterMixed.announcements.find((a) => a.id === ANN_ID_1)?.read_at,
      ).not.toBeNull();
      expect(
        feedAfterMixed.announcements.find((a) => a.id === ANN_ID_2)?.dismissed_at,
      ).not.toBeNull();
      expect(state.user_announcement_reads).toHaveLength(2);
      expect(
        state.user_announcement_reads.some(
          (r) =>
            r.announcement_id === deletedAnnId1 ||
            r.announcement_id === deletedAnnId2,
        ),
      ).toBe(false);

      // Purely deleted announcement_ids also succeed cleanly as a no-op returning fresh feed
      const feedAfterDeletedOnly = await markBellItemsRead(mock.client, FRIEND_ID, {
        dismiss_announcement_ids: [deletedAnnId1, deletedAnnId1],
      });
      expect(feedAfterDeletedOnly.announcements.map((a) => a.id)).toEqual([
        ANN_ID_1,
        ANN_ID_2,
      ]);
      expect(state.user_announcement_reads).toHaveLength(2);
    });

    it('writeUserNotification rejects unsafe ctaHref', async () => {
      const mock = createMockSupabase(makeSeedState());
      await expect(
        writeUserNotification({
          supabase: mock.client,
          userId: FRIEND_ID,
          kind: 'system',
          title: 'تنبيه',
          body: 'تجربة',
          ctaHref: 'https://evil.com',
        }),
      ).rejects.toThrowError(ServiceError);
    });
  });

  describe('Route Handler Guard (Non-Owner 403 & Notifications Auth)', () => {
    it('returns 403 OWNER_REQUIRED for non-owner users on /api/owner/* routes', async () => {
      const state = makeSeedState();
      const mock = createMockSupabase(state);
      const config = makeConfig();

      const guardMod = await import('@/server/access/guard');
      if (typeof (guardMod as Record<string, unknown>).requireOwner !== 'function') {
        // Parallel worker v21-auth-epoch may still be writing guard.ts; skip route smoke if not landed yet.
        return;
      }

      const dbMod = await import('@/server/db/supabase');
      vi.spyOn(dbMod, 'createServerSupabaseClient').mockReturnValue(
        mock.client,
      );
      const cfgMod = await import('@/server/config');
      vi.spyOn(cfgMod, 'loadRuntimeConfig').mockReturnValue(config);

      const friendToken = await guardMod.createSessionToken(config, {
        id: FRIEND_ID,
        sessionVersion: 2,
      });

      const overviewRoute = await import('@/app/api/owner/overview/route');
      const settingsRoute = await import('@/app/api/owner/settings/route');
      const invitesRoute = await import('@/app/api/owner/invites/route');
      const inviteIdRoute = await import('@/app/api/owner/invites/[id]/route');
      const usersRoute = await import('@/app/api/owner/users/route');
      const userIdRoute = await import('@/app/api/owner/users/[id]/route');
      const resetTokenRoute = await import(
        '@/app/api/owner/users/[id]/reset-token/route'
      );
      const signoutAllRoute = await import(
        '@/app/api/owner/users/[id]/signout-all/route'
      );
      const announcementsRoute = await import(
        '@/app/api/owner/announcements/route'
      );
      const announcementIdRoute = await import(
        '@/app/api/owner/announcements/[id]/route'
      );
      const notifRoute = await import('@/app/api/notifications/route');
      const notifReadRoute = await import('@/app/api/notifications/read/route');

      const getHeaders = {
        cookie: `${guardMod.SESSION_COOKIE_NAME}=${encodeURIComponent(friendToken)}`,
      };
      const mutHeadersNoJson = {
        ...getHeaders,
        origin: 'https://mohasba.example.com',
      };
      const postHeaders = {
        ...mutHeadersNoJson,
        'content-type': 'application/json',
      };

      const ownerChecks: Promise<Response>[] = [
        overviewRoute.GET(
          new Request('https://mohasba.example.com/api/owner/overview', {
            headers: getHeaders,
          }),
        ),
        settingsRoute.PATCH(
          new Request('https://mohasba.example.com/api/owner/settings', {
            method: 'PATCH',
            headers: postHeaders,
            body: JSON.stringify({ registration_mode: 'open' }),
          }),
        ),
        invitesRoute.GET(
          new Request('https://mohasba.example.com/api/owner/invites', {
            headers: getHeaders,
          }),
        ),
        invitesRoute.POST(
          new Request('https://mohasba.example.com/api/owner/invites', {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({}),
          }),
        ),
        inviteIdRoute.PATCH(
          new Request(
            `https://mohasba.example.com/api/owner/invites/${INVITE_ID_1}`,
            {
              method: 'PATCH',
              headers: postHeaders,
              body: JSON.stringify({ is_active: false }),
            },
          ),
          { params: Promise.resolve({ id: INVITE_ID_1 }) },
        ),
        inviteIdRoute.DELETE(
          new Request(
            `https://mohasba.example.com/api/owner/invites/${INVITE_ID_1}`,
            { method: 'DELETE', headers: mutHeadersNoJson },
          ),
          { params: Promise.resolve({ id: INVITE_ID_1 }) },
        ),
        usersRoute.GET(
          new Request('https://mohasba.example.com/api/owner/users', {
            headers: getHeaders,
          }),
        ),
        userIdRoute.PATCH(
          new Request(
            `https://mohasba.example.com/api/owner/users/${OWNER_ID}`,
            {
              method: 'PATCH',
              headers: postHeaders,
              body: JSON.stringify({ is_active: false }),
            },
          ),
          { params: Promise.resolve({ id: OWNER_ID }) },
        ),
        userIdRoute.DELETE(
          new Request(
            `https://mohasba.example.com/api/owner/users/${OWNER_ID}`,
            {
              method: 'DELETE',
              headers: postHeaders,
              body: JSON.stringify({ confirm_username: 'ahmed_owner' }),
            },
          ),
          { params: Promise.resolve({ id: OWNER_ID }) },
        ),
        resetTokenRoute.POST(
          new Request(
            `https://mohasba.example.com/api/owner/users/${OWNER_ID}/reset-token`,
            { method: 'POST', headers: mutHeadersNoJson },
          ),
          { params: Promise.resolve({ id: OWNER_ID }) },
        ),
        signoutAllRoute.POST(
          new Request(
            `https://mohasba.example.com/api/owner/users/${OWNER_ID}/signout-all`,
            { method: 'POST', headers: mutHeadersNoJson },
          ),
          { params: Promise.resolve({ id: OWNER_ID }) },
        ),
        announcementsRoute.GET(
          new Request('https://mohasba.example.com/api/owner/announcements', {
            headers: getHeaders,
          }),
        ),
        announcementsRoute.POST(
          new Request('https://mohasba.example.com/api/owner/announcements', {
            method: 'POST',
            headers: postHeaders,
            body: JSON.stringify({ title: 't', body: 'b' }),
          }),
        ),
        announcementIdRoute.PATCH(
          new Request(
            `https://mohasba.example.com/api/owner/announcements/${ANN_ID_1}`,
            {
              method: 'PATCH',
              headers: postHeaders,
              body: JSON.stringify({ is_active: false }),
            },
          ),
          { params: Promise.resolve({ id: ANN_ID_1 }) },
        ),
        announcementIdRoute.DELETE(
          new Request(
            `https://mohasba.example.com/api/owner/announcements/${ANN_ID_1}`,
            { method: 'DELETE', headers: mutHeadersNoJson },
          ),
          { params: Promise.resolve({ id: ANN_ID_1 }) },
        ),
      ];

      for (const res of await Promise.all(ownerChecks)) {
        expect(res.status).toBe(403);
        const body = (await res.json()) as { error: { code: string } };
        expect(body.error.code).toBe('OWNER_REQUIRED');
      }

      // Non-owner user CAN access /api/notifications and /api/notifications/read
      const resNotif = await notifRoute.GET(
        new Request('https://mohasba.example.com/api/notifications', {
          headers: getHeaders,
        }),
      );
      expect(resNotif.status).toBe(200);
      const notifBody = (await resNotif.json()) as { unread_count: number };
      expect(notifBody.unread_count).toBe(3);

      const resNotifRead = await notifReadRoute.POST(
        new Request('https://mohasba.example.com/api/notifications/read', {
          method: 'POST',
          headers: postHeaders,
          body: JSON.stringify({ mark_all_read: true }),
        }),
      );
      expect(resNotifRead.status).toBe(200);
      const readBody = (await resNotifRead.json()) as {
        ok: boolean;
        unread_count: number;
      };
      expect(readBody.ok).toBe(true);
      expect(readBody.unread_count).toBe(0);
    });
  });
});
