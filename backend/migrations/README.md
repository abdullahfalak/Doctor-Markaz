# Doctor Markaz — Database Migrations Guide

> **Fresh Empty Database Bootstrap Available via `000_baseline_schema.sql` (NOT Idempotent)**
> **Neon Parity Status: NOT VERIFIED** — Live Neon production/staging schema parity has **not** been inspected or verified. Always audit a cloned Neon branch (`schema_migrations`, duplicate/constraint pre-checks) before applying any unapplied migration.

---

## 1. Current Migration Inventory (`backend/migrations/`)

There is **1** baseline bootstrap script plus **10** incremental SQL migrations in `backend/migrations/`:

**Baseline Bootstrap (Fresh Empty DB Only):**
- `000_baseline_schema.sql`

**Incremental Migrations (9 Files):**
1. `add_video_consultation_columns.sql`
2. `add_notification_system_columns.sql`
3. `add_doctor_verification_workflow.sql`
4. `add_live_availability_queue_controls.sql`
5. `add_phase3_payments_and_fee_snapshots.sql`
6. `add_phase4_verification_trust_enhancements.sql`
7. `add_phase5_webrtc_consultation_lifecycle.sql`
8. `add_phase7_medical_records_prescriptions_family.sql`
9. `add_prescription_version_history.sql`
10. `add_phase8_healthcare_marketplace.sql`

> **Important:** There is no automated migration runner CLI in `backend/package.json`. Existing files must **not** be executed blindly in alphabetical order.

---

## 2. Baseline Schema (`000_baseline_schema.sql`) & Rules

- **NOT Idempotent — Fresh Empty Database Only:** `000_baseline_schema.sql` uses strict `CREATE TABLE`, `CREATE SEQUENCE`, `ALTER TABLE ... ADD CONSTRAINT`, and `CREATE INDEX` statements preserving exact historical definitions. **Do NOT run `000_baseline_schema.sql` against an already-initialized database** (such as local `doctor_markaz` or an existing Neon database); it is intended solely to bootstrap a clean empty PostgreSQL database.
- **14 Baseline Tables Created:**
  - `public.users` (`token_version` intentionally absent; handled defensively via `to_jsonb(u)->>'token_version'` in `userModel.js`)
  - `public.patients`
  - `public.areas` (includes `latitude`, `longitude`, coordinate check constraints, and Task 6 comments)
  - `public.specializations`
  - `public.doctors`
  - `public.doctor_availability`
  - `public.appointments` (includes `guest_name`, `guest_phone`, `token_number`, `queue_status`, `appointments_patient_or_guest_check`, and partial unique slot/token/reference indexes)
  - `public.doctor_daily_queues`
  - `public.reviews`
  - `public.notifications`
  - `public.guest_otp_verifications`
  - `public.doctor_payment_methods`
  - `public.appointment_payments`
  - `public.schema_migrations`
- **Historical Migration Record Preserved:** `000_baseline_schema.sql` records the verified historical `task6_phase1_area_coordinates` entry (`2026-11-23 06:46:54.850507+00`) in `public.schema_migrations`.
- **Important Historical Schema Differences Preserved vs Migration Fallbacks:**
  - **Payment Foreign Keys (`ON DELETE RESTRICT`):** In the verified baseline (and upgraded local `doctor_markaz`), `doctor_payment_methods.doctor_id`, `appointment_payments.doctor_payment_method_id`, `appointment_payments.verified_by`, and `appointment_payments.appointment_id` use `ON DELETE RESTRICT`. By contrast, `add_phase3_payments_and_fee_snapshots.sql`'s `CREATE TABLE IF NOT EXISTS` fallback for uninitialized tables specifies `ON DELETE CASCADE` (`doctor_payment_methods.doctor_id`) and `ON DELETE SET NULL` (`doctor_payment_method_id`, `verified_by`). Active code (`adminService.deleteDoctor`) explicitly preserves financial history with HTTP `409 Conflict`.
  - **Historical Column Lengths:** `doctor_payment_methods.iban` is `character varying(50)` (`add_phase3` fallback: `varchar(64)`) and `schema_migrations.migration_name` is `character varying(100)` (`add_phase3` fallback: `varchar(255)`).

---

## 3. Safe Dependency Execution Order (Incremental Migrations `1 → 9`)

Do **NOT** execute these scripts alphabetically. Alphabetical sorting runs `add_doctor_verification_workflow.sql` before `add_video_consultation_columns.sql` (causing `add_phase5_webrtc_consultation_lifecycle.sql` to run before `video_provider` / `video_call_status` exist) and runs `add_prescription_version_history.sql` after `add_phase7_medical_records_prescriptions_family.sql` only by coincidence while scrambling Phase 1–5 dependencies.

Run strictly in this order (`0` on fresh empty DBs only; `1 → 9` on baseline/existing DBs for unapplied files):

0. *(Fresh empty DB only)* `000_baseline_schema.sql` — creates all 14 baseline tables, `public.schema_migrations`, and records `task6_phase1_area_coordinates`.
1. `add_video_consultation_columns.sql` — adds `doctors.supports_video` and `appointments.consultation_mode`, `video_provider`, `video_room_name`, `video_call_status`, `video_started_at`, `video_ended_at` + unique index `idx_appointments_video_room_name`.
2. `add_notification_system_columns.sql` — adds `notifications.type`, `appointment_id`, `dedup_key` + unique/lookup indexes.
3. `add_doctor_verification_workflow.sql` — adds PMDC & verification columns/constraints (`doctors_verification_status_check`, `doctors_user_id_unique`, `idx_doctors_pmdc_number_unique`) and creates `doctor_verification_documents` and `doctor_verification_audit_logs`.
4. `add_live_availability_queue_controls.sql` — adds `doctors.accepting_appointments`, `avg_consultation_minutes` + `CHECK (5..120)`.
5. `add_phase3_payments_and_fee_snapshots.sql` — ensures `public.schema_migrations` (`IF NOT EXISTS`), adds & backfills `appointments.consultation_fee`, ensures `doctor_payment_methods` & `appointment_payments`, creates `payment_transactions`.
6. `add_phase4_verification_trust_enhancements.sql` — *(depends on #3)* adds `requested_documents` & `verification_feedback`, expands `doctors_verification_status_check`, installs update-blocking trigger `trg_prevent_verif_audit_update` on `doctor_verification_audit_logs`.
7. `add_phase5_webrtc_consultation_lifecycle.sql` — *(depends on #1)* sets default `appointments.video_provider = 'webrtc_p2p'`, adds `video_patient_waiting_at`, `video_doctor_ready_at`, `video_last_connection_error`, and `appointments_video_call_status_check`.
8. `add_phase7_medical_records_prescriptions_family.sql` — *(depends on baseline `patients`, `appointments`, `users`, `doctors`)* creates `patient_family_members` (with composite unique `(id, patient_id)`), adds `appointments.family_member_id` + `appointments_family_member_owner_fkey`, creates `medical_records`, `prescriptions` (1 per `appointment_id`, snapshot columns, `prescriptions_family_member_owner_fkey`), `prescription_items`, and `medical_access_audit_logs` + append-only immutability trigger `trg_prevent_medical_audit_mutation`, and records migration tracking in `schema_migrations`.
9. `add_prescription_version_history.sql` — *(strictly depends on #8)* creates append-only `prescription_versions`, installs `trg_prevent_prescription_version_mutation` (`BEFORE UPDATE OR DELETE`), adds `version_number` & `is_current` + `idx_prescription_items_rx_current` to `prescription_items`, and records migration tracking in `schema_migrations`.
10. `add_phase8_healthcare_marketplace.sql` — *(depends on baseline + #8 + #9)* adds `prescribed_tests_json` & `prescription_items.strength`, creates marketplace partner tables (`pharmacies`, `pharmacy_medicines`, `pharmacy_orders`, `pharmacy_order_items`, `laboratories`, `laboratory_branches`, `laboratory_tests`, `laboratory_bookings`, `laboratory_booking_items`, `laboratory_reports`, `delivery_riders`, `delivery_assignments`, `patient_location_preferences`, `marketplace_partner_audit_logs`, `marketplace_complaints`), and records migration tracking in `schema_migrations`. (Created as pending additive SQL; not yet applied to local or remote databases.)

---

## 4. Idempotency, Transaction & Legacy Data Risks

- **Transaction safety:** `000_baseline_schema.sql` and all `9` incremental migrations execute inside `BEGIN; ... COMMIT;`.
- **Incremental idempotency:** Migrations `1 → 9` use `ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`, `CREATE [UNIQUE] INDEX IF NOT EXISTS`, `DROP TRIGGER IF EXISTS ... CREATE TRIGGER`, and `ON CONFLICT (migration_name) DO NOTHING` in `schema_migrations`.
- **Current Phase 7 Deployment Status:** Migrations `#8` and `#9` have been applied to the local development database (`doctor_markaz`), while **Neon staging/production remain unapplied** until explicitly authorized for staging/production rollout.
- **Legacy data hazards on existing DBs (e.g., Neon):**
  - If `add_doctor_verification_workflow.sql` runs on a database with duplicate `doctors.user_id` rows or duplicate non-empty `doctors.pmdc_number` values, `doctors_user_id_unique` or `idx_doctors_pmdc_number_unique` will abort the transaction.
  - `add_phase3`, `add_phase4`, and `add_phase5` drop and recreate `CHECK` constraints (`appointment_payment_method_check`, `appointment_payment_status_check`, `doctors_verification_status_check`, `appointments_video_call_status_check`), which will fail if legacy rows hold values outside the allowed sets.
  - `add_phase3` updates `appointments.consultation_fee` where `IS NULL` and backfills `appointment_payments.paid_at` where `status = 'paid' AND paid_at IS NULL`.
  - Migrations `#8` and `#9` install `BEFORE UPDATE OR DELETE` immutability triggers (`trg_prevent_medical_audit_mutation`, `trg_prevent_prescription_version_mutation`); any backfill or cleanup on `medical_access_audit_logs` or `prescription_versions` is blocked at the database level once written.
  - Always audit `SELECT migration_name, applied_at FROM public.schema_migrations ORDER BY applied_at;` on an isolated **Neon staging branch** first, never directly on production Neon.
