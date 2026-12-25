-- Migration: add_phase7_medical_records_prescriptions_family
-- Non-destructive, additive, idempotent migration for Phase 7:
--   1. Patient Family Profiles (patient_family_members + appointments.family_member_id)
--   2. Patient Medical Records (medical_records)
--   3. Doctor Prescriptions (prescriptions + prescription_items)
--   4. Immutable Clinical Access Audit Logs (medical_access_audit_logs)
--
-- Target baseline: existing initialized Doctor Markaz PostgreSQL schema (Phase 1-6).
-- Preserves all historical records, constraints, and audit histories.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  migration_name VARCHAR(100) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
  execution_summary JSONB
);

-- ============================================================================
-- A. Patient Family Profiles
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.patient_family_members (
  id BIGSERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  full_name VARCHAR(120) NOT NULL,
  relationship VARCHAR(32) NOT NULL,
  date_of_birth DATE,
  gender VARCHAR(20),
  blood_group VARCHAR(8),
  phone VARCHAR(25),
  allergies_summary TEXT,
  chronic_conditions_summary TEXT,
  can_view_records BOOLEAN NOT NULL DEFAULT TRUE,
  can_book_appointments BOOLEAN NOT NULL DEFAULT TRUE,
  consent_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  consent_confirmed_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT patient_family_members_relationship_check CHECK (
    relationship IN ('spouse', 'child', 'parent', 'sibling', 'grandparent', 'guardian', 'other')
  ),
  CONSTRAINT patient_family_members_gender_check CHECK (
    gender IS NULL OR gender IN ('male', 'female', 'other')
  ),
  CONSTRAINT patient_family_members_id_patient_unique UNIQUE (id, patient_id)
);

CREATE INDEX IF NOT EXISTS idx_family_members_patient_active
  ON public.patient_family_members (patient_id, is_active, created_at DESC);

-- ============================================================================
-- B. Extend Appointments for Authorized Family Bookings
-- ============================================================================
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS family_member_id BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND conname = 'appointments_family_member_owner_fkey'
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_family_member_owner_fkey
      FOREIGN KEY (family_member_id, patient_id)
      REFERENCES public.patient_family_members (id, patient_id)
      ON DELETE SET NULL (family_member_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_appointments_family_member_id
  ON public.appointments (family_member_id)
  WHERE family_member_id IS NOT NULL;

-- ============================================================================
-- C. Patient Medical Records
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.medical_records (
  id BIGSERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  family_member_id BIGINT,
  appointment_id INTEGER REFERENCES public.appointments(id) ON DELETE SET NULL,
  uploaded_by_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  record_type VARCHAR(32) NOT NULL,
  title VARCHAR(160) NOT NULL,
  record_date DATE,
  facility_name VARCHAR(160),
  notes TEXT,
  storage_provider VARCHAR(24),
  storage_key TEXT,
  resource_type VARCHAR(16),
  mime_type VARCHAR(100),
  original_filename VARCHAR(255),
  file_size_bytes INTEGER,
  share_with_doctors BOOLEAN NOT NULL DEFAULT TRUE,
  is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT medical_records_record_type_check CHECK (
    record_type IN (
      'lab_report',
      'imaging',
      'discharge_summary',
      'prescription_scan',
      'vaccination',
      'vital_summary',
      'other'
    )
  ),
  CONSTRAINT medical_records_storage_provider_check CHECK (
    storage_provider IS NULL OR storage_provider IN ('local_private', 'cloudinary_auth')
  ),
  CONSTRAINT medical_records_resource_type_check CHECK (
    resource_type IS NULL OR resource_type IN ('image', 'raw')
  ),
  CONSTRAINT medical_records_file_size_check CHECK (
    file_size_bytes IS NULL OR file_size_bytes > 0
  ),
  CONSTRAINT medical_records_file_metadata_consistency_check CHECK (
    (
      storage_provider IS NULL
      AND storage_key IS NULL
      AND resource_type IS NULL
      AND mime_type IS NULL
      AND file_size_bytes IS NULL
    )
    OR (
      storage_provider IS NOT NULL
      AND storage_key IS NOT NULL
      AND resource_type IS NOT NULL
      AND mime_type IS NOT NULL
      AND file_size_bytes IS NOT NULL
    )
  ),
  CONSTRAINT medical_records_family_member_owner_fkey
    FOREIGN KEY (family_member_id, patient_id)
    REFERENCES public.patient_family_members (id, patient_id)
    ON DELETE SET NULL (family_member_id)
);

CREATE INDEX IF NOT EXISTS idx_medical_records_patient_date
  ON public.medical_records (patient_id, is_deleted, record_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_medical_records_family
  ON public.medical_records (family_member_id, is_deleted)
  WHERE family_member_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_medical_records_appointment
  ON public.medical_records (appointment_id)
  WHERE appointment_id IS NOT NULL;

-- ============================================================================
-- D. Doctor Prescriptions
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prescriptions (
  id BIGSERIAL PRIMARY KEY,
  appointment_id INTEGER NOT NULL UNIQUE REFERENCES public.appointments(id) ON DELETE RESTRICT,
  doctor_id INTEGER NOT NULL REFERENCES public.doctors(id) ON DELETE RESTRICT,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  family_member_id BIGINT,
  doctor_name_snapshot VARCHAR(120) NOT NULL,
  doctor_pmdc_snapshot VARCHAR(32),
  doctor_qualification_snapshot VARCHAR(200),
  clinic_name_snapshot VARCHAR(200),
  clinic_address_snapshot TEXT,
  patient_name_snapshot VARCHAR(120) NOT NULL,
  patient_age_years SMALLINT,
  patient_gender VARCHAR(20),
  chief_complaint TEXT,
  diagnosis TEXT,
  vitals_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  clinical_notes TEXT,
  general_instructions TEXT,
  follow_up_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'issued',
  issued_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT prescriptions_status_check CHECK (
    status IN ('draft', 'issued', 'amended', 'voided')
  ),
  CONSTRAINT prescriptions_patient_age_check CHECK (
    patient_age_years IS NULL OR (patient_age_years >= 0 AND patient_age_years <= 150)
  ),
  CONSTRAINT prescriptions_family_member_owner_fkey
    FOREIGN KEY (family_member_id, patient_id)
    REFERENCES public.patient_family_members (id, patient_id)
    ON DELETE SET NULL (family_member_id)
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_patient_created
  ON public.prescriptions (patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_prescriptions_doctor_created
  ON public.prescriptions (doctor_id, created_at DESC);

-- ============================================================================
-- E. Prescription Medicine Items
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prescription_items (
  id BIGSERIAL PRIMARY KEY,
  prescription_id BIGINT NOT NULL REFERENCES public.prescriptions(id) ON DELETE CASCADE,
  sort_order SMALLINT NOT NULL DEFAULT 1,
  medicine_name VARCHAR(160) NOT NULL,
  dosage VARCHAR(80) NOT NULL,
  frequency VARCHAR(80) NOT NULL,
  duration VARCHAR(80) NOT NULL,
  route VARCHAR(40),
  timing_instruction VARCHAR(120),
  notes TEXT,
  CONSTRAINT prescription_items_sort_order_check CHECK (sort_order >= 1)
);

CREATE INDEX IF NOT EXISTS idx_prescription_items_rx_sort
  ON public.prescription_items (prescription_id, sort_order ASC, id ASC);

-- ============================================================================
-- F. Immutable Medical Access Audit Logs
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.medical_access_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  actor_role VARCHAR(24) NOT NULL,
  patient_id INTEGER NOT NULL,
  family_member_id BIGINT,
  appointment_id INTEGER,
  resource_type VARCHAR(32) NOT NULL,
  resource_id BIGINT,
  action VARCHAR(40) NOT NULL,
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT medical_access_audit_action_check CHECK (
    action IN ('created', 'viewed', 'downloaded', 'updated', 'deleted', 'denied')
  ),
  CONSTRAINT medical_access_audit_resource_type_check CHECK (
    resource_type IN ('family_member', 'medical_record', 'prescription', 'medical_context')
  )
);

CREATE INDEX IF NOT EXISTS idx_medical_audit_patient_created
  ON public.medical_access_audit_logs (patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_medical_audit_actor_created
  ON public.medical_access_audit_logs (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_medical_audit_resource
  ON public.medical_access_audit_logs (resource_type, resource_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_medical_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'medical_access_audit_logs is immutable and existing entries cannot be modified or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_medical_audit_mutation ON public.medical_access_audit_logs;

CREATE TRIGGER trg_prevent_medical_audit_mutation
  BEFORE UPDATE OR DELETE ON public.medical_access_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_medical_audit_log_mutation();

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_phase7_medical_records_prescriptions_family',
  '{
    "tables_created": [
      "patient_family_members",
      "medical_records",
      "prescriptions",
      "prescription_items",
      "medical_access_audit_logs"
    ],
    "tables_altered": ["appointments"],
    "appointments_columns_added": ["family_member_id"],
    "constraints_created": [
      "patient_family_members_id_patient_unique",
      "appointments_family_member_owner_fkey",
      "medical_records_family_member_owner_fkey",
      "prescriptions_family_member_owner_fkey"
    ],
    "triggers_created": ["trg_prevent_medical_audit_mutation"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
