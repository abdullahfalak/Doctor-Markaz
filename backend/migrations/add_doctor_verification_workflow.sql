-- Migration: add_doctor_verification_workflow
-- Non-destructive, additive, idempotent migration for Phase 1B Doctor Self-Registration & PMDC Verification.
-- Preserves all existing doctors, users, patients, appointments, reviews, and notifications.

BEGIN;

-- 1. Extend public.doctors with PMDC registration, expiry, and verification lifecycle columns
ALTER TABLE public.doctors
  ADD COLUMN IF NOT EXISTS pmdc_number VARCHAR(32),
  ADD COLUMN IF NOT EXISTS pmdc_issue_date DATE,
  ADD COLUMN IF NOT EXISTS pmdc_expiry_date DATE,
  ADD COLUMN IF NOT EXISTS verification_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS verification_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS correction_notes TEXT,
  ADD COLUMN IF NOT EXISTS last_reviewed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.doctors'::regclass
      AND conname = 'doctors_verification_status_check'
  ) THEN
    ALTER TABLE public.doctors
      ADD CONSTRAINT doctors_verification_status_check
      CHECK (verification_status IN ('pending', 'under_review', 'approved', 'rejected', 'suspended'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.doctors'::regclass
      AND conname = 'doctors_user_id_unique'
  ) THEN
    ALTER TABLE public.doctors
      ADD CONSTRAINT doctors_user_id_unique UNIQUE (user_id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_doctors_pmdc_number_unique
  ON public.doctors (UPPER(BTRIM(pmdc_number)))
  WHERE pmdc_number IS NOT NULL AND BTRIM(pmdc_number) <> '';

-- Backfill existing doctors safely without altering already-reviewed rows
UPDATE public.doctors
SET
  verification_status = CASE WHEN is_verified = TRUE THEN 'approved' ELSE 'pending' END,
  verified_at = CASE WHEN is_verified = TRUE THEN COALESCE(verified_at, created_at, CURRENT_TIMESTAMP) ELSE verified_at END,
  verification_submitted_at = COALESCE(verification_submitted_at, created_at, CURRENT_TIMESTAMP)
WHERE verification_status = 'pending'
  AND (is_verified = TRUE OR verification_submitted_at IS NULL);

-- 2. Private metadata table for doctor verification certificates & supporting documents
CREATE TABLE IF NOT EXISTS public.doctor_verification_documents (
  id SERIAL PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES public.doctors(id) ON DELETE CASCADE,
  document_type VARCHAR(32) NOT NULL CHECK (
    document_type IN (
      'pmdc_certificate',
      'medical_degree',
      'specialty_certificate',
      'cnic_front',
      'cnic_back',
      'clinic_license',
      'other'
    )
  ),
  storage_provider VARCHAR(24) NOT NULL CHECK (storage_provider IN ('local_private', 'cloudinary_auth')),
  storage_key TEXT NOT NULL,
  resource_type VARCHAR(16) NOT NULL DEFAULT 'image' CHECK (resource_type IN ('image', 'raw')),
  mime_type VARCHAR(100) NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  file_size_bytes INTEGER NOT NULL CHECK (file_size_bytes > 0),
  uploaded_by INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  review_status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'accepted', 'rejected')),
  reviewer_note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_doc_verif_docs_doctor_active
  ON public.doctor_verification_documents (doctor_id, is_active, created_at DESC);

-- 3. Append-only audit log table for verification & expiry lifecycle events
CREATE TABLE IF NOT EXISTS public.doctor_verification_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES public.doctors(id) ON DELETE CASCADE,
  actor_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  actor_role VARCHAR(24) NOT NULL,
  action VARCHAR(40) NOT NULL,
  previous_status VARCHAR(24),
  new_status VARCHAR(24) NOT NULL,
  reason TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_doc_verif_audit_doctor_created
  ON public.doctor_verification_audit_logs (doctor_id, created_at DESC);

-- Record migration idempotently
INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_doctor_verification_workflow',
  '{
    "tables_altered": ["doctors"],
    "tables_created": ["doctor_verification_documents", "doctor_verification_audit_logs"],
    "doctors_columns_added": [
      "pmdc_number",
      "pmdc_issue_date",
      "pmdc_expiry_date",
      "verification_status",
      "verification_submitted_at",
      "verified_at",
      "verified_by",
      "rejection_reason",
      "correction_notes",
      "last_reviewed_at"
    ],
    "constraints_created": ["doctors_verification_status_check", "doctors_user_id_unique"],
    "indexes_created": [
      "idx_doctors_pmdc_number_unique",
      "idx_doc_verif_docs_doctor_active",
      "idx_doc_verif_audit_doctor_created"
    ]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
