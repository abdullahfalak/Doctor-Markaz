const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const DISPOSABLE_DB = "doctor_markaz_task5b_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-task5b";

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

test("Task 5B Suite on Disposable Local PostgreSQL (Migration, PKT Timezone, Past Booking, Queue Wait & Numeric Token Sort)", async (t) => {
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
      (1, 'Dr. Queue Master', 'docq@markaz.pk', '03001111111', 'hash', 'doctor'),
      (2, 'Patient Secret Name', 'pat1@markaz.pk', '03002222222', 'hash', 'patient'),
      (3, 'Patient Two', 'pat2@markaz.pk', '03003333333', 'hash', 'patient'),
      (4, 'Patient Three', 'pat3@markaz.pk', '03004444444', 'hash', 'patient'),
      (5, 'Patient Four', 'pat4@markaz.pk', '03005555555', 'hash', 'patient');
    INSERT INTO patients (id, user_id) VALUES (1, 2), (2, 3), (3, 4), (4, 5);
    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified) VALUES
      (1, 1, 1, 1, 'MBBS, FCPS', 10, 2000, 'Queue Clinic', 'Hayatabad', TRUE);
    SELECT setval('users_id_seq', 20);
    SELECT setval('patients_id_seq', 20);
    SELECT setval('doctors_id_seq', 20);
  `);

  const readSql = (name) => fs.readFileSync(path.join(__dirname, "..", "migrations", name), "utf8");
  await testPool.query(readSql("add_video_consultation_columns.sql"));
  await testPool.query(readSql("add_notification_system_columns.sql"));
  await testPool.query(readSql("add_doctor_verification_workflow.sql"));

  const task5BMigSql = readSql("add_live_availability_queue_controls.sql");
  // Migration idempotency: run twice
  await testPool.query(task5BMigSql);
  await testPool.query(task5BMigSql);

  await t.test("1. Migration defaults & avg_consultation_minutes constraint (5..120)", async () => {
    const docRow = await testPool.query(
      "SELECT accepting_appointments, avg_consultation_minutes FROM doctors WHERE id = 1"
    );
    assert.equal(docRow.rows[0].accepting_appointments, true);
    assert.equal(docRow.rows[0].avg_consultation_minutes, 15);

    // Boundaries 5 and 120 succeed
    await testPool.query("UPDATE doctors SET avg_consultation_minutes = 5 WHERE id = 1");
    await testPool.query("UPDATE doctors SET avg_consultation_minutes = 120 WHERE id = 1");
    // Out-of-bounds 4 and 121 fail CHECK constraint
    await assert.rejects(
      testPool.query("UPDATE doctors SET avg_consultation_minutes = 4 WHERE id = 1"),
      /doctors_avg_consultation_minutes_check/
    );
    await assert.rejects(
      testPool.query("UPDATE doctors SET avg_consultation_minutes = 121 WHERE id = 1"),
      /doctors_avg_consultation_minutes_check/
    );
    await testPool.query("UPDATE doctors SET avg_consultation_minutes = 20 WHERE id = 1");
  });

  // Load Express app against testPool
  const { app } = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const doctorToken = jwt.sign({ id: 1, name: "Dr. Queue Master", role: "doctor" }, TEST_JWT_SECRET);
  const patient1Token = jwt.sign({ id: 2, name: "Patient Secret Name", role: "patient" }, TEST_JWT_SECRET);

  // Give doctor full-day availability every day so slots work at any PKT hour
  for (let dow = 0; dow <= 6; dow++) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES (1, $1, '00:00:00', '23:59:00', TRUE)`,
      [dow]
    );
  }

  const appointmentModel = require("../models/appointmentModel");

  await t.test("2. PKT timezone consistency across UTC / New_York / Karachi DB session timezones", async () => {
    const c1 = await testPool.connect();
    try {
      await c1.query("SET TIME ZONE 'UTC'");
      const infoUtc = await appointmentModel.getCurrentDateInfo(c1);
      const offsetUtc = await appointmentModel.getDateOffsetInfo(1, c1);

      await c1.query("SET TIME ZONE 'America/New_York'");
      const infoNy = await appointmentModel.getCurrentDateInfo(c1);
      const offsetNy = await appointmentModel.getDateOffsetInfo(1, c1);

      await c1.query("SET TIME ZONE 'Asia/Karachi'");
      const infoPkt = await appointmentModel.getCurrentDateInfo(c1);
      const offsetPkt = await appointmentModel.getDateOffsetInfo(1, c1);

      assert.equal(infoUtc.today, infoPkt.today);
      assert.equal(infoNy.today, infoPkt.today);
      assert.match(infoPkt.today, /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(offsetUtc.check_date, offsetPkt.check_date);
      assert.equal(offsetNy.check_date, offsetPkt.check_date);

      // Verify near-midnight UTC vs PKT math explicitly in PostgreSQL:
      // 19:15 UTC on 2026-12-11 is 00:15 PKT on 2026-12-12
      const midnightRes = await c1.query(`
        SELECT
          TO_CHAR(('2026-12-11 19:15:00+00'::timestamptz AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS utc_date,
          TO_CHAR(('2026-12-11 19:15:00+00'::timestamptz AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS pkt_date,
          TO_CHAR(('2026-12-11 19:15:00+00'::timestamptz AT TIME ZONE 'Asia/Karachi')::time, 'HH24:MI') AS pkt_time
      `);
      assert.equal(midnightRes.rows[0].utc_date, "2026-12-11");
      assert.equal(midnightRes.rows[0].pkt_date, "2026-12-12");
      assert.equal(midnightRes.rows[0].pkt_time, "00:15");
    } finally {
      c1.release();
    }

    // Verify listBookedSlotsForDate returns exact YYYY-MM-DD string with zero UTC Date shift
    const bookedCheck = await appointmentModel.listBookedSlotsForDate(
      { doctorId: 1, date: "2026-12-25" },
      testPool
    );
    assert.equal(bookedCheck.date, "2026-12-25");
  });

  await t.test("3. Server rejects past dates/times in PKT, accepts future slots, and preserves concurrency protection", async () => {
    const yesterdayInfo = await appointmentModel.getDateOffsetInfo(-1, testPool);
    const todayInfo = await appointmentModel.getCurrentDateInfo(testPool);
    const tomorrowInfo = await appointmentModel.getDateOffsetInfo(1, testPool);
    const clockNow = await appointmentModel.getDateOffsetInfo(0, testPool);

    // Past date (yesterday PKT)
    const pastDateRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: {
        doctor_id: 1,
        appointment_date: yesterdayInfo.check_date,
        appointment_time: "12:00",
        reason: "Past date",
      },
    });
    assert.equal(pastDateRes.status, 400);
    assert.match(pastDateRes.data.message, /future date and time/i);

    // Today's past time (00:00 PKT is past except literally during 00:00:00.000)
    if (clockNow.now_time > "00:01:00") {
      const pastTimeRes = await apiJson(baseUrl, "/api/appointments", {
        method: "POST",
        token: patient1Token,
        body: {
          doctor_id: 1,
          appointment_date: todayInfo.today,
          appointment_time: "00:00",
          reason: "Earlier today slot",
        },
      });
      assert.equal(pastTimeRes.status, 400);
      assert.match(pastTimeRes.data.message, /future date and time/i);
    }

    // Invalid date and time formats
    const invalidDateRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: { doctor_id: 1, appointment_date: "2026-02-31", appointment_time: "10:00" },
    });
    assert.equal(invalidDateRes.status, 400);

    const invalidTimeRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: { doctor_id: 1, appointment_date: tomorrowInfo.check_date, appointment_time: "25:00" },
    });
    assert.equal(invalidTimeRes.status, 400);

    // Today's future time (23:30 PKT if currently before 23:30 PKT)
    if (clockNow.now_time < "23:25:00") {
      const todayFutureRes = await apiJson(baseUrl, "/api/appointments", {
        method: "POST",
        token: patient1Token,
        body: {
          doctor_id: 1,
          appointment_date: todayInfo.today,
          appointment_time: "23:30",
          reason: "Same day upcoming",
        },
      });
      assert.equal(todayFutureRes.status, 201);
      // Clean up this test booking so section 4 tests an exact controlled queue
      await testPool.query("DELETE FROM appointments WHERE id = $1", [todayFutureRes.data.appointment.id]);
    }

    // Tomorrow's future slot succeeds, duplicate blocked with 409, and concurrent bookings allow strictly 1 success
    const [rA, rB] = await Promise.all([
      apiJson(baseUrl, "/api/appointments", {
        method: "POST",
        token: patient1Token,
        body: {
          doctor_id: 1,
          appointment_date: tomorrowInfo.check_date,
          appointment_time: "14:00",
          reason: "Concurrent slot",
        },
      }),
      apiJson(baseUrl, "/api/appointments", {
        method: "POST",
        token: patient1Token,
        body: {
          doctor_id: 1,
          appointment_date: tomorrowInfo.check_date,
          appointment_time: "14:00",
          reason: "Concurrent slot",
        },
      }),
    ]);

    const statuses = [rA.status, rB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const dupRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: {
        doctor_id: 1,
        appointment_date: tomorrowInfo.check_date,
        appointment_time: "14:00",
        reason: "Duplicate after commit",
      },
    });
    assert.equal(dupRes.status, 409);
  });

  await t.test("4. Estimated wait time uses avg_consultation_minutes, excludes terminal statuses, orders numeric tokens cleanly, and exposes zero PII", async () => {
    const todayInfo = await appointmentModel.getCurrentDateInfo(testPool);
    const todayPkt = todayInfo.today;

    // Seed controlled queue for today PKT respecting unique_active_doctor_appointment:
    // - Token '1' (patient 2): 09:00 in_consultation (status confirmed)
    // - Token '2' (patient 3): 09:30 waiting (checked in)
    // - Token '3' (patient 4): 10:00 cancelled (MUST be excluded)
    // - Token '4' (patient 4): 10:30 completed (MUST be excluded)
    // - Token '5' (patient 4): 11:00 skipped (MUST be excluded)
    // - Token '10' (patient 1 / user 2): 11:30 waiting (checked in)
    // - Token '10-A' (patient 4): 12:00 waiting (checked in)
    await testPool.query(
      `INSERT INTO appointments (id, patient_id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number, check_in_time, reason, guest_name, guest_phone) VALUES
        (101, 2, 1, $1::date, '09:00', 'confirmed', 'in_consultation', '1', CURRENT_TIMESTAMP, 'Private clinical note A', NULL, NULL),
        (102, 3, 1, $1::date, '09:30', 'confirmed', 'waiting', '2', CURRENT_TIMESTAMP, 'Private clinical note B', NULL, NULL),
        (103, 4, 1, $1::date, '10:00', 'cancelled', 'cancelled', '3', CURRENT_TIMESTAMP, 'Cancelled note', NULL, NULL),
        (104, 4, 1, $1::date, '10:30', 'completed', 'completed', '4', CURRENT_TIMESTAMP, 'Completed note', NULL, NULL),
        (105, 4, 1, $1::date, '11:00', 'confirmed', 'skipped', '5', CURRENT_TIMESTAMP, 'Skipped note', NULL, NULL),
        (106, 1, 1, $1::date, '11:30', 'pending', 'waiting', '10', CURRENT_TIMESTAMP, 'Secret Reason Patient 1', NULL, NULL),
        (107, 4, 1, $1::date, '12:00', 'pending', 'waiting', '10-A', CURRENT_TIMESTAMP, 'Note 10A', NULL, NULL)
      `,
      [todayPkt]
    );
    await testPool.query(
      `INSERT INTO doctor_daily_queues (doctor_id, queue_date, is_clinic_open, current_serving_token, current_appointment_id, started_at)
       VALUES (1, $1::date, TRUE, '1', 101, CURRENT_TIMESTAMP)`,
      [todayPkt]
    );

    // Direct PostgreSQL check of numeric+suffix token ordering (even when timestamps are identical)
    const tokenSortRes = await testPool.query(`
      SELECT token_number
      FROM (VALUES ('10-AA'), ('10'), ('2'), ('11'), ('1'), ('10-A')) AS t(token_number)
      ORDER BY
        COALESCE(NULLIF(substring(token_number from '^[0-9]+'), ''), '0')::integer ASC,
        LENGTH(COALESCE(substring(token_number from '^[0-9]+-(.+)$'), '')) ASC,
        COALESCE(substring(token_number from '^[0-9]+-(.+)$'), '') ASC
    `);
    assert.deepEqual(
      tokenSortRes.rows.map((r) => r.token_number),
      ["1", "2", "10", "10-A", "10-AA", "11"]
    );

    // A) Public live-queue check
    const publicQueueRes = await apiJson(baseUrl, "/api/doctors/1/live-queue");
    assert.equal(publicQueueRes.status, 200);
    assert.equal(publicQueueRes.data.date, todayPkt);
    assert.equal(publicQueueRes.data.is_clinic_open, true);
    assert.equal(publicQueueRes.data.current_serving_token, "1");
    assert.equal(publicQueueRes.data.avg_consultation_minutes, 20);
    // Active waiting: tokens '2', '10', '10-A' => 3 waiting; active in_consultation: token '1' => 1
    assert.equal(publicQueueRes.data.waiting_count, 3);
    assert.equal(publicQueueRes.data.in_consultation_count, 1);
    assert.equal(publicQueueRes.data.estimated_wait_minutes, (3 + 1) * 20);
    assert.equal(Number.isInteger(publicQueueRes.data.estimated_wait_minutes), true);

    // Privacy check: zero patient PII or private notes anywhere in public JSON
    const serialized = JSON.stringify(publicQueueRes.data);
    assert.equal(serialized.includes("Patient Secret Name"), false);
    assert.equal(serialized.includes("03002222222"), false);
    assert.equal(serialized.includes("Private clinical note"), false);
    assert.equal(serialized.includes("Secret Reason"), false);
    assert.equal(serialized.includes("patient_id"), false);
    assert.equal(serialized.includes("patient_name"), false);
    assert.equal(serialized.includes("guest_name"), false);

    // B) Authenticated patient response check for Patient 1 (token '10')
    const myRes = await apiJson(baseUrl, "/api/appointments/my", { token: patient1Token });
    assert.equal(myRes.status, 200);
    const token10Appt = myRes.data.appointments.find((a) => a.id === 106);
    assert.ok(token10Appt);
    // Only token '2' is ahead (cancelled '3', completed '4', skipped '5' are excluded) => patients_ahead === 1
    assert.equal(token10Appt.patients_ahead, 1);
    assert.equal(token10Appt.avg_consultation_minutes, 20);
    // Wait = (1 waiting ahead + 1 in_consultation active) * 20 = 40 mins
    assert.equal(token10Appt.estimated_wait_minutes, 40);

    // C) Doctor queue today & call-next ordering check:
    const todayQueueRes = await apiJson(baseUrl, "/api/doctor/queue/today", { token: doctorToken });
    assert.equal(todayQueueRes.status, 200);
    assert.deepEqual(
      todayQueueRes.data.appointments.map((a) => a.token_number),
      ["1", "2", "3", "4", "5", "10", "10-A"]
    );

    const complete1 = await apiJson(baseUrl, "/api/doctor/queue/complete-current", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(complete1.status, 200);

    const callNext1 = await apiJson(baseUrl, "/api/doctor/queue/call-next", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(callNext1.status, 200);
    assert.equal(callNext1.data.current_serving.token_number, "2");

    await apiJson(baseUrl, "/api/doctor/queue/complete-current", { method: "PATCH", token: doctorToken });

    const callNext2 = await apiJson(baseUrl, "/api/doctor/queue/call-next", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(callNext2.status, 200);
    assert.equal(callNext2.data.current_serving.token_number, "10");

    // D) Mid-consultation & skipped queue state-machine hardening checks:
    // 1. Invalid ID on cancel returns 400 cleanly instead of DB 500
    const badCancelId = await apiJson(baseUrl, "/api/appointments/invalid-id/cancel", {
      method: "PATCH",
      token: patient1Token,
    });
    assert.equal(badCancelId.status, 400);

    // 2. Patient cannot cancel or re-check-in an appointment that is currently in_consultation (id=106, Token '10')
    const cancelActiveConsult = await apiJson(baseUrl, "/api/appointments/106/cancel", {
      method: "PATCH",
      token: patient1Token,
    });
    assert.equal(cancelActiveConsult.status, 409);

    const checkInActiveConsult = await apiJson(baseUrl, "/api/appointments/106/check-in", {
      method: "PATCH",
      token: patient1Token,
    });
    assert.equal(checkInActiveConsult.status, 400);

    // 3. Doctor skips active patient (Token '10' -> skipped); subsequent complete/skip with empty room returns 409
    const skipRes = await apiJson(baseUrl, "/api/doctor/queue/skip-current", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(skipRes.status, 200);
    assert.equal(skipRes.data.skipped_appointment.token_number, "10");

    const emptyComplete = await apiJson(baseUrl, "/api/doctor/queue/complete-current", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(emptyComplete.status, 409);

    const emptySkip = await apiJson(baseUrl, "/api/doctor/queue/skip-current", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(emptySkip.status, 409);

    // 4. Skipped patient cannot self-check-in, but doctor manual Re-Check In restores them to waiting & call-next serves them
    const selfSkippedCheckIn = await apiJson(baseUrl, "/api/appointments/106/check-in", {
      method: "PATCH",
      token: patient1Token,
    });
    assert.equal(selfSkippedCheckIn.status, 400);

    const manualReCheckIn = await apiJson(baseUrl, "/api/doctor/appointments/106/check-in", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(manualReCheckIn.status, 200);
    assert.equal(manualReCheckIn.data.appointment.queue_status, "waiting");

    const callNextRecalled = await apiJson(baseUrl, "/api/doctor/queue/call-next", {
      method: "PATCH",
      token: doctorToken,
    });
    assert.equal(callNextRecalled.status, 200);
    assert.equal(callNextRecalled.data.current_serving.token_number, "10");
  });
});
