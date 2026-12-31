-- Migration: add_phase8_healthcare_marketplace
-- Additive, idempotent migration for the Doctor Markaz Healthcare Marketplace:
--   1. Pharmacy partners, medicine catalog, and patient medicine orders
--   2. Laboratory partners, branches, diagnostic tests, bookings, and reports
--   3. Delivery riders / sample collectors and authorized active assignments
--   4. Consent-scoped patient delivery location preferences & terminal tracking cleanup
--   5. Immutable marketplace partner verification audit logs & complaints
--   6. Additive doctor-prescribed lab tests & medicine strength on prescriptions
--
-- Preserves all existing tables, prescription history immutability triggers, and audit logs.
-- Requires PostgreSQL 15+ (column-scoped ON DELETE SET NULL) and prior execution of migrations 0..9.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  migration_name VARCHAR(100) PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
  execution_summary JSONB
);

-- ============================================================================
-- 1. Extend Prescriptions with Additive Prescribed Lab Tests & Strength
-- ============================================================================
ALTER TABLE public.prescriptions
  ADD COLUMN IF NOT EXISTS prescribed_tests_json JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.prescription_versions
  ADD COLUMN IF NOT EXISTS prescribed_tests_json JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.prescription_items
  ADD COLUMN IF NOT EXISTS strength VARCHAR(80);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.prescriptions'::regclass
      AND conname = 'prescriptions_prescribed_tests_array_check'
  ) THEN
    ALTER TABLE public.prescriptions
      ADD CONSTRAINT prescriptions_prescribed_tests_array_check
      CHECK (jsonb_typeof(prescribed_tests_json) = 'array');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.prescription_versions'::regclass
      AND conname = 'prescription_versions_prescribed_tests_array_check'
  ) THEN
    ALTER TABLE public.prescription_versions
      ADD CONSTRAINT prescription_versions_prescribed_tests_array_check
      CHECK (jsonb_typeof(prescribed_tests_json) = 'array');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.medical_records'::regclass
      AND conname = 'medical_records_id_patient_unique'
  ) THEN
    ALTER TABLE public.medical_records
      ADD CONSTRAINT medical_records_id_patient_unique UNIQUE (id, patient_id);
  END IF;
END $$;

-- ============================================================================
-- 2. Pharmacies & Medicine Catalog / Orders
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pharmacies (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  pharmacy_name VARCHAR(160) NOT NULL,
  license_number VARCHAR(80) NOT NULL UNIQUE,
  area_id INTEGER REFERENCES public.areas(id) ON DELETE SET NULL,
  address TEXT NOT NULL,
  phone VARCHAR(25) NOT NULL,
  email VARCHAR(150),
  delivery_available BOOLEAN NOT NULL DEFAULT TRUE,
  delivery_fee_pkr INTEGER NOT NULL DEFAULT 0,
  latitude NUMERIC(9, 6),
  longitude NUMERIC(9, 6),
  verification_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  verification_reason TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  verified_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT pharmacies_verification_status_check CHECK (
    verification_status IN ('pending', 'under_review', 'approved', 'rejected', 'suspended')
  ),
  CONSTRAINT pharmacies_delivery_fee_check CHECK (delivery_fee_pkr >= 0),
  CONSTRAINT pharmacies_coords_pair_check CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude IS NOT NULL AND longitude IS NOT NULL)
  ),
  CONSTRAINT pharmacies_lat_range_check CHECK (
    latitude IS NULL OR (latitude >= -90 AND latitude <= 90)
  ),
  CONSTRAINT pharmacies_lng_range_check CHECK (
    longitude IS NULL OR (longitude >= -180 AND longitude <= 180)
  )
);

CREATE INDEX IF NOT EXISTS idx_pharmacies_status_active
  ON public.pharmacies (verification_status, is_active, area_id);

CREATE TABLE IF NOT EXISTS public.pharmacy_medicines (
  id BIGSERIAL PRIMARY KEY,
  pharmacy_id BIGINT NOT NULL REFERENCES public.pharmacies(id) ON DELETE CASCADE,
  medicine_name VARCHAR(160) NOT NULL,
  generic_name VARCHAR(160),
  strength VARCHAR(80),
  dosage_form VARCHAR(60),
  manufacturer VARCHAR(120),
  unit_price_pkr NUMERIC(10, 2) NOT NULL,
  stock_quantity INTEGER NOT NULL DEFAULT 0,
  requires_prescription BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT pharmacy_medicines_price_check CHECK (unit_price_pkr >= 0),
  CONSTRAINT pharmacy_medicines_stock_check CHECK (stock_quantity >= 0)
);

CREATE INDEX IF NOT EXISTS idx_pharmacy_medicines_search
  ON public.pharmacy_medicines (pharmacy_id, is_active, medicine_name);

CREATE INDEX IF NOT EXISTS idx_pharmacy_medicines_active_name
  ON public.pharmacy_medicines (is_active, LOWER(medicine_name));

CREATE TABLE IF NOT EXISTS public.delivery_riders (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  full_name VARCHAR(120) NOT NULL,
  phone VARCHAR(25) NOT NULL,
  email VARCHAR(150),
  cnic_number VARCHAR(20) NOT NULL UNIQUE,
  cnic_last4 VARCHAR(4) NOT NULL,
  vehicle_type VARCHAR(20) NOT NULL DEFAULT 'motorcycle',
  vehicle_plate VARCHAR(30),
  service_type VARCHAR(30) NOT NULL DEFAULT 'both',
  area_id INTEGER REFERENCES public.areas(id) ON DELETE SET NULL,
  verification_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  verification_reason TEXT,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  verified_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT delivery_riders_vehicle_check CHECK (
    vehicle_type IN ('motorcycle', 'car', 'bicycle', 'van')
  ),
  CONSTRAINT delivery_riders_service_check CHECK (
    service_type IN ('pharmacy_delivery', 'lab_collection', 'both')
  ),
  CONSTRAINT delivery_riders_status_check CHECK (
    verification_status IN ('pending', 'under_review', 'approved', 'rejected', 'suspended')
  )
);

CREATE INDEX IF NOT EXISTS idx_delivery_riders_status_avail
  ON public.delivery_riders (verification_status, is_available, service_type);

CREATE TABLE IF NOT EXISTS public.pharmacy_orders (
  id BIGSERIAL PRIMARY KEY,
  order_reference VARCHAR(40) NOT NULL UNIQUE,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  pharmacy_id BIGINT NOT NULL REFERENCES public.pharmacies(id) ON DELETE RESTRICT,
  prescription_id BIGINT REFERENCES public.prescriptions(id) ON DELETE SET NULL,
  fulfillment_mode VARCHAR(24) NOT NULL DEFAULT 'home_delivery',
  delivery_address TEXT,
  delivery_latitude NUMERIC(9, 6),
  delivery_longitude NUMERIC(9, 6),
  location_sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  subtotal_pkr NUMERIC(10, 2) NOT NULL,
  delivery_fee_pkr INTEGER NOT NULL DEFAULT 0,
  total_pkr NUMERIC(10, 2) NOT NULL,
  payment_method VARCHAR(30) NOT NULL DEFAULT 'cash_on_delivery',
  payment_status VARCHAR(20) NOT NULL DEFAULT 'pending',
  status VARCHAR(30) NOT NULL DEFAULT 'pending',
  assigned_rider_id BIGINT REFERENCES public.delivery_riders(id) ON DELETE SET NULL,
  partner_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT pharmacy_orders_mode_check CHECK (
    fulfillment_mode IN ('home_delivery', 'pickup')
  ),
  CONSTRAINT pharmacy_orders_payment_method_check CHECK (
    payment_method IN ('cash_on_delivery', 'easypaisa', 'jazzcash', 'bank_transfer')
  ),
  CONSTRAINT pharmacy_orders_payment_status_check CHECK (
    payment_status IN ('pending', 'submitted', 'paid', 'rejected')
  ),
  CONSTRAINT pharmacy_orders_status_check CHECK (
    status IN (
      'pending',
      'accepted',
      'preparing',
      'rider_assigned',
      'out_for_delivery',
      'delivered',
      'cancelled',
      'rejected'
    )
  ),
  CONSTRAINT pharmacy_orders_subtotal_check CHECK (subtotal_pkr >= 0),
  CONSTRAINT pharmacy_orders_delivery_fee_check CHECK (delivery_fee_pkr >= 0),
  CONSTRAINT pharmacy_orders_total_check CHECK (total_pkr >= 0),
  CONSTRAINT pharmacy_orders_coords_pair_check CHECK (
    (delivery_latitude IS NULL AND delivery_longitude IS NULL)
    OR (delivery_latitude IS NOT NULL AND delivery_longitude IS NOT NULL)
  ),
  CONSTRAINT pharmacy_orders_lat_range_check CHECK (
    delivery_latitude IS NULL OR (delivery_latitude >= -90 AND delivery_latitude <= 90)
  ),
  CONSTRAINT pharmacy_orders_lng_range_check CHECK (
    delivery_longitude IS NULL OR (delivery_longitude >= -180 AND delivery_longitude <= 180)
  ),
  CONSTRAINT pharmacy_orders_location_consent_check CHECK (
    (
      location_sharing_enabled IS TRUE
      AND delivery_latitude IS NOT NULL
      AND delivery_longitude IS NOT NULL
    )
    OR (
      location_sharing_enabled IS FALSE
      AND delivery_latitude IS NULL
      AND delivery_longitude IS NULL
    )
  ),
  CONSTRAINT pharmacy_orders_pickup_rider_check CHECK (
    fulfillment_mode <> 'pickup' OR assigned_rider_id IS NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_pharmacy_orders_patient_created
  ON public.pharmacy_orders (patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pharmacy_orders_pharmacy_created
  ON public.pharmacy_orders (pharmacy_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_pharmacy_orders_rider_status
  ON public.pharmacy_orders (assigned_rider_id, status)
  WHERE assigned_rider_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pharmacy_orders_prescription
  ON public.pharmacy_orders (prescription_id)
  WHERE prescription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.pharmacy_order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES public.pharmacy_orders(id) ON DELETE CASCADE,
  medicine_listing_id BIGINT NOT NULL REFERENCES public.pharmacy_medicines(id) ON DELETE RESTRICT,
  medicine_name_snapshot VARCHAR(160) NOT NULL,
  strength_snapshot VARCHAR(80),
  quantity INTEGER NOT NULL,
  unit_price_pkr NUMERIC(10, 2) NOT NULL,
  line_total_pkr NUMERIC(10, 2) NOT NULL,
  CONSTRAINT pharmacy_order_items_qty_check CHECK (quantity >= 1),
  CONSTRAINT pharmacy_order_items_price_check CHECK (unit_price_pkr >= 0),
  CONSTRAINT pharmacy_order_items_line_total_check CHECK (line_total_pkr >= 0),
  CONSTRAINT pharmacy_order_items_order_med_unique UNIQUE (order_id, medicine_listing_id)
);

CREATE INDEX IF NOT EXISTS idx_pharmacy_order_items_order
  ON public.pharmacy_order_items (order_id);

CREATE INDEX IF NOT EXISTS idx_pharmacy_order_items_listing
  ON public.pharmacy_order_items (medicine_listing_id);

-- ============================================================================
-- 3. Laboratories, Branches, Diagnostic Tests & Bookings
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.laboratories (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  laboratory_name VARCHAR(160) NOT NULL,
  registration_number VARCHAR(80) NOT NULL UNIQUE,
  area_id INTEGER REFERENCES public.areas(id) ON DELETE SET NULL,
  address TEXT NOT NULL,
  phone VARCHAR(25) NOT NULL,
  email VARCHAR(150),
  home_collection_available BOOLEAN NOT NULL DEFAULT TRUE,
  home_collection_fee_pkr INTEGER NOT NULL DEFAULT 0,
  latitude NUMERIC(9, 6),
  longitude NUMERIC(9, 6),
  verification_status VARCHAR(24) NOT NULL DEFAULT 'pending',
  verification_reason TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  verified_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT laboratories_verification_status_check CHECK (
    verification_status IN ('pending', 'under_review', 'approved', 'rejected', 'suspended')
  ),
  CONSTRAINT laboratories_collection_fee_check CHECK (home_collection_fee_pkr >= 0),
  CONSTRAINT laboratories_coords_pair_check CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude IS NOT NULL AND longitude IS NOT NULL)
  ),
  CONSTRAINT laboratories_lat_range_check CHECK (
    latitude IS NULL OR (latitude >= -90 AND latitude <= 90)
  ),
  CONSTRAINT laboratories_lng_range_check CHECK (
    longitude IS NULL OR (longitude >= -180 AND longitude <= 180)
  )
);

CREATE INDEX IF NOT EXISTS idx_laboratories_status_active
  ON public.laboratories (verification_status, is_active, area_id);

CREATE TABLE IF NOT EXISTS public.laboratory_branches (
  id BIGSERIAL PRIMARY KEY,
  laboratory_id BIGINT NOT NULL REFERENCES public.laboratories(id) ON DELETE CASCADE,
  branch_name VARCHAR(160) NOT NULL,
  area_id INTEGER REFERENCES public.areas(id) ON DELETE SET NULL,
  address TEXT NOT NULL,
  phone VARCHAR(25),
  home_collection_available BOOLEAN NOT NULL DEFAULT TRUE,
  latitude NUMERIC(9, 6),
  longitude NUMERIC(9, 6),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT laboratory_branches_id_lab_unique UNIQUE (id, laboratory_id),
  CONSTRAINT laboratory_branches_coords_pair_check CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude IS NOT NULL AND longitude IS NOT NULL)
  ),
  CONSTRAINT laboratory_branches_lat_range_check CHECK (
    latitude IS NULL OR (latitude >= -90 AND latitude <= 90)
  ),
  CONSTRAINT laboratory_branches_lng_range_check CHECK (
    longitude IS NULL OR (longitude >= -180 AND longitude <= 180)
  )
);

CREATE INDEX IF NOT EXISTS idx_laboratory_branches_lab_active
  ON public.laboratory_branches (laboratory_id, is_active);

CREATE TABLE IF NOT EXISTS public.laboratory_tests (
  id BIGSERIAL PRIMARY KEY,
  laboratory_id BIGINT NOT NULL REFERENCES public.laboratories(id) ON DELETE CASCADE,
  test_code VARCHAR(40),
  test_name VARCHAR(160) NOT NULL,
  category VARCHAR(80),
  sample_type VARCHAR(60),
  turnaround_hours INTEGER,
  price_pkr NUMERIC(10, 2) NOT NULL,
  preparation_notes TEXT,
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT laboratory_tests_price_check CHECK (price_pkr >= 0),
  CONSTRAINT laboratory_tests_turnaround_check CHECK (
    turnaround_hours IS NULL OR (turnaround_hours >= 1 AND turnaround_hours <= 720)
  )
);

CREATE INDEX IF NOT EXISTS idx_laboratory_tests_search
  ON public.laboratory_tests (laboratory_id, is_available, test_name);

CREATE INDEX IF NOT EXISTS idx_laboratory_tests_avail_name
  ON public.laboratory_tests (is_available, LOWER(test_name));

CREATE TABLE IF NOT EXISTS public.laboratory_bookings (
  id BIGSERIAL PRIMARY KEY,
  booking_reference VARCHAR(40) NOT NULL UNIQUE,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  family_member_id BIGINT,
  laboratory_id BIGINT NOT NULL REFERENCES public.laboratories(id) ON DELETE RESTRICT,
  branch_id BIGINT,
  prescription_id BIGINT REFERENCES public.prescriptions(id) ON DELETE SET NULL,
  collection_mode VARCHAR(30) NOT NULL DEFAULT 'home_sample_collection',
  preferred_date DATE NOT NULL,
  preferred_time_slot VARCHAR(40) NOT NULL,
  collection_address TEXT,
  collection_latitude NUMERIC(9, 6),
  collection_longitude NUMERIC(9, 6),
  location_sharing_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  collection_fee_pkr INTEGER NOT NULL DEFAULT 0,
  total_pkr NUMERIC(10, 2) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'pending',
  assigned_collector_id BIGINT REFERENCES public.delivery_riders(id) ON DELETE SET NULL,
  report_record_id BIGINT REFERENCES public.medical_records(id) ON DELETE SET NULL,
  report_uploaded_at TIMESTAMPTZ,
  partner_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT laboratory_bookings_mode_check CHECK (
    collection_mode IN ('home_sample_collection', 'lab_visit')
  ),
  CONSTRAINT laboratory_bookings_status_check CHECK (
    status IN (
      'pending',
      'accepted',
      'collector_assigned',
      'sample_collected',
      'processing',
      'report_uploaded',
      'completed',
      'cancelled',
      'rejected'
    )
  ),
  CONSTRAINT laboratory_bookings_collection_fee_check CHECK (collection_fee_pkr >= 0),
  CONSTRAINT laboratory_bookings_total_check CHECK (total_pkr >= 0),
  CONSTRAINT laboratory_bookings_coords_pair_check CHECK (
    (collection_latitude IS NULL AND collection_longitude IS NULL)
    OR (collection_latitude IS NOT NULL AND collection_longitude IS NOT NULL)
  ),
  CONSTRAINT laboratory_bookings_lat_range_check CHECK (
    collection_latitude IS NULL OR (collection_latitude >= -90 AND collection_latitude <= 90)
  ),
  CONSTRAINT laboratory_bookings_lng_range_check CHECK (
    collection_longitude IS NULL OR (collection_longitude >= -180 AND collection_longitude <= 180)
  ),
  CONSTRAINT laboratory_bookings_location_consent_check CHECK (
    (
      location_sharing_enabled IS TRUE
      AND collection_latitude IS NOT NULL
      AND collection_longitude IS NOT NULL
    )
    OR (
      location_sharing_enabled IS FALSE
      AND collection_latitude IS NULL
      AND collection_longitude IS NULL
    )
  ),
  CONSTRAINT laboratory_bookings_visit_collector_check CHECK (
    collection_mode <> 'lab_visit' OR assigned_collector_id IS NULL
  ),
  CONSTRAINT laboratory_bookings_branch_lab_fkey
    FOREIGN KEY (branch_id, laboratory_id)
    REFERENCES public.laboratory_branches (id, laboratory_id)
    ON DELETE SET NULL (branch_id),
  CONSTRAINT laboratory_bookings_family_member_owner_fkey
    FOREIGN KEY (family_member_id, patient_id)
    REFERENCES public.patient_family_members (id, patient_id)
    ON DELETE SET NULL (family_member_id)
);

CREATE INDEX IF NOT EXISTS idx_laboratory_bookings_patient_created
  ON public.laboratory_bookings (patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_laboratory_bookings_lab_created
  ON public.laboratory_bookings (laboratory_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_laboratory_bookings_collector_status
  ON public.laboratory_bookings (assigned_collector_id, status)
  WHERE assigned_collector_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_laboratory_bookings_report
  ON public.laboratory_bookings (report_record_id)
  WHERE report_record_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_laboratory_bookings_prescription
  ON public.laboratory_bookings (prescription_id)
  WHERE prescription_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.laboratory_booking_items (
  id BIGSERIAL PRIMARY KEY,
  booking_id BIGINT NOT NULL REFERENCES public.laboratory_bookings(id) ON DELETE CASCADE,
  test_listing_id BIGINT NOT NULL REFERENCES public.laboratory_tests(id) ON DELETE RESTRICT,
  test_name_snapshot VARCHAR(160) NOT NULL,
  price_pkr NUMERIC(10, 2) NOT NULL,
  CONSTRAINT laboratory_booking_items_price_check CHECK (price_pkr >= 0),
  CONSTRAINT laboratory_booking_items_booking_test_unique UNIQUE (booking_id, test_listing_id)
);

CREATE INDEX IF NOT EXISTS idx_laboratory_booking_items_booking
  ON public.laboratory_booking_items (booking_id);

CREATE INDEX IF NOT EXISTS idx_laboratory_booking_items_listing
  ON public.laboratory_booking_items (test_listing_id);

CREATE TABLE IF NOT EXISTS public.laboratory_reports (
  id BIGSERIAL PRIMARY KEY,
  booking_id BIGINT NOT NULL UNIQUE REFERENCES public.laboratory_bookings(id) ON DELETE CASCADE,
  laboratory_id BIGINT NOT NULL REFERENCES public.laboratories(id) ON DELETE RESTRICT,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  medical_record_id BIGINT NOT NULL,
  uploaded_by_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT laboratory_reports_medical_record_owner_fkey
    FOREIGN KEY (medical_record_id, patient_id)
    REFERENCES public.medical_records (id, patient_id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_laboratory_reports_patient
  ON public.laboratory_reports (patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_laboratory_reports_record
  ON public.laboratory_reports (medical_record_id);

-- ============================================================================
-- 4. Delivery Assignments & Consent-Based Location Preferences
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.delivery_assignments (
  id BIGSERIAL PRIMARY KEY,
  assignment_type VARCHAR(30) NOT NULL,
  reference_id BIGINT NOT NULL,
  reference_code VARCHAR(40) NOT NULL,
  rider_id BIGINT NOT NULL REFERENCES public.delivery_riders(id) ON DELETE RESTRICT,
  patient_id INTEGER NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  partner_name VARCHAR(160) NOT NULL,
  pickup_address TEXT NOT NULL,
  pickup_latitude NUMERIC(9, 6),
  pickup_longitude NUMERIC(9, 6),
  destination_address TEXT,
  destination_latitude NUMERIC(9, 6),
  destination_longitude NUMERIC(9, 6),
  patient_location_shared BOOLEAN NOT NULL DEFAULT FALSE,
  rider_latitude NUMERIC(9, 6),
  rider_longitude NUMERIC(9, 6),
  rider_location_updated_at TIMESTAMPTZ,
  tracking_stopped_at TIMESTAMPTZ,
  status VARCHAR(30) NOT NULL DEFAULT 'pending_acceptance',
  scheduled_window VARCHAR(60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT delivery_assignments_type_check CHECK (
    assignment_type IN ('pharmacy_delivery', 'lab_sample_collection')
  ),
  CONSTRAINT delivery_assignments_status_check CHECK (
    status IN (
      'pending_acceptance',
      'accepted',
      'picking_up',
      'in_transit',
      'arrived',
      'completed',
      'cancelled'
    )
  ),
  CONSTRAINT delivery_assignments_pickup_coords_pair_check CHECK (
    (pickup_latitude IS NULL AND pickup_longitude IS NULL)
    OR (pickup_latitude IS NOT NULL AND pickup_longitude IS NOT NULL)
  ),
  CONSTRAINT delivery_assignments_pickup_lat_range_check CHECK (
    pickup_latitude IS NULL OR (pickup_latitude >= -90 AND pickup_latitude <= 90)
  ),
  CONSTRAINT delivery_assignments_pickup_lng_range_check CHECK (
    pickup_longitude IS NULL OR (pickup_longitude >= -180 AND pickup_longitude <= 180)
  ),
  CONSTRAINT delivery_assignments_dest_coords_pair_check CHECK (
    (destination_latitude IS NULL AND destination_longitude IS NULL)
    OR (destination_latitude IS NOT NULL AND destination_longitude IS NOT NULL)
  ),
  CONSTRAINT delivery_assignments_dest_lat_range_check CHECK (
    destination_latitude IS NULL OR (destination_latitude >= -90 AND destination_latitude <= 90)
  ),
  CONSTRAINT delivery_assignments_dest_lng_range_check CHECK (
    destination_longitude IS NULL OR (destination_longitude >= -180 AND destination_longitude <= 180)
  ),
  CONSTRAINT delivery_assignments_rider_coords_pair_check CHECK (
    (rider_latitude IS NULL AND rider_longitude IS NULL)
    OR (rider_latitude IS NOT NULL AND rider_longitude IS NOT NULL)
  ),
  CONSTRAINT delivery_assignments_rider_lat_range_check CHECK (
    rider_latitude IS NULL OR (rider_latitude >= -90 AND rider_latitude <= 90)
  ),
  CONSTRAINT delivery_assignments_rider_lng_range_check CHECK (
    rider_longitude IS NULL OR (rider_longitude >= -180 AND rider_longitude <= 180)
  ),
  CONSTRAINT delivery_assignments_consent_coords_check CHECK (
    (
      patient_location_shared IS TRUE
      AND destination_latitude IS NOT NULL
      AND destination_longitude IS NOT NULL
    )
    OR (
      patient_location_shared IS FALSE
      AND destination_latitude IS NULL
      AND destination_longitude IS NULL
    )
  ),
  CONSTRAINT delivery_assignments_terminal_cleanup_check CHECK (
    status NOT IN ('completed', 'cancelled')
    OR (
      patient_location_shared IS FALSE
      AND destination_latitude IS NULL
      AND destination_longitude IS NULL
      AND rider_latitude IS NULL
      AND rider_longitude IS NULL
    )
  ),
  CONSTRAINT delivery_assignments_unique_ref UNIQUE (assignment_type, reference_id)
);

CREATE INDEX IF NOT EXISTS idx_delivery_assignments_rider_status
  ON public.delivery_assignments (rider_id, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_delivery_assignments_patient_status
  ON public.delivery_assignments (patient_id, status, updated_at DESC);

CREATE OR REPLACE FUNCTION public.guard_delivery_assignment_terminal_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status IN ('completed', 'cancelled') THEN
    IF NEW.rider_id IS DISTINCT FROM OLD.rider_id THEN
      RAISE EXCEPTION 'Completed or cancelled delivery assignments cannot be reassigned to another rider';
    END IF;
    IF NEW.status NOT IN ('completed', 'cancelled') THEN
      RAISE EXCEPTION 'Completed or cancelled delivery assignments cannot be reopened';
    END IF;
    IF NEW.patient_location_shared IS TRUE
       OR NEW.destination_latitude IS NOT NULL
       OR NEW.destination_longitude IS NOT NULL
       OR NEW.rider_latitude IS NOT NULL
       OR NEW.rider_longitude IS NOT NULL THEN
      RAISE EXCEPTION 'Completed or cancelled delivery assignments cannot store active tracking coordinates';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_delivery_assignment_terminal ON public.delivery_assignments;

CREATE TRIGGER trg_guard_delivery_assignment_terminal
  BEFORE UPDATE ON public.delivery_assignments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_delivery_assignment_terminal_transition();

CREATE TABLE IF NOT EXISTS public.patient_location_preferences (
  patient_id INTEGER PRIMARY KEY REFERENCES public.patients(id) ON DELETE CASCADE,
  address TEXT,
  latitude NUMERIC(9, 6),
  longitude NUMERIC(9, 6),
  consent_granted BOOLEAN NOT NULL DEFAULT FALSE,
  consent_granted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT patient_location_preferences_coords_pair_check CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude IS NOT NULL AND longitude IS NOT NULL)
  ),
  CONSTRAINT patient_location_preferences_lat_range_check CHECK (
    latitude IS NULL OR (latitude >= -90 AND latitude <= 90)
  ),
  CONSTRAINT patient_location_preferences_lng_range_check CHECK (
    longitude IS NULL OR (longitude >= -180 AND longitude <= 180)
  ),
  CONSTRAINT patient_location_preferences_consent_coords_check CHECK (
    (
      consent_granted IS TRUE
      AND latitude IS NOT NULL
      AND longitude IS NOT NULL
    )
    OR (
      consent_granted IS FALSE
      AND latitude IS NULL
      AND longitude IS NULL
    )
  )
);

-- ============================================================================
-- 5. Immutable Partner Moderation Audit Logs & Marketplace Complaints
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.marketplace_partner_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  partner_type VARCHAR(24) NOT NULL,
  partner_id BIGINT NOT NULL,
  actor_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  actor_role VARCHAR(24) NOT NULL,
  action VARCHAR(40) NOT NULL,
  previous_status VARCHAR(24),
  new_status VARCHAR(24) NOT NULL,
  reason TEXT,
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT marketplace_audit_partner_type_check CHECK (
    partner_type IN ('pharmacy', 'laboratory', 'rider')
  )
);

CREATE INDEX IF NOT EXISTS idx_marketplace_audit_partner
  ON public.marketplace_partner_audit_logs (partner_type, partner_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_marketplace_partner_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'marketplace_partner_audit_logs is immutable and existing entries cannot be modified or deleted';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_marketplace_partner_audit_mutation ON public.marketplace_partner_audit_logs;

CREATE TRIGGER trg_prevent_marketplace_partner_audit_mutation
  BEFORE UPDATE OR DELETE ON public.marketplace_partner_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_marketplace_partner_audit_mutation();

CREATE TABLE IF NOT EXISTS public.marketplace_complaints (
  id BIGSERIAL PRIMARY KEY,
  reporter_user_id INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  reporter_role VARCHAR(24) NOT NULL,
  reporter_name VARCHAR(120) NOT NULL,
  target_type VARCHAR(24) NOT NULL,
  target_id BIGINT,
  subject VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'open',
  resolution_note TEXT,
  resolved_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT marketplace_complaints_target_type_check CHECK (
    target_type IN ('pharmacy', 'laboratory', 'rider', 'order', 'booking')
  ),
  CONSTRAINT marketplace_complaints_status_check CHECK (
    status IN ('open', 'investigating', 'resolved', 'dismissed')
  )
);

CREATE INDEX IF NOT EXISTS idx_marketplace_complaints_status_created
  ON public.marketplace_complaints (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_marketplace_complaints_reporter_created
  ON public.marketplace_complaints (reporter_user_id, created_at DESC);

INSERT INTO public.schema_migrations (
  migration_name,
  created_objects,
  execution_summary
)
VALUES (
  'add_phase8_healthcare_marketplace',
  '{
    "tables_created": [
      "pharmacies",
      "pharmacy_medicines",
      "delivery_riders",
      "pharmacy_orders",
      "pharmacy_order_items",
      "laboratories",
      "laboratory_branches",
      "laboratory_tests",
      "laboratory_bookings",
      "laboratory_booking_items",
      "laboratory_reports",
      "delivery_assignments",
      "patient_location_preferences",
      "marketplace_partner_audit_logs",
      "marketplace_complaints"
    ],
    "tables_altered": ["prescriptions", "prescription_versions", "prescription_items", "medical_records"],
    "columns_added": ["prescribed_tests_json", "strength"],
    "triggers_created": [
      "trg_guard_delivery_assignment_terminal",
      "trg_prevent_marketplace_partner_audit_mutation"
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
