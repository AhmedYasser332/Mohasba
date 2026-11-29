-- =============================================================================
-- Migration 0005: Per-Occurrence Qadaa Dismissal (`qadaa_dismissed_at`)
-- Additive, zero-downtime migration allowing a user to waive Qadaa for a
-- specific MISSED log while keeping `status = 'MISSED'` intact for honest
-- weekly percentages and analytics.
-- =============================================================================

ALTER TABLE public.daily_logs
  ADD COLUMN IF NOT EXISTS qadaa_dismissed_at TIMESTAMPTZ NULL;

ALTER TABLE public.daily_logs
  DROP CONSTRAINT IF EXISTS daily_logs_qadaa_dismissed_check;

ALTER TABLE public.daily_logs
  ADD CONSTRAINT daily_logs_qadaa_dismissed_check
  CHECK (qadaa_dismissed_at IS NULL OR status = 'MISSED');

CREATE OR REPLACE FUNCTION public.commit_sync_batch(p_items JSONB)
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
      -- 1. Atomic idempotency claim (prevents parallel duplicate-request race)
      INSERT INTO public.applied_mutations (mutation_id)
      VALUES (v_mut_id)
      ON CONFLICT (mutation_id) DO NOTHING;

      GET DIAGNOSTICS v_claimed = ROW_COUNT;

      IF v_claimed = 0 THEN
        SELECT * INTO v_existing
        FROM public.daily_logs
        WHERE action_id = v_action_id AND log_date = v_log_date;

        v_results := v_results || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'mutation_id', v_mut_id,
            'outcome', 'already_applied',
            'resolved_row', CASE WHEN FOUND THEN pg_catalog.to_jsonb(v_existing) ELSE NULL END
          )
        );
        CONTINUE;
      END IF;

      -- 2. Strict Create vs. Optimistic Update (no unconditional ON CONFLICT DO UPDATE!)
      IF v_exp_ver IS NULL THEN
        INSERT INTO public.daily_logs (
          action_id, log_date, availability_override, status, percent_value,
          qadaa_resolved_at, qadaa_dismissed_at, target_version_id, note, note_updated_at,
          row_version, last_mutation_id, last_device_id, client_updated_at, updated_at
        ) VALUES (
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
        WHERE action_id = v_action_id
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
        WHERE action_id = v_action_id AND log_date = v_log_date;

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
            'error', SQLERRM
          )
        );
    END;
  END LOOP;

  RETURN v_results;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_sync_batch(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_sync_batch(JSONB) TO service_role;
