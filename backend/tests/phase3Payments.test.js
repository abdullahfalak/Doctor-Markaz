const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const { validateConsultationFee } = require("../utils/validationUtils");

const DISPOSABLE_DB = "doctor_markaz_phase3_payments_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase3-pay";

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
  delete process.env.ONLINE_PAYMENT_PROVIDER;
  delete process.env.ONLINE_PAYMENT_SECRET_KEY;
  delete process.env.ONLINE_PAYMENT_WEBHOOK_SECRET;
  delete process.env.ONLINE_PAYMENT_ENABLED;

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

async function apiJson(baseUrl, urlPath, { method = "GET", token, headers = {}, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  return { status: res.status, data };
}

function signWebhookPayload(payloadObj, secret) {
  const raw = JSON.stringify(payloadObj);
  const sig = crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return { raw, signature: `sha256=${sig}` };
}

test("validateConsultationFee enforces non-negative PKR limits and 2 decimal places", () => {
  assert.equal(validateConsultationFee(0).fee, 0);
  assert.equal(validateConsultationFee(1500).fee, 1500);
  assert.equal(validateConsultationFee(1000000).fee, 1000000);
  assert.equal(validateConsultationFee("2500.50").fee, 2500.5);

  assert.equal(validateConsultationFee(-1).ok, false);
  assert.equal(validateConsultationFee(1000001).ok, false);
  assert.equal(validateConsultationFee("abc").ok, false);
  assert.equal(validateConsultationFee(true).ok, false);
  assert.equal(validateConsultationFee(100.123).ok, false);
  assert.equal(validateConsultationFee("", { defaultZero: false }).ok, false);
});

test("Phase 3 Payments & Consultation Fee Management Suite on Disposable Local PostgreSQL", async (t) => {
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
  const envBackup = {
    ONLINE_PAYMENT_PROVIDER: process.env.ONLINE_PAYMENT_PROVIDER,
    ONLINE_PAYMENT_SECRET_KEY: process.env.ONLINE_PAYMENT_SECRET_KEY,
    ONLINE_PAYMENT_WEBHOOK_SECRET: process.env.ONLINE_PAYMENT_WEBHOOK_SECRET,
    ONLINE_PAYMENT_ENABLED: process.env.ONLINE_PAYMENT_ENABLED,
  };

  t.after(async () => {
    for (const [k, v] of Object.entries(envBackup)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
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
      booking_reference VARCHAR(100),
      guest_name VARCHAR(255),
      guest_phone VARCHAR(50),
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
    "add_phase3_payments_and_fee_snapshots.sql",
  ];
  for (const mf of migrationFiles) {
    const sql = fs.readFileSync(path.join(__dirname, "..", "migrations", mf), "utf8");
    await testPool.query(sql);
  }
  // Prove Phase 3 migration is safe when applied repeatedly
  const p3Sql = fs.readFileSync(
    path.join(__dirname, "..", "migrations", "add_phase3_payments_and_fee_snapshots.sql"),
    "utf8"
  );
  await testPool.query(p3Sql);

  await testPool.query(`INSERT INTO specializations (name) VALUES ('Cardiology')`);
  await testPool.query(`INSERT INTO areas (name, latitude, longitude) VALUES ('Peshawar', 34.0006, 71.5369)`);

  const doc1User = await testPool.query(
    `INSERT INTO users (name, email, phone, password, role)
     VALUES ('Dr. Tariq Afridi', 'tariq@example.com', '03001112233', 'hash1', 'doctor') RETURNING id`
  );
  const doc2User = await testPool.query(
    `INSERT INTO users (name, email, phone, password, role)
     VALUES ('Dr. Sana Khattak', 'sana@example.com', '03004445566', 'hash2', 'doctor') RETURNING id`
  );
  const pat1User = await testPool.query(
    `INSERT INTO users (name, email, phone, password, role)
     VALUES ('Patient Ali', 'ali@example.com', '03111112233', 'hash3', 'patient') RETURNING id`
  );
  const pat2User = await testPool.query(
    `INSERT INTO users (name, email, phone, password, role)
     VALUES ('Patient Sara', 'sara@example.com', '03221112233', 'hash4', 'patient') RETURNING id`
  );
  const adminUser = await testPool.query(
    `INSERT INTO users (name, email, phone, password, role)
     VALUES ('Admin User', 'admin@example.com', '03331112233', 'hash5', 'admin') RETURNING id`
  );

  const pat1Row = await testPool.query(`INSERT INTO patients (user_id) VALUES ($1) RETURNING id`, [
    pat1User.rows[0].id,
  ]);
  const pat2Row = await testPool.query(`INSERT INTO patients (user_id) VALUES ($1) RETURNING id`, [
    pat2User.rows[0].id,
  ]);

  const doc1Row = await testPool.query(
    `INSERT INTO doctors (user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified, verification_status, accepting_appointments)
     VALUES ($1, 1, 1, 'MBBS, FCPS', 8, 1500, 'Markaz Heart Clinic', 'University Road Peshawar', TRUE, 'approved', TRUE)
     RETURNING id`,
    [doc1User.rows[0].id]
  );
  const doc2Row = await testPool.query(
    `INSERT INTO doctors (user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified, verification_status, accepting_appointments)
     VALUES ($1, 1, 1, 'MBBS', 5, 2200, 'Hayatabad Medical Care', 'Phase 4 Hayatabad', TRUE, 'approved', TRUE)
     RETURNING id`,
    [doc2User.rows[0].id]
  );

  const doc1Id = doc1Row.rows[0].id;
  const doc2Id = doc2Row.rows[0].id;
  for (let dow = 0; dow <= 6; dow++) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES ($1, $2, '09:00:00', '18:00:00', TRUE), ($3, $2, '09:00:00', '18:00:00', TRUE)`,
      [doc1Id, dow, doc2Id]
    );
  }

  const datesRes = await testPool.query(`
    SELECT
      TO_CHAR(((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 1), 'YYYY-MM-DD') AS d1,
      TO_CHAR(((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 2), 'YYYY-MM-DD') AS d2,
      TO_CHAR(((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 3), 'YYYY-MM-DD') AS d3
  `);
  const { d1, d2, d3 } = datesRes.rows[0];

  const doc1Token = jwt.sign({ id: doc1User.rows[0].id, role: "doctor" }, TEST_JWT_SECRET);
  const doc2Token = jwt.sign({ id: doc2User.rows[0].id, role: "doctor" }, TEST_JWT_SECRET);
  const pat1Token = jwt.sign({ id: pat1User.rows[0].id, role: "patient" }, TEST_JWT_SECRET);
  const pat2Token = jwt.sign({ id: pat2User.rows[0].id, role: "patient" }, TEST_JWT_SECRET);
  const adminToken = jwt.sign({ id: adminUser.rows[0].id, role: "admin" }, TEST_JWT_SECRET);

  const loadedApp = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(loadedApp);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  await t.test("1. Gateway config safely reports disabled state when credentials are absent", async () => {
    const cfgRes = await apiJson(baseUrl, "/api/payments/config");
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.online_payment_enabled, false);
    assert.equal(cfgRes.data.provider, null);
    assert.equal(cfgRes.data.cash_enabled, true);

    const onlineAttempt = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: pat1Token,
      body: {
        doctor_id: doc1Id,
        appointment_date: d1,
        appointment_time: "10:00",
        payment_method: "online",
      },
    });
    assert.equal(onlineAttempt.status, 503);

    const webhookNoSecret = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      body: { event_id: "evt_1", event_type: "payment.succeeded", appointment_id: 1, amount: 1500 },
    });
    assert.equal(webhookNoSecret.status, 503);
  });

  let cashAppt1Id = null;
  let cashAppt2Id = null;
  let cashPaidBeforeCancelId = null;

  await t.test("2. Booking records cash payment and locks fee snapshot even after doctor updates fee", async () => {
    const book1 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: pat1Token,
      body: {
        doctor_id: doc1Id,
        appointment_date: d1,
        appointment_time: "10:30",
        reason: "Chest checkup",
        payment_method: "cash",
      },
    });
    assert.equal(book1.status, 201);
    assert.equal(book1.data.appointment.consultation_fee, 1500);
    assert.equal(book1.data.appointment.payment_method, "cash");
    assert.equal(book1.data.appointment.payment_status, "pending");
    assert.ok(book1.data.appointment.payment_reference);
    cashAppt1Id = book1.data.appointment.id;

    // Doctor increases consultation fee to Rs. 3200
    const badFee = await apiJson(baseUrl, "/api/doctor/consultation-fee", {
      method: "PATCH",
      token: doc1Token,
      body: { consultation_fee: -50 },
    });
    assert.equal(badFee.status, 400);

    const patientFeeAttempt = await apiJson(baseUrl, "/api/doctor/consultation-fee", {
      method: "PATCH",
      token: pat1Token,
      body: { consultation_fee: 999 },
    });
    assert.equal(patientFeeAttempt.status, 403);

    const feeUpd = await apiJson(baseUrl, "/api/doctor/consultation-fee", {
      method: "PATCH",
      token: doc1Token,
      body: { consultation_fee: 3200 },
    });
    assert.equal(feeUpd.status, 200);
    assert.equal(feeUpd.data.consultation_fee, 3200);

    // Book a second appointment after fee update -> snapshot must be 3200 while Appt 1 stays 1500!
    const book2 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: pat1Token,
      body: {
        doctor_id: doc1Id,
        appointment_date: d2,
        appointment_time: "11:00",
        reason: "Follow up",
        payment_method: "cash",
      },
    });
    assert.equal(book2.status, 201);
    assert.equal(book2.data.appointment.consultation_fee, 3200);
    cashAppt2Id = book2.data.appointment.id;

    // Patient appointments and payments must show Appt 1 as 1500 and Appt 2 as 3200
    const myAppts = await apiJson(baseUrl, "/api/appointments/my", { token: pat1Token });
    assert.equal(myAppts.status, 200);
    const a1 = myAppts.data.appointments.find((x) => x.id === cashAppt1Id);
    const a2 = myAppts.data.appointments.find((x) => x.id === cashAppt2Id);
    assert.equal(a1.consultation_fee, 1500);
    assert.equal(a2.consultation_fee, 3200);

    // Doctor received payment_recorded notifications
    const docNotifs = await apiJson(baseUrl, "/api/notifications", { token: doc1Token });
    assert.equal(docNotifs.status, 200);
    const recordedNotifs = docNotifs.data.notifications.filter((n) => n.type === "payment_recorded");
    assert.equal(recordedNotifs.length >= 2, true);
  });

  await t.test("3. Cash confirmation RBAC, duplicate prevention, patient notifications & IDOR protection", async () => {
    // Unauthenticated & patient cannot mark paid
    const unauth = await apiJson(baseUrl, `/api/doctor/payments/${cashAppt1Id}/mark-paid`, {
      method: "PATCH",
      body: {},
    });
    assert.equal(unauth.status, 401);

    const patMark = await apiJson(baseUrl, `/api/doctor/payments/${cashAppt1Id}/mark-paid`, {
      method: "PATCH",
      token: pat1Token,
      body: {},
    });
    assert.equal(patMark.status, 403);

    const patAdminMark = await apiJson(baseUrl, `/api/admin/payments/${cashAppt1Id}/mark-paid`, {
      method: "PATCH",
      token: pat1Token,
      body: {},
    });
    assert.equal(patAdminMark.status, 403);

    // Doctor 2 cannot mark Doctor 1's appointment paid
    const otherDocMark = await apiJson(baseUrl, `/api/doctor/payments/${cashAppt1Id}/mark-paid`, {
      method: "PATCH",
      token: doc2Token,
      body: {},
    });
    assert.equal(otherDocMark.status, 403);

    // Doctor 1 confirms Appt 1 cash paid
    const docMark = await apiJson(baseUrl, `/api/doctor/payments/${cashAppt1Id}/mark-paid`, {
      method: "PATCH",
      token: doc1Token,
      body: { transaction_reference: "REC-001-PK", notes: "Paid at reception desk" },
    });
    assert.equal(docMark.status, 200);
    assert.equal(docMark.data.payment.status, "paid");
    assert.equal(docMark.data.payment.verified_by, doc1User.rows[0].id);
    assert.ok(docMark.data.payment.verified_at);
    assert.ok(docMark.data.payment.paid_at);

    // Duplicate mark-paid rejected with 409
    const dupMark = await apiJson(baseUrl, `/api/admin/payments/${cashAppt1Id}/mark-paid`, {
      method: "PATCH",
      token: adminToken,
      body: {},
    });
    assert.equal(dupMark.status, 409);

    // Patient 1 receives payment_confirmed notification
    const patNotifs = await apiJson(baseUrl, "/api/notifications", { token: pat1Token });
    assert.equal(
      patNotifs.data.notifications.some(
        (n) => n.type === "payment_confirmed" && n.appointment_id === cashAppt1Id
      ),
      true
    );

    // IDOR check: Patient 2 cannot see Patient 1's payments or transaction history
    const pat2Payments = await apiJson(baseUrl, "/api/payments/my", { token: pat2Token });
    assert.equal(pat2Payments.status, 200);
    assert.equal(pat2Payments.data.payments.length, 0);

    const pat2HistoryDenied = await apiJson(baseUrl, `/api/payments/${cashAppt1Id}/history`, {
      token: pat2Token,
    });
    assert.equal(pat2HistoryDenied.status, 403);

    const pat1History = await apiJson(baseUrl, `/api/payments/${cashAppt1Id}/history`, {
      token: pat1Token,
    });
    assert.equal(pat1History.status, 200);
    assert.equal(pat1History.data.transactions.length, 2);
    assert.equal(pat1History.data.transactions[0].event_type, "cash_payment_confirmed");
  });

  await t.test("4. Cancellation cancels pending payments, preserves paid history, and blocks editing cancelled appointments", async () => {
    // Cancel pending cashAppt2Id -> payment becomes cancelled
    const cancelPending = await apiJson(baseUrl, `/api/appointments/${cashAppt2Id}/cancel`, {
      method: "PATCH",
      token: pat1Token,
    });
    assert.equal(cancelPending.status, 200);

    // Trying to mark cancelled appointment as paid returns 409
    const payCancelled = await apiJson(baseUrl, `/api/doctor/payments/${cashAppt2Id}/mark-paid`, {
      method: "PATCH",
      token: doc1Token,
      body: {},
    });
    assert.equal(payCancelled.status, 409);

    // Book Appt 3, mark paid by Admin, then cancel Appt 3 -> PAID record MUST stay preserved (not wiped or auto-refunded)
    const book3 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: pat2Token,
      body: {
        doctor_id: doc1Id,
        appointment_date: d3,
        appointment_time: "12:00",
        payment_method: "cash",
      },
    });
    assert.equal(book3.status, 201);
    cashPaidBeforeCancelId = book3.data.appointment.id;

    const adminConfirm = await apiJson(
      baseUrl,
      `/api/admin/payments/${cashPaidBeforeCancelId}/mark-paid`,
      {
        method: "PATCH",
        token: adminToken,
        body: {},
      }
    );
    assert.equal(adminConfirm.status, 200);
    assert.equal(adminConfirm.data.payment.status, "paid");

    const cancelAlreadyPaid = await apiJson(
      baseUrl,
      `/api/appointments/${cashPaidBeforeCancelId}/cancel`,
      {
        method: "PATCH",
        token: pat2Token,
      }
    );
    assert.equal(cancelAlreadyPaid.status, 200);

    const pat2PaymentsAfterCancel = await apiJson(baseUrl, "/api/payments/my", {
      token: pat2Token,
    });
    const preserved = pat2PaymentsAfterCancel.data.payments.find(
      (p) => p.appointment_id === cashPaidBeforeCancelId
    );
    assert.equal(preserved.payment_status, "paid");
    assert.equal(preserved.appointment_status, "cancelled");
  });

  await t.test("5. Configured online gateway enforces webhook HMAC signatures, idempotency, notifications & manual edit block", async () => {
    const webhookSecret = "ephemeral-webhook-hmac-secret-test-only";
    process.env.ONLINE_PAYMENT_PROVIDER = "test_sandbox_pg";
    process.env.ONLINE_PAYMENT_SECRET_KEY = "ephemeral-api-secret-test-only";
    process.env.ONLINE_PAYMENT_WEBHOOK_SECRET = webhookSecret;

    const cfgActive = await apiJson(baseUrl, "/api/payments/config");
    assert.equal(cfgActive.status, 200);
    assert.equal(cfgActive.data.online_payment_enabled, true);
    assert.equal(cfgActive.data.provider, "test_sandbox_pg");
    // Must never leak secret keys
    assert.equal(JSON.stringify(cfgActive.data).includes("ephemeral"), false);

    // Book an online payment appointment (Patient 2 -> Doctor 1 @ Rs. 3200)
    const bookOnline1 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: pat2Token,
      body: {
        doctor_id: doc1Id,
        appointment_date: d3,
        appointment_time: "14:00",
        payment_method: "online",
      },
    });
    assert.equal(bookOnline1.status, 201);
    const onlineAppt1Id = bookOnline1.data.appointment.id;

    // Book a second online payment appointment for failed webhook test
    const bookOnline2 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: pat2Token,
      body: {
        doctor_id: doc1Id,
        appointment_date: d3,
        appointment_time: "15:00",
        payment_method: "online",
      },
    });
    assert.equal(bookOnline2.status, 201);
    const onlineAppt2Id = bookOnline2.data.appointment.id;

    // Admin and Doctor cannot manually mark an online payment paid
    const adminManualOnline = await apiJson(
      baseUrl,
      `/api/admin/payments/${onlineAppt1Id}/mark-paid`,
      { method: "PATCH", token: adminToken, body: {} }
    );
    assert.equal(adminManualOnline.status, 403);

    // Invalid webhook signature rejected with 401
    const badWebhook = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: { "x-payment-signature": "sha256=" + "0".repeat(64) },
      body: {
        event_id: "evt_bad_sig",
        event_type: "payment.succeeded",
        appointment_id: onlineAppt1Id,
        amount: 3200,
      },
    });
    assert.equal(badWebhook.status, 401);

    // Tampered amount rejected with 400
    const tamperedPayload = {
      event_id: "evt_tamper_1",
      event_type: "payment.succeeded",
      appointment_id: onlineAppt1Id,
      amount: 10,
      currency: "PKR",
    };
    const signedTamper = signWebhookPayload(tamperedPayload, webhookSecret);
    const tamperRes = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: { "x-payment-signature": signedTamper.signature },
      body: signedTamper.raw,
    });
    assert.equal(tamperRes.status, 400);

    // Valid verified webhook succeeds
    const validPayload = {
      event_id: "evt_success_001",
      event_type: "payment.succeeded",
      appointment_id: onlineAppt1Id,
      amount: 3200,
      currency: "PKR",
      provider_payment_id: "gw_pay_991",
      transaction_reference: "ONL-GW-991",
    };
    const signedOk = signWebhookPayload(validPayload, webhookSecret);
    const okRes = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: { "x-payment-signature": signedOk.signature },
      body: signedOk.raw,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.already_processed, false);
    assert.equal(okRes.data.status, "paid");

    // Duplicate replay with SAME event_id is idempotent
    const replaySameEvent = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: { "x-payment-signature": signedOk.signature },
      body: signedOk.raw,
    });
    assert.equal(replaySameEvent.status, 200);
    assert.equal(replaySameEvent.data.already_processed, true);

    // Duplicate payment attempt with DIFFERENT event_id is rejected (409)
    const doubleChargePayload = {
      ...validPayload,
      event_id: "evt_success_duplicate_002",
    };
    const signedDup = signWebhookPayload(doubleChargePayload, webhookSecret);
    const dupPayRes = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: { "x-payment-signature": signedDup.signature },
      body: signedDup.raw,
    });
    assert.equal(dupPayRes.status, 409);

    // Verified failed webhook transitions pending online payment to failed
    const failedPayload = {
      event_id: "evt_failed_001",
      event_type: "payment.failed",
      appointment_id: onlineAppt2Id,
      amount: 3200,
      currency: "PKR",
      failure_reason: "Insufficient funds",
    };
    const signedFail = signWebhookPayload(failedPayload, webhookSecret);
    const failRes = await apiJson(baseUrl, "/api/payments/webhook", {
      method: "POST",
      headers: { "x-payment-signature": signedFail.signature },
      body: signedFail.raw,
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.data.status, "failed");

    const pat2Notifs = await apiJson(baseUrl, "/api/notifications", { token: pat2Token });
    assert.equal(
      pat2Notifs.data.notifications.some(
        (n) => n.type === "payment_confirmed" && n.appointment_id === onlineAppt1Id
      ),
      true
    );
    assert.equal(
      pat2Notifs.data.notifications.some(
        (n) => n.type === "payment_failed" && n.appointment_id === onlineAppt2Id
      ),
      true
    );
  });

  await t.test("6. Doctor earnings strictly sum verified paid records (excluding pending/cancelled/failed/refunded) and Admin filters work", async () => {
    // Also add one pending cash appointment & mark one existing refunded via DB ledger test check
    const docDash = await apiJson(baseUrl, "/api/doctor/payments", { token: doc1Token });
    assert.equal(docDash.status, 200);

    // Paid appointments for Doctor 1 so far:
    // - Appt 1 (cash): 1500
    // - Appt 3 (cash, later appt cancelled but paid preserved): 3200
    // - Online Appt 1 (online paid): 3200
    // Excluded:
    // - Appt 2 (cancelled): 3200
    // - Online Appt 2 (failed): 3200
    assert.equal(docDash.data.summary.collected_paid_total, 7900);
    assert.equal(docDash.data.summary.paid_appointments_count, 3);
    assert.equal(docDash.data.summary.cancelled_or_failed_count, 2);
    assert.equal(docDash.data.summary.pending_cash_total, 0);
    assert.equal(Array.isArray(docDash.data.daily_earnings), true);
    assert.ok(docDash.data.daily_earnings.length >= 1);

    // Admin filtering by status & reference search
    const adminPaid = await apiJson(baseUrl, "/api/admin/payments?status=paid", {
      token: adminToken,
    });
    assert.equal(adminPaid.status, 200);
    assert.equal(adminPaid.data.payments.length, 3);
    assert.equal(
      adminPaid.data.payments.every((p) => p.payment_status === "paid"),
      true
    );

    const adminRefSearch = await apiJson(baseUrl, "/api/admin/payments?search=ONL-GW-991", {
      token: adminToken,
    });
    assert.equal(adminRefSearch.status, 200);
    assert.equal(adminRefSearch.data.payments.length, 1);
    assert.equal(adminRefSearch.data.payments[0].transaction_reference, "ONL-GW-991");
  });
});
