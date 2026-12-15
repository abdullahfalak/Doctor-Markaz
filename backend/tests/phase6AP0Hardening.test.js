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

const DISPOSABLE_DB = "doctor_markaz_phase6a_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase6a";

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

  if (!["127.0.0.1", "localhost"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function clearBackendRequireCache() {
  const backendRoot = path.join(__dirname, "..");
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(backendRoot)) {
      delete require.cache[key];
    }
  }
}

function loadAppAgainstDisposablePool(disposablePool, envOverrides = {}) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET =
    envOverrides.JWT_SECRET !== undefined ? envOverrides.JWT_SECRET : TEST_JWT_SECRET;
  if (envOverrides.NODE_ENV === undefined) {
    process.env.NODE_ENV = "test";
  } else if (envOverrides.NODE_ENV === null) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = envOverrides.NODE_ENV;
  }
  if (envOverrides.VERCEL !== undefined) {
    if (envOverrides.VERCEL === null) delete process.env.VERCEL;
    else process.env.VERCEL = envOverrides.VERCEL;
  }
  if (envOverrides.VERCEL_ENV !== undefined) {
    if (envOverrides.VERCEL_ENV === null) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = envOverrides.VERCEL_ENV;
  }
  process.env.VIDEO_CONSULTATION_ENABLED = "true";
  if (envOverrides.ALLOWED_ORIGINS !== undefined) {
    process.env.ALLOWED_ORIGINS = envOverrides.ALLOWED_ORIGINS;
  }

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

test("Phase 6A P0 Hardening Suite on Disposable Local PostgreSQL", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();

  let testPool;
  let server;
  let ioServer;

  t.after(async () => {
    if (ioServer) {
      await new Promise((resolve) => ioServer.close(resolve)).catch(() => {});
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve)).catch(() => {});
    }
    if (testPool) await testPool.end().catch(() => {});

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

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 6 });

  const pwHash = await bcrypt.hash("Pass12345!", 10);

  await testPool.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      migration_name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
      execution_summary JSONB
    );
    CREATE TABLE specializations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL
    );
    CREATE TABLE areas (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      latitude NUMERIC(9,6),
      longitude NUMERIC(9,6),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE,
      phone VARCHAR(50) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'patient',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE patients (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date_of_birth DATE,
      gender VARCHAR(50),
      address TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
      is_available BOOLEAN DEFAULT TRUE
    );
    CREATE TABLE appointments (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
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
    CREATE TABLE reviews (
      id SERIAL PRIMARY KEY,
      patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      appointment_id INTEGER UNIQUE NOT NULL REFERENCES appointments(id) ON DELETE RESTRICT,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE doctor_daily_queues (
      id SERIAL PRIMARY KEY,
      doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
      queue_date DATE NOT NULL,
      is_clinic_open BOOLEAN DEFAULT FALSE,
      current_serving_token VARCHAR(50),
      current_appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
      started_at TIMESTAMP,
      ended_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (doctor_id, queue_date)
    );
    CREATE TABLE notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      is_read BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE doctor_payment_methods (
      id BIGSERIAL PRIMARY KEY,
      doctor_id INT NOT NULL REFERENCES public.doctors(id) ON DELETE RESTRICT,
      method VARCHAR(32) NOT NULL,
      account_title VARCHAR(150),
      account_number VARCHAR(100),
      iban VARCHAR(64),
      bank_name VARCHAR(120),
      instructions TEXT,
      is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (doctor_id, method)
    );
  `);

  const readSql = (name) => fs.readFileSync(path.join(__dirname, "..", "migrations", name), "utf8");
  await testPool.query(readSql("add_video_consultation_columns.sql"));
  await testPool.query(readSql("add_notification_system_columns.sql"));
  await testPool.query(readSql("add_doctor_verification_workflow.sql"));
  await testPool.query(readSql("add_live_availability_queue_controls.sql"));
  await testPool.query(readSql("add_phase3_payments_and_fee_snapshots.sql"));
  await testPool.query(readSql("add_phase4_verification_trust_enhancements.sql"));
  await testPool.query(readSql("add_phase5_webrtc_consultation_lifecycle.sql"));

  await testPool.query(`
    INSERT INTO areas (id, name) VALUES (1, 'Hayatabad');
    INSERT INTO specializations (id, name) VALUES (1, 'General Physician');
    INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Platform Admin', 'admin@markaz.pk', '03000000001', '${pwHash}', 'admin'),
      (2, 'Dr. Approved One', 'doc1@markaz.pk', '03000000002', '${pwHash}', 'doctor'),
      (3, 'Dr. Unused Methods', 'doc2@markaz.pk', '03000000003', '${pwHash}', 'doctor'),
      (4, 'Dr. Financial Ref', 'doc3@markaz.pk', '03000000004', '${pwHash}', 'doctor'),
      (5, 'Patient One', 'pat1@markaz.pk', '03000000005', '${pwHash}', 'patient');
    INSERT INTO patients (id, user_id) VALUES (1, 5);
    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, is_verified, verification_status, pmdc_number)
    VALUES
      (1, 2, 1, 1, 'MBBS', 8, 1500, 'Clinic One', TRUE, 'approved', 'PMDC-60001-P'),
      (2, 3, 1, 1, 'MBBS', 3, 1000, 'Clinic Unused', FALSE, 'pending', 'PMDC-60002-P'),
      (3, 4, 1, 1, 'MBBS', 5, 1200, 'Clinic Fin', TRUE, 'approved', 'PMDC-60003-P');
    SELECT setval('users_id_seq', 20);
    SELECT setval('patients_id_seq', 20);
    SELECT setval('doctors_id_seq', 20);
    SELECT setval('appointments_id_seq', 20);
  `);

  // Unused payment method on Doctor 2 (under ON DELETE RESTRICT FK!)
  await testPool.query(
    `INSERT INTO doctor_payment_methods (doctor_id, method, account_title, account_number, is_enabled)
     VALUES (2, 'easypaisa', 'Dr Unused', '03000000003', TRUE)`
  );

  // Doctor 3 verified a payment record (financial history FK verified_by = 4, and doctor_payment_method_id -> doc 3)
  const dpm3 = await testPool.query(
    `INSERT INTO doctor_payment_methods (id, doctor_id, method, account_title, account_number, is_enabled)
     VALUES (50, 3, 'jazzcash', 'Dr Fin', '03000000004', TRUE)
     RETURNING id`
  );
  await testPool.query(
    `INSERT INTO appointments (id, patient_id, doctor_id, appointment_date, appointment_time, status, consultation_fee)
     VALUES (88, 1, 1, '2026-12-20', '10:00:00', 'completed', 1500)`
  );
  await testPool.query(
    `INSERT INTO appointment_payments (appointment_id, doctor_payment_method_id, payment_method, amount, status, verified_by)
     VALUES (88, $1, 'jazzcash', 1500, 'paid', 4)`,
    [dpm3.rows[0].id]
  );

  const app = loadAppAgainstDisposablePool(testPool);
  const { attachVideoSignaling } = require("../services/signalingService");
  server = http.createServer(app);
  ioServer = attachVideoSignaling(server, {
    jwtSecret: TEST_JWT_SECRET,
    isOriginAllowed: app.isOriginAllowed,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  await t.test("1. Doctor deletion handles doctor_payment_methods FK safely and protects financial history (409 vs 200)", async () => {
    const adminLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000001", password: "Pass12345!" },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;

    // Doctor 2 has 0 appointments/reviews and 1 unused doctor_payment_methods row under ON DELETE RESTRICT -> deletes cleanly (200)
    const delUnusedDoc = await apiJson(baseUrl, "/api/admin/doctors/2", {
      method: "DELETE",
      token: adminToken,
    });
    assert.equal(delUnusedDoc.status, 200);
    assert.equal(delUnusedDoc.data.deleted_doctor_id, 2);

    // Doctor 3 has 0 appointments/reviews on doctor_id=3, BUT has appointment_payments referencing its payment method & verified_by=4 -> 409 Conflict!
    const delFinancialDoc = await apiJson(baseUrl, "/api/admin/doctors/3", {
      method: "DELETE",
      token: adminToken,
    });
    assert.equal(delFinancialDoc.status, 409);
    assert.match(delFinancialDoc.data.message, /payment|financial/i);

    const remainingPay = await testPool.query(`SELECT status FROM appointment_payments WHERE appointment_id = 88`);
    assert.equal(remainingPay.rows[0].status, "paid");
  });

  await t.test("2. JWT revocation on password change & suspension invalidates REST and Socket.IO sessions immediately", async () => {
    // Patient logs in -> gets token1
    const patLogin1 = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000005", password: "Pass12345!" },
    });
    assert.equal(patLogin1.status, 200);
    const patToken1 = patLogin1.data.token;

    assert.equal((await apiJson(baseUrl, "/api/patient/profile", { token: patToken1 })).status, 200);

    // Patient changes password -> patToken1 is immediately revoked
    const pwChange = await apiJson(baseUrl, "/api/patient/password", {
      method: "PATCH",
      token: patToken1,
      body: { current_password: "Pass12345!", new_password: "NewPass9876!" },
    });
    assert.equal(pwChange.status, 200);
    assert.equal(pwChange.data.session_revoked, true);

    const revokedProfileRes = await apiJson(baseUrl, "/api/patient/profile", { token: patToken1 });
    assert.equal(revokedProfileRes.status, 401);
    assert.match(revokedProfileRes.data.message, /revoked|sign in/i);

    // New login works with updated password
    const patLogin2 = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000005", password: "NewPass9876!" },
    });
    assert.equal(patLogin2.status, 200);
    assert.equal((await apiJson(baseUrl, "/api/patient/profile", { token: patLogin2.data.token })).status, 200);

    // Doctor 1 logs in -> gets docToken1
    const docLogin1 = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000002", password: "Pass12345!" },
    });
    assert.equal(docLogin1.status, 200);
    const docToken1 = docLogin1.data.token;

    // Admin logs in and suspends Doctor 1
    const adminLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000001", password: "Pass12345!" },
    });
    const adminToken = adminLogin.data.token;

    const suspendRes = await apiJson(baseUrl, "/api/admin/doctors/1/deactivate", {
      method: "PATCH",
      token: adminToken,
    });
    assert.equal(suspendRes.status, 200);

    // Existing docToken1 immediately blocked on REST routes (403)
    const docProfileBlocked = await apiJson(baseUrl, "/api/doctor/profile", { token: docToken1 });
    assert.equal(docProfileBlocked.status, 403);
    assert.match(docProfileBlocked.data.message, /suspended/i);

    // Suspended doctor login also rejected (403)
    const suspendedLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000002", password: "Pass12345!" },
    });
    assert.equal(suspendedLogin.status, 403);
    assert.match(suspendedLogin.data.message, /suspended/i);

    // Existing docToken1 blocked on Socket.IO /video-signaling handshake
    const { io } = require("../../frontend/node_modules/socket.io-client");
    const socketErr = await new Promise((resolve) => {
      const sock = io(`${baseUrl}/video-signaling`, {
        auth: { token: docToken1 },
        transports: ["websocket"],
      });
      sock.on("connect_error", (err) => {
        sock.close();
        resolve(err.message);
      });
      sock.on("connect", () => {
        sock.close();
        resolve(null);
      });
    });
    assert.match(String(socketErr || ""), /suspended/i);

    // Re-verify doctor 1 cleanly for remaining checks
    await apiJson(baseUrl, "/api/admin/doctors/1/verify", {
      method: "PATCH",
      token: adminToken,
    });
  });

  await t.test("3. Pilot admin-assisted password reset sets temp password without leaking secrets and revokes prior sessions", async () => {
    const patLoginBefore = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000005", password: "NewPass9876!" },
    });
    assert.equal(patLoginBefore.status, 200);
    const oldPatientToken = patLoginBefore.data.token;

    const adminLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000001", password: "Pass12345!" },
    });
    const adminToken = adminLogin.data.token;

    // Non-admin blocked (403)
    assert.equal(
      (
        await apiJson(baseUrl, "/api/admin/users/5/reset-password", {
          method: "POST",
          token: oldPatientToken,
          body: { new_password: "TempPilotPassword1!" },
        })
      ).status,
      403
    );

    // Admin cannot reset another admin account via pilot reset endpoint (403)
    assert.equal(
      (
        await apiJson(baseUrl, "/api/admin/users/1/reset-password", {
          method: "POST",
          token: adminToken,
          body: { new_password: "TempPilotPassword1!" },
        })
      ).status,
      403
    );

    // Short password rejected (400)
    assert.equal(
      (
        await apiJson(baseUrl, "/api/admin/users/5/reset-password", {
          method: "POST",
          token: adminToken,
          body: { new_password: "short" },
        })
      ).status,
      400
    );

    // Valid reset on Patient (userId=5)
    const tempSecret = "PilotTempPass2026!";
    const resetRes = await apiJson(baseUrl, "/api/admin/users/5/reset-password", {
      method: "POST",
      token: adminToken,
      body: { new_password: tempSecret },
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.data.user.id, 5);
    assert.equal(JSON.stringify(resetRes.data).includes(tempSecret), false);

    // Previous session immediately invalidated (401)
    assert.equal((await apiJson(baseUrl, "/api/patient/profile", { token: oldPatientToken })).status, 401);

    // Patient can sign in with new temporary password
    const patLoginAfter = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000005", password: tempSecret },
    });
    assert.equal(patLoginAfter.status, 200);
  });

  await t.test("4. Strict auth rate limiting applies to patient and doctor password-change endpoints", async () => {
    const docToken = jwt.sign({ id: 2, role: "doctor" }, TEST_JWT_SECRET);
    const patToken = jwt.sign({ id: 5, role: "patient" }, TEST_JWT_SECRET);

    // Doctor password change exposes authLimiter (limit = 20)
    const docFirst = await apiJson(baseUrl, "/api/doctor/password", {
      method: "PATCH",
      token: docToken,
      body: { current_password: "wrong", new_password: "NewPassword123!" },
    });
    assert.equal(docFirst.status, 400);
    assert.equal(docFirst.headers.get("ratelimit-limit"), "20");

    // Exhaust patient password-change limiter (limit = 20 per window)
    let got429 = false;
    for (let i = 0; i < 22; i++) {
      const res = await apiJson(baseUrl, "/api/patient/password", {
        method: "PATCH",
        token: patToken,
        body: { current_password: "wrong", new_password: "NewPassword123!" },
      });
      if (res.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  });

  await t.test("5. Hardened CORS & JWT startup validation enforce production security strictly", async () => {
    const prevAllowedOrigins = process.env.ALLOWED_ORIGINS;
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevJwtSecret = process.env.JWT_SECRET;

    try {
      // A. Startup fails clearly for missing or placeholder JWT_SECRET across deployed markers
      for (const deployedEnv of [
        { NODE_ENV: "production", VERCEL: null, VERCEL_ENV: null },
        { NODE_ENV: null, VERCEL: "1", VERCEL_ENV: null },
        { NODE_ENV: "test", VERCEL: null, VERCEL_ENV: "preview" },
        { NODE_ENV: "staging", VERCEL: null, VERCEL_ENV: null },
      ]) {
        assert.throws(
          () =>
            loadAppAgainstDisposablePool(testPool, {
              ...deployedEnv,
              JWT_SECRET: "",
              ALLOWED_ORIGINS: "https://doctor-markaz-cz73.vercel.app",
            }),
          /JWT_SECRET environment variable is required in production/i
        );

        assert.throws(
          () =>
            loadAppAgainstDisposablePool(testPool, {
              ...deployedEnv,
              JWT_SECRET: "your_jwt_secret_here",
              ALLOWED_ORIGINS: "https://doctor-markaz-cz73.vercel.app",
            }),
          /placeholder or weak default/i
        );
      }

      // B. Production & Vercel CORS ignore wildcard/invalid entries and enforce preflight + GET checks
      const prodApp = loadAppAgainstDisposablePool(testPool, {
        NODE_ENV: "production",
        VERCEL: null,
        VERCEL_ENV: null,
        JWT_SECRET: TEST_JWT_SECRET,
        ALLOWED_ORIGINS:
          "https://doctor-markaz-cz73.vercel.app/, *, javascript:alert(1), https://clinic-portal.example.pk",
      });
      const prodServer = http.createServer(prodApp);
      await new Promise((resolve) => prodServer.listen(0, "127.0.0.1", resolve));
      const prodUrl = `http://127.0.0.1:${prodServer.address().port}`;

      try {
        // Localhost defaults are NOT allowed in production
        const localhost3000Res = await fetch(`${prodUrl}/`, {
          headers: { Origin: "http://localhost:3000" },
        });
        assert.equal(localhost3000Res.headers.get("access-control-allow-origin"), null);
        assert.equal(localhost3000Res.headers.get("access-control-allow-credentials"), null);
        assert.equal(prodApp.isOriginAllowed("http://localhost:3001"), false);
        assert.equal(prodApp.isOriginAllowed("*"), false);
        assert.equal(prodApp.isOriginAllowed("null"), false);
        assert.equal(prodApp.isOriginAllowed("not-a-valid-origin"), false);
        assert.equal(prodApp.isOriginAllowed("https://doctor-markaz-cz73.vercel.app/admin"), false);

        // Unconfigured Vercel preview subdomains MUST NOT receive ACAO or ACAC
        const rogueOriginRes = await fetch(`${prodUrl}/`, {
          headers: { Origin: "https://doctor-markaz-attacker-preview.vercel.app" },
        });
        assert.equal(rogueOriginRes.headers.get("access-control-allow-origin"), null);
        assert.equal(rogueOriginRes.headers.get("access-control-allow-credentials"), null);

        // Origin: null must be rejected without ACAO/ACAC
        const nullOriginRes = await fetch(`${prodUrl}/`, {
          headers: { Origin: "null" },
        });
        assert.equal(nullOriginRes.headers.get("access-control-allow-origin"), null);
        assert.equal(nullOriginRes.headers.get("access-control-allow-credentials"), null);

        // Missing Origin (curl/cron/server-to-server) continues working safely without wildcard ACAO
        const noOriginRes = await fetch(`${prodUrl}/`);
        assert.equal(noOriginRes.status, 200);
        assert.equal(noOriginRes.headers.get("access-control-allow-origin"), null);

        // Disallowed OPTIONS preflight receives NO ACAO/ACAC headers
        const roguePreflight = await fetch(`${prodUrl}/api/doctors`, {
          method: "OPTIONS",
          headers: {
            Origin: "https://doctor-markaz-attacker-preview.vercel.app",
            "Access-Control-Request-Method": "GET",
          },
        });
        assert.equal(roguePreflight.headers.get("access-control-allow-origin"), null);
        assert.equal(roguePreflight.headers.get("access-control-allow-credentials"), null);

        const localhostPreflight = await fetch(`${prodUrl}/api/doctors`, {
          method: "OPTIONS",
          headers: {
            Origin: "http://localhost:3000",
            "Access-Control-Request-Method": "GET",
          },
        });
        assert.equal(localhostPreflight.headers.get("access-control-allow-origin"), null);
        assert.equal(localhostPreflight.headers.get("access-control-allow-credentials"), null);

        // Approved frontend origin receives exact ACAO + ACAC on GET and 204 on OPTIONS preflight
        const officialRes = await fetch(`${prodUrl}/`, {
          headers: { Origin: "https://doctor-markaz-cz73.vercel.app" },
        });
        assert.equal(
          officialRes.headers.get("access-control-allow-origin"),
          "https://doctor-markaz-cz73.vercel.app"
        );
        assert.equal(officialRes.headers.get("access-control-allow-credentials"), "true");

        const officialPreflight = await fetch(`${prodUrl}/api/doctors`, {
          method: "OPTIONS",
          headers: {
            Origin: "https://doctor-markaz-cz73.vercel.app",
            "Access-Control-Request-Method": "GET",
          },
        });
        assert.equal(officialPreflight.status, 204);
        assert.equal(
          officialPreflight.headers.get("access-control-allow-origin"),
          "https://doctor-markaz-cz73.vercel.app"
        );
        assert.equal(officialPreflight.headers.get("access-control-allow-credentials"), "true");

        const explicitRes = await fetch(`${prodUrl}/`, {
          headers: { Origin: "https://clinic-portal.example.pk" },
        });
        assert.equal(
          explicitRes.headers.get("access-control-allow-origin"),
          "https://clinic-portal.example.pk"
        );
        assert.equal(explicitRes.headers.get("access-control-allow-credentials"), "true");
      } finally {
        await new Promise((resolve) => prodServer.close(resolve));
      }

      // C. VERCEL=1, VERCEL_ENV=preview, and NODE_ENV=staging enforce the same strict CORS & sv checks
      for (const deployedFlags of [
        { NODE_ENV: null, VERCEL: "1", VERCEL_ENV: null },
        { NODE_ENV: "test", VERCEL: null, VERCEL_ENV: "preview" },
        { NODE_ENV: "staging", VERCEL: null, VERCEL_ENV: null },
      ]) {
        const deployedApp = loadAppAgainstDisposablePool(testPool, {
          ...deployedFlags,
          JWT_SECRET: TEST_JWT_SECRET,
          ALLOWED_ORIGINS: "https://doctor-markaz-cz73.vercel.app",
        });
        assert.equal(deployedApp.isOriginAllowed("https://doctor-markaz-cz73.vercel.app"), true);
        assert.equal(
          deployedApp.isOriginAllowed("https://doctor-markaz-attacker-preview.vercel.app"),
          false
        );
        assert.equal(deployedApp.isOriginAllowed("http://localhost:3000"), false);

        const missingSvToken = jwt.sign(
          { id: 1, name: "Platform Admin", phone: "03000000001", role: "admin" },
          TEST_JWT_SECRET,
          { expiresIn: "1h" }
        );
        const deployedServer = http.createServer(deployedApp);
        await new Promise((resolve) => deployedServer.listen(0, "127.0.0.1", resolve));
        const deployedUrl = `http://127.0.0.1:${deployedServer.address().port}`;
        try {
          const svCheckRes = await apiJson(deployedUrl, "/api/admin/doctors", {
            token: missingSvToken,
          });
          assert.equal(svCheckRes.status, 401);

          const invalidSvToken = jwt.sign(
            { id: 1, name: "Platform Admin", phone: "03000000001", role: "admin", sv: "000000000000000000000000" },
            TEST_JWT_SECRET,
            { expiresIn: "1h" }
          );
          const badSvRes = await apiJson(deployedUrl, "/api/admin/doctors", {
            token: invalidSvToken,
          });
          assert.equal(badSvRes.status, 401);
        } finally {
          await new Promise((resolve) => deployedServer.close(resolve));
        }
      }

      // D. Missing/empty ALLOWED_ORIGINS in production stays closed without falling back to '*' or localhost
      const emptyOriginProdApp = loadAppAgainstDisposablePool(testPool, {
        NODE_ENV: "production",
        VERCEL: null,
        VERCEL_ENV: null,
        JWT_SECRET: TEST_JWT_SECRET,
        ALLOWED_ORIGINS: "",
      });
      assert.equal(emptyOriginProdApp.isOriginAllowed("http://localhost:3000"), false);
      assert.equal(emptyOriginProdApp.isOriginAllowed("https://doctor-markaz-cz73.vercel.app"), false);
      assert.equal(emptyOriginProdApp.isOriginAllowed("*"), false);

      // E. Development mode keeps localhost:3000, localhost:3001, and 127.0.0.1 working
      const devApp = loadAppAgainstDisposablePool(testPool, {
        NODE_ENV: "development",
        VERCEL: null,
        VERCEL_ENV: null,
        JWT_SECRET: TEST_JWT_SECRET,
        ALLOWED_ORIGINS: "",
      });
      assert.equal(devApp.isOriginAllowed("http://localhost:3000"), true);
      assert.equal(devApp.isOriginAllowed("http://localhost:3001"), true);
      assert.equal(devApp.isOriginAllowed("http://127.0.0.1:3001"), true);
      assert.equal(devApp.isOriginAllowed("https://doctor-markaz-attacker-preview.vercel.app"), false);
    } finally {
      if (prevAllowedOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
      else process.env.ALLOWED_ORIGINS = prevAllowedOrigins;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
    }
  });
});
