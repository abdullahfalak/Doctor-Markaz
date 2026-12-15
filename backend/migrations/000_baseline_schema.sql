-- Migration: 000_baseline_schema
-- Purpose: Authoritative pre-migration baseline schema for Doctor Markaz (14 core tables).
-- Source Evidence: Verified DDL from doctor_markaz_pre_neon_backup_2026-11-26.sql and
--   schema-only inspection of local PostgreSQL 18.6 database `doctor_markaz`.
--
-- IMPORTANT — FRESH EMPTY DATABASE BOOTSTRAP ONLY (NOT IDEMPOTENT):
--   This script uses strict baseline CREATE TABLE / CREATE SEQUENCE / ALTER TABLE DDL
--   preserving exact historical constraints (including payment FK ON DELETE RESTRICT rules,
--   doctor_payment_methods.iban varchar(50), and schema_migrations.migration_name varchar(100)).
--   Do NOT run this script against an already-initialized database (such as local
--   `doctor_markaz` or an existing Neon database), as it will fail rather than silently
--   masking schema differences. Contains zero application rows, PII, passwords, or secrets.

BEGIN;

SET check_function_bodies = false;

-- ============================================================================
-- 1. Core Tables (14 verified pre-migration tables)
-- ============================================================================

CREATE TABLE public.appointment_payments (
    id bigint NOT NULL,
    appointment_id integer NOT NULL,
    doctor_payment_method_id bigint NOT NULL,
    payment_method character varying(30) NOT NULL,
    account_title_snapshot character varying(150),
    account_number_snapshot character varying(100),
    bank_name_snapshot character varying(120),
    amount numeric(10,2) NOT NULL,
    currency character varying(3) DEFAULT 'PKR'::character varying NOT NULL,
    transaction_reference character varying(150),
    receipt_path text,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    submitted_at timestamp with time zone,
    verified_by integer,
    verified_at timestamp with time zone,
    rejection_reason text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT appointment_payment_amount_check CHECK ((amount >= (0)::numeric)),
    CONSTRAINT appointment_payment_method_check CHECK (((payment_method)::text = ANY ((ARRAY['easypaisa'::character varying, 'jazzcash'::character varying, 'bank_transfer'::character varying, 'cash'::character varying])::text[]))),
    CONSTRAINT appointment_payment_status_check CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'submitted'::character varying, 'paid'::character varying, 'rejected'::character varying])::text[])))
);

CREATE SEQUENCE public.appointment_payments_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.appointment_payments_id_seq OWNED BY public.appointment_payments.id;

CREATE TABLE public.appointments (
    id integer NOT NULL,
    patient_id integer,
    doctor_id integer NOT NULL,
    appointment_date date NOT NULL,
    appointment_time time without time zone NOT NULL,
    status character varying(30) DEFAULT 'pending'::character varying,
    reason text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    guest_name character varying(150),
    guest_phone character varying(25),
    guest_phone_verified_at timestamp with time zone,
    booking_reference character varying(40),
    token_number character varying(16),
    queue_status character varying(20) DEFAULT 'booked'::character varying,
    check_in_time timestamp without time zone,
    CONSTRAINT appointments_patient_or_guest_check CHECK ((((patient_id IS NOT NULL) AND (guest_name IS NULL) AND (guest_phone IS NULL) AND (guest_phone_verified_at IS NULL)) OR ((patient_id IS NULL) AND (guest_name IS NOT NULL) AND (guest_phone IS NOT NULL) AND (guest_phone_verified_at IS NOT NULL))))
);

CREATE SEQUENCE public.appointments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.appointments_id_seq OWNED BY public.appointments.id;

CREATE TABLE public.areas (
    id integer NOT NULL,
    name character varying(100) NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    latitude numeric(9,6),
    longitude numeric(9,6),
    CONSTRAINT check_coordinates_pair CHECK ((((latitude IS NULL) AND (longitude IS NULL)) OR ((latitude IS NOT NULL) AND (longitude IS NOT NULL)))),
    CONSTRAINT check_latitude_range CHECK (((latitude IS NULL) OR ((latitude >= '-90.000000'::numeric) AND (latitude <= 90.000000)))),
    CONSTRAINT check_longitude_range CHECK (((longitude IS NULL) OR ((longitude >= '-180.000000'::numeric) AND (longitude <= 180.000000))))
);

COMMENT ON COLUMN public.areas.latitude IS 'Managed by Doctor Markaz Task 6 Phase 1';
COMMENT ON COLUMN public.areas.longitude IS 'Managed by Doctor Markaz Task 6 Phase 1';
COMMENT ON CONSTRAINT check_coordinates_pair ON public.areas IS 'Managed by Doctor Markaz Task 6 Phase 1';
COMMENT ON CONSTRAINT check_latitude_range ON public.areas IS 'Managed by Doctor Markaz Task 6 Phase 1';
COMMENT ON CONSTRAINT check_longitude_range ON public.areas IS 'Managed by Doctor Markaz Task 6 Phase 1';

CREATE SEQUENCE public.areas_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.areas_id_seq OWNED BY public.areas.id;

CREATE TABLE public.doctor_availability (
    id integer NOT NULL,
    doctor_id integer NOT NULL,
    day_of_week integer NOT NULL,
    start_time time without time zone NOT NULL,
    end_time time without time zone NOT NULL,
    is_available boolean DEFAULT true,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.doctor_availability_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.doctor_availability_id_seq OWNED BY public.doctor_availability.id;

CREATE TABLE public.doctor_daily_queues (
    id integer NOT NULL,
    doctor_id integer NOT NULL,
    queue_date date NOT NULL,
    is_clinic_open boolean DEFAULT false,
    current_serving_token character varying(16) DEFAULT 0,
    current_appointment_id integer,
    started_at timestamp without time zone,
    ended_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.doctor_daily_queues_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.doctor_daily_queues_id_seq OWNED BY public.doctor_daily_queues.id;

CREATE TABLE public.doctor_payment_methods (
    id bigint NOT NULL,
    doctor_id integer NOT NULL,
    method character varying(30) NOT NULL,
    account_title character varying(150),
    account_number character varying(100),
    iban character varying(50),
    bank_name character varying(120),
    instructions text,
    is_enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT doctor_payment_method_type_check CHECK (((method)::text = ANY ((ARRAY['easypaisa'::character varying, 'jazzcash'::character varying, 'bank_transfer'::character varying, 'cash'::character varying])::text[])))
);

CREATE SEQUENCE public.doctor_payment_methods_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.doctor_payment_methods_id_seq OWNED BY public.doctor_payment_methods.id;

CREATE TABLE public.doctors (
    id integer NOT NULL,
    user_id integer NOT NULL,
    specialization_id integer,
    area_id integer,
    qualification character varying(200),
    experience integer DEFAULT 0,
    consultation_fee numeric(10,2) DEFAULT 0,
    clinic_name character varying(200),
    address text,
    bio text,
    profile_image text,
    is_verified boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.doctors_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.doctors_id_seq OWNED BY public.doctors.id;

CREATE TABLE public.guest_otp_verifications (
    id bigint NOT NULL,
    phone character varying(25) NOT NULL,
    otp_hash text NOT NULL,
    purpose character varying(40) DEFAULT 'appointment_booking'::character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    attempt_count smallint DEFAULT 0 NOT NULL,
    max_attempts smallint DEFAULT 5 NOT NULL,
    verified_at timestamp with time zone,
    consumed_at timestamp with time zone,
    request_ip inet,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT guest_otp_attempts_check CHECK ((attempt_count >= 0)),
    CONSTRAINT guest_otp_max_attempts_check CHECK ((max_attempts > 0)),
    CONSTRAINT guest_otp_purpose_check CHECK (((purpose)::text = 'appointment_booking'::text))
);

CREATE SEQUENCE public.guest_otp_verifications_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.guest_otp_verifications_id_seq OWNED BY public.guest_otp_verifications.id;

CREATE TABLE public.notifications (
    id integer NOT NULL,
    user_id integer NOT NULL,
    title character varying(200) NOT NULL,
    message text NOT NULL,
    is_read boolean DEFAULT false,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.notifications_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.notifications_id_seq OWNED BY public.notifications.id;

CREATE TABLE public.patients (
    id integer NOT NULL,
    user_id integer NOT NULL,
    date_of_birth date,
    gender character varying(20),
    address text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.patients_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.patients_id_seq OWNED BY public.patients.id;

CREATE TABLE public.reviews (
    id integer NOT NULL,
    patient_id integer NOT NULL,
    doctor_id integer NOT NULL,
    rating integer NOT NULL,
    comment text,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
    appointment_id integer NOT NULL,
    CONSTRAINT reviews_rating_check CHECK (((rating >= 1) AND (rating <= 5)))
);

CREATE SEQUENCE public.reviews_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.reviews_id_seq OWNED BY public.reviews.id;

CREATE TABLE public.schema_migrations (
    migration_name character varying(100) NOT NULL,
    applied_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    created_objects jsonb NOT NULL,
    execution_summary jsonb
);

COMMENT ON TABLE public.schema_migrations IS 'Tracks Doctor Markaz schema migrations and object provenance for safe rollback.';

CREATE TABLE public.specializations (
    id integer NOT NULL,
    name character varying(100) NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.specializations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.specializations_id_seq OWNED BY public.specializations.id;

CREATE TABLE public.users (
    id integer NOT NULL,
    name character varying(100) NOT NULL,
    email character varying(150),
    phone character varying(20) NOT NULL,
    password character varying(255) NOT NULL,
    role character varying(20) DEFAULT 'patient'::character varying NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP
);

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;

-- ============================================================================
-- 2. Sequence Defaults
-- ============================================================================

ALTER TABLE ONLY public.appointment_payments ALTER COLUMN id SET DEFAULT nextval('public.appointment_payments_id_seq'::regclass);
ALTER TABLE ONLY public.appointments ALTER COLUMN id SET DEFAULT nextval('public.appointments_id_seq'::regclass);
ALTER TABLE ONLY public.areas ALTER COLUMN id SET DEFAULT nextval('public.areas_id_seq'::regclass);
ALTER TABLE ONLY public.doctor_availability ALTER COLUMN id SET DEFAULT nextval('public.doctor_availability_id_seq'::regclass);
ALTER TABLE ONLY public.doctor_daily_queues ALTER COLUMN id SET DEFAULT nextval('public.doctor_daily_queues_id_seq'::regclass);
ALTER TABLE ONLY public.doctor_payment_methods ALTER COLUMN id SET DEFAULT nextval('public.doctor_payment_methods_id_seq'::regclass);
ALTER TABLE ONLY public.doctors ALTER COLUMN id SET DEFAULT nextval('public.doctors_id_seq'::regclass);
ALTER TABLE ONLY public.guest_otp_verifications ALTER COLUMN id SET DEFAULT nextval('public.guest_otp_verifications_id_seq'::regclass);
ALTER TABLE ONLY public.notifications ALTER COLUMN id SET DEFAULT nextval('public.notifications_id_seq'::regclass);
ALTER TABLE ONLY public.patients ALTER COLUMN id SET DEFAULT nextval('public.patients_id_seq'::regclass);
ALTER TABLE ONLY public.reviews ALTER COLUMN id SET DEFAULT nextval('public.reviews_id_seq'::regclass);
ALTER TABLE ONLY public.specializations ALTER COLUMN id SET DEFAULT nextval('public.specializations_id_seq'::regclass);
ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);

-- ============================================================================
-- 3. Primary Keys & Unique Constraints
-- ============================================================================

ALTER TABLE ONLY public.appointment_payments
    ADD CONSTRAINT appointment_payments_appointment_id_key UNIQUE (appointment_id);

ALTER TABLE ONLY public.appointment_payments
    ADD CONSTRAINT appointment_payments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.areas
    ADD CONSTRAINT areas_name_key UNIQUE (name);

ALTER TABLE ONLY public.areas
    ADD CONSTRAINT areas_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.doctor_availability
    ADD CONSTRAINT doctor_availability_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.doctor_daily_queues
    ADD CONSTRAINT doctor_daily_queues_doctor_id_queue_date_key UNIQUE (doctor_id, queue_date);

ALTER TABLE ONLY public.doctor_daily_queues
    ADD CONSTRAINT doctor_daily_queues_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.doctor_payment_methods
    ADD CONSTRAINT doctor_payment_methods_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.guest_otp_verifications
    ADD CONSTRAINT guest_otp_verifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_appointment_id_key UNIQUE (appointment_id);

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (migration_name);

ALTER TABLE ONLY public.specializations
    ADD CONSTRAINT specializations_name_key UNIQUE (name);

ALTER TABLE ONLY public.specializations
    ADD CONSTRAINT specializations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_email_key UNIQUE (email);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_phone_key UNIQUE (phone);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

-- ============================================================================
-- 4. Indexes
-- ============================================================================

CREATE INDEX appointment_payments_status_idx ON public.appointment_payments USING btree (status);

CREATE UNIQUE INDEX appointments_booking_reference_unique ON public.appointments USING btree (booking_reference) WHERE (booking_reference IS NOT NULL);

CREATE INDEX doctor_payment_methods_doctor_idx ON public.doctor_payment_methods USING btree (doctor_id);

CREATE UNIQUE INDEX doctor_payment_methods_doctor_method_unique ON public.doctor_payment_methods USING btree (doctor_id, method);

CREATE INDEX guest_otp_phone_created_idx ON public.guest_otp_verifications USING btree (phone, created_at DESC);

CREATE INDEX idx_doctor_daily_queues_lookup ON public.doctor_daily_queues USING btree (doctor_id, queue_date);

CREATE UNIQUE INDEX unique_active_doctor_appointment ON public.appointments USING btree (doctor_id, appointment_date, appointment_time) WHERE ((status)::text = ANY ((ARRAY['pending'::character varying, 'confirmed'::character varying])::text[]));

CREATE UNIQUE INDEX unique_doctor_date_token ON public.appointments USING btree (doctor_id, appointment_date, token_number) WHERE (token_number IS NOT NULL);

-- ============================================================================
-- 5. Foreign Keys (Preserving exact historical ON DELETE rules)
-- ============================================================================

ALTER TABLE ONLY public.appointment_payments
    ADD CONSTRAINT appointment_payments_appointment_id_fkey FOREIGN KEY (appointment_id) REFERENCES public.appointments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.appointment_payments
    ADD CONSTRAINT appointment_payments_doctor_payment_method_id_fkey FOREIGN KEY (doctor_payment_method_id) REFERENCES public.doctor_payment_methods(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.appointment_payments
    ADD CONSTRAINT appointment_payments_verified_by_fkey FOREIGN KEY (verified_by) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.appointments
    ADD CONSTRAINT appointments_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.doctor_availability
    ADD CONSTRAINT doctor_availability_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.doctor_daily_queues
    ADD CONSTRAINT doctor_daily_queues_current_appointment_id_fkey FOREIGN KEY (current_appointment_id) REFERENCES public.appointments(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.doctor_daily_queues
    ADD CONSTRAINT doctor_daily_queues_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.doctor_payment_methods
    ADD CONSTRAINT doctor_payment_methods_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_area_id_fkey FOREIGN KEY (area_id) REFERENCES public.areas(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_specialization_id_fkey FOREIGN KEY (specialization_id) REFERENCES public.specializations(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.doctors
    ADD CONSTRAINT doctors_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.patients
    ADD CONSTRAINT patients_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_appointment_id_fkey FOREIGN KEY (appointment_id) REFERENCES public.appointments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES public.doctors(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.reviews
    ADD CONSTRAINT reviews_patient_id_fkey FOREIGN KEY (patient_id) REFERENCES public.patients(id) ON DELETE CASCADE;

-- ============================================================================
-- 6. Historical Baseline Migration Record (Verified from schema_migrations)
-- ============================================================================

INSERT INTO public.schema_migrations (
    migration_name,
    applied_at,
    created_objects,
    execution_summary
)
VALUES (
    'task6_phase1_area_coordinates',
    '2026-11-23 06:46:54.850507+00'::timestamptz,
    '{
      "columns_created": ["latitude", "longitude"],
      "area_coordinates": [
        {"id": 1, "name": "Peshawar", "written_lat": 34.000600, "written_lng": 71.536900, "original_lat": null, "original_lng": null},
        {"id": 2, "name": "Charsadda", "written_lat": 34.150000, "written_lng": 71.733300, "original_lat": null, "original_lng": null},
        {"id": 3, "name": "Nowshera", "written_lat": 34.015300, "written_lng": 71.974700, "original_lat": null, "original_lng": null},
        {"id": 4, "name": "Mardan", "written_lat": 34.195600, "written_lng": 72.055800, "original_lat": null, "original_lng": null},
        {"id": 5, "name": "Shabqadar", "written_lat": 34.205300, "written_lng": 71.583100, "original_lat": null, "original_lng": null},
        {"id": 6, "name": "Tangi", "written_lat": 34.300000, "written_lng": 71.653900, "original_lat": null, "original_lng": null},
        {"id": 7, "name": "Utmanzai", "written_lat": 34.194700, "written_lng": 71.765600, "original_lat": null, "original_lng": null},
        {"id": 8, "name": "Rajjar", "written_lat": 34.170300, "written_lng": 71.755000, "original_lat": null, "original_lng": null},
        {"id": 9, "name": "Prang", "written_lat": 34.138900, "written_lng": 71.736400, "original_lat": null, "original_lng": null},
        {"id": 10, "name": "Tarnab", "written_lat": 34.220000, "written_lng": 71.680800, "original_lat": null, "original_lng": null}
      ],
      "constraints_created": ["check_coordinates_pair", "check_latitude_range", "check_longitude_range"]
    }'::jsonb,
    '{
      "inserted_count": 10,
      "columns_created": ["latitude", "longitude"],
      "constraints_created": ["check_coordinates_pair", "check_latitude_range", "check_longitude_range"],
      "already_matching_count": 0
    }'::jsonb
)
ON CONFLICT (migration_name) DO NOTHING;

COMMIT;
