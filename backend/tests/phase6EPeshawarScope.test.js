const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const DISPOSABLE_DB = "doctor_markaz_phase6e_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase6e";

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

function loadAppAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";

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
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

test("Phase 6E Peshawar-Only Area & Doctor Search Filtering Suite on Disposable PG", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();

  let testPool;
  let server;

  t.after(async () => {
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
  `);

  const readSql = (name) => fs.readFileSync(path.join(__dirname, "..", "migrations", name), "utf8");
  await testPool.query(readSql("add_video_consultation_columns.sql"));
  await testPool.query(readSql("add_doctor_verification_workflow.sql"));
  await testPool.query(readSql("add_live_availability_queue_controls.sql"));

  await testPool.query(`
    INSERT INTO specializations (id, name) VALUES (1, 'General Physician');
    INSERT INTO areas (id, name, latitude, longitude) VALUES
      (1, 'Peshawar', 34.000600, 71.536900),
      (2, 'Hayatabad', 33.987500, 71.434200),
      (3, 'University Town', 33.998500, 71.499500),
      (4, 'Saddar', 34.000200, 71.542500),
      (5, 'Charsadda', 34.150000, 71.733300),
      (6, 'Nowshera', 34.015300, 71.974700),
      (7, 'Mardan', 34.195600, 72.055800),
      (8, 'Tarnab', 34.220000, 71.680800);

    INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Platform Admin', 'admin@markaz.pk', '03000000001', '${pwHash}', 'admin'),
      (2, 'Dr. Peshawar Main', 'doc1@markaz.pk', '03000000002', '${pwHash}', 'doctor'),
      (3, 'Dr. Hayatabad Locality', 'doc2@markaz.pk', '03000000003', '${pwHash}', 'doctor'),
      (4, 'Dr. Outside District', 'doc3@markaz.pk', '03000000004', '${pwHash}', 'doctor');

    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, is_verified, verification_status, pmdc_number)
    VALUES
      (1, 2, 1, 1, 'MBBS', 8, 1500, 'Peshawar Central Clinic', TRUE, 'approved', 'PMDC-80001-P'),
      (2, 3, 1, 2, 'MBBS, FCPS', 10, 2000, 'Hayatabad Medical Complex', TRUE, 'approved', 'PMDC-80002-P'),
      (3, 4, 1, 5, 'MBBS', 6, 1200, 'Charsadda Clinic', TRUE, 'approved', 'PMDC-80003-P');
  `);

  for (let dow = 0; dow <= 6; dow++) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES (1, $1, '09:00', '17:00', TRUE), (2, $1, '09:00', '17:00', TRUE), (3, $1, '09:00', '17:00', TRUE)`,
      [dow]
    );
  }

  const app = loadAppAgainstDisposablePool(testPool);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  await t.test("1. GET /api/public/areas exposes Peshawar localities and hides legacy non-Peshawar cities", async () => {
    const res = await apiJson(baseUrl, "/api/public/areas");
    assert.equal(res.status, 200);
    const names = res.data.areas.map((a) => a.name);
    assert.deepEqual(names, ["Hayatabad", "Peshawar", "Saddar", "University Town"]);
    assert.equal(names.includes("Charsadda"), false);
    assert.equal(names.includes("Nowshera"), false);
    assert.equal(names.includes("Mardan"), false);
    assert.equal(names.includes("Tarnab"), false);
  });

  await t.test("2. Public doctor list and search return only Peshawar doctors and handle empty localities cleanly", async () => {
    const listRes = await apiJson(baseUrl, "/api/doctors");
    assert.equal(listRes.status, 200);
    const docNames = listRes.data.doctors.map((d) => d.name);
    assert.equal(docNames.includes("Dr. Peshawar Main"), true);
    assert.equal(docNames.includes("Dr. Hayatabad Locality"), true);
    assert.equal(docNames.includes("Dr. Outside District"), false);

    // Search by Hayatabad returns Dr. Hayatabad Locality
    const hayatabadSearch = await apiJson(baseUrl, "/api/doctors/search?area=Hayatabad");
    assert.equal(hayatabadSearch.status, 200);
    assert.deepEqual(
      hayatabadSearch.data.doctors.map((d) => d.name),
      ["Dr. Hayatabad Locality"]
    );

    // Search by empty Peshawar locality returns 200 empty array
    const uniTownSearch = await apiJson(baseUrl, "/api/doctors/search?area=University%20Town");
    assert.equal(uniTownSearch.status, 200);
    assert.deepEqual(uniTownSearch.data.doctors, []);

    // Search by unsupported non-Peshawar city returns 200 empty array even if doctor row exists in DB
    const charsaddaSearch = await apiJson(baseUrl, "/api/doctors/search?area=Charsadda");
    assert.equal(charsaddaSearch.status, 200);
    assert.deepEqual(charsaddaSearch.data.doctors, []);
  });

  await t.test("3. Alternative doctor suggestions exclude non-Peshawar clinics", async () => {
    const futureDateRes = await testPool.query(
      `SELECT TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 2, 'YYYY-MM-DD') AS d`
    );
    const futureDate = futureDateRes.rows[0].d;

    const altRes = await apiJson(baseUrl, `/api/doctors/1/alternatives?date=${futureDate}`);
    assert.equal(altRes.status, 200);
    const altNames = altRes.data.alternatives.map((a) => a.name);
    assert.equal(altNames.includes("Dr. Hayatabad Locality"), true);
    assert.equal(altNames.includes("Dr. Outside District"), false);
  });

  await t.test("4. Direct public profile lookup rejects non-Peshawar doctors while allowing Peshawar doctors", async () => {
    const peshawarProfile = await apiJson(baseUrl, "/api/doctors/1");
    assert.equal(peshawarProfile.status, 200);
    assert.equal(peshawarProfile.data.doctor.name, "Dr. Peshawar Main");

    const hayatabadProfile = await apiJson(baseUrl, "/api/doctors/2");
    assert.equal(hayatabadProfile.status, 200);
    assert.equal(hayatabadProfile.data.doctor.area, "Hayatabad");

    const hayatabadAvail = await apiJson(baseUrl, "/api/doctors/2/availability");
    assert.equal(hayatabadAvail.status, 200);

    const hayatabadQueue = await apiJson(baseUrl, "/api/doctors/2/live-queue");
    assert.equal(hayatabadQueue.status, 200);

    // Doctor 3 is approved in DB but assigned to legacy non-Peshawar area (Charsadda)
    const outsideProfile = await apiJson(baseUrl, "/api/doctors/3");
    assert.equal(outsideProfile.status, 404);
    assert.equal(outsideProfile.data.success, false);

    const outsideAvail = await apiJson(baseUrl, "/api/doctors/3/availability");
    assert.equal(outsideAvail.status, 404);

    const outsideQueue = await apiJson(baseUrl, "/api/doctors/3/live-queue");
    assert.equal(outsideQueue.status, 404);

    const futureDateRes = await testPool.query(
      `SELECT TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 2, 'YYYY-MM-DD') AS d`
    );
    const futureDate = futureDateRes.rows[0].d;

    const outsideSlots = await apiJson(baseUrl, `/api/doctors/3/booked-slots?date=${futureDate}`);
    assert.equal(outsideSlots.status, 404);

    const outsideAlts = await apiJson(baseUrl, `/api/doctors/3/alternatives?date=${futureDate}`);
    assert.equal(outsideAlts.status, 404);
  });

  await t.test("5. GET /api/admin/areas and /api/admin/doctors preserve all legacy records for administrator inspection", async () => {
    const adminLogin = await apiJson(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { phone: "03000000001", password: "Pass12345!" },
    });
    assert.equal(adminLogin.status, 200);

    const adminAreas = await apiJson(baseUrl, "/api/admin/areas", {
      token: adminLogin.data.token,
    });
    assert.equal(adminAreas.status, 200);
    assert.equal(adminAreas.data.areas.length, 8);

    const adminDoctors = await apiJson(baseUrl, "/api/admin/doctors", {
      token: adminLogin.data.token,
    });
    assert.equal(adminDoctors.status, 200);
    assert.equal(
      adminDoctors.data.doctors.some((d) => d.name === "Dr. Outside District"),
      true
    );
  });
});
