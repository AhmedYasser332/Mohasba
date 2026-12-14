-- ============================================================================
-- Mohasba Tracker v2.3.0 — Additive Multi-Device & Alarm Control Columns
-- Migration: 0015_v23_alarm_controls.sql
--
-- Strictly additive & 100% backward-compatible with v2.2.0 clients/servers:
--   1. Adds target_devices, max_snoozes, and follow_up_check_min to
--      public.alarm_rules (column CHECKs intentionally independent of
--      alert_style so zero-schema rollback to v2.2.0 never fails).
--   2. Replaces create_alarm_rule_atomic (same signature, 1 overload) to
--      persist & return all 3 columns and coerce follow_up_check_min = NULL
--      when alert_style <> 'alarm'.
--   3. Replaces upsert_import_entities_atomic (same 6-arg signature, 1 overload)
--      to persist & coerce all 3 columns with safe defaults for v2.2 exports.
--   4. SECURITY INVOKER + SET search_path = '' + service_role-only EXECUTE.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Additive columns + idempotent CHECK constraints on public.alarm_rules
--    (RLS stays enabled with default-deny; zero permissive policies)
-- ----------------------------------------------------------------------------
ALTER TABLE public.alarm_rules
  ADD COLUMN IF NOT EXISTS target_devices TEXT NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS max_snoozes SMALLINT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS follow_up_check_min SMALLINT NULL DEFAULT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conname = 'alarm_rules_target_devices_check'
       AND conrelid = 'public.alarm_rules'::regclass
  ) THEN
    ALTER TABLE public.alarm_rules
      ADD CONSTRAINT alarm_rules_target_devices_check
      CHECK (target_devices IN ('all', 'desktop', 'mobile'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conname = 'alarm_rules_max_snoozes_check'
       AND conrelid = 'public.alarm_rules'::regclass
  ) THEN
    ALTER TABLE public.alarm_rules
      ADD CONSTRAINT alarm_rules_max_snoozes_check
      CHECK (max_snoozes IS NULL OR (max_snoozes >= 0 AND max_snoozes <= 10));
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conname = 'alarm_rules_follow_up_check_min_check'
       AND conrelid = 'public.alarm_rules'::regclass
  ) THEN
    ALTER TABLE public.alarm_rules
      ADD CONSTRAINT alarm_rules_follow_up_check_min_check
      CHECK (
        follow_up_check_min IS NULL
        OR (follow_up_check_min >= 3 AND follow_up_check_min <= 30)
      );
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. RPC: create_alarm_rule_atomic (same 3-arg signature, single overload)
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
  v_now            TIMESTAMPTZ := pg_catalog.now();
  v_cap            INTEGER := GREATEST(1, LEAST(COALESCE(p_max_cap, 60), 100));
  v_count          INTEGER := 0;
  v_anchor_type    TEXT := p_rule->>'anchor_type';
  v_period_id      UUID := NULLIF(p_rule->>'period_id', '')::UUID;
  v_period_side    TEXT;
  v_days           SMALLINT[];
  v_rule_id        UUID := COALESCE(NULLIF(p_rule->>'id', '')::UUID, pg_catalog.gen_random_uuid());
  v_alert_style    TEXT := COALESCE(NULLIF(p_rule->>'alert_style', ''), 'gentle');
  v_target_devices TEXT := COALESCE(NULLIF(p_rule->>'target_devices', ''), 'all');
  v_max_snoozes    SMALLINT := CASE
    WHEN p_rule ? 'max_snoozes' THEN NULLIF(p_rule->>'max_snoozes', '')::SMALLINT
    ELSE 3
  END;
  v_follow_up_min  SMALLINT := CASE
    WHEN v_alert_style = 'alarm' THEN NULLIF(p_rule->>'follow_up_check_min', '')::SMALLINT
    ELSE NULL
  END;
  v_row            RECORD;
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
    target_devices, max_snoozes, follow_up_check_min,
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
    v_alert_style,
    COALESCE((p_rule->>'snooze_min')::INTEGER, 5),
    COALESCE(NULLIF(p_rule->>'sound_id', ''), 'water_drop'),
    COALESCE((p_rule->>'only_if_unlogged')::BOOLEAN, false),
    COALESCE((p_rule->>'bypass_sleep_quiet')::BOOLEAN, false),
    (p_rule->>'respect_prayer_quiet')::BOOLEAN,
    v_target_devices,
    v_max_snoozes,
    v_follow_up_min,
    COALESCE((p_rule->>'sort_order')::INTEGER, 0),
    v_now,
    v_now
  )
  RETURNING
    id, title, enabled, anchor_type, prayer_anchor, period_id, period_edge,
    offset_min, fixed_hhmm, days_of_week, alert_style, snooze_min, sound_id,
    only_if_unlogged, bypass_sleep_quiet, respect_prayer_quiet,
    target_devices, max_snoozes, follow_up_check_min,
    sort_order, created_at, updated_at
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
      'target_devices', v_row.target_devices,
      'max_snoozes', v_row.max_snoozes,
      'follow_up_check_min', v_row.follow_up_check_min,
      'sort_order', v_row.sort_order,
      'created_at', v_row.created_at,
      'updated_at', v_row.updated_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. RPC: upsert_import_entities_atomic (same 6-arg signature, single overload)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_import_entities_atomic(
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
  v_item           JSONB;
  v_written_id     UUID;
  v_periods_cnt    INTEGER := 0;
  v_actions_cnt    INTEGER := 0;
  v_targets_cnt    INTEGER := 0;
  v_alarms_cnt     INTEGER := 0;
  v_disabled_arr   SMALLINT[];
  v_bound_arr      UUID[];
  v_days_arr       SMALLINT[];
  v_primary_bnd    UUID;
  v_schedule       JSONB;
  v_period_side    TEXT;
  v_alarm_count    INTEGER := 0;
  v_alert_style    TEXT;
  v_target_devices TEXT;
  v_max_snoozes    SMALLINT;
  v_follow_up_min  SMALLINT;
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

      v_alert_style := COALESCE(NULLIF(v_item->>'alert_style', ''), 'gentle');
      v_target_devices := COALESCE(NULLIF(v_item->>'target_devices', ''), 'all');
      v_max_snoozes := CASE
        WHEN v_item ? 'max_snoozes' THEN NULLIF(v_item->>'max_snoozes', '')::SMALLINT
        ELSE 3
      END;
      v_follow_up_min := CASE
        WHEN v_alert_style = 'alarm' THEN NULLIF(v_item->>'follow_up_check_min', '')::SMALLINT
        ELSE NULL
      END;

      INSERT INTO public.alarm_rules (
        id, user_id, title, enabled,
        anchor_type, prayer_anchor, period_id, period_edge,
        offset_min, fixed_hhmm, days_of_week,
        alert_style, snooze_min, sound_id,
        only_if_unlogged, bypass_sleep_quiet, respect_prayer_quiet,
        target_devices, max_snoozes, follow_up_check_min,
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
        v_alert_style,
        COALESCE((v_item->>'snooze_min')::INTEGER, 5),
        COALESCE(NULLIF(v_item->>'sound_id', ''), 'water_drop'),
        COALESCE((v_item->>'only_if_unlogged')::BOOLEAN, false),
        COALESCE((v_item->>'bypass_sleep_quiet')::BOOLEAN, false),
        (v_item->>'respect_prayer_quiet')::BOOLEAN,
        v_target_devices,
        v_max_snoozes,
        v_follow_up_min,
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
        target_devices       = EXCLUDED.target_devices,
        max_snoozes          = EXCLUDED.max_snoozes,
        follow_up_check_min  = EXCLUDED.follow_up_check_min,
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
-- 4. Explicit privilege lockdown: service_role ONLY
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_alarm_rule_atomic(UUID, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_alarm_rule_atomic(UUID, JSONB, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB, JSONB, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB, JSONB, BOOLEAN) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
