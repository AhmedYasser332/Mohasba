-- ============================================================================
-- Migration 0014: v2.2 Shared Native Foundation
--   1. Additive Prayer-Time & Custom Quiet Windows on `public.app_settings`
--      + one-time backfill of legacy `quiet_start_hhmm`/`quiet_end_hhmm` into
--      `quiet_windows` (`kind = 'sleep'`, leaving legacy columns untouched for ntfy).
--   2. Default-deny RLS tables:
--      - `public.device_tokens` (per-device opaque hashed Bearer tokens bound to session_version)
--      - `public.oauth_native_flows` (server-mediated single-Client-ID Native Google OAuth + PKCE)
--      - `public.alarm_rules` (custom synced prayer/period/fixed-time alarms with composite FK to periods)
--   3. SECURITY INVOKER + SET search_path = '' + service_role-only atomic RPCs:
--      - `issue_device_token_atomic` (LRU eviction at cap 20)
--      - `advance_session_and_prune_devices_atomic` (atomic password_hash + session_version + device_tokens + push_subscriptions)
--      - `create_alarm_rule_atomic` (users FOR UPDATE cap 60 + TIME_BOUND period check)
--      - `consume_oauth_native_ticket_atomic` & `complete_oauth_native_register_atomic` (structured JSONB, zero rollback of burns/attempts)
--      - Single-overload replacement of `upsert_import_entities_atomic` (DROP 4-arg -> CREATE 6-arg with p_alarm_rules DEFAULT '[]' and p_replace_alarm_rules DEFAULT false)
--      - Updated `consume_recovery_code_and_reset_password_atomic`, `consume_reset_token_and_reset_password_atomic`,
--        and `delete_user_account_atomic`.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Additive quiet-window columns on public.app_settings + one-time backfill
-- ----------------------------------------------------------------------------
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS prayer_quiet_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS prayer_quiet_windows JSONB NOT NULL DEFAULT
    '{"fajr":{"enabled":true,"start_offset_min":0,"duration_min":40,"behavior":"defer"},"dhuhr":{"enabled":true,"start_offset_min":0,"duration_min":30,"behavior":"defer"},"asr":{"enabled":true,"start_offset_min":0,"duration_min":30,"behavior":"defer"},"maghrib":{"enabled":true,"start_offset_min":0,"duration_min":25,"behavior":"defer"},"isha":{"enabled":true,"start_offset_min":0,"duration_min":30,"behavior":"defer"}}'::jsonb,
  ADD COLUMN IF NOT EXISTS quiet_windows JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Backfill existing valid sleep quiet hours into quiet_windows (leaving quiet_start_hhmm/quiet_end_hhmm intact for ntfy)
UPDATE public.app_settings
   SET quiet_windows = pg_catalog.jsonb_build_array(
     pg_catalog.jsonb_build_object(
       'id', pg_catalog.gen_random_uuid(),
       'label', 'ساعات هدوء النوم',
       'kind', 'sleep',
       'enabled', true,
       'start_hhmm', quiet_start_hhmm,
       'end_hhmm', quiet_end_hhmm,
       'days_of_week', pg_catalog.jsonb_build_array(0, 1, 2, 3, 4, 5, 6),
       'behavior', 'skip'
     )
   )
 WHERE quiet_windows = '[]'::jsonb
   AND quiet_start_hhmm IS NOT NULL
   AND quiet_end_hhmm IS NOT NULL
   AND quiet_start_hhmm <> quiet_end_hhmm;

-- ----------------------------------------------------------------------------
-- 2. Per-device Bearer tokens table (public.device_tokens)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_tokens (
  id                    UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id               UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash            TEXT NOT NULL,
  session_version       INTEGER NOT NULL CHECK (session_version >= 1),
  device_label          TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(device_label)) BETWEEN 1 AND 80),
  platform              TEXT NOT NULL CHECK (platform IN ('desktop_win','desktop_linux','desktop_mac','android','ios','web_native_dev')),
  client_version        TEXT NULL CHECK (client_version IS NULL OR pg_catalog.char_length(client_version) <= 32),
  last_used_at          TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  expires_at            TIMESTAMPTZ NOT NULL,
  reauth_verified_until TIMESTAMPTZ NULL,
  revoked_at            TIMESTAMPTZ NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_user_active
  ON public.device_tokens (user_id, revoked_at, expires_at, last_used_at);

-- ----------------------------------------------------------------------------
-- 3. Server-mediated Native Google OAuth flows (public.oauth_native_flows)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.oauth_native_flows (
  id                       UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  flow_state_hash          TEXT NOT NULL UNIQUE,
  mode                     TEXT NOT NULL CHECK (mode IN ('login','register','link','reauth')),
  user_id                  UUID NULL REFERENCES public.users(id) ON DELETE CASCADE,
  device_token_id          UUID NULL REFERENCES public.device_tokens(id) ON DELETE CASCADE,
  google_code_verifier_enc TEXT NOT NULL,
  native_code_challenge    TEXT NOT NULL,
  native_redirect_uri      TEXT NOT NULL,
  device_label             TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(device_label)) BETWEEN 1 AND 80),
  platform                 TEXT NOT NULL CHECK (platform IN ('desktop_win','desktop_linux','desktop_mac','android','ios','web_native_dev')),
  status                   TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started','ticket_ready','awaiting_invite','consumed')),
  exchange_ticket_hash     TEXT NULL UNIQUE,
  pending_token_hash       TEXT NULL UNIQUE,
  complete_attempts        SMALLINT NOT NULL DEFAULT 0 CHECK (complete_attempts BETWEEN 0 AND 10),
  result_payload           JSONB NULL,
  expires_at               TIMESTAMPTZ NOT NULL,
  consumed_at              TIMESTAMPTZ NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS idx_oauth_native_flows_expires
  ON public.oauth_native_flows (expires_at);

-- ----------------------------------------------------------------------------
-- 4. Custom synced alarm rules (public.alarm_rules)
--    Note: respect_prayer_quiet is intentionally NOT NULL with NO DEFAULT
--    (always populated by domain normalizeAlarmRuleDefaults so prayer alarms
--    default to false and never self-defer past Jama'ah).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alarm_rules (
  id                   UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title                TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 80),
  enabled              BOOLEAN NOT NULL DEFAULT true,
  anchor_type          TEXT NOT NULL CHECK (anchor_type IN ('prayer','period','fixed_time')),
  prayer_anchor        TEXT NULL CHECK (prayer_anchor IS NULL OR prayer_anchor IN ('FAJR','SUNRISE','DHUHR','ASR','MAGHRIB','ISHA')),
  period_id            UUID NULL,
  period_edge          TEXT NULL CHECK (period_edge IS NULL OR period_edge IN ('start','end')),
  offset_min           INTEGER NOT NULL DEFAULT 0 CHECK (offset_min BETWEEN -360 AND 360),
  fixed_hhmm           TEXT NULL CHECK (fixed_hhmm IS NULL OR fixed_hhmm ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days_of_week         SMALLINT[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6]::SMALLINT[]
    CHECK (pg_catalog.cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]),
  alert_style          TEXT NOT NULL DEFAULT 'gentle' CHECK (alert_style IN ('gentle','alarm')),
  snooze_min           INTEGER NOT NULL DEFAULT 5 CHECK (snooze_min BETWEEN 1 AND 30),
  sound_id             TEXT NOT NULL DEFAULT 'water_drop' CHECK (
    sound_id IN (
      'water_drop','cave_drops','soft_wood','pebble_tap',
      'rain_pulse','rain_window','rain_leaves','ocean_wave',
      'mountain_stream','gentle_breeze','desert_breeze','paper_rustle',
      'silent','custom_local'
    )
  ),
  only_if_unlogged     BOOLEAN NOT NULL DEFAULT false,
  bypass_sleep_quiet   BOOLEAN NOT NULL DEFAULT false,
  respect_prayer_quiet BOOLEAN NOT NULL,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT fk_alarm_rules_period FOREIGN KEY (user_id, period_id)
    REFERENCES public.periods(user_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_alarm_anchor_shape CHECK (
    (anchor_type = 'prayer' AND prayer_anchor IS NOT NULL AND period_id IS NULL AND period_edge IS NULL AND fixed_hhmm IS NULL AND only_if_unlogged = false) OR
    (anchor_type = 'period' AND period_id IS NOT NULL AND period_edge IS NOT NULL AND prayer_anchor IS NULL AND fixed_hhmm IS NULL) OR
    (anchor_type = 'fixed_time' AND fixed_hhmm IS NOT NULL AND prayer_anchor IS NULL AND period_id IS NULL AND period_edge IS NULL AND offset_min = 0 AND only_if_unlogged = false)
  )
);

CREATE INDEX IF NOT EXISTS idx_alarm_rules_user_sort
  ON public.alarm_rules (user_id, sort_order, id);

-- ----------------------------------------------------------------------------
-- 5. RPC: issue_device_token_atomic (LRU eviction at cap 20)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_device_token_atomic(
  p_user_id         UUID,
  p_token_id        UUID,
  p_token_hash      TEXT,
  p_session_version INTEGER,
  p_device_label    TEXT,
  p_platform        TEXT,
  p_client_version  TEXT DEFAULT NULL,
  p_expires_at      TIMESTAMPTZ DEFAULT NULL,
  p_max_active      INTEGER DEFAULT 20
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now           TIMESTAMPTZ := pg_catalog.now();
  v_effective_exp TIMESTAMPTZ := COALESCE(p_expires_at, v_now + INTERVAL '180 days');
  v_cap           INTEGER := GREATEST(1, LEAST(COALESCE(p_max_active, 20), 50));
  v_active_count  INTEGER := 0;
  v_to_evict      INTEGER := 0;
  v_evicted_count INTEGER := 0;
  v_created_at    TIMESTAMPTZ;
BEGIN
  PERFORM 1
    FROM public.users
   WHERE id = p_user_id
     AND is_active = true
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inactive');
  END IF;

  -- Revoke stale session_version tokens first so they never pollute the active device cap
  UPDATE public.device_tokens
     SET revoked_at = v_now
   WHERE user_id = p_user_id
     AND revoked_at IS NULL
     AND session_version < p_session_version;

  -- Prune stale revoked/expired tokens older than 7 days
  DELETE FROM public.device_tokens
   WHERE user_id = p_user_id
     AND (
       (revoked_at IS NOT NULL AND revoked_at < v_now - INTERVAL '7 days')
       OR (expires_at <= v_now - INTERVAL '7 days')
     );

  SELECT COUNT(*)::INTEGER
    INTO v_active_count
    FROM public.device_tokens
   WHERE user_id = p_user_id
     AND revoked_at IS NULL
     AND expires_at > v_now
     AND session_version = p_session_version;

  IF v_active_count >= v_cap THEN
    v_to_evict := (v_active_count - v_cap) + 1;
    WITH oldest AS (
      SELECT id
        FROM public.device_tokens
       WHERE user_id = p_user_id
         AND revoked_at IS NULL
         AND expires_at > v_now
       ORDER BY last_used_at ASC, created_at ASC, id ASC
       LIMIT v_to_evict
    )
    UPDATE public.device_tokens dt
       SET revoked_at = v_now
      FROM oldest
     WHERE dt.id = oldest.id;
    GET DIAGNOSTICS v_evicted_count = ROW_COUNT;
  END IF;

  INSERT INTO public.device_tokens (
    id, user_id, token_hash, session_version,
    device_label, platform, client_version,
    last_used_at, expires_at, created_at
  )
  VALUES (
    p_token_id,
    p_user_id,
    p_token_hash,
    p_session_version,
    pg_catalog.btrim(p_device_label),
    p_platform,
    NULLIF(pg_catalog.btrim(p_client_version), ''),
    v_now,
    v_effective_exp,
    v_now
  )
  RETURNING created_at INTO v_created_at;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'id', p_token_id,
    'created_at', v_created_at,
    'expires_at', v_effective_exp,
    'evicted_count', v_evicted_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC: advance_session_and_prune_devices_atomic
--    Atomically updates password_hash (optional), bumps session_version (CAS),
--    preserves caller device_token_id (clearing reauth_verified_until) while revoking
--    other device_tokens, and preserves caller push_endpoint while pruning older push subs.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.advance_session_and_prune_devices_atomic(
  p_user_id               UUID,
  p_expected_version      INTEGER,
  p_keep_device_token_id  UUID    DEFAULT NULL,
  p_keep_push_endpoint    TEXT    DEFAULT NULL,
  p_new_password_hash     TEXT    DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now              TIMESTAMPTZ := pg_catalog.now();
  v_current_version  INTEGER;
  v_next_version     INTEGER;
  v_revoked_devices  INTEGER := 0;
  v_pruned_push      INTEGER := 0;
BEGIN
  SELECT session_version
    INTO v_current_version
    FROM public.users
   WHERE id = p_user_id
     AND is_active = true
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'inactive');
  END IF;

  IF v_current_version <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'version_conflict');
  END IF;

  v_next_version := v_current_version + 1;

  UPDATE public.users
     SET session_version = v_next_version,
         password_hash   = COALESCE(p_new_password_hash, password_hash),
         updated_at      = v_now
   WHERE id = p_user_id;

  IF p_keep_device_token_id IS NOT NULL THEN
    UPDATE public.device_tokens
       SET session_version       = v_next_version,
           reauth_verified_until = NULL
     WHERE id = p_keep_device_token_id
       AND user_id = p_user_id
       AND revoked_at IS NULL
       AND expires_at > v_now;
  END IF;

  UPDATE public.device_tokens
     SET revoked_at = v_now
   WHERE user_id = p_user_id
     AND revoked_at IS NULL
     AND (p_keep_device_token_id IS NULL OR id <> p_keep_device_token_id);
  GET DIAGNOSTICS v_revoked_devices = ROW_COUNT;

  IF p_keep_push_endpoint IS NOT NULL AND pg_catalog.btrim(p_keep_push_endpoint) <> '' THEN
    UPDATE public.push_subscriptions
       SET session_version = v_next_version,
           updated_at      = v_now
     WHERE user_id = p_user_id
       AND endpoint = p_keep_push_endpoint;
  END IF;

  DELETE FROM public.push_subscriptions
   WHERE user_id = p_user_id
     AND session_version < v_next_version;
  GET DIAGNOSTICS v_pruned_push = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'session_version', v_next_version,
    'revoked_devices', v_revoked_devices,
    'pruned_push_subscriptions', v_pruned_push
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. RPC: create_alarm_rule_atomic (locks users FOR UPDATE, cap 60, TIME_BOUND check)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_alarm_rule_atomic(
  p_user_id UUID,
  p_rule    JSONB,
  p_max_cap INTEGER DEFAULT 60
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now         TIMESTAMPTZ := pg_catalog.now();
  v_cap         INTEGER := GREATEST(1, LEAST(COALESCE(p_max_cap, 60), 100));
  v_count       INTEGER := 0;
  v_anchor_type TEXT := p_rule->>'anchor_type';
  v_period_id   UUID := NULLIF(p_rule->>'period_id', '')::UUID;
  v_period_side TEXT;
  v_days        SMALLINT[];
  v_rule_id     UUID := COALESCE(NULLIF(p_rule->>'id', '')::UUID, pg_catalog.gen_random_uuid());
  v_row         RECORD;
BEGIN
  PERFORM 1
    FROM public.users
   WHERE id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'user_not_found');
  END IF;

  SELECT COUNT(*)::INTEGER
    INTO v_count
    FROM public.alarm_rules
   WHERE user_id = p_user_id;

  IF v_count >= v_cap THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'limit_reached');
  END IF;

  IF v_anchor_type = 'period' THEN
    SELECT side
      INTO v_period_side
      FROM public.periods
     WHERE id = v_period_id
       AND user_id = p_user_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'period_not_found');
    END IF;
    IF v_period_side <> 'TIME_BOUND' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'period_not_time_bound');
    END IF;
  END IF;

  SELECT COALESCE(ARRAY_AGG(elem::SMALLINT), ARRAY[0,1,2,3,4,5,6]::SMALLINT[])
    INTO v_days
    FROM pg_catalog.jsonb_array_elements_text(
      COALESCE(p_rule->'days_of_week', '[0,1,2,3,4,5,6]'::jsonb)
    ) AS elem;

  INSERT INTO public.alarm_rules (
    id, user_id, title, enabled,
    anchor_type, prayer_anchor, period_id, period_edge,
    offset_min, fixed_hhmm, days_of_week,
    alert_style, snooze_min, sound_id,
    only_if_unlogged, bypass_sleep_quiet, respect_prayer_quiet,
    sort_order, created_at, updated_at
  )
  VALUES (
    v_rule_id,
    p_user_id,
    pg_catalog.btrim(p_rule->>'title'),
    COALESCE((p_rule->>'enabled')::BOOLEAN, true),
    v_anchor_type,
    NULLIF(p_rule->>'prayer_anchor', ''),
    v_period_id,
    NULLIF(p_rule->>'period_edge', ''),
    COALESCE((p_rule->>'offset_min')::INTEGER, 0),
    NULLIF(p_rule->>'fixed_hhmm', ''),
    v_days,
    COALESCE(NULLIF(p_rule->>'alert_style', ''), 'gentle'),
    COALESCE((p_rule->>'snooze_min')::INTEGER, 5),
    COALESCE(NULLIF(p_rule->>'sound_id', ''), 'water_drop'),
    COALESCE((p_rule->>'only_if_unlogged')::BOOLEAN, false),
    COALESCE((p_rule->>'bypass_sleep_quiet')::BOOLEAN, false),
    (p_rule->>'respect_prayer_quiet')::BOOLEAN,
    COALESCE((p_rule->>'sort_order')::INTEGER, 0),
    v_now,
    v_now
  )
  RETURNING
    id, title, enabled, anchor_type, prayer_anchor, period_id, period_edge,
    offset_min, fixed_hhmm, days_of_week, alert_style, snooze_min, sound_id,
    only_if_unlogged, bypass_sleep_quiet, respect_prayer_quiet, sort_order,
    created_at, updated_at
  INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'rule', pg_catalog.jsonb_build_object(
      'id', v_row.id,
      'title', v_row.title,
      'enabled', v_row.enabled,
      'anchor_type', v_row.anchor_type,
      'prayer_anchor', v_row.prayer_anchor,
      'period_id', v_row.period_id,
      'period_edge', v_row.period_edge,
      'offset_min', v_row.offset_min,
      'fixed_hhmm', v_row.fixed_hhmm,
      'days_of_week', v_row.days_of_week,
      'alert_style', v_row.alert_style,
      'snooze_min', v_row.snooze_min,
      'sound_id', v_row.sound_id,
      'only_if_unlogged', v_row.only_if_unlogged,
      'bypass_sleep_quiet', v_row.bypass_sleep_quiet,
      'respect_prayer_quiet', v_row.respect_prayer_quiet,
      'sort_order', v_row.sort_order,
      'created_at', v_row.created_at,
      'updated_at', v_row.updated_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. RPCs: Native Google OAuth atomic ticket consume & register completion
--    Return structured JSONB ONLY (never RAISE EXCEPTION for expected rejections)
--    so PKCE burns and complete_attempts increments always commit cleanly.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.consume_oauth_native_ticket_atomic(
  p_ticket_hash        TEXT,
  p_computed_challenge TEXT,
  p_pending_token_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now  TIMESTAMPTZ := pg_catalog.now();
  v_flow RECORD;
  v_hint TEXT;
BEGIN
  SELECT id, mode, user_id, device_token_id, native_code_challenge,
         device_label, platform, result_payload
    INTO v_flow
    FROM public.oauth_native_flows
   WHERE exchange_ticket_hash = p_ticket_hash
     AND status = 'ticket_ready'
     AND consumed_at IS NULL
     AND expires_at > v_now
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error_code', 'INVALID_OR_EXPIRED_TICKET');
  END IF;

  IF v_flow.native_code_challenge <> p_computed_challenge THEN
    UPDATE public.oauth_native_flows
       SET status = 'consumed',
           consumed_at = v_now
     WHERE id = v_flow.id;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error_code', 'PKCE_MISMATCH');
  END IF;

  v_hint := COALESCE(v_flow.result_payload->>'outcome_hint', 'ready');

  IF v_hint = 'needs_invite' AND v_flow.mode IN ('login', 'register') THEN
    UPDATE public.oauth_native_flows
       SET status = 'awaiting_invite',
           pending_token_hash = p_pending_token_hash,
           expires_at = v_now + INTERVAL '10 minutes'
     WHERE id = v_flow.id;

    RETURN pg_catalog.jsonb_build_object(
      'ok', true,
      'next_status', 'awaiting_invite',
      'flow', pg_catalog.jsonb_build_object(
        'id', v_flow.id,
        'mode', v_flow.mode,
        'user_id', v_flow.user_id,
        'device_token_id', v_flow.device_token_id,
        'device_label', v_flow.device_label,
        'platform', v_flow.platform
      ),
      'payload', v_flow.result_payload
    );
  END IF;

  UPDATE public.oauth_native_flows
     SET status = 'consumed',
         consumed_at = v_now
   WHERE id = v_flow.id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'next_status', 'consumed',
    'flow', pg_catalog.jsonb_build_object(
      'id', v_flow.id,
      'mode', v_flow.mode,
      'user_id', v_flow.user_id,
      'device_token_id', v_flow.device_token_id,
      'device_label', v_flow.device_label,
      'platform', v_flow.platform
    ),
    'payload', v_flow.result_payload
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_oauth_native_register_atomic(
  p_pending_token_hash          TEXT,
  p_computed_challenge          TEXT,
  p_username                    TEXT,
  p_display_name                TEXT DEFAULT NULL,
  p_invite_code_id              UUID DEFAULT NULL,
  p_initial_changelog_version   TEXT DEFAULT NULL,
  p_used_env_invite_fallback    BOOLEAN DEFAULT false,
  p_reserved_username           TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now         TIMESTAMPTZ := pg_catalog.now();
  v_flow        RECORD;
  v_next_tries  SMALLINT;
  v_create_res  JSONB;
  v_outcome     TEXT;
  v_google_sub  TEXT;
  v_google_mail TEXT;
BEGIN
  SELECT id, native_code_challenge, device_label, platform,
         complete_attempts, result_payload
    INTO v_flow
    FROM public.oauth_native_flows
   WHERE pending_token_hash = p_pending_token_hash
     AND status = 'awaiting_invite'
     AND consumed_at IS NULL
     AND expires_at > v_now
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error_code', 'INVALID_OR_EXPIRED_PENDING');
  END IF;

  v_next_tries := COALESCE(v_flow.complete_attempts, 0) + 1;

  IF v_flow.native_code_challenge <> p_computed_challenge THEN
    UPDATE public.oauth_native_flows
       SET status = 'consumed',
           consumed_at = v_now,
           complete_attempts = v_next_tries
     WHERE id = v_flow.id;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error_code', 'PKCE_MISMATCH');
  END IF;

  IF v_next_tries > 5 THEN
    UPDATE public.oauth_native_flows
       SET status = 'consumed',
           consumed_at = v_now,
           complete_attempts = v_next_tries
     WHERE id = v_flow.id;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error_code', 'ATTEMPTS_EXCEEDED');
  END IF;

  UPDATE public.oauth_native_flows
     SET complete_attempts = v_next_tries
   WHERE id = v_flow.id;

  IF p_reserved_username IS NOT NULL
     AND pg_catalog.lower(pg_catalog.btrim(p_username)) = pg_catalog.lower(pg_catalog.btrim(p_reserved_username)) THEN
    IF v_next_tries >= 5 THEN
      UPDATE public.oauth_native_flows
         SET status = 'consumed',
             consumed_at = v_now
       WHERE id = v_flow.id;
      RETURN pg_catalog.jsonb_build_object(
        'ok', false,
        'error_code', 'username_reserved',
        'retryable', false,
        'attempts_remaining', 0
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'error_code', 'username_reserved',
      'retryable', true,
      'attempts_remaining', GREATEST(0, 5 - v_next_tries)
    );
  END IF;

  v_google_sub := NULLIF(pg_catalog.btrim(v_flow.result_payload->>'google_sub'), '');
  v_google_mail := NULLIF(pg_catalog.btrim(v_flow.result_payload->>'google_email'), '');

  IF v_google_sub IS NULL THEN
    UPDATE public.oauth_native_flows
       SET status = 'consumed',
           consumed_at = v_now
     WHERE id = v_flow.id;
    RETURN pg_catalog.jsonb_build_object('ok', false, 'error_code', 'INVALID_OAUTH_STATE');
  END IF;

  v_create_res := public.create_user_with_settings_atomic_v2(
    p_username,
    '!GOOGLE_ONLY!',
    p_display_name,
    v_google_sub,
    v_google_mail,
    p_invite_code_id,
    true,
    p_initial_changelog_version,
    'google',
    true,
    COALESCE(p_used_env_invite_fallback, false)
  );

  v_outcome := COALESCE(v_create_res->>'outcome', 'unknown');

  -- Retryable user-input errors: commit complete_attempts; burn flow on 5th failed attempt
  IF v_outcome IN ('invite_invalid', 'invite_exhausted', 'username_taken') THEN
    IF v_next_tries >= 5 THEN
      UPDATE public.oauth_native_flows
         SET status = 'consumed',
             consumed_at = v_now
       WHERE id = v_flow.id;
      RETURN pg_catalog.jsonb_build_object(
        'ok', false,
        'error_code', v_outcome,
        'retryable', false,
        'attempts_remaining', 0
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'error_code', v_outcome,
      'retryable', true,
      'attempts_remaining', GREATEST(0, 5 - v_next_tries)
    );
  END IF;

  -- Terminal errors: burn flow immediately
  IF v_outcome <> 'created' THEN
    UPDATE public.oauth_native_flows
       SET status = 'consumed',
           consumed_at = v_now
     WHERE id = v_flow.id;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'error_code', v_outcome,
      'retryable', false
    );
  END IF;

  -- Success: atomically consume flow and return created user + device metadata
  UPDATE public.oauth_native_flows
     SET status = 'consumed',
         consumed_at = v_now
   WHERE id = v_flow.id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'user', v_create_res->'user',
    'google_sub', v_google_sub,
    'google_email', v_google_mail,
    'device_label', v_flow.device_label,
    'platform', v_flow.platform
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Single-Overload Replacement: upsert_import_entities_atomic (4-arg -> 6-arg)
--    DROP old 4-arg signature FIRST to eliminate PostgREST PGRST203 overload ambiguity.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB);

CREATE FUNCTION public.upsert_import_entities_atomic(
  p_user_id             UUID,
  p_periods             JSONB   DEFAULT '[]'::jsonb,
  p_actions             JSONB   DEFAULT '[]'::jsonb,
  p_target_versions     JSONB   DEFAULT '[]'::jsonb,
  p_alarm_rules         JSONB   DEFAULT '[]'::jsonb,
  p_replace_alarm_rules BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item         JSONB;
  v_written_id   UUID;
  v_periods_cnt  INTEGER := 0;
  v_actions_cnt  INTEGER := 0;
  v_targets_cnt  INTEGER := 0;
  v_alarms_cnt   INTEGER := 0;
  v_disabled_arr SMALLINT[];
  v_bound_arr    UUID[];
  v_days_arr     SMALLINT[];
  v_primary_bnd  UUID;
  v_schedule     JSONB;
  v_period_side  TEXT;
  v_alarm_count  INTEGER := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  -- Serialize per-user import writes to enforce cumulative caps atomically
  PERFORM 1
    FROM public.users
   WHERE id = p_user_id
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
      SELECT COALESCE(ARRAY_AGG(elem::SMALLINT), '{}'::SMALLINT[])
        INTO v_disabled_arr
        FROM pg_catalog.jsonb_array_elements_text(
          COALESCE(v_item->'default_disabled_days', '[]'::jsonb)
        ) AS elem;

      IF v_item ? 'bound_time_period_ids'
         AND pg_catalog.jsonb_typeof(v_item->'bound_time_period_ids') = 'array' THEN
        SELECT COALESCE(ARRAY_AGG(elem::UUID), '{}'::UUID[])
          INTO v_bound_arr
          FROM pg_catalog.jsonb_array_elements_text(v_item->'bound_time_period_ids') AS elem
         WHERE NULLIF(elem, '') IS NOT NULL;
      ELSE
        v_bound_arr := '{}'::UUID[];
      END IF;

      v_primary_bnd := NULLIF(v_item->>'bound_time_period_id', '')::UUID;
      IF pg_catalog.cardinality(v_bound_arr) = 0 AND v_primary_bnd IS NOT NULL THEN
        v_bound_arr := ARRAY[v_primary_bnd];
      ELSIF pg_catalog.cardinality(v_bound_arr) > 0 THEN
        v_primary_bnd := v_bound_arr[1];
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
        (v_item->>'period_id')::UUID,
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

  IF COALESCE(p_replace_alarm_rules, false) THEN
    DELETE FROM public.alarm_rules
     WHERE user_id = p_user_id;
  END IF;

  IF p_alarm_rules IS NOT NULL AND pg_catalog.jsonb_typeof(p_alarm_rules) = 'array' THEN
    FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_alarm_rules)
    LOOP
      IF (v_item->>'anchor_type') = 'period' THEN
        SELECT side
          INTO v_period_side
          FROM public.periods
         WHERE id = (v_item->>'period_id')::UUID
           AND user_id = p_user_id;
        IF NOT FOUND OR v_period_side <> 'TIME_BOUND' THEN
          RAISE EXCEPTION 'Invalid or non-TIME_BOUND period_id on alarm_rule import' USING ERRCODE = '23503';
        END IF;
      END IF;

      SELECT COALESCE(ARRAY_AGG(elem::SMALLINT), ARRAY[0,1,2,3,4,5,6]::SMALLINT[])
        INTO v_days_arr
        FROM pg_catalog.jsonb_array_elements_text(
          COALESCE(v_item->'days_of_week', '[0,1,2,3,4,5,6]'::jsonb)
        ) AS elem;

      INSERT INTO public.alarm_rules (
        id, user_id, title, enabled,
        anchor_type, prayer_anchor, period_id, period_edge,
        offset_min, fixed_hhmm, days_of_week,
        alert_style, snooze_min, sound_id,
        only_if_unlogged, bypass_sleep_quiet, respect_prayer_quiet,
        sort_order, updated_at
      ) VALUES (
        (v_item->>'id')::UUID,
        p_user_id,
        pg_catalog.btrim(v_item->>'title'),
        COALESCE((v_item->>'enabled')::BOOLEAN, true),
        v_item->>'anchor_type',
        NULLIF(v_item->>'prayer_anchor', ''),
        NULLIF(v_item->>'period_id', '')::UUID,
        NULLIF(v_item->>'period_edge', ''),
        COALESCE((v_item->>'offset_min')::INTEGER, 0),
        NULLIF(v_item->>'fixed_hhmm', ''),
        v_days_arr,
        COALESCE(NULLIF(v_item->>'alert_style', ''), 'gentle'),
        COALESCE((v_item->>'snooze_min')::INTEGER, 5),
        COALESCE(NULLIF(v_item->>'sound_id', ''), 'water_drop'),
        COALESCE((v_item->>'only_if_unlogged')::BOOLEAN, false),
        COALESCE((v_item->>'bypass_sleep_quiet')::BOOLEAN, false),
        (v_item->>'respect_prayer_quiet')::BOOLEAN,
        COALESCE((v_item->>'sort_order')::INTEGER, 0),
        pg_catalog.now()
      )
      ON CONFLICT (id) DO UPDATE SET
        title                = EXCLUDED.title,
        enabled              = EXCLUDED.enabled,
        anchor_type          = EXCLUDED.anchor_type,
        prayer_anchor        = EXCLUDED.prayer_anchor,
        period_id            = EXCLUDED.period_id,
        period_edge          = EXCLUDED.period_edge,
        offset_min           = EXCLUDED.offset_min,
        fixed_hhmm           = EXCLUDED.fixed_hhmm,
        days_of_week         = EXCLUDED.days_of_week,
        alert_style          = EXCLUDED.alert_style,
        snooze_min           = EXCLUDED.snooze_min,
        sound_id             = EXCLUDED.sound_id,
        only_if_unlogged     = EXCLUDED.only_if_unlogged,
        bypass_sleep_quiet   = EXCLUDED.bypass_sleep_quiet,
        respect_prayer_quiet = EXCLUDED.respect_prayer_quiet,
        sort_order           = EXCLUDED.sort_order,
        updated_at           = pg_catalog.now()
      WHERE public.alarm_rules.user_id = p_user_id
      RETURNING id INTO v_written_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Tenant ownership violation on alarm_rule import' USING ERRCODE = '42501';
      END IF;
      v_alarms_cnt := v_alarms_cnt + 1;
    END LOOP;

    SELECT COUNT(*)::INTEGER
      INTO v_alarm_count
      FROM public.alarm_rules
     WHERE user_id = p_user_id;

    IF v_alarm_count > 60 THEN
      RAISE EXCEPTION 'Import exceeds maximum of 60 alarm rules per account' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'periods_written', v_periods_cnt,
    'actions_written', v_actions_cnt,
    'target_versions_written', v_targets_cnt,
    'alarm_rules_written', v_alarms_cnt
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Update password-reset RPCs & delete_user_account_atomic for device_tokens / alarm_rules / oauth_native_flows
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.consume_recovery_code_and_reset_password_atomic(
  p_user_id           UUID,
  p_code_hash         TEXT,
  p_new_password_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user         RECORD;
  v_code_id      UUID;
  v_next_version INTEGER;
  v_remaining    INTEGER;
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
    INTO v_code_id
    FROM public.user_recovery_codes
   WHERE user_id = p_user_id
     AND code_hash = p_code_hash
     AND used_at IS NULL
   FOR UPDATE
   LIMIT 1;

  IF v_code_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid_code');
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

  UPDATE public.device_tokens
     SET revoked_at = v_now
   WHERE user_id = p_user_id
     AND revoked_at IS NULL;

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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'ok',
    'remaining_codes', v_remaining,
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

  UPDATE public.device_tokens
     SET revoked_at = v_now
   WHERE user_id = p_user_id
     AND revoked_at IS NULL;

  DELETE FROM public.push_subscriptions
   WHERE user_id = p_user_id
     AND session_version < v_next_version;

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
  v_alarm_rules             INTEGER := 0;
  v_reminder_dispatches     INTEGER := 0;
  v_periods                 INTEGER := 0;
  v_applied_mutations       INTEGER := 0;
  v_audit_logs              INTEGER := 0;
  v_push_subscriptions      INTEGER := 0;
  v_device_tokens           INTEGER := 0;
  v_oauth_native_flows      INTEGER := 0;
  v_password_reset_tokens   INTEGER := 0;
  v_user_recovery_codes     INTEGER := 0;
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

  DELETE FROM public.alarm_rules             WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_alarm_rules = ROW_COUNT;

  DELETE FROM public.reminder_dispatches     WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_reminder_dispatches = ROW_COUNT;

  DELETE FROM public.periods                 WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  DELETE FROM public.applied_mutations       WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_applied_mutations = ROW_COUNT;

  DELETE FROM public.audit_logs              WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_audit_logs = ROW_COUNT;

  DELETE FROM public.oauth_native_flows      WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_oauth_native_flows = ROW_COUNT;

  DELETE FROM public.device_tokens           WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_device_tokens = ROW_COUNT;

  DELETE FROM public.push_subscriptions      WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_push_subscriptions = ROW_COUNT;

  DELETE FROM public.password_reset_tokens   WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_password_reset_tokens = ROW_COUNT;

  DELETE FROM public.user_recovery_codes     WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_user_recovery_codes = ROW_COUNT;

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
      'alarm_rules', v_alarm_rules,
      'reminder_dispatches', v_reminder_dispatches,
      'periods', v_periods,
      'applied_mutations', v_applied_mutations,
      'audit_logs', v_audit_logs,
      'oauth_native_flows', v_oauth_native_flows,
      'device_tokens', v_device_tokens,
      'push_subscriptions', v_push_subscriptions,
      'password_reset_tokens', v_password_reset_tokens,
      'user_recovery_codes', v_user_recovery_codes,
      'user_notifications', v_user_notifications,
      'user_announcement_reads', v_user_announcement_reads,
      'app_settings', v_app_settings,
      'users', v_users
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 11. Default-Deny RLS & Strict service_role-Only Table & Function Grants
-- ----------------------------------------------------------------------------
ALTER TABLE public.device_tokens      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.oauth_native_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alarm_rules        ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.device_tokens,
  public.oauth_native_flows,
  public.alarm_rules
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.device_tokens,
  public.oauth_native_flows,
  public.alarm_rules
TO service_role;

REVOKE ALL ON FUNCTION public.issue_device_token_atomic(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_device_token_atomic(UUID, UUID, TEXT, INTEGER, TEXT, TEXT, TEXT, TIMESTAMPTZ, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.advance_session_and_prune_devices_atomic(UUID, INTEGER, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_session_and_prune_devices_atomic(UUID, INTEGER, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.create_alarm_rule_atomic(UUID, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_alarm_rule_atomic(UUID, JSONB, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.consume_oauth_native_ticket_atomic(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_oauth_native_ticket_atomic(TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.complete_oauth_native_register_atomic(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_oauth_native_register_atomic(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB, JSONB, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.consume_recovery_code_and_reset_password_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_recovery_code_and_reset_password_atomic(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.consume_reset_token_and_reset_password_atomic(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_reset_token_and_reset_password_atomic(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.delete_user_account_atomic(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_account_atomic(UUID) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
