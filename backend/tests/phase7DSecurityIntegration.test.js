const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const DISPOSABLE_DB = "doctor_markaz_phase7d_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7d";

const VALID_PDF_BYTES = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
);
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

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
  delete process.env.FORCE_CLOUDINARY_PRIVATE;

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

async function apiRequest(baseUrl, urlPath, { method = "GET", token, body, rawBody, headers } = {}) {
  const hasJsonBody = body !== undefined;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(hasJsonBody || rawBody !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    body: rawBody !== undefined ? rawBody : hasJsonBody ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data, rawText: text };
}

async function apiMultipart(baseUrl, urlPath, { token, fields = {}, fileField = "file", file } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) {
      form.append(k, String(v));
    }
  }
  if (file) {
    const blob = new Blob([file.buffer], { type: file.mimetype || "application/octet-stream" });
    form.append(fileField, blob, file.filename || "upload.bin");
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: form,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data, rawText: text };
}

function assertNoInternalLeaks(responseObj) {
  const bodyStr = typeof responseObj.rawText === "string"
    ? responseObj.rawText
    : JSON.stringify(responseObj.data || "");
  assert.ok(!/stack|postgres|pg_catalog|syntax error|E:\\|C:\\|private_uploads|storage_key|storage_provider/i.test(bodyStr),
    `Unexpected internal detail leak in response: ${bodyStr}`);
}

test("Phase 7D Backend Security, IDOR, Isolation, Integrity & Route Hardening Suite", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  let createdByThisRun = false;
  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();
  try {
    const preCheck = await adminClient.query(
      `SELECT 1 FROM pg_database WHERE datname = $1`,
      [DISPOSABLE_DB]
    );
    if (preCheck.rowCount > 0) {
      await adminClient.query(`DROP DATABASE ${DISPOSABLE_DB} WITH (FORCE)`);
    }
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
    createdByThisRun = true;
  } finally {
    await adminClient.end();
  }

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 10 });
  const localMedicalDir = path.join(__dirname, "..", "private_uploads", "medical_records");

  let server;
  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    try {
      const ownKeys = await testPool.query(
        `SELECT storage_key FROM public.medical_records WHERE storage_key IS NOT NULL`
      );
      for (const row of ownKeys.rows) {
        const target = path.join(localMedicalDir, path.basename(row.storage_key));
        if (fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      }
    } catch {
      // Ignore if table not bootstrapped on early abort
    }
    await testPool.end().catch(() => {});
    if (createdByThisRun) {
      const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
      try {
        await cleanupClient.connect();
        const dbCheck = await cleanupClient.query(
          `SELECT current_database() AS cur, datname FROM pg_database WHERE datname = $1`,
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

  // Bootstrap all Phase 1-7 migrations inside disposable DB only
  const dbIdentity = await testPool.query(`SELECT current_database() AS db_name`);
  assert.equal(dbIdentity.rows[0].db_name, DISPOSABLE_DB);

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
    "add_prescription_version_history.sql",
  ]) {
    await testPool.query(readMigration(mig));
  }

  const passwordHash = await bcrypt.hash("SecPass!7D", 6);
  await testPool.query(`INSERT INTO areas (id, name) VALUES (1, 'Hayatabad')`);
  await testPool.query(`INSERT INTO specializations (id, name) VALUES (1, 'General Physician')`);
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (101, 'Dr. A Approved', 'dra@example.pk', '03002220101', $1, 'doctor'),
      (102, 'Dr. B Approved', 'drb@example.pk', '03002220102', $1, 'doctor'),
      (103, 'Dr. C Unapproved', 'drc@example.pk', '03002220103', $1, 'doctor'),
      (104, 'Dr. D Suspended', 'drd@example.pk', '03002220104', $1, 'doctor'),
      (201, 'Patient A', 'pa@example.pk', '03002220201', $1, 'patient'),
      (202, 'Patient B', 'pb@example.pk', '03002220202', $1, 'patient'),
      (301, 'Admin User', 'admin@example.pk', '03002220301', $1, 'admin')`,
    [passwordHash]
  );
  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender, address) VALUES
      (201, 201, '1991-02-10', 'male', 'Hayatabad, Peshawar'),
      (202, 202, '1994-08-19', 'female', 'University Town, Peshawar')`
  );
  await testPool.query(
    `INSERT INTO doctors (
       id, user_id, specialization_id, area_id, qualification, experience,
       consultation_fee, clinic_name, address, is_verified, verification_status,
       pmdc_number, accepting_appointments
     ) VALUES
       (101, 101, 1, 1, 'MBBS, FCPS', 12, 1500, 'Alpha Care Peshawar', 'Phase 4 Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-80101-P', TRUE),
       (102, 102, 1, 1, 'MBBS, MCPS', 8, 1200, 'Beta Clinic Peshawar', 'Saddar, Peshawar', TRUE, 'approved', 'PMDC-80102-P', TRUE),
       (103, 103, 1, 1, 'MBBS', 3, 800, 'Pending Clinic', 'Cantt, Peshawar', FALSE, 'pending', 'PMDC-80103-P', TRUE),
       (104, 104, 1, 1, 'MBBS', 6, 1000, 'Suspended Clinic', 'Warsak Road, Peshawar', TRUE, 'suspended', 'PMDC-80104-P', TRUE)`
  );
  for (let dow = 0; dow <= 6; dow += 1) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES (101, $1, '08:00:00', '22:00:00', TRUE), (102, $1, '08:00:00', '22:00:00', TRUE)`,
      [dow]
    );
  }
  await testPool.query(`SELECT setval('users_id_seq', 600)`);
  await testPool.query(`SELECT setval('patients_id_seq', 600)`);
  await testPool.query(`SELECT setval('doctors_id_seq', 600)`);

  const app = loadAppAgainstDisposablePool(testPool);
  const { signAuthToken, computeSessionVersion } = require("../utils/jwtUtils");

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const drAToken = signAuthToken({ id: 101, role: "doctor", email: "dra@example.pk", password: passwordHash });
  const drBToken = signAuthToken({ id: 102, role: "doctor", email: "drb@example.pk", password: passwordHash });
  const drUnapprovedToken = signAuthToken({ id: 103, role: "doctor", email: "drc@example.pk", password: passwordHash });
  const drSuspendedToken = signAuthToken({ id: 104, role: "doctor", email: "drd@example.pk", password: passwordHash });
  const pAToken = signAuthToken({ id: 201, role: "patient", email: "pa@example.pk", password: passwordHash });
  const pBToken = signAuthToken({ id: 202, role: "patient", email: "pb@example.pk", password: passwordHash });
  const adminToken = signAuthToken({ id: 301, role: "admin", email: "admin@example.pk", password: passwordHash });

  let memberA1Id;
  let memberA2Id;
  let memberNoBookId;
  let memberB1Id;
  let apptASelfId;
  let apptAM1Id;
  let apptAM2HistId;
  let apptAPendingId;
  let apptBDrBId;
  let recASelfId;
  let recAM1Id;
  let recAM2Id;
  let recB1Id;
  let rxAM1Id;
  let rxBId;

  await t.test("Section 4 & 5: Patient IDOR & Multi-Member Isolation", async () => {
    const mA1 = await apiRequest(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: pAToken,
      body: {
        patient_id: 202, // Spoofed ownership in body — must be ignored!
        full_name: "Ayan (A-M1)",
        relationship: "child",
        date_of_birth: "2019-06-01",
        gender: "male",
        allergies_summary: "Sulfa drugs",
        consent_confirmed: true,
      },
    });
    assert.equal(mA1.status, 201);
    assert.equal(mA1.data.member.patient_id, 201);
    memberA1Id = mA1.data.member.id;

    const mA2 = await apiRequest(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: pAToken,
      body: {
        full_name: "Hina (A-M2)",
        relationship: "parent",
        gender: "female",
        consent_confirmed: true,
      },
    });
    assert.equal(mA2.status, 201);
    memberA2Id = mA2.data.member.id;

    const mNoBook = await apiRequest(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: pAToken,
      body: {
        full_name: "Saad NoBook",
        relationship: "sibling",
        can_book_appointments: false,
        consent_confirmed: true,
      },
    });
    assert.equal(mNoBook.status, 201);
    memberNoBookId = mNoBook.data.member.id;

    const mB1 = await apiRequest(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: pBToken,
      body: {
        full_name: "Zoya (B-M1)",
        relationship: "child",
        gender: "female",
        consent_confirmed: true,
      },
    });
    assert.equal(mB1.status, 201);
    memberB1Id = mB1.data.member.id;

    // Patient A lists ONLY A's profiles; cannot retrieve/update/deactivate B's
    const listA = await apiRequest(baseUrl, "/api/patient/family-members?limit=50&offset=0", { token: pAToken });
    assert.equal(listA.status, 200);
    assert.equal(listA.data.members.length, 3);
    assert.ok(listA.data.members.every((m) => m.patient_id === 201));

    const filterBByA = await apiRequest(baseUrl, `/api/patient/medical-records?family_member_id=${memberB1Id}`, {
      token: pAToken,
    });
    assert.equal(filterBByA.status, 404);

    assert.equal(
      (await apiRequest(baseUrl, `/api/patient/family-members/${memberB1Id}`, {
        method: "PUT",
        token: pAToken,
        body: { full_name: "Hacked", relationship: "other" },
      })).status,
      404
    );
    assert.equal(
      (await apiRequest(baseUrl, `/api/patient/family-members/${memberB1Id}`, {
        method: "DELETE",
        token: pAToken,
      })).status,
      404
    );

    // Direct model ownership verification
    const familyMemberModel = require("../models/familyMemberModel");
    assert.equal(
      await familyMemberModel.findOwnedById({ memberId: memberB1Id, patientId: 201, activeOnly: false }),
      null
    );

    // Book appointments: A self, A-M1, A-M2 historical, B-M1 with Dr B
    const bASelf = await apiRequest(baseUrl, "/api/appointments", {
      method: "POST",
      token: pAToken,
      body: { doctor_id: 101, appointment_date: "2031-03-10", appointment_time: "09:00", reason: "Self visit" },
    });
    assert.equal(bASelf.status, 201);
    apptASelfId = bASelf.data.appointment.id;

    const bAM1 = await apiRequest(baseUrl, "/api/appointments", {
      method: "POST",
      token: pAToken,
      body: {
        doctor_id: 101,
        patient_id: 202,
        family_member_id: memberA1Id,
        appointment_date: "2031-03-10",
        appointment_time: "09:30",
        reason: "Child fever",
      },
    });
    assert.equal(bAM1.status, 201);
    assert.equal(Number(bAM1.data.appointment.family_member_id), Number(memberA1Id));
    apptAM1Id = bAM1.data.appointment.id;

    const bAM2 = await apiRequest(baseUrl, "/api/appointments", {
      method: "POST",
      token: pAToken,
      body: {
        doctor_id: 101,
        family_member_id: memberA2Id,
        appointment_date: "2031-03-10",
        appointment_time: "10:00",
        reason: "Parent BP check",
      },
    });
    assert.equal(bAM2.status, 201);
    apptAM2HistId = bAM2.data.appointment.id;

    // Booking with can_book_appointments=false rejected 403
    assert.equal(
      (await apiRequest(baseUrl, "/api/appointments", {
        method: "POST",
        token: pAToken,
        body: {
          doctor_id: 101,
          family_member_id: memberNoBookId,
          appointment_date: "2031-03-10",
          appointment_time: "10:30",
        },
      })).status,
      403
    );

    // Booking with Patient B's family member rejected 404
    assert.equal(
      (await apiRequest(baseUrl, "/api/appointments", {
        method: "POST",
        token: pAToken,
        body: {
          doctor_id: 101,
          family_member_id: memberB1Id,
          appointment_date: "2031-03-10",
          appointment_time: "10:30",
        },
      })).status,
      404
    );

    // Patient B books with Dr B
    const bB = await apiRequest(baseUrl, "/api/appointments", {
      method: "POST",
      token: pBToken,
      body: {
        doctor_id: 102,
        family_member_id: memberB1Id,
        appointment_date: "2031-03-11",
        appointment_time: "11:00",
      },
    });
    assert.equal(bB.status, 201);
    apptBDrBId = bB.data.appointment.id;

    // Seed one pending appointment for Dr A and confirm the active test appointments
    const pendRes = await apiRequest(baseUrl, "/api/appointments", {
      method: "POST",
      token: pAToken,
      body: { doctor_id: 101, appointment_date: "2031-03-12", appointment_time: "11:30" },
    });
    assert.equal(pendRes.status, 201);
    apptAPendingId = pendRes.data.appointment.id;

    await testPool.query(
      `UPDATE appointments SET status = 'confirmed' WHERE id = ANY($1::int[])`,
      [[apptASelfId, apptAM1Id, apptAM2HistId, apptBDrBId]]
    );

    // Upload private records across Self, A-M1, A-M2, and Patient B
    const rSelf = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pAToken,
      fields: { record_type: "lab_report", title: "Patient A Self Lab", share_with_doctors: "true" },
      file: { buffer: VALID_PDF_BYTES, filename: "a-self.pdf", mimetype: "application/pdf" },
    });
    assert.equal(rSelf.status, 201);
    recASelfId = rSelf.data.record.id;

    const rAM1 = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pAToken,
      fields: {
        family_member_id: memberA1Id,
        record_type: "imaging",
        title: "A-M1 Chest X-Ray",
        share_with_doctors: "true",
      },
      file: { buffer: VALID_PNG_BYTES, filename: "am1.png", mimetype: "image/png" },
    });
    assert.equal(rAM1.status, 201);
    recAM1Id = rAM1.data.record.id;

    const rAM2 = await apiRequest(baseUrl, "/api/patient/medical-records", {
      method: "POST",
      token: pAToken,
      body: {
        family_member_id: memberA2Id,
        record_type: "vital_summary",
        title: "A-M2 BP Note",
        notes: "130/85 mmHg",
        share_with_doctors: true,
      },
    });
    assert.equal(rAM2.status, 201);
    recAM2Id = rAM2.data.record.id;

    const rB1 = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pBToken,
      fields: {
        family_member_id: memberB1Id,
        record_type: "lab_report",
        title: "Patient B Private Report",
        share_with_doctors: "true",
      },
      file: { buffer: VALID_JPEG_BYTES, filename: "b1.jpg", mimetype: "image/jpeg" },
    });
    assert.equal(rB1.status, 201);
    recB1Id = rB1.data.record.id;

    // Cross-patient medical record IDOR (GET, PATCH, DELETE, file)
    assert.equal((await apiRequest(baseUrl, `/api/patient/medical-records/${recB1Id}`, { token: pAToken })).status, 404);
    assert.equal((await apiRequest(baseUrl, `/api/patient/medical-records/${recB1Id}`, { method: "PATCH", token: pAToken, body: { title: "Tamper" } })).status, 404);
    assert.equal((await apiRequest(baseUrl, `/api/patient/medical-records/${recB1Id}`, { method: "DELETE", token: pAToken })).status, 404);
    assert.equal((await apiRequest(baseUrl, `/api/patient/medical-records/${recB1Id}/file`, { token: pAToken })).status, 404);

    // Deactivate A-M2; verify new booking blocked 400, guardian history stays readable,
    // and Phase 7L doctor clinical sharing is restricted for inactive member profiles
    assert.equal((await apiRequest(baseUrl, `/api/patient/family-members/${memberA2Id}`, { method: "DELETE", token: pAToken })).status, 200);
    assert.equal(
      (await apiRequest(baseUrl, "/api/appointments", {
        method: "POST",
        token: pAToken,
        body: { doctor_id: 101, family_member_id: memberA2Id, appointment_date: "2031-03-14", appointment_time: "09:00" },
      })).status,
      400
    );
    const myAppts = await apiRequest(baseUrl, "/api/appointments/my", { token: pAToken });
    assert.equal(myAppts.status, 200);
    assert.ok(myAppts.data.appointments.some((a) => Number(a.id) === Number(apptAM2HistId)));
    const guardianHistRecs = await apiRequest(
      baseUrl,
      `/api/patient/medical-records?family_member_id=${memberA2Id}`,
      { token: pAToken }
    );
    assert.equal(guardianHistRecs.status, 200);
    assert.deepEqual(guardianHistRecs.data.records.map((r) => r.id), [recAM2Id]);
    const histCtx = await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM2HistId}/medical-context`, { token: drAToken });
    assert.equal(histCtx.status, 200);
    assert.equal(histCtx.data.records_access_restricted, true);
    assert.deepEqual(histCtx.data.records, []);
  });

  await t.test("Section 6 & 7: Doctor Authorization & Private Storage Security", async () => {
    // Scope isolation for Dr A: Self sees ONLY recASelfId; A-M1 sees ONLY recAM1Id
    const selfCtx = await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-context`, { token: drAToken });
    assert.equal(selfCtx.status, 200);
    assert.deepEqual(selfCtx.data.records.map((r) => r.id), [recASelfId]);
    assertNoInternalLeaks(selfCtx);

    const m1Ctx = await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM1Id}/medical-context`, { token: drAToken });
    assert.equal(m1Ctx.status, 200);
    assert.deepEqual(m1Ctx.data.records.map((r) => r.id), [recAM1Id]);
    assertNoInternalLeaks(m1Ctx);

    // Doctor B blocked from Doctor A appointment & file; Doctor A blocked from Doctor B
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-context`, { token: drBToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-records/${recASelfId}/file`, { token: drBToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptBDrBId}/medical-context`, { token: drAToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-records/${recB1Id}/file`, { token: drAToken })).status, 404);

    // Unapproved, suspended, and invalid-state (pending) appointments denied
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-context`, { token: drUnapprovedToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-context`, { token: drSuspendedToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptAPendingId}/medical-context`, { token: drAToken })).status, 403);

    // can_view_records=false blocks doctor access to historical records & file download
    await apiRequest(baseUrl, `/api/patient/family-members/${memberA1Id}`, {
      method: "PUT",
      token: pAToken,
      body: { can_view_records: false },
    });
    const restrictedM1Ctx = await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM1Id}/medical-context`, { token: drAToken });
    assert.equal(restrictedM1Ctx.status, 200);
    assert.equal(restrictedM1Ctx.data.records_access_restricted, true);
    assert.equal(restrictedM1Ctx.data.records.length, 0);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM1Id}/medical-records/${recAM1Id}/file`, { token: drAToken })).status, 403);

    // Re-enable for prescription context tests
    await apiRequest(baseUrl, `/api/patient/family-members/${memberA1Id}`, {
      method: "PUT",
      token: pAToken,
      body: { can_view_records: true },
    });

    // Private storage security: fake extension (415), mime mismatch (415), oversized (413), traversal filename sanitized, static /uploads blocked
    const fakeExt = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pAToken,
      fields: { record_type: "other", title: "Fake Ext" },
      file: { buffer: VALID_PDF_BYTES, filename: "malware.exe", mimetype: "application/pdf" },
    });
    assert.equal(fakeExt.status, 415);

    const mimeMismatch = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pAToken,
      fields: { record_type: "other", title: "Mime Mismatch" },
      file: { buffer: VALID_PNG_BYTES, filename: "fake.pdf", mimetype: "application/pdf" },
    });
    assert.equal(mimeMismatch.status, 415);

    const over4Mb = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pAToken,
      fields: { record_type: "other", title: "Oversize" },
      file: { buffer: Buffer.alloc(4 * 1024 * 1024 + 512, 0x20), filename: "big.pdf", mimetype: "application/pdf" },
    });
    assert.equal(over4Mb.status, 413);

    // Path traversal filename normalized safely + arbitrary folder fields ignored
    const travRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: pAToken,
      fields: {
        record_type: "lab_report",
        title: "Traversal Safe Test",
        folder: "../../public",
        storage_provider: "local_private",
        storage_key: "../../.env",
      },
      file: { buffer: VALID_PDF_BYTES, filename: "..\\..\\..\\.env.pdf", mimetype: "application/pdf" },
    });
    assert.equal(travRes.status, 201);
    assert.ok(!travRes.data.record.original_filename.includes(".."));
    assert.ok(!travRes.data.record.original_filename.includes("/"));
    assert.ok(!travRes.data.record.original_filename.includes("\\"));
    assertNoInternalLeaks(travRes);

    // Verify file storage_key is NOT accessible through static /uploads route
    const keyRow = await testPool.query(`SELECT storage_key FROM public.medical_records WHERE id = $1`, [recASelfId]);
    const storageKey = keyRow.rows[0].storage_key;
    assert.equal((await apiRequest(baseUrl, `/uploads/${storageKey}`)).status, 404);
    assert.equal((await apiRequest(baseUrl, `/uploads/../private_uploads/medical_records/${storageKey}`)).status, 404);

    // Verify storePrivateDocumentFile rejects arbitrary buckets
    const privateStorage = require("../services/privateStorage");
    await assert.rejects(
      () =>
        privateStorage.storePrivateDocumentFile({
          file: { buffer: VALID_PDF_BYTES, size: VALID_PDF_BYTES.length },
          validatedFile: { canonicalMime: "application/pdf", canonicalExt: ".pdf", resourceType: "raw" },
          ownerId: 201,
          bucket: "../../arbitrary-folder",
          isProduction: false,
          hasCloudinary: false,
        }),
      (err) => err.statusCode === 500
    );

    // Security headers on authorized download
    const dlRes = await fetch(`${baseUrl}/api/patient/medical-records/${recASelfId}/file`, {
      headers: { Authorization: `Bearer ${pAToken}` },
    });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get("content-type"), "application/pdf");
    assert.equal(dlRes.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");

    // Failed DB transaction cleans up newly written private file (0 orphans)
    const medicalRecordModel = require("../models/medicalRecordModel");
    const medicalRecordService = require("../services/medicalRecordService");
    const origCreateRecord = medicalRecordModel.createRecord;
    const origWriteFile = fs.promises.writeFile;
    let capturedWrittenPath = null;
    fs.promises.writeFile = async function patchedWrite(filePath, ...rest) {
      if (String(filePath).startsWith(localMedicalDir)) {
        capturedWrittenPath = String(filePath);
      }
      return origWriteFile.call(this, filePath, ...rest);
    };
    medicalRecordModel.createRecord = async () => {
      throw new Error("Simulated TX abort");
    };
    try {
      await assert.rejects(
        () =>
          medicalRecordService.createPatientRecord({
            userId: 201,
            body: { record_type: "lab_report", title: "Orphan Check" },
            file: {
              buffer: VALID_PDF_BYTES,
              size: VALID_PDF_BYTES.length,
              originalname: "orphan-check.pdf",
              mimetype: "application/pdf",
            },
            clientIp: "127.0.0.1",
          }),
        /Simulated TX abort/
      );
    } finally {
      fs.promises.writeFile = origWriteFile;
      medicalRecordModel.createRecord = origCreateRecord;
    }
    assert.ok(capturedWrittenPath, "Expected temporary private file write before TX abort");
    assert.equal(fs.existsSync(capturedWrittenPath), false);
  });

  await t.test("Section 8: Prescription Integrity, History Overwrite Evidence, Voided Guard & Tx Rollback", async () => {
    // Cross-doctor cannot issue prescription using spoofed doctor_id in body
    const crossIssue = await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/prescription`, {
      method: "POST",
      token: drBToken,
      body: {
        doctor_id: 101,
        patient_id: 201,
        diagnosis: "Unauthorized Rx",
        items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "OD", duration: "3 days" }],
      },
    });
    assert.equal(crossIssue.status, 403);

    // Doctor A issues Rx for A-M1, Doctor B issues Rx for B-M1
    const issueAM1 = await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM1Id}/prescription`, {
      method: "POST",
      token: drAToken,
      body: {
        doctor_name_snapshot: "Spoofed Doctor",
        status: "voided",
        chief_complaint: "Original Fever",
        diagnosis: "Original Viral Illness",
        items: [{ medicine_name: "Original Calpol", dosage: "5ml", frequency: "TDS", duration: "5 days" }],
      },
    });
    assert.equal(issueAM1.status, 201);
    assert.equal(issueAM1.data.prescription.status, "issued");
    assert.equal(issueAM1.data.prescription.doctor_name_snapshot, "Dr. A Approved");
    assert.equal(issueAM1.data.prescription.patient_name_snapshot, "Ayan (A-M1)");
    rxAM1Id = issueAM1.data.prescription.id;

    const issueB = await apiRequest(baseUrl, `/api/doctor/appointments/${apptBDrBId}/prescription`, {
      method: "POST",
      token: drBToken,
      body: {
        diagnosis: "Patient B Private Diagnosis",
        items: [{ medicine_name: "Augmentin", dosage: "625mg", frequency: "BD", duration: "5 days" }],
      },
    });
    assert.equal(issueB.status, 201);
    rxBId = issueB.data.prescription.id;

    // Duplicate Rx rejected 409
    assert.equal(
      (await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM1Id}/prescription`, {
        method: "POST",
        token: drAToken,
        body: {
          diagnosis: "Dup",
          items: [{ medicine_name: "Test", dosage: "1", frequency: "1", duration: "1" }],
        },
      })).status,
      409
    );

    // Patient A cannot read Patient B's Rx; Doctor B cannot amend Doctor A's Rx
    assert.equal((await apiRequest(baseUrl, `/api/patient/prescriptions/${rxBId}`, { token: pAToken })).status, 404);
    assert.equal(
      (await apiRequest(baseUrl, `/api/doctor/prescriptions/${rxAM1Id}`, {
        method: "PATCH",
        token: drBToken,
        body: { diagnosis: "Tampered" },
      })).status,
      403
    );

    // Amend preserves doctor/patient snapshots, BUT prove CRITICAL finding: original clinical text & items are overwritten in place
    await testPool.query(`UPDATE users SET name = 'Dr. A New Name' WHERE id = 101`);
    const amendRes = await apiRequest(baseUrl, `/api/doctor/prescriptions/${rxAM1Id}`, {
      method: "PATCH",
      token: drAToken,
      body: {
        diagnosis: "Amended Bacterial Otitis",
        items: [{ medicine_name: "Amended Cefixime", dosage: "100mg", frequency: "BD", duration: "7 days" }],
      },
    });
    assert.equal(amendRes.status, 200);
    assert.equal(amendRes.data.prescription.doctor_name_snapshot, "Dr. A Approved");
    assert.equal(amendRes.data.prescription.patient_name_snapshot, "Ayan (A-M1)");
    assert.equal(amendRes.data.prescription.status, "amended");

    // Verify BOTH Version 1 (original) and Version 2 (amended) are immutably preserved in DB & API, and 0 items were deleted
    const versionRows = await testPool.query(
      `SELECT version_number, change_type, diagnosis, items_json FROM public.prescription_versions
       WHERE prescription_id = $1 ORDER BY version_number ASC`,
      [rxAM1Id]
    );
    assert.equal(versionRows.rowCount, 2);
    assert.equal(versionRows.rows[0].version_number, 1);
    assert.equal(versionRows.rows[0].change_type, "issued");
    assert.equal(versionRows.rows[0].diagnosis, "Original Viral Illness");
    assert.equal(versionRows.rows[0].items_json[0].medicine_name, "Original Calpol");
    assert.equal(versionRows.rows[1].version_number, 2);
    assert.equal(versionRows.rows[1].change_type, "amended");
    assert.equal(versionRows.rows[1].diagnosis, "Amended Bacterial Otitis");
    assert.equal(versionRows.rows[1].items_json[0].medicine_name, "Amended Cefixime");

    const allItemRows = await testPool.query(
      `SELECT medicine_name, version_number, is_current FROM public.prescription_items
       WHERE prescription_id = $1 ORDER BY version_number ASC, id ASC`,
      [rxAM1Id]
    );
    assert.equal(allItemRows.rows.length, 2);
    assert.equal(allItemRows.rows[0].medicine_name, "Original Calpol");
    assert.equal(allItemRows.rows[0].is_current, false);
    assert.equal(allItemRows.rows[1].medicine_name, "Amended Cefixime");
    assert.equal(allItemRows.rows[1].is_current, true);

    // Failed item insertion rolls back entire prescription transaction cleanly
    const prescriptionModel = require("../models/prescriptionModel");
    await assert.rejects(() =>
      prescriptionModel.createWithItems({
        appointmentId: apptASelfId,
        doctorId: 101,
        patientId: 201,
        snapshots: { doctorName: "Dr. A Approved", patientName: "Patient A" },
        clinical: { diagnosis: "Rollback check" },
        items: [{ medicineName: "x".repeat(500), dosage: "500mg", frequency: "OD", duration: "1d" }], // exceeds varchar(160)
      })
    );
    const partialRxCheck = await testPool.query(
      `SELECT id FROM public.prescriptions WHERE appointment_id = $1`,
      [apptASelfId]
    );
    assert.equal(partialRxCheck.rowCount, 0);

    // Appointment deletion cannot destroy issued prescription history (ON DELETE RESTRICT on prescriptions.appointment_id)
    const cleanApptRes = await testPool.query(
      `INSERT INTO public.appointments (patient_id, doctor_id, appointment_date, appointment_time, status, token_number)
       VALUES (201, 101, '2031-04-01', '14:00:00', 'confirmed', '1')
       RETURNING id`
    );
    const cleanApptId = cleanApptRes.rows[0].id;
    await prescriptionModel.createWithItems({
      appointmentId: cleanApptId,
      doctorId: 101,
      patientId: 201,
      snapshots: { doctorName: "Dr. A Approved", patientName: "Patient A" },
      clinical: { diagnosis: "FK restrict check" },
      items: [{ medicineName: "Panadol", dosage: "500mg", frequency: "OD", duration: "1 day" }],
    });
    await assert.rejects(
      () => testPool.query(`DELETE FROM public.appointments WHERE id = $1`, [cleanApptId]),
      (err) =>
        (err.code === "23503" || err.code === "23001") &&
        /prescriptions/i.test(err.message)
    );

    // Voided prescription remains readable, while PATCH on voided prescription is rejected 409 (High Fix #2 verified!)
    await testPool.query(`UPDATE public.prescriptions SET status = 'voided' WHERE id = $1`, [rxAM1Id]);
    const voidedPatientRead = await apiRequest(baseUrl, `/api/patient/prescriptions/${rxAM1Id}`, { token: pAToken });
    assert.equal(voidedPatientRead.status, 200);
    assert.equal(voidedPatientRead.data.prescription.status, "voided");

    const amendVoided = await apiRequest(baseUrl, `/api/doctor/prescriptions/${rxAM1Id}`, {
      method: "PATCH",
      token: drAToken,
      body: { diagnosis: "Should fail" },
    });
    assert.equal(amendVoided.status, 409);

    // Family member can_view_records=false keeps guardian prescription access intact while blocking doctor sharing and Patient B
    await apiRequest(baseUrl, `/api/patient/family-members/${memberA1Id}`, {
      method: "PUT",
      token: pAToken,
      body: { can_view_records: false },
    });
    assert.equal((await apiRequest(baseUrl, `/api/patient/prescriptions/${rxAM1Id}`, { token: pAToken })).status, 200);
    assert.equal((await apiRequest(baseUrl, `/api/patient/prescriptions/${rxAM1Id}`, { token: pBToken })).status, 404);
    const drRestrictedContext = await apiRequest(baseUrl, `/api/doctor/appointments/${apptAM1Id}/medical-context`, { token: drAToken });
    assert.equal(drRestrictedContext.status, 200);
    assert.equal(drRestrictedContext.data.records_access_restricted, true);
    assert.equal(drRestrictedContext.data.prior_prescriptions.length, 0);

    // Booking with unconsented family member (consent_confirmed=false) is blocked 403
    const noConsentRes = await testPool.query(
      `INSERT INTO public.patient_family_members (
         patient_id, full_name, relationship, can_view_records, can_book_appointments, consent_confirmed
       ) VALUES (201, 'No Consent Guard', 'child', TRUE, TRUE, FALSE)
       RETURNING id`
    );
    const unconsentedBook = await apiRequest(baseUrl, "/api/appointments", {
      method: "POST",
      token: pAToken,
      body: {
        doctor_id: 101,
        family_member_id: noConsentRes.rows[0].id,
        appointment_date: "2031-04-02",
        appointment_time: "15:00",
      },
    });
    assert.equal(unconsentedBook.status, 403);
  });

  await t.test("Section 9 & 10: Audit Security, Fail-Closed Read Audits, JWT & Input Fuzzing", async () => {
    // 1. Audit log metadata purity & SQL UPDATE/DELETE immutability
    const auditRows = await testPool.query(`SELECT * FROM public.medical_access_audit_logs ORDER BY id ASC`);
    assert.ok(auditRows.rowCount >= 8);
    const serializedAudit = JSON.stringify(auditRows.rows);
    assert.ok(!serializedAudit.includes("Patient B Private Diagnosis"));
    assert.ok(!serializedAudit.includes("Original Viral Illness"));
    assert.ok(!serializedAudit.includes("130/85 mmHg"));

    await assert.rejects(
      () => testPool.query(`UPDATE public.medical_access_audit_logs SET action = 'viewed' WHERE id = $1`, [auditRows.rows[0].id]),
      /immutable/i
    );
    await assert.rejects(
      () => testPool.query(`DELETE FROM public.medical_access_audit_logs WHERE id = $1`, [auditRows.rows[0].id]),
      /immutable/i
    );

    // 2. Audit logs have no exposed HTTP endpoints for unauthorized roles
    assert.equal((await apiRequest(baseUrl, "/api/patient/audit-logs", { token: pAToken })).status, 404);
    assert.equal((await apiRequest(baseUrl, "/api/admin/medical-audit-logs", { token: adminToken })).status, 404);

    // 3. Fail-closed audit check: simulating audit DB failure blocks un-audited PHI read in getDoctorAppointmentMedicalContext
    const medicalRecordModel = require("../models/medicalRecordModel");
    const medicalRecordService = require("../services/medicalRecordService");
    const origAudit = medicalRecordModel.insertAuditLog;
    medicalRecordModel.insertAuditLog = async () => {
      throw new Error("Audit DB unreachable");
    };
    try {
      await assert.rejects(
        () =>
          medicalRecordService.getDoctorAppointmentMedicalContext({
            userId: 101,
            appointmentId: apptASelfId,
            clientIp: "127.0.0.1",
          }),
        /Audit DB unreachable/
      );
      // Meanwhile, denied branch STILL enforces 403 even if telemetry audit write fails!
      await assert.rejects(
        () =>
          medicalRecordService.getDoctorAppointmentMedicalContext({
            userId: 102,
            appointmentId: apptASelfId,
            clientIp: "127.0.0.1",
          }),
        (err) => err.statusCode === 403
      );
    } finally {
      medicalRecordModel.insertAuditLog = origAudit;
    }

    // 4. Authentication checks: missing JWT, invalid JWT, expired JWT, invalid sv (password rotated)
    assert.equal((await apiRequest(baseUrl, "/api/patient/family-members")).status, 401);
    assert.equal((await apiRequest(baseUrl, "/api/patient/family-members", { token: "invalid.jwt.token" })).status, 403);
    const expiredJwt = jwt.sign(
      { id: 201, role: "patient", email: "pa@example.pk", sv: computeSessionVersion(passwordHash) },
      TEST_JWT_SECRET,
      { expiresIn: -10 }
    );
    assert.equal((await apiRequest(baseUrl, "/api/patient/family-members", { token: expiredJwt })).status, 403);
    const staleSvJwt = signAuthToken({ id: 201, role: "patient", email: "pa@example.pk", password: "old-password-hash" });
    assert.equal((await apiRequest(baseUrl, "/api/patient/family-members", { token: staleSvJwt })).status, 401);

    // Role separation matrix
    assert.equal((await apiRequest(baseUrl, `/api/doctor/appointments/${apptASelfId}/medical-context`, { token: pAToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, "/api/patient/medical-records", { token: drAToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, "/api/patient/medical-records", { token: adminToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, "/api/patient/prescriptions", { token: adminToken })).status, 403);
    assert.equal((await apiRequest(baseUrl, `/api/doctor/prescriptions/${rxAM1Id}`, { method: "PATCH", token: adminToken, body: {} })).status, 403);

    // 5. Route ID fuzzing, SQL injection strings, huge integers, bad pagination, malformed JSON, array JSON, >100kb JSON
    const badIds = ["0", "-5", "abc", "1e5", "99999999999999999999", "1' OR '1'='1", "1;DROP TABLE users;--"];
    for (const badId of badIds) {
      const encoded = encodeURIComponent(badId);
      const r1 = await apiRequest(baseUrl, `/api/patient/medical-records/${encoded}`, { token: pAToken });
      assert.equal(r1.status, 400, `Expected 400 for medical-records/${badId}, got ${r1.status}`);
      assertNoInternalLeaks(r1);

      const r2 = await apiRequest(baseUrl, `/api/doctor/appointments/${encoded}/medical-context`, { token: drAToken });
      assert.equal(r2.status, 400, `Expected 400 for appointments/${badId}/medical-context, got ${r2.status}`);
      assertNoInternalLeaks(r2);
    }

    // Bad query pagination & SQLi filter strings return 400 cleanly
    const sqliFilter = await apiRequest(
      baseUrl,
      "/api/patient/medical-records?limit=1000&offset=99999999999999999999",
      { token: pAToken }
    );
    assert.equal(sqliFilter.status, 400);
    assertNoInternalLeaks(sqliFilter);

    const sqliType = await apiRequest(
      baseUrl,
      "/api/patient/medical-records?record_type=" + encodeURIComponent("lab_report' OR 1=1--"),
      { token: pAToken }
    );
    assert.equal(sqliType.status, 400);
    assertNoInternalLeaks(sqliType);

    const sqliAppt = await apiRequest(
      baseUrl,
      "/api/patient/medical-records?appointment_id=" + encodeURIComponent("9999999999999"),
      { token: pAToken }
    );
    assert.equal(sqliAppt.status, 400);
    assertNoInternalLeaks(sqliAppt);

    // Malformed JSON -> 400
    const badJson = await apiRequest(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: pAToken,
      rawBody: "{ bad json ",
    });
    assert.equal(badJson.status, 400);
    assertNoInternalLeaks(badJson);

    // JSON array body -> 400
    const arrayJson = await apiRequest(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: pAToken,
      body: ["unexpected"],
    });
    assert.equal(arrayJson.status, 400);
    assertNoInternalLeaks(arrayJson);

    // Oversized JSON payload (> 100kb express.json default) -> 413
    const hugeJson = await apiRequest(baseUrl, "/api/patient/medical-records", {
      method: "POST",
      token: pAToken,
      body: { record_type: "other", title: "Big", notes: "A".repeat(150 * 1024) },
    });
    assert.equal(hugeJson.status, 413);
    assertNoInternalLeaks(hugeJson);
  });
});
