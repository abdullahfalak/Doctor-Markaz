-- Migration: add_notification_system_columns
-- Applied to Neon PostgreSQL on 2026-12-02 (non-destructive, additive, idempotent).
-- Extends existing public.notifications table for appointment alerts, reminders, and deduplication.

BEGIN;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS type VARCHAR(64) NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS appointment_id INTEGER REFERENCES public.appointments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS dedup_key VARCHAR(160);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup_key
  ON public.notifications (dedup_key)
  WHERE dedup_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_created
  ON public.notifications (user_id, is_read, created_at DESC);

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_notification_system_columns',
  '{
    "table": "notifications",
    "columns_added": ["type", "appointment_id", "dedup_key"],
    "indexes_created": ["idx_notifications_dedup_key", "idx_notifications_user_unread_created"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
