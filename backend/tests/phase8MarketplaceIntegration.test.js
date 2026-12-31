const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const { signAuthToken } = require("../utils/jwtUtils");
const {
  LOCAL_PRIVATE_MEDICAL_DIR,
  deleteStoredPrivateFile,
} = require("../services/privateStorage");

const DISPOSABLE_DB = "doctor_markaz_phase8_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase8-suite3-32chars";
const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const FORBIDDEN_TARGET_DBS = new Set(["doctor_markaz", "neondb", "postgres", "template0", "template1"]);

const MIGRATION_SEQUENCE = Object.freeze([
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
  "add_phase8_healthcare_marketplace.sql",
]);

const VALID_PDF_BYTES = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
);
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);

function assertSafeTargetDatabaseConstant() {
  if (DISPOSABLE_DB !== "doctor_markaz_phase8_pg_test" || FORBIDDEN_TARGET_DBS.has(DISPOSABLE_DB)) {
    throw new Error(`Safety abort: unsafe disposable database target "${DISPOSABLE_DB}".`);
  }
}

/* ============================================================================
   A. STRICT LOCAL POSTGRESQL CONFIGURATION RESOLVER (NO CLOUD / NO URL STRINGS)
   ============================================================================ */

function resolveStrictLocalPgConfig() {
  assertSafeTargetDatabaseConstant();

  const backendEnvPath = path.join(__dirname, "..", ".env");
  const parsed = fs.existsSync(backendEnvPath)
    ? dotenv.parse(fs.readFileSync(backendEnvPath))
    : {};

  // Explicitly refuse Neon / cloud connection strings from env or backend/.env
  const envUrlCandidates = [
    process.env.PHASE8_TEST_DATABASE_URL,
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.NEON_DATABASE_URL,
    parsed.DATABASE_URL,
    parsed.POSTGRES_URL,
    parsed.POSTGRES_PRISMA_URL,
    parsed.NEON_DATABASE_URL,
  ].filter(Boolean);
  for (const rawUrl of envUrlCandidates) {
    if (String(rawUrl).toLowerCase().includes("neon.tech")) {
      return { ok: false, fatal: false, reason: "Refusing Neon connection string for disposable test." };
    }
  }

  const rawHost =
    (typeof process.env.PG_TEST_HOST === "string" && process.env.PG_TEST_HOST.trim()) ||
    (typeof parsed.DB_HOST === "string" && parsed.DB_HOST.trim()) ||
    "127.0.0.1";
  const normalizedHost = rawHost.toLowerCase();

  if (!ALLOWED_LOOPBACK_HOSTS.has(normalizedHost)) {
    return {
      ok: false,
      fatal: true,
      reason: `Safety abort: DB host "${rawHost}" is not an allowed loopback address (127.0.0.1, localhost, ::1).`,
    };
  }

  const port = Number(process.env.PG_TEST_PORT || parsed.DB_PORT || 5432);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { ok: false, fatal: true, reason: "Invalid local PostgreSQL port." };
  }

  const user =
    (typeof process.env.PG_TEST_USER === "string" && process.env.PG_TEST_USER.trim()) ||
    (typeof parsed.DB_USER === "string" && parsed.DB_USER.trim()) ||
    "postgres";

  const rawPassword =
    process.env.PG_TEST_PASSWORD !== undefined ? process.env.PG_TEST_PASSWORD : parsed.DB_PASSWORD;
  const password =
    typeof rawPassword === "string" ? rawPassword.trim().replace(/^["']|["']$/g, "") : undefined;

  return {
    ok: true,
    cfg: {
      host: rawHost,
      port,
      user,
      password,
    },
  };
}

/* ============================================================================
   B. DISPOSABLE DATABASE IDENTITY & HOST SAFETY GUARDS
   ============================================================================ */

async function assertCurrentDatabaseIsDisposable(queryable, stageLabel, expectedHost = "127.0.0.1") {
  assertSafeTargetDatabaseConstant();
  if (!ALLOWED_LOOPBACK_HOSTS.has(String(expectedHost || "").trim().toLowerCase())) {
    throw new Error(
      `Safety abort [${stageLabel}]: expected host "${expectedHost}" is not an allowed loopback host.`
    );
  }
  const idRes = await queryable.query(
    `SELECT current_database() AS db_name,
            COALESCE(host(inet_server_addr())::text, 'local-socket') AS server_host,
            inet_server_port() AS server_port`
  );
  const row = idRes.rows[0] || {};
  if (row.db_name !== DISPOSABLE_DB) {
    throw new Error(
      `Safety abort [${stageLabel}]: current_database()="${row.db_name}" does not equal "${DISPOSABLE_DB}".`
    );
  }
  const serverHost = String(row.server_host || "").trim().toLowerCase();
  const isExactLoopbackServer =
    serverHost === "local-socket" ||
    serverHost === "127.0.0.1" ||
    serverHost === "::1";
  if (!isExactLoopbackServer) {
    throw new Error(
      `Safety abort [${stageLabel}]: PostgreSQL server_host "${serverHost}" is not loopback.`
    );
  }
}

function readMigrationSql(filename) {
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

function loadAppAgainstDisposablePool(disposablePool, expectedHost = "127.0.0.1") {
  const envBackup = {
    DISABLE_SERVER_LISTEN: process.env.DISABLE_SERVER_LISTEN,
    JWT_SECRET: process.env.JWT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
    DB_HOST: process.env.DB_HOST,
    DB_NAME: process.env.DB_NAME,
    DATABASE_URL: process.env.DATABASE_URL,
    POSTGRES_URL: process.env.POSTGRES_URL,
    POSTGRES_PRISMA_URL: process.env.POSTGRES_PRISMA_URL,
    NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
    REDIS_URL: process.env.REDIS_URL,
    VERCEL: process.env.VERCEL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    APP_ENV: process.env.APP_ENV,
    RENDER: process.env.RENDER,
    RENDER_SERVICE_ID: process.env.RENDER_SERVICE_ID,
    FORCE_CLOUDINARY_PRIVATE: process.env.FORCE_CLOUDINARY_PRIVATE,
    CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
    VIDEO_CONSULTATION_ENABLED: process.env.VIDEO_CONSULTATION_ENABLED,
  };

  function restoreEnv() {
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    clearBackendRequireCache();
  }

  // Assign empty strings (rather than delete) so config/env.js dotenv.config()
  // does not re-hydrate external URLs, Redis, or Cloudinary keys from backend/.env.
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.DB_HOST = ALLOWED_LOOPBACK_HOSTS.has(String(expectedHost).toLowerCase())
    ? expectedHost
    : "127.0.0.1";
  process.env.DB_NAME = DISPOSABLE_DB;
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  process.env.DATABASE_URL = "";
  process.env.POSTGRES_URL = "";
  process.env.POSTGRES_PRISMA_URL = "";
  process.env.NEON_DATABASE_URL = "";
  process.env.REDIS_URL = "";
  process.env.VERCEL = "";
  process.env.VERCEL_ENV = "";
  process.env.APP_ENV = "";
  process.env.RENDER = "";
  process.env.RENDER_SERVICE_ID = "";
  process.env.FORCE_CLOUDINARY_PRIVATE = "";
  process.env.CLOUDINARY_CLOUD_NAME = "";
  process.env.CLOUDINARY_API_KEY = "";
  process.env.CLOUDINARY_API_SECRET = "";

  clearBackendRequireCache();

  const originalLoad = Module._load;
  Module._load = function mockedLoader(request) {
    if (request === "pg") {
      return {
        Pool: function DisposableTestPool() {
          return disposablePool;
        },
      };
    }
    return originalLoad.apply(this, arguments);
  };

  let app;
  let marketplaceService;
  try {
    app = require("../app");
    marketplaceService = require("../services/marketplaceService");
  } catch (err) {
    Module._load = originalLoad;
    restoreEnv();
    throw err;
  } finally {
    Module._load = originalLoad;
  }

  return {
    app,
    marketplaceService,
    restoreEnv,
  };
}

function makeTestJwt(user, { passwordHash = "test-hash", tokenVersion = null } = {}) {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  try {
    return signAuthToken({
      id: user.id,
      name: user.name,
      phone: user.phone,
      role: user.role,
      password: passwordHash,
      token_version: tokenVersion,
    });
  } finally {
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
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

/* ============================================================================
   SUITE 3: REAL DISPOSABLE LOCAL POSTGRESQL INTEGRATION & CONCURRENCY TESTS
   Requires explicit ENABLE_PHASE8_DISPOSABLE_PG=true + local 127.0.0.1 Postgres
   ============================================================================ */

test("Suite 3: Phase 8 Disposable PostgreSQL Integration, Migrations, Triggers & Concurrency", async (t) => {
  if (process.env.ENABLE_PHASE8_DISPOSABLE_PG !== "true") {
    t.skip("Explicit opt-in ENABLE_PHASE8_DISPOSABLE_PG=true required to run disposable PostgreSQL tests.");
    return;
  }

  const pgResolved = resolveStrictLocalPgConfig();
  if (!pgResolved.ok) {
    if (pgResolved.fatal) {
      throw new Error(pgResolved.reason);
    }
    t.skip(pgResolved.reason);
    return;
  }
  const baseCfg = pgResolved.cfg;

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  try {
    await adminClient.connect();
  } catch (err) {
    t.skip(`Local PostgreSQL unavailable (${err.message})`);
    return;
  }

  const preExistingUploadFiles = new Set(
    fs.existsSync(LOCAL_PRIVATE_MEDICAL_DIR) ? fs.readdirSync(LOCAL_PRIVATE_MEDICAL_DIR) : []
  );

  let testPool = null;
  let appBundle = null;
  let server = null;
  let baseUrl = "";

  // M & N. Upload cleanup + safe disposable DB teardown
  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    // M. Clean up any private report files created during this test run
    if (testPool) {
      try {
        await assertCurrentDatabaseIsDisposable(testPool, "upload-cleanup", baseCfg.host);
        const recRes = await testPool.query(
          `SELECT storage_provider, storage_key, resource_type
           FROM public.medical_records
           WHERE storage_key IS NOT NULL`
        );
        for (const rec of recRes.rows) {
          await deleteStoredPrivateFile({
            doc: rec,
            bucket: "medical_record",
            hasCloudinary: false,
            cloudinary: null,
          }).catch(() => {});
        }
      } catch {
        // Ignore if table not yet initialized on early failure
      }
    }

    if (fs.existsSync(LOCAL_PRIVATE_MEDICAL_DIR)) {
      for (const fileName of fs.readdirSync(LOCAL_PRIVATE_MEDICAL_DIR)) {
        if (!preExistingUploadFiles.has(fileName) && fileName.startsWith("labrep-")) {
          fs.rmSync(path.join(LOCAL_PRIVATE_MEDICAL_DIR, fileName), { force: true });
        }
      }
    }

    if (testPool) {
      await testPool.end().catch(() => {});
    }

    if (appBundle) {
      appBundle.restoreEnv();
    }

    assertSafeTargetDatabaseConstant();
    const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  });

  try {
    assertSafeTargetDatabaseConstant();
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
  } finally {
    await adminClient.end();
  }

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 8 });

  // C. Migration #0–#9 runner + E. Historical Rx seed BEFORE #10
  await assertCurrentDatabaseIsDisposable(testPool, "pre-migrations-0-to-9");
  for (const file of MIGRATION_SEQUENCE.slice(0, 10)) {
    await assertCurrentDatabaseIsDisposable(testPool, `migration:${file}`);
    await testPool.query(readMigrationSql(file));
  }

  const sharedPwHash = await bcrypt.hash("Suite3Pass#2026", 4);
  let seedIds;

  await assertCurrentDatabaseIsDisposable(testPool, "seed-historical-phase7");
  await testPool.query(`
    INSERT INTO public.areas (id, name, latitude, longitude)
    VALUES
      (1, 'Hayatabad', 33.996500, 71.434200),
      (2, 'Saddar', 34.005600, 71.545300)
    ON CONFLICT DO NOTHING;

    INSERT INTO public.specializations (id, name)
    VALUES (1, 'General Medicine')
    ON CONFLICT DO NOTHING;
  `);
  await testPool.query(
    `
    INSERT INTO public.users (id, name, email, phone, password, role)
    VALUES
      (1, 'Platform Admin', 'admin@example.test', '03009000001', $1, 'admin'),
      (2, 'Dr. Tariq Khan', 'dr.tariq@example.test', '03009000002', $1, 'doctor'),
      (3, 'Patient Ali', 'pat.ali@example.test', '03009000003', $1, 'patient'),
      (4, 'Patient Zara', 'pat.zara@example.test', '03009000004', $1, 'patient')
    ON CONFLICT DO NOTHING
    `,
    [sharedPwHash]
  );
  await testPool.query(`
    INSERT INTO public.patients (id, user_id, gender)
    VALUES (10, 3, 'male'), (11, 4, 'female');

    INSERT INTO public.doctors (
      id, user_id, specialization_id, area_id, qualification, experience,
      consultation_fee, clinic_name, address, is_verified, verification_status, pmdc_number
    )
    VALUES (
      20, 2, 1, 1, 'MBBS, FCPS', 9, 1500, 'Hayatabad Clinic', 'Phase 4 Hayatabad, Peshawar',
      TRUE, 'approved', 'PMDC-88001-P'
    );

    INSERT INTO public.appointments (
      id, patient_id, doctor_id, appointment_date, appointment_time, status, consultation_fee
    )
    VALUES (30, 10, 20, '2099-02-10', '10:00:00', 'completed', 1500);

    INSERT INTO public.patient_family_members (
      id, patient_id, full_name, relationship, gender, is_active, can_book_appointments, consent_confirmed
    )
    VALUES (40, 10, 'Child Ahmed', 'child', 'male', TRUE, TRUE, TRUE);

    INSERT INTO public.prescriptions (
      id, appointment_id, patient_id, doctor_id, doctor_name_snapshot, patient_name_snapshot,
      diagnosis, status
    )
    VALUES (50, 30, 10, 20, 'Dr. Tariq Khan', 'Patient Ali', 'Upper respiratory infection', 'issued');

    INSERT INTO public.prescription_items (
      id, prescription_id, medicine_name, dosage, frequency, duration, version_number, is_current
    )
    VALUES (60, 50, 'Co-amoxiclav', '1 tab', 'BD', '5 days', 1, TRUE);

    INSERT INTO public.prescription_versions (
      prescription_id, version_number, change_type, doctor_id, doctor_name_snapshot,
      patient_name_snapshot, diagnosis, status, items_json
    )
    VALUES (
      50, 1, 'issued', 20, 'Dr. Tariq Khan',
      'Patient Ali', 'Upper respiratory infection', 'issued', '[{"medicine_name":"Co-amoxiclav"}]'::jsonb
    );

    SELECT setval('areas_id_seq', 50);
    SELECT setval('users_id_seq', 100);
    SELECT setval('patients_id_seq', 100);
    SELECT setval('doctors_id_seq', 100);
    SELECT setval('appointments_id_seq', 100);
    SELECT setval('patient_family_members_id_seq', 100);
    SELECT setval('prescriptions_id_seq', 100);
    SELECT setval('prescription_items_id_seq', 100);
  `);

  // D. Run Migration #10 twice for strict idempotency
  const phase8Sql = readMigrationSql("add_phase8_healthcare_marketplace.sql");
  await assertCurrentDatabaseIsDisposable(testPool, "pre-migration-10-first");
  await testPool.query(phase8Sql);
  await assertCurrentDatabaseIsDisposable(testPool, "pre-migration-10-second");
  await testPool.query(phase8Sql);

  appBundle = loadAppAgainstDisposablePool(testPool, baseCfg.host);
  server = http.createServer(appBundle.app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  seedIds = {
    adminToken: makeTestJwt(
      { id: 1, name: "Platform Admin", phone: "03009000001", role: "admin" },
      { passwordHash: sharedPwHash }
    ),
    patientAliToken: makeTestJwt(
      { id: 3, name: "Patient Ali", phone: "03009000003", role: "patient" },
      { passwordHash: sharedPwHash }
    ),
    patientZaraToken: makeTestJwt(
      { id: 4, name: "Patient Zara", phone: "03009000004", role: "patient" },
      { passwordHash: sharedPwHash }
    ),
    historicalRxId: 50,
    familyMemberId: 40,
  };

  /* --------------------------------------------------------------------------
     C, D & E. Schema, Idempotency & Historical Prescription Preservation
     -------------------------------------------------------------------------- */
  await t.test("C, D & E. Migration #10 schema, triggers, idempotency & historical Rx preservation", async () => {
    await assertCurrentDatabaseIsDisposable(testPool, "verify-schema-and-rx");

    const tblRes = await testPool.query(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN (
          'pharmacies','pharmacy_medicines','delivery_riders','pharmacy_orders',
          'pharmacy_order_items','laboratories','laboratory_branches','laboratory_tests',
          'laboratory_bookings','laboratory_booking_items','laboratory_reports',
          'delivery_assignments','patient_location_preferences',
          'marketplace_partner_audit_logs','marketplace_complaints'
        )
    `);
    assert.equal(tblRes.rows.length, 15);

    const migRes = await testPool.query(
      `SELECT migration_name FROM public.schema_migrations WHERE migration_name = 'add_phase8_healthcare_marketplace'`
    );
    assert.equal(migRes.rows.length, 1);

    const trgRes = await testPool.query(`
      SELECT tgname FROM pg_trigger
      WHERE NOT tgisinternal
        AND tgname IN (
          'trg_guard_delivery_assignment_terminal',
          'trg_prevent_marketplace_partner_audit_mutation'
        )
    `);
    assert.equal(trgRes.rows.length, 2);

    // Historical Phase 7 prescription readable cleanly via Express endpoint
    const rxRes = await apiJson(baseUrl, `/api/patient/prescriptions/${seedIds.historicalRxId}`, {
      token: seedIds.patientAliToken,
    });
    assert.equal(rxRes.status, 200);
    assert.equal(rxRes.data.prescription.diagnosis, "Upper respiratory infection");
    assert.equal(rxRes.data.prescription.items[0].medicine_name, "Co-amoxiclav");
  });

  const sharedActors = {};

  /* --------------------------------------------------------------------------
     F. Pharmacy Registration, Inventory & Order Lifecycle
     -------------------------------------------------------------------------- */
  await t.test("F. Pharmacy registration, admin approval, inventory, Rx match & stock restore", async () => {
    await assertCurrentDatabaseIsDisposable(testPool, "pharmacy-lifecycle");

    const regRes = await apiJson(baseUrl, "/api/auth/pharmacy/register", {
      method: "POST",
      body: {
        pharmacy_name: "Khyber Care Pharmacy",
        license_number: "DSL-PSH-701",
        area_id: 1,
        address: "Phase 2 Hayatabad, Peshawar",
        phone: "03019000101",
        email: "pharmacy1@example.test",
        password: "Suite3Pass#2026",
        delivery_available: true,
        delivery_fee_pkr: 150,
      },
    });
    assert.equal(regRes.status, 201);
    sharedActors.pharmacyId = regRes.data.pharmacy.id;
    sharedActors.pharmacyToken = regRes.data.token;

    // Pending pharmacy cannot list medicines yet (403)
    const deniedAdd = await apiJson(baseUrl, "/api/pharmacy/medicines", {
      method: "POST",
      token: sharedActors.pharmacyToken,
      body: { medicine_name: "Panadol", unit_price_pkr: 40, stock_quantity: 20, requires_prescription: false },
    });
    assert.equal(deniedAdd.status, 403);

    // Admin approves pharmacy
    const approveRes = await apiJson(
      baseUrl,
      `/api/admin/marketplace/pharmacies/${sharedActors.pharmacyId}/status`,
      {
        method: "PATCH",
        token: seedIds.adminToken,
        body: { status: "approved", reason: "Drug Sale License verified" },
      }
    );
    assert.equal(approveRes.status, 200);

    // Add Rx-required and OTC medicines
    const rxMed = await apiJson(baseUrl, "/api/pharmacy/medicines", {
      method: "POST",
      token: sharedActors.pharmacyToken,
      body: {
        medicine_name: "Augmentin",
        generic_name: "Co-amoxiclav",
        strength: "625mg",
        dosage_form: "Tablet",
        unit_price_pkr: 450,
        stock_quantity: 10,
        requires_prescription: true,
      },
    });
    assert.equal(rxMed.status, 201);
    sharedActors.rxMedId = rxMed.data.medicine.id;

    const otcMed = await apiJson(baseUrl, "/api/pharmacy/medicines", {
      method: "POST",
      token: sharedActors.pharmacyToken,
      body: {
        medicine_name: "Panadol",
        generic_name: "Paracetamol",
        strength: "500mg",
        unit_price_pkr: 40,
        stock_quantity: 12,
        requires_prescription: false,
      },
    });
    assert.equal(otcMed.status, 201);
    sharedActors.otcMedId = otcMed.data.medicine.id;

    // Missing Rx blocked for Rx medicine (400)
    const missingRx = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        fulfillment_mode: "pickup",
        items: [{ medicine_listing_id: sharedActors.rxMedId, quantity: 2 }],
      },
    });
    assert.equal(missingRx.status, 400);

    // Valid historical Rx covering Co-amoxiclav succeeds and decrements stock (10 -> 8)
    const createdOrder = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        prescription_id: seedIds.historicalRxId,
        fulfillment_mode: "home_delivery",
        delivery_address: "Street 4, Sector J-2 Hayatabad, Peshawar",
        items: [{ medicine_listing_id: sharedActors.rxMedId, quantity: 2 }],
      },
    });
    assert.equal(createdOrder.status, 201);
    sharedActors.pharmacyOrderId = createdOrder.data.order.id;

    const stockAfterOrder = await testPool.query(
      `SELECT stock_quantity FROM public.pharmacy_medicines WHERE id = $1`,
      [sharedActors.rxMedId]
    );
    assert.equal(Number(stockAfterOrder.rows[0].stock_quantity), 8);

    // Separate OTC order cancelled by patient -> stock restored (12 -> 9 -> 12)
    const cancelTarget = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        fulfillment_mode: "pickup",
        items: [{ medicine_listing_id: sharedActors.otcMedId, quantity: 3 }],
      },
    });
    assert.equal(cancelTarget.status, 201);
    const cancelRes = await apiJson(
      baseUrl,
      `/api/patient/pharmacy-orders/${cancelTarget.data.order.id}/cancel`,
      { method: "POST", token: seedIds.patientAliToken }
    );
    assert.equal(cancelRes.status, 200);

    const stockAfterCancel = await testPool.query(
      `SELECT stock_quantity FROM public.pharmacy_medicines WHERE id = $1`,
      [sharedActors.otcMedId]
    );
    assert.equal(Number(stockAfterCancel.rows[0].stock_quantity), 12);
  });

  /* --------------------------------------------------------------------------
     G. Laboratory Registration, Branches, Bookings & Multipart Report Upload
     -------------------------------------------------------------------------- */
  await t.test("G. Laboratory branches, family/Rx booking, multipart report upload & replacement", async () => {
    await assertCurrentDatabaseIsDisposable(testPool, "laboratory-lifecycle");

    const regLab = await apiJson(baseUrl, "/api/auth/laboratory/register", {
      method: "POST",
      body: {
        laboratory_name: "Peshawar Central Labs",
        registration_number: "HCC-PSH-501",
        area_id: 2,
        address: "Dabgari Gardens, Peshawar",
        phone: "03019000201",
        password: "Suite3Pass#2026",
        home_collection_available: true,
        home_collection_fee_pkr: 250,
      },
    });
    assert.equal(regLab.status, 201);
    sharedActors.labId = regLab.data.laboratory.id;
    sharedActors.labToken = regLab.data.token;

    const appLab = await apiJson(
      baseUrl,
      `/api/admin/marketplace/laboratories/${sharedActors.labId}/status`,
      {
        method: "PATCH",
        token: seedIds.adminToken,
        body: { status: "approved", reason: "HCC verified" },
      }
    );
    assert.equal(appLab.status, 200);

    const brRes = await apiJson(baseUrl, "/api/laboratory/branches", {
      method: "POST",
      token: sharedActors.labToken,
      body: {
        branch_name: "Hayatabad Branch",
        area_id: 1,
        address: "Bagh-e-Naran Road, Hayatabad, Peshawar",
        latitude: 33.997,
        longitude: 71.435,
      },
    });
    assert.equal(brRes.status, 201);
    const branchId = brRes.data.branch.id;

    const testRes = await apiJson(baseUrl, "/api/laboratory/tests", {
      method: "POST",
      token: sharedActors.labToken,
      body: {
        test_name: "Complete Blood Count",
        test_code: "CBC",
        price_pkr: 900,
        turnaround_hours: 12,
      },
    });
    assert.equal(testRes.status, 201);
    const labTestId = testRes.data.test.id;

    const bookRes = await apiJson(baseUrl, "/api/patient/laboratory-bookings", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        laboratory_id: sharedActors.labId,
        branch_id: branchId,
        family_member_id: seedIds.familyMemberId,
        prescription_id: seedIds.historicalRxId,
        collection_mode: "home_sample_collection",
        preferred_date: "2099-03-01",
        preferred_time_slot: "09:00 AM - 11:00 AM",
        collection_address: "House 5, Phase 2 Hayatabad, Peshawar",
        test_listing_ids: [labTestId],
      },
    });
    assert.equal(bookRes.status, 201);
    sharedActors.labBookingId = bookRes.data.booking.id;

    // Upload PDF report -> creates medical record + laboratory_reports row
    const pdfUpload = await apiMultipart(
      baseUrl,
      `/api/laboratory/bookings/${sharedActors.labBookingId}/report`,
      {
        token: sharedActors.labToken,
        fields: { notes: "CBC counts within normal range." },
        file: {
          filename: "cbc-report.pdf",
          mimetype: "application/pdf",
          buffer: VALID_PDF_BYTES,
        },
      }
    );
    assert.equal(pdfUpload.status, 201);
    const firstRecordId = pdfUpload.data.booking.report_record_id;
    assert.ok(firstRecordId > 0);

    // Re-upload PNG report -> replaces report_record_id & soft-deletes previous medical record
    const pngUpload = await apiMultipart(
      baseUrl,
      `/api/laboratory/bookings/${sharedActors.labBookingId}/report`,
      {
        token: sharedActors.labToken,
        fields: { notes: "Updated report attachment." },
        file: {
          filename: "cbc-report.png",
          mimetype: "image/png",
          buffer: VALID_PNG_BYTES,
        },
      }
    );
    assert.equal(pngUpload.status, 201);
    assert.equal(pngUpload.data.booking.status, "report_uploaded");
    const secondRecordId = pngUpload.data.booking.report_record_id;
    assert.notEqual(secondRecordId, firstRecordId);

    const oldRec = await testPool.query(
      `SELECT is_deleted FROM public.medical_records WHERE id = $1`,
      [firstRecordId]
    );
    assert.equal(oldRec.rows[0].is_deleted, true);

    // Patient can download replacement report binary; unrelated patient blocked
    const dlOk = await fetch(`${baseUrl}/api/patient/medical-records/${secondRecordId}/file`, {
      headers: { Authorization: `Bearer ${seedIds.patientAliToken}` },
    });
    assert.equal(dlOk.status, 200);

    const dlBlocked = await fetch(`${baseUrl}/api/patient/medical-records/${secondRecordId}/file`, {
      headers: { Authorization: `Bearer ${seedIds.patientZaraToken}` },
    });
    assert.equal(dlBlocked.status, 404);
  });

  /* --------------------------------------------------------------------------
     H & I. Patient Location Consent/Revocation + Rider Assignment & Reassignment
     -------------------------------------------------------------------------- */
  await t.test("H & I. Location consent/revocation & rider assignment/reassignment lifecycle", async () => {
    await assertCurrentDatabaseIsDisposable(testPool, "consent-and-rider");

    const regRider1 = await apiJson(baseUrl, "/api/auth/rider/register", {
      method: "POST",
      body: {
        full_name: "Rider One",
        phone: "03019000301",
        password: "Suite3Pass#2026",
        cnic_number: "1730112345671",
        vehicle_type: "motorcycle",
        service_type: "both",
        area_id: 1,
      },
    });
    assert.equal(regRider1.status, 201);
    sharedActors.rider1Id = regRider1.data.rider.id;
    sharedActors.rider1Token = regRider1.data.token;

    const regRider2 = await apiJson(baseUrl, "/api/auth/rider/register", {
      method: "POST",
      body: {
        full_name: "Rider Two",
        phone: "03019000302",
        password: "Suite3Pass#2026",
        cnic_number: "1730112345672",
        vehicle_type: "car",
        service_type: "both",
        area_id: 2,
      },
    });
    assert.equal(regRider2.status, 201);
    sharedActors.rider2Id = regRider2.data.rider.id;
    sharedActors.rider2Token = regRider2.data.token;

    await apiJson(baseUrl, `/api/admin/marketplace/riders/${sharedActors.rider1Id}/status`, {
      method: "PATCH",
      token: seedIds.adminToken,
      body: { status: "approved" },
    });
    await apiJson(baseUrl, `/api/admin/marketplace/riders/${sharedActors.rider2Id}/status`, {
      method: "PATCH",
      token: seedIds.adminToken,
      body: { status: "approved" },
    });

    // Save location consent and place consented delivery order
    const prefRes = await apiJson(baseUrl, "/api/patient/location-preference", {
      method: "PUT",
      token: seedIds.patientAliToken,
      body: {
        address: "Phase 2 Hayatabad, Peshawar",
        latitude: 33.9965,
        longitude: 71.4342,
        consent_granted: true,
      },
    });
    assert.equal(prefRes.status, 200);

    const consentedOrder = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        fulfillment_mode: "home_delivery",
        delivery_address: "Phase 2 Hayatabad, Peshawar",
        delivery_latitude: 33.9965,
        delivery_longitude: 71.4342,
        location_sharing_enabled: true,
        items: [{ medicine_listing_id: sharedActors.otcMedId, quantity: 1 }],
      },
    });
    assert.equal(consentedOrder.status, 201);
    sharedActors.trackedOrderId = consentedOrder.data.order.id;

    // Assign Rider 1 -> assignment created with consented destination coords
    const assign1 = await apiJson(
      baseUrl,
      `/api/pharmacy/orders/${sharedActors.trackedOrderId}`,
      {
        method: "PATCH",
        token: sharedActors.pharmacyToken,
        body: { rider_id: sharedActors.rider1Id },
      }
    );
    assert.equal(assign1.status, 200);

    const rider1Dash = await apiJson(baseUrl, "/api/rider/dashboard", {
      token: sharedActors.rider1Token,
    });
    assert.equal(rider1Dash.status, 200);
    assert.equal(rider1Dash.data.active_assignments.length, 1);
    sharedActors.trackedAssignId = rider1Dash.data.active_assignments[0].id;
    assert.equal(rider1Dash.data.active_assignments[0].patient_location_shared, true);

    // Revoke location sharing via POST /revoke -> clears prefs, orders, and assignments
    const revokeRes = await apiJson(baseUrl, "/api/patient/location-preference/revoke", {
      method: "POST",
      token: seedIds.patientAliToken,
    });
    assert.equal(revokeRes.status, 200);

    const postRevokeAssign = await testPool.query(
      `SELECT patient_location_shared, destination_latitude, destination_longitude
       FROM public.delivery_assignments WHERE id = $1`,
      [sharedActors.trackedAssignId]
    );
    assert.equal(postRevokeAssign.rows[0].patient_location_shared, false);
    assert.equal(postRevokeAssign.rows[0].destination_latitude, null);

    // Reassign to Rider 2 -> must NOT resurrect revoked order coordinates
    const reassign = await apiJson(
      baseUrl,
      `/api/pharmacy/orders/${sharedActors.trackedOrderId}`,
      {
        method: "PATCH",
        token: sharedActors.pharmacyToken,
        body: { rider_id: sharedActors.rider2Id },
      }
    );
    assert.equal(reassign.status, 200);

    const afterReassign = await testPool.query(
      `SELECT rider_id, status, patient_location_shared, destination_latitude, rider_latitude
       FROM public.delivery_assignments WHERE id = $1`,
      [sharedActors.trackedAssignId]
    );
    assert.equal(Number(afterReassign.rows[0].rider_id), Number(sharedActors.rider2Id));
    assert.equal(afterReassign.rows[0].status, "pending_acceptance");
    assert.equal(afterReassign.rows[0].patient_location_shared, false);
    assert.equal(afterReassign.rows[0].destination_latitude, null);
    assert.equal(afterReassign.rows[0].rider_latitude, null);

    // Re-grant consent -> place another consented order -> assign Rider 1 -> test unified revocation via PUT consent_granted=false
    assert.equal(
      (
        await apiJson(baseUrl, "/api/patient/location-preference", {
          method: "PUT",
          token: seedIds.patientAliToken,
          body: {
            address: "University Town, Peshawar",
            latitude: 34.0001,
            longitude: 71.4911,
            consent_granted: true,
          },
        })
      ).status,
      200
    );

    const secondConsentedOrder = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        fulfillment_mode: "home_delivery",
        delivery_address: "University Town, Peshawar",
        delivery_latitude: 34.0001,
        delivery_longitude: 71.4911,
        location_sharing_enabled: true,
        items: [{ medicine_listing_id: sharedActors.otcMedId, quantity: 1 }],
      },
    });
    assert.equal(secondConsentedOrder.status, 201);
    const secondConsentedOrderId = secondConsentedOrder.data.order.id;

    assert.equal(
      (
        await apiJson(baseUrl, `/api/pharmacy/orders/${secondConsentedOrderId}`, {
          method: "PATCH",
          token: sharedActors.pharmacyToken,
          body: { rider_id: sharedActors.rider1Id },
        })
      ).status,
      200
    );

    const putFalseRes = await apiJson(baseUrl, "/api/patient/location-preference", {
      method: "PUT",
      token: seedIds.patientAliToken,
      body: {
        address: "Board Bazar, Peshawar",
        consent_granted: false,
      },
    });
    assert.equal(putFalseRes.status, 200);

    const afterPutFalsePref = await testPool.query(
      `SELECT consent_granted, latitude, longitude FROM public.patient_location_preferences WHERE patient_id = 10`
    );
    assert.equal(afterPutFalsePref.rows[0].consent_granted, false);
    assert.equal(afterPutFalsePref.rows[0].latitude, null);
    assert.equal(afterPutFalsePref.rows[0].longitude, null);

    const afterPutFalseOrderAndAssign = await testPool.query(
      `SELECT o.location_sharing_enabled, o.delivery_latitude,
              da.patient_location_shared, da.destination_latitude
       FROM public.pharmacy_orders o
       INNER JOIN public.delivery_assignments da
         ON da.assignment_type = 'pharmacy_delivery' AND da.reference_id = o.id
       WHERE o.id = $1`,
      [secondConsentedOrderId]
    );
    assert.equal(afterPutFalseOrderAndAssign.rows[0].location_sharing_enabled, false);
    assert.equal(afterPutFalseOrderAndAssign.rows[0].delivery_latitude, null);
    assert.equal(afterPutFalseOrderAndAssign.rows[0].patient_location_shared, false);
    assert.equal(afterPutFalseOrderAndAssign.rows[0].destination_latitude, null);

    // Complete assignment via Rider 2 -> terminal cleanup & reassign blocked (409)
    assert.equal(
      (
        await apiJson(baseUrl, `/api/rider/assignments/${sharedActors.trackedAssignId}/status`, {
          method: "PATCH",
          token: sharedActors.rider2Token,
          body: { status: "accepted" },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await apiJson(baseUrl, `/api/rider/assignments/${sharedActors.trackedAssignId}/status`, {
          method: "PATCH",
          token: sharedActors.rider2Token,
          body: { status: "completed" },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await apiJson(baseUrl, `/api/pharmacy/orders/${sharedActors.trackedOrderId}`, {
          method: "PATCH",
          token: sharedActors.pharmacyToken,
          body: { rider_id: sharedActors.rider1Id },
        })
      ).status,
      409
    );
  });

  /* --------------------------------------------------------------------------
     J & K. Complaints, Audit Immutability, CHECK Constraints & Triggers
     -------------------------------------------------------------------------- */
  await t.test("J & K. Complaints IDOR, immutable partner audit trigger & terminal SQL triggers", async () => {
    await assertCurrentDatabaseIsDisposable(testPool, "complaints-and-triggers");

    // Cross-patient complaint blocked (403)
    const idorCmp = await apiJson(baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: seedIds.patientZaraToken,
      body: {
        target_type: "order",
        target_id: sharedActors.pharmacyOrderId,
        subject: "Unauthorized",
        description: "Patient Zara cannot complain on Ali order",
      },
    });
    assert.equal(idorCmp.status, 403);

    // Owning patient complaint succeeds (201) and admin moderates it
    const okCmp = await apiJson(baseUrl, "/api/marketplace/complaints", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        target_type: "order",
        target_id: sharedActors.pharmacyOrderId,
        subject: "Package seal issue",
        description: "Outer carton seal arrived loose.",
      },
    });
    assert.equal(okCmp.status, 201);

    const modCmp = await apiJson(
      baseUrl,
      `/api/admin/marketplace/complaints/${okCmp.data.complaint.id}`,
      {
        method: "PATCH",
        token: seedIds.adminToken,
        body: { status: "resolved", resolution_note: "Verified with pharmacy." },
      }
    );
    assert.equal(modCmp.status, 200);

    // Audit log immutability trigger blocks UPDATE and DELETE
    await assert.rejects(
      testPool.query(`UPDATE public.marketplace_partner_audit_logs SET reason = 'tampered'`),
      /immutable/i
    );
    await assert.rejects(
      testPool.query(`DELETE FROM public.marketplace_partner_audit_logs`),
      /immutable/i
    );

    // Terminal delivery assignment trigger blocks direct SQL rider reassignment & reopening
    await assert.rejects(
      testPool.query(
        `UPDATE public.delivery_assignments SET rider_id = $2 WHERE id = $1`,
        [sharedActors.trackedAssignId, sharedActors.rider1Id]
      ),
      /cannot be reassigned/i
    );
    await assert.rejects(
      testPool.query(
        `UPDATE public.delivery_assignments SET status = 'in_transit' WHERE id = $1`,
        [sharedActors.trackedAssignId]
      ),
      /cannot be reopened/i
    );

    // Consent + coordinates CHECK constraint rejects consent_granted=FALSE with non-null coords
    await assert.rejects(
      testPool.query(
        `UPDATE public.patient_location_preferences
         SET consent_granted = FALSE, latitude = 34.0, longitude = 71.5
         WHERE patient_id = 10`
      ),
      /patient_location_preferences_consent_coords_check/i
    );
  });

  /* --------------------------------------------------------------------------
     L. Real PostgreSQL Concurrency & Race Condition Tests (Promise.all)
     -------------------------------------------------------------------------- */
  await t.test("L. Concurrency races: stock oversell, cancel/reject double-restore, assign/cancel & report ON CONFLICT", async () => {
    await assertCurrentDatabaseIsDisposable(testPool, "concurrency-races");

    // 1. Concurrent stock oversell guard (stock = 5, two parallel orders of quantity 4 -> 1 wins, 1 gets 409)
    const scarceMed = await apiJson(baseUrl, "/api/pharmacy/medicines", {
      method: "POST",
      token: sharedActors.pharmacyToken,
      body: {
        medicine_name: "Scarce Zinc Syrup",
        unit_price_pkr: 120,
        stock_quantity: 5,
        requires_prescription: false,
      },
    });
    assert.equal(scarceMed.status, 201);
    const scarceMedId = scarceMed.data.medicine.id;

    const [oversellA, oversellB] = await Promise.all([
      apiJson(baseUrl, "/api/patient/pharmacy-orders", {
        method: "POST",
        token: seedIds.patientAliToken,
        body: {
          pharmacy_id: sharedActors.pharmacyId,
          fulfillment_mode: "pickup",
          items: [{ medicine_listing_id: scarceMedId, quantity: 4 }],
        },
      }),
      apiJson(baseUrl, "/api/patient/pharmacy-orders", {
        method: "POST",
        token: seedIds.patientZaraToken,
        body: {
          pharmacy_id: sharedActors.pharmacyId,
          fulfillment_mode: "pickup",
          items: [{ medicine_listing_id: scarceMedId, quantity: 4 }],
        },
      }),
    ]);
    assert.deepEqual([oversellA.status, oversellB.status].sort((a, b) => a - b), [201, 409]);

    const stockAfterRace = await testPool.query(
      `SELECT stock_quantity FROM public.pharmacy_medicines WHERE id = $1`,
      [scarceMedId]
    );
    assert.equal(Number(stockAfterRace.rows[0].stock_quantity), 1);

    // 2. Concurrent patient cancel vs pharmacy reject restores stock EXACTLY once (10 -> 7 -> 10, never 13)
    const raceMed = await apiJson(baseUrl, "/api/pharmacy/medicines", {
      method: "POST",
      token: sharedActors.pharmacyToken,
      body: {
        medicine_name: "RaceGuard Vitamin C",
        unit_price_pkr: 80,
        stock_quantity: 10,
        requires_prescription: false,
      },
    });
    const raceMedId = raceMed.data.medicine.id;

    const pendingOrder = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        fulfillment_mode: "home_delivery",
        delivery_address: "Saddar Road, Peshawar",
        items: [{ medicine_listing_id: raceMedId, quantity: 3 }],
      },
    });
    assert.equal(pendingOrder.status, 201);
    const raceOrderId = pendingOrder.data.order.id;

    const [cancelWinLose, rejectWinLose] = await Promise.all([
      apiJson(baseUrl, `/api/patient/pharmacy-orders/${raceOrderId}/cancel`, {
        method: "POST",
        token: seedIds.patientAliToken,
      }),
      apiJson(baseUrl, `/api/pharmacy/orders/${raceOrderId}`, {
        method: "PATCH",
        token: sharedActors.pharmacyToken,
        body: { status: "rejected" },
      }),
    ]);
    assert.deepEqual([cancelWinLose.status, rejectWinLose.status].sort((a, b) => a - b), [200, 409]);

    const finalRaceStock = await testPool.query(
      `SELECT stock_quantity FROM public.pharmacy_medicines WHERE id = $1`,
      [raceMedId]
    );
    assert.equal(Number(finalRaceStock.rows[0].stock_quantity), 10);

    // 3. Concurrent assign vs cancel keeps assignment & order consistent
    const pendingAssignOrder = await apiJson(baseUrl, "/api/patient/pharmacy-orders", {
      method: "POST",
      token: seedIds.patientAliToken,
      body: {
        pharmacy_id: sharedActors.pharmacyId,
        fulfillment_mode: "home_delivery",
        delivery_address: "Board Bazar, Peshawar",
        items: [{ medicine_listing_id: raceMedId, quantity: 1 }],
      },
    });
    const assignRaceOrderId = pendingAssignOrder.data.order.id;

    const [assignRaceRes, cancelRaceRes] = await Promise.all([
      apiJson(baseUrl, `/api/pharmacy/orders/${assignRaceOrderId}`, {
        method: "PATCH",
        token: sharedActors.pharmacyToken,
        body: { rider_id: sharedActors.rider1Id },
      }),
      apiJson(baseUrl, `/api/patient/pharmacy-orders/${assignRaceOrderId}/cancel`, {
        method: "POST",
        token: seedIds.patientAliToken,
      }),
    ]);

    assert.notEqual(assignRaceRes.status, 500);
    assert.notEqual(cancelRaceRes.status, 500);
    assert.deepEqual([assignRaceRes.status, cancelRaceRes.status].sort((a, b) => a - b), [200, 409]);

    const ordAndAssign = await testPool.query(
      `SELECT o.status AS order_status, da.status AS assign_status
       FROM public.pharmacy_orders o
       LEFT JOIN public.delivery_assignments da
         ON da.assignment_type = 'pharmacy_delivery' AND da.reference_id = o.id
       WHERE o.id = $1`,
      [assignRaceOrderId]
    );
    const stateRow = ordAndAssign.rows[0];
    if (cancelRaceRes.status === 200) {
      assert.equal(assignRaceRes.status, 409);
      assert.equal(stateRow.order_status, "cancelled");
      assert.ok(stateRow.assign_status === null || stateRow.assign_status === "cancelled");
    } else {
      assert.equal(assignRaceRes.status, 200);
      assert.equal(cancelRaceRes.status, 409);
      assert.equal(stateRow.order_status, "rider_assigned");
      assert.equal(stateRow.assign_status, "pending_acceptance");
    }

    // 4. Concurrent laboratory report re-uploads keep single laboratory_reports row & one active medical record
    const [repA, repB] = await Promise.all([
      apiMultipart(baseUrl, `/api/laboratory/bookings/${sharedActors.labBookingId}/report`, {
        token: sharedActors.labToken,
        fields: { notes: "Concurrent PDF" },
        file: { filename: "concurrent-a.pdf", mimetype: "application/pdf", buffer: VALID_PDF_BYTES },
      }),
      apiMultipart(baseUrl, `/api/laboratory/bookings/${sharedActors.labBookingId}/report`, {
        token: sharedActors.labToken,
        fields: { notes: "Concurrent PNG" },
        file: { filename: "concurrent-b.png", mimetype: "image/png", buffer: VALID_PNG_BYTES },
      }),
    ]);
    assert.equal(repA.status, 201);
    assert.equal(repB.status, 201);

    const activeRepRows = await testPool.query(
      `SELECT lr.medical_record_id, mr.is_deleted
       FROM public.laboratory_reports lr
       INNER JOIN public.medical_records mr ON mr.id = lr.medical_record_id
       WHERE lr.booking_id = $1`,
      [sharedActors.labBookingId]
    );
    assert.equal(activeRepRows.rows.length, 1);
    assert.equal(activeRepRows.rows[0].is_deleted, false);

    const activeBookingRecordsCount = await testPool.query(
      `SELECT COUNT(*)::int AS active_count
       FROM public.medical_records mr
       INNER JOIN public.laboratory_bookings b ON b.id = $1
       WHERE mr.patient_id = b.patient_id
         AND mr.record_type = 'lab_report'
         AND mr.is_deleted = FALSE
         AND mr.title = ('Lab Report — ' || b.booking_reference)`,
      [sharedActors.labBookingId]
    );
    assert.equal(activeBookingRecordsCount.rows[0].active_count, 1);
  });
});
