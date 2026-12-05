import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hashPassword } from '@/server/access/password';
import { loadTestEnv } from './load-env';

export function assertSafeTestDatabase(): {
  supabaseUrl: string;
  serviceRoleKey: string;
  testRef: string;
} {
  // Capture ephemeral shell confirmation BEFORE loadTestEnv() so a persistent
  // .env.local pointing at shared staging can NEVER accidentally wipe live data.
  const shellWipeConfirm = process.env.I_UNDERSTAND_THIS_WIPES_DB;

  loadTestEnv();

  if (shellWipeConfirm !== 'yes') {
    throw new Error(
      'Refusing to reset database: pass I_UNDERSTAND_THIS_WIPES_DB=yes explicitly in the shell environment (never store it in .env.local).',
    );
  }

  if (process.env.ALLOW_TEST_DB_RESET !== 'true') {
    throw new Error(
      'Refusing to reset database: ALLOW_TEST_DB_RESET must be "true".',
    );
  }

  const testRef = process.env.TEST_SUPABASE_REF?.trim();
  if (!testRef) {
    throw new Error(
      'Refusing to reset database: TEST_SUPABASE_REF must be set.',
    );
  }

  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  if (!supabaseUrl) {
    throw new Error('Refusing to reset database: SUPABASE_URL must be set.');
  }

  let hostname: string;
  try {
    hostname = new URL(supabaseUrl).hostname;
  } catch {
    throw new Error('Refusing to reset database: SUPABASE_URL is invalid.');
  }

  if (hostname !== `${testRef}.supabase.co`) {
    throw new Error(
      `Refusing to reset database: SUPABASE_URL hostname (${hostname}) does not match TEST_SUPABASE_REF (${testRef}).`,
    );
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceRoleKey) {
    throw new Error(
      'Refusing to reset database: SUPABASE_SERVICE_ROLE_KEY must be set.',
    );
  }

  return { supabaseUrl, serviceRoleKey, testRef };
}

export function createTestAdminClient(): SupabaseClient {
  const { supabaseUrl, serviceRoleKey } = assertSafeTestDatabase();
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

async function deleteAllRows(
  supabase: SupabaseClient,
  table: string,
  nonNullColumn: string,
): Promise<void> {
  const { error } = await supabase
    .from(table)
    .delete()
    .not(nonNullColumn, 'is', null);

  if (error) {
    throw new Error(`Failed clearing ${table}: ${error.message}`);
  }
}

export async function resetTestDb(): Promise<void> {
  const supabase = createTestAdminClient();

  // Delete in strict FK order across all 17 tables (v2.0 + v2.1 0008 tables)
  await deleteAllRows(supabase, 'user_announcement_reads', 'user_id');
  await deleteAllRows(supabase, 'user_notifications', 'id');
  await deleteAllRows(supabase, 'announcements', 'id');
  await deleteAllRows(supabase, 'push_subscriptions', 'id');
  await deleteAllRows(supabase, 'password_reset_tokens', 'id');
  await deleteAllRows(supabase, 'daily_logs', 'action_id');
  await deleteAllRows(supabase, 'applied_mutations', 'mutation_id');
  await deleteAllRows(supabase, 'reminder_dispatches', 'id');
  await deleteAllRows(supabase, 'target_versions', 'id');
  await deleteAllRows(supabase, 'actions', 'id');
  await deleteAllRows(supabase, 'periods', 'id');
  await deleteAllRows(supabase, 'unlock_rate_limits', 'ip_hash');
  await deleteAllRows(supabase, 'audit_logs', 'id');
  await deleteAllRows(supabase, 'app_settings', 'user_id');
  await deleteAllRows(supabase, 'users', 'id');
  await deleteAllRows(supabase, 'invite_codes', 'id');

  const { error: sysErr } = await supabase
    .from('system_state')
    .upsert(
      {
        id: 1,
        last_pruned_date: null,
        registration_mode: 'invite_only',
        allowed_auth_methods: 'both',
        max_users: null,
        env_invite_fallback_disabled: false,
        last_cron_tick_at: null,
        last_cron_ok_at: null,
        last_cron_failed_count: 0,
        cron_lease_holder: null,
        cron_lease_until: null,
      },
      { onConflict: 'id' },
    );

  if (sysErr) {
    throw new Error(`Failed resetting system_state: ${sysErr.message}`);
  }
}

export async function seedTestUser(
  username = 'testuser',
  password = 'TestPassword!123',
): Promise<{ id: string; username: string; password: string }> {
  const supabase = createTestAdminClient();
  const passwordHash = await hashPassword(password);
  const { data, error } = await supabase.rpc(
    'create_user_with_settings_atomic_v2',
    {
      p_username: username,
      p_password_hash: passwordHash,
      p_enforce_max_users: false,
    },
  );

  if (error) {
    throw new Error(`Failed seeding test user ${username}: ${error.message}`);
  }

  const result = data as
    | {
        outcome?: string;
        user?: { id?: string; username?: string };
      }
    | null
    | undefined;

  if (result?.outcome !== 'created' || !result.user?.id || !result.user.username) {
    throw new Error(
      `Unexpected outcome seeding test user ${username}: ${JSON.stringify(result)}`,
    );
  }

  return {
    id: String(result.user.id),
    username: String(result.user.username),
    password,
  };
}
