-- v2.3.1: Add opt-in flag to exclude supports_percentage actions from bulk "تم الفترة بالكامل"
BEGIN;

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS exclude_percentage_from_bulk_done BOOLEAN NOT NULL DEFAULT false;

COMMIT;
