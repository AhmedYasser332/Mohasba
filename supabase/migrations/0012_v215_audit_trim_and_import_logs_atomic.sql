-- ============================================================================
-- Migration 0012: v2.1.5 Hardening
--   1. Fix `trim_audit_logs_if_needed`:
--      - `v_keep_id` was mistakenly declared `UUID` instead of `BIGINT`
--        (`public.audit_logs.id` is `BIGINT GENERATED ALWAYS AS IDENTITY`),
--        causing a guaranteed type-error crash the first time the overflow
--        ring-buffer guard executed (`> 35,000` rows or `> 100 MiB`).
--      - Reset `v_loop := 0` before the overflow `WHILE` loop so pass 1 hitting
--        10 iterations cannot starve the overflow loop to 0 iterations.
--      - Use a bounded index-only probe (`LIMIT p_max_rows + 1`) after age-based
--        pruning so sudden error floods are caught even before autovacuum
--        refreshes `pg_class.reltuples`.
--   2. Add `upsert_import_daily_logs_atomic`:
--      - Acquires `app_settings FOR UPDATE` (matching `upsert_import_entities_atomic`
--        and strictly ordered above `daily_logs` to prevent deadlocks with
--        `commit_sync_batch` which holds `app_settings FOR SHARE`).
--      - Writes imported `daily_logs` in deterministic `(action_id, log_date)`
--        order with optimistic `expected_row_version` + tenant ownership guard
--        so concurrent live syncs can never be clobbered or have `row_version`
--        moved backward.
-- ============================================================================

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
  v_bytes           BIGINT;
  v_est_rows        BIGINT;
  v_post_probe_rows BIGINT;
  v_max_rows        BIGINT  := GREATEST(COALESCE(p_max_rows, 35000), 0);
  v_batch_size      INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_limit, 5000), 10000));
  v_cutoff          TIMESTAMPTZ;
  v_loop            INTEGER := 0;
  v_batch_deleted   INTEGER := 0;
  v_total_deleted   INTEGER := 0;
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
  ELSIF v_est_rows > v_max_rows THEN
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

  -- Bounded index-only probe so sudden floods are detected even before autovacuum updates reltuples.
  SELECT COUNT(*)::BIGINT
    INTO v_post_probe_rows
    FROM (
      SELECT 1
        FROM public.audit_logs
       LIMIT v_max_rows + 1
    ) AS _probe;

  -- Overflow ring-buffer guard: if an error/abuse flood filled audit_logs within <24h,
  -- drop oldest rows regardless of created_at while preserving newest rows.
  IF v_bytes > p_emergency_bytes OR v_post_probe_rows > v_max_rows THEN
    DECLARE
      v_keep_rows BIGINT := CASE
        WHEN v_bytes > p_emergency_bytes THEN LEAST(v_max_rows, 5000)
        ELSE v_max_rows
      END;
      v_keep_cutoff TIMESTAMPTZ;
      v_keep_id     BIGINT;
    BEGIN
      SELECT created_at, id
        INTO v_keep_cutoff, v_keep_id
        FROM public.audit_logs
       ORDER BY created_at DESC, id DESC
       OFFSET v_keep_rows
       LIMIT 1;

      IF FOUND THEN
        v_loop := 0;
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
    'rows_before', GREATEST(v_est_rows, v_post_probe_rows),
    'deleted_count', v_total_deleted
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_import_daily_logs_atomic(
  p_user_id UUID,
  p_rows    JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item              JSONB;
  v_action_id         UUID;
  v_log_date          DATE;
  v_expected_version  BIGINT;
  v_existing_user_id  UUID;
  v_existing_version  BIGINT;
  v_inserted_cnt      INTEGER := 0;
  v_updated_cnt       INTEGER := 0;
  v_written_cnt       INTEGER := 0;
  v_skipped_cnt       INTEGER := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_rows IS NULL OR pg_catalog.jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array';
  END IF;

  IF pg_catalog.jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'Too many daily_logs in import chunk (max 200)';
  END IF;

  -- Serialize import writes cleanly against concurrent commit_sync_batch (app_settings FOR SHARE)
  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant app_settings row not found' USING ERRCODE = '23503';
  END IF;

  FOR v_item IN
    SELECT elem
      FROM pg_catalog.jsonb_array_elements(p_rows) AS elem
     ORDER BY (elem->>'action_id')::UUID ASC, (elem->>'log_date')::DATE ASC
  LOOP
    v_action_id := (v_item->>'action_id')::UUID;
    v_log_date  := (v_item->>'log_date')::DATE;
    v_expected_version := NULLIF(v_item->>'expected_row_version', '')::BIGINT;

    SELECT user_id, row_version
      INTO v_existing_user_id, v_existing_version
      FROM public.daily_logs
     WHERE action_id = v_action_id
       AND log_date = v_log_date
     FOR UPDATE;

    IF FOUND THEN
      IF v_existing_user_id <> p_user_id THEN
        RAISE EXCEPTION 'Tenant ownership violation on daily_logs import' USING ERRCODE = '42501';
      END IF;

      -- Guard against clobbering a concurrent live sync that advanced row_version
      IF v_expected_version IS NULL OR v_existing_version <> v_expected_version THEN
        v_skipped_cnt := v_skipped_cnt + 1;
        CONTINUE;
      END IF;

      UPDATE public.daily_logs
         SET availability_override = NULLIF(v_item->>'availability_override', ''),
             status                = NULLIF(v_item->>'status', ''),
             percent_value         = NULLIF(v_item->>'percent_value', '')::SMALLINT,
             qadaa_resolved_at     = NULLIF(v_item->>'qadaa_resolved_at', '')::TIMESTAMPTZ,
             qadaa_dismissed_at    = NULLIF(v_item->>'qadaa_dismissed_at', '')::TIMESTAMPTZ,
             target_version_id     = NULLIF(v_item->>'target_version_id', '')::UUID,
             note                  = CASE
                                       WHEN v_item ? 'note' AND pg_catalog.jsonb_typeof(v_item->'note') <> 'null'
                                       THEN v_item->>'note'
                                       ELSE NULL
                                     END,
             note_updated_at       = NULLIF(v_item->>'note_updated_at', '')::TIMESTAMPTZ,
             client_updated_at     = COALESCE(NULLIF(v_item->>'client_updated_at', '')::TIMESTAMPTZ, pg_catalog.now()),
             row_version           = v_existing_version + 1,
             last_mutation_id      = NULL,
             last_device_id        = NULL,
             updated_at            = pg_catalog.now()
       WHERE action_id = v_action_id
         AND log_date = v_log_date
         AND user_id = p_user_id;

      v_updated_cnt := v_updated_cnt + 1;
      v_written_cnt := v_written_cnt + 1;
    ELSE
      -- Row did not exist in DB; if caller expected an existing row that was concurrently deleted, skip safely
      IF v_expected_version IS NOT NULL THEN
        v_skipped_cnt := v_skipped_cnt + 1;
        CONTINUE;
      END IF;

      INSERT INTO public.daily_logs (
        action_id,
        user_id,
        log_date,
        availability_override,
        status,
        percent_value,
        qadaa_resolved_at,
        qadaa_dismissed_at,
        target_version_id,
        note,
        note_updated_at,
        client_updated_at,
        row_version,
        last_mutation_id,
        last_device_id,
        updated_at
      ) VALUES (
        v_action_id,
        p_user_id,
        v_log_date,
        NULLIF(v_item->>'availability_override', ''),
        NULLIF(v_item->>'status', ''),
        NULLIF(v_item->>'percent_value', '')::SMALLINT,
        NULLIF(v_item->>'qadaa_resolved_at', '')::TIMESTAMPTZ,
        NULLIF(v_item->>'qadaa_dismissed_at', '')::TIMESTAMPTZ,
        NULLIF(v_item->>'target_version_id', '')::UUID,
        CASE
          WHEN v_item ? 'note' AND pg_catalog.jsonb_typeof(v_item->'note') <> 'null'
          THEN v_item->>'note'
          ELSE NULL
        END,
        NULLIF(v_item->>'note_updated_at', '')::TIMESTAMPTZ,
        COALESCE(NULLIF(v_item->>'client_updated_at', '')::TIMESTAMPTZ, pg_catalog.now()),
        1,
        NULL,
        NULL,
        pg_catalog.now()
      );

      v_inserted_cnt := v_inserted_cnt + 1;
      v_written_cnt := v_written_cnt + 1;
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'written_count', v_written_cnt,
    'inserted_count', v_inserted_cnt,
    'updated_count', v_updated_cnt,
    'skipped_concurrent', v_skipped_cnt
  );
END;
$$;

-- Enforce service_role-only EXECUTE on both RPCs
REVOKE ALL ON FUNCTION public.trim_audit_logs_if_needed(BIGINT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trim_audit_logs_if_needed(BIGINT, BIGINT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_import_daily_logs_atomic(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_import_daily_logs_atomic(UUID, JSONB) TO service_role;
