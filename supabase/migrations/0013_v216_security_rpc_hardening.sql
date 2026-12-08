-- ============================================================================
-- Migration 0013: v2.1.6 Security & Atomic RPC Hardening
--   1. Fix PBKDF2-window TOCTOU in `create_user_with_settings_atomic_v2`:
--      Read `env_invite_fallback_disabled` from `public.system_state` inside
--      the transaction and reject env-invite fallback signups if the Owner
--      disabled env fallback concurrently.
--   2. Add `consume_reset_token_and_reset_password_atomic`:
--      Atomically verifies active user + unused unexpired reset token, burns
--      the claimed token, updates `password_hash` + increments `session_version`,
--      prunes stale `push_subscriptions`, and deletes any remaining unused
--      reset tokens for the same user in one transaction (eliminating the
--      split-query window that could burn a valid reset link on a DB blip).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Harden create_user_with_settings_atomic_v2 (env_invite_fallback_disabled)
-- ----------------------------------------------------------------------------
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
  v_reg_mode              TEXT;
  v_allowed_auth          TEXT;
  v_max_users             INTEGER;
  v_env_fallback_disabled BOOLEAN;
  v_user_count            INTEGER;
  v_inv_active            BOOLEAN;
  v_inv_expires_at        TIMESTAMPTZ;
  v_inv_max_uses          INTEGER;
  v_inv_uses_count        INTEGER;
  v_user_id               UUID;
  v_username              TEXT;
  v_display_name          TEXT;
  v_session_version       INTEGER;
  v_constraint            TEXT;
BEGIN
  -- 1. Read policy without global row lock first
  SELECT registration_mode, allowed_auth_methods, max_users, env_invite_fallback_disabled
    INTO v_reg_mode, v_allowed_auth, v_max_users, v_env_fallback_disabled
    FROM public.system_state
   WHERE id = 1;

  -- 2. Only serialize on system_state(1) FOR UPDATE when max_users cap is active
  IF COALESCE(p_enforce_max_users, true) AND v_max_users IS NOT NULL THEN
    SELECT registration_mode, allowed_auth_methods, max_users, env_invite_fallback_disabled
      INTO v_reg_mode, v_allowed_auth, v_max_users, v_env_fallback_disabled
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
       AND (
         NOT COALESCE(p_used_env_invite_fallback, false)
         OR COALESCE(v_env_fallback_disabled, false)
         OR EXISTS (SELECT 1 FROM public.invite_codes)
       ) THEN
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

REVOKE ALL ON FUNCTION public.create_user_with_settings_atomic_v2(
  TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT, TEXT, BOOLEAN, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_user_with_settings_atomic_v2(
  TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT, TEXT, BOOLEAN, BOOLEAN
) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Atomic Password Reset Token Consumption & Password Rotation RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.consume_reset_token_and_reset_password_atomic(
  p_user_id           UUID,
  p_token_hash        TEXT,
  p_new_password_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user         RECORD;
  v_token_id     UUID;
  v_next_version INTEGER;
  v_now          TIMESTAMPTZ := pg_catalog.now();
BEGIN
  SELECT id, username, display_name, password_hash, google_sub, google_email, session_version, is_active
    INTO v_user
    FROM public.users
   WHERE id = p_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_user.is_active IS DISTINCT FROM true THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inactive');
  END IF;

  SELECT id
    INTO v_token_id
    FROM public.password_reset_tokens
   WHERE user_id = p_user_id
     AND token_hash = p_token_hash
     AND used_at IS NULL
     AND expires_at > v_now
   FOR UPDATE
   LIMIT 1;

  IF v_token_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_token');
  END IF;

  UPDATE public.password_reset_tokens
     SET used_at = v_now
   WHERE id = v_token_id;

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

  -- Invalidate any other pending reset tokens for this user after successful rotation
  DELETE FROM public.password_reset_tokens
   WHERE user_id = p_user_id
     AND used_at IS NULL;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'user', pg_catalog.jsonb_build_object(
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

REVOKE ALL ON FUNCTION public.consume_reset_token_and_reset_password_atomic(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_reset_token_and_reset_password_atomic(UUID, TEXT, TEXT)
  TO service_role;

COMMIT;
