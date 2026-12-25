#!/usr/bin/env bash
# ============================================================================
# Mohasba Tracker v2 — Self-Hosted PG17 + PostgREST Structural & Security Verifier
#
# Full mode (DB + PostgREST readiness & JWT role isolation):
#   COMPOSE_PROJECT_NAME=mohasba-stg \
#   VERIFY_SERVICE_ROLE_JWT="<jwt>" \
#   ./scripts/verify-selfhost-db.sh
#
# DB-only mode (for ephemeral Restore Drills without PostgREST):
#   ./scripts/verify-selfhost-db.sh --db-only --container <pg_container_name>
# ============================================================================
set -euo pipefail

PROJECT_NAME="${COMPOSE_PROJECT_NAME:-}"
PG_CONTAINER=""
PG_USER="${POSTGRES_USER:-postgres}"
PG_DB="${POSTGRES_DB:-postgres}"
DB_ONLY=0
EXPECTED_TABLES="${EXPECTED_TABLES:-25}"
EXPECTED_MIN_RPCS="${EXPECTED_MIN_RPCS:-35}"
EXPECTED_MIN_MIGRATIONS="${EXPECTED_MIN_MIGRATIONS:-21}"
VERIFY_SERVICE_ROLE_JWT="${VERIFY_SERVICE_ROLE_JWT:-${SUPABASE_SERVICE_ROLE_KEY:-}}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project|-p)
      PROJECT_NAME="$2"
      shift 2
      ;;
    --container)
      PG_CONTAINER="$2"
      shift 2
      ;;
    --db-only)
      DB_ONLY=1
      shift
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$PG_CONTAINER" ]]; then
  if [[ -z "$PROJECT_NAME" ]]; then
    echo "ERROR: Set COMPOSE_PROJECT_NAME (or pass --project / --container)." >&2
    exit 1
  fi
  PG_CONTAINER="$(docker ps --filter "label=com.docker.compose.project=${PROJECT_NAME}" --filter "label=com.docker.compose.service=postgres" --format '{{.Names}}' | head -n 1)"
  if [[ -z "$PG_CONTAINER" ]]; then
    echo "ERROR: No running postgres container found for Compose project '${PROJECT_NAME}'." >&2
    exit 1
  fi
fi

echo "[verify-selfhost-db] Checking PostgreSQL container: ${PG_CONTAINER} (db_only=${DB_ONLY})"

docker exec -i "$PG_CONTAINER" psql -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" \
  -v expected_tables="$EXPECTED_TABLES" \
  -v expected_min_rpcs="$EXPECTED_MIN_RPCS" \
  -v expected_min_migrations="$EXPECTED_MIN_MIGRATIONS" <<'SQL'
SELECT pg_catalog.set_config('verify.expected_tables', :'expected_tables', false);
SELECT pg_catalog.set_config('verify.expected_min_rpcs', :'expected_min_rpcs', false);
SELECT pg_catalog.set_config('verify.expected_min_migrations', :'expected_min_migrations', false);

DO $$
DECLARE
  v_expected_tables   INT := pg_catalog.current_setting('verify.expected_tables')::int;
  v_expected_min_rpcs INT := pg_catalog.current_setting('verify.expected_min_rpcs')::int;
  v_expected_migs     INT := pg_catalog.current_setting('verify.expected_min_migrations')::int;
  v_table_count     INT;
  v_rls_off_count   INT;
  v_rpc_count       INT;
  v_secdef_count    INT;
  v_bad_sp_count    INT;
  v_bad_fn_priv     INT;
  v_bad_tbl_priv    INT;
  v_sr_missing_tbl  INT;
  v_sr_missing_fn   INT;
  v_mig_count       INT;
  v_constraint_cnt  INT;
  v_index_cnt       INT;
  v_trigger_cnt     INT;
  v_role_ok         BOOL;
BEGIN
  -- 1. Required roles & authenticator membership
  SELECT
    EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon')
    AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated')
    AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'service_role' AND rolbypassrls)
    AND EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticator' AND rolcanlogin)
    AND pg_catalog.pg_has_role('authenticator', 'anon', 'MEMBER')
    AND pg_catalog.pg_has_role('authenticator', 'authenticated', 'MEMBER')
    AND pg_catalog.pg_has_role('authenticator', 'service_role', 'MEMBER')
  INTO v_role_ok;

  IF NOT v_role_ok THEN
    RAISE EXCEPTION 'Role matrix check FAILED (anon/authenticated/service_role/authenticator grants)';
  END IF;

  -- 2. Exact public table count & RLS enabled on all tables
  SELECT count(*), count(*) FILTER (WHERE NOT c.relrowsecurity)
    INTO v_table_count, v_rls_off_count
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r';

  IF v_table_count <> v_expected_tables THEN
    RAISE EXCEPTION 'Expected % public tables, found %', v_expected_tables, v_table_count;
  END IF;
  IF v_rls_off_count > 0 THEN
    RAISE EXCEPTION 'Found % public tables with RLS disabled', v_rls_off_count;
  END IF;

  -- 3. Table privilege matrix: PUBLIC/anon/authenticated have zero DML, service_role has full access
  SELECT count(*) INTO v_bad_tbl_priv
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r'
     AND (
       pg_catalog.has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
       OR pg_catalog.has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
       OR pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
     );

  IF v_bad_tbl_priv > 0 THEN
    RAISE EXCEPTION 'Found % public tables granting DML privileges to PUBLIC/anon/authenticated', v_bad_tbl_priv;
  END IF;

  SELECT count(*) INTO v_sr_missing_tbl
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r'
     AND NOT (
       pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT')
       AND pg_catalog.has_table_privilege('service_role', c.oid, 'INSERT')
       AND pg_catalog.has_table_privilege('service_role', c.oid, 'UPDATE')
       AND pg_catalog.has_table_privilege('service_role', c.oid, 'DELETE')
     );

  IF v_sr_missing_tbl > 0 THEN
    RAISE EXCEPTION 'service_role is missing DML privileges on % public tables', v_sr_missing_tbl;
  END IF;

  -- 4. Exact public RPC count, SECURITY INVOKER, SET search_path = '', and EXECUTE matrix
  SELECT
    count(*),
    count(*) FILTER (WHERE p.prosecdef),
    count(*) FILTER (WHERE NOT EXISTS (
      SELECT 1 FROM pg_catalog.unnest(COALESCE(p.proconfig, ARRAY[]::text[])) cfg
       WHERE cfg = 'search_path=' OR cfg = 'search_path=""'
    ))
    INTO v_rpc_count, v_secdef_count, v_bad_sp_count
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f';

  IF v_rpc_count < v_expected_min_rpcs OR v_rpc_count > v_expected_min_rpcs + 4 THEN
    RAISE EXCEPTION 'Expected between % and % public functions/RPCs, found %', v_expected_min_rpcs, v_expected_min_rpcs + 4, v_rpc_count;
  END IF;
  IF v_secdef_count > 0 THEN
    RAISE EXCEPTION 'Found % public RPCs with SECURITY DEFINER (all must be SECURITY INVOKER)', v_secdef_count;
  END IF;
  IF v_bad_sp_count > 0 THEN
    RAISE EXCEPTION 'Found % public RPCs missing SET search_path = ""', v_bad_sp_count;
  END IF;

  SELECT count(*) INTO v_bad_fn_priv
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f'
     AND (
       pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
     );

  IF v_bad_fn_priv > 0 THEN
    RAISE EXCEPTION 'Found % public RPCs executable by PUBLIC/anon/authenticated', v_bad_fn_priv;
  END IF;

  SELECT count(*) INTO v_sr_missing_fn
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind = 'f'
     AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE');

  IF v_sr_missing_fn > 0 THEN
    RAISE EXCEPTION 'service_role is missing EXECUTE on % public RPCs', v_sr_missing_fn;
  END IF;

  -- 5. Structural catalog parity (constraints, indexes, triggers)
  SELECT count(*) INTO v_constraint_cnt
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
   WHERE n.nspname = 'public';

  SELECT count(*) INTO v_index_cnt
    FROM pg_catalog.pg_indexes
   WHERE schemaname = 'public';

  SELECT count(*) INTO v_trigger_cnt
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal;

  IF v_constraint_cnt < 30 OR v_index_cnt < 25 THEN
    RAISE EXCEPTION 'Structural catalog count too low (constraints=%, indexes=%)', v_constraint_cnt, v_index_cnt;
  END IF;

  -- 5b. Explicit required core RPC manifest (prevents false-positive restore missing a critical RPC)
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.unnest(ARRAY[
        'advance_session_and_prune_devices_atomic',
        'ai_import_workspace_atomic',
        'append_feedback_message_atomic',
        'claim_cron_lease_atomic',
        'cleanup_expired_alarm_acks_atomic',
        'commit_sync_batch',
        'complete_oauth_native_register_atomic',
        'consume_oauth_native_ticket_atomic',
        'consume_recovery_code_and_reset_password_atomic',
        'consume_reset_token_and_reset_password_atomic',
        'create_alarm_rule_atomic',
        'create_user_with_settings_atomic_v2',
        'delete_action_atomic',
        'delete_period_atomic',
        'delete_user_account_atomic',
        'fetch_daily_logs_by_cells',
        'import_weekly_reflections_chunk_atomic',
        'increment_workspace_epoch_atomic',
        'issue_device_token_atomic',
        'mark_feedback_read_atomic',
        'probe_import_ownership',
        'record_unlock_failure_atomic',
        'register_device_push_token_atomic',
        'release_cron_lease_atomic',
        'reorder_schema_atomic',
        'replace_user_recovery_codes_atomic',
        'reserve_rate_limit_quotas_atomic',
        'reset_workspace_atomic',
        'run_daily_maintenance_batch',
        'trim_audit_logs_if_needed',
        'update_target_version_if_unreferenced_atomic',
        'upsert_alarm_ack_atomic',
        'upsert_import_daily_logs_atomic',
        'upsert_import_entities_atomic',
        'upsert_weekly_reflection_atomic'
      ]) AS req(fn_name)
     WHERE NOT EXISTS (
       SELECT 1
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.proname = req.fn_name
     )
  ) THEN
    RAISE EXCEPTION 'One or more required Mohasba public RPCs are missing from the restored catalog';
  END IF;

  -- 5c. Exact signature check on critical v2.5.2 & maintenance RPCs
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'reserve_rate_limit_quotas_atomic'
       AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_buckets jsonb, p_now timestamp with time zone'
  ) THEN
    RAISE EXCEPTION 'Missing expected signature public.reserve_rate_limit_quotas_atomic(jsonb, timestamptz)';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'run_daily_maintenance_batch'
       AND pg_catalog.pg_get_function_identity_arguments(p.oid) = 'p_batch_limit integer'
  ) THEN
    RAISE EXCEPTION 'Missing expected signature public.run_daily_maintenance_batch(integer)';
  END IF;

  -- 6. Migration ledger count & read-only service_role boundary (USAGE + SELECT, zero writes)
  SELECT count(*) INTO v_mig_count FROM app_meta.schema_migrations;
  IF v_mig_count < v_expected_migs THEN
    RAISE EXCEPTION 'Expected >= % rows in app_meta.schema_migrations, found %', v_expected_migs, v_mig_count;
  END IF;
  IF NOT pg_catalog.has_schema_privilege('service_role', 'app_meta', 'USAGE')
     OR NOT pg_catalog.has_table_privilege('service_role', 'app_meta.schema_migrations', 'SELECT') THEN
    RAISE EXCEPTION 'SECURITY/PRIVILEGE FAILURE: service_role must have USAGE on app_meta and SELECT on app_meta.schema_migrations';
  END IF;
  IF pg_catalog.has_table_privilege('service_role', 'app_meta.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'SECURITY FAILURE: service_role must have SELECT-only access on app_meta.schema_migrations';
  END IF;

  -- 7. Arabic UTF-8 & C.UTF-8 collation smoke
  IF pg_catalog.octet_length('جدول المحاسبة') <> 25 THEN
    RAISE EXCEPTION 'UTF-8 Arabic byte-length smoke failed';
  END IF;

  RAISE NOTICE 'DB_VERIFY_OK: tables=%, rpcs=%, constraints=%, indexes=%, triggers=%, migrations=%, locale=%',
    v_table_count, v_rpc_count, v_constraint_cnt, v_index_cnt, v_trigger_cnt, v_mig_count,
    (SELECT datlocprovider::text || ':' || COALESCE(datlocale, datcollate) FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database());
END
$$;

-- Effective role smoke test (anon MUST be rejected on public.users; service_role MUST succeed)
DO $$
DECLARE
  v_denied BOOL := false;
  v_users_cnt BIGINT;
BEGIN
  BEGIN
    SET LOCAL ROLE anon;
    PERFORM count(*) FROM public.users;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  RESET ROLE;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'SECURITY FAILURE: anon role was able to SELECT public.users!';
  END IF;

  SET LOCAL ROLE service_role;
  SELECT count(*) INTO v_users_cnt FROM public.users;
  RESET ROLE;
  RAISE NOTICE 'ROLE_SMOKE_OK: anon=DENIED, service_role_users_count=%', v_users_cnt;
END
$$;

-- Exact row counts across all public tables
SELECT table_name,
       (xpath('/row/cnt/text()', query_to_xml(format('SELECT count(*) AS cnt FROM public.%I', table_name), false, true, '')))[1]::text::bigint AS row_count
  FROM information_schema.tables
 WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
 ORDER BY table_name;
SQL

if [[ "$DB_ONLY" -eq 1 ]]; then
  echo "[verify-selfhost-db] --db-only verification PASSED."
  exit 0
fi

if [[ -z "$PROJECT_NAME" ]]; then
  echo "ERROR: Full mode requires COMPOSE_PROJECT_NAME (or --project)." >&2
  exit 1
fi
if [[ -z "$VERIFY_SERVICE_ROLE_JWT" ]]; then
  echo "ERROR: Full mode requires VERIFY_SERVICE_ROLE_JWT (or SUPABASE_SERVICE_ROLE_KEY)." >&2
  exit 1
fi

DB_NET="${PROJECT_NAME}_db_internal"
echo "[verify-selfhost-db] Probing PostgREST readiness (:3001/ready) & JWT auth on network ${DB_NET}..."

export VERIFY_SERVICE_ROLE_JWT
docker run --rm --network "$DB_NET" \
  -e VERIFY_SERVICE_ROLE_JWT \
  node:22-alpine node -e '
    (async () => {
      const jwt = process.env.VERIFY_SERVICE_ROLE_JWT;
      let ready = false;
      for (let i = 0; i < 30; i++) {
        try {
          const r = await fetch("http://postgrest:3001/ready", { signal: AbortSignal.timeout(2000) });
          if (r.status === 200) { ready = true; break; }
        } catch {}
        await new Promise((res) => setTimeout(res, 1000));
      }
      if (!ready) {
        console.error("FAIL: PostgREST http://postgrest:3001/ready did not return 200 within 30s");
        process.exit(1);
      }

      const srRes = await fetch("http://postgrest:3000/system_state?select=registration_mode&limit=1", {
        headers: { Authorization: "Bearer " + jwt, apikey: jwt },
        signal: AbortSignal.timeout(5000),
      });
      if (srRes.status !== 200) {
        console.error("FAIL: PostgREST service_role query expected 200, got", srRes.status, await srRes.text());
        process.exit(1);
      }

      const anonRes = await fetch("http://postgrest:3000/users?select=id&limit=1", {
        signal: AbortSignal.timeout(5000),
      });
      if (anonRes.status !== 401 && anonRes.status !== 403) {
        console.error("FAIL: PostgREST unauthenticated/anon query expected 401/403, got", anonRes.status, await anonRes.text());
        process.exit(1);
      }

      const rpcRes = await fetch("http://postgrest:3000/rpc/reserve_rate_limit_quotas_atomic", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + jwt,
          apikey: jwt,
        },
        body: JSON.stringify({ p_buckets: [] }),
        signal: AbortSignal.timeout(5000),
      });
      if (rpcRes.status !== 200) {
        console.error("FAIL: PostgREST RPC reserve_rate_limit_quotas_atomic expected 200, got", rpcRes.status, await rpcRes.text());
        process.exit(1);
      }

      console.log("POSTGREST_VERIFY_OK: ready=200, service_role=200, anon=" + anonRes.status + ", rpc_0019=200");
    })().catch((err) => {
      console.error("FAIL:", err);
      process.exit(1);
    });
  '

echo "[verify-selfhost-db] Full PG17 + PostgREST verification PASSED."
