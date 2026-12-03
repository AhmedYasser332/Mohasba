-- ============================================================================
-- Mohasba Tracker v2 — 0007_stage10_power_ux.sql
-- Stage 10 Power UX:
--   1. Multi-period binding (`actions.bound_time_period_ids`)
--   2. Versioned effective-from disabled days (`actions.disabled_days_schedule`)
--   3. Normal-day badge visibility, multi-bound bulk/ntfy controls & onboarding
--      tutorial completion timestamp on `app_settings`
--   4. Updated `upsert_import_entities_atomic` & `delete_period_atomic` RPCs
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. New UX & Power Controls on public.app_settings
-- ----------------------------------------------------------------------------
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS show_normal_day_badge BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS exclude_multi_bound_from_bulk_done BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ntfy_multi_bound_last_only BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tutorial_completed_at TIMESTAMPTZ NULL DEFAULT NULL;

-- ----------------------------------------------------------------------------
-- 2. Multi-Period Binding & Versioned Disabled Days Schedule on public.actions
-- ----------------------------------------------------------------------------
ALTER TABLE public.actions
  ADD COLUMN IF NOT EXISTS bound_time_period_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS disabled_days_schedule JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'actions_disabled_days_schedule_is_array'
       AND conrelid = 'public.actions'::regclass
  ) THEN
    ALTER TABLE public.actions
      ADD CONSTRAINT actions_disabled_days_schedule_is_array
      CHECK (jsonb_typeof(disabled_days_schedule) = 'array');
  END IF;
END;
$$;

-- Backfill bound_time_period_ids from legacy single bound_time_period_id
UPDATE public.actions
   SET bound_time_period_ids = ARRAY[bound_time_period_id]
 WHERE bound_time_period_id IS NOT NULL
   AND cardinality(bound_time_period_ids) = 0;

-- ----------------------------------------------------------------------------
-- 3. Update upsert_import_entities_atomic to preserve new action fields
-- ----------------------------------------------------------------------------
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
  v_bound_arr    UUID[];
  v_primary_bnd  UUID;
  v_schedule     JSONB;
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
      IF cardinality(v_bound_arr) = 0 AND v_primary_bnd IS NOT NULL THEN
        v_bound_arr := ARRAY[v_primary_bnd];
      ELSIF cardinality(v_bound_arr) > 0 THEN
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

  RETURN pg_catalog.jsonb_build_object(
    'periods_written', v_periods_cnt,
    'actions_written', v_actions_cnt,
    'target_versions_written', v_targets_cnt
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Update delete_period_atomic to cleanly remove deleted period from bound_time_period_ids
-- ----------------------------------------------------------------------------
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
     AND (bound_time_period_id = p_period_id OR p_period_id = ANY(bound_time_period_ids))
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
       SET bound_time_period_ids = array_remove(bound_time_period_ids, p_period_id),
           bound_time_period_id  = (array_remove(bound_time_period_ids, p_period_id))[1],
           updated_at            = pg_catalog.now()
     WHERE user_id = p_user_id
       AND (bound_time_period_id = p_period_id OR p_period_id = ANY(bound_time_period_ids))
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

REVOKE ALL ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.delete_period_atomic(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_period_atomic(UUID, UUID, BOOLEAN) TO service_role;

COMMIT;
