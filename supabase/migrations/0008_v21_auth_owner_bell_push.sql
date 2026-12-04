-- ============================================================================
-- Mohasba Tracker v2.1 — 0008_v21_auth_owner_bell_push.sql
-- Additive migration for:
--   1. Dual Identity (`display_name`) & Optional Google OAuth (`google_sub`, `google_email`)
--   2. Owner Panel System Policy (`system_state`), Dynamic `invite_codes`,
--      `password_reset_tokens`, `announcements`, `user_notifications`,
--      `user_announcement_reads`
--   3. Native Web Push (`push_subscriptions`, `app_settings.web_push_enabled`,
--      `app_settings.app_badge_mode`, `app_settings.last_seen_changelog_version`)
--   4. Atomic `workspace_epoch` Offline Sync Safety & Account Lifecycle RPCs
--
-- Transactional, idempotent, pg_safeupdate-safe (zero bare UPDATE/DELETE),
-- default-deny RLS, service_role-only grants, ZERO real secrets/passwords.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Alter public.users (Dual Identity, Google OAuth, Activity, Invite Link)
-- ----------------------------------------------------------------------------
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS display_name       TEXT NULL,
  ADD COLUMN IF NOT EXISTS google_sub         TEXT NULL,
  ADD COLUMN IF NOT EXISTS google_email       TEXT NULL,
  ADD COLUMN IF NOT EXISTS last_seen_at       TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS invited_by_code_id UUID NULL;

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_password_hash_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_password_hash_check
  CHECK (
    password_hash = '!BOOTSTRAP_LOCKED!'
    OR password_hash = '!GOOGLE_ONLY!'
    OR password_hash ~ '^pbkdf2_sha256\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$'
  );

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_display_name_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_display_name_check
  CHECK (
    display_name IS NULL
    OR (char_length(btrim(display_name)) BETWEEN 1 AND 60)
  );

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_google_sub_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_google_sub_check
  CHECK (
    google_sub IS NULL
    OR length(btrim(google_sub)) > 0
  );

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_google_sub_uidx;
ALTER TABLE public.users
  ADD CONSTRAINT users_google_sub_uidx
  UNIQUE (google_sub);

ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_google_email_check;
ALTER TABLE public.users
  ADD CONSTRAINT users_google_email_check
  CHECK (
    google_email IS NULL
    OR length(btrim(google_email)) <= 254
  );

-- ----------------------------------------------------------------------------
-- 2. Alter public.system_state (Owner Registration Policy & Cron Health)
-- ----------------------------------------------------------------------------
INSERT INTO public.system_state (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.system_state
  ADD COLUMN IF NOT EXISTS registration_mode            TEXT NOT NULL DEFAULT 'invite_only',
  ADD COLUMN IF NOT EXISTS allowed_auth_methods         TEXT NOT NULL DEFAULT 'both',
  ADD COLUMN IF NOT EXISTS max_users                    INTEGER NULL,
  ADD COLUMN IF NOT EXISTS env_invite_fallback_disabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_cron_tick_at            TIMESTAMPTZ NULL;

ALTER TABLE public.system_state DROP CONSTRAINT IF EXISTS system_state_registration_mode_check;
ALTER TABLE public.system_state
  ADD CONSTRAINT system_state_registration_mode_check
  CHECK (registration_mode IN ('closed', 'invite_only', 'open'));

ALTER TABLE public.system_state DROP CONSTRAINT IF EXISTS system_state_allowed_auth_methods_check;
ALTER TABLE public.system_state
  ADD CONSTRAINT system_state_allowed_auth_methods_check
  CHECK (allowed_auth_methods IN ('both', 'google_only', 'password_only'));

ALTER TABLE public.system_state DROP CONSTRAINT IF EXISTS system_state_max_users_check;
ALTER TABLE public.system_state
  ADD CONSTRAINT system_state_max_users_check
  CHECK (max_users IS NULL OR max_users >= 1);

-- ----------------------------------------------------------------------------
-- 3. Alter public.app_settings (Workspace Epoch, Web Push, Badge, Changelog)
-- ----------------------------------------------------------------------------
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS workspace_epoch             INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS web_push_enabled            BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS app_badge_mode              TEXT NOT NULL DEFAULT 'current_period',
  ADD COLUMN IF NOT EXISTS last_seen_changelog_version TEXT NULL;

ALTER TABLE public.app_settings DROP CONSTRAINT IF EXISTS app_settings_workspace_epoch_check;
ALTER TABLE public.app_settings
  ADD CONSTRAINT app_settings_workspace_epoch_check
  CHECK (workspace_epoch >= 1);

ALTER TABLE public.app_settings DROP CONSTRAINT IF EXISTS app_settings_app_badge_mode_check;
ALTER TABLE public.app_settings
  ADD CONSTRAINT app_settings_app_badge_mode_check
  CHECK (app_badge_mode IN ('off', 'current_period', 'today_remaining', 'open_qadaa'));

ALTER TABLE public.app_settings DROP CONSTRAINT IF EXISTS app_settings_last_seen_changelog_version_check;
ALTER TABLE public.app_settings
  ADD CONSTRAINT app_settings_last_seen_changelog_version_check
  CHECK (
    last_seen_changelog_version IS NULL
    OR char_length(last_seen_changelog_version) <= 32
  );

-- ----------------------------------------------------------------------------
-- 4. New Tables (6 Tables)
-- ----------------------------------------------------------------------------

-- 4.1 public.invite_codes
CREATE TABLE IF NOT EXISTS public.invite_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code       TEXT NOT NULL CHECK (code ~ '^[A-Z0-9_-]{4,48}$'),
  note       TEXT NULL CHECK (note IS NULL OR char_length(note) <= 120),
  max_uses   INTEGER NULL CHECK (max_uses IS NULL OR max_uses >= 1),
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
  expires_at TIMESTAMPTZ NULL,
  is_active  BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS invite_codes_upper_code_uidx
  ON public.invite_codes (upper(code));

-- Link public.users.invited_by_code_id -> public.invite_codes(id)
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_invited_by_code_id_fkey;
ALTER TABLE public.users
  ADD CONSTRAINT users_invited_by_code_id_fkey
  FOREIGN KEY (invited_by_code_id) REFERENCES public.invite_codes(id) ON DELETE SET NULL;

-- 4.2 public.password_reset_tokens
CREATE TABLE IF NOT EXISTS public.password_reset_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_expires_idx
  ON public.password_reset_tokens (user_id, expires_at);

-- 4.3 public.push_subscriptions
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  endpoint        TEXT NOT NULL UNIQUE,
  p256dh          TEXT NOT NULL,
  auth            TEXT NOT NULL,
  device_label    TEXT NOT NULL DEFAULT 'جهاز غير مسمى'
                  CHECK (char_length(device_label) BETWEEN 1 AND 80),
  session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version >= 1),
  failure_count   INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
  last_used_at    TIMESTAMPTZ NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS push_subscriptions_user_session_idx
  ON public.push_subscriptions (user_id, session_version);

-- 4.4 public.announcements
CREATE TABLE IF NOT EXISTS public.announcements (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title        TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body         TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000),
  display_mode TEXT NOT NULL DEFAULT 'bell_only'
               CHECK (display_mode IN ('bell_only', 'banner', 'modal')),
  cta_label    TEXT NULL CHECK (cta_label IS NULL OR char_length(btrim(cta_label)) <= 60),
  cta_href     TEXT NULL CHECK (cta_href IS NULL OR cta_href ~ '^/(\?.*)?$'),
  is_active    BOOLEAN NOT NULL DEFAULT true,
  expires_at   TIMESTAMPTZ NULL,
  created_by   UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4.5 public.user_notifications
CREATE TABLE IF NOT EXISTS public.user_notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('security', 'system', 'account')),
  title      TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body       TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
  cta_href   TEXT NULL CHECK (cta_href IS NULL OR cta_href ~ '^/(\?.*)?$'),
  read_at    TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS user_notifications_user_created_desc_idx
  ON public.user_notifications (user_id, created_at DESC);

-- 4.6 public.user_announcement_reads
CREATE TABLE IF NOT EXISTS public.user_announcement_reads (
  user_id         UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  announcement_id UUID NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
  read_at         TIMESTAMPTZ NULL,
  dismissed_at    TIMESTAMPTZ NULL,
  PRIMARY KEY (user_id, announcement_id)
);

-- ----------------------------------------------------------------------------
-- 5. Atomic RPCs (SECURITY INVOKER, SET search_path = '', service_role ONLY)
-- ----------------------------------------------------------------------------

-- 5.1 create_user_with_settings_atomic_v2
CREATE OR REPLACE FUNCTION public.create_user_with_settings_atomic_v2(
  p_username                  TEXT,
  p_password_hash             TEXT,
  p_display_name              TEXT DEFAULT NULL,
  p_google_sub                TEXT DEFAULT NULL,
  p_google_email              TEXT DEFAULT NULL,
  p_invite_code_id            UUID DEFAULT NULL,
  p_enforce_max_users         BOOLEAN DEFAULT true,
  p_initial_changelog_version TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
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
  -- 1. Serialize concurrent signups against system_state singleton lock
  SELECT max_users
    INTO v_max_users
    FROM public.system_state
   WHERE id = 1
   FOR UPDATE;

  -- 2. Enforce optional max_users cap
  IF COALESCE(p_enforce_max_users, true) AND v_max_users IS NOT NULL THEN
    SELECT COUNT(*)::INTEGER
      INTO v_user_count
      FROM public.users;

    IF v_user_count >= v_max_users THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'user_limit_reached');
    END IF;
  END IF;

  -- 3. Lock & validate invite code before attempting user creation (no mutation yet)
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

  -- 4. Insert user inside nested sub-block so unique_violation distinguishes constraint name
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

  -- 5. Strictly AFTER INSERT INTO public.users succeeds, increment invite uses_count & seed app_settings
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

-- 5.2 commit_sync_batch (drop legacy 2-arg overload; add atomic workspace_epoch guard)
DROP FUNCTION IF EXISTS public.commit_sync_batch(UUID, JSONB);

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
  v_epoch        INTEGER;
  v_item         JSONB;
  v_mut_id       UUID;
  v_action_id    UUID;
  v_log_date     DATE;
  v_exp_ver      BIGINT;
  v_claimed      INTEGER;
  v_existing     public.daily_logs%ROWTYPE;
  v_written      public.daily_logs%ROWTYPE;
  v_results      JSONB := '[]'::jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_items IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be a JSON array';
  END IF;

  -- Serialize against reset_workspace_atomic & increment_workspace_epoch_atomic (FOR UPDATE)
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

    BEGIN
      -- 0. Pre-check action ownership BEFORE claiming mutation_id or touching daily_logs
      --    (eliminates ON CONFLICT existence oracle on foreign action_ids)
      PERFORM 1
        FROM public.actions
       WHERE id = v_action_id
         AND user_id = p_user_id;

      IF NOT FOUND THEN
        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'mutation_id', v_mut_id,
            'outcome', 'rejected',
            'error', 'Action not found'
          )
        );
        CONTINUE;
      END IF;

      -- 1. Atomic per-user idempotency claim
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

      -- 2. Strict Create vs. Optimistic Update scoped strictly by user_id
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

-- 5.3 reset_workspace_atomic (increments & returns workspace_epoch)
CREATE OR REPLACE FUNCTION public.reset_workspace_atomic(
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_daily_logs          INTEGER := 0;
  v_target_versions     INTEGER := 0;
  v_actions             INTEGER := 0;
  v_reminder_dispatches INTEGER := 0;
  v_periods             INTEGER := 0;
  v_applied_mutations   INTEGER := 0;
  v_new_epoch           INTEGER;
BEGIN
  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'app_settings row not found for user';
  END IF;

  DELETE FROM public.daily_logs          WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_daily_logs = ROW_COUNT;

  DELETE FROM public.target_versions     WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_target_versions = ROW_COUNT;

  DELETE FROM public.actions             WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_actions = ROW_COUNT;

  DELETE FROM public.reminder_dispatches WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_reminder_dispatches = ROW_COUNT;

  DELETE FROM public.periods             WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  DELETE FROM public.applied_mutations   WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_applied_mutations = ROW_COUNT;

  UPDATE public.app_settings
     SET onboarding_completed = false,
         workspace_epoch      = workspace_epoch + 1,
         updated_at           = pg_catalog.now()
   WHERE user_id = p_user_id
   RETURNING workspace_epoch INTO v_new_epoch;

  RETURN pg_catalog.jsonb_build_object(
    'daily_logs', v_daily_logs,
    'target_versions', v_target_versions,
    'actions', v_actions,
    'reminder_dispatches', v_reminder_dispatches,
    'periods', v_periods,
    'applied_mutations', v_applied_mutations,
    'workspace_epoch', v_new_epoch
  );
END;
$$;

-- 5.4 increment_workspace_epoch_atomic
CREATE OR REPLACE FUNCTION public.increment_workspace_epoch_atomic(
  p_user_id UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_new_epoch INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'app_settings row not found for user';
  END IF;

  UPDATE public.app_settings
     SET workspace_epoch = workspace_epoch + 1,
         updated_at      = pg_catalog.now()
   WHERE user_id = p_user_id
   RETURNING workspace_epoch INTO v_new_epoch;

  RETURN v_new_epoch;
END;
$$;

-- 5.5 delete_user_account_atomic
CREATE OR REPLACE FUNCTION public.delete_user_account_atomic(
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_username                TEXT;
  v_daily_logs              INTEGER := 0;
  v_target_versions         INTEGER := 0;
  v_actions                 INTEGER := 0;
  v_reminder_dispatches     INTEGER := 0;
  v_periods                 INTEGER := 0;
  v_applied_mutations       INTEGER := 0;
  v_audit_logs              INTEGER := 0;
  v_push_subscriptions      INTEGER := 0;
  v_password_reset_tokens   INTEGER := 0;
  v_user_notifications      INTEGER := 0;
  v_user_announcement_reads INTEGER := 0;
  v_app_settings            INTEGER := 0;
  v_users                   INTEGER := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  SELECT username
    INTO v_username
    FROM public.users
   WHERE id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  DELETE FROM public.daily_logs              WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_daily_logs = ROW_COUNT;

  DELETE FROM public.target_versions         WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_target_versions = ROW_COUNT;

  DELETE FROM public.actions                 WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_actions = ROW_COUNT;

  DELETE FROM public.reminder_dispatches     WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_reminder_dispatches = ROW_COUNT;

  DELETE FROM public.periods                 WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  DELETE FROM public.applied_mutations       WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_applied_mutations = ROW_COUNT;

  DELETE FROM public.audit_logs              WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_audit_logs = ROW_COUNT;

  DELETE FROM public.push_subscriptions      WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_push_subscriptions = ROW_COUNT;

  DELETE FROM public.password_reset_tokens   WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_password_reset_tokens = ROW_COUNT;

  DELETE FROM public.user_notifications      WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_user_notifications = ROW_COUNT;

  DELETE FROM public.user_announcement_reads WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_user_announcement_reads = ROW_COUNT;

  DELETE FROM public.app_settings            WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_app_settings = ROW_COUNT;

  DELETE FROM public.users                   WHERE id = p_user_id;
  GET DIAGNOSTICS v_users = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'deleted',
    'username', v_username,
    'counts', pg_catalog.jsonb_build_object(
      'daily_logs', v_daily_logs,
      'target_versions', v_target_versions,
      'actions', v_actions,
      'reminder_dispatches', v_reminder_dispatches,
      'periods', v_periods,
      'applied_mutations', v_applied_mutations,
      'audit_logs', v_audit_logs,
      'push_subscriptions', v_push_subscriptions,
      'password_reset_tokens', v_password_reset_tokens,
      'user_notifications', v_user_notifications,
      'user_announcement_reads', v_user_announcement_reads,
      'app_settings', v_app_settings,
      'users', v_users
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Default-Deny RLS & Explicit service_role Grants
-- ----------------------------------------------------------------------------
ALTER TABLE public.invite_codes            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_reset_tokens   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_notifications      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_announcement_reads ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.invite_codes,
  public.password_reset_tokens,
  public.push_subscriptions,
  public.announcements,
  public.user_notifications,
  public.user_announcement_reads
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.invite_codes,
  public.password_reset_tokens,
  public.push_subscriptions,
  public.announcements,
  public.user_notifications,
  public.user_announcement_reads
TO service_role;

REVOKE ALL ON FUNCTION public.create_user_with_settings_atomic_v2(TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commit_sync_batch(UUID, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_workspace_atomic(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_workspace_epoch_atomic(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_user_account_atomic(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_user_with_settings_atomic_v2(TEXT, TEXT, TEXT, TEXT, TEXT, UUID, BOOLEAN, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.commit_sync_batch(UUID, JSONB, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_workspace_atomic(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_workspace_epoch_atomic(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_user_account_atomic(UUID) TO service_role;

COMMIT;
