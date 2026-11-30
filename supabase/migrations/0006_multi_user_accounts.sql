-- ============================================================================
-- Mohasba Tracker v2 — 0006_multi_user_accounts.sql
-- Lightweight Multi-User Accounts, Zero-Data-Loss Primary User Migration,
-- Composite Tenant Foreign Keys, and User-Scoped Atomic Persistence RPCs.
-- ZERO secrets or real passwords in SQL.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. New Tables: public.users & public.system_state
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username        TEXT NOT NULL UNIQUE
                  CHECK (username ~ '^[a-z0-9][a-z0-9_-]{2,23}$'),
  password_hash   TEXT NOT NULL
                  CHECK (
                    password_hash = '!BOOTSTRAP_LOCKED!'
                    OR password_hash ~ '^pbkdf2_sha256\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$'
                  ),
  session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version >= 1),
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.system_state (
  id               SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_pruned_date DATE NULL,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 2. Add nullable user_id columns across all tenant-scoped tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.app_settings        ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.periods             ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.actions             ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.target_versions     ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.daily_logs          ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.applied_mutations   ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.reminder_dispatches ADD COLUMN IF NOT EXISTS user_id UUID NULL;
ALTER TABLE public.audit_logs          ADD COLUMN IF NOT EXISTS user_id UUID NULL;

-- ----------------------------------------------------------------------------
-- 3. Seed system_state + primary user ('ahmed', '!BOOTSTRAP_LOCKED!') & Backfill
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_primary_uid UUID;
  v_last_pruned DATE;
BEGIN
  SELECT last_pruned_date
    INTO v_last_pruned
    FROM public.app_settings
   LIMIT 1;

  INSERT INTO public.system_state (id, last_pruned_date)
  VALUES (1, v_last_pruned)
  ON CONFLICT (id) DO UPDATE
    SET last_pruned_date = COALESCE(public.system_state.last_pruned_date, EXCLUDED.last_pruned_date);

  INSERT INTO public.users (username, password_hash)
  VALUES ('ahmed', '!BOOTSTRAP_LOCKED!')
  ON CONFLICT (username) DO NOTHING;

  SELECT id
    INTO v_primary_uid
    FROM public.users
   WHERE username = 'ahmed';

  IF v_primary_uid IS NULL THEN
    RAISE EXCEPTION 'Failed to locate or create primary bootstrap user ahmed';
  END IF;

  -- Backfill existing single-user data under ahmed with zero data loss
  IF EXISTS (SELECT 1 FROM public.app_settings) THEN
    UPDATE public.app_settings
       SET user_id = v_primary_uid
     WHERE user_id IS NULL;
  ELSE
    INSERT INTO public.app_settings (user_id)
    VALUES (v_primary_uid);
  END IF;

  UPDATE public.periods             SET user_id = v_primary_uid WHERE user_id IS NULL;
  UPDATE public.actions             SET user_id = v_primary_uid WHERE user_id IS NULL;
  UPDATE public.target_versions     SET user_id = v_primary_uid WHERE user_id IS NULL;
  UPDATE public.daily_logs          SET user_id = v_primary_uid WHERE user_id IS NULL;
  UPDATE public.applied_mutations   SET user_id = v_primary_uid WHERE user_id IS NULL;
  UPDATE public.reminder_dispatches SET user_id = v_primary_uid WHERE user_id IS NULL;
  UPDATE public.audit_logs          SET user_id = v_primary_uid WHERE user_id IS NULL;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Enforce NOT NULL, Primary Keys & Composite Tenant Foreign Keys
-- ----------------------------------------------------------------------------

-- 4a. app_settings: replace singleton id=1 PK with user_id PK
ALTER TABLE public.app_settings ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.app_settings DROP CONSTRAINT IF EXISTS app_settings_pkey;
ALTER TABLE public.app_settings DROP COLUMN IF EXISTS id;
ALTER TABLE public.app_settings ADD CONSTRAINT app_settings_pkey PRIMARY KEY (user_id);
ALTER TABLE public.app_settings
  ADD CONSTRAINT app_settings_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

-- 4b. periods: tenant FK + composite unique key for child composite FKs
ALTER TABLE public.periods ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.periods
  ADD CONSTRAINT periods_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE public.periods
  ADD CONSTRAINT periods_id_user_uidx UNIQUE (id, user_id);

-- 4c. actions: tenant FK + composite FKs to periods(id, user_id)
ALTER TABLE public.actions ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.actions DROP CONSTRAINT IF EXISTS actions_period_id_fkey;
ALTER TABLE public.actions DROP CONSTRAINT IF EXISTS actions_bound_time_period_id_fkey;
ALTER TABLE public.actions
  ADD CONSTRAINT actions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE public.actions
  ADD CONSTRAINT actions_id_user_uidx UNIQUE (id, user_id);
ALTER TABLE public.actions
  ADD CONSTRAINT actions_period_user_fkey
  FOREIGN KEY (period_id, user_id)
  REFERENCES public.periods(id, user_id)
  ON DELETE RESTRICT;
ALTER TABLE public.actions
  ADD CONSTRAINT actions_bound_period_user_fkey
  FOREIGN KEY (bound_time_period_id, user_id)
  REFERENCES public.periods(id, user_id)
  ON DELETE SET NULL (bound_time_period_id);

-- 4d. daily_logs & target_versions: drop child FK BEFORE dropping parent unique index
ALTER TABLE public.daily_logs DROP CONSTRAINT IF EXISTS daily_logs_target_version_fk;
ALTER TABLE public.daily_logs DROP CONSTRAINT IF EXISTS daily_logs_action_id_fkey;
ALTER TABLE public.target_versions DROP CONSTRAINT IF EXISTS target_versions_id_action_uidx;
ALTER TABLE public.target_versions DROP CONSTRAINT IF EXISTS target_versions_action_id_fkey;

ALTER TABLE public.target_versions ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.target_versions
  ADD CONSTRAINT target_versions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE public.target_versions
  ADD CONSTRAINT target_versions_action_user_fkey
  FOREIGN KEY (action_id, user_id)
  REFERENCES public.actions(id, user_id)
  ON DELETE RESTRICT;
ALTER TABLE public.target_versions
  ADD CONSTRAINT target_versions_id_action_user_uidx
  UNIQUE (id, action_id, user_id);

ALTER TABLE public.daily_logs ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.daily_logs
  ADD CONSTRAINT daily_logs_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE public.daily_logs
  ADD CONSTRAINT daily_logs_action_user_fkey
  FOREIGN KEY (action_id, user_id)
  REFERENCES public.actions(id, user_id)
  ON DELETE RESTRICT;
ALTER TABLE public.daily_logs
  ADD CONSTRAINT daily_logs_target_version_user_fk
  FOREIGN KEY (target_version_id, action_id, user_id)
  REFERENCES public.target_versions(id, action_id, user_id)
  ON DELETE RESTRICT;

-- 4e. applied_mutations: composite PK (user_id, mutation_id)
ALTER TABLE public.applied_mutations ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.applied_mutations DROP CONSTRAINT IF EXISTS applied_mutations_pkey;
ALTER TABLE public.applied_mutations
  ADD CONSTRAINT applied_mutations_pkey PRIMARY KEY (user_id, mutation_id);
ALTER TABLE public.applied_mutations
  ADD CONSTRAINT applied_mutations_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

-- 4f. reminder_dispatches: composite FK + per-user NULLS NOT DISTINCT claim
ALTER TABLE public.reminder_dispatches ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.reminder_dispatches DROP CONSTRAINT IF EXISTS reminder_dispatches_period_id_fkey;
ALTER TABLE public.reminder_dispatches DROP CONSTRAINT IF EXISTS reminder_dispatches_unique_claim;
ALTER TABLE public.reminder_dispatches
  ADD CONSTRAINT reminder_dispatches_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE public.reminder_dispatches
  ADD CONSTRAINT reminder_dispatches_period_user_fkey
  FOREIGN KEY (period_id, user_id)
  REFERENCES public.periods(id, user_id)
  ON DELETE CASCADE;
ALTER TABLE public.reminder_dispatches
  ADD CONSTRAINT reminder_dispatches_unique_claim
  UNIQUE NULLS NOT DISTINCT (user_id, period_id, islamic_date, reminder_kind);

-- 4g. audit_logs: nullable user_id for global/system/pre-auth events
ALTER TABLE public.audit_logs
  ADD CONSTRAINT audit_logs_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- 5. Query-Driven Tenant Indexes
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS periods_user_sort_idx
  ON public.periods (user_id, sort_order);

CREATE INDEX IF NOT EXISTS actions_user_period_sort_idx
  ON public.actions (user_id, period_id, sort_order);

CREATE INDEX IF NOT EXISTS target_versions_user_action_idx
  ON public.target_versions (user_id, action_id, effective_from DESC);

CREATE INDEX IF NOT EXISTS daily_logs_user_updated_idx
  ON public.daily_logs (user_id, updated_at);

CREATE INDEX IF NOT EXISTS daily_logs_user_date_idx
  ON public.daily_logs (user_id, log_date);

CREATE INDEX IF NOT EXISTS audit_logs_user_created_desc_idx
  ON public.audit_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS unlock_rate_limits_updated_at_idx
  ON public.unlock_rate_limits (updated_at);

CREATE INDEX IF NOT EXISTS app_settings_ntfy_active_idx
  ON public.app_settings (user_id)
  WHERE ntfy_topic_url IS NOT NULL
    AND (ntfy_master_enabled = true OR backup_reminder_enabled = true);

-- ----------------------------------------------------------------------------
-- 6. Drop Old Single-User RPC Overloads
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.commit_sync_batch(JSONB);
DROP FUNCTION IF EXISTS public.delete_action_atomic(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.delete_period_atomic(UUID, BOOLEAN);
DROP FUNCTION IF EXISTS public.reset_workspace_atomic();

-- ----------------------------------------------------------------------------
-- 7. User-Scoped Logic-Free Persistence RPCs (service_role ONLY)
-- ----------------------------------------------------------------------------

-- RPC A: create_user_with_settings_atomic
CREATE OR REPLACE FUNCTION public.create_user_with_settings_atomic(
  p_username      TEXT,
  p_password_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user_id         UUID;
  v_username        TEXT;
  v_session_version INTEGER;
BEGIN
  BEGIN
    INSERT INTO public.users (username, password_hash)
    VALUES (p_username, p_password_hash)
    RETURNING id, username, session_version
      INTO v_user_id, v_username, v_session_version;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'username_taken');
  END;

  INSERT INTO public.app_settings (user_id)
  VALUES (v_user_id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'created',
    'user', pg_catalog.jsonb_build_object(
      'id', v_user_id,
      'username', v_username,
      'session_version', v_session_version
    )
  );
END;
$$;

-- RPC B: upsert_import_entities_atomic
-- Atomically inserts/updates tenant-owned periods, actions, and target_versions in 1 DB roundtrip.
-- Enforces `WHERE <table>.user_id = p_user_id` on every ON CONFLICT UPDATE so foreign rows can NEVER be overwritten.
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
  v_item         JSONB;
  v_written_id   UUID;
  v_periods_cnt  INTEGER := 0;
  v_actions_cnt  INTEGER := 0;
  v_targets_cnt  INTEGER := 0;
  v_disabled_arr SMALLINT[];
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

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

      INSERT INTO public.actions (
        id, user_id, period_id, bound_time_period_id, title, sort_order,
        is_mosque_action, is_qadaa_eligible, supports_percentage,
        include_in_normal_day_preset, analytics_role, default_disabled_days,
        active_from, archived_at, updated_at
      ) VALUES (
        (v_item->>'id')::UUID,
        p_user_id,
        (v_item->>'period_id')::UUID,
        NULLIF(v_item->>'bound_time_period_id', '')::UUID,
        v_item->>'title',
        (v_item->>'sort_order')::SMALLINT,
        COALESCE((v_item->>'is_mosque_action')::BOOLEAN, false),
        COALESCE((v_item->>'is_qadaa_eligible')::BOOLEAN, false),
        COALESCE((v_item->>'supports_percentage')::BOOLEAN, false),
        COALESCE((v_item->>'include_in_normal_day_preset')::BOOLEAN, false),
        COALESCE(NULLIF(v_item->>'analytics_role', ''), 'standard'),
        v_disabled_arr,
        (v_item->>'active_from')::DATE,
        NULLIF(v_item->>'archived_at', '')::DATE,
        pg_catalog.now()
      )
      ON CONFLICT (id) DO UPDATE SET
        period_id                    = EXCLUDED.period_id,
        bound_time_period_id         = EXCLUDED.bound_time_period_id,
        title                        = EXCLUDED.title,
        sort_order                   = EXCLUDED.sort_order,
        is_mosque_action             = EXCLUDED.is_mosque_action,
        is_qadaa_eligible            = EXCLUDED.is_qadaa_eligible,
        supports_percentage          = EXCLUDED.supports_percentage,
        include_in_normal_day_preset = EXCLUDED.include_in_normal_day_preset,
        analytics_role               = EXCLUDED.analytics_role,
        default_disabled_days        = EXCLUDED.default_disabled_days,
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

-- RPC C: commit_sync_batch (user-scoped, existence-oracle-proof, safe error messages)
CREATE OR REPLACE FUNCTION public.commit_sync_batch(
  p_user_id UUID,
  p_items   JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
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

-- RPC D: delete_action_atomic (user-scoped)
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
BEGIN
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'deleted',
    'deleted_logs_count', v_log_count,
    'title', v_title,
    'period_id', v_period_id
  );
END;
$$;

-- RPC E: delete_period_atomic (user-scoped, explicit unbind before delete)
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
BEGIN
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
       FOR UPDATE
    ) AS locked;

  v_action_count := COALESCE(array_length(v_child_ids, 1), 0);

  SELECT COUNT(*)::INTEGER
    INTO v_bound_count
    FROM public.actions
   WHERE user_id = p_user_id
     AND bound_time_period_id = p_period_id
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
       SET bound_time_period_id = NULL,
           updated_at = pg_catalog.now()
     WHERE user_id = p_user_id
       AND bound_time_period_id = p_period_id
       AND period_id <> p_period_id;
  END IF;

  IF v_action_count > 0 THEN
    DELETE FROM public.daily_logs      WHERE user_id = p_user_id AND action_id = ANY(v_child_ids);
    DELETE FROM public.target_versions WHERE user_id = p_user_id AND action_id = ANY(v_child_ids);
    DELETE FROM public.actions         WHERE user_id = p_user_id AND id = ANY(v_child_ids);
  END IF;

  DELETE FROM public.periods WHERE user_id = p_user_id AND id = p_period_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'deleted',
    'deleted_actions_count', v_action_count,
    'deleted_logs_count', v_log_count,
    'unbound_actions_count', v_bound_count,
    'title', v_title,
    'side', v_side
  );
END;
$$;

-- RPC F: reset_workspace_atomic (strictly scoped to p_user_id)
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
         updated_at = pg_catalog.now()
   WHERE user_id = p_user_id;

  RETURN pg_catalog.jsonb_build_object(
    'daily_logs', v_daily_logs,
    'target_versions', v_target_versions,
    'actions', v_actions,
    'reminder_dispatches', v_reminder_dispatches,
    'periods', v_periods,
    'applied_mutations', v_applied_mutations
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Default-Deny RLS & Explicit service_role Grants
-- ----------------------------------------------------------------------------
ALTER TABLE public.users        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.users, public.system_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users, public.system_state TO service_role;

REVOKE ALL ON FUNCTION public.create_user_with_settings_atomic(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.commit_sync_batch(UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_action_atomic(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_period_atomic(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reset_workspace_atomic(UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_user_with_settings_atomic(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.commit_sync_batch(UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_action_atomic(UUID, UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.delete_period_atomic(UUID, UUID, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.reset_workspace_atomic(UUID) TO service_role;

COMMIT;
