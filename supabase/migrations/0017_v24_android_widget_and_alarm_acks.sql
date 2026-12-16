-- ============================================================================
-- Mohasba Tracker v2.4.0 — Native Android Widget & Cross-Device Alarm Acks
-- Migration: 0017_v24_android_widget_and_alarm_acks.sql
--
-- Strictly additive & 100% backward-compatible with v2.3.x clients/servers:
--   1. Creates public.alarm_acks (22nd table) with default-deny RLS (zero
--      permissive policies for anon/authenticated), composite PK, expiry
--      index, per-user eviction index, and partial FK index on source_device_id.
--   2. Adds SECURITY INVOKER + SET search_path = '' + service_role-only RPCs:
--      - public.upsert_alarm_ack_atomic (27th RPC)
--      - public.cleanup_expired_alarm_acks_atomic (28th RPC)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Table: public.alarm_acks (24h ephemeral cross-device Synced Dismiss state)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alarm_acks (
  user_id          UUID        NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  alarm_key        TEXT        NOT NULL CHECK (pg_catalog.char_length(alarm_key) BETWEEN 1 AND 160),
  action           TEXT        NOT NULL CHECK (action IN ('dismissed', 'snoozed', 'completed')),
  source_device_id UUID        NULL REFERENCES public.device_tokens(id) ON DELETE SET NULL,
  acked_at         TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  expires_at       TIMESTAMPTZ NOT NULL DEFAULT (pg_catalog.now() + interval '24 hours'),
  PRIMARY KEY (user_id, alarm_key)
);

CREATE INDEX IF NOT EXISTS idx_alarm_acks_expires_at
  ON public.alarm_acks (expires_at);

CREATE INDEX IF NOT EXISTS idx_alarm_acks_user_acked_at
  ON public.alarm_acks (user_id, acked_at DESC, alarm_key DESC);

CREATE INDEX IF NOT EXISTS idx_alarm_acks_source_device_id
  ON public.alarm_acks (source_device_id)
  WHERE source_device_id IS NOT NULL;

ALTER TABLE public.alarm_acks ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.alarm_acks FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.alarm_acks TO service_role;

-- ----------------------------------------------------------------------------
-- 2. RPC: upsert_alarm_ack_atomic (27th RPC)
--    Validates input, purges expired rows for caller, upserts (user_id, alarm_key)
--    with 24h TTL, and enforces bounded per-user cap of 200 active ack rows.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_alarm_ack_atomic(
  p_user_id          UUID,
  p_alarm_key        TEXT,
  p_action           TEXT,
  p_source_device_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now            TIMESTAMPTZ := pg_catalog.now();
  v_expires_at     TIMESTAMPTZ := v_now + interval '24 hours';
  v_alarm_key      TEXT := pg_catalog.btrim(COALESCE(p_alarm_key, ''));
  v_action         TEXT := pg_catalog.btrim(COALESCE(p_action, ''));
  v_safe_device_id UUID := NULL;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_user');
  END IF;

  IF pg_catalog.char_length(v_alarm_key) < 1 OR pg_catalog.char_length(v_alarm_key) > 160 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_alarm_key');
  END IF;

  IF v_action NOT IN ('dismissed', 'snoozed', 'completed') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_action');
  END IF;

  -- Verify user exists without conflicting against concurrent FK writes (FOR KEY SHARE),
  -- then serialize per-user ack cap eviction via a transaction-scoped advisory lock.
  PERFORM 1
    FROM public.users
   WHERE id = p_user_id
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'user_not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('public.alarm_acks'),
    pg_catalog.hashtext(p_user_id::text)
  );

  -- Only attach source_device_id if it still exists and belongs to this user
  IF p_source_device_id IS NOT NULL THEN
    SELECT id
      INTO v_safe_device_id
      FROM public.device_tokens
     WHERE id = p_source_device_id
       AND user_id = p_user_id;
  END IF;

  DELETE FROM public.alarm_acks
   WHERE user_id = p_user_id
     AND expires_at <= v_now;

  INSERT INTO public.alarm_acks (
    user_id,
    alarm_key,
    action,
    source_device_id,
    acked_at,
    expires_at
  )
  VALUES (
    p_user_id,
    v_alarm_key,
    v_action,
    v_safe_device_id,
    v_now,
    v_expires_at
  )
  ON CONFLICT (user_id, alarm_key) DO UPDATE
    SET action           = EXCLUDED.action,
        source_device_id = EXCLUDED.source_device_id,
        acked_at         = EXCLUDED.acked_at,
        expires_at       = EXCLUDED.expires_at;

  -- Enforce bounded cap of 200 active acks per user (evicting oldest acked_at)
  DELETE FROM public.alarm_acks AS a
   WHERE a.user_id = p_user_id
     AND a.alarm_key IN (
       SELECT old.alarm_key
         FROM public.alarm_acks AS old
        WHERE old.user_id = p_user_id
        ORDER BY old.acked_at DESC, old.alarm_key DESC
        OFFSET 200
     );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'alarm_key', v_alarm_key,
    'action', v_action,
    'source_device_id', v_safe_device_id,
    'acked_at', v_now,
    'expires_at', v_expires_at
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. RPC: cleanup_expired_alarm_acks_atomic (28th RPC)
--    Bounded batch cleanup called by daily cron maintenance.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_expired_alarm_acks_atomic(
  p_batch_limit INTEGER DEFAULT 5000
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit   INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_limit, 5000), 10000));
  v_deleted INTEGER := 0;
BEGIN
  DELETE FROM public.alarm_acks
   WHERE ctid IN (
     SELECT ctid
       FROM public.alarm_acks
      WHERE expires_at <= pg_catalog.now()
      LIMIT v_limit
   );

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Explicit privilege lockdown: service_role ONLY
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.upsert_alarm_ack_atomic(UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_alarm_ack_atomic(UUID, TEXT, TEXT, UUID) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_alarm_acks_atomic(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_alarm_acks_atomic(INTEGER) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
