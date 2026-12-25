const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const DISPOSABLE_DB = "doctor_markaz_phase7d1_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7d1";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));
  const cfg = {
    host: parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1",
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD
      ? parsed.DB_PASSWORD.trim().replace(/^["']|["']$/g, "")
      : undefined,
  };
  if (!["127.0.0.1", "localhost", "::1"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function readMigration(filename) {
  return fs.readFileSync(path.join(__dirname, "..", "migrations", filename), "utf8");
}

function clearBackendRequireCache() {
  const backendRoot = path.join(__dirname, "..");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot)) {
      delete require.cache[key];
    }
  }
}

function loadAppAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  delete process.env.VERCEL;

  clearBackendRequireCache();

  const originalLoad = Module._load;
  Module._load = function (request) {
    if (request === "pg") {
      return {
        Pool: function DisposableTestPool() {
          return disposablePool;
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };

  try {
    return require("../app");
  } finally {
    Module._load = originalLoad;
  }
}

async function apiJson(baseUrl, urlPath, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test("Phase 7D.1 Immutable Prescription Version History & Database Integrity Suite", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  let createdByThisRun = false;
  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();
  try {
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
    createdByThisRun = true;
  } finally {
    await adminClient.end();
  }

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 10 });
  let server;

  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await testPool.end().catch(() => {});
    if (createdByThisRun) {
      const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
      try {
        await cleanupClient.connect();
        const dbCheck = await cleanupClient.query(
          `SELECT current_database() AS cur FROM pg_database WHERE datname = $1`,
          [DISPOSABLE_DB]
        );
        if (dbCheck.rowCount === 1 && dbCheck.rows[0].cur === "postgres") {
          await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
        }
      } finally {
        await cleanupClient.end().catch(() => {});
      }
    }
  });

  const dbIdentity = await testPool.query(`SELECT current_database() AS db_name`);
  assert.equal(dbIdentity.rows[0].db_name, DISPOSABLE_DB);

  // Bootstrap Phase 1-7B first so we can verify pre-migration data before applying 7D.1 migration
  for (const mig of [
    "000_baseline_schema.sql",
    "add_video_consultation_columns.sql",
    "add_notification_system_columns.sql",
    "add_doctor_verification_workflow.sql",
    "add_live_availability_queue_controls.sql",
    "add_phase3_payments_and_fee_snapshots.sql",
    "add_phase4_verification_trust_enhancements.sql",
    "add_phase5_webrtc_consultation_lifecycle.sql",
    "add_phase7_medical_records_prescriptions_family.sql",
  ]) {
    await testPool.query(readMigration(mig));
  }

  const passwordHash = await bcrypt.hash("VersionPass!7D1", 6);
  await testPool.query(`INSERT INTO areas (id, name) VALUES (1, 'Hayatabad')`);
  await testPool.query(`INSERT INTO specializations (id, name) VALUES (1, 'General Physician')`);
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (101, 'Dr.Tariq V1', 'dr1@example.pk', '03003330101', $1, 'doctor'),
      (102, 'Dr.Sana V2', 'dr2@example.pk', '03003330102', $1, 'doctor'),
      (103, 'Dr.Pending', 'dr3@example.pk', '03003330103', $1, 'doctor'),
      (201, 'Patient Ali', 'p1@example.pk', '03003330201', $1, 'patient'),
      (202, 'Patient Zara', 'p2@example.pk', '03003330202', $1, 'patient'),
      (301, 'Admin', 'admin@example.pk', '03003330301', $1, 'admin')`,
    [passwordHash]
  );
  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender) VALUES
      (201, 201, '1990-04-12', 'male'),
      (202, 202, '1993-07-20', 'female')`
  );
  await testPool.query(
    `INSERT INTO doctors (
       id, user_id, specialization_id, area_id, qualification, experience,
       consultation_fee, clinic_name, address, is_verified, verification_status, pmdc_number
     ) VALUES
       (101, 101, 1, 1, 'MBBS, FCPS', 11, 1500, 'Hayatabad Med', 'Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-90101-P'),
       (102, 102, 1, 1, 'MBBS', 5, 1200, 'Saddar Med', 'Saddar, Peshawar', TRUE, 'approved', 'PMDC-90102-P'),
       (103, 103, 1, 1, 'MBBS', 2, 800, 'Pending Med', 'Cantt, Peshawar', FALSE, 'pending', 'PMDC-90103-P')`
  );
  await testPool.query(
    `INSERT INTO patient_family_members (
       id, patient_id, full_name, relationship, gender, can_view_records, can_book_appointments, consent_confirmed
     ) VALUES
       (501, 201, 'Child Bilal', 'child', 'male', TRUE, TRUE, TRUE)`
  );
  await testPool.query(
    `INSERT INTO appointments (id, patient_id, doctor_id, family_member_id, appointment_date, appointment_time, status, token_number) VALUES
       (601, 201, 101, NULL, '2031-05-01', '09:00:00', 'confirmed', '1'),
       (602, 201, 101, 501,  '2031-05-01', '09:30:00', 'confirmed', '2'),
       (603, 201, 101, NULL, '2031-05-02', '10:00:00', 'confirmed', '1'),
       (604, 202, 102, NULL, '2031-05-02', '11:00:00', 'confirmed', '1'),
       (605, 201, 101, NULL, '2031-05-03', '11:30:00', 'confirmed', '1')`
  );

  // Seed one legacy pre-migration prescription + items BEFORE running add_prescription_version_history.sql
  await testPool.query(
    `INSERT INTO public.prescriptions (
       id, appointment_id, doctor_id, patient_id, family_member_id,
       doctor_name_snapshot, doctor_pmdc_snapshot, doctor_qualification_snapshot,
       clinic_name_snapshot, clinic_address_snapshot,
       patient_name_snapshot, patient_age_years, patient_gender,
       chief_complaint, diagnosis, vitals_json, clinical_notes, general_instructions,
       follow_up_date, status, issued_at
     ) VALUES (
       701, 603, 101, 201, NULL,
       'Dr.Tariq V1', 'PMDC-90101-P', 'MBBS, FCPS',
       'Hayatabad Med', 'Hayatabad, Peshawar',
       'Patient Ali', 36, 'male',
       'Pre-migration sore throat', 'Pre-migration pharyngitis', '{"temp_f":100.2}'::jsonb,
       'Pre-migration note', 'Salt water gargles', '2031-05-10', 'issued', CURRENT_TIMESTAMP
     )`
  );
  await testPool.query(
    `INSERT INTO public.prescription_items (
       prescription_id, sort_order, medicine_name, dosage, frequency, duration, route
     ) VALUES (
       701, 1, 'Legacy Azithromycin', '500mg', 'OD', '3 days', 'oral'
     )`
  );
  await testPool.query(`SELECT setval('prescriptions_id_seq', 800)`);
  await testPool.query(`SELECT setval('appointments_id_seq', 800)`);
  await testPool.query(`SELECT setval('patient_family_members_id_seq', 800)`);

  const versionMigSql = readMigration("add_prescription_version_history.sql");

  await t.test("Section 11: Migration Idempotency, Constraints, Triggers & Legacy Preservation", async () => {
    // 1 & 2. Run migration twice safely
    await testPool.query(versionMigSql);
    await testPool.query(versionMigSql);

    // 3 & 4. Legacy prescription & item intact with defaults version_number=1, is_current=TRUE
    const legacyRx = await testPool.query(`SELECT diagnosis, status FROM public.prescriptions WHERE id = 701`);
    assert.equal(legacyRx.rows[0].diagnosis, "Pre-migration pharyngitis");
    const legacyItem = await testPool.query(
      `SELECT medicine_name, version_number, is_current FROM public.prescription_items WHERE prescription_id = 701`
    );
    assert.equal(legacyItem.rowCount, 1);
    assert.equal(legacyItem.rows[0].medicine_name, "Legacy Azithromycin");
    assert.equal(legacyItem.rows[0].version_number, 1);
    assert.equal(legacyItem.rows[0].is_current, true);

    // 11. Migration tracking recorded
    const migRow = await testPool.query(
      `SELECT migration_name FROM public.schema_migrations WHERE migration_name = 'add_prescription_version_history'`
    );
    assert.equal(migRow.rowCount, 1);

    // Seed an isolated synthetic version row for direct constraint/trigger checks using a temporary Rx on appt 605
    const synRx = await testPool.query(
      `INSERT INTO public.prescriptions (
         id, appointment_id, doctor_id, patient_id,
         doctor_name_snapshot, patient_name_snapshot, status, issued_at
       ) VALUES (702, 605, 101, 201, 'Dr.Tariq V1', 'Patient Ali', 'issued', CURRENT_TIMESTAMP)
       RETURNING id`
    );
    const synRxId = synRx.rows[0].id;

    // 5. Version 1 can be inserted cleanly
    const v1 = await testPool.query(
      `INSERT INTO public.prescription_versions (
         prescription_id, version_number, change_type, doctor_id,
         doctor_name_snapshot, patient_name_snapshot, status, items_json
       ) VALUES ($1, 1, 'issued', 101, 'Dr.Tariq V1', 'Patient Ali', 'issued', '[{"medicine_name":"Panadol"}]'::jsonb)
       RETURNING id`,
      [synRxId]
    );
    const v1Id = v1.rows[0].id;

    // 6. Duplicate version_number rejected (23505)
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.prescription_versions (
             prescription_id, version_number, change_type, doctor_id,
             doctor_name_snapshot, patient_name_snapshot, status, items_json
           ) VALUES ($1, 1, 'amended', 101, 'Dr.Tariq V1', 'Patient Ali', 'amended', '[]'::jsonb)`,
          [synRxId]
        ),
      (err) => err.code === "23505"
    );

    // 7. Invalid JSON array shape rejected (23514)
    await assert.rejects(
      () =>
        testPool.query(
          `INSERT INTO public.prescription_versions (
             prescription_id, version_number, change_type, doctor_id,
             doctor_name_snapshot, patient_name_snapshot, status, items_json
           ) VALUES ($1, 2, 'amended', 101, 'Dr.Tariq V1', 'Patient Ali', 'amended', '{}'::jsonb)`,
          [synRxId]
        ),
      (err) => err.code === "23514"
    );

    // 8 & 9. UPDATE & DELETE on prescription_versions blocked by trigger
    await assert.rejects(
      () =>
        testPool.query(`UPDATE public.prescription_versions SET diagnosis = 'hacked' WHERE id = $1`, [v1Id]),
      /append-only/i
    );
    await assert.rejects(
      () => testPool.query(`DELETE FROM public.prescription_versions WHERE id = $1`, [v1Id]),
      /append-only/i
    );

    // 10. Foreign keys prevent deleting referenced prescription or doctor (23001/23503)
    await assert.rejects(
      () => testPool.query(`DELETE FROM public.prescriptions WHERE id = $1`, [synRxId]),
      (err) => err.code === "23001" || err.code === "23503"
    );
    await assert.rejects(
      () => testPool.query(`DELETE FROM public.doctors WHERE id = 101`),
      (err) => err.code === "23001" || err.code === "23503"
    );
  });

  const app = loadAppAgainstDisposablePool(testPool);
  const { signAuthToken } = require("../utils/jwtUtils");
  const prescriptionModel = require("../models/prescriptionModel");

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const dr1Token = signAuthToken({ id: 101, role: "doctor", email: "dr1@example.pk", password: passwordHash });
  const dr2Token = signAuthToken({ id: 102, role: "doctor", email: "dr2@example.pk", password: passwordHash });
  const drPendingToken = signAuthToken({ id: 103, role: "doctor", email: "dr3@example.pk", password: passwordHash });
  const p1Token = signAuthToken({ id: 201, role: "patient", email: "p1@example.pk", password: passwordHash });
  const p2Token = signAuthToken({ id: 202, role: "patient", email: "p2@example.pk", password: passwordHash });
  const adminToken = signAuthToken({ id: 301, role: "admin", email: "admin@example.pk", password: passwordHash });

  await t.test("Section 12: End-to-End Version History, Concurrency, Pre-Migration Baseline, Rollback & Access", async () => {
    // 1, 2, 3. New prescription creates Version 1 cleanly with clinical text & medicine items
    const issueRes = await apiJson(baseUrl, "/api/doctor/appointments/602/prescription", {
      method: "POST",
      token: dr1Token,
      body: {
        chief_complaint: "V1 High Fever",
        diagnosis: "V1 Acute Tonsillitis",
        vitals_json: { temperature_f: 101.4 },
        clinical_notes: "V1 Exudative tonsils",
        general_instructions: "V1 Cold liquids",
        follow_up_date: "2031-06-01",
        items: [
          {
            medicine_name: "V1 Amoxicillin Syrup",
            dosage: "250mg/5ml",
            frequency: "TDS",
            duration: "7 days",
            route: "oral",
            timing_instruction: "After meals",
          },
        ],
      },
    });
    assert.equal(issueRes.status, 201);
    const rxId = issueRes.data.prescription.id;
    assert.equal(issueRes.data.prescription.version_number, 1);

    // Dr 2 also issues Rx on appt 604 for cross-user history authorization checks
    const issueDr2 = await apiJson(baseUrl, "/api/doctor/appointments/604/prescription", {
      method: "POST",
      token: dr2Token,
      body: {
        diagnosis: "Dr2 Private Diagnosis",
        items: [{ medicine_name: "Private Drug", dosage: "10mg", frequency: "OD", duration: "5 days" }],
      },
    });
    assert.equal(issueDr2.status, 201);
    const dr2RxId = issueDr2.data.prescription.id;

    // 4, 5, 6. First amendment creates Version 2 while Version 1 stays intact
    const amend2 = await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}`, {
      method: "PATCH",
      token: dr1Token,
      body: {
        diagnosis: "V2 Penicillin-Resistant Tonsillitis",
        amendment_reason: "Culture sensitivity update",
        items: [
          {
            medicine_name: "V2 Co-Amoxiclav Syrup",
            dosage: "457mg/5ml",
            frequency: "BD",
            duration: "7 days",
          },
        ],
      },
    });
    assert.equal(amend2.status, 200);
    assert.equal(amend2.data.prescription.version_number, 2);

    // 7. Second amendment creates Version 3
    const amend3 = await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}`, {
      method: "PATCH",
      token: dr1Token,
      body: {
        diagnosis: "V3 Recovering",
        amendment_reason: "Dose tapering",
        items: [
          {
            medicine_name: "V3 Paracetamol Drops",
            dosage: "100mg",
            frequency: "PRN",
            duration: "2 days",
          },
        ],
      },
    });
    assert.equal(amend3.status, 200);
    assert.equal(amend3.data.prescription.version_number, 3);

    // Retrieve versions via BOTH doctor and patient endpoints
    const docVersions = await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}/versions`, { token: dr1Token });
    assert.equal(docVersions.status, 200);
    assert.equal(docVersions.data.total_versions, 3);
    assert.deepEqual(
      docVersions.data.versions.map((v) => v.version_number),
      [1, 2, 3]
    );
    assert.equal(docVersions.data.versions[0].change_type, "issued");
    assert.equal(docVersions.data.versions[0].diagnosis, "V1 Acute Tonsillitis");
    assert.equal(docVersions.data.versions[0].items[0].medicine_name, "V1 Amoxicillin Syrup");
    assert.equal(docVersions.data.versions[1].change_type, "amended");
    assert.equal(docVersions.data.versions[1].amendment_reason, "Culture sensitivity update");
    assert.equal(docVersions.data.versions[1].items[0].medicine_name, "V2 Co-Amoxiclav Syrup");
    assert.equal(docVersions.data.versions[2].items[0].medicine_name, "V3 Paracetamol Drops");

    const patVersions = await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}/versions`, { token: p1Token });
    assert.equal(patVersions.status, 200);
    assert.equal(patVersions.data.total_versions, 3);

    // Verify 0 prescription_items rows were ever deleted (all 3 versions exist in prescription_items!)
    const dbItemsRes = await testPool.query(
      `SELECT medicine_name, version_number, is_current FROM public.prescription_items
       WHERE prescription_id = $1 ORDER BY version_number ASC, id ASC`,
      [rxId]
    );
    assert.equal(dbItemsRes.rowCount, 3);
    assert.equal(dbItemsRes.rows[0].is_current, false);
    assert.equal(dbItemsRes.rows[1].is_current, false);
    assert.equal(dbItemsRes.rows[2].is_current, true);
    assert.equal(dbItemsRes.rows[2].medicine_name, "V3 Paracetamol Drops");

    // 18. Existing current prescription endpoints return ONLY current active medicine (V3)
    const curPatRx = await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}`, { token: p1Token });
    assert.equal(curPatRx.status, 200);
    assert.equal(curPatRx.data.prescription.items.length, 1);
    assert.equal(curPatRx.data.prescription.items[0].medicine_name, "V3 Paracetamol Drops");

    // 8. Concurrent amendments serialize cleanly via FOR UPDATE without duplicate version numbers
    const [c1, c2] = await Promise.all([
      apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}`, {
        method: "PATCH",
        token: dr1Token,
        body: { diagnosis: "Concurrent Update A", amendment_reason: "Race test A" },
      }),
      apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}`, {
        method: "PATCH",
        token: dr1Token,
        body: { diagnosis: "Concurrent Update B", amendment_reason: "Race test B" },
      }),
    ]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.deepEqual(
      [c1.data.prescription.version_number, c2.data.prescription.version_number].sort((a, b) => a - b),
      [4, 5]
    );

    // 9. Failed amendment rolls back current state AND version rows cleanly
    const origUpdateRxCheck = testPool.query.bind(testPool);
    await assert.rejects(() =>
      prescriptionModel.amendWithItems({
        prescriptionId: rxId,
        doctorId: 101,
        clinical: { diagnosis: "Should Rollback Diagnosis" },
        items: [{ medicineName: "Invalid".repeat(50), dosage: "1", frequency: "1", duration: "1" }], // >160 chars fails item insert
        actorUserId: 101,
      })
    );
    const afterFailedAmend = await origUpdateRxCheck(
      `SELECT p.diagnosis, MAX(pv.version_number)::int AS max_ver
       FROM public.prescriptions p
       JOIN public.prescription_versions pv ON pv.prescription_id = p.id
       WHERE p.id = $1 GROUP BY p.id`,
      [rxId]
    );
    assert.notEqual(afterFailedAmend.rows[0].diagnosis, "Should Rollback Diagnosis");
    assert.equal(afterFailedAmend.rows[0].max_ver, 5);

    // 10. Failed initial version insertion rolls back entire prescription creation cleanly
    const origTriggerDrop = await testPool.query(
      `SELECT COUNT(*)::int AS cnt FROM public.prescriptions WHERE appointment_id = 601`
    );
    assert.equal(origTriggerDrop.rows[0].cnt, 0);
    await assert.rejects(() =>
      prescriptionModel.createWithItems({
        appointmentId: 601,
        doctorId: 101,
        patientId: 201,
        snapshots: { doctorName: "Dr.Tariq V1", patientName: "Patient Ali" },
        clinical: { diagnosis: "Rollback initial version" },
        items: [{ medicineName: "Panadol", dosage: "500mg", frequency: "OD", duration: "1d" }],
        status: "invalid_status_breaks_version_or_rx",
      })
    );
    // Simulate version write failure explicitly even after valid prescriptions + items insert:
    await testPool.query(`
      CREATE OR REPLACE FUNCTION public.test_abort_rx_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'forced_version_failure'; END; $$;
      CREATE TRIGGER trg_test_abort_ver BEFORE INSERT ON public.prescription_versions
      FOR EACH ROW EXECUTE FUNCTION public.test_abort_rx_version();
    `);
    try {
      await assert.rejects(
        () =>
          prescriptionModel.createWithItems({
            appointmentId: 601,
            doctorId: 101,
            patientId: 201,
            snapshots: { doctorName: "Dr.Tariq V1", patientName: "Patient Ali" },
            clinical: { diagnosis: "Rollback test" },
            items: [{ medicineName: "Panadol", dosage: "500mg", frequency: "OD", duration: "1d" }],
          }),
        /forced_version_failure/
      );
    } finally {
      await testPool.query(`
        DROP TRIGGER IF EXISTS trg_test_abort_ver ON public.prescription_versions;
        DROP FUNCTION IF EXISTS public.test_abort_rx_version();
      `);
    }
    const rxCheck601 = await testPool.query(
      `SELECT id FROM public.prescriptions WHERE appointment_id = 601`
    );
    assert.equal(rxCheck601.rowCount, 0);

    // 11. Legacy pre-migration prescription (id 701) captures baseline Version 1 + Amended Version 2 on first amendment!
    const amendLegacy = await apiJson(baseUrl, "/api/doctor/prescriptions/701", {
      method: "PATCH",
      token: dr1Token,
      body: {
        diagnosis: "Amended Post-Migration Pharyngitis",
        amendment_reason: "Switched to supportive care",
        items: [{ medicine_name: "Strepsils", dosage: "1 lozenge", frequency: "PRN", duration: "3 days" }],
      },
    });
    assert.equal(amendLegacy.status, 200);
    assert.equal(amendLegacy.data.prescription.version_number, 2);

    const legacyVersions = await apiJson(baseUrl, "/api/patient/prescriptions/701/versions", { token: p1Token });
    assert.equal(legacyVersions.status, 200);
    assert.equal(legacyVersions.data.total_versions, 2);
    assert.equal(legacyVersions.data.versions[0].version_number, 1);
    assert.equal(legacyVersions.data.versions[0].change_type, "issued");
    assert.equal(legacyVersions.data.versions[0].diagnosis, "Pre-migration pharyngitis");
    assert.equal(legacyVersions.data.versions[0].items[0].medicine_name, "Legacy Azithromycin");
    assert.equal(legacyVersions.data.versions[1].version_number, 2);
    assert.equal(legacyVersions.data.versions[1].change_type, "amended");
    assert.equal(legacyVersions.data.versions[1].diagnosis, "Amended Post-Migration Pharyngitis");
    assert.equal(legacyVersions.data.versions[1].items[0].medicine_name, "Strepsils");

    // 12 & 13. End-to-end HTTP POST /api/doctor/prescriptions/:id/void flow & authorization checks
    assert.equal(
      (await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", { method: "POST", token: p1Token, body: { reason: "Patient cannot void" } })).status,
      403
    );
    assert.equal(
      (await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", { method: "POST", token: dr2Token, body: { reason: "Other doctor cannot void" } })).status,
      403
    );
    assert.equal(
      (await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", { method: "POST", token: drPendingToken, body: { reason: "Pending doctor cannot void" } })).status,
      403
    );
    assert.equal(
      (await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", { method: "POST", token: adminToken, body: { reason: "Admin cannot void" } })).status,
      403
    );
    assert.equal(
      (await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", { method: "POST", token: dr1Token, body: { reason: "  " } })).status,
      400
    );

    const voidRes = await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", {
      method: "POST",
      token: dr1Token,
      body: { reason: "Entered under wrong date" },
    });
    assert.equal(voidRes.status, 200);
    assert.equal(voidRes.data.prescription.status, "voided");
    assert.equal(voidRes.data.prescription.version_number, 3);
    assert.equal(voidRes.data.prescription.items[0].medicine_name, "Strepsils");

    // Repeated void is rejected 409
    assert.equal(
      (await apiJson(baseUrl, "/api/doctor/prescriptions/701/void", {
        method: "POST",
        token: dr1Token,
        body: { reason: "Second void attempt" },
      })).status,
      409
    );

    const afterVoidVersions = await apiJson(baseUrl, "/api/doctor/prescriptions/701/versions", { token: dr1Token });
    assert.equal(afterVoidVersions.status, 200);
    assert.equal(afterVoidVersions.data.total_versions, 3);
    assert.equal(afterVoidVersions.data.versions[0].diagnosis, "Pre-migration pharyngitis");
    assert.equal(afterVoidVersions.data.versions[1].diagnosis, "Amended Post-Migration Pharyngitis");
    assert.equal(afterVoidVersions.data.versions[2].change_type, "voided");
    assert.equal(afterVoidVersions.data.versions[2].amendment_reason, "Entered under wrong date");
    assert.equal(afterVoidVersions.data.versions[2].items[0].medicine_name, "Strepsils");

    const voidNotif = await testPool.query(
      `SELECT type, title, message FROM public.notifications WHERE user_id = 201 AND type = 'prescription_voided'`
    );
    assert.equal(voidNotif.rowCount, 1);

    const amendAfterVoid = await apiJson(baseUrl, "/api/doctor/prescriptions/701", {
      method: "PATCH",
      token: dr1Token,
      body: { diagnosis: "Attempt after void" },
    });
    assert.equal(amendAfterVoid.status, 409);

    // 14 & 15. Ownership & role isolation on /versions
    assert.equal((await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}/versions`, { token: p2Token })).status, 404);
    assert.equal((await apiJson(baseUrl, `/api/doctor/prescriptions/${dr2RxId}/versions`, { token: dr1Token })).status, 403);
    assert.equal((await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}/versions`, { token: drPendingToken })).status, 403);
    assert.equal((await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}/versions`, { token: adminToken })).status, 403);
    assert.equal((await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}/versions`, { token: adminToken })).status, 403);

    // 16. Family member can_view_records=false keeps guardian history accessible while hiding records from doctor context
    await testPool.query(`UPDATE public.patient_family_members SET can_view_records = FALSE WHERE id = 501`);
    const guardianVerRes = await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}/versions`, { token: p1Token });
    assert.equal(guardianVerRes.status, 200);
    assert.ok(guardianVerRes.data.total_versions >= 1);
    assert.equal((await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}/versions`, { token: p2Token })).status, 404);
    const docCtxRestricted = await apiJson(baseUrl, `/api/doctor/appointments/602/medical-context`, { token: dr1Token });
    assert.equal(docCtxRestricted.status, 200);
    assert.equal(docCtxRestricted.data.records_access_restricted, true);
    assert.equal(docCtxRestricted.data.prior_prescriptions.length, 0);

    // 17. Audit logs contain metadata only (created, updated, viewed, denied) without clinical diagnosis or drugs
    const auditRows = await testPool.query(`SELECT * FROM public.medical_access_audit_logs WHERE patient_id = 201`);
    assert.ok(auditRows.rowCount >= 6);
    const auditDump = JSON.stringify(auditRows.rows);
    assert.ok(!auditDump.includes("Tonsillitis"));
    assert.ok(!auditDump.includes("Co-Amoxiclav"));
    assert.ok(!auditDump.includes("Azithromycin"));
  });
});
