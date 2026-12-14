const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const { validateAvailabilitySettingsInput } = require("../utils/validationUtils");

const DISPOSABLE_DB = "doctor_markaz_task5c_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-task5c";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));

  const host = parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1";
  if (!["127.0.0.1", "localhost"].includes(host)) {
    return null;
  }

  return {
    host,
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD ? parsed.DB_PASSWORD.trim() : undefined,
  };
}

function loadServerAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VERCEL = "";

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
    delete require.cache[require.resolve("../routes/doctorVerificationRoutes")];
    delete require.cache[require.resolve("../server")];
    return require("../server");
  } finally {
    Module._load = originalLoad;
  }
}

async function apiJson(baseUrl, urlPath, { method = "GET", token, body } = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json();
  return { status: res.status, data };
}

test("validateAvailabilitySettingsInput validates booleans and integer bounds (5..120)", () => {
  assert.equal(validateAvailabilitySettingsInput({}).ok, false);
  assert.equal(validateAvailabilitySettingsInput(null).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ accepting_appointments: "true" }).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ accepting_appointments: 1 }).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ avg_consultation_minutes: "20" }).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ avg_consultation_minutes: 15.5 }).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ avg_consultation_minutes: 4 }).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ avg_consultation_minutes: 121 }).ok, false);
  assert.equal(validateAvailabilitySettingsInput({ avg_consultation_minutes: null }).ok, false);

  const okMin = validateAvailabilitySettingsInput({
    accepting_appointments: false,
    avg_consultation_minutes: 5,
  });
  assert.equal(okMin.ok, true);
  assert.equal(okMin.data.accepting_appointments, false);
  assert.equal(okMin.data.avg_consultation_minutes, 5);

  const okMax = validateAvailabilitySettingsInput({ avg_consultation_minutes: 120 });
  assert.equal(okMax.ok, true);
  assert.equal(okMax.data.accepting_appointments, null);
  assert.equal(okMax.data.avg_consultation_minutes, 120);
});

test("Task 5C Integration Suite on Disposable Local PG (Settings Auth, Validation, Booking Pause & Wait Integration)", async (t) => {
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

  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (testPool) {
      await testPool.end().catch(() => {});
    }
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

  await testPool.query(`
    CREATE TABLE schema_migrations (
      migration_name VARCHAR(255) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_objects JSONB NOT NULL DEFAULT '{}'::jsonb,
      execution_summary JSONB
    );
    CREATE TABLE areas (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      latitude NUMERIC(9,6),
      longitude NUMERIC(9,6),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE specializations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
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
    CREATE UNIQUE INDEX unique_active_doctor_appointment
      ON appointments (doctor_id, appointment_date, appointment_time)
      WHERE status IN ('pending', 'confirmed');
    CREATE UNIQUE INDEX unique_doctor_date_token
      ON appointments (doctor_id, appointment_date, token_number)
      WHERE token_number IS NOT NULL;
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

    INSERT INTO areas (id, name) VALUES (1, 'Hayatabad');
    INSERT INTO specializations (id, name) VALUES (1, 'Cardiology');
    INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Dr. Primary', 'doc1@markaz.pk', '03001111111', 'hash', 'doctor'),
      (2, 'Dr. Secondary', 'doc2@markaz.pk', '03002222222', 'hash', 'doctor'),
      (3, 'Patient One', 'pat1@markaz.pk', '03003333333', 'hash', 'patient'),
      (4, 'Patient Two', 'pat2@markaz.pk', '03004444444', 'hash', 'patient'),
      (5, 'Admin User', 'admin@markaz.pk', '03005555555', 'hash', 'admin');
    INSERT INTO patients (id, user_id) VALUES (1, 3), (2, 4);
    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified) VALUES
      (1, 1, 1, 1, 'MBBS, FCPS', 10, 2000, 'Heart Clinic', 'Hayatabad', TRUE),
      (2, 2, 1, 1, 'MBBS', 5, 1200, 'Second Clinic', 'Hayatabad', TRUE);
    SELECT setval('users_id_seq', 20);
    SELECT setval('patients_id_seq', 20);
    SELECT setval('doctors_id_seq', 20);
  `);

  const readSql = (name) => fs.readFileSync(path.join(__dirname, "..", "migrations", name), "utf8");
  await testPool.query(readSql("add_video_consultation_columns.sql"));
  await testPool.query(readSql("add_notification_system_columns.sql"));
  await testPool.query(readSql("add_doctor_verification_workflow.sql"));
  await testPool.query(readSql("add_live_availability_queue_controls.sql"));

  for (let dow = 0; dow <= 6; dow++) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES (1, $1, '00:00:00', '23:59:00', TRUE), (2, $1, '00:00:00', '23:59:00', TRUE)`,
      [dow]
    );
  }

  const { app } = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const doc1Token = jwt.sign({ id: 1, name: "Dr. Primary", role: "doctor" }, TEST_JWT_SECRET);
  const doc2Token = jwt.sign({ id: 2, name: "Dr. Secondary", role: "doctor" }, TEST_JWT_SECRET);
  const patientToken = jwt.sign({ id: 3, name: "Patient One", role: "patient" }, TEST_JWT_SECRET);
  const adminToken = jwt.sign({ id: 5, name: "Admin User", role: "admin" }, TEST_JWT_SECRET);

  const appointmentModel = require("../models/appointmentModel");
  const todayInfo = await appointmentModel.getCurrentDateInfo(testPool);
  const tomorrowInfo = await appointmentModel.getDateOffsetInfo(1, testPool);

  // RBAC & Ownership checks
  const unauthRes = await apiJson(baseUrl, "/api/doctor/availability/settings", {
    method: "PATCH",
    body: { accepting_appointments: false },
  });
  assert.equal(unauthRes.status, 401);

  const patientBlocked = await apiJson(baseUrl, "/api/doctor/availability/settings", {
    method: "PATCH",
    token: patientToken,
    body: { accepting_appointments: false },
  });
  assert.equal(patientBlocked.status, 403);

  const adminBlocked = await apiJson(baseUrl, "/api/doctor/availability/settings", {
    method: "PATCH",
    token: adminToken,
    body: { accepting_appointments: false },
  });
  assert.equal(adminBlocked.status, 403);

  // Validation error cases -> HTTP 400
  const invalidPayloadCases = [
    {},
    { accepting_appointments: "false" },
    { avg_consultation_minutes: 4 },
    { avg_consultation_minutes: 121 },
    { avg_consultation_minutes: "30" },
    { avg_consultation_minutes: 25.5 },
  ];
  for (const invalidBody of invalidPayloadCases) {
    const r = await apiJson(baseUrl, "/api/doctor/availability/settings", {
      method: "PATCH",
      token: doc1Token,
      body: invalidBody,
    });
    assert.equal(r.status, 400);
  }

  // Book an existing confirmed appointment BEFORE pausing Doctor 1
  const existingBooking = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: 1,
      appointment_date: tomorrowInfo.check_date,
      appointment_time: "10:00",
      reason: "Pre-pause visit",
    },
  });
  assert.equal(existingBooking.status, 201);
  const existingApptId = existingBooking.data.appointment.id;
  await testPool.query("UPDATE appointments SET status = 'confirmed' WHERE id = $1", [existingApptId]);

  // Doctor 1 attempts to spoof doctor_id: 2 in body -> must update ONLY Doctor 1 and leave Doctor 2 unchanged
  const pauseRes = await apiJson(baseUrl, "/api/doctor/availability/settings", {
    method: "PATCH",
    token: doc1Token,
    body: {
      doctor_id: 2,
      user_id: 2,
      accepting_appointments: false,
      avg_consultation_minutes: 25,
    },
  });
  assert.equal(pauseRes.status, 200);
  assert.equal(pauseRes.data.success, true);
  assert.deepEqual(pauseRes.data.settings, {
    accepting_appointments: false,
    avg_consultation_minutes: 25,
  });

  // Verify Doctor 2 remained untouched
  const doc2Avail = await apiJson(baseUrl, "/api/doctor/availability", { token: doc2Token });
  assert.equal(doc2Avail.status, 200);
  assert.deepEqual(doc2Avail.data.settings, {
    accepting_appointments: true,
    avg_consultation_minutes: 15,
  });

  // Verify Doctor 1's saved settings persist via GET /api/doctor/availability
  const doc1Avail = await apiJson(baseUrl, "/api/doctor/availability", { token: doc1Token });
  assert.equal(doc1Avail.status, 200);
  assert.deepEqual(doc1Avail.data.settings, {
    accepting_appointments: false,
    avg_consultation_minutes: 25,
  });

  // New booking for Doctor 1 MUST be rejected with HTTP 409 while paused
  const pausedBookRes = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: 1,
      appointment_date: tomorrowInfo.check_date,
      appointment_time: "11:00",
      reason: "Attempt while paused",
    },
  });
  assert.equal(pausedBookRes.status, 409);
  assert.match(pausedBookRes.data.message, /not accepting new appointments/i);

  // Doctor 2 is still accepting new appointments -> booking succeeds
  const doc2BookRes = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: 2,
      appointment_date: tomorrowInfo.check_date,
      appointment_time: "11:00",
      reason: "Doc 2 active",
    },
  });
  assert.equal(doc2BookRes.status, 201);

  // Existing confirmed appointment for Doctor 1 MUST remain unchanged & intact
  const existingCheck = await testPool.query("SELECT id, status, queue_status FROM appointments WHERE id = $1", [
    existingApptId,
  ]);
  assert.equal(existingCheck.rows.length, 1);
  assert.equal(existingCheck.rows[0].status, "confirmed");

  // Waiting-time calculation uses saved avg_consultation_minutes = 25 on both live-queue & patient response
  await testPool.query(
    `INSERT INTO appointments (id, patient_id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number, check_in_time) VALUES
      (301, 2, 1, $1::date, '09:00', 'confirmed', 'in_consultation', '1', CURRENT_TIMESTAMP),
      (302, 1, 1, $1::date, '09:30', 'pending', 'waiting', '2', CURRENT_TIMESTAMP)`,
    [todayInfo.today]
  );

  const liveQueuePaused = await apiJson(baseUrl, "/api/doctors/1/live-queue");
  assert.equal(liveQueuePaused.status, 200);
  assert.equal(liveQueuePaused.data.accepting_appointments, false);
  assert.equal(liveQueuePaused.data.avg_consultation_minutes, 25);
  // 1 waiting + 1 active consultation = 2 * 25 = 50 mins
  assert.equal(liveQueuePaused.data.estimated_wait_minutes, 50);

  // Directory reflects paused status & hides next slot for Doctor 1, shows active status & next slot for Doctor 2
  const dirPaused = await apiJson(baseUrl, "/api/doctors");
  assert.equal(dirPaused.status, 200);
  const dirDoc1Paused = dirPaused.data.doctors.find((d) => d.id === 1);
  const dirDoc2Paused = dirPaused.data.doctors.find((d) => d.id === 2);
  assert.equal(dirDoc1Paused.accepting_appointments, false);
  assert.equal(dirDoc1Paused.availability_status, "not_accepting");
  assert.equal(dirDoc1Paused.next_available_slot, null);
  assert.equal(dirDoc2Paused.accepting_appointments, true);
  assert.equal(dirDoc2Paused.availability_status, "scheduled");
  assert.ok(dirDoc2Paused.next_available_slot);
  assert.equal(JSON.stringify(dirPaused.data).includes("Patient One"), false);

  const patientMyBefore = await apiJson(baseUrl, "/api/appointments/my", { token: patientToken });
  assert.equal(patientMyBefore.status, 200);
  const myApptBefore = patientMyBefore.data.appointments.find((a) => a.id === 302);
  assert.equal(myApptBefore.avg_consultation_minutes, 25);
  assert.equal(myApptBefore.estimated_wait_minutes, 25); // 0 waiting ahead + 1 active consultation * 25 = 25

  // Turn Doctor 1 accepting_appointments back ON and change avg_consultation_minutes to 10
  const resumeRes = await apiJson(baseUrl, "/api/doctor/availability/settings", {
    method: "PATCH",
    token: doc1Token,
    body: {
      accepting_appointments: true,
      avg_consultation_minutes: 10,
    },
  });
  assert.equal(resumeRes.status, 200);
  assert.deepEqual(resumeRes.data.settings, {
    accepting_appointments: true,
    avg_consultation_minutes: 10,
  });

  // New booking now succeeds again
  const resumedBookRes = await apiJson(baseUrl, "/api/appointments", {
    method: "POST",
    token: patientToken,
    body: {
      doctor_id: 1,
      appointment_date: tomorrowInfo.check_date,
      appointment_time: "11:00",
      reason: "Booking after resume",
    },
  });
  assert.equal(resumedBookRes.status, 201);

  // Wait estimate now reflects updated 10 minutes
  const liveQueueResumed = await apiJson(baseUrl, "/api/doctors/1/live-queue");
  assert.equal(liveQueueResumed.status, 200);
  assert.equal(liveQueueResumed.data.accepting_appointments, true);
  assert.equal(liveQueueResumed.data.avg_consultation_minutes, 10);
  assert.equal(liveQueueResumed.data.estimated_wait_minutes, 20);

  // Open clinic session for Doctor 1 & confirm directory search reports 'busy' + wait estimate + next_available_slot
  await testPool.query(
    `INSERT INTO doctor_daily_queues (doctor_id, queue_date, is_clinic_open, current_serving_token, current_appointment_id, started_at)
     VALUES (1, $1::date, TRUE, '1', 301, CURRENT_TIMESTAMP)
     ON CONFLICT (doctor_id, queue_date) DO UPDATE SET is_clinic_open = TRUE`,
    [todayInfo.today]
  );
  const searchResumed = await apiJson(baseUrl, "/api/doctors/search?name=Primary");
  assert.equal(searchResumed.status, 200);
  assert.equal(searchResumed.data.doctors.length, 1);
  assert.equal(searchResumed.data.doctors[0].accepting_appointments, true);
  assert.equal(searchResumed.data.doctors[0].availability_status, "busy");
  assert.equal(searchResumed.data.doctors[0].estimated_wait_minutes, 20);
  assert.ok(searchResumed.data.doctors[0].next_available_slot);
});
