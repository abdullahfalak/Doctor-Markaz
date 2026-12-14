-- Migration: add_phase4_verification_trust_enhancements
-- Safe, additive, and idempotent for Phase 4 Doctor Verification & Trust System.
-- Preserves all existing doctors, verification histories, documents, users, and appointments.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  migration_name VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
  execution_summary JSONB
);

ALTER TABLE public.doctors
  ADD COLUMN IF NOT EXISTS requested_documents JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS verification_feedback TEXT;

ALTER TABLE public.doctors
  DROP CONSTRAINT IF EXISTS doctors_verification_status_check;

ALTER TABLE public.doctors
  ADD CONSTRAINT doctors_verification_status_check
  CHECK (
    verification_status IN (
      'not_submitted',
      'pending',
      'under_review',
      'approved',
      'rejected',
      'resubmission_required',
      'suspended'
    )
  );

CREATE INDEX IF NOT EXISTS idx_doctors_verif_status_submitted
  ON public.doctors (verification_status, verification_submitted_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_verification_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'doctor_verification_audit_logs is immutable and existing entries cannot be modified';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_verif_audit_update ON public.doctor_verification_audit_logs;

CREATE TRIGGER trg_prevent_verif_audit_update
  BEFORE UPDATE ON public.doctor_verification_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_verification_audit_log_mutation();

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_phase4_verification_trust_enhancements',
  '{
    "tables_altered": ["doctors", "doctor_verification_audit_logs"],
    "doctors_columns_added": ["requested_documents", "verification_feedback"],
    "constraints_updated": ["doctors_verification_status_check"],
    "indexes_created": ["idx_doctors_verif_status_submitted"],
    "triggers_created": ["trg_prevent_verif_audit_update"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
