-- ============================================================================
-- Mohasba Tracker v2 — Migration 0019: Atomic Fixed-Window Multi-Bucket Quotas
-- ============================================================================
-- Transaction-free migration (runner-owned transaction compatible).
-- Adds a single SECURITY INVOKER service_role-only RPC on the existing
-- public.unlock_rate_limits table for exact fixed-window multi-bucket quotas
-- (Web/Native signup velocity, Feedback hourly/daily/global/GitHub caps):
--   - Deterministic sorted row-lock order (deadlock-free)
--   - Zero sibling-bucket consumption when ANY requested bucket rejects
--   - True fixed window (never resets early on short lock expiry or double-locks)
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

REVOKE ALL ON FUNCTION public.reserve_rate_limit_quotas_atomic(JSONB, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_rate_limit_quotas_atomic(JSONB, TIMESTAMPTZ) TO service_role;

NOTIFY pgrst, 'reload schema';
