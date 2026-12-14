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

const DISPOSABLE_DB = "doctor_markaz_phase6c_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase6c";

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
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = envOverrides.NODE_ENV || "test";
  process.env.REQUIRE_SESSION_FINGERPRINT =
    envOverrides.REQUIRE_SESSION_FINGERPRINT !== undefined
      ? String(envOverrides.REQUIRE_SESSION_FINGERPRINT)
      : "true";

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

test("Phase 6C Production-Mode JWT Profile Refresh & Session Enforcement Suite", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const prevNodeEnv = process.env.NODE_ENV;
  const prevRequireFp = process.env.REQUIRE_SESSION_FINGERPRINT;

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();

  let testPool;
  let server;

  t.after(async () => {
    if (prevRequireFp === undefined) delete process.env.REQUIRE_SESSION_FINGERPRINT;
    else process.env.REQUIRE_SESSION_FINGERPRINT = prevRequireFp;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;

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

  testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 5 });
  const pwHash = await bcrypt.hash("StrongPass123!", 10);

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
    CREATE TABLE notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      is_read BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const readSql = (name) => fs.readFileSync(path.join(__dirname, "..", "migrations", name), "utf8");
  await testPool.query(readSql("add_video_consultation_columns.sql"));
  await testPool.query(readSql("add_notification_system_columns.sql"));
  await testPool.query(readSql("add_doctor_verification_workflow.sql"));
  await testPool.query(readSql("add_live_availability_queue_controls.sql"));

  await testPool.query(`
    INSERT INTO areas (id, name) VALUES (1, 'Hayatabad');
    INSERT INTO specializations (id, name) VALUES (1, 'Cardiology');
    INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Platform Admin', 'admin@markaz.pk', '03000000001', '${pwHash}', 'admin'),
      (2, 'Dr. Ayesha Tariq', 'drayesha@markaz.pk', '03000000002', '${pwHash}', 'doctor'),
      (3, 'Bilal Khan', 'bilal@markaz.pk', '03000000003', '${pwHash}', 'patient');
    INSERT INTO patients (id, user_id) VALUES (1, 3);
    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, is_verified, verification_status, pmdc_number)
    VALUES (1, 2, 1, 1, 'MBBS, FCPS', 9, 2000, 'Hayatabad Heart Clinic', TRUE, 'approved', 'PMDC-70001-P');
    SELECT setval('users_id_seq', 10);
    SELECT setval('patients_id_seq', 10);
    SELECT setval('doctors_id_seq', 10);
  `);

  const app = loadAppAgainstDisposablePool(testPool, {
    NODE_ENV: "production",
    REQUIRE_SESSION_FINGERPRINT: "true",
  });
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  await t.test("1. Token without sv is rejected in production/strict fingerprint mode (401)", async () => {
    const legacyToken = jwt.sign({ id: 2, role: "doctor" }, TEST_JWT_SECRET, { expiresIn: "1h" });
    const res = await apiJson(baseUrl, "/api/doctor/profile", { token: legacyToken });
    assert.equal(res.status, 401);
    assert.match(res.data.message, /expired|sign in/i);
  });

  let refreshedDoctorToken = null;
  let initialDoctorToken = null;

  await t.test("2. Doctor profile update returns refreshed JWT with valid sv without exposing password hash", async () => {
    const docLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000002", password: "StrongPass123!" },
    });
    assert.equal(docLogin.status, 200);
    initialDoctorToken = docLogin.data.token;
    const initialDecoded = jwt.decode(initialDoctorToken);
    assert.match(String(initialDecoded?.sv || ""), /^[a-f0-9]{24}$/);

    const updateRes = await apiJson(baseUrl, "/api/doctor/profile", {
      method: "PUT",
      token: initialDoctorToken,
      body: {
        name: "Dr. Ayesha Tariq Updated",
        specialization_id: 1,
        area_id: 1,
        qualification: "MBBS, FCPS (Cardiology)",
        experience: 10,
        consultation_fee: 2500,
        clinic_name: "Hayatabad Heart Clinic",
        address: "Phase 4, Hayatabad",
        bio: "Senior Cardiologist",
        supports_video: false,
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.profile.name, "Dr. Ayesha Tariq Updated");

    const serialized = JSON.stringify(updateRes.data);
    assert.equal(serialized.includes("password"), false);
    assert.equal(serialized.includes("password_hash"), false);
    assert.equal(serialized.includes(pwHash), false);

    refreshedDoctorToken = updateRes.data.token;
    assert.ok(refreshedDoctorToken);
    const refreshedDecoded = jwt.decode(refreshedDoctorToken);
    assert.equal(refreshedDecoded.sv, initialDecoded.sv);
    assert.equal(refreshedDecoded.name, "Dr. Ayesha Tariq Updated");

    // Refreshed token MUST succeed on subsequent production-mode requests
    const followUp = await apiJson(baseUrl, "/api/doctor/profile", {
      token: refreshedDoctorToken,
    });
    assert.equal(followUp.status, 200);
    assert.equal(followUp.data.profile.name, "Dr. Ayesha Tariq Updated");

    const apptsFollowUp = await apiJson(baseUrl, "/api/doctor/appointments", {
      token: refreshedDoctorToken,
    });
    assert.equal(apptsFollowUp.status, 200);
  });

  await t.test("3. Patient profile updates keep working with valid sv in strict production mode", async () => {
    const patLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000003", password: "StrongPass123!" },
    });
    assert.equal(patLogin.status, 200);
    const patToken1 = patLogin.data.token;
    const patSv1 = jwt.decode(patToken1)?.sv;
    assert.match(String(patSv1 || ""), /^[a-f0-9]{24}$/);

    const patUpdate = await apiJson(baseUrl, "/api/patient/profile", {
      method: "PUT",
      token: patToken1,
      body: {
        name: "Bilal Khan Updated",
        phone: "03000000003",
        email: "bilal@markaz.pk",
        address: "University Town, Peshawar",
      },
    });
    assert.equal(patUpdate.status, 200);
    assert.equal(JSON.stringify(patUpdate.data).includes(pwHash), false);
    const patToken2 = patUpdate.data.token;
    assert.equal(jwt.decode(patToken2)?.sv, patSv1);

    assert.equal((await apiJson(baseUrl, "/api/patient/profile", { token: patToken2 })).status, 200);
    assert.equal((await apiJson(baseUrl, "/api/patient/profile", { token: patToken1 })).status, 200);
  });

  await t.test("4. Password change revokes both initial and refreshed tokens while suspension keeps blocking doctor", async () => {
    const pwRes = await apiJson(baseUrl, "/api/doctor/password", {
      method: "PATCH",
      token: refreshedDoctorToken,
      body: {
        current_password: "StrongPass123!",
        new_password: "RotatedDocPass456!",
      },
    });
    assert.equal(pwRes.status, 200);
    assert.equal(pwRes.data.session_revoked, true);

    assert.equal((await apiJson(baseUrl, "/api/doctor/profile", { token: refreshedDoctorToken })).status, 401);
    assert.equal((await apiJson(baseUrl, "/api/doctor/profile", { token: initialDoctorToken })).status, 401);

    const relogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000002", password: "RotatedDocPass456!" },
    });
    assert.equal(relogin.status, 200);
    const newDoctorToken = relogin.data.token;
    assert.equal((await apiJson(baseUrl, "/api/doctor/profile", { token: newDoctorToken })).status, 200);

    // Admin suspension still invalidates active sv-bearing doctor session
    const adminLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000001", password: "StrongPass123!" },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;

    const suspendRes = await apiJson(baseUrl, "/api/admin/doctors/1/deactivate", {
      method: "PATCH",
      token: adminToken,
    });
    assert.equal(suspendRes.status, 200);

    const blockedRes = await apiJson(baseUrl, "/api/doctor/profile", { token: newDoctorToken });
    assert.equal(blockedRes.status, 403);
    assert.match(blockedRes.data.message, /suspended/i);
  });
});
