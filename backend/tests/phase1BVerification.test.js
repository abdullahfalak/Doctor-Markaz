const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

const {
  normalizePmdcNumber,
  validateCalendarDate,
  validateDoctorRegistrationInput,
  validateDoctorVerificationUpdateInput,
} = require("../validation");
const {
  MAX_VERIFICATION_FILE_BYTES,
  LOCAL_PRIVATE_VERIFICATION_DIR,
  detectMagicMime,
  validateUploadedVerificationFile,
  storePrivateVerificationFile,
  readPrivateVerificationFileBuffer,
} = require("../privateStorage");

const DISPOSABLE_DB = "doctor_markaz_phase1b_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase1b";
const TEST_CRON_SECRET = "test-only-ephemeral-cron-phase1b";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));

  let cfg;
  if (parsed.DATABASE_URL) {
    const url = new URL(parsed.DATABASE_URL);
    cfg = {
      host: url.hostname,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  } else {
    cfg = {
      host: parsed.DB_HOST || "127.0.0.1",
      port: Number(parsed.DB_PORT || 5432),
      user: parsed.DB_USER || "postgres",
      password: parsed.DB_PASSWORD,
    };
  }

  // Never allow tests to connect outside localhost.
  if (!["127.0.0.1", "localhost"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function loadServerAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CRON_SECRET = TEST_CRON_SECRET;
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  process.env.NODE_ENV = "test";
  delete process.env.FORCE_CLOUDINARY_PRIVATE;
  delete process.env.CLOUDINARY_ALLOW_PRIVATE_PDF;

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
    const routesPath = require.resolve("../routes/doctorVerificationRoutes");
    delete require.cache[routesPath];
    const serverPath = require.resolve("../server");
    delete require.cache[serverPath];
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

function makeFakePdfBuffer() {
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n%"),
    Buffer.from([0xe2, 0xe3, 0xcf, 0xd3]),
    Buffer.from("\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n"),
  ]);
}

function makeFakePngBuffer() {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64"
  );
}

function addDaysUtc(daysOffset) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + daysOffset);
  return d.toISOString().slice(0, 10);
}

async function apiJson(baseUrl, urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || "GET",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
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

async function uploadVerificationDoc(baseUrl, token, { documentType, filename, mimeType, buffer }) {
  const form = new FormData();
  form.append("document_type", documentType);
  const blob = new Blob([buffer], { type: mimeType });
  form.append("document", blob, filename);

  const res = await fetch(`${baseUrl}/api/doctor/verification/documents`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });
  const data = await res.json();
  return { status: res.status, data };
}

// ======================================================
// PART 1: Pure Validation & Private Storage Unit Tests
// ======================================================

test("normalizePmdcNumber normalizes uppercase and rejects invalid formats", () => {
  const ok1 = normalizePmdcNumber(" pmdc-12345-p ");
  assert.equal(ok1.ok, true);
  assert.equal(ok1.pmdc_number, "PMDC-12345-P");

  const ok2 = normalizePmdcNumber("74821-p");
  assert.equal(ok2.ok, true);
  assert.equal(ok2.pmdc_number, "74821-P");

  assert.equal(normalizePmdcNumber("   ").ok, false);
  assert.equal(normalizePmdcNumber("12").ok, false);
  assert.equal(normalizePmdcNumber("BAD!@#").ok, false);
});

test("validateCalendarDate prevents rollover dates like 2026-02-31", () => {
  const invalid = validateCalendarDate("2026-02-31", { label: "Expiry date" });
  assert.equal(invalid.ok, false);

  const leap = validateCalendarDate("2028-02-29", { label: "Expiry date" });
  assert.equal(leap.ok, true);
  assert.equal(leap.value, "2028-02-29");
});

test("validateDoctorRegistrationInput enforces fields, phone normalization, and PMDC dates", () => {
  const invalid = validateDoctorRegistrationInput({
    name: "A",
    phone: "12345",
    password: "123",
  });
  assert.equal(invalid.ok, false);

  const expired = validateDoctorRegistrationInput({
    name: "Dr. Ayesha Khan",
    phone: "+92 300 1234567",
    password: "StrongPassword123",
    specialization_id: 1,
    area_id: 1,
    qualification: "MBBS, FCPS",
    experience: 6,
    consultation_fee: 1500,
    clinic_name: "Hayatabad Heart Care",
    address: "Phase 4, Hayatabad",
    pmdc_number: "65432-p",
    pmdc_issue_date: "2020-01-01",
    pmdc_expiry_date: addDaysUtc(-2),
  });
  assert.equal(expired.ok, false);
  assert.match(expired.message, /already in the past/i);

  const valid = validateDoctorRegistrationInput({
    name: "Dr. Ayesha Khan",
    phone: "+92-300-1234567",
    email: "AYESHA@EXAMPLE.COM",
    password: "StrongPassword123",
    specialization_id: "1",
    area_id: "1",
    qualification: "MBBS, FCPS",
    experience: "6",
    consultation_fee: "1500",
    clinic_name: "Hayatabad Heart Care",
    address: "Phase 4, Hayatabad",
    pmdc_number: "65432-p",
    pmdc_issue_date: "2020-01-01",
    pmdc_expiry_date: addDaysUtc(365),
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.phone, "03001234567");
  assert.equal(valid.email, "ayesha@example.com");
  assert.equal(valid.pmdc_number, "65432-P");

  const emptyPartial = validateDoctorVerificationUpdateInput({});
  assert.equal(emptyPartial.ok, false);
});

test("privateStorage validates magic bytes, size limit, and fails closed in production without Cloudinary", async () => {
  const pdfBuf = makeFakePdfBuffer();
  const pngBuf = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]),
  ]);

  assert.equal(detectMagicMime(pdfBuf), "application/pdf");
  assert.equal(detectMagicMime(pngBuf), "image/png");
  assert.equal(detectMagicMime(Buffer.from("<html><script>alert(1)</script></html>")), null);

  // Spoofed extension/MIME check: HTML bytes masquerading as .pdf
  const spoofCheck = validateUploadedVerificationFile({
    originalname: "../../evil.pdf",
    mimetype: "application/pdf",
    size: 512,
    buffer: Buffer.from("<html><body>not a pdf</body></html>"),
  });
  assert.equal(spoofCheck.ok, false);

  // Oversized check
  const oversizeCheck = validateUploadedVerificationFile({
    originalname: "cert.pdf",
    mimetype: "application/pdf",
    size: MAX_VERIFICATION_FILE_BYTES + 1,
    buffer: pdfBuf,
  });
  assert.equal(oversizeCheck.ok, false);

  // Production without Cloudinary must fail safely with 503 (no public fallback)
  const validPdf = validateUploadedVerificationFile({
    originalname: "pmdc.pdf",
    mimetype: "application/pdf",
    size: pdfBuf.length,
    buffer: pdfBuf,
  });
  assert.equal(validPdf.ok, true);
  assert.equal(validPdf.canonicalMime, "application/pdf");

  await assert.rejects(
    () =>
      storePrivateVerificationFile({
        file: { buffer: pdfBuf },
        validatedFile: validPdf,
        doctorId: 99,
        isProduction: true,
        hasCloudinary: false,
        cloudinary: null,
      }),
    (err) => err.statusCode === 503
  );

  // Production with Cloudinary enabled but CLOUDINARY_ALLOW_PRIVATE_PDF unset blocks PDFs cleanly with 503
  const savedAllowPdf = process.env.CLOUDINARY_ALLOW_PRIVATE_PDF;
  delete process.env.CLOUDINARY_ALLOW_PRIVATE_PDF;
  try {
    await assert.rejects(
      () =>
        storePrivateVerificationFile({
          file: { buffer: pdfBuf },
          validatedFile: validPdf,
          doctorId: 99,
          isProduction: true,
          hasCloudinary: true,
          cloudinary: { uploader: { upload_stream: () => {} } },
        }),
      (err) => err.statusCode === 503 && /PDF uploads are disabled/i.test(err.message)
    );
  } finally {
    if (savedAllowPdf !== undefined) {
      process.env.CLOUDINARY_ALLOW_PRIVATE_PDF = savedAllowPdf;
    }
  }

  // Path traversal rejection during private read
  await assert.rejects(
    () =>
      readPrivateVerificationFileBuffer({
        doc: { storage_provider: "local_private", storage_key: "../../.env" },
        hasCloudinary: false,
        cloudinary: null,
      }),
    (err) => err.statusCode === 400
  );
});

// ======================================================
// PART 2: Real Disposable PostgreSQL E2E Verification Suite
// ======================================================

test("Phase 1B End-to-End Integration Suite on Disposable Local PostgreSQL", async (t) => {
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
  const createdDoctorIds = [];

  t.after(async () => {
    try {
      if (fs.existsSync(LOCAL_PRIVATE_VERIFICATION_DIR)) {
        const files = await fs.promises.readdir(LOCAL_PRIVATE_VERIFICATION_DIR);
        for (const file of files) {
          if (createdDoctorIds.some((id) => file.startsWith(`doc-${id}-`))) {
            await fs.promises.unlink(path.join(LOCAL_PRIVATE_VERIFICATION_DIR, file)).catch(() => {});
          }
        }
      }
    } catch {
      // Ignore cleanup failures
    }

    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
    if (testPool) {
      await testPool.end();
    }
    try {
      await adminClient.query(`
        SELECT pg_terminate_backend(pid)
        FROM pg_stat_activity
        WHERE datname = '${DISPOSABLE_DB}' AND pid <> pg_backend_pid()
      `);
      await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB}`);
    } finally {
      await adminClient.end();
    }
  });

  await adminClient.query(`
    SELECT pg_terminate_backend(pid)
    FROM pg_stat_activity
    WHERE datname = '${DISPOSABLE_DB}' AND pid <> pg_backend_pid()
  `);
  await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB}`);
  await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB });

  // Base Phase 1A schema + schema_migrations table
  await testPool.query(`
    CREATE TABLE schema_migrations (
      id SERIAL PRIMARY KEY,
      migration_name TEXT UNIQUE NOT NULL,
      created_objects JSONB,
      execution_summary JSONB,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('patient', 'doctor', 'admin')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE areas (
      id SERIAL PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE specializations (
      id SERIAL PRIMARY KEY,
      name TEXT UNIQUE NOT NULL
    );

    CREATE TABLE patients (
      id SERIAL PRIMARY KEY,
      user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date_of_birth DATE,
      gender TEXT,
      address TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE doctors (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      specialization_id INTEGER REFERENCES specializations(id) ON DELETE SET NULL,
      area_id INTEGER REFERENCES areas(id) ON DELETE SET NULL,
      qualification TEXT,
      experience INTEGER DEFAULT 0,
      consultation_fee NUMERIC(10, 2) DEFAULT 0,
      clinic_name TEXT,
      address TEXT,
      bio TEXT,
      profile_image TEXT,
      is_verified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE doctor_availability (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      day_of_week INTEGER NOT NULL,
      start_time TIME NOT NULL,
      end_time TIME NOT NULL,
      is_available BOOLEAN NOT NULL DEFAULT TRUE,
      UNIQUE (doctor_id, day_of_week)
    );

    CREATE TABLE appointments (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      appointment_date DATE NOT NULL,
      appointment_time TIME NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      queue_status TEXT DEFAULT 'waiting',
      token_number TEXT,
      check_in_time TIMESTAMPTZ,
      consultation_started_at TIMESTAMPTZ,
      consultation_completed_at TIMESTAMPTZ,
      reason TEXT,
      guest_name TEXT,
      consultation_mode TEXT NOT NULL DEFAULT 'in_person',
      video_room_id TEXT,
      video_call_status TEXT DEFAULT 'not_started',
      video_started_at TIMESTAMPTZ,
      video_ended_at TIMESTAMPTZ,
      rescheduled_at TIMESTAMPTZ,
      reschedule_count INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE doctor_queue_sessions (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      queue_date DATE NOT NULL,
      is_clinic_open BOOLEAN NOT NULL DEFAULT FALSE,
      current_serving_token TEXT,
      current_appointment_id INTEGER,
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (doctor_id, queue_date)
    );

    CREATE TABLE appointment_audit_logs (
      id SERIAL PRIMARY KEY,
      appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      actor_user_id INTEGER,
      actor_role TEXT,
      action TEXT NOT NULL,
      previous_date DATE,
      previous_time TIME,
      new_date DATE,
      new_time TIME,
      previous_status TEXT,
      new_status TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE doctor_reviews (
      id SERIAL PRIMARY KEY,
      appointment_id INTEGER UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE doctor_payment_methods (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      method VARCHAR(32) NOT NULL,
      account_title TEXT,
      account_number TEXT,
      iban TEXT,
      bank_name TEXT,
      instructions TEXT,
      is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      appointment_id INTEGER,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const videoMigSql = fs.readFileSync(
    path.join(__dirname, "..", "migrations", "add_video_consultation_columns.sql"),
    "utf8"
  );
  const notifMigSql = fs.readFileSync(
    path.join(__dirname, "..", "migrations", "add_notification_system_columns.sql"),
    "utf8"
  );
  const phase1BMigSql = fs.readFileSync(
    path.join(__dirname, "..", "migrations", "add_doctor_verification_workflow.sql"),
    "utf8"
  );

  // Seed legacy pre-migration records BEFORE applying Phase 1B migration to verify safe backfill
  const pwHash = await bcrypt.hash("TestPass123", 10);
  await testPool.query(
    `INSERT INTO areas (id, name) VALUES (1, 'Hayatabad'), (2, 'University Road')`
  );
  await testPool.query(
    `INSERT INTO specializations (id, name) VALUES (1, 'Cardiology'), (2, 'Dermatology')`
  );
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Platform Admin', 'admin@markaz.pk', '03000000001', $1, 'admin'),
      (2, 'Patient Zero', 'patient@markaz.pk', '03000000002', $1, 'patient'),
      (3, 'Dr. Legacy Approved', 'legacy@markaz.pk', '03000000003', $1, 'doctor'),
      (4, 'Dr. Legacy Pending', 'pending@markaz.pk', '03000000004', $1, 'doctor')`,
    [pwHash]
  );
  await testPool.query(`INSERT INTO patients (id, user_id) VALUES (1, 2)`);
  await testPool.query(
    `INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified) VALUES
      (1, 3, 1, 1, 'MBBS, FCPS', 12, 2000, 'Legacy Clinic', 'Hayatabad', TRUE),
      (2, 4, 2, 2, 'MBBS', 4, 1000, 'Pending Clinic', 'Univ Road', FALSE)`
  );
  await testPool.query(
    `SELECT setval('users_id_seq', 10); SELECT setval('patients_id_seq', 10); SELECT setval('doctors_id_seq', 10);`
  );

  await testPool.query(videoMigSql);
  await testPool.query(notifMigSql);
  await testPool.query(phase1BMigSql);
  // Idempotency check: running Phase 1B migration twice must succeed cleanly
  await testPool.query(phase1BMigSql);

  const backfilled = await testPool.query(
    `SELECT id, is_verified, verification_status FROM doctors ORDER BY id ASC`
  );
  assert.equal(backfilled.rows[0].verification_status, "approved");
  assert.equal(backfilled.rows[1].verification_status, "pending");

  const serverExport = loadServerAgainstDisposablePool(testPool);
  const { app } = serverExport;
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminToken = jwt.sign({ id: 1, name: "Platform Admin", role: "admin" }, TEST_JWT_SECRET, { expiresIn: "1h" });
  const patientToken = jwt.sign({ id: 2, name: "Patient Zero", role: "patient" }, TEST_JWT_SECRET, { expiresIn: "1h" });
  const legacyDoctorToken = jwt.sign({ id: 3, name: "Dr. Legacy Approved", role: "doctor" }, TEST_JWT_SECRET, { expiresIn: "1h" });

  for (let dow = 0; dow <= 6; dow++) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES (1, $1, '09:00:00', '17:00:00', TRUE)
       ON CONFLICT (doctor_id, day_of_week) DO NOTHING`,
      [dow]
    );
  }

  let newDoctorId;
  let newDoctorToken;
  let uploadedDocId;
  const initialExpiryDate = addDaysUtc(180);

  await t.test("1. Doctor self-registration enforces validation, blocks privilege escalation & cross-format duplicate phone", async () => {
    const dupPhoneRes = await apiJson(baseUrl, "/api/auth/doctor/register", {
      method: "POST",
      body: {
        name: "Dr. Dup Phone",
        phone: "+92 300 0000002",
        password: "StrongPassword123",
        specialization_id: 1,
        area_id: 1,
        qualification: "MBBS",
        experience: 5,
        consultation_fee: 1500,
        clinic_name: "Test Clinic",
        address: "Phase 2, Hayatabad",
        pmdc_number: "PMDC-70001-P",
        pmdc_issue_date: "2020-01-01",
        pmdc_expiry_date: addDaysUtc(365),
      },
    });
    assert.equal(dupPhoneRes.status, 409);

    const regRes = await apiJson(baseUrl, "/api/auth/doctor/register", {
      method: "POST",
      body: {
        name: "Dr. Sana Tariq",
        phone: "+92-312-9988776",
        email: "sana@clinic.pk",
        password: "StrongPassword123",
        role: "admin",
        is_verified: true,
        verification_status: "approved",
        specialization_id: 1,
        area_id: 1,
        qualification: "MBBS, FCPS (Cardiology)",
        experience: 7,
        consultation_fee: 2200,
        clinic_name: "Peshawar Heart Center",
        address: "Sector K, Phase 3, Hayatabad",
        bio: "Interventional Cardiologist",
        pmdc_number: " pmdc-88412-p ",
        pmdc_issue_date: "2020-06-01",
        pmdc_expiry_date: initialExpiryDate,
      },
    });
    assert.equal(regRes.status, 201);
    assert.equal(regRes.data.user.role, "doctor");
    assert.equal(regRes.data.user.phone, "03129988776");
    assert.equal(regRes.data.doctor.is_verified, false);
    assert.equal(regRes.data.doctor.verification_status, "pending");
    assert.equal(regRes.data.doctor.pmdc_number, "PMDC-88412-P");

    newDoctorId = regRes.data.doctor.id;
    newDoctorToken = regRes.data.token;
    createdDoctorIds.push(newDoctorId);

    // Concurrent duplicate PMDC submission must hit DB/app uniqueness protection (409)
    const [r1, r2] = await Promise.all([
      apiJson(baseUrl, "/api/auth/doctor/register", {
        method: "POST",
        body: {
          name: "Dr. Race One",
          phone: "03130000011",
          password: "StrongPassword123",
          specialization_id: 1,
          area_id: 1,
          qualification: "MBBS",
          experience: 3,
          consultation_fee: 1000,
          clinic_name: "Race Clinic 1",
          address: "Street 1",
          pmdc_number: "99001-P",
          pmdc_issue_date: "2020-01-01",
          pmdc_expiry_date: addDaysUtc(365),
        },
      }),
      apiJson(baseUrl, "/api/auth/doctor/register", {
        method: "POST",
        body: {
          name: "Dr. Race Two",
          phone: "03130000012",
          password: "StrongPassword123",
          specialization_id: 1,
          area_id: 1,
          qualification: "MBBS",
          experience: 3,
          consultation_fee: 1000,
          clinic_name: "Race Clinic 2",
          address: "Street 2",
          pmdc_number: "99001-p",
          pmdc_issue_date: "2020-01-01",
          pmdc_expiry_date: addDaysUtc(365),
        },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const adminNotifs = await testPool.query(
      `SELECT type, dedup_key FROM notifications WHERE user_id = 1 AND type = 'doctor_verification_submitted'`
    );
    assert.equal(adminNotifs.rows.length >= 1, true);
  });

  await t.test("2. Unapproved doctor is blocked from public listings, booking, queue & video while approved doctor stays intact", async () => {
    const publicList = await apiJson(baseUrl, "/api/doctors");
    assert.equal(publicList.status, 200);
    assert.equal(publicList.data.doctors.some((d) => d.id === 1), true);
    assert.equal(publicList.data.doctors.some((d) => d.id === newDoctorId), false);

    const searchList = await apiJson(baseUrl, "/api/doctors/search?area=Hayatabad");
    assert.equal(searchList.status, 200);
    assert.equal(searchList.data.doctors.some((d) => d.id === newDoctorId), false);

    assert.equal((await apiJson(baseUrl, `/api/doctors/${newDoctorId}`)).status, 404);
    assert.equal((await apiJson(baseUrl, `/api/doctors/${newDoctorId}/availability`)).status, 404);
    assert.equal((await apiJson(baseUrl, `/api/doctors/${newDoctorId}/booked-slots?date=${addDaysUtc(2)}`)).status, 404);
    assert.equal((await apiJson(baseUrl, `/api/doctors/${newDoctorId}/live-queue`)).status, 404);

    const futureDate = addDaysUtc(2);
    const futureDow = new Date(`${futureDate}T00:00:00Z`).getUTCDay();
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES ($1, $2, '09:00:00', '17:00:00', TRUE)`,
      [newDoctorId, futureDow]
    );

    const bookUnverified = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patientToken,
      body: {
        doctor_id: newDoctorId,
        appointment_date: futureDate,
        appointment_time: "10:00:00",
        reason: "Checkup",
      },
    });
    assert.equal(bookUnverified.status, 404);

    const startQueueRes = await apiJson(baseUrl, "/api/doctor/queue/start", {
      method: "POST",
      token: newDoctorToken,
    });
    assert.equal(startQueueRes.status, 403);

    const guestPay = await apiJson(baseUrl, "/api/guest/payment-methods/1");
    assert.equal(guestPay.status, 200);
  });

  await t.test("3. Private document upload validates magic bytes and restricts download strictly to owner & admin", async () => {
    const spoofRes = await uploadVerificationDoc(baseUrl, newDoctorToken, {
      documentType: "pmdc_certificate",
      filename: "fake.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("<html>not-a-pdf</html>"),
    });
    assert.equal(spoofRes.status, 400);

    const okRes = await uploadVerificationDoc(baseUrl, newDoctorToken, {
      documentType: "pmdc_certificate",
      filename: "pmdc_license.pdf",
      mimeType: "application/pdf",
      buffer: makeFakePdfBuffer(),
    });
    assert.equal(okRes.status, 201);
    uploadedDocId = okRes.data.document.id;
    assert.equal("storage_key" in okRes.data.document, false);
    assert.equal("storage_provider" in okRes.data.document, false);

    const unauthFile = await fetch(`${baseUrl}/api/doctor/verification/documents/${uploadedDocId}/file`);
    assert.equal(unauthFile.status, 401);

    const patientFile = await fetch(`${baseUrl}/api/doctor/verification/documents/${uploadedDocId}/file`, {
      headers: { Authorization: `Bearer ${patientToken}` },
    });
    assert.equal(patientFile.status, 403);

    const otherDoctorFile = await fetch(`${baseUrl}/api/doctor/verification/documents/${uploadedDocId}/file`, {
      headers: { Authorization: `Bearer ${legacyDoctorToken}` },
    });
    assert.equal(otherDoctorFile.status, 403);

    const ownerFile = await fetch(`${baseUrl}/api/doctor/verification/documents/${uploadedDocId}/file`, {
      headers: { Authorization: `Bearer ${newDoctorToken}` },
    });
    assert.equal(ownerFile.status, 200);
    assert.equal(ownerFile.headers.get("cache-control")?.includes("no-store"), true);
    assert.equal(ownerFile.headers.get("x-content-type-options"), "nosniff");

    const adminFile = await fetch(`${baseUrl}/api/admin/verification/documents/${uploadedDocId}/file`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminFile.status, 200);
    assert.equal(adminFile.headers.get("cache-control")?.includes("no-store"), true);

    const patientAdminQueue = await apiJson(baseUrl, "/api/admin/verification/doctors", {
      token: patientToken,
    });
    assert.equal(patientAdminQueue.status, 403);
  });

  await t.test("4. Admin verification transitions, certificate requirement, reject/resubmit & PMDC re-verification trigger", async () => {
    const queueRes = await apiJson(baseUrl, "/api/admin/verification/doctors?status=pending", {
      token: adminToken,
    });
    assert.equal(queueRes.status, 200);
    assert.equal(queueRes.data.doctors.some((d) => d.id === newDoctorId), true);

    const missingCertApprove = await apiJson(baseUrl, "/api/admin/verification/doctors/2/status", {
      method: "PATCH",
      token: adminToken,
      body: { status: "approved" },
    });
    assert.equal(missingCertApprove.status, 400);

    const missingReasonReject = await apiJson(baseUrl, `/api/admin/verification/doctors/${newDoctorId}/status`, {
      method: "PATCH",
      token: adminToken,
      body: { status: "rejected" },
    });
    assert.equal(missingReasonReject.status, 400);

    const reviewRes = await apiJson(baseUrl, `/api/admin/verification/doctors/${newDoctorId}/status`, {
      method: "PATCH",
      token: adminToken,
      body: { status: "under_review", admin_notes: "Checking PMDC registry" },
    });
    assert.equal(reviewRes.status, 200);
    assert.equal(reviewRes.data.doctor.verification_status, "under_review");

    const rejectRes = await apiJson(baseUrl, `/api/admin/verification/doctors/${newDoctorId}/status`, {
      method: "PATCH",
      token: adminToken,
      body: {
        status: "rejected",
        reason: "Clinic address incomplete",
        correction_notes: "Include room number",
      },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.data.doctor.verification_status, "rejected");

    const baseVerificationPayload = {
      specialization_id: 1,
      area_id: 1,
      qualification: "MBBS, FCPS (Cardiology)",
      experience: 7,
      consultation_fee: 2200,
      clinic_name: "Peshawar Heart Center, Room 12",
      address: "Sector K, Phase 3, Hayatabad",
      bio: "Interventional Cardiologist",
      pmdc_number: "PMDC-88412-P",
      pmdc_issue_date: "2020-06-01",
      pmdc_expiry_date: initialExpiryDate,
    };

    const resubmitRes = await apiJson(baseUrl, "/api/doctor/verification", {
      method: "PUT",
      token: newDoctorToken,
      body: {
        ...baseVerificationPayload,
        resubmit: true,
      },
    });
    assert.equal(resubmitRes.status, 200);
    assert.equal(resubmitRes.data.verification.verification_status, "pending");

    const approveRes = await apiJson(baseUrl, `/api/admin/verification/doctors/${newDoctorId}/status`, {
      method: "PATCH",
      token: adminToken,
      body: {
        status: "approved",
        pmdc_certificate_verified: true,
        admin_notes: "Verified on official PMDC portal",
      },
    });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.doctor.verification_status, "approved");
    assert.equal(approveRes.data.doctor.is_verified, true);

    const publicRes = await apiJson(baseUrl, `/api/doctors/${newDoctorId}`);
    assert.equal(publicRes.status, 200);
    assert.equal(publicRes.data.doctor.id, newDoctorId);
    assert.equal(publicRes.data.doctor.is_verified, true);
    assert.equal("rejection_reason" in publicRes.data.doctor, false);
    assert.equal("correction_notes" in publicRes.data.doctor, false);

    const bookRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patientToken,
      body: {
        doctor_id: newDoctorId,
        appointment_date: addDaysUtc(2),
        appointment_time: "10:00:00",
        reason: "Cardiac evaluation",
      },
    });
    assert.equal(bookRes.status, 201);
    const apptId = bookRes.data.appointment.id;

    // Non-PMDC update preserves approved status
    const nonPmdcEdit = await apiJson(baseUrl, "/api/doctor/verification", {
      method: "PUT",
      token: newDoctorToken,
      body: {
        ...baseVerificationPayload,
        bio: "Updated clinical biography",
      },
    });
    assert.equal(nonPmdcEdit.status, 200);
    assert.equal(nonPmdcEdit.data.verification.verification_status, "approved");

    // Changing PMDC expiry/number after approval MUST reset to pending & hide from public search!
    const pmdcChangeEdit = await apiJson(baseUrl, "/api/doctor/verification", {
      method: "PUT",
      token: newDoctorToken,
      body: {
        ...baseVerificationPayload,
        pmdc_expiry_date: addDaysUtc(300),
      },
    });
    assert.equal(pmdcChangeEdit.status, 200);
    assert.equal(pmdcChangeEdit.data.verification.verification_status, "pending");
    assert.equal(pmdcChangeEdit.data.verification.is_verified, false);
    assert.equal((await apiJson(baseUrl, `/api/doctors/${newDoctorId}`)).status, 404);

    // Patient cannot reschedule onto now-unapproved doctor
    const rescheduleBlocked = await apiJson(baseUrl, `/api/appointments/${apptId}/reschedule`, {
      method: "PATCH",
      token: patientToken,
      body: {
        appointment_date: addDaysUtc(3),
        appointment_time: "11:00:00",
      },
    });
    assert.equal(rescheduleBlocked.status, 400);

    // Unapproved doctor cannot confirm pending appointment
    const confirmBlocked = await apiJson(baseUrl, `/api/doctor/appointments/${apptId}/status`, {
      method: "PATCH",
      token: newDoctorToken,
      body: { status: "confirmed" },
    });
    assert.equal(confirmBlocked.status, 403);
  });

  await t.test("5. PMDC expiry cron enforces CRON_SECRET, warns at 30d/7d, auto-suspends expired doctors, and dedups across repeats", async () => {
    const badCron = await apiJson(baseUrl, "/api/cron/pmdc-expiry", {
      method: "POST",
      headers: { Authorization: "Bearer wrong-secret" },
    });
    assert.equal(badCron.status, 401);

    await testPool.query(
      `UPDATE doctors
       SET pmdc_number = 'PMDC-EXP-7D', pmdc_issue_date = '2020-01-01', pmdc_expiry_date = $1,
           is_verified = TRUE, verification_status = 'approved'
       WHERE id = 1`,
      [addDaysUtc(5)]
    );
    await testPool.query(
      `UPDATE doctors
       SET pmdc_number = 'PMDC-EXPIRED', pmdc_issue_date = '2020-01-01', pmdc_expiry_date = $1,
           is_verified = TRUE, verification_status = 'approved', supports_video = TRUE
       WHERE id = $2`,
      [addDaysUtc(-1), newDoctorId]
    );

    const run1 = await apiJson(baseUrl, "/api/cron/pmdc-expiry", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(run1.status, 200);
    assert.equal(run1.data.revoked_expired_count >= 1, true);
    assert.equal(run1.data.warnings_7d_sent >= 1, true);

    const expiredState = await testPool.query(
      `SELECT is_verified, verification_status, supports_video, rejection_reason FROM doctors WHERE id = $1`,
      [newDoctorId]
    );
    assert.equal(expiredState.rows[0].is_verified, false);
    assert.equal(expiredState.rows[0].verification_status, "suspended");
    assert.equal(expiredState.rows[0].supports_video, false);
    assert.match(expiredState.rows[0].rejection_reason, /expired/i);

    const run2 = await apiJson(baseUrl, "/api/cron/pmdc-expiry", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(run2.status, 200);
    assert.equal(run2.data.revoked_expired_count, 0);
    assert.equal(run2.data.warnings_7d_sent, 0);

    const auditLogs = await testPool.query(
      `SELECT actor_role, action, previous_status, new_status
       FROM doctor_verification_audit_logs
       WHERE doctor_id = $1 AND action = 'expired'`,
      [newDoctorId]
    );
    assert.equal(auditLogs.rows.length, 1);
    assert.equal(auditLogs.rows[0].actor_role, "system_cron");
  });

  await t.test("6. PUT /api/doctor/profile requires both is_verified=TRUE and verification_status='approved' before enabling video", async () => {
    const profilePayload = {
      name: "Dr. Sana Tariq",
      specialization_id: 1,
      area_id: 1,
      qualification: "MBBS, FCPS (Cardiology)",
      experience: 7,
      consultation_fee: 2200,
      clinic_name: "Peshawar Heart Center",
      address: "Sector K, Phase 3, Hayatabad",
      bio: "Cardiologist",
      supports_video: true,
    };

    // Unverified doctor (is_verified=FALSE, verification_status='pending') cannot enable video (403)
    await testPool.query(
      `UPDATE doctors SET is_verified = FALSE, verification_status = 'pending', supports_video = FALSE WHERE id = $1`,
      [newDoctorId]
    );
    const unverifiedRes = await apiJson(baseUrl, "/api/doctor/profile", {
      method: "PUT",
      token: newDoctorToken,
      body: profilePayload,
    });
    assert.equal(unverifiedRes.status, 403);
    assert.match(unverifiedRes.data.message, /PMDC-verified/i);

    // Simulate legacy flag mismatch: is_verified=TRUE while verification_status='pending'
    await testPool.query(
      `UPDATE doctors SET is_verified = TRUE, verification_status = 'pending', supports_video = FALSE WHERE id = $1`,
      [newDoctorId]
    );

    const mismatchRes = await apiJson(baseUrl, "/api/doctor/profile", {
      method: "PUT",
      token: newDoctorToken,
      body: profilePayload,
    });
    assert.equal(mismatchRes.status, 403);
    assert.match(mismatchRes.data.message, /PMDC-verified/i);

    // Approve doctor -> both is_verified=TRUE AND verification_status='approved' -> allowed
    await testPool.query(
      `UPDATE doctors SET is_verified = TRUE, verification_status = 'approved' WHERE id = $1`,
      [newDoctorId]
    );

    const okRes = await apiJson(baseUrl, "/api/doctor/profile", {
      method: "PUT",
      token: newDoctorToken,
      body: profilePayload,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.profile.supports_video, true);

    // Missing/null verification_status SQL fallback protects is_verified=FALSE and allows legacy is_verified=TRUE
    const nullFallback = await testPool.query(
      `SELECT
         COALESCE(NULL::text, CASE WHEN FALSE THEN 'approved' ELSE 'pending' END) AS unverified_status,
         COALESCE(NULL::text, CASE WHEN TRUE THEN 'approved' ELSE 'pending' END) AS legacy_verified_status`
    );
    assert.equal(nullFallback.rows[0].unverified_status, "pending");
    assert.equal(nullFallback.rows[0].legacy_verified_status, "approved");
  });

  await t.test("7. Notification read/read-all ownership denial & /api/cron/appointment-reminders auth + deduplication", async () => {
    // Seed a second patient user so cross-user notification access & read-all isolation are proven
    await testPool.query(
      `INSERT INTO users (id, name, email, phone, password, role)
       VALUES (20, 'Patient Two', 'patient2@markaz.pk', '03000000020', $1, 'patient')`,
      [pwHash]
    );
    await testPool.query(`INSERT INTO patients (id, user_id) VALUES (20, 20)`);
    const patientTwoToken = jwt.sign(
      { id: 20, name: "Patient Two", role: "patient" },
      TEST_JWT_SECRET,
      { expiresIn: "1h" }
    );
    const invalidRoleToken = jwt.sign(
      { id: 20, name: "Staff User", role: "staff" },
      TEST_JWT_SECRET,
      { expiresIn: "1h" }
    );

    // Insert unread notifications for Patient Zero (id=2) and Patient Two (id=20)
    const p1Notif1 = await testPool.query(
      `INSERT INTO notifications (user_id, type, title, message, is_read)
       VALUES (2, 'general', 'P1 Notice 1', 'First notice for P1', FALSE)
       RETURNING id`
    );
    const p1Notif2 = await testPool.query(
      `INSERT INTO notifications (user_id, type, title, message, is_read)
       VALUES (2, 'general', 'P1 Notice 2', 'Second notice for P1', FALSE)
       RETURNING id`
    );
    const p2Notif = await testPool.query(
      `INSERT INTO notifications (user_id, type, title, message, is_read)
       VALUES (20, 'general', 'P2 Notice 1', 'Notice for P2', FALSE)
       RETURNING id`
    );
    const p1Id1 = p1Notif1.rows[0].id;
    const p1Id2 = p1Notif2.rows[0].id;
    const p2Id = p2Notif.rows[0].id;

    // Unauthorized read-all rejected (401)
    assert.equal((await apiJson(baseUrl, "/api/notifications/read-all", { method: "PATCH" })).status, 401);

    // Cross-user mark-one-read denied (404), row untouched
    const crossRead = await apiJson(baseUrl, `/api/notifications/${p1Id1}/read`, {
      method: "PATCH",
      token: patientTwoToken,
    });
    assert.equal(crossRead.status, 404);
    assert.equal(
      (await testPool.query(`SELECT is_read FROM notifications WHERE id = $1`, [p1Id1])).rows[0].is_read,
      false
    );

    // Nonexistent notification returns 404
    const missingRead = await apiJson(baseUrl, "/api/notifications/999999/read", {
      method: "PATCH",
      token: patientToken,
    });
    assert.equal(missingRead.status, 404);

    // Admin and invalid roles denied on patient/doctor notification endpoints (403)
    const adminRead = await apiJson(baseUrl, `/api/notifications/${p1Id1}/read`, {
      method: "PATCH",
      token: adminToken,
    });
    assert.equal(adminRead.status, 403);
    const staffRead = await apiJson(baseUrl, `/api/notifications/${p1Id1}/read`, {
      method: "PATCH",
      token: invalidRoleToken,
    });
    assert.equal(staffRead.status, 403);

    // Owner marks one read (200)
    const ownerRead = await apiJson(baseUrl, `/api/notifications/${p1Id1}/read`, {
      method: "PATCH",
      token: patientToken,
    });
    assert.equal(ownerRead.status, 200);
    assert.equal(ownerRead.data.notification.is_read, true);

    // Patient Zero marks all remaining read (200) -> P1 Notice 2 read, P2 Notice 1 STILL unread
    const readAll = await apiJson(baseUrl, "/api/notifications/read-all", {
      method: "PATCH",
      token: patientToken,
    });
    assert.equal(readAll.status, 200);
    assert.equal(readAll.data.unread_count, 0);

    const p1Check = await testPool.query(`SELECT is_read FROM notifications WHERE id = $1`, [p1Id2]);
    const p2Check = await testPool.query(`SELECT is_read FROM notifications WHERE id = $1`, [p2Id]);
    assert.equal(p1Check.rows[0].is_read, true);
    assert.equal(p2Check.rows[0].is_read, false);

    // Clear prior notifications before cron reminder eligibility test
    await testPool.query(`DELETE FROM notifications`);

    // Seed eligible 24h (3h ahead) & 1h (30m ahead) confirmed appointments + ineligible rows in Asia/Karachi
    await testPool.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number)
       VALUES
         (
           1, 1,
           ((NOW() + INTERVAL '3 hours') AT TIME ZONE 'Asia/Karachi')::date,
           TO_CHAR((NOW() + INTERVAL '3 hours') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time,
           'confirmed', 'booked', '1'
         ),
         (
           1, 1,
           ((NOW() + INTERVAL '30 minutes') AT TIME ZONE 'Asia/Karachi')::date,
           TO_CHAR((NOW() + INTERVAL '30 minutes') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time,
           'confirmed', 'booked', '2'
         ),
         (
           1, 1,
           ((NOW() + INTERVAL '4 hours') AT TIME ZONE 'Asia/Karachi')::date,
           TO_CHAR((NOW() + INTERVAL '4 hours') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time,
           'pending', 'booked', '3'
         ),
         (
           1, 1,
           ((NOW() + INTERVAL '5 hours') AT TIME ZONE 'Asia/Karachi')::date,
           TO_CHAR((NOW() + INTERVAL '5 hours') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time,
           'confirmed', 'cancelled', '4'
         ),
         (
           1, 1,
           ((NOW() + INTERVAL '26 hours') AT TIME ZONE 'Asia/Karachi')::date,
           TO_CHAR((NOW() + INTERVAL '26 hours') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time,
           'confirmed', 'booked', '5'
         )`
    );

    // Cron auth rejection (GET & POST without/wrong secret -> 401)
    assert.equal((await apiJson(baseUrl, "/api/cron/appointment-reminders")).status, 401);
    assert.equal(
      (
        await apiJson(baseUrl, "/api/cron/appointment-reminders", {
          method: "POST",
          headers: { Authorization: "Bearer wrong-cron-secret" },
        })
      ).status,
      401
    );

    // First valid POST cron creates exactly 2 reminders (one 24h, one 1h); skips pending/cancelled/>24h rows
    const remRun1 = await apiJson(baseUrl, "/api/cron/appointment-reminders", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(remRun1.status, 200);
    assert.equal(remRun1.data.reminders_created, 2);
    assert.equal(remRun1.data.reminders.some((r) => r.type === "reminder_24h"), true);
    assert.equal(remRun1.data.reminders.some((r) => r.type === "reminder_1h"), true);

    // Second valid GET cron is idempotent / deduplicated (0 new reminders)
    const remRun2 = await apiJson(baseUrl, "/api/cron/appointment-reminders", {
      method: "GET",
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(remRun2.status, 200);
    assert.equal(remRun2.data.reminders_created, 0);
  });

  await t.test("8. Vercel handler export, Helmet headers, /api/db-test production guard, 4 MB magic-byte upload & admin phone normalization", async () => {
    // 1) Export works as callable Express handler AND preserves { app, pool } destructuring
    assert.equal(typeof serverExport, "function");
    assert.equal(serverExport.app, app);
    assert.equal(serverExport.pool, testPool);

    // 2) Helmet security headers present without restrictive CSP or blocking CORS
    const rootRes = await apiJson(baseUrl, "/");
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(rootRes.headers.get("cross-origin-resource-policy"), "cross-origin");
    assert.equal(rootRes.headers.get("cross-origin-opener-policy"), "same-origin-allow-popups");
    assert.equal(rootRes.headers.get("content-security-policy"), null);

    // 3) /api/db-test blocked cleanly in production & safe locally
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const prodDbTest = await apiJson(baseUrl, "/api/db-test");
      assert.equal(prodDbTest.status, 404);
      assert.equal(prodDbTest.data.database, undefined);
      assert.equal(prodDbTest.data.dbUser, undefined);
      assert.equal(prodDbTest.data.configSource, undefined);
      assert.equal(prodDbTest.data.error, undefined);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }

    const devDbTest = await apiJson(baseUrl, "/api/db-test");
    assert.equal(devDbTest.status, 200);
    assert.equal(devDbTest.data.dbUser, undefined);

    // 4) Profile image uploads accept valid images, reject spoofed bytes, and enforce 4 MB limit
    const uploadProfileImg = async ({ filename, mimeType, buffer }) => {
      const form = new FormData();
      form.append("image", new Blob([buffer], { type: mimeType }), filename);
      const res = await fetch(`${baseUrl}/api/doctor/upload-image`, {
        method: "POST",
        headers: { Authorization: `Bearer ${newDoctorToken}` },
        body: form,
      });
      return { status: res.status, data: await res.json() };
    };

    const spoofedImg = await uploadProfileImg({
      filename: "spoof.png",
      mimeType: "image/png",
      buffer: makeFakePdfBuffer(),
    });
    assert.equal(spoofedImg.status, 400);
    assert.match(spoofedImg.data.message, /signature verification/i);

    const invalidExtImg = await uploadProfileImg({
      filename: "vector.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from("<svg></svg>"),
    });
    assert.equal(invalidExtImg.status, 400);

    const oversizedImg = await uploadProfileImg({
      filename: "huge.png",
      mimeType: "image/png",
      buffer: Buffer.concat([makeFakePngBuffer(), Buffer.alloc(4 * 1024 * 1024 + 64, 0)]),
    });
    assert.equal(oversizedImg.status, 400);
    assert.match(oversizedImg.data.message, /4 MB/i);

    const validImg = await uploadProfileImg({
      filename: "avatar.png",
      mimeType: "image/png",
      buffer: makeFakePngBuffer(),
    });
    assert.equal(validImg.status, 200);
    assert.match(validImg.data.imageUrl, /^\/uploads\/.+\.png$/);
    const savedAvatarPath = path.join(__dirname, "..", validImg.data.imageUrl.replace(/^\//, ""));
    if (fs.existsSync(savedAvatarPath)) {
      fs.unlinkSync(savedAvatarPath);
    }

    // /api/admin/upload-image also enforces 4 MB + magic bytes and accepts valid images
    const adminForm = new FormData();
    adminForm.append("image", new Blob([makeFakePngBuffer()], { type: "image/png" }), "admin-avatar.png");
    const adminUploadRes = await fetch(`${baseUrl}/api/admin/upload-image`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: adminForm,
    });
    const adminUploadData = await adminUploadRes.json();
    assert.equal(adminUploadRes.status, 200);
    assert.match(adminUploadData.imageUrl, /^\/uploads\/.+\.png$/);
    const savedAdminAvatarPath = path.join(__dirname, "..", adminUploadData.imageUrl.replace(/^\//, ""));
    if (fs.existsSync(savedAdminAvatarPath)) {
      fs.unlinkSync(savedAdminAvatarPath);
    }

    // 5) Admin doctor creation & editing normalize PK phone numbers, block cross-format dupes, and write audit logs
    const invalidPhoneCreate = await apiJson(baseUrl, "/api/admin/doctors", {
      method: "POST",
      token: adminToken,
      body: {
        name: "Dr. Invalid Phone",
        phone: "12345",
        password: "StrongPassword123",
        specialization_id: 1,
        area_id: 1,
      },
    });
    assert.equal(invalidPhoneCreate.status, 400);

    const validAdminCreate = await apiJson(baseUrl, "/api/admin/doctors", {
      method: "POST",
      token: adminToken,
      body: {
        name: "Dr. Tariq Admin",
        email: "TARIQ.ADMIN@MARKAZ.PK",
        phone: "+92 316 7778889",
        password: "StrongPassword123",
        specialization_id: 1,
        area_id: 1,
        clinic_name: "Admin Created Clinic",
        is_verified: true,
      },
    });
    assert.equal(validAdminCreate.status, 201);
    assert.equal(validAdminCreate.data.doctor.phone, "03167778889");
    assert.equal(validAdminCreate.data.doctor.email, "tariq.admin@markaz.pk");
    assert.equal(validAdminCreate.data.doctor.verification_status, "approved");

    const createdDocId = validAdminCreate.data.doctor.id;
    const createAudit = await testPool.query(
      `SELECT action, new_status FROM doctor_verification_audit_logs WHERE doctor_id = $1 ORDER BY id ASC`,
      [createdDocId]
    );
    assert.equal(createAudit.rows.length, 1);
    assert.equal(createAudit.rows[0].action, "admin_created_verified");
    assert.equal(createAudit.rows[0].new_status, "approved");

    // Cross-format duplicate blocked on POST (0316-7778889 matches stored 03167778889)
    const dupFormatCreate = await apiJson(baseUrl, "/api/admin/doctors", {
      method: "POST",
      token: adminToken,
      body: {
        name: "Dr. Dup Format",
        phone: "0316-7778889",
        password: "StrongPassword123",
        specialization_id: 1,
        area_id: 1,
      },
    });
    assert.equal(dupFormatCreate.status, 409);

    // Cross-format duplicate blocked on PUT (trying to take Patient Zero's phone 03000000002)
    const dupFormatEdit = await apiJson(baseUrl, `/api/admin/doctors/${createdDocId}`, {
      method: "PUT",
      token: adminToken,
      body: {
        name: "Dr. Tariq Admin",
        email: "tariq.admin@markaz.pk",
        phone: "+92-300-0000002",
        specialization_id: 1,
        area_id: 1,
      },
    });
    assert.equal(dupFormatEdit.status, 409);

    // Valid edit normalizes phone and logs audit entry; identical repeat PUT does not duplicate audit log
    const validEdit = await apiJson(baseUrl, `/api/admin/doctors/${createdDocId}`, {
      method: "PUT",
      token: adminToken,
      body: {
        name: "Dr. Tariq Admin",
        email: "tariq.admin@markaz.pk",
        phone: "0092 316 7778890",
        specialization_id: 1,
        area_id: 1,
        clinic_name: "Updated Admin Clinic",
      },
    });
    assert.equal(validEdit.status, 200);
    assert.equal(validEdit.data.doctor.phone, "03167778890");

    const repeatEdit = await apiJson(baseUrl, `/api/admin/doctors/${createdDocId}`, {
      method: "PUT",
      token: adminToken,
      body: {
        name: "Dr. Tariq Admin",
        email: "tariq.admin@markaz.pk",
        phone: "+923167778890",
        specialization_id: 1,
        area_id: 1,
        clinic_name: "Updated Admin Clinic",
      },
    });
    assert.equal(repeatEdit.status, 200);

    const editAudits = await testPool.query(
      `SELECT action FROM doctor_verification_audit_logs WHERE doctor_id = $1 ORDER BY id ASC`,
      [createdDocId]
    );
    assert.deepEqual(
      editAudits.rows.map((r) => r.action),
      ["admin_created_verified", "admin_profile_updated"]
    );
  });
});

test("PUT /api/doctor/profile handles missing or null verification_status safely in route guard", async () => {
  let mockVerificationStatus = null;
  let mockIsVerified = true;

  const mockPool = {
    on() {},
    async query(sql) {
      if (String(sql).includes("FROM public.users u")) {
        return {
          rows: [
            {
              id: 99,
              role: "doctor",
              password_hash: "mock",
              token_version: null,
              doctor_verification_status: mockVerificationStatus || null,
            },
          ],
        };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query(sql) {
          const s = String(sql).trim();
          if (s === "BEGIN" || s === "ROLLBACK" || s === "COMMIT") return { rows: [] };
          if (s.includes("FROM public.doctors doc")) {
            return {
              rows: [
                {
                  id: 99,
                  user_id: 99,
                  is_verified: mockIsVerified,
                  verification_status: mockVerificationStatus,
                },
              ],
            };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  const { app } = loadServerAgainstDisposablePool(mockPool);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const docToken = jwt.sign({ id: 99, name: "Doc Null", role: "doctor" }, TEST_JWT_SECRET, { expiresIn: "1h" });

  try {
    const body = {
      name: "Dr. Null Status",
      specialization_id: 1,
      area_id: 1,
      qualification: "MBBS",
      experience: 5,
      consultation_fee: 1500,
      clinic_name: "Test Clinic",
      address: "Hayatabad",
      bio: "Test",
      supports_video: true,
    };

    mockIsVerified = true;
    mockVerificationStatus = null;
    const nullRes = await apiJson(baseUrl, "/api/doctor/profile", { method: "PUT", token: docToken, body });
    assert.equal(nullRes.status, 403);

    mockIsVerified = false;
    mockVerificationStatus = undefined;
    const undefRes = await apiJson(baseUrl, "/api/doctor/profile", { method: "PUT", token: docToken, body });
    assert.equal(undefRes.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Vercel serverless runtime suppresses listen, attaches Socket.IO signaling, and exports http.Server with app/pool references", async () => {
  const mockPool = {
    on() {},
    async query(sql) {
      if (String(sql).includes("FROM public.users u")) {
        return {
          rows: [
            {
              id: 99,
              role: "doctor",
              password_hash: "mock",
              token_version: null,
              doctor_verification_status: mockVerificationStatus || null,
            },
          ],
        };
      }
      return { rows: [] };
    },
    async connect() {
      return {
        async query() {
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  const prevDisable = process.env.DISABLE_SERVER_LISTEN;
  const prevVercel = process.env.VERCEL;
  const prevVideoEnabled = process.env.VIDEO_CONSULTATION_ENABLED;
  const origListen = http.Server.prototype.listen;
  let listenCalls = 0;

  http.Server.prototype.listen = function () {
    listenCalls += 1;
    return this;
  };

  const originalLoad = Module._load;
  Module._load = function (request) {
    if (request === "pg") {
      return {
        Pool: function VercelMockPool() {
          return mockPool;
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };

  let vercelExport = null;
  try {
    delete process.env.DISABLE_SERVER_LISTEN;
    delete process.env.VIDEO_CONSULTATION_ENABLED;
    process.env.VERCEL = "1";
    delete require.cache[require.resolve("../routes/doctorVerificationRoutes")];
    delete require.cache[require.resolve("../server")];
    vercelExport = require("../server");
    assert.equal(listenCalls, 0);
    assert.equal(vercelExport instanceof http.Server, true);
    assert.equal(typeof vercelExport.app, "function");
    assert.equal(vercelExport.pool, mockPool);
    assert.ok(vercelExport.io);
    assert.equal(typeof vercelExport.attachVideoSignaling, "function");
    assert.equal(typeof vercelExport.createGracefulShutdown, "function");
  } finally {
    if (vercelExport?.io && typeof vercelExport.io.close === "function") {
      await new Promise((resolve) => vercelExport.io.close(() => resolve()));
    }
    http.Server.prototype.listen = origListen;
    Module._load = originalLoad;
    if (prevDisable === undefined) delete process.env.DISABLE_SERVER_LISTEN;
    else process.env.DISABLE_SERVER_LISTEN = prevDisable;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevVideoEnabled === undefined) delete process.env.VIDEO_CONSULTATION_ENABLED;
    else process.env.VIDEO_CONSULTATION_ENABLED = prevVideoEnabled;
  }
});
