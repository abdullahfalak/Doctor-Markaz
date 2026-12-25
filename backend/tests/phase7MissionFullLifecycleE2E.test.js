const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const { io: socketIoClient } = require(
  path.resolve(__dirname, "../../frontend/node_modules/socket.io-client")
);

const DISPOSABLE_DB = "doctor_markaz_mission_lifecycle_e2e";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-mission-lifecycle-e2e";

const VALID_PDF_BYTES = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
);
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
  const backendRoot = path.resolve(__dirname, "..");
  const nodeModulesDir = path.join(backendRoot, "node_modules");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot) && !key.startsWith(nodeModulesDir)) {
      delete require.cache[key];
    }
  }
}

function loadServerAgainstDisposablePool(disposablePool) {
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
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

function pktPartsFromNow(offsetMinutes = 0) {
  const pktMs = Date.now() + 5 * 60 * 60 * 1000 + offsetMinutes * 60 * 1000;
  const d = new Date(pktMs);
  return {
    dateStr: d.toISOString().slice(0, 10),
    timeStr: `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:00`,
    dayOfWeek: d.getUTCDay(),
  };
}

function futurePktDate(daysAhead) {
  const pktMs = Date.now() + 5 * 60 * 60 * 1000 + daysAhead * 86400000;
  const d = new Date(pktMs);
  return {
    dateStr: d.toISOString().slice(0, 10),
    dayOfWeek: d.getUTCDay(),
  };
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

test("Complete Platform Lifecycle E2E: Patient, Doctor, Admin, PMDC, Queue, Payments, Video Signaling & Clinical Phase 7", async (t) => {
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

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 12 });
  const localMedicalDir = path.join(__dirname, "..", "private_uploads", "medical_records");
  const localVerifDir = path.join(__dirname, "..", "private_uploads", "verification");

  let server;
  let ioRef;
  const socketsToClose = [];

  t.after(async () => {
    for (const s of socketsToClose) {
      try {
        s.disconnect();
      } catch {
        // ignore
      }
    }
    if (ioRef && typeof ioRef.close === "function") {
      await new Promise((resolve) => ioRef.close(resolve)).catch(() => {});
    }
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve)).catch(() => {});
    }

    for (const [table, dir] of [
      ["medical_records", localMedicalDir],
      ["doctor_verification_documents", localVerifDir],
    ]) {
      try {
        const res = await testPool.query(
          `SELECT storage_key FROM public.${table} WHERE storage_key IS NOT NULL`
        );
        for (const row of res.rows) {
          const target = path.join(dir, path.basename(row.storage_key));
          if (fs.existsSync(target)) {
            fs.unlinkSync(target);
          }
        }
      } catch {
        // ignore if table missing
      }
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

  // 1. Bootstrap disposable DB with baseline + all 9 incremental migrations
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

  // Seed Peshawar-only lookups and an admin account
  await testPool.query(`
    INSERT INTO areas (id, name, latitude, longitude) VALUES
      (1, 'Hayatabad', 33.9985, 71.4388),
      (2, 'University Town', 34.0006, 71.5011)
  `);
  await testPool.query(`
    INSERT INTO specializations (id, name) VALUES
      (1, 'Cardiologist'),
      (2, 'General Physician')
  `);
  const adminPasswordHash = await bcrypt.hash("AdminStrong!123", 6);
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role)
     VALUES (1, 'Portal Admin', 'admin.e2e@doctormarkaz.local', '03000000001', $1, 'admin')`,
    [adminPasswordHash]
  );
  await testPool.query(`SELECT setval('users_id_seq', (SELECT COALESCE(MAX(id), 1) FROM users))`);
  await testPool.query(`SELECT setval('areas_id_seq', (SELECT COALESCE(MAX(id), 1) FROM areas))`);
  await testPool.query(`SELECT setval('specializations_id_seq', (SELECT COALESCE(MAX(id), 1) FROM specializations))`);

  const app = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(app);
  ioRef = app.attachVideoSignaling(server, { isOriginAllowed: app.isOriginAllowed });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // 2. Public Discovery & Peshawar Scope Baseline + Unauthenticated Gate
  const publicAreas = await apiJson(baseUrl, "/api/public/areas");
  assert.equal(publicAreas.status, 200);
  assert.equal(publicAreas.data.areas.length, 2);

  const unauthDash = await apiJson(baseUrl, "/api/appointments/my");
  assert.equal(unauthDash.status, 401);

  // 3. Admin Login
  const adminLogin = await apiJson(baseUrl, "/api/auth/login", {
    method: "POST",
    body: { phone: "03000000001", password: "AdminStrong!123" },
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;
  assert.equal(adminLogin.data.user.role, "admin");

  // 4. Doctor Self-Registration -> Must Stay Hidden Until PMDC Approved -> Upload Cert -> Admin Approve
  const expiryYear = Number(pktPartsFromNow().dateStr.slice(0, 4)) + 2;
  const docReg = await apiJson(baseUrl, "/api/auth/doctor/register", {
    method: "POST",
    body: {
      name: "Salma Afridi",
      phone: "03111111111",
      email: "dr.salma.e2e@doctormarkaz.local",
      password: "DoctorPass!123",
      specialization_id: 1,
      area_id: 1,
      qualification: "MBBS, FCPS (Cardiology)",
      experience: 8,
      consultation_fee: 2500,
      clinic_name: "Rehman Medical Institute Clinic, Hayatabad",
      address: "Phase 5 Hayatabad, Peshawar",
      bio: "Consultant cardiologist serving Hayatabad, Peshawar.",
      pmdc_number: "65432-P",
      pmdc_issue_date: "2020-01-15",
      pmdc_expiry_date: `${expiryYear}-01-15`,
    },
  });
  assert.equal(docReg.status, 201, JSON.stringify(docReg.data));
  const doctorToken = docReg.data.token;
  const doctorId = docReg.data.doctor.id;

  // Unapproved doctor must NOT appear in public Peshawar discovery
  const publicBeforeApproval = await apiJson(baseUrl, "/api/doctors");
  assert.equal(publicBeforeApproval.status, 200);
  assert.equal(publicBeforeApproval.data.doctors.length, 0);

  // Patient tries to access doctor endpoint -> 403
  const patReg = await apiJson(baseUrl, "/api/auth/register", {
    method: "POST",
    body: {
      name: "Zainab Tariq",
      phone: "03222222222",
      email: "zainab.e2e@doctormarkaz.local",
      password: "PatientPass!123",
    },
  });
  assert.equal(patReg.status, 201);
  const patientToken = patReg.data.token;
  const patientUserId = patReg.data.user.id;

  const patTryingDocRoute = await apiJson(baseUrl, "/api/doctor/appointments", { token: patientToken });
  assert.equal(patTryingDocRoute.status, 403);

  // Doctor uploads private PMDC certificate (PNG) and Admin inspects + approves
  const docUpload = await apiMultipart(baseUrl, "/api/doctor/verification/documents", {
    token: doctorToken,
    fields: { document_type: "pmdc_certificate" },
    fileField: "document",
    file: { buffer: VALID_PNG_BYTES, mimetype: "image/png", filename: "pmdc-cert.png" },
  });
  assert.equal(docUpload.status, 201, JSON.stringify(docUpload.data));
  const verifDocId = docUpload.data.document.id;

  // Admin downloads verification file -> security headers verified
  const adminStreamVerif = await fetch(`${baseUrl}/api/admin/verification/documents/${verifDocId}/file`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminStreamVerif.status, 200);
  assert.equal(adminStreamVerif.headers.get("content-security-policy"), "sandbox");
  assert.equal(adminStreamVerif.headers.get("x-content-type-options"), "nosniff");
  await adminStreamVerif.arrayBuffer();

  // Admin approves PMDC
  const approveRes = await apiJson(baseUrl, `/api/admin/verification/doctors/${doctorId}/status`, {
    method: "PATCH",
    token: adminToken,
    body: { status: "approved" },
  });
  assert.equal(approveRes.status, 200, JSON.stringify(approveRes.data));

  // Public Peshawar search now returns the verified doctor
  const publicAfterApproval = await apiJson(baseUrl, "/api/doctors?area=Hayatabad");
  assert.equal(publicAfterApproval.status, 200);
  assert.equal(publicAfterApproval.data.doctors.length, 1);
  assert.equal(publicAfterApproval.data.doctors[0].id, doctorId);

  // 5. Doctor configures availability (with overlap validation check) & enables video consultation
  const overlapReject = await apiJson(baseUrl, "/api/doctor/availability", {
    method: "PUT",
    token: doctorToken,
    body: {
      availability: [
        { day_of_week: 1, start_time: "09:00:00", end_time: "13:00:00", is_available: true },
        { day_of_week: 1, start_time: "12:00:00", end_time: "15:00:00", is_available: true },
      ],
    },
  });
  assert.equal(overlapReject.status, 400);

  // Add full 7-day 00:00-23:45 availability for deterministic scheduling across any test day
  const allDaysSchedule = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
    day_of_week: d,
    start_time: "00:00:00",
    end_time: "23:45:00",
    is_available: true,
  }));
  const saveAvail = await apiJson(baseUrl, "/api/doctor/availability", {
    method: "PUT",
    token: doctorToken,
    body: { availability: allDaysSchedule },
  });
  assert.equal(saveAvail.status, 200, JSON.stringify(saveAvail.data));

  const docProfileUpdate = await apiJson(baseUrl, "/api/doctor/profile", {
    method: "PUT",
    token: doctorToken,
    body: {
      name: "Dr. Salma Afridi",
      specialization_id: 1,
      area_id: 1,
      qualification: "MBBS, FCPS (Cardiology)",
      experience: 8,
      consultation_fee: 2500,
      clinic_name: "Rehman Medical Institute Clinic, Hayatabad",
      address: "Phase 5 Hayatabad, Peshawar",
      bio: "Consultant cardiologist serving Hayatabad, Peshawar.",
      supports_video: true,
    },
  });
  assert.equal(docProfileUpdate.status, 200, JSON.stringify(docProfileUpdate.data));

  // 6. Patient adds Family Member + uploads Medical Record (PDF) with RBAC + Security Headers
  const famCreate = await apiJson(baseUrl, "/api/patient/family-members", {
    method: "POST",
    token: patientToken,
    body: {
      full_name: "Amina Tariq",
      relationship: "child",
      gender: "female",
      date_of_birth: "2018-04-12",
      blood_group: "B+",
      allergies_summary: "Penicillin",
      can_view_records: true,
      can_book_appointments: true,
      consent_confirmed: true,
    },
  });
  assert.equal(famCreate.status, 201, JSON.stringify(famCreate.data));
  const familyMemberId = famCreate.data.member.id;

  const medRecCreate = await apiMultipart(baseUrl, "/api/patient/medical-records", {
    token: patientToken,
    fields: {
      title: "Echo & ECG Baseline Report",
      record_type: "lab_report",
      record_date: pktPartsFromNow().dateStr,
      notes: "Hayatabad Cardiology Lab baseline ECG",
      family_member_id: familyMemberId,
      shared_with_doctors: "true",
    },
    file: { buffer: VALID_PDF_BYTES, mimetype: "application/pdf", filename: "ecg-report.pdf" },
  });
  assert.equal(medRecCreate.status, 201, JSON.stringify(medRecCreate.data));
  const medRecordId = medRecCreate.data.record.id;

  const patStreamRec = await fetch(`${baseUrl}/api/patient/medical-records/${medRecordId}/file`, {
    headers: { Authorization: `Bearer ${patientToken}` },
  });
  assert.equal(patStreamRec.status, 200);
  assert.equal(patStreamRec.headers.get("content-security-policy"), "sandbox");
  assert.equal(patStreamRec.headers.get("cache-control"), "private, no-store, max-age=0");
  await patStreamRec.arrayBuffer();

  // 7. In-Person Appointment Lifecycle: Book -> Reschedule -> Clinic Open -> Check-In -> Call Next -> Complete -> Cash Paid -> Review
  const { dateStr: bookDate1 } = futurePktDate(1);
  const { dateStr: bookDate2 } = futurePktDate(2);
  const todayPkt = pktPartsFromNow(0);

  const bookInPerson = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: doctorId,
      appointment_date: bookDate1,
      appointment_time: "10:00:00",
      reason: "Routine pediatric cardiology checkup",
      consultation_mode: "in_person",
      payment_method: "cash",
      family_member_id: familyMemberId,
    },
  });
  assert.equal(bookInPerson.status, 201, JSON.stringify(bookInPerson.data));
  const inPersonApptId = bookInPerson.data.appointment.id;

  // Double-booking exact same slot must fail (409)
  const doubleBook = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: doctorId,
      appointment_date: bookDate1,
      appointment_time: "10:00:00",
      reason: "Duplicate attempt",
    },
  });
  assert.equal(doubleBook.status, 409);

  // Reschedule to bookDate2 then confirm via doctor
  const resched1 = await apiJson(baseUrl, `/api/appointments/${inPersonApptId}/reschedule`, {
    method: "PATCH",
    token: patientToken,
    body: { appointment_date: bookDate2, appointment_time: "11:00:00" },
  });
  assert.equal(resched1.status, 200, JSON.stringify(resched1.data));

  // Book a second today in-person appointment for live queue test (time >= now or reschedule/today)
  const todayApptTime = pktPartsFromNow(15).timeStr;
  // Handle midnight rollover safeguard cleanly if near 23:45 PKT
  const useTodayTime = todayPkt.timeStr >= "23:25:00" ? "23:30:00" : todayApptTime;
  const bookToday = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: doctorId,
      appointment_date: todayPkt.dateStr,
      appointment_time: useTodayTime,
      reason: "Today walk-in evaluation",
      consultation_mode: "in_person",
      payment_method: "cash",
      family_member_id: familyMemberId,
    },
  });
  assert.equal(bookToday.status, 201, JSON.stringify(bookToday.data));
  const todayApptId = bookToday.data.appointment.id;

  const confirmToday = await apiJson(baseUrl, `/api/doctor/appointments/${todayApptId}/status`, {
    method: "PATCH",
    token: doctorToken,
    body: { status: "confirmed" },
  });
  assert.equal(confirmToday.status, 200);

  const startClinic = await apiJson(baseUrl, "/api/doctor/queue/start", {
    method: "POST",
    token: doctorToken,
  });
  assert.equal(startClinic.status, 200);

  const checkIn = await apiJson(baseUrl, `/api/appointments/${todayApptId}/check-in`, {
    method: "PATCH",
    token: patientToken,
  });
  assert.equal(checkIn.status, 200, JSON.stringify(checkIn.data));

  const callNext = await apiJson(baseUrl, "/api/doctor/queue/call-next", {
    method: "PATCH",
    token: doctorToken,
  });
  assert.equal(callNext.status, 200, JSON.stringify(callNext.data));

  // Doctor reads medical context + issues prescription v1 + amends to v2 + completes current
  const docContext = await apiJson(baseUrl, `/api/doctor/appointments/${todayApptId}/medical-context`, {
    token: doctorToken,
  });
  assert.equal(docContext.status, 200, JSON.stringify(docContext.data));
  assert.equal(docContext.data.records.length, 1);
  assert.ok(!docContext.data.prescription);

  const rxV1 = await apiJson(baseUrl, `/api/doctor/appointments/${todayApptId}/prescription`, {
    method: "POST",
    token: doctorToken,
    body: {
      diagnosis: "Innocent cardiac murmur — benign",
      clinical_notes: "Follow up if breathless",
      advice: "Hydration & yearly follow-up",
      items: [
        {
          medicine_name: "Multivitamin Syrup",
          dosage: "5ml",
          frequency: "Once daily",
          duration: "14 days",
          instructions: "After breakfast",
        },
      ],
    },
  });
  assert.equal(rxV1.status, 201, JSON.stringify(rxV1.data));
  const rxId = rxV1.data.prescription.id;

  const rxV2 = await apiJson(baseUrl, `/api/doctor/prescriptions/${rxId}`, {
    method: "PATCH",
    token: doctorToken,
    body: {
      diagnosis: "Innocent cardiac murmur — benign (confirmed)",
      amendment_reason: "Added follow-up clarity",
      items: [
        {
          medicine_name: "Multivitamin Syrup",
          dosage: "5ml",
          frequency: "Once daily",
          duration: "30 days",
          instructions: "After breakfast",
        },
        {
          medicine_name: "Vitamin D3 Drops",
          dosage: "400 IU",
          frequency: "Once daily",
          duration: "30 days",
        },
      ],
    },
  });
  assert.equal(rxV2.status, 200, JSON.stringify(rxV2.data));

  const patientVersions = await apiJson(baseUrl, `/api/patient/prescriptions/${rxId}/versions`, {
    token: patientToken,
  });
  assert.equal(patientVersions.status, 200);
  assert.equal(patientVersions.data.versions.length, 2);
  assert.equal(patientVersions.data.versions[1].items[0].sort_order, 1);
  assert.equal(patientVersions.data.versions[1].items[1].sort_order, 2);

  const completeQueue = await apiJson(baseUrl, "/api/doctor/queue/complete-current", {
    method: "PATCH",
    token: doctorToken,
  });
  assert.equal(completeQueue.status, 200);

  // Doctor marks Cash Paid + Patient verifies payment summary + Patient submits 5-star review
  const markPaid = await apiJson(baseUrl, `/api/doctor/payments/${todayApptId}/mark-paid`, {
    method: "PATCH",
    token: doctorToken,
  });
  assert.equal(markPaid.status, 200, JSON.stringify(markPaid.data));

  const patPayments = await apiJson(baseUrl, "/api/payments/my", { token: patientToken });
  assert.equal(patPayments.status, 200);
  assert.equal(Number(patPayments.data.summary.paid_total), 2500);

  const reviewRes = await apiJson(baseUrl, `/api/appointments/${todayApptId}/review`, {
    method: "POST",
    token: patientToken,
    body: { rating: 5, comment: "Excellent consultation in Hayatabad!" },
  });
  assert.equal(reviewRes.status, 201, JSON.stringify(reviewRes.data));

  const docReviews = await apiJson(baseUrl, `/api/doctors/${doctorId}/reviews`);
  assert.equal(docReviews.status, 200);
  assert.equal(Number(docReviews.data.average_rating), 5);
  assert.equal(Number(docReviews.data.total_reviews), 1);

  // 8. Video Consultation + Real Socket.IO /video-signaling Room Join, Admit & WebRTC Signal Relay
  const videoSlotTime = pktPartsFromNow(5).timeStr;
  const bookVideo = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: doctorId,
      appointment_date: pktPartsFromNow(0).dateStr,
      appointment_time: videoSlotTime,
      reason: "Online ECG review",
      consultation_mode: "online_video",
      payment_method: "cash",
    },
  });
  assert.equal(bookVideo.status, 201, JSON.stringify(bookVideo.data));
  const videoApptId = bookVideo.data.appointment.id;

  const confirmVideo = await apiJson(baseUrl, `/api/doctor/appointments/${videoApptId}/status`, {
    method: "PATCH",
    token: doctorToken,
    body: { status: "confirmed" },
  });
  assert.equal(confirmVideo.status, 200);

  const patWaiting = await apiJson(baseUrl, `/api/appointments/${videoApptId}/video/waiting`, {
    method: "POST",
    token: patientToken,
  });
  assert.equal(patWaiting.status, 200);

  const docStartVideo = await apiJson(baseUrl, `/api/doctor/appointments/${videoApptId}/video/start`, {
    method: "POST",
    token: doctorToken,
  });
  assert.equal(docStartVideo.status, 200);

  // Connect real Patient & Doctor sockets to /video-signaling and relay an SDP offer
  const connectSocket = (token) =>
    new Promise((resolve, reject) => {
      const s = socketIoClient(`${baseUrl}/video-signaling`, {
        path: "/socket.io",
        auth: { token },
        transports: ["websocket"],
        reconnection: false,
      });
      socketsToClose.push(s);
      s.once("connect", () => resolve(s));
      s.once("connect_error", reject);
    });

  const patSock = await connectSocket(patientToken);
  const docSock = await connectSocket(doctorToken);

  const patJoinAck = await new Promise((resolve) =>
    patSock.emit("consultation:join", { appointmentId: videoApptId }, resolve)
  );
  assert.equal(patJoinAck.ok, true);

  const docJoinAck = await new Promise((resolve) =>
    docSock.emit("consultation:join", { appointmentId: videoApptId }, resolve)
  );
  assert.equal(docJoinAck.ok, true);
  assert.equal(docJoinAck.peerPresent, true);

  const signalReceivedPromise = new Promise((resolve) => {
    docSock.once("webrtc:signal", resolve);
  });
  patSock.emit("webrtc:signal", {
    appointmentId: videoApptId,
    description: { type: "offer", sdp: "v=0\r\no=- 123 2 IN IP4 127.0.0.1\r\n" },
  });
  const relayed = await signalReceivedPromise;
  assert.equal(relayed.appointmentId, videoApptId);
  assert.equal(relayed.description.type, "offer");

  const docEndVideo = await apiJson(baseUrl, `/api/doctor/appointments/${videoApptId}/video/end`, {
    method: "POST",
    token: doctorToken,
    body: { complete: true },
  });
  assert.equal(docEndVideo.status, 200);

  // 9. Patient cancels future pending inPersonApptId + Admin checks stats & resets Patient password (revoking old JWT!)
  const cancelRes = await apiJson(baseUrl, `/api/appointments/${inPersonApptId}/cancel`, {
    method: "PATCH",
    token: patientToken,
  });
  assert.equal(cancelRes.status, 200);

  const adminStats = await apiJson(baseUrl, "/api/admin/stats", { token: adminToken });
  assert.equal(adminStats.status, 200);
  assert.equal(adminStats.data.stats.total_doctors, 1);
  assert.equal(adminStats.data.stats.total_patients, 1);

  const resetPwd = await apiJson(baseUrl, `/api/admin/users/${patientUserId}/reset-password`, {
    method: "POST",
    token: adminToken,
    body: { new_password: "NewResetPass!987" },
  });
  assert.equal(resetPwd.status, 200);

  // Old patientToken must be rejected immediately due to token_version bump (401)
  const oldTokenUse = await apiJson(baseUrl, "/api/patient/profile", { token: patientToken });
  assert.equal(oldTokenUse.status, 401);

  const newLogin = await apiJson(baseUrl, "/api/auth/login", {
    method: "POST",
    body: { phone: "03222222222", password: "NewResetPass!987" },
  });
  assert.equal(newLogin.status, 200);
});
