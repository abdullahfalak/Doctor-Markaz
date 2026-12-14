-- Migration: add_live_availability_queue_controls
-- Non-destructive, additive, idempotent migration for Task 5B Live Availability & Queue Controls.
-- Preserves all existing doctors, users, patients, appointments, reviews, and queue records.

BEGIN;

ALTER TABLE public.doctors
  ADD COLUMN IF NOT EXISTS accepting_appointments BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS avg_consultation_minutes SMALLINT NOT NULL DEFAULT 15;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.doctors'::regclass
      AND conname = 'doctors_avg_consultation_minutes_check'
  ) THEN
    ALTER TABLE public.doctors
      ADD CONSTRAINT doctors_avg_consultation_minutes_check
      CHECK (avg_consultation_minutes BETWEEN 5 AND 120);
  END IF;
END $$;

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_live_availability_queue_controls',
  '{
    "tables_altered": ["doctors"],
    "doctors_columns_added": ["accepting_appointments", "avg_consultation_minutes"],
    "constraints_created": ["doctors_avg_consultation_minutes_check"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
