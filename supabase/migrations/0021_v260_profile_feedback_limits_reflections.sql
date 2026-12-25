-- ============================================================================
-- Migration 0021: v2.6.0 — Optional User Profile, Live Runtime Policy Controls,
-- Two-Way Feedback Reports/Threads, Weekly Reflections, and Bulletproof AI Import
--
-- Notes:
--   - Zero top-level BEGIN/COMMIT (wrapped by scripts/apply-migration.sh).
--   - All new tables enforce default-deny RLS + service_role-only DML.
--   - All new/updated functions enforce SECURITY INVOKER + SET search_path = ''
--     + service_role-only EXECUTE (verified by scripts/verify-selfhost-db.sh).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Optional User Profile Columns on public.users (Idempotent One-Time Backfill)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'users'
       AND column_name = 'profile_onboarding_completed'
  ) THEN
    ALTER TABLE public.users
      ADD COLUMN IF NOT EXISTS birth_year SMALLINT
        CHECK (birth_year IS NULL OR (birth_year >= 1920 AND birth_year <= 2100)),
      ADD COLUMN IF NOT EXISTS gender TEXT
        CHECK (gender IS NULL OR gender IN ('male', 'female')),
      ADD COLUMN IF NOT EXISTS telegram_handle TEXT
        CHECK (telegram_handle IS NULL OR pg_catalog.char_length(telegram_handle) BETWEEN 3 AND 33),
      ADD COLUMN IF NOT EXISTS whatsapp_phone TEXT
        CHECK (whatsapp_phone IS NULL OR pg_catalog.char_length(whatsapp_phone) BETWEEN 7 AND 20),
      ADD COLUMN profile_onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

    -- Backfill ONLY once when column is introduced so existing users skip onboarding
    UPDATE public.users SET profile_onboarding_completed = TRUE;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Live DB-Backed Runtime Limits on public.system_state (id = 1)
-- ----------------------------------------------------------------------------
ALTER TABLE public.system_state
  ADD COLUMN IF NOT EXISTS signup_web_ip_max INTEGER
    CHECK (signup_web_ip_max IS NULL OR signup_web_ip_max BETWEEN 1 AND 500),
  ADD COLUMN IF NOT EXISTS signup_web_global_max INTEGER
    CHECK (signup_web_global_max IS NULL OR signup_web_global_max BETWEEN 1 AND 10000),
  ADD COLUMN IF NOT EXISTS signup_native_ip_max INTEGER
    CHECK (signup_native_ip_max IS NULL OR signup_native_ip_max BETWEEN 1 AND 500),
  ADD COLUMN IF NOT EXISTS signup_native_global_max INTEGER
    CHECK (signup_native_global_max IS NULL OR signup_native_global_max BETWEEN 1 AND 10000),
  ADD COLUMN IF NOT EXISTS feedback_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS feedback_github_auto_publish BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS feedback_user_hourly_max INTEGER
    CHECK (feedback_user_hourly_max IS NULL OR feedback_user_hourly_max BETWEEN 1 AND 50),
  ADD COLUMN IF NOT EXISTS feedback_user_daily_max INTEGER
    CHECK (feedback_user_daily_max IS NULL OR feedback_user_daily_max BETWEEN 1 AND 200),
  ADD COLUMN IF NOT EXISTS feedback_global_hourly_max INTEGER
    CHECK (feedback_global_hourly_max IS NULL OR feedback_global_hourly_max BETWEEN 1 AND 1000),
  ADD COLUMN IF NOT EXISTS feedback_github_daily_max INTEGER
    CHECK (feedback_github_daily_max IS NULL OR feedback_github_daily_max BETWEEN 0 AND 200),
  ADD COLUMN IF NOT EXISTS feedback_max_images INTEGER
    CHECK (feedback_max_images IS NULL OR feedback_max_images BETWEEN 0 AND 5),
  ADD COLUMN IF NOT EXISTS feedback_github_maturity_hours INTEGER
    CHECK (feedback_github_maturity_hours IS NULL OR feedback_github_maturity_hours BETWEEN 0 AND 720),
  ADD COLUMN IF NOT EXISTS fcm_hourly_soft_high_cap INTEGER
    CHECK (fcm_hourly_soft_high_cap IS NULL OR fcm_hourly_soft_high_cap BETWEEN 1 AND 500),
  ADD COLUMN IF NOT EXISTS fcm_hourly_hard_cap INTEGER
    CHECK (fcm_hourly_hard_cap IS NULL OR fcm_hourly_hard_cap BETWEEN 1 AND 1000);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conname = 'system_state_fcm_caps_order'
  ) THEN
    ALTER TABLE public.system_state
      ADD CONSTRAINT system_state_fcm_caps_order CHECK (
        fcm_hourly_soft_high_cap IS NULL
        OR fcm_hourly_hard_cap IS NULL
        OR fcm_hourly_hard_cap >= fcm_hourly_soft_high_cap
      );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Two-Way In-App Feedback Reports & Messages
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_feedback_reports (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                      UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  client_request_id            UUID NULL,
  category                     TEXT NOT NULL CHECK (category IN ('bug', 'enhancement', 'feedback')),
  title                        TEXT NOT NULL CHECK (pg_catalog.char_length(title) BETWEEN 1 AND 140),
  message                      TEXT NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(message) <= 2000),
  tech_info                    JSONB NULL,
  status                       TEXT NOT NULL DEFAULT 'new'
                               CHECK (status IN ('new', 'in_progress', 'awaiting_user', 'resolved', 'closed')),
  github_block_reason          TEXT NULL
                               CHECK (github_block_reason IS NULL OR github_block_reason IN ('user_opt_out', 'credential_detected')),
  github_delivery_state        TEXT NOT NULL DEFAULT 'none'
                               CHECK (github_delivery_state IN ('none', 'delivering', 'published', 'blocked', 'failed')),
  github_delivery_claimed_at   TIMESTAMPTZ NULL,
  github_issue_number          INTEGER NULL CHECK (github_issue_number IS NULL OR github_issue_number >= 1),
  github_issue_url             TEXT NULL CHECK (github_issue_url IS NULL OR pg_catalog.char_length(github_issue_url) <= 500),
  github_issue_state           TEXT NULL CHECK (github_issue_state IS NULL OR github_issue_state IN ('open', 'closed')),
  github_synced_at             TIMESTAMPTZ NULL,
  image_count                  SMALLINT NOT NULL DEFAULT 0 CHECK (image_count BETWEEN 0 AND 5),
  telegram_delivery_state      TEXT NOT NULL DEFAULT 'pending'
                               CHECK (telegram_delivery_state IN ('pending', 'delivering', 'delivered', 'failed')),
  telegram_delivery_claimed_at TIMESTAMPTZ NULL,
  user_unread_count            INTEGER NOT NULL DEFAULT 0 CHECK (user_unread_count >= 0),
  owner_unread_count           INTEGER NOT NULL DEFAULT 1 CHECK (owner_unread_count >= 0),
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

  -- Ordinary UNIQUE constraint satisfies ON CONFLICT (user_id, client_request_id) cleanly
  CONSTRAINT user_feedback_reports_client_req_uidx UNIQUE (user_id, client_request_id),
  CONSTRAINT user_feedback_reports_user_id_id_uidx UNIQUE (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_user_feedback_reports_user_created
  ON public.user_feedback_reports (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_feedback_reports_status_updated
  ON public.user_feedback_reports (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_feedback_reports_user_unread
  ON public.user_feedback_reports (user_id)
  WHERE user_unread_count > 0;
CREATE INDEX IF NOT EXISTS idx_user_feedback_reports_owner_unread
  ON public.user_feedback_reports (updated_at DESC)
  WHERE owner_unread_count > 0;

ALTER TABLE public.user_feedback_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_feedback_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_feedback_reports TO service_role;

CREATE TABLE IF NOT EXISTS public.feedback_messages (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_user_id UUID NOT NULL,
  report_id      UUID NOT NULL,
  sender_role    TEXT NOT NULL CHECK (sender_role IN ('user', 'owner')),
  sender_user_id UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  body           TEXT NOT NULL CHECK (pg_catalog.char_length(body) BETWEEN 1 AND 1500),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

  CONSTRAINT feedback_messages_report_tenant_fk
    FOREIGN KEY (report_user_id, report_id)
    REFERENCES public.user_feedback_reports (user_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_feedback_messages_report_created
  ON public.feedback_messages (report_id, created_at ASC);

ALTER TABLE public.feedback_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.feedback_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.feedback_messages TO service_role;

-- ----------------------------------------------------------------------------
-- 4. Weekly Muhasabah Reflections
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.weekly_reflections (
  user_id             UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  week_start_date     DATE NOT NULL,
  reflection_text     TEXT NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(reflection_text) <= 2000),
  next_week_intention TEXT NOT NULL DEFAULT '' CHECK (pg_catalog.char_length(next_week_intention) <= 500),
  version             INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

  PRIMARY KEY (user_id, week_start_date)
);

CREATE INDEX IF NOT EXISTS idx_weekly_reflections_user_week_desc
  ON public.weekly_reflections (user_id, week_start_date DESC);

ALTER TABLE public.weekly_reflections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.weekly_reflections FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.weekly_reflections TO service_role;

-- ----------------------------------------------------------------------------
-- 5. Extend reset_workspace_atomic to Clear weekly_reflections
-- ----------------------------------------------------------------------------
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
  v_weekly_reflections  INTEGER := 0;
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

  DELETE FROM public.weekly_reflections  WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_weekly_reflections = ROW_COUNT;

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
    'weekly_reflections', v_weekly_reflections,
    'workspace_epoch', v_new_epoch
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reset_workspace_atomic(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_workspace_atomic(UUID) TO service_role;

-- ----------------------------------------------------------------------------
-- 6. Atomic Feedback Message & Read RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.append_feedback_message_atomic(
  p_report_id      UUID,
  p_sender_role    TEXT,
  p_sender_user_id UUID,
  p_body           TEXT,
  p_new_status     TEXT    DEFAULT NULL,
  p_max_messages   INTEGER DEFAULT 20
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_report        RECORD;
  v_msg_count     INTEGER;
  v_msg_id        UUID;
  v_next_status   TEXT;
  v_user_unread   INTEGER;
  v_owner_unread  INTEGER;
  v_now           TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_sender_role NOT IN ('user', 'owner') THEN
    RAISE EXCEPTION 'INVALID_SENDER_ROLE' USING ERRCODE = 'P0400';
  END IF;

  IF p_sender_role = 'user' AND p_new_status IS NOT NULL THEN
    RAISE EXCEPTION 'USER_CANNOT_CHANGE_STATUS' USING ERRCODE = 'P0403';
  END IF;

  IF p_new_status IS NOT NULL
     AND p_new_status NOT IN ('new', 'in_progress', 'awaiting_user', 'resolved', 'closed') THEN
    RAISE EXCEPTION 'INVALID_STATUS' USING ERRCODE = 'P0400';
  END IF;

  SELECT id, user_id, status, user_unread_count, owner_unread_count
    INTO v_report
    FROM public.user_feedback_reports
   WHERE id = p_report_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPORT_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF p_sender_role = 'user' THEN
    IF v_report.user_id <> p_sender_user_id THEN
      RAISE EXCEPTION 'FORBIDDEN_REPORT' USING ERRCODE = 'P0403';
    END IF;
    IF v_report.status = 'closed' THEN
      RAISE EXCEPTION 'REPORT_CLOSED' USING ERRCODE = 'P0409';
    END IF;
  END IF;

  IF p_body IS NOT NULL AND pg_catalog.char_length(pg_catalog.btrim(p_body)) > 0 THEN
    SELECT COUNT(*)::INTEGER
      INTO v_msg_count
      FROM public.feedback_messages
     WHERE report_id = p_report_id;

    IF v_msg_count >= GREATEST(1, COALESCE(p_max_messages, 20)) THEN
      RAISE EXCEPTION 'MAX_MESSAGES_REACHED' USING ERRCODE = 'P0422';
    END IF;

    INSERT INTO public.feedback_messages (
      report_user_id,
      report_id,
      sender_role,
      sender_user_id,
      body,
      created_at
    )
    VALUES (
      v_report.user_id,
      p_report_id,
      p_sender_role,
      p_sender_user_id,
      pg_catalog.btrim(p_body),
      v_now
    )
    RETURNING id INTO v_msg_id;
  END IF;

  v_next_status := COALESCE(p_new_status, v_report.status);
  IF p_sender_role = 'user' AND v_report.status = 'awaiting_user' THEN
    v_next_status := 'in_progress';
  END IF;

  IF p_sender_role = 'owner' THEN
    v_user_unread := v_report.user_unread_count + 1;
    v_owner_unread := 0;
  ELSE
    v_user_unread := v_report.user_unread_count;
    v_owner_unread := v_report.owner_unread_count + 1;
  END IF;

  UPDATE public.user_feedback_reports
     SET status             = v_next_status,
         user_unread_count  = v_user_unread,
         owner_unread_count = v_owner_unread,
         updated_at         = v_now
   WHERE id = p_report_id;

  RETURN pg_catalog.jsonb_build_object(
    'message_id', v_msg_id,
    'status', v_next_status,
    'user_unread_count', v_user_unread,
    'owner_unread_count', v_owner_unread,
    'report_owner_id', v_report.user_id,
    'created_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.append_feedback_message_atomic(UUID, TEXT, UUID, TEXT, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_feedback_message_atomic(UUID, TEXT, UUID, TEXT, TEXT, INTEGER)
  TO service_role;

CREATE OR REPLACE FUNCTION public.mark_feedback_read_atomic(
  p_report_id   UUID,
  p_reader_role TEXT,
  p_user_id     UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_report    RECORD;
  v_remaining INTEGER := 0;
BEGIN
  IF p_reader_role NOT IN ('user', 'owner') THEN
    RAISE EXCEPTION 'INVALID_READER_ROLE' USING ERRCODE = 'P0400';
  END IF;

  SELECT id, user_id
    INTO v_report
    FROM public.user_feedback_reports
   WHERE id = p_report_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'REPORT_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF p_reader_role = 'user' THEN
    IF v_report.user_id <> p_user_id THEN
      RAISE EXCEPTION 'FORBIDDEN_REPORT' USING ERRCODE = 'P0403';
    END IF;
    UPDATE public.user_feedback_reports
       SET user_unread_count = 0
     WHERE id = p_report_id;

    SELECT COALESCE(SUM(user_unread_count), 0)::INTEGER
      INTO v_remaining
      FROM public.user_feedback_reports
     WHERE user_id = p_user_id
       AND user_unread_count > 0;
  ELSE
    UPDATE public.user_feedback_reports
       SET owner_unread_count = 0
     WHERE id = p_report_id;

    SELECT COALESCE(SUM(owner_unread_count), 0)::INTEGER
      INTO v_remaining
      FROM public.user_feedback_reports
     WHERE owner_unread_count > 0;
  END IF;

  RETURN v_remaining;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_feedback_read_atomic(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_feedback_read_atomic(UUID, TEXT, UUID)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 7. Epoch & Version Safe Weekly Reflection Upsert + Chunked Import RPCs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_weekly_reflection_atomic(
  p_user_id                  UUID,
  p_expected_workspace_epoch INTEGER,
  p_week_start_date          DATE,
  p_expected_version         INTEGER,
  p_reflection_text          TEXT,
  p_next_week_intention      TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_epoch    INTEGER;
  v_existing RECORD;
  v_next_ver INTEGER;
  v_now      TIMESTAMPTZ := pg_catalog.now();
  v_refl     TEXT := COALESCE(p_reflection_text, '');
  v_intent   TEXT := COALESCE(p_next_week_intention, '');
BEGIN
  SELECT workspace_epoch
    INTO v_epoch
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'APP_SETTINGS_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  IF p_expected_workspace_epoch IS NOT NULL AND v_epoch <> p_expected_workspace_epoch THEN
    RAISE EXCEPTION 'WORKSPACE_EPOCH_MISMATCH' USING ERRCODE = 'P0409';
  END IF;

  SELECT version, created_at
    INTO v_existing
    FROM public.weekly_reflections
   WHERE user_id = p_user_id
     AND week_start_date = p_week_start_date
   FOR UPDATE;

  IF FOUND THEN
    IF p_expected_version IS NOT NULL AND v_existing.version <> p_expected_version THEN
      RAISE EXCEPTION 'REFLECTION_VERSION_CONFLICT' USING ERRCODE = 'P0409';
    END IF;
    v_next_ver := v_existing.version + 1;
    UPDATE public.weekly_reflections
       SET reflection_text     = v_refl,
           next_week_intention = v_intent,
           version             = v_next_ver,
           updated_at          = v_now
     WHERE user_id = p_user_id
       AND week_start_date = p_week_start_date;
  ELSE
    IF p_expected_version IS NOT NULL AND p_expected_version > 0 THEN
      RAISE EXCEPTION 'REFLECTION_VERSION_CONFLICT' USING ERRCODE = 'P0409';
    END IF;
    v_next_ver := 1;
    BEGIN
      INSERT INTO public.weekly_reflections (
        user_id,
        week_start_date,
        reflection_text,
        next_week_intention,
        version,
        created_at,
        updated_at
      )
      VALUES (
        p_user_id,
        p_week_start_date,
        v_refl,
        v_intent,
        v_next_ver,
        v_now,
        v_now
      );
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'REFLECTION_VERSION_CONFLICT' USING ERRCODE = 'P0409';
    END;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'week_start_date', p_week_start_date,
    'reflection_text', v_refl,
    'next_week_intention', v_intent,
    'version', v_next_ver,
    'updated_at', v_now,
    'workspace_epoch', v_epoch
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_weekly_reflection_atomic(UUID, INTEGER, DATE, INTEGER, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_weekly_reflection_atomic(UUID, INTEGER, DATE, INTEGER, TEXT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.import_weekly_reflections_chunk_atomic(
  p_user_id          UUID,
  p_replace_existing BOOLEAN DEFAULT FALSE,
  p_reflections      JSONB   DEFAULT '[]'::jsonb
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item  JSONB;
  v_count INTEGER := 0;
  v_now   TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF p_reflections IS NULL OR pg_catalog.jsonb_typeof(p_reflections) <> 'array' THEN
    RAISE EXCEPTION 'p_reflections must be a JSON array';
  END IF;
  IF pg_catalog.jsonb_array_length(p_reflections) > 50 THEN
    RAISE EXCEPTION 'Too many weekly_reflections in chunk (max 50)';
  END IF;

  PERFORM 1
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant app_settings row not found' USING ERRCODE = '23503';
  END IF;

  IF COALESCE(p_replace_existing, FALSE) THEN
    DELETE FROM public.weekly_reflections WHERE user_id = p_user_id;
  END IF;

  FOR v_item IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(p_reflections) AS elem
  LOOP
    INSERT INTO public.weekly_reflections (
      user_id,
      week_start_date,
      reflection_text,
      next_week_intention,
      version,
      created_at,
      updated_at
    )
    VALUES (
      p_user_id,
      (v_item->>'week_start_date')::DATE,
      COALESCE(v_item->>'reflection_text', ''),
      COALESCE(v_item->>'next_week_intention', ''),
      GREATEST(1, COALESCE((v_item->>'version')::INTEGER, 1)),
      COALESCE((v_item->>'created_at')::TIMESTAMPTZ, v_now),
      COALESCE((v_item->>'updated_at')::TIMESTAMPTZ, v_now)
    )
    ON CONFLICT (user_id, week_start_date) DO UPDATE
      SET reflection_text     = EXCLUDED.reflection_text,
          next_week_intention = EXCLUDED.next_week_intention,
          version             = GREATEST(public.weekly_reflections.version + 1, EXCLUDED.version),
          updated_at          = EXCLUDED.updated_at;
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.import_weekly_reflections_chunk_atomic(UUID, BOOLEAN, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_weekly_reflections_chunk_atomic(UUID, BOOLEAN, JSONB)
  TO service_role;

-- ----------------------------------------------------------------------------
-- 8. Bulletproof Atomic AI Smart Import RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_import_workspace_atomic(
  p_user_id                  UUID,
  p_expected_workspace_epoch INTEGER,
  p_client_request_id        UUID,
  p_mode                     TEXT,
  p_overwrite_conflicts      BOOLEAN,
  p_today_iso                DATE,
  p_periods                  JSONB,
  p_actions                  JSONB,
  p_logs                     JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_cur_epoch         INTEGER;
  v_new_epoch         INTEGER;
  v_now               TIMESTAMPTZ := pg_catalog.now();
  v_period_map        JSONB := '{}'::jsonb;
  v_action_map        JSONB := '{}'::jsonb;
  v_action_pct_map    JSONB := '{}'::jsonb;
  v_p                 JSONB;
  v_a                 JSONB;
  v_l                 JSONB;
  v_period_id         UUID;
  v_action_id         UUID;
  v_matched_id        UUID;
  v_expected_title    TEXT;
  v_target_ver_id     UUID;
  v_earliest_date     DATE;
  v_period_start      DATE;
  v_action_start      DATE;
  v_existing_period   RECORD;
  v_existing_action   RECORD;
  v_earliest_tv       RECORD;
  v_active_periods    INTEGER;
  v_active_actions    INTEGER;
  v_created_periods   INTEGER := 0;
  v_matched_periods   INTEGER := 0;
  v_created_actions   INTEGER := 0;
  v_matched_actions   INTEGER := 0;
  v_inserted_logs     INTEGER := 0;
  v_updated_logs      INTEGER := 0;
  v_skipped_logs      INTEGER := 0;
  v_max_sort_period   SMALLINT := 0;
  v_max_sort_action   SMALLINT := 0;
  v_disabled_days     SMALLINT[];
  v_log_status        TEXT;
  v_log_percent       SMALLINT;
  v_log_date          DATE;
  v_log_note          TEXT;
  v_qadaa_resolved    TIMESTAMPTZ;
  v_supports_pct      BOOLEAN;
  v_existing_log      RECORD;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = 'P0400';
  END IF;
  IF p_mode NOT IN ('merge', 'replace_archive') THEN
    RAISE EXCEPTION 'INVALID_IMPORT_MODE' USING ERRCODE = 'P0400';
  END IF;
  IF pg_catalog.jsonb_typeof(p_periods) <> 'array'
     OR pg_catalog.jsonb_typeof(p_actions) <> 'array'
     OR pg_catalog.jsonb_typeof(p_logs) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_IMPORT_PAYLOAD' USING ERRCODE = 'P0400';
  END IF;
  IF pg_catalog.jsonb_array_length(p_periods) > 20
     OR pg_catalog.jsonb_array_length(p_actions) > 150
     OR pg_catalog.jsonb_array_length(p_logs) > 3000 THEN
    RAISE EXCEPTION 'IMPORT_LIMIT_EXCEEDED' USING ERRCODE = 'P0422';
  END IF;

  -- 1. Lock app_settings FOR UPDATE (assert FOUND)
  SELECT workspace_epoch
    INTO v_cur_epoch
    FROM public.app_settings
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'APP_SETTINGS_NOT_FOUND' USING ERRCODE = 'P0404';
  END IF;

  -- 2. Idempotent request recovery via applied_mutations
  IF p_client_request_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1
        FROM public.applied_mutations
       WHERE mutation_id = p_client_request_id
         AND user_id = p_user_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'already_applied', true,
        'workspace_epoch', v_cur_epoch,
        'created_periods', 0,
        'matched_periods', 0,
        'created_actions', 0,
        'matched_actions', 0,
        'inserted_logs', 0,
        'updated_logs', 0,
        'skipped_logs', 0
      );
    END IF;
  END IF;

  IF p_expected_workspace_epoch IS NOT NULL AND v_cur_epoch <> p_expected_workspace_epoch THEN
    RAISE EXCEPTION 'WORKSPACE_EPOCH_MISMATCH' USING ERRCODE = 'P0409';
  END IF;

  -- 3. Validate log date bounds (2020-01-01 .. p_today_iso)
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_logs) AS elem
     WHERE (elem->>'log_date')::DATE < DATE '2020-01-01'
        OR (elem->>'log_date')::DATE > p_today_iso
  ) THEN
    RAISE EXCEPTION 'INVALID_LOG_DATE_RANGE' USING ERRCODE = 'P0422';
  END IF;

  -- 4. Mode handling & overlapping-history guard
  IF p_mode = 'replace_archive' THEN
    IF pg_catalog.jsonb_array_length(p_logs) > 0 AND EXISTS (
      SELECT 1 FROM public.periods WHERE user_id = p_user_id AND archived_at IS NULL
    ) THEN
      RAISE EXCEPTION 'REPLACE_ARCHIVE_WITH_LOGS_CONFLICT' USING ERRCODE = 'P0409';
    END IF;

    UPDATE public.actions
       SET archived_at = GREATEST(active_from, p_today_iso),
           updated_at  = v_now
     WHERE user_id = p_user_id
       AND archived_at IS NULL;

    UPDATE public.periods
       SET archived_at = GREATEST(active_from, p_today_iso),
           updated_at  = v_now
     WHERE user_id = p_user_id
       AND archived_at IS NULL;
  END IF;

  SELECT COALESCE(MAX(sort_order), -1)::SMALLINT
    INTO v_max_sort_period
    FROM public.periods
   WHERE user_id = p_user_id
     AND archived_at IS NULL;

  -- 5. Periods
  FOR v_p IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(p_periods) AS elem
  LOOP
    SELECT MIN((l->>'log_date')::DATE)
      INTO v_earliest_date
      FROM pg_catalog.jsonb_array_elements(p_logs) AS l
      JOIN pg_catalog.jsonb_array_elements(p_actions) AS a
        ON a->>'client_key' = l->>'action_key'
     WHERE a->>'period_key' = v_p->>'client_key';

    v_period_start := LEAST(p_today_iso, COALESCE(v_earliest_date, p_today_iso));
    v_matched_id := NULLIF(v_p->>'matched_id', '')::UUID;
    v_expected_title := NULLIF(v_p->>'expected_title', '');

    IF p_mode = 'merge' AND v_matched_id IS NOT NULL THEN
      SELECT id, title, active_from, archived_at
        INTO v_existing_period
        FROM public.periods
       WHERE id = v_matched_id
         AND user_id = p_user_id
         AND archived_at IS NULL
       FOR UPDATE;

      IF NOT FOUND OR (v_expected_title IS NOT NULL AND v_existing_period.title <> v_expected_title) THEN
        RAISE EXCEPTION 'STALE_PERIOD_MATCH' USING ERRCODE = 'P0409';
      END IF;

      IF v_period_start < v_existing_period.active_from THEN
        UPDATE public.periods
           SET active_from = v_period_start,
               updated_at  = v_now
         WHERE id = v_matched_id;
      END IF;

      v_period_id := v_matched_id;
      v_matched_periods := v_matched_periods + 1;
    ELSE
      v_max_sort_period := v_max_sort_period + 1;
      INSERT INTO public.periods (
        user_id,
        title,
        side,
        sort_order,
        start_anchor,
        start_offset_min,
        start_fixed_hhmm,
        end_anchor,
        end_offset_min,
        end_fixed_hhmm,
        ntfy_enabled,
        ntfy_mode,
        ntfy_offset_min,
        active_from,
        created_at,
        updated_at
      )
      VALUES (
        p_user_id,
        pg_catalog.btrim(v_p->>'title'),
        v_p->>'side',
        v_max_sort_period,
        NULLIF(v_p->>'start_anchor', ''),
        COALESCE((v_p->>'start_offset_min')::SMALLINT, 0),
        NULLIF(v_p->>'start_fixed_hhmm', ''),
        NULLIF(v_p->>'end_anchor', ''),
        COALESCE((v_p->>'end_offset_min')::SMALLINT, 0),
        NULLIF(v_p->>'end_fixed_hhmm', ''),
        FALSE,
        NULL,
        25,
        v_period_start,
        v_now,
        v_now
      )
      RETURNING id INTO v_period_id;

      v_created_periods := v_created_periods + 1;
    END IF;

    v_period_map := v_period_map || pg_catalog.jsonb_build_object(v_p->>'client_key', v_period_id::TEXT);
  END LOOP;

  -- 6. Actions + Initial Target Versions
  FOR v_a IN
    SELECT elem FROM pg_catalog.jsonb_array_elements(p_actions) AS elem
  LOOP
    v_period_id := NULLIF(v_period_map->>(v_a->>'period_key'), '')::UUID;
    IF v_period_id IS NULL THEN
      RAISE EXCEPTION 'MISSING_ACTION_PERIOD_REF' USING ERRCODE = 'P0400';
    END IF;

    SELECT MIN((l->>'log_date')::DATE)
      INTO v_earliest_date
      FROM pg_catalog.jsonb_array_elements(p_logs) AS l
     WHERE l->>'action_key' = v_a->>'client_key';

    v_action_start := LEAST(p_today_iso, COALESCE(v_earliest_date, p_today_iso));
    v_supports_pct := COALESCE((v_a->>'supports_percentage')::BOOLEAN, FALSE);
    v_matched_id := NULLIF(v_a->>'matched_id', '')::UUID;
    v_expected_title := NULLIF(v_a->>'expected_title', '');

    -- Guard against backdating into an archived action's historical interval (prevents 2-step overlap)
    IF v_earliest_date IS NOT NULL AND EXISTS (
      SELECT 1
        FROM public.actions arch
       WHERE arch.user_id = p_user_id
         AND arch.archived_at IS NOT NULL
         AND arch.active_from <= p_today_iso
         AND arch.archived_at >= v_earliest_date
         AND lower(pg_catalog.btrim(arch.title)) = lower(pg_catalog.btrim(v_a->>'title'))
    ) THEN
      RAISE EXCEPTION 'ARCHIVED_HISTORY_OVERLAP: %', v_a->>'title' USING ERRCODE = 'P0409';
    END IF;

    IF p_mode = 'merge' AND v_matched_id IS NOT NULL THEN
      SELECT id, period_id, title, supports_percentage, active_from, archived_at
        INTO v_existing_action
        FROM public.actions
       WHERE id = v_matched_id
         AND user_id = p_user_id
         AND archived_at IS NULL
       FOR UPDATE;

      IF NOT FOUND
         OR v_existing_action.period_id <> v_period_id
         OR (v_expected_title IS NOT NULL AND v_existing_action.title <> v_expected_title) THEN
        RAISE EXCEPTION 'STALE_ACTION_MATCH' USING ERRCODE = 'P0409';
      END IF;

      IF v_existing_action.supports_percentage <> v_supports_pct THEN
        RAISE EXCEPTION 'MEASUREMENT_TYPE_CONFLICT: %', v_existing_action.title USING ERRCODE = 'P0409';
      END IF;

      IF v_action_start < v_existing_action.active_from THEN
        UPDATE public.actions
           SET active_from = v_action_start,
               updated_at  = v_now
         WHERE id = v_matched_id;

        SELECT id, effective_from
          INTO v_earliest_tv
          FROM public.target_versions
         WHERE user_id = p_user_id
           AND action_id = v_matched_id
         ORDER BY effective_from ASC
         LIMIT 1
         FOR UPDATE;

        IF FOUND AND v_action_start < v_earliest_tv.effective_from THEN
          UPDATE public.target_versions
             SET effective_from = v_action_start
           WHERE id = v_earliest_tv.id;
        END IF;
      END IF;

      v_action_id := v_matched_id;
      v_matched_actions := v_matched_actions + 1;
    ELSE
      SELECT COALESCE(MAX(sort_order), -1)::SMALLINT + 1
        INTO v_max_sort_action
        FROM public.actions
       WHERE user_id = p_user_id
         AND period_id = v_period_id
         AND archived_at IS NULL;

      SELECT COALESCE(ARRAY_AGG(d::SMALLINT), '{}'::SMALLINT[])
        INTO v_disabled_days
        FROM pg_catalog.jsonb_array_elements_text(COALESCE(v_a->'default_disabled_days', '[]'::jsonb)) AS d;

      INSERT INTO public.actions (
        user_id,
        period_id,
        title,
        sort_order,
        is_mosque_action,
        is_qadaa_eligible,
        supports_percentage,
        include_in_normal_day_preset,
        analytics_role,
        default_disabled_days,
        active_from,
        created_at,
        updated_at
      )
      VALUES (
        p_user_id,
        v_period_id,
        pg_catalog.btrim(v_a->>'title'),
        v_max_sort_action,
        COALESCE((v_a->>'is_mosque_action')::BOOLEAN, FALSE),
        COALESCE((v_a->>'is_qadaa_eligible')::BOOLEAN, FALSE),
        v_supports_pct,
        FALSE,
        COALESCE(NULLIF(v_a->>'analytics_role', ''), 'standard'),
        v_disabled_days,
        v_action_start,
        v_now,
        v_now
      )
      RETURNING id INTO v_action_id;

      IF NULLIF(pg_catalog.btrim(COALESCE(v_a->>'target_label', '')), '') IS NOT NULL THEN
        INSERT INTO public.target_versions (
          user_id,
          action_id,
          effective_from,
          target_label,
          target_value,
          target_unit,
          direction,
          created_at
        )
        VALUES (
          p_user_id,
          v_action_id,
          v_action_start,
          pg_catalog.btrim(v_a->>'target_label'),
          NULLIF(v_a->>'target_value', '')::NUMERIC,
          NULLIF(pg_catalog.btrim(COALESCE(v_a->>'target_unit', '')), ''),
          'level_up',
          v_now
        );
      END IF;

      v_created_actions := v_created_actions + 1;
    END IF;

    v_action_map := v_action_map || pg_catalog.jsonb_build_object(v_a->>'client_key', v_action_id::TEXT);
    v_action_pct_map := v_action_pct_map || pg_catalog.jsonb_build_object(v_a->>'client_key', v_supports_pct);
  END LOOP;

  -- 7. Post-Insert Active Cap Check (rolls back entire transaction if exceeded)
  SELECT COUNT(*)::INTEGER
    INTO v_active_periods
    FROM public.periods
   WHERE user_id = p_user_id
     AND archived_at IS NULL;

  SELECT COUNT(*)::INTEGER
    INTO v_active_actions
    FROM public.actions
   WHERE user_id = p_user_id
     AND archived_at IS NULL;

  IF v_active_periods > 40 OR v_active_actions > 250 THEN
    RAISE EXCEPTION 'ACTIVE_WORKSPACE_CAP_EXCEEDED' USING ERRCODE = 'P0422';
  END IF;

  -- 8. Deduplicated Logs Upsert (ON CONFLICT (action_id, log_date))
  FOR v_l IN
    SELECT DISTINCT ON ((elem->>'action_key'), (elem->>'log_date'))
           elem
      FROM pg_catalog.jsonb_array_elements(p_logs) WITH ORDINALITY AS t(elem, ord)
     ORDER BY (elem->>'action_key') ASC, (elem->>'log_date') ASC, ord DESC
  LOOP
    v_action_id := NULLIF(v_action_map->>(v_l->>'action_key'), '')::UUID;
    IF v_action_id IS NULL THEN
      v_skipped_logs := v_skipped_logs + 1;
      CONTINUE;
    END IF;

    v_log_date := (v_l->>'log_date')::DATE;
    v_log_status := v_l->>'status';
    v_log_percent := NULLIF(v_l->>'percent_value', '')::SMALLINT;
    v_log_note := NULLIF(pg_catalog.btrim(COALESCE(v_l->>'note', '')), '');
    v_supports_pct := COALESCE((v_action_pct_map->>(v_l->>'action_key'))::BOOLEAN, FALSE);

    IF v_log_status = 'PERCENT' THEN
      IF NOT v_supports_pct OR v_log_percent IS NULL OR v_log_percent < 1 OR v_log_percent > 99 THEN
        RAISE EXCEPTION 'INVALID_PERCENT_LOG' USING ERRCODE = 'P0422';
      END IF;
    ELSE
      v_log_percent := NULL;
    END IF;

    v_qadaa_resolved := CASE WHEN v_log_status = 'QADAA_DONE' THEN v_now ELSE NULL END;

    SELECT id
      INTO v_target_ver_id
      FROM public.target_versions
     WHERE user_id = p_user_id
       AND action_id = v_action_id
       AND effective_from <= v_log_date
     ORDER BY effective_from DESC
     LIMIT 1;

    SELECT status, availability_override, note
      INTO v_existing_log
      FROM public.daily_logs
     WHERE action_id = v_action_id
       AND log_date = v_log_date
     FOR UPDATE;

    IF NOT FOUND THEN
      INSERT INTO public.daily_logs (
        user_id,
        action_id,
        log_date,
        availability_override,
        status,
        percent_value,
        qadaa_resolved_at,
        target_version_id,
        note,
        note_updated_at,
        row_version,
        client_updated_at,
        created_at,
        updated_at
      )
      VALUES (
        p_user_id,
        v_action_id,
        v_log_date,
        NULL,
        v_log_status,
        v_log_percent,
        v_qadaa_resolved,
        v_target_ver_id,
        v_log_note,
        CASE WHEN v_log_note IS NOT NULL THEN v_now ELSE NULL END,
        1,
        v_now,
        v_now,
        v_now
      );
      v_inserted_logs := v_inserted_logs + 1;
    ELSIF COALESCE(p_overwrite_conflicts, FALSE)
       OR (v_existing_log.status IS NULL AND v_existing_log.availability_override IS NULL AND v_existing_log.note IS NULL) THEN
      UPDATE public.daily_logs
         SET availability_override = NULL,
             status                = v_log_status,
             percent_value         = v_log_percent,
             qadaa_resolved_at     = v_qadaa_resolved,
             target_version_id     = COALESCE(v_target_ver_id, target_version_id),
             note                  = COALESCE(v_log_note, note),
             note_updated_at       = CASE WHEN v_log_note IS NOT NULL THEN v_now ELSE note_updated_at END,
             row_version           = row_version + 1,
             client_updated_at     = v_now,
             updated_at            = v_now
       WHERE action_id = v_action_id
         AND log_date = v_log_date;
      v_updated_logs := v_updated_logs + 1;
    ELSE
      v_skipped_logs := v_skipped_logs + 1;
    END IF;
  END LOOP;

  -- 9. Record idempotency key & increment workspace_epoch
  IF p_client_request_id IS NOT NULL THEN
    INSERT INTO public.applied_mutations (mutation_id, user_id, applied_at)
    VALUES (p_client_request_id, p_user_id, v_now)
    ON CONFLICT (mutation_id) DO NOTHING;
  END IF;

  UPDATE public.app_settings
     SET onboarding_completed = TRUE,
         workspace_epoch      = workspace_epoch + 1,
         updated_at           = v_now
   WHERE user_id = p_user_id
   RETURNING workspace_epoch INTO v_new_epoch;

  RETURN pg_catalog.jsonb_build_object(
    'already_applied', false,
    'workspace_epoch', v_new_epoch,
    'created_periods', v_created_periods,
    'matched_periods', v_matched_periods,
    'created_actions', v_created_actions,
    'matched_actions', v_matched_actions,
    'inserted_logs', v_inserted_logs,
    'updated_logs', v_updated_logs,
    'skipped_logs', v_skipped_logs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.ai_import_workspace_atomic(UUID, INTEGER, UUID, TEXT, BOOLEAN, DATE, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_import_workspace_atomic(UUID, INTEGER, UUID, TEXT, BOOLEAN, DATE, JSONB, JSONB, JSONB)
  TO service_role;
