const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const { validateUploadedVerificationFile } = require("../services/privateStorage");

const DISPOSABLE_DB = "doctor_markaz_phase4_verif_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase4-verif";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));
  const host = parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1";
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    return null;
  }
  return {
    host,
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD ? parsed.DB_PASSWORD.trim() : undefined,
  };
}

function clearBackendModuleCache() {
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
  process.env.VERCEL = "";
  process.env.FORCE_CLOUDINARY_PRIVATE = "false";

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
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
    clearBackendModuleCache();
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

function addDaysUtc(days) {
  const d = new Date(Date.now() + days * 86400000);
  return d.toISOString().slice(0, 10);
}

function makeFakePdfBuffer() {
  return Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
}

function makeFakePngBuffer() {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
    Buffer.alloc(32, 1),
  ]);
}

async function apiJson(baseUrl, urlPath, { method = "GET", token, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function uploadVerificationDoc(baseUrl, token, { documentType, filename, mimeType, buffer }) {
  const form = new FormData();
  form.append("document_type", documentType);
  const blob = new Blob([buffer], { type: mimeType });
  form.append("document", blob, filename);

  const res = await fetch(`${baseUrl}/api/doctor/verification/documents`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test("validateUploadedVerificationFile rejects executable (.exe) and spoofed MIME files", () => {
  const exeRes = validateUploadedVerificationFile({
    originalname: "malware.exe",
    mimetype: "application/x-msdownload",
    size: 256,
    buffer: Buffer.from("MZ" + "0".repeat(64)),
  });
  assert.equal(exeRes.ok, false);

  const spoofExeAsPng = validateUploadedVerificationFile({
    originalname: "badge.png",
    mimetype: "image/png",
    size: 256,
    buffer: Buffer.from("MZ" + "0".repeat(64)),
  });
  assert.equal(spoofExeAsPng.ok, false);
});

test("Phase 4 Doctor Verification & Trust Suite on Disposable Local PostgreSQL", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  if (!baseCfg) {
    t.skip("No localhost PostgreSQL config found in backend/.env");
    return;
  }

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  try {
    await adminClient.connect();
  } catch (err) {
    t.skip(`Local PostgreSQL unavailable (${err.message})`);
    return;
  }

  let testPool;
  let server;
  const uploadedLocalFiles = [];

  t.after(async () => {
    for (const key of uploadedLocalFiles) {
      const target = path.join(__dirname, "..", "private_uploads", "verification", key);
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (testPool) {
      await testPool.end().catch(() => {});
    }
    try {
      await adminClient.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [DISPOSABLE_DB]
      );
      await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB}`);
    } finally {
      await adminClient.end().catch(() => {});
      clearBackendModuleCache();
    }
  });

  await adminClient.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [DISPOSABLE_DB]
  );
  await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB}`);
  await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB });

  await testPool.query(`
    CREATE TABLE specializations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE areas (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) UNIQUE NOT NULL,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE,
      phone VARCHAR(50) UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'patient',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE patients (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date_of_birth DATE,
      gender VARCHAR(20),
      address TEXT
    );
    CREATE TABLE doctors (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      specialization_id INTEGER REFERENCES specializations(id) ON DELETE SET NULL,
      area_id INTEGER REFERENCES areas(id) ON DELETE SET NULL,
      qualification VARCHAR(255),
      experience INTEGER DEFAULT 0,
      consultation_fee NUMERIC(10,2) DEFAULT 0,
      clinic_name VARCHAR(255),
      address TEXT,
      bio TEXT,
      profile_image TEXT,
      is_verified BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      is_read BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE doctor_daily_queues (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      queue_date DATE NOT NULL,
      is_clinic_open BOOLEAN DEFAULT FALSE,
      current_serving_token VARCHAR(50),
      current_appointment_id INTEGER,
      started_at TIMESTAMP,
      ended_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (doctor_id, queue_date)
    );
    CREATE TABLE doctor_availability (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL,
      start_time TIME NOT NULL,
      end_time TIME NOT NULL,
      is_available BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE appointments (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      appointment_date DATE NOT NULL,
      appointment_time TIME NOT NULL,
      status VARCHAR(50) DEFAULT 'pending',
      reason TEXT,
      token_number VARCHAR(50),
      queue_status VARCHAR(50) DEFAULT 'booked',
      check_in_time TIMESTAMP,
      guest_name VARCHAR(255),
      guest_phone VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      migration_name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
      execution_summary JSONB
    );
  `);

  const migrationFiles = [
    "add_video_consultation_columns.sql",
    "add_doctor_verification_workflow.sql",
    "add_notification_system_columns.sql",
    "add_live_availability_queue_controls.sql",
    "add_phase4_verification_trust_enhancements.sql",
  ];
  for (const mf of migrationFiles) {
    const sql = fs.readFileSync(path.join(__dirname, "..", "migrations", mf), "utf8");
    await testPool.query(sql);
  }
  // Idempotent replay of Phase 4 migration
  await testPool.query(
    fs.readFileSync(
      path.join(__dirname, "..", "migrations", "add_phase4_verification_trust_enhancements.sql"),
      "utf8"
    )
  );

  await testPool.query(`INSERT INTO specializations (name) VALUES ('Medicine')`);
  await testPool.query(
    `INSERT INTO areas (name, latitude, longitude) VALUES ('Peshawar', 34.0006, 71.5369)`
  );

  const adminUser = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Platform Admin', 'admin@markaz.pk', '03000000001', 'h1', 'admin') RETURNING id`
    )
  ).rows[0];
  const patUser = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Patient Khan', 'pat@markaz.pk', '03000000002', 'h2', 'patient') RETURNING id`
    )
  ).rows[0];
  await testPool.query(`INSERT INTO patients (user_id) VALUES ($1)`, [patUser.id]);

  const otherDocUser = (
    await testPool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ('Dr. Existing Approved', 'doc1@markaz.pk', '03000000003', 'h3', 'doctor') RETURNING id`
    )
  ).rows[0];
  await testPool.query(
    `INSERT INTO doctors (user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, pmdc_number, pmdc_expiry_date, is_verified, verification_status, verified_at)
     VALUES ($1, 1, 1, 'MBBS, FCPS', 10, 2000, 'Verified Clinic', 'Peshawar Cantt', 'PMDC-11111-P', $2, TRUE, 'approved', NOW())`,
    [otherDocUser.id, addDaysUtc(365)]
  );

  const adminToken = jwt.sign({ id: adminUser.id, role: "admin" }, TEST_JWT_SECRET);
  const patientToken = jwt.sign({ id: patUser.id, role: "patient" }, TEST_JWT_SECRET);
  const otherDocToken = jwt.sign({ id: otherDocUser.id, role: "doctor" }, TEST_JWT_SECRET);

  const app = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  let doctorId;
  let doctorUserId;
  let doctorToken;
  let pmdcDocId;
  let degreeDocId;

  await t.test("1. Registration, required document policy & invalid/executable file rejection", async () => {
    // Admin-created unverified doctor enters not_submitted
    const adminCreated = await apiJson(baseUrl, "/api/admin/doctors", {
      method: "POST",
      token: adminToken,
      body: {
        name: "Dr. Draft AdminAdded",
        phone: "03110000010",
        password: "StrongPassword123",
        specialization_id: 1,
        area_id: 1,
        clinic_name: "Draft Clinic",
        is_verified: false,
      },
    });
    assert.equal(adminCreated.status, 201);
    assert.equal(adminCreated.data.doctor.verification_status, "not_submitted");

    // Self-register new doctor
    const regRes = await apiJson(baseUrl, "/api/auth/doctor/register", {
      method: "POST",
      body: {
        name: "Dr. Zarak Shah",
        phone: "+92-315-5551234",
        email: "zarak@clinic.pk",
        password: "StrongPassword123",
        specialization_id: 1,
        area_id: 1,
        qualification: "MBBS, FCPS",
        experience: 6,
        consultation_fee: 1800,
        clinic_name: "Khyber Care Clinic",
        address: "University Road, Peshawar",
        pmdc_number: "99221-p",
        pmdc_issue_date: "2021-01-01",
        pmdc_expiry_date: addDaysUtc(365),
      },
    });
    assert.equal(regRes.status, 201);
    doctorId = regRes.data.doctor.id;
    doctorUserId = regRes.data.user.id;
    doctorToken = regRes.data.token;

    // Doctor received registration submission notification
    const submitNotif = await apiJson(baseUrl, "/api/notifications", { token: doctorToken });
    assert.equal(
      submitNotif.data.notifications.some((n) => n.type === "doctor_verification_submitted"),
      true
    );

    // Submitting without PMDC certificate is rejected (400)
    const missingCertSubmit = await apiJson(baseUrl, "/api/doctor/verification/submit", {
      method: "POST",
      token: doctorToken,
    });
    assert.equal(missingCertSubmit.status, 400);

    // Invalid executable upload rejected
    const badExe = await uploadVerificationDoc(baseUrl, doctorToken, {
      documentType: "pmdc_certificate",
      filename: "payload.exe",
      mimeType: "application/x-msdownload",
      buffer: Buffer.from("MZ" + "x".repeat(40)),
    });
    assert.equal(badExe.status, 400);

    // Upload valid PMDC certificate PDF
    const okCert = await uploadVerificationDoc(baseUrl, doctorToken, {
      documentType: "pmdc_certificate",
      filename: "pmdc_cert.pdf",
      mimeType: "application/pdf",
      buffer: makeFakePdfBuffer(),
    });
    assert.equal(okCert.status, 201);
    pmdcDocId = okCert.data.document.id;

    // Upload CNIC front PNG (sensitive document — must remain strictly private)
    const okCnic = await uploadVerificationDoc(baseUrl, doctorToken, {
      documentType: "cnic_front",
      filename: "cnic_front.png",
      mimeType: "image/png",
      buffer: makeFakePngBuffer(),
    });
    assert.equal(okCnic.status, 201);

    const diskKeys = await testPool.query(
      `SELECT storage_key FROM doctor_verification_documents WHERE doctor_id = $1`,
      [doctorId]
    );
    for (const r of diskKeys.rows) {
      if (r.storage_key) uploadedLocalFiles.push(r.storage_key);
    }

    // Uploading docs NEVER makes doctor verified or publicly listed
    const publicList = await apiJson(baseUrl, "/api/doctors");
    assert.equal(publicList.data.doctors.some((d) => d.id === doctorId), false);
    assert.equal(publicList.data.doctors.some((d) => d.id === 1 && d.is_verified === true), true);

    // Cross-user IDOR denied on private documents
    assert.equal(
      (
        await fetch(`${baseUrl}/api/doctor/verification/documents/${pmdcDocId}/file`, {
          headers: { Authorization: `Bearer ${patientToken}` },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/doctor/verification/documents/${pmdcDocId}/file`, {
          headers: { Authorization: `Bearer ${otherDocToken}` },
        })
      ).status,
      403
    );

    // Valid submit succeeds and records history + deduplicated notification
    const submitOk = await apiJson(baseUrl, "/api/doctor/verification/submit", {
      method: "POST",
      token: doctorToken,
    });
    assert.equal(submitOk.status, 200);
    assert.equal(submitOk.data.verification.verification_status, "pending");
  });

  await t.test("2. Under-review lock blocks repeated submissions and document edits while admin reviews", async () => {
    // Non-admin cannot change status
    const unauthDecision = await apiJson(baseUrl, `/api/admin/verification/doctors/${doctorId}/status`, {
      method: "PATCH",
      token: patientToken,
      body: { status: "approved" },
    });
    assert.equal(unauthDecision.status, 403);

    const underReviewRes = await apiJson(
      baseUrl,
      `/api/admin/verification/doctors/${doctorId}/status`,
      {
        method: "PATCH",
        token: adminToken,
        body: { status: "under_review", reason: "Reviewing PMDC dossier" },
      }
    );
    assert.equal(underReviewRes.status, 200);
    assert.equal(underReviewRes.data.doctor.verification_status, "under_review");

    // Repeated submit during under_review is blocked (409)
    const repeatSubmit = await apiJson(baseUrl, "/api/doctor/verification/submit", {
      method: "POST",
      token: doctorToken,
    });
    assert.equal(repeatSubmit.status, 409);

    // Document upload & delete during under_review are blocked (409)
    const blockedUpload = await uploadVerificationDoc(baseUrl, doctorToken, {
      documentType: "medical_degree",
      filename: "mbbs.png",
      mimeType: "image/png",
      buffer: makeFakePngBuffer(),
    });
    assert.equal(blockedUpload.status, 409);

    const blockedDelete = await apiJson(
      baseUrl,
      `/api/doctor/verification/documents/${pmdcDocId}`,
      { method: "DELETE", token: doctorToken }
    );
    assert.equal(blockedDelete.status, 409);
  });

  await t.test("3. Rejection requires reason, request additional docs enforces checklist & preserves existing docs", async () => {
    // Rejection without mandatory reason rejected (400)
    const missingReason = await apiJson(
      baseUrl,
      `/api/admin/verification/doctors/${doctorId}/status`,
      {
        method: "PATCH",
        token: adminToken,
        body: { status: "rejected", reason: "no" },
      }
    );
    assert.equal(missingReason.status, 400);

    // Additional document request requires explanation (>= 5 chars)
    const missingReqReason = await apiJson(
      baseUrl,
      `/api/admin/verification/doctors/${doctorId}/status`,
      {
        method: "PATCH",
        token: adminToken,
        body: {
          status: "resubmission_required",
          requested_documents: ["medical_degree"],
          reason: "",
        },
      }
    );
    assert.equal(missingReqReason.status, 400);

    // Valid additional documents request (PMDC cert already uploaded; requesting medical_degree)
    const reqDocsRes = await apiJson(
      baseUrl,
      `/api/admin/verification/doctors/${doctorId}/status`,
      {
        method: "PATCH",
        token: adminToken,
        body: {
          status: "resubmission_required",
          reason: "Please upload your MBBS degree certificate for verification.",
          requested_documents: ["medical_degree"],
        },
      }
    );
    assert.equal(reqDocsRes.status, 200);
    assert.equal(reqDocsRes.data.doctor.verification_status, "resubmission_required");
    assert.deepEqual(reqDocsRes.data.doctor.requested_documents, ["medical_degree"]);

    // Submitting BEFORE uploading the requested medical_degree is blocked (400)
    const missingRequestedDocSubmit = await apiJson(baseUrl, "/api/doctor/verification/submit", {
      method: "POST",
      token: doctorToken,
    });
    assert.equal(missingRequestedDocSubmit.status, 400);
    assert.match(missingRequestedDocSubmit.data.message, /medical degree/i);

    // Upload requested medical_degree -> previously uploaded PMDC cert & CNIC are still preserved!
    const okDegree = await uploadVerificationDoc(baseUrl, doctorToken, {
      documentType: "medical_degree",
      filename: "mbbs_degree.png",
      mimeType: "image/png",
      buffer: makeFakePngBuffer(),
    });
    assert.equal(okDegree.status, 201);
    degreeDocId = okDegree.data.document.id;

    const degreeDisk = await testPool.query(
      `SELECT storage_key FROM doctor_verification_documents WHERE id = $1`,
      [degreeDocId]
    );
    if (degreeDisk.rows[0]?.storage_key) uploadedLocalFiles.push(degreeDisk.rows[0].storage_key);

    // Verify all 3 documents (pmdc_certificate, cnic_front, medical_degree) exist & are preserved
    const summaryBeforeResubmit = await apiJson(baseUrl, "/api/doctor/verification", {
      token: doctorToken,
    });
    assert.equal(summaryBeforeResubmit.status, 200);
    assert.equal(summaryBeforeResubmit.data.documents.length, 3);
    assert.equal(
      summaryBeforeResubmit.data.documents.some((d) => d.id === pmdcDocId),
      true
    );

    // Resubmit now succeeds
    const resubmitOk = await apiJson(baseUrl, "/api/doctor/verification/submit", {
      method: "POST",
      token: doctorToken,
    });
    assert.equal(resubmitOk.status, 200);
    assert.equal(resubmitOk.data.verification.verification_status, "pending");
  });

  await t.test("4. Approval updates public trust badge cleanly without leaking PMDC/CNIC, keeps immutable audit log & survives notification failures", async () => {
    // Even if notifications trigger throws (simulated via DROP/rename? No, test dedup + public fields + immutability!)
    const approveRes = await apiJson(
      baseUrl,
      `/api/admin/verification/doctors/${doctorId}/status`,
      {
        method: "PATCH",
        token: adminToken,
        body: {
          status: "approved",
          reason: "All credentials verified manually against PMDC registry.",
        },
      }
    );
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.doctor.verification_status, "approved");
    assert.equal(approveRes.data.doctor.is_verified, true);
    assert.deepEqual(approveRes.data.doctor.requested_documents, []);

    // Public profile & listing show verified badge metadata, zero PMDC/CNIC/private paths
    const publicProfile = await apiJson(baseUrl, `/api/doctors/${doctorId}`);
    assert.equal(publicProfile.status, 200);
    assert.equal(publicProfile.data.doctor.is_verified, true);
    assert.equal(publicProfile.data.doctor.verification_status, "approved");
    assert.ok(publicProfile.data.doctor.verified_at);
    assert.equal("pmdc_number" in publicProfile.data.doctor, false);
    assert.equal("rejection_reason" in publicProfile.data.doctor, false);
    assert.equal("documents" in publicProfile.data.doctor, false);

    // Verify full audit log history exists
    const summaryAfter = await apiJson(baseUrl, "/api/doctor/verification", { token: doctorToken });
    const actions = summaryAfter.data.audit_logs.map((l) => l.action);
    assert.equal(actions.includes("approved"), true);
    assert.equal(actions.includes("resubmitted"), true);
    assert.equal(actions.includes("additional_documents_requested"), true);
    assert.equal(actions.includes("marked_under_review"), true);
    assert.equal(actions.includes("submitted"), true);

    // Audit log table immutability trigger blocks UPDATE
    await assert.rejects(
      () =>
        testPool.query(
          `UPDATE public.doctor_verification_audit_logs SET reason = 'tampered' WHERE doctor_id = $1`,
          [doctorId]
        ),
      /immutable/i
    );

    // Notifications sent across full workflow without duplicates per audit event
    const docNotifs = await testPool.query(
      `SELECT type, dedup_key FROM notifications WHERE user_id = $1 ORDER BY id ASC`,
      [doctorUserId]
    );
    const types = new Set(docNotifs.rows.map((r) => r.type));
    assert.equal(types.has("doctor_verification_submitted"), true);
    assert.equal(types.has("doctor_verification_under_review"), true);
    assert.equal(types.has("doctor_verification_resubmission_required"), true);
    assert.equal(types.has("doctor_verification_approved"), true);
    const dedupKeys = docNotifs.rows.map((r) => r.dedup_key).filter(Boolean);
    assert.equal(new Set(dedupKeys).size, dedupKeys.length);
  });

  await t.test("5. Notification outage during decision never breaks verification decision", async () => {
    // Reject doctor 1? Let's use doctor id=2 (adminCreated, not_submitted) -> under_review while notifications fails
    await testPool.query(`ALTER TABLE public.notifications RENAME TO notifications_paused_temp`);
    try {
      const reviewUnderOutage = await apiJson(baseUrl, `/api/admin/verification/doctors/2/status`, {
        method: "PATCH",
        token: adminToken,
        body: { status: "under_review", reason: "Testing notification resilience" },
      });
      assert.equal(reviewUnderOutage.status, 200);
      assert.equal(reviewUnderOutage.data.doctor.verification_status, "under_review");
    } finally {
      await testPool.query(`ALTER TABLE public.notifications_paused_temp RENAME TO notifications`);
    }
  });
});
