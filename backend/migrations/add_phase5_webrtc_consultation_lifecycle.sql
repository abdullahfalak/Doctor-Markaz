-- Migration: add_phase5_webrtc_consultation_lifecycle
-- Safe, additive, idempotent migration for Phase 5 Secure WebRTC Video Consultations.
-- Preserves all existing appointments, doctors, patients, and video fields.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  migration_name VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
  execution_summary JSONB
);

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS video_patient_waiting_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS video_doctor_ready_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS video_last_connection_error TEXT;

ALTER TABLE public.appointments
  ALTER COLUMN video_provider SET DEFAULT 'webrtc_p2p';

ALTER TABLE public.appointments
  DROP CONSTRAINT IF EXISTS appointments_video_call_status_check;

ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_video_call_status_check
  CHECK (
    video_call_status IN (
      'not_started',
      'scheduled',
      'waiting',
      'connecting',
      'in_consultation',
      'in_progress',
      'completed',
      'ended',
      'cancelled',
      'connection_failed'
    )
  );

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_phase5_webrtc_consultation_lifecycle',
  '{
    "tables_altered": ["appointments"],
    "appointments_columns_added": [
      "video_patient_waiting_at",
      "video_doctor_ready_at",
      "video_last_connection_error"
    ],
    "constraints_created": ["appointments_video_call_status_check"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
