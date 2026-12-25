const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const pg = require("pg");

const familyMemberModel = require("../models/familyMemberModel");
const medicalRecordModel = require("../models/medicalRecordModel");
const prescriptionModel = require("../models/prescriptionModel");
const appointmentModel = require("../models/appointmentModel");

const DISPOSABLE_DB = "doctor_markaz_phase7b_pg_test";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));
  const cfg = {
    host: parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1",
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD ? parsed.DB_PASSWORD.trim().replace(/^["']|["']$/g, "") : undefined,
  };
  if (!["127.0.0.1", "localhost", "::1"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function readMigration(filename) {
  return fs.readFileSync(path.join(__dirname, "..", "migrations", filename), "utf8");
}

test("Phase 7B Migration, Idempotency & Models Suite on Disposable Local PostgreSQL", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();

  let testPool;

  t.after(async () => {
    if (testPool) {
      await testPool.end().catch(() => {});
    }
    const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  });

  try {
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
  } finally {
    await adminClient.end();
  }

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 5 });

  // Bootstrap clean baseline + Phases 1-6 migrations
  await testPool.query(readMigration("000_baseline_schema.sql"));
  await testPool.query(readMigration("add_video_consultation_columns.sql"));
  await testPool.query(readMigration("add_notification_system_columns.sql"));
  await testPool.query(readMigration("add_doctor_verification_workflow.sql"));
  await testPool.query(readMigration("add_live_availability_queue_controls.sql"));
  await testPool.query(readMigration("add_phase3_payments_and_fee_snapshots.sql"));
  await testPool.query(readMigration("add_phase4_verification_trust_enhancements.sql"));
  await testPool.query(readMigration("add_phase5_webrtc_consultation_lifecycle.sql"));

  // Seed sample historical data BEFORE running Phase 7 migration
  await testPool.query(`
    INSERT INTO areas (id, name) VALUES (1, 'Hayatabad');
    INSERT INTO specializations (id, name) VALUES (1, 'General Physician');
    INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Dr.Tariq', 'dr1@example.pk', '03001110001', 'hash', 'doctor'),
      (2, 'Dr.Sana', 'dr2@example.pk', '03001110002', 'hash', 'doctor'),
      (3, 'Ali Patient', 'p1@example.pk', '03001110003', 'hash', 'patient'),
      (4, 'Zara Patient', 'p2@example.pk', '03001110004', 'hash', 'patient');
    INSERT INTO patients (id, user_id, gender) VALUES
      (1, 3, 'male'),
      (2, 4, 'female');
    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified, verification_status, pmdc_number)
    VALUES
      (1, 1, 1, 1, 'MBBS, FCPS', 10, 1500, 'Hayatabad Clinic', 'Phase 4 Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-70001-P'),
      (2, 2, 1, 1, 'MBBS', 6, 1000, 'Saddar Care', 'Saddar, Peshawar', TRUE, 'approved', 'PMDC-70002-P');
    INSERT INTO appointments (id, patient_id, doctor_id, appointment_date, appointment_time, status, consultation_fee)
    VALUES
      (10, 1, 1, '2026-12-20', '10:00:00', 'confirmed', 1500),
      (11, 2, 2, '2026-12-20', '11:00:00', 'completed', 1000);
    SELECT setval('users_id_seq', 20);
    SELECT setval('patients_id_seq', 20);
    SELECT setval('doctors_id_seq', 20);
    SELECT setval('appointments_id_seq', 20);
  `);

  const phase7Sql = readMigration("add_phase7_medical_records_prescriptions_family.sql");
  const rxVersionSql = readMigration("add_prescription_version_history.sql");

  // Run migration first time AND re-run for strict idempotency
  await testPool.query(phase7Sql);
  await testPool.query(phase7Sql);
  await testPool.query(rxVersionSql);
  await testPool.query(rxVersionSql);

  await t.test("1. All Phase 7 tables, columns, indexes, trigger, migration record, and idempotency succeed", async () => {
    const tblRes = await testPool.query(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN (
          'patient_family_members',
          'medical_records',
          'prescriptions',
          'prescription_items',
          'medical_access_audit_logs'
        )
      ORDER BY tablename
    `);
    assert.equal(tblRes.rows.length, 5);

    const apptCol = await testPool.query(`
      SELECT udt_name, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'appointments' AND column_name = 'family_member_id'
    `);
    assert.equal(apptCol.rows[0].udt_name, "int8");
    assert.equal(apptCol.rows[0].is_nullable, "YES");

    const idxRes = await testPool.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN (
          'idx_family_members_patient_active',
          'idx_appointments_family_member_id',
          'idx_medical_records_patient_date',
          'idx_medical_records_family',
          'idx_medical_records_appointment',
          'idx_prescriptions_patient_created',
          'idx_prescriptions_doctor_created',
          'idx_prescription_items_rx_sort',
          'idx_medical_audit_patient_created',
          'idx_medical_audit_actor_created',
          'idx_medical_audit_resource'
        )
    `);
    assert.equal(idxRes.rows.length, 11);

    const trigRes = await testPool.query(`
      SELECT tgname, tgenabled::text AS enabled
      FROM pg_trigger
      WHERE tgname = 'trg_prevent_medical_audit_mutation' AND NOT tgisinternal
    `);
    assert.equal(trigRes.rows.length, 1);
    assert.equal(trigRes.rows[0].enabled, "O");

    const migRes = await testPool.query(
      `SELECT migration_name FROM public.schema_migrations WHERE migration_name = 'add_phase7_medical_records_prescriptions_family'`
    );
    assert.equal(migRes.rows.length, 1);

    // Existing historical appointment row remains intact
    const existingAppt = await testPool.query(
      `SELECT id, patient_id, doctor_id, status, family_member_id FROM public.appointments WHERE id = 10`
    );
    assert.equal(existingAppt.rows[0].patient_id, 1);
    assert.equal(existingAppt.rows[0].family_member_id, null);
  });

  await t.test("2. Cross-patient family_member_id references and invalid enum/check values are rejected at DB & model layers", async () => {
    const memberP1 = await familyMemberModel.createMember(
      {
        patientId: 1,
        fullName: "Bilal Ali",
        relationship: "child",
        dateOfBirth: "2018-05-12",
        gender: "male",
        bloodGroup: "O+",
        consentConfirmed: true,
      },
      testPool
    );
    const memberP2 = await familyMemberModel.createMember(
      {
        patientId: 2,
        fullName: "Omar Khan",
        relationship: "spouse",
        gender: "male",
        consentConfirmed: true,
      },
      testPool
    );
    assert.ok(memberP1.id);
    assert.ok(memberP2.id);

    // Direct SQL cross-patient link attempts must fail via composite FK (SQLSTATE 23503)
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.medical_records (patient_id, family_member_id, uploaded_by_user_id, record_type, title)
           VALUES (1, $1, 3, 'lab_report', 'Cross-Patient Bypass')`,
          [memberP2.id]
        ),
      (err) => err.code === "23503"
    );

    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.appointments (patient_id, doctor_id, appointment_date, appointment_time, status, family_member_id)
           VALUES (1, 1, '2026-12-22', '12:00:00', 'pending', $1)`,
          [memberP2.id]
        ),
      (err) => err.code === "23503"
    );

    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.prescriptions (appointment_id, doctor_id, patient_id, family_member_id, doctor_name_snapshot, patient_name_snapshot)
           VALUES (10, 1, 1, $1, 'Dr.Tariq', 'Ali')`,
          [memberP2.id]
        ),
      (err) => err.code === "23503"
    );

    // Model-level cross-patient ownership check rejects cleanly with 403
    const client = await testPool.connect();
    try {
      await assert.rejects(
        () =>
          medicalRecordModel.createRecord(
            {
              patientId: 1,
              familyMemberId: memberP2.id,
              uploadedByUserId: 3,
              recordType: "lab_report",
              title: "Unauthorized Family Link",
            },
            client
          ),
        (err) => err.statusCode === 403
      );
    } finally {
      client.release();
    }

    // Invalid CHECK values rejected (23514)
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.medical_records (patient_id, uploaded_by_user_id, record_type, title)
           VALUES (1, 3, 'invalid_type', 'Bad Type')`
        ),
      (err) => err.code === "23514"
    );
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.medical_records (patient_id, uploaded_by_user_id, record_type, title, storage_provider)
           VALUES (1, 3, 'lab_report', 'Partial File Meta', 'local_private')`
        ),
      (err) => err.code === "23514"
    );
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.prescriptions (appointment_id, doctor_id, patient_id, doctor_name_snapshot, patient_name_snapshot, status)
           VALUES (10, 1, 1, 'Dr.Tariq', 'Ali', 'signed_by_ai')`
        ),
      (err) => err.code === "23514"
    );
  });

  await t.test("3. Family, medical records (note-only + file), doctor scope isolation, appointmentModel compatibility & prescriptions work cleanly", async () => {
    const listedP1 = await familyMemberModel.listByPatientId(1, {}, testPool);
    assert.equal(listedP1.total, 1);
    const childMember = listedP1.members[0];

    // appointmentModel backward-compatible booking (runs inside transaction just like appointmentService)
    const apptClient = await testPool.connect();
    let selfAppt;
    let familyAppt;
    try {
      await apptClient.query("BEGIN");
      selfAppt = await appointmentModel.createAppointment(
        {
          patientId: 1,
          doctorId: 1,
          appointmentDate: "2026-12-23",
          appointmentTime: "10:30:00",
          reason: "Self checkup",
          assignedToken: "2",
          consultationMode: "in_person",
          videoProvider: "webrtc_p2p",
          includeConsultationFee: true,
          consultationFee: 1500,
        },
        apptClient
      );
      familyAppt = await appointmentModel.createAppointment(
        {
          patientId: 1,
          doctorId: 1,
          familyMemberId: childMember.id,
          appointmentDate: "2026-12-23",
          appointmentTime: "11:00:00",
          reason: "Child fever",
          assignedToken: "3",
          consultationMode: "in_person",
          videoProvider: "webrtc_p2p",
          includeConsultationFee: true,
          consultationFee: 1500,
        },
        apptClient
      );
      await apptClient.query("COMMIT");
    } finally {
      apptClient.release();
    }
    assert.ok(selfAppt.id);
    assert.equal(Number(familyAppt.family_member_id), Number(childMember.id));

    await testPool.query(`UPDATE public.appointments SET status = 'confirmed' WHERE id = $1`, [
      familyAppt.id,
    ]);

    const patientAppts = await appointmentModel.listByPatientUserId(3, testPool);
    assert.ok(patientAppts.some((a) => a.id === familyAppt.id && Number(a.family_member_id) === Number(childMember.id)));

    // Create note-only record for Self, shared file record for Child, and unshared record for Child
    const client = await testPool.connect();
    let selfNoteRec;
    let childSharedRec;
    let childPrivateRec;
    try {
      await client.query("BEGIN");
      selfNoteRec = await medicalRecordModel.createRecord(
        {
          patientId: 1,
          familyMemberId: null,
          appointmentId: 10,
          uploadedByUserId: 3,
          recordType: "vital_summary",
          title: "BP Log Dec",
          notes: "120/80 mmHg",
          shareWithDoctors: true,
        },
        client
      );
      childSharedRec = await medicalRecordModel.createRecord(
        {
          patientId: 1,
          familyMemberId: childMember.id,
          uploadedByUserId: 3,
          recordType: "lab_report",
          title: "CBC Report",
          recordDate: "2026-12-10",
          storageProvider: "local_private",
          storageKey: "secret-internal-key-cbc.jpg",
          resourceType: "image",
          mimeType: "image/jpeg",
          originalFilename: "cbc.jpg",
          fileSizeBytes: 2048,
          shareWithDoctors: true,
        },
        client
      );
      childPrivateRec = await medicalRecordModel.createRecord(
        {
          patientId: 1,
          familyMemberId: childMember.id,
          uploadedByUserId: 3,
          recordType: "other",
          title: "Private Note Not Shared",
          notes: "Keep private",
          shareWithDoctors: false,
        },
        client
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }

    assert.equal(selfNoteRec.has_file, false);
    assert.equal(childSharedRec.has_file, true);
    // Safe DTO must NOT expose storage_key or storage_provider
    assert.equal(childSharedRec.storage_key, undefined);
    assert.equal(childSharedRec.storage_provider, undefined);

    const ownedList = await medicalRecordModel.listByPatient(
      { patientId: 1, familyMemberScope: "member", familyMemberId: childMember.id },
      testPool
    );
    assert.equal(ownedList.total, 2);
    assert.equal(ownedList.records[0].storage_key, undefined);

    // Doctor treating Self (appointment 10) sees ONLY Self's shared record — NOT Child's records
    const docSelfView = await medicalRecordModel.listAuthorizedForDoctorAppointment(
      { doctorId: 1, appointmentId: 10 },
      testPool
    );
    assert.deepEqual(
      docSelfView.records.map((r) => r.id),
      [selfNoteRec.id]
    );

    // Doctor treating Child (familyAppt) sees ONLY Child's shared record (excludes Self and unshared)
    const docChildView = await medicalRecordModel.listAuthorizedForDoctorAppointment(
      { doctorId: 1, appointmentId: familyAppt.id },
      testPool
    );
    assert.deepEqual(
      docChildView.records.map((r) => r.id),
      [childSharedRec.id]
    );
    assert.ok(childPrivateRec.id);

    // File descriptor checks scope & returns private storage fields strictly for authorized call
    assert.equal(
      await medicalRecordModel.findFileDescriptorForDoctorAppointment(
        { doctorId: 1, appointmentId: 10, recordId: childSharedRec.id },
        testPool
      ),
      null
    );
    const authorizedDesc = await medicalRecordModel.findFileDescriptorForDoctorAppointment(
      { doctorId: 1, appointmentId: familyAppt.id, recordId: childSharedRec.id },
      testPool
    );
    assert.equal(authorizedDesc.storage_key, "secret-internal-key-cbc.jpg");

    // Prescription creation, uniqueness, amendment, RESTRICT preservation & audit log immutability
    const rxClient = await testPool.connect();
    let rx;
    try {
      await rxClient.query("BEGIN");
      rx = await prescriptionModel.createWithItems(
        {
          appointmentId: familyAppt.id,
          doctorId: 1,
          patientId: 1,
          familyMemberId: childMember.id,
          snapshots: {
            doctorName: "Dr.Tariq",
            doctorPmdc: "PMDC-70001-P",
            doctorQualification: "MBBS, FCPS",
            clinicName: "Hayatabad Clinic",
            clinicAddress: "Phase 4 Hayatabad, Peshawar",
            patientName: "Bilal Ali",
            patientAgeYears: 8,
            patientGender: "male",
          },
          clinical: {
            chiefComplaint: "Mild fever",
            diagnosis: "Viral URI",
            vitalsJson: { temp_f: "100.4" },
            generalInstructions: "Hydration and rest",
          },
          items: [
            {
              medicineName: "Paracetamol Syrup 120mg/5ml",
              dosage: "5 ml",
              frequency: "Every 6 hours if fever",
              duration: "3 days",
              timingInstruction: "After meal",
            },
          ],
          actorUserId: 1,
        },
        rxClient
      );
      await rxClient.query("COMMIT");
    } finally {
      rxClient.release();
    }
    assert.equal(rx.items.length, 1);
    assert.equal(rx.status, "issued");

    // Duplicate prescription for same appointment rejected (UNIQUE -> 23505)
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.prescriptions (appointment_id, doctor_id, patient_id, doctor_name_snapshot, patient_name_snapshot)
           VALUES ($1, 1, 1, 'Dr.Tariq', 'Bilal Ali')`,
          [familyAppt.id]
        ),
      (err) => err.code === "23505"
    );

    // Appointment deletion with issued prescription blocked (ON DELETE RESTRICT -> 23001/23503)
    await assert.rejects(
      () => testPool.query(`DELETE FROM public.appointments WHERE id = $1`, [familyAppt.id]),
      (err) => err.code === "23001" || err.code === "23503"
    );

    // Deactivating family member preserves historical appointment and prescription cleanly
    const deactivated = await familyMemberModel.deactivateOwnedMember(
      { memberId: childMember.id, patientId: 1 },
      testPool
    );
    assert.equal(deactivated.is_active, false);

    // Primary patient can still read/print prescription even after member deactivation (if can_view_records=true)
    const patRx = await prescriptionModel.findByIdForPatient(
      { prescriptionId: rx.id, patientId: 1 },
      testPool
    );
    assert.equal(patRx.doctor_pmdc_snapshot, "PMDC-70001-P");
    assert.equal(patRx.items[0].medicine_name, "Paracetamol Syrup 120mg/5ml");

    // Audit log rows cannot be modified or deleted (trg_prevent_medical_audit_mutation)
    const auditList = await medicalRecordModel.listAuditLogsByPatient(1, {}, testPool);
    assert.ok(auditList.total >= 2);
    await assert.rejects(
      () =>
        testPool.query(`UPDATE public.medical_access_audit_logs SET action = 'viewed' WHERE id = $1`, [
          auditList.logs[0].id,
        ]),
      /immutable/i
    );
    await assert.rejects(
      () =>
        testPool.query(`DELETE FROM public.medical_access_audit_logs WHERE id = $1`, [
          auditList.logs[0].id,
        ]),
      /immutable/i
    );

    // Direct pool transaction helper + update/soft-delete + prescription amendment preserve snapshots
    const directRec = await medicalRecordModel.createRecord(
      {
        patientId: 1,
        uploadedByUserId: 3,
        recordType: "other",
        title: "Temp Note",
        shareWithDoctors: true,
      },
      testPool
    );
    const updatedRec = await medicalRecordModel.updateOwnedRecord(
      {
        recordId: directRec.id,
        patientId: 1,
        recordType: "vital_summary",
        title: "Updated BP Note",
        notes: "118/78",
        shareWithDoctors: false,
        actorUserId: 3,
      },
      testPool
    );
    assert.equal(updatedRec.share_with_doctors, false);
    const softDeleted = await medicalRecordModel.softDeleteOwnedRecord(
      { recordId: directRec.id, patientId: 1, actorUserId: 3 },
      testPool
    );
    assert.equal(softDeleted.is_deleted, true);
    assert.equal(
      await medicalRecordModel.findOwnedById({ recordId: directRec.id, patientId: 1 }, testPool),
      null
    );

    const amendedRx = await prescriptionModel.amendWithItems(
      {
        prescriptionId: rx.id,
        doctorId: 1,
        clinical: {
          chiefComplaint: "Mild fever",
          diagnosis: "Viral URI (resolved check)",
          vitalsJson: { temp_f: "99.8" },
          generalInstructions: "Continue hydration",
        },
        items: [
          {
            medicineName: "Paracetamol Syrup 120mg/5ml",
            dosage: "5 ml",
            frequency: "Every 8 hours PRN",
            duration: "2 days",
          },
        ],
        actorUserId: 1,
      },
      testPool
    );
    assert.equal(amendedRx.status, "amended");
    assert.equal(amendedRx.doctor_pmdc_snapshot, "PMDC-70001-P");
    assert.equal(amendedRx.items[0].duration, "2 days");
  });
});
