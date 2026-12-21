-- ============================================================================
-- Mohasba Tracker v2.5.0 — Maghrib Rollover, ntfy Retirement & FCM Push Tokens
-- Migration: 0018_v25_maghrib_ntfy_retire_fcm.sql
--
-- Changes:
--   1. Expands public.app_settings.rollover_mode CHECK constraint to allow
--      'MAGHRIB' alongside 'FAJR' and 'MIDNIGHT'.
--   2. Retires legacy ntfy channel secrets & index from public.app_settings
--      (drops app_settings_ntfy_active_idx, ntfy_topic_url, ntfy_access_token)
--      while keeping non-secret scheduling/pre-expiry columns intact.
--   3. Adds optional Zero-PII FCM push token columns & partial unique/lookup
--      indexes on public.device_tokens, plus fcm_broadcasted_at on
--      public.announcements to guarantee at-most-once active broadcast.
--   4. Adds SECURITY INVOKER + SET search_path = '' + service_role-only RPC:
--      - public.register_device_push_token_atomic (29th RPC)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Expand public.app_settings.rollover_mode CHECK ('FAJR','MAGHRIB','MIDNIGHT')
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT c.conname
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname = 'app_settings'
       AND c.contype = 'c'
       AND pg_catalog.pg_get_constraintdef(c.oid) ILIKE '%rollover_mode%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.app_settings DROP CONSTRAINT IF EXISTS %I',
      v_conname
    );
  END LOOP;
END;
$$;

ALTER TABLE public.app_settings
  ADD CONSTRAINT app_settings_rollover_mode_check
  CHECK (rollover_mode IN ('FAJR', 'MAGHRIB', 'MIDNIGHT'));

-- ----------------------------------------------------------------------------
-- 2. Retire ntfy channel secrets & partial index on public.app_settings
-- ----------------------------------------------------------------------------
DROP INDEX IF EXISTS public.app_settings_ntfy_active_idx;

ALTER TABLE public.app_settings
  DROP COLUMN IF EXISTS ntfy_topic_url,
  DROP COLUMN IF EXISTS ntfy_access_token;

-- ----------------------------------------------------------------------------
-- 3. Add optional FCM push columns & indexes on public.device_tokens
-- ----------------------------------------------------------------------------
ALTER TABLE public.device_tokens
  ADD COLUMN IF NOT EXISTS fcm_token TEXT NULL
    CHECK (
      fcm_token IS NULL
      OR (
        pg_catalog.char_length(fcm_token) BETWEEN 1 AND 512
        AND fcm_token !~ '[[:space:][:cntrl:]]'
      )
    ),
  ADD COLUMN IF NOT EXISTS fcm_token_updated_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS fcm_announcements_enabled BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS device_tokens_user_fcm_active_idx
  ON public.device_tokens (user_id)
  WHERE revoked_at IS NULL AND fcm_token IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS device_tokens_fcm_token_unique_idx
  ON public.device_tokens (fcm_token)
  WHERE revoked_at IS NULL AND fcm_token IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 4. Add fcm_broadcasted_at on public.announcements
-- ----------------------------------------------------------------------------
ALTER TABLE public.announcements
  ADD COLUMN IF NOT EXISTS fcm_broadcasted_at TIMESTAMPTZ NULL;

-- ----------------------------------------------------------------------------
-- 5. RPC: register_device_push_token_atomic (29th RPC)
--    Atomically transfers an FCM registration token to the caller's active
--    device_tokens row (clearing any prior active row holding the same token
--    without 23505 races) and preserves fcm_announcements_enabled when omitted.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_device_push_token_atomic(
  p_device_token_id       UUID,
  p_user_id               UUID,
  p_fcm_token             TEXT,
  p_announcements_enabled BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now         TIMESTAMPTZ := pg_catalog.now();
  v_fcm_token   TEXT := pg_catalog.btrim(COALESCE(p_fcm_token, ''));
  v_enabled     BOOLEAN;
BEGIN
  IF p_device_token_id IS NULL OR p_user_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_device');
  END IF;

  IF pg_catalog.char_length(v_fcm_token) < 1
     OR pg_catalog.char_length(v_fcm_token) > 512
     OR v_fcm_token ~ '[[:space:][:cntrl:]]'
  THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_token');
  END IF;

  -- Serialize concurrent claims on the same FCM token so the unique partial
  -- index never throws 23505 on account switch / rapid device reinstall.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('public.device_tokens.fcm_token'),
    pg_catalog.hashtext(v_fcm_token)
  );

  -- Lock caller's active device row
  PERFORM 1
    FROM public.device_tokens
   WHERE id = p_device_token_id
     AND user_id = p_user_id
     AND revoked_at IS NULL
     AND expires_at > v_now
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'device_not_found');
  END IF;

  -- Reclaim token from any other active device row (cross-account or re-login)
  UPDATE public.device_tokens
     SET fcm_token = NULL,
         fcm_token_updated_at = NULL
   WHERE fcm_token = v_fcm_token
     AND revoked_at IS NULL
     AND id <> p_device_token_id;

  -- Attach token to caller device; preserve announcements opt-out when NULL
  UPDATE public.device_tokens
     SET fcm_token = v_fcm_token,
         fcm_token_updated_at = v_now,
         fcm_announcements_enabled = COALESCE(
           p_announcements_enabled,
           fcm_announcements_enabled
         )
   WHERE id = p_device_token_id
     AND user_id = p_user_id
  RETURNING fcm_announcements_enabled INTO v_enabled;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'device_token_id', p_device_token_id,
    'fcm_announcements_enabled', v_enabled,
    'updated_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_device_push_token_atomic(UUID, UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_device_push_token_atomic(UUID, UUID, TEXT, BOOLEAN)
  TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
