-- ============================================================================
-- Mohasba Tracker v2 — Migration 0020: Concurrency-Safe Quota & Maintenance Locks
-- ============================================================================
-- Transaction-free migration (runner-owned transaction compatible).
-- Closes the concurrent-deletion race between run_daily_maintenance_batch and
-- reserve_rate_limit_quotas_atomic on public.unlock_rate_limits:
--   1. reserve_rate_limit_quotas_atomic retries INSERT + SELECT FOR UPDATE in a
--      bounded loop if a concurrent delete removes the row between statements.
--   2. run_daily_maintenance_batch locks stale unlock_rate_limits candidates
--      with FOR UPDATE SKIP LOCKED and re-checks updated_at < v_cutoff_24h in
--      the DELETE predicate so freshly-refreshed buckets are never erased.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reserve_rate_limit_quotas_atomic(
  p_buckets JSONB,
  p_now     TIMESTAMPTZ DEFAULT pg_catalog.now()
)
RETURNS TABLE(
  allowed        BOOLEAN,
  blocked_bucket TEXT,
  retry_after_ms BIGINT
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now               TIMESTAMPTZ := COALESCE(p_now, pg_catalog.now());
  v_rec               RECORD;
  v_attempts          INTEGER;
  v_window_started_at TIMESTAMPTZ;
  v_locked_until      TIMESTAMPTZ;
  v_window_end        TIMESTAMPTZ;
  v_effective_count   INTEGER;
  v_block_until       TIMESTAMPTZ;
  v_retry_ms          BIGINT;
  v_lock_retries      INTEGER;
BEGIN
  IF p_buckets IS NULL
     OR pg_catalog.jsonb_typeof(p_buckets) <> 'array'
     OR pg_catalog.jsonb_array_length(p_buckets) = 0
  THEN
    RETURN QUERY SELECT TRUE, NULL::TEXT, 0::BIGINT;
    RETURN;
  END IF;

  -- Pass 1: Acquire row locks in deterministic key ASC order and validate ALL buckets
  -- without mutating any attempt counters until every bucket passes.
  FOR v_rec IN
    SELECT
      elem->>'key' AS bucket_key,
      GREATEST(1, COALESCE((elem->>'limit')::INTEGER, 1)) AS max_limit,
      GREATEST(1000, COALESCE((elem->>'window_ms')::BIGINT, 60000)) AS window_ms
    FROM pg_catalog.jsonb_array_elements(p_buckets) AS elem
    WHERE NULLIF(pg_catalog.btrim(COALESCE(elem->>'key', '')), '') IS NOT NULL
    ORDER BY elem->>'key' ASC
  LOOP
    v_lock_retries := 0;
    LOOP
      INSERT INTO public.unlock_rate_limits (
        ip_hash,
        failed_attempts,
        locked_until,
        window_started_at,
        updated_at
      )
      VALUES (
        v_rec.bucket_key,
        0,
        NULL,
        v_now,
        v_now
      )
      ON CONFLICT (ip_hash) DO NOTHING;

      SELECT
        u.failed_attempts::INTEGER,
        u.window_started_at,
        u.locked_until
      INTO
        v_attempts,
        v_window_started_at,
        v_locked_until
      FROM public.unlock_rate_limits AS u
      WHERE u.ip_hash = v_rec.bucket_key
      FOR UPDATE;

      EXIT WHEN FOUND;

      v_lock_retries := v_lock_retries + 1;
      IF v_lock_retries >= 5 THEN
        RAISE EXCEPTION 'Failed to lock rate-limit bucket % after concurrent deletion retries', v_rec.bucket_key;
      END IF;
    END LOOP;

    v_window_end := v_window_started_at + (v_rec.window_ms * INTERVAL '1 millisecond');

    IF v_locked_until IS NOT NULL AND v_locked_until > v_now THEN
      v_block_until := GREATEST(v_window_end, v_locked_until);
      v_retry_ms := GREATEST(
        1000,
        CEIL(EXTRACT(EPOCH FROM (v_block_until - v_now)) * 1000)::BIGINT
      );
      RETURN QUERY SELECT FALSE, v_rec.bucket_key, v_retry_ms;
      RETURN;
    END IF;

    IF v_window_end <= v_now THEN
      v_effective_count := 0;
    ELSE
      v_effective_count := COALESCE(v_attempts, 0);
    END IF;

    IF v_effective_count >= v_rec.max_limit THEN
      v_retry_ms := GREATEST(
        1000,
        CEIL(EXTRACT(EPOCH FROM (v_window_end - v_now)) * 1000)::BIGINT
      );
      RETURN QUERY SELECT FALSE, v_rec.bucket_key, v_retry_ms;
      RETURN;
    END IF;
  END LOOP;

  -- Pass 2: Every bucket passed and all target rows are already locked FOR UPDATE.
  -- Commit all quota increments atomically in the same transaction.
  FOR v_rec IN
    SELECT
      elem->>'key' AS bucket_key,
      GREATEST(1000, COALESCE((elem->>'window_ms')::BIGINT, 60000)) AS window_ms
    FROM pg_catalog.jsonb_array_elements(p_buckets) AS elem
    WHERE NULLIF(pg_catalog.btrim(COALESCE(elem->>'key', '')), '') IS NOT NULL
    ORDER BY elem->>'key' ASC
  LOOP
    UPDATE public.unlock_rate_limits AS u
       SET failed_attempts = (
             CASE
               WHEN u.window_started_at + (v_rec.window_ms * INTERVAL '1 millisecond') <= v_now
                 OR (u.locked_until IS NOT NULL AND u.locked_until <= v_now)
               THEN 1
               ELSE LEAST(32767, COALESCE(u.failed_attempts, 0) + 1)
             END
           )::SMALLINT,
           window_started_at = CASE
             WHEN u.window_started_at + (v_rec.window_ms * INTERVAL '1 millisecond') <= v_now
               OR (u.locked_until IS NOT NULL AND u.locked_until <= v_now)
               OR COALESCE(u.failed_attempts, 0) = 0
             THEN v_now
             ELSE u.window_started_at
           END,
           locked_until = NULL,
           updated_at = v_now
     WHERE u.ip_hash = v_rec.bucket_key;
  END LOOP;

  RETURN QUERY SELECT TRUE, NULL::TEXT, 0::BIGINT;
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
     ORDER BY ip_hash ASC
     LIMIT v_lim
     FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.unlock_rate_limits t
  USING doomed d
  WHERE t.ip_hash = d.ip_hash
    AND t.updated_at < v_cutoff_24h;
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

REVOKE ALL ON FUNCTION public.reserve_rate_limit_quotas_atomic(JSONB, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_rate_limit_quotas_atomic(JSONB, TIMESTAMPTZ) TO service_role;

REVOKE ALL ON FUNCTION public.run_daily_maintenance_batch(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_daily_maintenance_batch(INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';
