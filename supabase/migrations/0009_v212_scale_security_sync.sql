-- ============================================================================
-- Mohasba Tracker v2.1.2 — 0009_v212_scale_security_sync.sql
-- Additive, zero-data-loss migration for 100–2,000 user public SaaS scale:
--   1. Multi-tenant & pruning indexes (retaining global audit_logs indexes,
--      dropping 4 redundant 0001 single-user indexes & replacing 2 superseded)
--   2. NULL-safe daily_logs_qadaa_dismissed_check + system_state cron lease
--   3. Exact-cell lookup & import ownership probe RPCs (zero 1,000-row / 414)
--   4. Chunked daily maintenance & upgraded audit-log ring-buffer trimmer
--   5. Atomic reorder_schema & unreferenced target_version update RPCs
--   6. Deadlock-free tenant lock hierarchy (app_settings FOR UPDATE),
--      commit_sync_batch intra-batch ABA cell-poisoning guard,
--      bound_time_period_ids TIME_BOUND integrity check,
--      and drop legacy 2-arg create_user_with_settings_atomic bypass RPC.
--
-- Transactional, idempotent, pg_safeupdate-safe, SECURITY INVOKER,
-- SET search_path = '', service_role-only EXECUTE.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Alter public.system_state (Cron Lease & Completion Health)
-- ----------------------------------------------------------------------------
INSERT INTO public.system_state (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.system_state
  ADD COLUMN IF NOT EXISTS cron_lease_until       TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS cron_lease_holder      TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_cron_ok_at        TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS last_cron_failed_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.system_state DROP CONSTRAINT IF EXISTS system_state_last_cron_failed_count_check;
ALTER TABLE public.system_state
  ADD CONSTRAINT system_state_last_cron_failed_count_check
  CHECK (last_cron_failed_count >= 0);

-- ----------------------------------------------------------------------------
-- 2. Harden Constraints (NULL-safe qadaa_dismissed check & password formats)
-- ----------------------------------------------------------------------------
UPDATE public.daily_logs
   SET qadaa_dismissed_at = NULL
 WHERE status IS DISTINCT FROM 'MISSED'
   AND qadaa_dismissed_at IS NOT NULL;

ALTER TABLE public.daily_logs DROP CONSTRAINT IF EXISTS daily_logs_qadaa_dismissed_check;
ALTER TABLE public.daily_logs
  ADD CONSTRAINT daily_logs_qadaa_dismissed_check
  CHECK (qadaa_dismissed_at IS NULL OR status IS NOT DISTINCT FROM 'MISSED');

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_password_hash_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_password_hash_check
  CHECK (
    password_hash = '!BOOTSTRAP_LOCKED!'
    OR password_hash = '!GOOGLE_ONLY!'
    OR password_hash ~ '^pbkdf2_sha256\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$'
    OR password_hash ~ '^scrypt\$[0-9]+\$[0-9]+\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$'
  );

-- ----------------------------------------------------------------------------
-- 3. Scale & Pruning Indexes (and drop redundant 0001 single-user indexes)
-- ----------------------------------------------------------------------------
-- Replace (user_id, log_date) with 3-column keyset-covering (user_id, log_date, action_id)
CREATE INDEX IF NOT EXISTS daily_logs_user_date_action_idx
  ON public.daily_logs (user_id, log_date, action_id);
DROP INDEX IF EXISTS public.daily_logs_user_date_idx;

-- Replace single-user open_qadaa index with tenant-scoped & qadaa_dismissed_at-filtered index
CREATE INDEX IF NOT EXISTS daily_logs_user_open_qadaa_idx
  ON public.daily_logs (user_id, action_id, log_date)
  WHERE status = 'MISSED'
    AND qadaa_dismissed_at IS NULL
    AND availability_override IS DISTINCT FROM 'DISABLED';
DROP INDEX IF EXISTS public.daily_logs_open_qadaa_idx;

-- Drop 4 superseded single-user 0001 indexes (KEEP audit_logs_created_at_desc_idx & audit_logs_warn_error_idx!)
DROP INDEX IF EXISTS public.daily_logs_log_date_idx;
DROP INDEX IF EXISTS public.daily_logs_updated_at_idx;
DROP INDEX IF EXISTS public.actions_period_sort_idx;
DROP INDEX IF EXISTS public.target_versions_action_effective_desc_idx;

-- Cron & maintenance pruning indexes
CREATE INDEX IF NOT EXISTS reminder_dispatches_islamic_date_idx
  ON public.reminder_dispatches (islamic_date);

CREATE INDEX IF NOT EXISTS reminder_dispatches_backup_nudge_idx
  ON public.reminder_dispatches (user_id, islamic_date DESC)
  WHERE reminder_kind = 'backup_nudge' AND period_id IS NULL;

CREATE INDEX IF NOT EXISTS user_notifications_created_at_idx
  ON public.user_notifications (created_at);

CREATE INDEX IF NOT EXISTS password_reset_tokens_expires_at_idx
  ON public.password_reset_tokens (expires_at);

-- Owner Panel, Bell Feed & FK cascade indexes
CREATE INDEX IF NOT EXISTS users_invited_by_code_idx
  ON public.users (invited_by_code_id)
  WHERE invited_by_code_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS users_last_seen_at_idx
  ON public.users (last_seen_at DESC)
  WHERE last_seen_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS announcements_active_created_idx
  ON public.announcements (created_at DESC)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS user_announcement_reads_announcement_idx
  ON public.user_announcement_reads (announcement_id);

-- Plain unique index on invite_codes(code) so exact `.eq('code', normalized)` seeks cleanly
CREATE UNIQUE INDEX IF NOT EXISTS invite_codes_code_uidx
  ON public.invite_codes (code);

-- ----------------------------------------------------------------------------
-- 4. Drop Legacy 2-Arg User Creation Bypass RPC
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_user_with_settings_atomic(TEXT, TEXT);

-- ----------------------------------------------------------------------------
-- 5. Cron Lease RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_cron_lease_atomic(
  p_holder      TEXT,
  p_ttl_seconds INTEGER DEFAULT 540
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now         TIMESTAMPTZ := pg_catalog.now();
  v_ttl         INTEGER     := GREATEST(30, LEAST(COALESCE(p_ttl_seconds, 540), 1800));
  v_lease_until TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_ttl);
  v_cur_holder  TEXT;
  v_cur_until   TIMESTAMPTZ;
BEGIN
  IF p_holder IS NULL OR pg_catalog.btrim(p_holder) = '' THEN
    RAISE EXCEPTION 'p_holder is required';
  END IF;

  INSERT INTO public.system_state (id)
  VALUES (1)
  ON CONFLICT (id) DO NOTHING;

  SELECT cron_lease_holder, cron_lease_until
    INTO v_cur_holder, v_cur_until
    FROM public.system_state
   WHERE id = 1
   FOR UPDATE;

  IF v_cur_until IS NOT NULL AND v_cur_until > v_now AND v_cur_holder IS DISTINCT FROM p_holder THEN
    RETURN pg_catalog.jsonb_build_object(
      'acquired', false,
      'held_by', v_cur_holder,
      'lease_until', v_cur_until
    );
  END IF;

  UPDATE public.system_state
     SET cron_lease_holder = p_holder,
         cron_lease_until  = v_lease_until
   WHERE id = 1;

  RETURN pg_catalog.jsonb_build_object(
    'acquired', true,
    'held_by', p_holder,
    'lease_until', v_lease_until
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_cron_lease_atomic(
  p_holder TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_updated INTEGER := 0;
BEGIN
  UPDATE public.system_state
     SET cron_lease_holder = NULL,
         cron_lease_until  = NULL
   WHERE id = 1
     AND cron_lease_holder = p_holder;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Exact-Cell Lookup & Import Ownership Probe RPCs (Eliminates 1k Cap & 414)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fetch_daily_logs_by_cells(
  p_user_id UUID,
  p_cells   JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_cells IS NULL OR pg_catalog.jsonb_typeof(p_cells) <> 'array' THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d)), '[]'::jsonb)
    INTO v_rows
    FROM (
      SELECT DISTINCT
             (elem->>'action_id')::UUID AS action_id,
             (elem->>'log_date')::DATE  AS log_date
        FROM pg_catalog.jsonb_array_elements(p_cells) AS elem
       WHERE NULLIF(elem->>'action_id', '') IS NOT NULL
         AND NULLIF(elem->>'log_date', '')  IS NOT NULL
    ) AS c
    JOIN public.daily_logs AS d
      ON d.user_id   = p_user_id
     AND d.action_id = c.action_id
     AND d.log_date  = c.log_date;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION public.probe_import_ownership(
  p_user_id    UUID,
  p_period_ids UUID[] DEFAULT '{}'::UUID[],
  p_action_ids UUID[] DEFAULT '{}'::UUID[],
  p_tv_ids     UUID[] DEFAULT '{}'::UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_foreign_periods UUID[];
  v_foreign_actions UUID[];
  v_foreign_tvs     UUID[];
  v_owned_periods   UUID[];
  v_owned_actions   UUID[];
  v_owned_tvs       UUID[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  SELECT
    COALESCE(ARRAY_AGG(id) FILTER (WHERE user_id <> p_user_id), '{}'::UUID[]),
    COALESCE(ARRAY_AGG(id) FILTER (WHERE user_id = p_user_id), '{}'::UUID[])
    INTO v_foreign_periods, v_owned_periods
    FROM public.periods
   WHERE id = ANY(COALESCE(p_period_ids, '{}'::UUID[]));

  SELECT
    COALESCE(ARRAY_AGG(id) FILTER (WHERE user_id <> p_user_id), '{}'::UUID[]),
    COALESCE(ARRAY_AGG(id) FILTER (WHERE user_id = p_user_id), '{}'::UUID[])
    INTO v_foreign_actions, v_owned_actions
    FROM public.actions
   WHERE id = ANY(COALESCE(p_action_ids, '{}'::UUID[]));

  SELECT
    COALESCE(ARRAY_AGG(id) FILTER (WHERE user_id <> p_user_id), '{}'::UUID[]),
    COALESCE(ARRAY_AGG(id) FILTER (WHERE user_id = p_user_id), '{}'::UUID[])
    INTO v_foreign_tvs, v_owned_tvs
    FROM public.target_versions
   WHERE id = ANY(COALESCE(p_tv_ids, '{}'::UUID[]));

  RETURN pg_catalog.jsonb_build_object(
    'has_foreign_collision', (
      COALESCE(pg_catalog.array_length(v_foreign_periods, 1), 0) > 0
      OR COALESCE(pg_catalog.array_length(v_foreign_actions, 1), 0) > 0
      OR COALESCE(pg_catalog.array_length(v_foreign_tvs, 1), 0) > 0
    ),
    'foreign_period_ids', v_foreign_periods,
    'foreign_action_ids', v_foreign_actions,
    'foreign_tv_ids', v_foreign_tvs,
    'owned_period_ids', v_owned_periods,
    'owned_action_ids', v_owned_actions,
    'owned_tv_ids', v_owned_tvs
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Chunked Audit-Log Trimmer & Daily Maintenance RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trim_audit_logs_if_needed(
  p_max_rows        BIGINT  DEFAULT 35000,
  p_emergency_bytes BIGINT  DEFAULT 104857600, -- 100 MiB ceiling
  p_batch_limit     INTEGER DEFAULT 5000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_bytes         BIGINT;
  v_est_rows      BIGINT;
  v_batch_size    INTEGER := GREATEST(500, LEAST(COALESCE(p_batch_limit, 5000), 10000));
  v_cutoff        TIMESTAMPTZ;
  v_loop          INTEGER := 0;
  v_batch_deleted INTEGER := 0;
  v_total_deleted INTEGER := 0;
BEGIN
  SELECT pg_catalog.pg_total_relation_size('public.audit_logs') INTO v_bytes;
  SELECT GREATEST(0, COALESCE(c.reltuples::BIGINT, 0))
    INTO v_est_rows
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'audit_logs';

  -- Normal retention: always prune rows > 30 days; over row cap: > 7 days; emergency bytes: > 24 hours.
  IF v_bytes > p_emergency_bytes THEN
    v_cutoff := pg_catalog.now() - INTERVAL '24 hours';
  ELSIF v_est_rows > p_max_rows THEN
    v_cutoff := pg_catalog.now() - INTERVAL '7 days';
  ELSE
    v_cutoff := pg_catalog.now() - INTERVAL '30 days';
  END IF;

  WHILE v_loop < 10 LOOP
    v_loop := v_loop + 1;

    WITH oldest AS (
      SELECT id
        FROM public.audit_logs
       WHERE created_at < v_cutoff
       ORDER BY created_at ASC, id ASC
       LIMIT v_batch_size
    )
    DELETE FROM public.audit_logs a
    USING oldest o
    WHERE a.id = o.id;

    GET DIAGNOSTICS v_batch_deleted = ROW_COUNT;
    v_total_deleted := v_total_deleted + v_batch_deleted;

    EXIT WHEN v_batch_deleted < v_batch_size;
  END LOOP;

  -- Overflow ring-buffer guard: if an error/abuse flood filled audit_logs within <24h,
  -- drop oldest rows regardless of created_at while preserving newest rows.
  IF v_bytes > p_emergency_bytes OR (v_est_rows - v_total_deleted) > p_max_rows THEN
    DECLARE
      v_keep_rows BIGINT := CASE
        WHEN v_bytes > p_emergency_bytes THEN LEAST(GREATEST(p_max_rows, 0), 5000)
        ELSE GREATEST(p_max_rows, 5000)
      END;
      v_keep_cutoff TIMESTAMPTZ;
      v_keep_id     UUID;
    BEGIN
      SELECT created_at, id
        INTO v_keep_cutoff, v_keep_id
        FROM public.audit_logs
       ORDER BY created_at DESC, id DESC
       OFFSET v_keep_rows
       LIMIT 1;

      IF FOUND THEN
        WHILE v_loop < 10 LOOP
          v_loop := v_loop + 1;

          WITH overflow_oldest AS (
            SELECT id
              FROM public.audit_logs
             WHERE (created_at, id) <= (v_keep_cutoff, v_keep_id)
             ORDER BY created_at ASC, id ASC
             LIMIT v_batch_size
          )
          DELETE FROM public.audit_logs a
          USING overflow_oldest o
          WHERE a.id = o.id;

          GET DIAGNOSTICS v_batch_deleted = ROW_COUNT;
          v_total_deleted := v_total_deleted + v_batch_deleted;

          EXIT WHEN v_batch_deleted < v_batch_size;
        END LOOP;
      END IF;
    END;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'bytes_observed', v_bytes,
    'rows_before', v_est_rows,
    'deleted_count', v_total_deleted
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.run_daily_maintenance_batch(
  p_batch_limit INTEGER DEFAULT 5000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_lim           INTEGER     := GREATEST(500, LEAST(COALESCE(p_batch_limit, 5000), 10000));
  v_now           TIMESTAMPTZ := pg_catalog.now();
  v_cutoff_90d    TIMESTAMPTZ := v_now - INTERVAL '90 days';
  v_cutoff_90d_dt DATE        := (v_cutoff_90d AT TIME ZONE 'UTC')::DATE;
  v_cutoff_24h    TIMESTAMPTZ := v_now - INTERVAL '24 hours';
  v_cutoff_180d   TIMESTAMPTZ := v_now - INTERVAL '180 days';
  d_mut           INTEGER := 0;
  d_rem           INTEGER := 0;
  d_rl            INTEGER := 0;
  d_prt           INTEGER := 0;
  d_notif         INTEGER := 0;
  d_push          INTEGER := 0;
BEGIN
  WITH doomed AS (
    SELECT user_id, mutation_id
      FROM public.applied_mutations
     WHERE applied_at < v_cutoff_90d
     LIMIT v_lim
  )
  DELETE FROM public.applied_mutations t
  USING doomed d
  WHERE t.user_id = d.user_id AND t.mutation_id = d.mutation_id;
  GET DIAGNOSTICS d_mut = ROW_COUNT;

  WITH doomed AS (
    SELECT id
      FROM public.reminder_dispatches
     WHERE islamic_date < v_cutoff_90d_dt
     LIMIT v_lim
  )
  DELETE FROM public.reminder_dispatches t
  USING doomed d
  WHERE t.id = d.id;
  GET DIAGNOSTICS d_rem = ROW_COUNT;

  WITH doomed AS (
    SELECT ip_hash
      FROM public.unlock_rate_limits
     WHERE updated_at < v_cutoff_24h
     LIMIT v_lim
  )
  DELETE FROM public.unlock_rate_limits t
  USING doomed d
  WHERE t.ip_hash = d.ip_hash;
  GET DIAGNOSTICS d_rl = ROW_COUNT;

  WITH doomed AS (
    SELECT id
      FROM public.password_reset_tokens
     WHERE expires_at < v_cutoff_24h
     LIMIT v_lim
  )
  DELETE FROM public.password_reset_tokens t
  USING doomed d
  WHERE t.id = d.id;
  GET DIAGNOSTICS d_prt = ROW_COUNT;

  WITH doomed AS (
    SELECT id
      FROM public.user_notifications
     WHERE created_at < v_cutoff_90d
     LIMIT v_lim
  )
  DELETE FROM public.user_notifications t
  USING doomed d
  WHERE t.id = d.id;
  GET DIAGNOSTICS d_notif = ROW_COUNT;

  WITH doomed AS (
    SELECT ps.id
      FROM public.push_subscriptions ps
      JOIN public.users u ON u.id = ps.user_id
     WHERE u.is_active = false
        OR ps.session_version <> u.session_version
        OR COALESCE(ps.last_used_at, ps.created_at) < v_cutoff_180d
     LIMIT v_lim
  )
  DELETE FROM public.push_subscriptions t
  USING doomed d
  WHERE t.id = d.id;
  GET DIAGNOSTICS d_push = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'applied_mutations', d_mut,
    'reminder_dispatches', d_rem,
    'unlock_rate_limits', d_rl,
    'password_reset_tokens', d_prt,
    'user_notifications', d_notif,
    'push_subscriptions', d_push
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Atomic Reorder & Unreferenced Target Version Update RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reorder_schema_atomic(
  p_user_id UUID,
  p_target  TEXT,
  p_items   JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item          JSONB;
  v_item_id       UUID;
  v_sort_order    SMALLINT;
  v_period_id     UUID;
  v_period_side   TEXT;
  v_updated_row   INTEGER;
  v_updated_count INTEGER := 0;
  v_failed_ids    UUID[]  := '{}'::UUID[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_target NOT IN ('periods', 'actions') THEN
    RAISE EXCEPTION 'Invalid reorder target: %', p_target;
  END IF;

  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be a JSON array';
  END IF;

  IF pg_catalog.jsonb_array_length(p_items) > 300 THEN
    RAISE EXCEPTION 'Too many reorder items (max 300)';
  END IF;

  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_items)
  LOOP
    v_item_id    := (v_item->>'id')::UUID;
    v_sort_order := (v_item->>'sort_order')::SMALLINT;

    IF p_target = 'periods' THEN
      UPDATE public.periods
         SET sort_order = v_sort_order,
             updated_at = pg_catalog.now()
       WHERE id = v_item_id
         AND user_id = p_user_id;
      GET DIAGNOSTICS v_updated_row = ROW_COUNT;
    ELSE
      IF v_item ? 'period_id' AND NULLIF(v_item->>'period_id', '') IS NOT NULL THEN
        v_period_id := (v_item->>'period_id')::UUID;
        SELECT side
          INTO v_period_side
          FROM public.periods
         WHERE id = v_period_id
           AND user_id = p_user_id;

        IF NOT FOUND THEN
          v_failed_ids := array_append(v_failed_ids, v_item_id);
          CONTINUE;
        END IF;

        IF v_period_side = 'TIME_BOUND' THEN
          UPDATE public.actions
             SET sort_order            = v_sort_order,
                 period_id             = v_period_id,
                 bound_time_period_id  = NULL,
                 bound_time_period_ids = '{}'::UUID[],
                 updated_at            = pg_catalog.now()
           WHERE id = v_item_id
             AND user_id = p_user_id;
        ELSE
          UPDATE public.actions
             SET sort_order = v_sort_order,
                 period_id  = v_period_id,
                 updated_at = pg_catalog.now()
           WHERE id = v_item_id
             AND user_id = p_user_id;
        END IF;
        GET DIAGNOSTICS v_updated_row = ROW_COUNT;
      ELSE
        UPDATE public.actions
           SET sort_order = v_sort_order,
               updated_at = pg_catalog.now()
         WHERE id = v_item_id
           AND user_id = p_user_id;
        GET DIAGNOSTICS v_updated_row = ROW_COUNT;
      END IF;
    END IF;

    IF v_updated_row > 0 THEN
      v_updated_count := v_updated_count + 1;
    ELSE
      v_failed_ids := array_append(v_failed_ids, v_item_id);
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'updated_count', v_updated_count,
    'failed_ids', v_failed_ids
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_target_version_if_unreferenced_atomic(
  p_user_id UUID,
  p_id      UUID,
  p_patch   JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_existing public.target_versions%ROWTYPE;
  v_updated  public.target_versions%ROWTYPE;
  v_ref_id   UUID;
BEGIN
  IF p_user_id IS NULL OR p_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id and p_id are required';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.target_versions
   WHERE id = p_id
     AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT action_id
    INTO v_ref_id
    FROM public.daily_logs
   WHERE user_id = p_user_id
     AND target_version_id = p_id
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'referenced');
  END IF;

  BEGIN
    UPDATE public.target_versions
       SET effective_from = CASE
             WHEN p_patch ? 'effective_from' THEN (p_patch->>'effective_from')::DATE
             ELSE effective_from
           END,
           target_label = CASE
             WHEN p_patch ? 'target_label' THEN p_patch->>'target_label'
             ELSE target_label
           END,
           target_value = CASE
             WHEN p_patch ? 'target_value' THEN NULLIF(p_patch->>'target_value', '')::NUMERIC
             ELSE target_value
           END,
           target_unit = CASE
             WHEN p_patch ? 'target_unit' THEN NULLIF(p_patch->>'target_unit', '')
             ELSE target_unit
           END,
           direction = CASE
             WHEN p_patch ? 'direction' THEN p_patch->>'direction'
             ELSE direction
           END
     WHERE id = p_id
       AND user_id = p_user_id
     RETURNING * INTO v_updated;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'duplicate_effective_date');
  END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'updated',
    'target_version', pg_catalog.to_jsonb(v_updated)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Harden commit_sync_batch (Intra-Batch ABA Cell-Poisoning Guard)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.commit_sync_batch(
  p_user_id                  UUID,
  p_items                    JSONB,
  p_expected_workspace_epoch INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_epoch          INTEGER;
  v_item           JSONB;
  v_mut_id         UUID;
  v_action_id      UUID;
  v_log_date       DATE;
  v_exp_ver        BIGINT;
  v_cell_key       TEXT;
  v_poisoned_cells TEXT[] := '{}'::TEXT[];
  v_claimed        INTEGER;
  v_existing       public.daily_logs%ROWTYPE;
  v_written        public.daily_logs%ROWTYPE;
  v_results        JSONB := '[]'::jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be a JSON array';
  END IF;

  -- Serialize against reset_workspace_atomic / delete_* / upsert_import_entities_atomic (FOR UPDATE)
  SELECT workspace_epoch
    INTO v_epoch
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'app_settings row not found for user';
  END IF;

  IF p_expected_workspace_epoch IS NOT NULL AND v_epoch <> p_expected_workspace_epoch THEN
    RETURN pg_catalog.jsonb_build_object(
      'workspace_epoch_mismatch', true,
      'server_workspace_epoch', v_epoch
    );
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_items)
  LOOP
    v_mut_id    := (v_item->>'mutation_id')::UUID;
    v_action_id := (v_item->>'action_id')::UUID;
    v_log_date  := (v_item->>'log_date')::DATE;
    v_exp_ver   := NULLIF(v_item->>'expected_row_version', '')::BIGINT;
    v_cell_key  := v_action_id::TEXT || '::' || v_log_date::TEXT;

    -- Intra-batch ABA guard: if an earlier mutation on this cell hit race_conflict
    -- or failed, do NOT let a chained later mutation match a concurrent device's row_version.
    IF v_cell_key = ANY(v_poisoned_cells) THEN
      SELECT * INTO v_existing
        FROM public.daily_logs
       WHERE user_id = p_user_id
         AND action_id = v_action_id
         AND log_date = v_log_date;

      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'mutation_id', v_mut_id,
          'outcome', 'race_conflict',
          'resolved_row', CASE WHEN FOUND THEN pg_catalog.to_jsonb(v_existing) ELSE NULL END
        )
      );
      CONTINUE;
    END IF;

    BEGIN
      PERFORM 1
        FROM public.actions
       WHERE id = v_action_id
         AND user_id = p_user_id;

      IF NOT FOUND THEN
        v_poisoned_cells := array_append(v_poisoned_cells, v_cell_key);
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'mutation_id', v_mut_id,
            'outcome', 'rejected',
            'error', 'Action not found'
          )
        );
        CONTINUE;
      END IF;

      INSERT INTO public.applied_mutations (user_id, mutation_id)
      VALUES (p_user_id, v_mut_id)
      ON CONFLICT (user_id, mutation_id) DO NOTHING;

      GET DIAGNOSTICS v_claimed = ROW_COUNT;

      IF v_claimed = 0 THEN
        SELECT * INTO v_existing
          FROM public.daily_logs
         WHERE user_id = p_user_id
           AND action_id = v_action_id
           AND log_date = v_log_date;

        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'mutation_id', v_mut_id,
            'outcome', 'already_applied',
            'resolved_row', CASE WHEN FOUND THEN pg_catalog.to_jsonb(v_existing) ELSE NULL END
          )
        );
        CONTINUE;
      END IF;

      IF v_exp_ver IS NULL THEN
        INSERT INTO public.daily_logs (
          user_id, action_id, log_date, availability_override, status, percent_value,
          qadaa_resolved_at, qadaa_dismissed_at, target_version_id, note, note_updated_at,
          row_version, last_mutation_id, last_device_id, client_updated_at, updated_at
        ) VALUES (
          p_user_id,
          v_action_id,
          v_log_date,
          NULLIF(v_item->>'availability_override', ''),
          NULLIF(v_item->>'status', ''),
          NULLIF(v_item->>'percent_value', '')::SMALLINT,
          NULLIF(v_item->>'qadaa_resolved_at', '')::TIMESTAMPTZ,
          NULLIF(v_item->>'qadaa_dismissed_at', '')::TIMESTAMPTZ,
          NULLIF(v_item->>'target_version_id', '')::UUID,
          v_item->>'note',
          NULLIF(v_item->>'note_updated_at', '')::TIMESTAMPTZ,
          1,
          v_mut_id,
          NULLIF(v_item->>'device_id', '')::UUID,
          (v_item->>'client_updated_at')::TIMESTAMPTZ,
          pg_catalog.now()
        )
        ON CONFLICT (action_id, log_date) DO NOTHING
        RETURNING * INTO v_written;

        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'MC001';
        END IF;
      ELSE
        UPDATE public.daily_logs SET
          availability_override = NULLIF(v_item->>'availability_override', ''),
          status                = NULLIF(v_item->>'status', ''),
          percent_value         = NULLIF(v_item->>'percent_value', '')::SMALLINT,
          qadaa_resolved_at     = NULLIF(v_item->>'qadaa_resolved_at', '')::TIMESTAMPTZ,
          qadaa_dismissed_at    = NULLIF(v_item->>'qadaa_dismissed_at', '')::TIMESTAMPTZ,
          target_version_id     = NULLIF(v_item->>'target_version_id', '')::UUID,
          note                  = v_item->>'note',
          note_updated_at       = NULLIF(v_item->>'note_updated_at', '')::TIMESTAMPTZ,
          row_version           = public.daily_logs.row_version + 1,
          last_mutation_id      = v_mut_id,
          last_device_id        = NULLIF(v_item->>'device_id', '')::UUID,
          client_updated_at     = (v_item->>'client_updated_at')::TIMESTAMPTZ,
          updated_at            = pg_catalog.now()
        WHERE user_id = p_user_id
          AND action_id = v_action_id
          AND log_date = v_log_date
          AND row_version = v_exp_ver
        RETURNING * INTO v_written;

        IF NOT FOUND THEN
          RAISE EXCEPTION USING ERRCODE = 'MC001';
        END IF;
      END IF;

      v_results := v_results || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'mutation_id', v_mut_id,
          'outcome', 'applied',
          'resolved_row', pg_catalog.to_jsonb(v_written)
        )
      );

    EXCEPTION
      WHEN SQLSTATE 'MC001' THEN
        v_poisoned_cells := array_append(v_poisoned_cells, v_cell_key);
        SELECT * INTO v_existing
          FROM public.daily_logs
         WHERE user_id = p_user_id
           AND action_id = v_action_id
           AND log_date = v_log_date;

        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'mutation_id', v_mut_id,
            'outcome', 'race_conflict',
            'resolved_row', CASE WHEN FOUND THEN pg_catalog.to_jsonb(v_existing) ELSE NULL END
          )
        );

      WHEN data_exception OR integrity_constraint_violation THEN
        v_poisoned_cells := array_append(v_poisoned_cells, v_cell_key);
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'mutation_id', v_mut_id,
            'outcome', 'rejected',
            'error', 'Constraint validation failed'
          )
        );
    END;
  END LOOP;

  RETURN v_results;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Harden Lock Hierarchy on delete_action_atomic, delete_period_atomic &
--     upsert_import_entities_atomic (app_settings FOR UPDATE + TIME_BOUND check)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_action_atomic(
  p_user_id   UUID,
  p_action_id UUID,
  p_force     BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_title     TEXT;
  v_period_id UUID;
  v_log_count INTEGER := 0;
  v_new_epoch INTEGER := NULL;
BEGIN
  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  SELECT title, period_id
    INTO v_title, v_period_id
    FROM public.actions
   WHERE id = p_action_id
     AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COUNT(*)::INTEGER
    INTO v_log_count
    FROM public.daily_logs
   WHERE user_id = p_user_id
     AND action_id = p_action_id
     AND (
       status IS NOT NULL
       OR availability_override IS NOT NULL
       OR note IS NOT NULL
     );

  IF v_log_count > 0 AND NOT COALESCE(p_force, false) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'has_history',
      'log_count', v_log_count,
      'title', v_title,
      'period_id', v_period_id
    );
  END IF;

  DELETE FROM public.daily_logs      WHERE user_id = p_user_id AND action_id = p_action_id;
  DELETE FROM public.target_versions WHERE user_id = p_user_id AND action_id = p_action_id;
  DELETE FROM public.actions         WHERE user_id = p_user_id AND id = p_action_id;

  IF v_log_count > 0 THEN
    UPDATE public.app_settings
       SET workspace_epoch = workspace_epoch + 1,
           updated_at      = pg_catalog.now()
     WHERE user_id = p_user_id
     RETURNING workspace_epoch INTO v_new_epoch;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'deleted',
    'deleted_logs_count', v_log_count,
    'title', v_title,
    'period_id', v_period_id,
    'workspace_epoch', v_new_epoch
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_period_atomic(
  p_user_id   UUID,
  p_period_id UUID,
  p_force     BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_title        TEXT;
  v_side         TEXT;
  v_child_ids    UUID[] := '{}'::UUID[];
  v_action_count INTEGER := 0;
  v_bound_count  INTEGER := 0;
  v_log_count    INTEGER := 0;
  v_new_epoch    INTEGER := NULL;
BEGIN
  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  SELECT title, side
    INTO v_title, v_side
    FROM public.periods
   WHERE id = p_period_id
     AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COALESCE(ARRAY_AGG(locked.id), '{}'::UUID[])
    INTO v_child_ids
    FROM (
      SELECT id
        FROM public.actions
       WHERE user_id = p_user_id
         AND period_id = p_period_id
       ORDER BY id ASC
       FOR UPDATE
    ) AS locked;

  v_action_count := COALESCE(array_length(v_child_ids, 1), 0);

  SELECT COUNT(*)::INTEGER
    INTO v_bound_count
    FROM public.actions
   WHERE user_id = p_user_id
     AND (bound_time_period_id = p_period_id OR p_period_id = ANY(bound_time_period_ids))
     AND period_id <> p_period_id;

  IF v_action_count > 0 THEN
    SELECT COUNT(*)::INTEGER
      INTO v_log_count
      FROM public.daily_logs
     WHERE user_id = p_user_id
       AND action_id = ANY(v_child_ids)
       AND (
         status IS NOT NULL
         OR availability_override IS NOT NULL
         OR note IS NOT NULL
       );
  END IF;

  IF (v_action_count > 0 OR v_log_count > 0 OR v_bound_count > 0)
     AND NOT COALESCE(p_force, false) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_log_count > 0 THEN 'has_history' ELSE 'has_children' END,
      'action_count', v_action_count,
      'log_count', v_log_count,
      'bound_action_count', v_bound_count,
      'title', v_title,
      'side', v_side
    );
  END IF;

  IF v_bound_count > 0 THEN
    UPDATE public.actions
       SET bound_time_period_ids = array_remove(bound_time_period_ids, p_period_id),
           bound_time_period_id  = (array_remove(bound_time_period_ids, p_period_id))[1],
           updated_at            = pg_catalog.now()
     WHERE user_id = p_user_id
       AND (bound_time_period_id = p_period_id OR p_period_id = ANY(bound_time_period_ids))
       AND period_id <> p_period_id;
  END IF;

  IF v_action_count > 0 THEN
    DELETE FROM public.daily_logs      WHERE user_id = p_user_id AND action_id = ANY(v_child_ids);
    DELETE FROM public.target_versions WHERE user_id = p_user_id AND action_id = ANY(v_child_ids);
    DELETE FROM public.actions         WHERE user_id = p_user_id AND id = ANY(v_child_ids);
  END IF;

  DELETE FROM public.periods WHERE user_id = p_user_id AND id = p_period_id;

  IF v_log_count > 0 THEN
    UPDATE public.app_settings
       SET workspace_epoch = workspace_epoch + 1,
           updated_at      = pg_catalog.now()
     WHERE user_id = p_user_id
     RETURNING workspace_epoch INTO v_new_epoch;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'deleted',
    'deleted_actions_count', v_action_count,
    'deleted_logs_count', v_log_count,
    'unbound_actions_count', v_bound_count,
    'title', v_title,
    'side', v_side,
    'workspace_epoch', v_new_epoch
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_import_entities_atomic(
  p_user_id         UUID,
  p_periods         JSONB DEFAULT '[]'::jsonb,
  p_actions         JSONB DEFAULT '[]'::jsonb,
  p_target_versions JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item              JSONB;
  v_written_id        UUID;
  v_periods_cnt       INTEGER := 0;
  v_actions_cnt       INTEGER := 0;
  v_targets_cnt       INTEGER := 0;
  v_disabled_arr      SMALLINT[];
  v_bound_arr         UUID[];
  v_primary_bnd       UUID;
  v_schedule          JSONB;
  v_action_period_id  UUID;
  v_action_period_sd  TEXT;
  v_valid_bound_cnt   INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_periods IS NOT NULL AND pg_catalog.jsonb_typeof(p_periods) = 'array'
     AND pg_catalog.jsonb_array_length(p_periods) > 100 THEN
    RAISE EXCEPTION 'Too many periods in import chunk (max 100)';
  END IF;
  IF p_actions IS NOT NULL AND pg_catalog.jsonb_typeof(p_actions) = 'array'
     AND pg_catalog.jsonb_array_length(p_actions) > 500 THEN
    RAISE EXCEPTION 'Too many actions in import chunk (max 500)';
  END IF;
  IF p_target_versions IS NOT NULL AND pg_catalog.jsonb_typeof(p_target_versions) = 'array'
     AND pg_catalog.jsonb_array_length(p_target_versions) > 1000 THEN
    RAISE EXCEPTION 'Too many target_versions in import chunk (max 1000)';
  END IF;

  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF p_periods IS NOT NULL AND pg_catalog.jsonb_typeof(p_periods) = 'array' THEN
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_periods)
    LOOP
      INSERT INTO public.periods (
        id, user_id, title, side, sort_order,
        start_anchor, start_offset_min, start_fixed_hhmm,
        end_anchor, end_offset_min, end_fixed_hhmm,
        ntfy_enabled, ntfy_mode, ntfy_offset_min,
        active_from, archived_at, updated_at
      ) VALUES (
        (v_item->>'id')::UUID,
        p_user_id,
        v_item->>'title',
        v_item->>'side',
        (v_item->>'sort_order')::SMALLINT,
        NULLIF(v_item->>'start_anchor', ''),
        COALESCE((v_item->>'start_offset_min')::SMALLINT, 0),
        NULLIF(v_item->>'start_fixed_hhmm', ''),
        NULLIF(v_item->>'end_anchor', ''),
        COALESCE((v_item->>'end_offset_min')::SMALLINT, 0),
        NULLIF(v_item->>'end_fixed_hhmm', ''),
        COALESCE((v_item->>'ntfy_enabled')::BOOLEAN, true),
        NULLIF(v_item->>'ntfy_mode', ''),
        COALESCE((v_item->>'ntfy_offset_min')::SMALLINT, 25),
        (v_item->>'active_from')::DATE,
        NULLIF(v_item->>'archived_at', '')::DATE,
        pg_catalog.now()
      )
      ON CONFLICT (id) DO UPDATE SET
        title            = EXCLUDED.title,
        side             = EXCLUDED.side,
        sort_order       = EXCLUDED.sort_order,
        start_anchor     = EXCLUDED.start_anchor,
        start_offset_min = EXCLUDED.start_offset_min,
        start_fixed_hhmm = EXCLUDED.start_fixed_hhmm,
        end_anchor       = EXCLUDED.end_anchor,
        end_offset_min   = EXCLUDED.end_offset_min,
        end_fixed_hhmm   = EXCLUDED.end_fixed_hhmm,
        ntfy_enabled     = EXCLUDED.ntfy_enabled,
        ntfy_mode        = EXCLUDED.ntfy_mode,
        ntfy_offset_min  = EXCLUDED.ntfy_offset_min,
        active_from      = EXCLUDED.active_from,
        archived_at      = EXCLUDED.archived_at,
        updated_at       = pg_catalog.now()
      WHERE public.periods.user_id = p_user_id
      RETURNING id INTO v_written_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Tenant ownership violation on period import' USING ERRCODE = '42501';
      END IF;
      v_periods_cnt := v_periods_cnt + 1;
    END LOOP;
  END IF;

  IF p_actions IS NOT NULL AND pg_catalog.jsonb_typeof(p_actions) = 'array' THEN
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_actions)
    LOOP
      v_action_period_id := (v_item->>'period_id')::UUID;

      SELECT side
        INTO v_action_period_sd
        FROM public.periods
       WHERE id = v_action_period_id
         AND user_id = p_user_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Referenced period_id does not belong to user' USING ERRCODE = '23503';
      END IF;

      SELECT COALESCE(ARRAY_AGG(elem::SMALLINT), '{}'::SMALLINT[])
        INTO v_disabled_arr
        FROM pg_catalog.jsonb_array_elements_text(
          COALESCE(v_item->'default_disabled_days', '[]'::jsonb)
        ) AS elem;

      IF v_item ? 'bound_time_period_ids'
         AND pg_catalog.jsonb_typeof(v_item->'bound_time_period_ids') = 'array' THEN
        SELECT COALESCE(ARRAY_AGG(DISTINCT elem::UUID), '{}'::UUID[])
          INTO v_bound_arr
          FROM pg_catalog.jsonb_array_elements_text(v_item->'bound_time_period_ids') AS elem
         WHERE NULLIF(elem, '') IS NOT NULL;
      ELSE
        v_bound_arr := '{}'::UUID[];
      END IF;

      v_primary_bnd := NULLIF(v_item->>'bound_time_period_id', '')::UUID;
      IF cardinality(v_bound_arr) = 0 AND v_primary_bnd IS NOT NULL THEN
        v_bound_arr := ARRAY[v_primary_bnd];
      ELSIF cardinality(v_bound_arr) > 0 THEN
        v_primary_bnd := v_bound_arr[1];
      END IF;

      -- TIME_BOUND actions never carry bound_time_period_ids; DAILY_GROUP bindings
      -- must all reference TIME_BOUND periods owned by p_user_id.
      IF v_action_period_sd = 'TIME_BOUND' THEN
        v_bound_arr   := '{}'::UUID[];
        v_primary_bnd := NULL;
      ELSIF cardinality(v_bound_arr) > 0 THEN
        SELECT COUNT(*)::INTEGER
          INTO v_valid_bound_cnt
          FROM public.periods
         WHERE user_id = p_user_id
           AND side = 'TIME_BOUND'
           AND id = ANY(v_bound_arr);

        IF v_valid_bound_cnt <> cardinality(v_bound_arr) THEN
          RAISE EXCEPTION 'Invalid bound_time_period_ids: all bound periods must be owned TIME_BOUND periods'
            USING ERRCODE = '23503';
        END IF;
      END IF;

      IF v_item ? 'disabled_days_schedule'
         AND pg_catalog.jsonb_typeof(v_item->'disabled_days_schedule') = 'array' THEN
        v_schedule := v_item->'disabled_days_schedule';
      ELSE
        v_schedule := '[]'::jsonb;
      END IF;

      INSERT INTO public.actions (
        id, user_id, period_id, bound_time_period_id, bound_time_period_ids,
        title, sort_order,
        is_mosque_action, is_qadaa_eligible, supports_percentage,
        include_in_normal_day_preset, analytics_role,
        default_disabled_days, disabled_days_schedule,
        active_from, archived_at, updated_at
      ) VALUES (
        (v_item->>'id')::UUID,
        p_user_id,
        v_action_period_id,
        v_primary_bnd,
        v_bound_arr,
        v_item->>'title',
        (v_item->>'sort_order')::SMALLINT,
        COALESCE((v_item->>'is_mosque_action')::BOOLEAN, false),
        COALESCE((v_item->>'is_qadaa_eligible')::BOOLEAN, false),
        COALESCE((v_item->>'supports_percentage')::BOOLEAN, false),
        COALESCE((v_item->>'include_in_normal_day_preset')::BOOLEAN, false),
        COALESCE(NULLIF(v_item->>'analytics_role', ''), 'standard'),
        v_disabled_arr,
        v_schedule,
        (v_item->>'active_from')::DATE,
        NULLIF(v_item->>'archived_at', '')::DATE,
        pg_catalog.now()
      )
      ON CONFLICT (id) DO UPDATE SET
        period_id                    = EXCLUDED.period_id,
        bound_time_period_id         = EXCLUDED.bound_time_period_id,
        bound_time_period_ids        = EXCLUDED.bound_time_period_ids,
        title                        = EXCLUDED.title,
        sort_order                   = EXCLUDED.sort_order,
        is_mosque_action             = EXCLUDED.is_mosque_action,
        is_qadaa_eligible            = EXCLUDED.is_qadaa_eligible,
        supports_percentage          = EXCLUDED.supports_percentage,
        include_in_normal_day_preset = EXCLUDED.include_in_normal_day_preset,
        analytics_role               = EXCLUDED.analytics_role,
        default_disabled_days        = EXCLUDED.default_disabled_days,
        disabled_days_schedule       = EXCLUDED.disabled_days_schedule,
        active_from                  = EXCLUDED.active_from,
        archived_at                  = EXCLUDED.archived_at,
        updated_at                   = pg_catalog.now()
      WHERE public.actions.user_id = p_user_id
      RETURNING id INTO v_written_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Tenant ownership violation on action import' USING ERRCODE = '42501';
      END IF;
      v_actions_cnt := v_actions_cnt + 1;
    END LOOP;
  END IF;

  IF p_target_versions IS NOT NULL AND pg_catalog.jsonb_typeof(p_target_versions) = 'array' THEN
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_target_versions)
    LOOP
      INSERT INTO public.target_versions (
        id, user_id, action_id, effective_from,
        target_label, target_value, target_unit, direction
      ) VALUES (
        (v_item->>'id')::UUID,
        p_user_id,
        (v_item->>'action_id')::UUID,
        (v_item->>'effective_from')::DATE,
        v_item->>'target_label',
        NULLIF(v_item->>'target_value', '')::NUMERIC,
        NULLIF(v_item->>'target_unit', ''),
        COALESCE(NULLIF(v_item->>'direction', ''), 'level_up')
      )
      ON CONFLICT (id) DO UPDATE SET
        effective_from = EXCLUDED.effective_from,
        target_label   = EXCLUDED.target_label,
        target_value   = EXCLUDED.target_value,
        target_unit    = EXCLUDED.target_unit,
        direction      = EXCLUDED.direction
      WHERE public.target_versions.user_id = p_user_id
        AND public.target_versions.action_id = EXCLUDED.action_id
      RETURNING id INTO v_written_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Tenant ownership violation on target_version import' USING ERRCODE = '42501';
      END IF;
      v_targets_cnt := v_targets_cnt + 1;
    END LOOP;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'periods_written', v_periods_cnt,
    'actions_written', v_actions_cnt,
    'target_versions_written', v_targets_cnt
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Upgrade create_user_with_settings_atomic_v2 (Avoid Lock When max_users IS NULL
--     & Re-Check Registration Policy Atomically)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_user_with_settings_atomic_v2(
  TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT
);

CREATE OR REPLACE FUNCTION public.create_user_with_settings_atomic_v2(
  p_username                    TEXT,
  p_password_hash               TEXT,
  p_display_name                TEXT    DEFAULT NULL,
  p_google_sub                  TEXT    DEFAULT NULL,
  p_google_email                TEXT    DEFAULT NULL,
  p_invite_code_id              UUID    DEFAULT NULL,
  p_enforce_max_users           BOOLEAN DEFAULT true,
  p_initial_changelog_version   TEXT    DEFAULT NULL,
  p_auth_method                 TEXT    DEFAULT NULL,
  p_enforce_registration_policy BOOLEAN DEFAULT false,
  p_used_env_invite_fallback    BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_reg_mode        TEXT;
  v_allowed_auth    TEXT;
  v_max_users       INTEGER;
  v_user_count      INTEGER;
  v_inv_active      BOOLEAN;
  v_inv_expires_at  TIMESTAMPTZ;
  v_inv_max_uses    INTEGER;
  v_inv_uses_count  INTEGER;
  v_user_id         UUID;
  v_username        TEXT;
  v_display_name    TEXT;
  v_session_version INTEGER;
  v_constraint      TEXT;
BEGIN
  -- 1. Read policy without global row lock first
  SELECT registration_mode, allowed_auth_methods, max_users
    INTO v_reg_mode, v_allowed_auth, v_max_users
    FROM public.system_state
   WHERE id = 1;

  -- 2. Only serialize on system_state(1) FOR UPDATE when max_users cap is active
  IF COALESCE(p_enforce_max_users, true) AND v_max_users IS NOT NULL THEN
    SELECT registration_mode, allowed_auth_methods, max_users
      INTO v_reg_mode, v_allowed_auth, v_max_users
      FROM public.system_state
     WHERE id = 1
     FOR UPDATE;
  END IF;

  -- 3. Optional atomic registration policy re-check (eliminates PBKDF2-window TOCTOU)
  IF COALESCE(p_enforce_registration_policy, false) THEN
    IF v_reg_mode = 'closed' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'registration_closed');
    END IF;
    IF v_reg_mode = 'invite_only'
       AND p_invite_code_id IS NULL
       AND NOT COALESCE(p_used_env_invite_fallback, false) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invite_invalid');
    END IF;
    IF (p_auth_method = 'password' AND v_allowed_auth = 'google_only')
       OR (p_auth_method = 'google' AND v_allowed_auth = 'password_only') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'auth_method_not_allowed');
    END IF;
  END IF;

  -- 4. Enforce optional max_users cap
  IF COALESCE(p_enforce_max_users, true) AND v_max_users IS NOT NULL THEN
    SELECT COUNT(*)::INTEGER
      INTO v_user_count
      FROM public.users;

    IF v_user_count >= v_max_users THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'user_limit_reached');
    END IF;
  END IF;

  -- 5. Lock & validate invite code before attempting user creation
  IF p_invite_code_id IS NOT NULL THEN
    SELECT is_active, expires_at, max_uses, uses_count
      INTO v_inv_active, v_inv_expires_at, v_inv_max_uses, v_inv_uses_count
      FROM public.invite_codes
     WHERE id = p_invite_code_id
     FOR UPDATE;

    IF NOT FOUND
       OR NOT v_inv_active
       OR (v_inv_expires_at IS NOT NULL AND v_inv_expires_at <= pg_catalog.now()) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invite_invalid');
    END IF;

    IF v_inv_max_uses IS NOT NULL AND v_inv_uses_count >= v_inv_max_uses THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invite_exhausted');
    END IF;
  END IF;

  -- 6. Insert user inside nested sub-block so unique_violation distinguishes constraint name
  BEGIN
    INSERT INTO public.users (
      username,
      password_hash,
      display_name,
      google_sub,
      google_email,
      invited_by_code_id
    )
    VALUES (
      p_username,
      p_password_hash,
      NULLIF(pg_catalog.btrim(p_display_name), ''),
      NULLIF(pg_catalog.btrim(p_google_sub), ''),
      NULLIF(pg_catalog.btrim(p_google_email), ''),
      p_invite_code_id
    )
    RETURNING id, username, display_name, session_version
      INTO v_user_id, v_username, v_display_name, v_session_version;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'users_google_sub_uidx' THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'google_sub_taken');
      END IF;
      RETURN pg_catalog.jsonb_build_object('outcome', 'username_taken');
  END;

  -- 7. Increment invite uses_count & seed app_settings strictly after user insert succeeds
  IF p_invite_code_id IS NOT NULL THEN
    UPDATE public.invite_codes
       SET uses_count = uses_count + 1
     WHERE id = p_invite_code_id;
  END IF;

  INSERT INTO public.app_settings (user_id, last_seen_changelog_version)
  VALUES (v_user_id, NULLIF(pg_catalog.btrim(p_initial_changelog_version), ''));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'created',
    'user', pg_catalog.jsonb_build_object(
      'id', v_user_id,
      'username', v_username,
      'display_name', v_display_name,
      'session_version', v_session_version
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Explicit Security Lockdown (service_role ONLY on all new/updated RPCs)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.claim_cron_lease_atomic(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_cron_lease_atomic(TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.release_cron_lease_atomic(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_cron_lease_atomic(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.fetch_daily_logs_by_cells(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fetch_daily_logs_by_cells(UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.probe_import_ownership(UUID, UUID[], UUID[], UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.probe_import_ownership(UUID, UUID[], UUID[], UUID[]) TO service_role;

REVOKE ALL ON FUNCTION public.trim_audit_logs_if_needed(BIGINT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trim_audit_logs_if_needed(BIGINT, BIGINT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.run_daily_maintenance_batch(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_daily_maintenance_batch(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.reorder_schema_atomic(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reorder_schema_atomic(UUID, TEXT, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.update_target_version_if_unreferenced_atomic(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_target_version_if_unreferenced_atomic(UUID, UUID, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.commit_sync_batch(UUID, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_sync_batch(UUID, JSONB, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.delete_action_atomic(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_action_atomic(UUID, UUID, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.delete_period_atomic(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_period_atomic(UUID, UUID, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.create_user_with_settings_atomic_v2(
  TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT, TEXT, BOOLEAN, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_user_with_settings_atomic_v2(
  TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT, TEXT, BOOLEAN, BOOLEAN
) TO service_role;

COMMIT;
