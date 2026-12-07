-- Migration: add_video_consultation_columns
-- Non-destructive, additive, idempotent migration for Embedded Video Consultations.
-- Preserves all existing doctors, patients, appointments, reviews, and notifications.

BEGIN;

ALTER TABLE public.doctors
  ADD COLUMN IF NOT EXISTS supports_video BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS consultation_mode VARCHAR(24) NOT NULL DEFAULT 'in_person',
  ADD COLUMN IF NOT EXISTS video_provider VARCHAR(32) NOT NULL DEFAULT 'jitsi_public',
  ADD COLUMN IF NOT EXISTS video_room_name VARCHAR(128),
  ADD COLUMN IF NOT EXISTS video_call_status VARCHAR(24) NOT NULL DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS video_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS video_ended_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_video_room_name
  ON public.appointments (video_room_name)
  WHERE video_room_name IS NOT NULL;

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_video_consultation_columns',
  '{
    "tables": ["doctors", "appointments"],
    "doctors_columns_added": ["supports_video"],
    "appointments_columns_added": [
      "consultation_mode",
      "video_provider",
      "video_room_name",
      "video_call_status",
      "video_started_at",
      "video_ended_at"
    ],
    "indexes_created": ["idx_appointments_video_room_name"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
