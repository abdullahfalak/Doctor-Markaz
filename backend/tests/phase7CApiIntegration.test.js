const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const DISPOSABLE_DB = "doctor_markaz_phase7c_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7c";

const VALID_PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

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

async function apiJson(baseUrl, urlPath, { method = "GET", token, body, headers } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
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
  return { status: res.status, headers: res.headers, data };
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
  return { status: res.status, headers: res.headers, data };
}

test("Phase 7C Backend APIs, Isolation, Private Records, Context & Prescriptions Integration Suite", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();
  try {
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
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
    const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  });

  // Bootstrap clean baseline + Phases 1-7 migrations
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

  const passwordHash = await bcrypt.hash("StrongPass!123", 6);
  await testPool.query(`INSERT INTO areas (id, name) VALUES (1, 'Hayatabad')`);
  await testPool.query(`INSERT INTO specializations (id, name) VALUES (1, 'General Physician')`);
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (101, 'Dr.Tariq Approved', 'dr1@example.pk', '03001110101', $1, 'doctor'),
      (102, 'Dr.Sana Other', 'dr2@example.pk', '03001110102', $1, 'doctor'),
      (103, 'Dr.Bilal Pending', 'dr3@example.pk', '03001110103', $1, 'doctor'),
      (104, 'Dr.Suspended', 'dr4@example.pk', '03001110104', $1, 'doctor'),
      (201, 'Patient Ali', 'p1@example.pk', '03001110201', $1, 'patient'),
      (202, 'Patient Zara', 'p2@example.pk', '03001110202', $1, 'patient'),
      (301, 'System Admin', 'admin@example.pk', '03001110301', $1, 'admin')`,
    [passwordHash]
  );
  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender, address) VALUES
      (201, 201, '1992-05-14', 'male', 'Phase 3 Hayatabad, Peshawar'),
      (202, 202, '1996-09-22', 'female', 'Saddar, Peshawar')`
  );
  await testPool.query(
    `INSERT INTO doctors (
      id, user_id, specialization_id, area_id, qualification, experience,
      consultation_fee, clinic_name, address, is_verified, verification_status,
      pmdc_number, accepting_appointments
    ) VALUES
      (101, 101, 1, 1, 'MBBS, FCPS', 10, 1500, 'Hayatabad Care', 'Phase 4 Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-70101-P', TRUE),
      (102, 102, 1, 1, 'MBBS', 5, 1000, 'Saddar Clinic', 'Saddar, Peshawar', TRUE, 'approved', 'PMDC-70102-P', TRUE),
      (103, 103, 1, 1, 'MBBS', 2, 800, 'Pending Clinic', 'University Town, Peshawar', FALSE, 'pending', 'PMDC-70103-P', TRUE),
      (104, 104, 1, 1, 'MBBS', 4, 1000, 'Suspended Clinic', 'Cantt, Peshawar', TRUE, 'suspended', 'PMDC-70104-P', TRUE)`
  );
  await testPool.query(
    `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
    VALUES
      (101, 0, '08:00:00', '22:00:00', TRUE),
      (101, 1, '08:00:00', '22:00:00', TRUE),
      (101, 2, '08:00:00', '22:00:00', TRUE),
      (101, 3, '08:00:00', '22:00:00', TRUE),
      (101, 4, '08:00:00', '22:00:00', TRUE),
      (101, 5, '08:00:00', '22:00:00', TRUE),
      (101, 6, '08:00:00', '22:00:00', TRUE)`
  );
  await testPool.query(`SELECT setval('users_id_seq', 500)`);
  await testPool.query(`SELECT setval('patients_id_seq', 500)`);
  await testPool.query(`SELECT setval('doctors_id_seq', 500)`);

  const app = loadAppAgainstDisposablePool(testPool);
  const { signAuthToken } = require("../utils/jwtUtils");

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const dr1Token = signAuthToken({ id: 101, role: "doctor", email: "dr1@example.pk", password: passwordHash });
  const dr2Token = signAuthToken({ id: 102, role: "doctor", email: "dr2@example.pk", password: passwordHash });
  const drPendingToken = signAuthToken({ id: 103, role: "doctor", email: "dr3@example.pk", password: passwordHash });
  const drSuspendedToken = signAuthToken({ id: 104, role: "doctor", email: "dr4@example.pk", password: passwordHash });
  const p1Token = signAuthToken({ id: 201, role: "patient", email: "p1@example.pk", password: passwordHash });
  const p2Token = signAuthToken({ id: 202, role: "patient", email: "p2@example.pk", password: passwordHash });
  const adminToken = signAuthToken({ id: 301, role: "admin", email: "admin@example.pk", password: passwordHash });

  let childMemberId;
  let restrictedMemberId;
  let inactiveMemberId;
  let p2MemberId;
  let selfConfirmedApptId;
  let childConfirmedApptId;
  let restrictedConfirmedApptId;
  let pendingApptId;
  let dr2ConfirmedApptId;
  let selfPdfRecordId;
  let childNoteRecordId;
  let selfPrivateHiddenRecordId;
  let restrictedRecId;
  let issuedRxId;

  await t.test("1. Auth, Role & Family Member CRUD + Validation + Soft Delete", async () => {
    const unauth = await apiJson(baseUrl, "/api/patient/family-members");
    assert.equal(unauth.status, 401);

    const adminDeniedFamily = await apiJson(baseUrl, "/api/patient/family-members", { token: adminToken });
    assert.equal(adminDeniedFamily.status, 403);

    const missingConsent = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p1Token,
      body: { full_name: "Ahmed Ali", relationship: "child", consent_confirmed: false },
    });
    assert.equal(missingConsent.status, 400);

    const futureDob = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p1Token,
      body: {
        full_name: "Ahmed Ali",
        relationship: "child",
        date_of_birth: "2099-01-01",
        consent_confirmed: true,
      },
    });
    assert.equal(futureDob.status, 400);

    const badGender = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p1Token,
      body: {
        full_name: "Ahmed Ali",
        relationship: "child",
        gender: "prefer_not_to_say",
        consent_confirmed: true,
      },
    });
    assert.equal(badGender.status, 400);

    const createChild = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p1Token,
      body: {
        full_name: "Ahmed Ali",
        relationship: "child",
        date_of_birth: "2018-03-10",
        gender: "male",
        blood_group: "O+",
        phone: "+92 301 5550101",
        allergies_summary: "Penicillin",
        chronic_conditions_summary: "Mild asthma",
        can_view_records: true,
        can_book_appointments: true,
        consent_confirmed: true,
      },
    });
    assert.equal(createChild.status, 201);
    assert.equal(createChild.data.member.phone, "03015550101");
    childMemberId = createChild.data.member.id;

    const createRestricted = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p1Token,
      body: {
        full_name: "Fatima Bibi",
        relationship: "parent",
        date_of_birth: "1964-01-20",
        gender: "female",
        can_view_records: false,
        can_book_appointments: true,
        consent_confirmed: true,
      },
    });
    assert.equal(createRestricted.status, 201);
    restrictedMemberId = createRestricted.data.member.id;

    const createNoBook = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p1Token,
      body: {
        full_name: "Usman Khan",
        relationship: "sibling",
        can_view_records: true,
        can_book_appointments: false,
        consent_confirmed: true,
      },
    });
    assert.equal(createNoBook.status, 201);
    inactiveMemberId = createNoBook.data.member.id;

    const createP2 = await apiJson(baseUrl, "/api/patient/family-members", {
      method: "POST",
      token: p2Token,
      body: {
        full_name: "Zara Son",
        relationship: "child",
        consent_confirmed: true,
      },
    });
    assert.equal(createP2.status, 201);
    p2MemberId = createP2.data.member.id;

    // Cross-patient update/delete blocked
    const crossUpdate = await apiJson(baseUrl, `/api/patient/family-members/${p2MemberId}`, {
      method: "PUT",
      token: p1Token,
      body: { full_name: "Hijacked", relationship: "other" },
    });
    assert.equal(crossUpdate.status, 404);

    const ownUpdate = await apiJson(baseUrl, `/api/patient/family-members/${childMemberId}`, {
      method: "PUT",
      token: p1Token,
      body: { blood_group: "A+" },
    });
    assert.equal(ownUpdate.status, 200);
    assert.equal(ownUpdate.data.member.blood_group, "A+");
    assert.equal(ownUpdate.data.member.full_name, "Ahmed Ali");

    // Soft-deactivate inactiveMemberId after testing can_book_appointments=false
    const listActive = await apiJson(baseUrl, "/api/patient/family-members", { token: p1Token });
    assert.equal(listActive.status, 200);
    assert.equal(listActive.data.members.length, 3);
  });

  await t.test("2. Appointment Booking with Optional family_member_id", async () => {
    const futureDate = "2030-06-15";

    // Self booking still works
    const selfBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        appointment_date: futureDate,
        appointment_time: "09:00",
        reason: "Routine checkup",
      },
    });
    assert.equal(selfBook.status, 201);
    selfConfirmedApptId = selfBook.data.appointment.id;
    assert.equal(selfBook.data.appointment.family_member_id, undefined);

    // Family member booking succeeds
    const childBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        family_member_id: childMemberId,
        appointment_date: futureDate,
        appointment_time: "09:30",
        reason: "Pediatric cough",
      },
    });
    assert.equal(childBook.status, 201);
    assert.equal(Number(childBook.data.appointment.family_member_id), Number(childMemberId));
    childConfirmedApptId = childBook.data.appointment.id;

    // Restricted view family member booking (can_book_appointments=true)
    const restrictedBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        family_member_id: restrictedMemberId,
        appointment_date: futureDate,
        appointment_time: "10:00",
      },
    });
    assert.equal(restrictedBook.status, 201);
    restrictedConfirmedApptId = restrictedBook.data.appointment.id;

    // can_book_appointments=false rejected 403
    const blockedBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        family_member_id: inactiveMemberId,
        appointment_date: futureDate,
        appointment_time: "10:30",
      },
    });
    assert.equal(blockedBook.status, 403);

    // Cross-patient family_member_id rejected 404
    const crossBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        family_member_id: p2MemberId,
        appointment_date: futureDate,
        appointment_time: "10:30",
      },
    });
    assert.equal(crossBook.status, 404);

    // Soft-deactivate inactiveMemberId & reject booking for inactive member
    const delRes = await apiJson(baseUrl, `/api/patient/family-members/${inactiveMemberId}`, {
      method: "DELETE",
      token: p1Token,
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.member.is_active, false);

    const inactiveBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        family_member_id: inactiveMemberId,
        appointment_date: futureDate,
        appointment_time: "11:00",
      },
    });
    assert.equal(inactiveBook.status, 400);

    // Unconsented family member (consent_confirmed=false in DB) is rejected at booking runtime (403)
    const unconsentedRes = await testPool.query(
      `INSERT INTO public.patient_family_members (
         patient_id, full_name, relationship, can_view_records, can_book_appointments, consent_confirmed
       ) VALUES (201, 'Unconsented Cousin', 'other', TRUE, TRUE, FALSE)
       RETURNING id`
    );
    const unconsentedId = unconsentedRes.rows[0].id;
    const unconsentedBook = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: p1Token,
      body: {
        doctor_id: 101,
        family_member_id: unconsentedId,
        appointment_date: futureDate,
        appointment_time: "11:30",
      },
    });
    assert.equal(unconsentedBook.status, 403);
    assert.match(unconsentedBook.data.message, /consent/i);
    await testPool.query(`DELETE FROM public.patient_family_members WHERE id = $1`, [unconsentedId]);

    // Doctor roster DTO includes family_member_name & relationship without exposing sensitive clinical summaries
    const drApptList = await apiJson(baseUrl, "/api/doctor/appointments", { token: dr1Token });
    assert.equal(drApptList.status, 200);
    const drAppts = drApptList.data.appointments || [];
    const drFamilyAppt = drAppts.find((a) => Number(a.id) === Number(childConfirmedApptId));
    const drSelfAppt = drAppts.find((a) => Number(a.id) === Number(selfConfirmedApptId));
    assert.ok(drFamilyAppt && drSelfAppt);
    assert.equal(drFamilyAppt.family_member_name, "Ahmed Ali");
    assert.equal(drFamilyAppt.family_member_relationship, "child");
    assert.equal(drFamilyAppt.patient_name, "Patient Ali");
    assert.equal(drFamilyAppt.allergies_summary, undefined);
    assert.equal(drFamilyAppt.chronic_conditions_summary, undefined);
    assert.equal(drSelfAppt.family_member_id, null);
    assert.equal(drSelfAppt.family_member_name, null);

    // Seed an extra pending appointment, and one confirmed appointment for dr2 (cross-doctor tests)
    const extraRes = await testPool.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, token_number)
       VALUES
         (201, 101, '2030-06-16', '12:00:00', 'pending', '1'),
         (202, 102, '2030-06-16', '12:30:00', 'confirmed', '1')
       RETURNING id`
    );
    pendingApptId = extraRes.rows[0].id;
    dr2ConfirmedApptId = extraRes.rows[1].id;

    // Confirm the 3 target appointments
    await testPool.query(
      `UPDATE appointments SET status = 'confirmed' WHERE id = ANY($1::int[])`,
      [[selfConfirmedApptId, childConfirmedApptId, restrictedConfirmedApptId]]
    );
  });

  await t.test("3. Patient Medical Records CRUD, Private File Validation, Isolation & Orphan Cleanup", async () => {
    // Reject missing both file & notes
    const emptyRec = await apiJson(baseUrl, "/api/patient/medical-records", {
      method: "POST",
      token: p1Token,
      body: { record_type: "lab_report", title: "Empty Report" },
    });
    assert.equal(emptyRec.status, 400);

    // Reject future record_date
    const futureRec = await apiJson(baseUrl, "/api/patient/medical-records", {
      method: "POST",
      token: p1Token,
      body: {
        record_type: "lab_report",
        title: "Future Lab",
        record_date: "2099-01-01",
        notes: "Invalid date",
      },
    });
    assert.equal(futureRec.status, 400);

    // Reject appointment vs family_member scope mismatch
    const mismatchRec = await apiJson(baseUrl, "/api/patient/medical-records", {
      method: "POST",
      token: p1Token,
      body: {
        record_type: "other",
        title: "Wrong scope",
        appointment_id: childConfirmedApptId,
        notes: "Self record attached to child appt",
      },
    });
    assert.equal(mismatchRec.status, 400);

    // Reject oversized file (> 4 MB) with 413
    const hugeBuf = Buffer.alloc(4 * 1024 * 1024 + 128, 0x41);
    const oversizeRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { record_type: "lab_report", title: "Huge PDF" },
      file: { buffer: hugeBuf, filename: "huge.pdf", mimetype: "application/pdf" },
    });
    assert.equal(oversizeRes.status, 413);

    // Reject spoofed magic bytes with 415
    const spoofedRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { record_type: "lab_report", title: "Spoofed EXE" },
      file: {
        buffer: Buffer.from("MZ-this-is-not-a-pdf-signature-payload"),
        filename: "fake.pdf",
        mimetype: "application/pdf",
      },
    });
    assert.equal(spoofedRes.status, 415);

    // Reject unsupported extension with 415
    const badExtRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: { record_type: "other", title: "Bad Ext" },
      file: {
        buffer: VALID_PDF_BYTES,
        filename: "script.svg",
        mimetype: "image/svg+xml",
      },
    });
    assert.equal(badExtRes.status, 415);

    // Upload valid private PDF for self (shared)
    const selfPdfRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: {
        record_type: "lab_report",
        title: "Self CBC Panel",
        record_date: "2026-10-01",
        facility_name: "Rehman Medical Institute, Peshawar",
        notes: "Hemoglobin 13.8 g/dL",
        share_with_doctors: "true",
      },
      file: { buffer: VALID_PDF_BYTES, filename: "cbc-panel.pdf", mimetype: "application/pdf" },
    });
    assert.equal(selfPdfRes.status, 201);
    selfPdfRecordId = selfPdfRes.data.record.id;
    assert.equal(selfPdfRes.data.record.has_file, true);
    assert.equal(selfPdfRes.data.record.storage_key, undefined);
    assert.equal(selfPdfRes.data.record.storage_provider, undefined);

    // Private self record (share_with_doctors=false) + PNG
    const privateSelfRes = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: {
        record_type: "imaging",
        title: "Private X-Ray",
        share_with_doctors: "false",
      },
      file: { buffer: VALID_PNG_BYTES, filename: "xray.png", mimetype: "image/png" },
    });
    assert.equal(privateSelfRes.status, 201);
    selfPrivateHiddenRecordId = privateSelfRes.data.record.id;

    // Note-only shared record for child member
    const childNoteRes = await apiJson(baseUrl, "/api/patient/medical-records", {
      method: "POST",
      token: p1Token,
      body: {
        family_member_id: childMemberId,
        appointment_id: childConfirmedApptId,
        record_type: "vital_summary",
        title: "Pediatric Allergy Update",
        notes: "Mild rash on amoxicillin syrup",
        share_with_doctors: true,
      },
    });
    assert.equal(childNoteRes.status, 201);
    childNoteRecordId = childNoteRes.data.record.id;

    // Restricted family member record (shared=true on record, but can_view_records=false on member)
    const restrictedRec = await apiMultipart(baseUrl, "/api/patient/medical-records", {
      token: p1Token,
      fields: {
        family_member_id: restrictedMemberId,
        record_type: "lab_report",
        title: "Mother Thyroid Report",
        share_with_doctors: "true",
      },
      file: { buffer: VALID_PDF_BYTES, filename: "thyroid.pdf", mimetype: "application/pdf" },
    });
    assert.equal(restrictedRec.status, 201);
    restrictedRecId = restrictedRec.data.record.id;

    // Removing notes on a note-only record rejected 400
    const blankNotesRes = await apiJson(baseUrl, `/api/patient/medical-records/${childNoteRecordId}`, {
      method: "PATCH",
      token: p1Token,
      body: { notes: "" },
    });
    assert.equal(blankNotesRes.status, 400);

    // Filtering by scope
    const selfList = await apiJson(baseUrl, "/api/patient/medical-records?family_member_scope=self", {
      token: p1Token,
    });
    assert.equal(selfList.status, 200);
    assert.equal(selfList.data.records.length, 2);

    const memberList = await apiJson(
      baseUrl,
      `/api/patient/medical-records?family_member_id=${childMemberId}`,
      { token: p1Token }
    );
    assert.equal(memberList.status, 200);
    assert.equal(memberList.data.records.length, 1);
    assert.equal(memberList.data.records[0].id, childNoteRecordId);

    // Partial PATCH preserves omitted fields
    const patchRec = await apiJson(baseUrl, `/api/patient/medical-records/${selfPdfRecordId}`, {
      method: "PATCH",
      token: p1Token,
      body: { title: "Self CBC Panel (Verified)" },
    });
    assert.equal(patchRec.status, 200);
    assert.equal(patchRec.data.record.title, "Self CBC Panel (Verified)");
    assert.equal(patchRec.data.record.facility_name, "Rehman Medical Institute, Peshawar");
    assert.equal(patchRec.data.record.share_with_doctors, true);

    // Stream file as owner
    const streamOwner = await fetch(`${baseUrl}/api/patient/medical-records/${selfPdfRecordId}/file`, {
      headers: { Authorization: `Bearer ${p1Token}` },
    });
    assert.equal(streamOwner.status, 200);
    assert.equal(streamOwner.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(streamOwner.headers.get("x-content-type-options"), "nosniff");
    const streamedBuf = Buffer.from(await streamOwner.arrayBuffer());
    assert.deepEqual(streamedBuf, VALID_PDF_BYTES);

    // Cross-patient GET, PATCH, DELETE, file stream denied
    assert.equal(
      (await apiJson(baseUrl, `/api/patient/medical-records/${selfPdfRecordId}`, { token: p2Token })).status,
      404
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/patient/medical-records/${selfPdfRecordId}/file`, {
        headers: { Authorization: `Bearer ${p2Token}` },
      })).status,
      404
    );

    // Soft delete privateSelfRes and verify excluded
    const delSelf = await apiJson(baseUrl, `/api/patient/medical-records/${selfPrivateHiddenRecordId}`, {
      method: "DELETE",
      token: p1Token,
    });
    assert.equal(delSelf.status, 200);
    const getDeleted = await apiJson(baseUrl, `/api/patient/medical-records/${selfPrivateHiddenRecordId}`, {
      token: p1Token,
    });
    assert.equal(getDeleted.status, 404);

    // Orphan file cleanup check when DB insert fails (concurrency-safe exact path capture)
    const medicalRecordService = require("../services/medicalRecordService");
    const medicalRecordModel = require("../models/medicalRecordModel");
    const origCreate = medicalRecordModel.createRecord;
    const origWriteFile = fs.promises.writeFile;
    let capturedWrittenPath = null;
    fs.promises.writeFile = async function patchedWrite(filePath, ...rest) {
      if (String(filePath).startsWith(localMedicalDir)) {
        capturedWrittenPath = String(filePath);
      }
      return origWriteFile.call(this, filePath, ...rest);
    };
    medicalRecordModel.createRecord = async () => {
      throw new Error("Simulated DB failure after file store");
    };
    try {
      await assert.rejects(
        () =>
          medicalRecordService.createPatientRecord({
            userId: 201,
            body: { record_type: "lab_report", title: "DB Fail After File Write" },
            file: {
              buffer: VALID_PDF_BYTES,
              size: VALID_PDF_BYTES.length,
              originalname: "orphan-db-fail.pdf",
              mimetype: "application/pdf",
            },
            clientIp: "127.0.0.1",
          }),
        /Simulated DB failure/
      );
    } finally {
      fs.promises.writeFile = origWriteFile;
      medicalRecordModel.createRecord = origCreate;
    }
    assert.ok(capturedWrittenPath, "Expected temporary private file write before DB failure");
    assert.equal(fs.existsSync(capturedWrittenPath), false);
  });

  await t.test("4. Doctor Medical Context Authorization, Privacy Isolation & File Access", async () => {
    // Admin blocked 403
    assert.equal(
      (await apiJson(baseUrl, `/api/doctor/appointments/${selfConfirmedApptId}/medical-context`, { token: adminToken })).status,
      403
    );

    // Unverified doctor blocked 403
    assert.equal(
      (await apiJson(baseUrl, `/api/doctor/appointments/${selfConfirmedApptId}/medical-context`, { token: drPendingToken })).status,
      403
    );

    // Suspended doctor blocked 403
    assert.equal(
      (await apiJson(baseUrl, `/api/doctor/appointments/${selfConfirmedApptId}/medical-context`, { token: drSuspendedToken })).status,
      403
    );

    // Pending appointment blocked 403
    assert.equal(
      (await apiJson(baseUrl, `/api/doctor/appointments/${pendingApptId}/medical-context`, { token: dr1Token })).status,
      403
    );

    // Cross-doctor access blocked 403 & audited
    assert.equal(
      (await apiJson(baseUrl, `/api/doctor/appointments/${selfConfirmedApptId}/medical-context`, { token: dr2Token })).status,
      403
    );

    // Self confirmed appointment sees ONLY self shared records (not child records, not deleted/unshared)
    const selfCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${selfConfirmedApptId}/medical-context`,
      { token: dr1Token }
    );
    assert.equal(selfCtx.status, 200);
    assert.equal(selfCtx.data.subject_patient.scope, "self");
    assert.equal(selfCtx.data.records_access_restricted, false);
    assert.deepEqual(selfCtx.data.doctor_snapshot, {
      doctor_name: "Dr.Tariq Approved",
      doctor_pmdc: "PMDC-70101-P",
      doctor_qualification: "MBBS, FCPS",
      clinic_name: "Hayatabad Care",
      clinic_address: "Phase 4 Hayatabad, Peshawar",
    });
    assert.equal(selfCtx.data.records.length, 1);
    assert.equal(selfCtx.data.records[0].id, selfPdfRecordId);
    assert.equal(selfCtx.data.records[0].storage_key, undefined);

    // Child confirmed appointment sees ONLY child shared records (never self records!)
    const childCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${childConfirmedApptId}/medical-context`,
      { token: dr1Token }
    );
    assert.equal(childCtx.status, 200);
    assert.equal(childCtx.data.subject_patient.scope, "family_member");
    assert.equal(childCtx.data.subject_patient.allergies_summary, "Penicillin");
    assert.equal(childCtx.data.records.length, 1);
    assert.equal(childCtx.data.records[0].id, childNoteRecordId);

    // Restricted family member (can_view_records=false) withholds records & file download
    const restrictedCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${restrictedConfirmedApptId}/medical-context`,
      { token: dr1Token }
    );
    assert.equal(restrictedCtx.status, 200);
    assert.equal(restrictedCtx.data.records_access_restricted, true);
    assert.equal(restrictedCtx.data.records.length, 0);
    assert.deepEqual(restrictedCtx.data.doctor_snapshot, {
      doctor_name: "Dr.Tariq Approved",
      doctor_pmdc: "PMDC-70101-P",
      doctor_qualification: "MBBS, FCPS",
      clinic_name: "Hayatabad Care",
      clinic_address: "Phase 4 Hayatabad, Peshawar",
    });

    // Include inactive query shows deactivated family member
    const withInactive = await apiJson(baseUrl, "/api/patient/family-members?include_inactive=true", {
      token: p1Token,
    });
    assert.equal(withInactive.status, 200);
    assert.equal(withInactive.data.members.length, 3);

    // Doctor can stream authorized shared self record file for selfConfirmedApptId
    const drStream = await fetch(
      `${baseUrl}/api/doctor/appointments/${selfConfirmedApptId}/medical-records/${selfPdfRecordId}/file`,
      { headers: { Authorization: `Bearer ${dr1Token}` } }
    );
    assert.equal(drStream.status, 200);
    assert.deepEqual(Buffer.from(await drStream.arrayBuffer()), VALID_PDF_BYTES);

    // Doctor CANNOT stream restricted family member file when can_view_records = false (403)
    const restrictedStream = await fetch(
      `${baseUrl}/api/doctor/appointments/${restrictedConfirmedApptId}/medical-records/${restrictedRecId}/file`,
      { headers: { Authorization: `Bearer ${dr1Token}` } }
    );
    assert.equal(restrictedStream.status, 403);

    // Doctor CANNOT stream selfPdfRecordId via childConfirmedApptId (cross-family scope blocked 404)
    const crossScopeStream = await fetch(
      `${baseUrl}/api/doctor/appointments/${childConfirmedApptId}/medical-records/${selfPdfRecordId}/file`,
      { headers: { Authorization: `Bearer ${dr1Token}` } }
    );
    assert.equal(crossScopeStream.status, 404);

    // Doctor context on completed appointment succeeds, cancelled appointment denied (403)
    await testPool.query(`UPDATE appointments SET status = 'completed' WHERE id = $1`, [selfConfirmedApptId]);
    const completedCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${selfConfirmedApptId}/medical-context`,
      { token: dr1Token }
    );
    assert.equal(completedCtx.status, 200);
    assert.equal(completedCtx.data.records.length, 1);

    await testPool.query(`UPDATE appointments SET status = 'cancelled' WHERE id = $1`, [pendingApptId]);
    const cancelledCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${pendingApptId}/medical-context`,
      { token: dr1Token }
    );
    assert.equal(cancelledCtx.status, 403);
    await testPool.query(`UPDATE appointments SET status = 'pending' WHERE id = $1`, [pendingApptId]);
  });

  await t.test("5. Prescriptions Lifecycle, Snapshots, Duplicate Rejection, Amendments & Patient View", async () => {
    const futureFollowUp = "2030-07-01";
    const pastFollowUp = "2020-01-01";

    // Reject unverified doctor
    const unverifiedRx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${selfConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: drPendingToken,
        body: {
          diagnosis: "Viral URI",
          items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "TDS", duration: "5 days" }],
        },
      }
    );
    assert.equal(unverifiedRx.status, 403);

    // Reject empty items
    const emptyItems = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${selfConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: { diagnosis: "Viral URI", items: [] },
      }
    );
    assert.equal(emptyItems.status, 400);

    // Reject past follow_up_date
    const pastFollow = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${selfConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: {
          follow_up_date: pastFollowUp,
          items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "TDS", duration: "5 days" }],
        },
      }
    );
    assert.equal(pastFollow.status, 400);

    // Reject pending appointment (409)
    const pendingRx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${pendingApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: {
          items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "TDS", duration: "5 days" }],
        },
      }
    );
    assert.equal(pendingRx.status, 409);

    // Reject cross-doctor issue (403)
    const crossDocRx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${dr2ConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: {
          items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "TDS", duration: "5 days" }],
        },
      }
    );
    assert.equal(crossDocRx.status, 403);

    // Issue prescription for childConfirmedApptId (201)
    const issueChild = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${childConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: {
          chief_complaint: "Dry cough for 3 days",
          diagnosis: "Acute bronchitis",
          vitals_json: { temperature_f: 99.6, spo2: 98 },
          clinical_notes: "Chest clear on auscultation",
          general_instructions: "Warm fluids and rest",
          follow_up_date: futureFollowUp,
          items: [
            {
              medicine_name: "Salbutamol Syrup",
              dosage: "2.5 ml",
              frequency: "BD",
              duration: "5 days",
              route: "oral",
              timing_instruction: "After breakfast and dinner",
            },
          ],
        },
      }
    );
    assert.equal(issueChild.status, 201);
    issuedRxId = issueChild.data.prescription.id;
    assert.equal(issueChild.data.prescription.status, "issued");
    assert.equal(issueChild.data.prescription.doctor_name_snapshot, "Dr.Tariq Approved");
    assert.equal(issueChild.data.prescription.doctor_pmdc_snapshot, "PMDC-70101-P");
    assert.equal(issueChild.data.prescription.patient_name_snapshot, "Ahmed Ali");
    assert.equal(issueChild.data.prescription.items.length, 1);

    // Duplicate prescription for same appointment rejected (409)
    const dupRx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${childConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: {
          diagnosis: "Duplicate attempt",
          items: [{ medicine_name: "Panadol", dosage: "500mg", frequency: "OD", duration: "1 day" }],
        },
      }
    );
    assert.equal(dupRx.status, 409);

    // Doctor GET prescription by appointment
    const docGetRx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${childConfirmedApptId}/prescription`,
      { token: dr1Token }
    );
    assert.equal(docGetRx.status, 200);
    assert.equal(docGetRx.data.prescription.id, issuedRxId);

    // Mutate doctor & family member name after issuance to verify historical snapshot preservation
    await testPool.query(`UPDATE users SET name = 'Dr.Tariq Renamed' WHERE id = 101`);
    await testPool.query(`UPDATE patient_family_members SET full_name = 'Ahmed Renamed' WHERE id = $1`, [childMemberId]);

    // Amend prescription (status='amended', immutable snapshots preserved!)
    const amendRx = await apiJson(baseUrl, `/api/doctor/prescriptions/${issuedRxId}`, {
      method: "PATCH",
      token: dr1Token,
      body: {
        diagnosis: "Acute bronchitis (resolving)",
        items: [
          {
            medicine_name: "Salbutamol Syrup",
            dosage: "2.5 ml",
            frequency: "OD",
            duration: "3 days",
          },
          {
            medicine_name: "Vitamin C Chewable",
            dosage: "250mg",
            frequency: "OD",
            duration: "7 days",
          },
        ],
      },
    });
    assert.equal(amendRx.status, 200);
    assert.equal(amendRx.data.prescription.status, "amended");
    assert.equal(amendRx.data.prescription.doctor_name_snapshot, "Dr.Tariq Approved");
    assert.equal(amendRx.data.prescription.patient_name_snapshot, "Ahmed Ali");
    assert.equal(amendRx.data.prescription.items.length, 2);
    assert.equal(amendRx.data.prescription.chief_complaint, "Dry cough for 3 days");

    // Cross-doctor amend denied (403)
    const crossAmend = await apiJson(baseUrl, `/api/doctor/prescriptions/${issuedRxId}`, {
      method: "PATCH",
      token: dr2Token,
      body: { diagnosis: "Tampered" },
    });
    assert.equal(crossAmend.status, 403);

    // Issue prescription on restricted member appointment, verify can_view_records=false hides it from patient view
    const restrictedRx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${restrictedConfirmedApptId}/prescription`,
      {
        method: "POST",
        token: dr1Token,
        body: {
          diagnosis: "Hypertension follow-up",
          items: [{ medicine_name: "Amlodipine", dosage: "5mg", frequency: "OD", duration: "14 days" }],
        },
      }
    );
    assert.equal(restrictedRx.status, 201);
    const restrictedRxId = restrictedRx.data.prescription.id;

    // Guardian/patient list & detail remain visible for own dependents even when doctor record sharing (can_view_records=false) is turned off
    const patientList = await apiJson(baseUrl, "/api/patient/prescriptions", { token: p1Token });
    assert.equal(patientList.status, 200);
    assert.equal(patientList.data.prescriptions.length, 2);
    const listIds = new Set(patientList.data.prescriptions.map((r) => Number(r.id)));
    assert.ok(listIds.has(Number(issuedRxId)));
    assert.ok(listIds.has(Number(restrictedRxId)));

    const guardianRestrictedRx = await apiJson(
      baseUrl,
      `/api/patient/prescriptions/${restrictedRxId}`,
      { token: p1Token }
    );
    assert.equal(guardianRestrictedRx.status, 200);
    assert.equal(Number(guardianRestrictedRx.data.prescription.id), Number(restrictedRxId));

    // Confirm doctors remain restricted from historical dependent records when can_view_records=false
    const drRestrictedCtx = await apiJson(
      baseUrl,
      `/api/doctor/appointments/${restrictedConfirmedApptId}/medical-context`,
      { token: dr1Token }
    );
    assert.equal(drRestrictedCtx.status, 200);
    assert.equal(drRestrictedCtx.data.records_access_restricted, true);
    assert.equal(drRestrictedCtx.data.records.length, 0);
    assert.equal(drRestrictedCtx.data.prior_prescriptions.length, 0);

    // Cross-patient detail denied
    assert.equal(
      (await apiJson(baseUrl, `/api/patient/prescriptions/${issuedRxId}`, { token: p2Token })).status,
      404
    );

    // Admin blocked from prescription endpoints
    assert.equal(
      (await apiJson(baseUrl, `/api/patient/prescriptions/${issuedRxId}`, { token: adminToken })).status,
      403
    );

    // Verify notification was generated for issued prescription & audit logs contain safe metadata only
    const notifCheck = await testPool.query(
      `SELECT type, title FROM notifications WHERE user_id = 201 AND type = 'prescription_issued'`
    );
    assert.ok(notifCheck.rows.length >= 1);

    const auditCheck = await testPool.query(
      `SELECT actor_role, resource_type, action FROM medical_access_audit_logs ORDER BY id ASC`
    );
    const actions = new Set(auditCheck.rows.map((r) => `${r.actor_role}:${r.resource_type}:${r.action}`));
    assert.ok(actions.has("patient:family_member:created"));
    assert.ok(actions.has("patient:medical_record:created"));
    assert.ok(actions.has("patient:medical_record:downloaded"));
    assert.ok(actions.has("doctor:medical_context:viewed"));
    assert.ok(actions.has("doctor:medical_context:denied"));
    assert.ok(actions.has("doctor:prescription:created"));
    assert.ok(actions.has("doctor:prescription:updated"));
    assert.ok(actions.has("doctor:prescription:denied"));
  });
});
