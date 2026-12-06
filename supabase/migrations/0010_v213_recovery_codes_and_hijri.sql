-- =============================================================================
-- Migration 0010: v2.1.3 Recovery Codes & Hijri Date Preference
-- 100% purely additive (zero DROP statements, safe for live Staging & Prod).
-- =============================================================================

-- 1. One-time SHA-256 hashed account recovery codes (zero email/SMTP infra)
CREATE TABLE IF NOT EXISTS public.user_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user_unused
  ON public.user_recovery_codes (user_id, created_at DESC)
  WHERE used_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_recovery_codes_user_hash
  ON public.user_recovery_codes (user_id, code_hash);

ALTER TABLE public.user_recovery_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_recovery_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_recovery_codes TO service_role;

-- 2. Atomic recovery code consumption + password reset + session rotation
CREATE OR REPLACE FUNCTION public.consume_recovery_code_and_reset_password_atomic(
  p_user_id UUID,
  p_code_hash TEXT,
  p_new_password_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user RECORD;
  v_code_id UUID;
  v_next_version INTEGER;
  v_remaining INTEGER;
  v_now TIMESTAMPTZ := now();
BEGIN
  SELECT id, username, display_name, password_hash, google_sub, google_email, session_version, is_active
    INTO v_user
    FROM public.users
    WHERE id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_user.is_active IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('outcome', 'inactive');
  END IF;

  SELECT id
    INTO v_code_id
    FROM public.user_recovery_codes
    WHERE user_id = p_user_id
      AND code_hash = p_code_hash
      AND used_at IS NULL
    FOR UPDATE
    LIMIT 1;

  IF v_code_id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid_code');
  END IF;

  UPDATE public.user_recovery_codes
     SET used_at = v_now
   WHERE id = v_code_id;

  v_next_version := COALESCE(v_user.session_version, 1) + 1;

  UPDATE public.users
     SET password_hash = p_new_password_hash,
         session_version = v_next_version,
         last_seen_at = v_now,
         updated_at = v_now
   WHERE id = p_user_id;

  DELETE FROM public.push_subscriptions
   WHERE user_id = p_user_id
     AND session_version < v_next_version;

  DELETE FROM public.password_reset_tokens
   WHERE user_id = p_user_id
     AND used_at IS NULL;

  SELECT COUNT(*)::INTEGER
    INTO v_remaining
    FROM public.user_recovery_codes
   WHERE user_id = p_user_id
     AND used_at IS NULL;

  RETURN jsonb_build_object(
    'outcome', 'ok',
    'remaining_codes', v_remaining,
    'user', jsonb_build_object(
      'id', v_user.id,
      'username', v_user.username,
      'display_name', v_user.display_name,
      'password_hash', p_new_password_hash,
      'google_sub', v_user.google_sub,
      'google_email', v_user.google_email,
      'session_version', v_next_version
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_recovery_code_and_reset_password_atomic(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_recovery_code_and_reset_password_atomic(UUID, TEXT, TEXT)
  TO service_role;

-- 2b. Atomic recovery code replacement (prevents delete/insert partial failure or concurrent interleaving)
CREATE OR REPLACE FUNCTION public.replace_user_recovery_codes_atomic(
  p_user_id UUID,
  p_code_hashes TEXT[]
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inserted INTEGER := 0;
BEGIN
  PERFORM 1
    FROM public.users
   WHERE id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;

  DELETE FROM public.user_recovery_codes
   WHERE user_id = p_user_id;

  IF p_code_hashes IS NOT NULL AND array_length(p_code_hashes, 1) > 0 THEN
    INSERT INTO public.user_recovery_codes (user_id, code_hash)
    SELECT p_user_id, h
      FROM unnest(p_code_hashes) AS h;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
  END IF;

  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_user_recovery_codes_atomic(UUID, TEXT[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_user_recovery_codes_atomic(UUID, TEXT[])
  TO service_role;

-- 3. Explicit user preference toggle for Hijri date display (default ON, user-controllable in Settings)
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS show_hijri_date BOOLEAN NOT NULL DEFAULT true;
