-- Migration: add_prescription_version_history
-- Phase 7D.1: Append-only immutable prescription version history and non-destructive item tracking.
-- Additive, idempotent, safe on populated databases.

BEGIN;

-- ============================================================================
-- A. Append-Only Prescription Versions Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.prescription_versions (
  id BIGSERIAL PRIMARY KEY,
  prescription_id BIGINT NOT NULL REFERENCES public.prescriptions(id) ON DELETE RESTRICT,
  version_number INT NOT NULL,
  change_type VARCHAR(20) NOT NULL,
  doctor_id INT NOT NULL REFERENCES public.doctors(id) ON DELETE RESTRICT,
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
  status VARCHAR(20) NOT NULL,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  amendment_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT prescription_versions_rx_ver_unique UNIQUE (prescription_id, version_number),
  CONSTRAINT prescription_versions_ver_pos_check CHECK (version_number >= 1),
  CONSTRAINT prescription_versions_change_type_check CHECK (
    change_type IN ('issued', 'amended', 'voided')
  ),
  CONSTRAINT prescription_versions_status_check CHECK (
    status IN ('draft', 'issued', 'amended', 'voided')
  ),
  CONSTRAINT prescription_versions_items_array_check CHECK (
    jsonb_typeof(items_json) = 'array'
  ),
  CONSTRAINT prescription_versions_vitals_obj_check CHECK (
    jsonb_typeof(vitals_json) = 'object'
  ),
  CONSTRAINT prescription_versions_age_check CHECK (
    patient_age_years IS NULL OR (patient_age_years >= 0 AND patient_age_years <= 150)
  )
);

CREATE INDEX IF NOT EXISTS idx_prescription_versions_rx_ver
  ON public.prescription_versions (prescription_id, version_number ASC);

CREATE INDEX IF NOT EXISTS idx_prescription_versions_doctor_created
  ON public.prescription_versions (doctor_id, created_at DESC);

-- ============================================================================
-- B. Database Trigger Enforcing Append-Only Immutability
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_prescription_version_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'prescription_versions is append-only and existing versions cannot be updated or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_prescription_version_mutation ON public.prescription_versions;

CREATE TRIGGER trg_prevent_prescription_version_mutation
  BEFORE UPDATE OR DELETE ON public.prescription_versions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_prescription_version_mutation();

-- ============================================================================
-- C. Non-Destructive Version Tracking Columns on prescription_items
-- ============================================================================
ALTER TABLE public.prescription_items
  ADD COLUMN IF NOT EXISTS version_number INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_current BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_prescription_items_rx_current
  ON public.prescription_items (prescription_id, is_current, sort_order ASC, id ASC);

-- ============================================================================
-- D. Schema Migration Tracking Record
-- ============================================================================
INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_prescription_version_history',
  '{
    "tables_created": ["prescription_versions"],
    "tables_altered": ["prescription_items"],
    "columns_added": ["version_number", "is_current"],
    "triggers_created": ["trg_prevent_prescription_version_mutation"],
    "indexes_created": [
      "idx_prescription_versions_rx_ver",
      "idx_prescription_versions_doctor_created",
      "idx_prescription_items_rx_current"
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
