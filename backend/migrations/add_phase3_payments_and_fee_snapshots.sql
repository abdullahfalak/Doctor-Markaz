-- Phase 3: Consultation Fee Snapshots, Payment Statuses, Online Gateway Metadata & Payment Ledger
-- Safe, additive, and idempotent for existing and fresh databases.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  migration_name VARCHAR(255) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
  execution_summary JSONB
);

-- 1. Save immutable consultation fee snapshot on appointments
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS consultation_fee NUMERIC(10, 2);

UPDATE public.appointments a
SET consultation_fee = COALESCE(d.consultation_fee, 0)
FROM public.doctors d
WHERE a.doctor_id = d.id
  AND a.consultation_fee IS NULL;

UPDATE public.appointments
SET consultation_fee = 0
WHERE consultation_fee IS NULL;

ALTER TABLE public.appointments
  ALTER COLUMN consultation_fee SET DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'appointments_consultation_fee_check'
      AND conrelid = 'public.appointments'::regclass
  ) THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_consultation_fee_check
      CHECK (consultation_fee IS NULL OR consultation_fee >= 0);
  END IF;
END $$;

-- 2. Ensure doctor_payment_methods exists on fresh databases
CREATE TABLE IF NOT EXISTS public.doctor_payment_methods (
  id BIGSERIAL PRIMARY KEY,
  doctor_id INT NOT NULL REFERENCES public.doctors(id) ON DELETE CASCADE,
  method VARCHAR(32) NOT NULL CHECK (method IN ('easypaisa', 'jazzcash', 'bank_transfer', 'cash')),
  account_title VARCHAR(150),
  account_number VARCHAR(100),
  iban VARCHAR(64),
  bank_name VARCHAR(120),
  instructions TEXT,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (doctor_id, method)
);

-- 3. Ensure appointment_payments exists and supports Phase 3 methods, states & provider tracking
CREATE TABLE IF NOT EXISTS public.appointment_payments (
  id BIGSERIAL PRIMARY KEY,
  appointment_id INT NOT NULL UNIQUE REFERENCES public.appointments(id) ON DELETE RESTRICT,
  doctor_payment_method_id BIGINT REFERENCES public.doctor_payment_methods(id) ON DELETE SET NULL,
  payment_method VARCHAR(32) NOT NULL DEFAULT 'cash',
  account_title_snapshot VARCHAR(150),
  account_number_snapshot VARCHAR(100),
  bank_name_snapshot VARCHAR(120),
  amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 0),
  currency VARCHAR(10) NOT NULL DEFAULT 'PKR',
  transaction_reference VARCHAR(120),
  receipt_path TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  submitted_at TIMESTAMPTZ,
  verified_by INT REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  rejection_reason TEXT,
  provider VARCHAR(64),
  provider_payment_id VARCHAR(160),
  provider_event_id VARCHAR(160),
  failure_reason TEXT,
  paid_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  refund_reference VARCHAR(160),
  created_by INT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.appointment_payments
  ALTER COLUMN doctor_payment_method_id DROP NOT NULL;

ALTER TABLE public.appointment_payments
  ADD COLUMN IF NOT EXISTS provider VARCHAR(64),
  ADD COLUMN IF NOT EXISTS provider_payment_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS provider_event_id VARCHAR(160),
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_reference VARCHAR(160),
  ADD COLUMN IF NOT EXISTS created_by INT REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.appointment_payments
  DROP CONSTRAINT IF EXISTS appointment_payment_method_check;

ALTER TABLE public.appointment_payments
  ADD CONSTRAINT appointment_payment_method_check
  CHECK (payment_method IN ('cash', 'online', 'easypaisa', 'jazzcash', 'bank_transfer'));

ALTER TABLE public.appointment_payments
  DROP CONSTRAINT IF EXISTS appointment_payment_status_check;

ALTER TABLE public.appointment_payments
  ADD CONSTRAINT appointment_payment_status_check
  CHECK (status IN ('pending', 'paid', 'failed', 'refunded', 'cancelled', 'submitted', 'rejected'));

-- Backfill paid_at cleanly for any existing paid rows without touching timestamps if already set
UPDATE public.appointment_payments
SET paid_at = COALESCE(paid_at, verified_at, updated_at, created_at)
WHERE status = 'paid'
  AND paid_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_appointment_payments_status_created
  ON public.appointment_payments (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_appointment_payments_method_status
  ON public.appointment_payments (payment_method, status);

CREATE INDEX IF NOT EXISTS idx_appointment_payments_tx_ref_lookup
  ON public.appointment_payments (transaction_reference)
  WHERE transaction_reference IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_payments_provider_event_id
  ON public.appointment_payments (provider_event_id)
  WHERE provider_event_id IS NOT NULL;

-- 4. Payment transaction audit ledger (immutable event trail)
CREATE TABLE IF NOT EXISTS public.payment_transactions (
  id BIGSERIAL PRIMARY KEY,
  appointment_payment_id BIGINT NOT NULL REFERENCES public.appointment_payments(id) ON DELETE RESTRICT,
  appointment_id INT NOT NULL REFERENCES public.appointments(id) ON DELETE RESTRICT,
  event_type VARCHAR(64) NOT NULL,
  payment_method VARCHAR(32) NOT NULL,
  previous_status VARCHAR(32),
  new_status VARCHAR(32) NOT NULL,
  amount NUMERIC(10, 2) NOT NULL CHECK (amount >= 0),
  currency VARCHAR(10) NOT NULL DEFAULT 'PKR',
  transaction_reference VARCHAR(160),
  provider VARCHAR(64),
  provider_event_id VARCHAR(160),
  actor_user_id INT REFERENCES public.users(id) ON DELETE SET NULL,
  actor_role VARCHAR(32),
  notes TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_payment_transactions_payment_created
  ON public.payment_transactions (appointment_payment_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_transactions_appointment
  ON public.payment_transactions (appointment_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_transactions_provider_event_id
  ON public.payment_transactions (provider_event_id)
  WHERE provider_event_id IS NOT NULL;

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_phase3_payments_and_fee_snapshots',
  '{
    "tables_altered": ["appointments", "appointment_payments"],
    "tables_created": ["payment_transactions"],
    "appointments_columns_added": ["consultation_fee"],
    "appointment_payments_columns_added": ["provider", "provider_payment_id", "provider_event_id", "failure_reason", "paid_at", "cancelled_at", "refunded_at", "refund_reference", "created_by"],
    "constraints_updated": ["appointments_consultation_fee_check", "appointment_payment_method_check", "appointment_payment_status_check"]
  }'::jsonb,
  '{
    "type": "additive_idempotent",
    "dropped_objects": [],
    "truncated_tables": []
  }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
