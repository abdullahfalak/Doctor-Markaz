const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const jwt = require("jsonwebtoken");

const DISPOSABLE_DB = "doctor_markaz_phase2_notif_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase2-notif";
const TEST_CRON_SECRET = "test-only-ephemeral-cron-phase2";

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
  process.env.CRON_SECRET = TEST_CRON_SECRET;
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

test("Phase 2 Notifications & Reminders Suite on Disposable Local PostgreSQL", async (t) => {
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

    INSERT INTO areas (id, name) VALUES (1, 'University Town');
    INSERT INTO specializations (id, name) VALUES (1, 'General Physician');
    INSERT INTO users (id, name, email, phone, password, role) VALUES
      (1, 'Dr. Zia Khan', 'drzia@markaz.pk', '03001111111', 'hash', 'doctor'),
      (2, 'Ayesha Khan', 'ayesha@markaz.pk', '03002222222', 'hash', 'patient'),
      (3, 'Bilal Ahmed', 'bilal@markaz.pk', '03003333333', 'hash', 'patient'),
      (4, 'Admin User', 'admin@markaz.pk', '03004444444', 'hash', 'admin');
    INSERT INTO patients (id, user_id) VALUES (1, 2), (2, 3);
    INSERT INTO doctors (id, user_id, specialization_id, area_id, qualification, experience, consultation_fee, clinic_name, address, is_verified) VALUES
      (1, 1, 1, 1, 'MBBS, FCPS', 8, 1500, 'Markaz Family Clinic', 'University Road', TRUE);
    SELECT setval('users_id_seq', 20);
    SELECT setval('patients_id_seq', 20);
    SELECT setval('doctors_id_seq', 20);
  `);

  const readSql = (name) => fs.readFileSync(path.join(__dirname, "..", "migrations", name), "utf8");
  await testPool.query(readSql("add_video_consultation_columns.sql"));
  await testPool.query(readSql("add_notification_system_columns.sql"));
  await testPool.query(readSql("add_doctor_verification_workflow.sql"));
  await testPool.query(readSql("add_live_availability_queue_controls.sql"));

  const serverExport = loadServerAgainstDisposablePool(testPool);
  server = http.createServer(serverExport);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const doctorToken = jwt.sign({ id: 1, role: "doctor" }, TEST_JWT_SECRET, { expiresIn: "1h" });
  const patient1Token = jwt.sign({ id: 2, role: "patient" }, TEST_JWT_SECRET, { expiresIn: "1h" });
  const patient2Token = jwt.sign({ id: 3, role: "patient" }, TEST_JWT_SECRET, { expiresIn: "1h" });
  const adminToken = jwt.sign({ id: 4, role: "admin" }, TEST_JWT_SECRET, { expiresIn: "1h" });

  // Open doctor availability every day of week 09:00..23:00 for deterministic slots
  for (let dow = 0; dow <= 6; dow++) {
    await testPool.query(
      `INSERT INTO doctor_availability (doctor_id, day_of_week, start_time, end_time, is_available)
       VALUES (1, $1, '09:00', '23:00', TRUE)`,
      [dow]
    );
  }

  const datesRes = await testPool.query(`
    SELECT
      TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS today_pkt,
      TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 2, 'YYYY-MM-DD') AS day_plus_2,
      TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 3, 'YYYY-MM-DD') AS day_plus_3,
      TO_CHAR((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 4, 'YYYY-MM-DD') AS day_plus_4
  `);
  const { today_pkt: todayPkt, day_plus_2: dayPlus2, day_plus_3: dayPlus3, day_plus_4: dayPlus4 } = datesRes.rows[0];

  await t.test("1. Booking, confirmation, reschedule, and actor-attributed cancellation notifications", async () => {
    const bookRes = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: {
        doctor_id: 1,
        appointment_date: dayPlus2,
        appointment_time: "11:00",
        reason: "Routine follow-up",
      },
    });
    assert.equal(bookRes.status, 201, JSON.stringify(bookRes.data));
    const apptId = bookRes.data.appointment.id;

    // Both doctor and patient notified on booking
    const docNotifs1 = await apiJson(baseUrl, "/api/notifications", { token: doctorToken });
    const patNotifs1 = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    assert.equal(docNotifs1.status, 200);
    assert.equal(patNotifs1.status, 200);
    assert.equal(docNotifs1.data.notifications.some((n) => n.type === "appointment_booked" && n.appointment_id === apptId), true);
    assert.equal(patNotifs1.data.notifications.some((n) => n.type === "appointment_booked" && n.appointment_id === apptId), true);

    // Doctor confirms -> patient gets appointment_confirmed
    const confRes = await apiJson(baseUrl, `/api/doctor/appointments/${apptId}/status`, {
      method: "PATCH",
      token: doctorToken,
      body: { status: "confirmed" },
    });
    assert.equal(confRes.status, 200);
    const patNotifs2 = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    assert.equal(patNotifs2.data.notifications.some((n) => n.type === "appointment_confirmed" && n.appointment_id === apptId), true);

    // Patient reschedules -> BOTH doctor and patient notified
    const patResched = await apiJson(baseUrl, `/api/appointments/${apptId}/reschedule`, {
      method: "PATCH",
      token: patient1Token,
      body: { appointment_date: dayPlus3, appointment_time: "14:00" },
    });
    assert.equal(patResched.status, 200);
    const docAfterPatResched = await apiJson(baseUrl, "/api/notifications", { token: doctorToken });
    const patAfterPatResched = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    assert.equal(
      docAfterPatResched.data.notifications.some(
        (n) => n.type === "appointment_rescheduled" && /by Patient/i.test(n.title) && n.appointment_id === apptId
      ),
      true
    );
    assert.equal(
      patAfterPatResched.data.notifications.some(
        (n) => n.type === "appointment_rescheduled" && n.appointment_id === apptId
      ),
      true
    );

    // Doctor reschedules -> BOTH patient and doctor notified
    const docResched = await apiJson(baseUrl, `/api/doctor/appointments/${apptId}/reschedule`, {
      method: "PATCH",
      token: doctorToken,
      body: { appointment_date: dayPlus4, appointment_time: "15:00" },
    });
    assert.equal(docResched.status, 200);
    const patAfterDocResched = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    const docAfterDocResched = await apiJson(baseUrl, "/api/notifications", { token: doctorToken });
    assert.equal(
      patAfterDocResched.data.notifications.some(
        (n) => n.type === "appointment_rescheduled" && /by Doctor/i.test(n.title) && n.appointment_id === apptId
      ),
      true
    );
    assert.equal(
      docAfterDocResched.data.notifications.filter(
        (n) => n.type === "appointment_rescheduled" && n.appointment_id === apptId
      ).length,
      2
    );

    // Patient cancels -> doctor gets "by Patient"
    const cancelByPat = await apiJson(baseUrl, `/api/appointments/${apptId}/cancel`, {
      method: "PATCH",
      token: patient1Token,
    });
    assert.equal(cancelByPat.status, 200);
    const docAfterCancel = await apiJson(baseUrl, "/api/notifications", { token: doctorToken });
    assert.equal(
      docAfterCancel.data.notifications.some(
        (n) => n.type === "appointment_cancelled" && /by Patient/i.test(n.title) && n.appointment_id === apptId
      ),
      true
    );

    // Second booking cancelled by Doctor -> patient gets "by Doctor"
    const b2 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: {
        doctor_id: 1,
        appointment_date: dayPlus2,
        appointment_time: "12:00",
      },
    });
    assert.equal(b2.status, 201);
    const b2Id = b2.data.appointment.id;
    await apiJson(baseUrl, `/api/doctor/appointments/${b2Id}/status`, {
      method: "PATCH",
      token: doctorToken,
      body: { status: "cancelled" },
    });
    const patAfterDocCancel = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    assert.equal(
      patAfterDocCancel.data.notifications.some(
        (n) => n.type === "appointment_cancelled" && /by Doctor/i.test(n.title) && /by the doctor/i.test(n.message) && n.appointment_id === b2Id
      ),
      true
    );

    // Third booking cancelled by Admin -> both notified "by Admin"
    const b3 = await apiJson(baseUrl, "/api/appointments", {
      method: "POST",
      token: patient1Token,
      body: {
        doctor_id: 1,
        appointment_date: dayPlus2,
        appointment_time: "13:00",
      },
    });
    assert.equal(b3.status, 201);
    const b3Id = b3.data.appointment.id;
    await apiJson(baseUrl, `/api/admin/appointments/${b3Id}/status`, {
      method: "PATCH",
      token: adminToken,
      body: { status: "cancelled" },
    });
    const patAfterAdminCancel = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    const docAfterAdminCancel = await apiJson(baseUrl, "/api/notifications", { token: doctorToken });
    assert.equal(
      patAfterAdminCancel.data.notifications.some(
        (n) => n.type === "appointment_cancelled" && /by Admin/i.test(n.title) && n.appointment_id === b3Id
      ),
      true
    );
    assert.equal(
      docAfterAdminCancel.data.notifications.some(
        (n) => n.type === "appointment_cancelled" && /by Admin/i.test(n.title) && n.appointment_id === b3Id
      ),
      true
    );
  });

  await t.test("2. Queue notifications (turn approaching & token called) without duplicates + recovery on re-check-in", async () => {
    await testPool.query("DELETE FROM notifications");

    const qSeed = await testPool.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number, check_in_time)
       VALUES
         (1, 1, $1::date, '10:00'::time, 'confirmed', 'waiting', '1', NOW() - INTERVAL '2 minutes'),
         (2, 1, $1::date, '10:30'::time, 'confirmed', 'waiting', '2', NOW() - INTERVAL '1 minute')
       RETURNING id, patient_id`,
      [todayPkt]
    );
    const appt1Id = qSeed.rows.find((r) => r.patient_id === 1).id;
    const appt2Id = qSeed.rows.find((r) => r.patient_id === 2).id;

    // Starting clinic session notifies 1st waiting patient (Patient 1) that turn is approaching
    const startRes = await apiJson(baseUrl, "/api/doctor/queue/start", { method: "POST", token: doctorToken });
    assert.equal(startRes.status, 200);
    const pat1StartNotifs = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    assert.equal(
      pat1StartNotifs.data.notifications.filter((n) => n.type === "queue_turn_approaching" && n.appointment_id === appt1Id).length,
      1
    );

    // Calling next serves Patient 1 (queue_called) & notifies Patient 2 (queue_turn_approaching)
    const call1 = await apiJson(baseUrl, "/api/doctor/queue/call-next", { method: "PATCH", token: doctorToken });
    assert.equal(call1.status, 200);
    const pat1AfterCall = await apiJson(baseUrl, "/api/notifications", { token: patient1Token });
    const pat2AfterCall = await apiJson(baseUrl, "/api/notifications", { token: patient2Token });
    assert.equal(
      pat1AfterCall.data.notifications.filter((n) => n.type === "queue_called" && n.appointment_id === appt1Id).length,
      1
    );
    assert.equal(
      pat2AfterCall.data.notifications.filter((n) => n.type === "queue_turn_approaching" && n.appointment_id === appt2Id).length,
      1
    );

    // Completing Patient 1 leaves Patient 2 first in waiting -> must NOT duplicate queue_turn_approaching!
    assert.equal((await apiJson(baseUrl, "/api/doctor/queue/complete-current", { method: "PATCH", token: doctorToken })).status, 200);
    const pat2AfterComplete = await apiJson(baseUrl, "/api/notifications", { token: patient2Token });
    assert.equal(
      pat2AfterComplete.data.notifications.filter((n) => n.type === "queue_turn_approaching" && n.appointment_id === appt2Id).length,
      1
    );

    // Calling Patient 2 sends queue_called; skipping & manually re-checking-in + re-calling delivers new turn notice cleanly
    assert.equal((await apiJson(baseUrl, "/api/doctor/queue/call-next", { method: "PATCH", token: doctorToken })).status, 200);
    assert.equal((await apiJson(baseUrl, "/api/doctor/queue/skip-current", { method: "PATCH", token: doctorToken })).status, 200);

    // Small pause ensures check_in_time marker advances cleanly
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await apiJson(baseUrl, `/api/doctor/appointments/${appt2Id}/check-in`, { method: "PATCH", token: doctorToken })).status, 200);
    assert.equal((await apiJson(baseUrl, "/api/doctor/queue/call-next", { method: "PATCH", token: doctorToken })).status, 200);

    const pat2AfterReCall = await apiJson(baseUrl, "/api/notifications", { token: patient2Token });
    assert.equal(
      pat2AfterReCall.data.notifications.filter((n) => n.type === "queue_called" && n.appointment_id === appt2Id).length,
      2
    );
  });

  await t.test("3. Pagination, authorization, PKT reminder exclusions & notification fault tolerance", async () => {
    await testPool.query("DELETE FROM notifications");

    // Seed 5 notifications for Patient 1 to test limit/offset/total_count/has_more
    for (let i = 1; i <= 5; i++) {
      await testPool.query(
        `INSERT INTO notifications (user_id, type, title, message, is_read) VALUES (2, 'general', $1, $2, FALSE)`,
        [`Notice ${i}`, `Message ${i}`]
      );
    }

    const page1 = await apiJson(baseUrl, "/api/notifications?limit=3&offset=0", { token: patient1Token });
    assert.equal(page1.status, 200);
    assert.equal(page1.data.notifications.length, 3);
    assert.equal(page1.data.total_count, 5);
    assert.equal(page1.data.has_more, true);

    const page2 = await apiJson(baseUrl, "/api/notifications?limit=3&offset=3", { token: patient1Token });
    assert.equal(page2.status, 200);
    assert.equal(page2.data.notifications.length, 2);
    assert.equal(page2.data.has_more, false);

    // Invalid IDs & negative offset rejected with 400; unauthorized 401; admin 403; cross-user 404
    assert.equal((await apiJson(baseUrl, "/api/notifications?offset=-1", { token: patient1Token })).status, 400);
    assert.equal((await apiJson(baseUrl, "/api/notifications/notanid/read", { method: "PATCH", token: patient1Token })).status, 400);
    assert.equal((await apiJson(baseUrl, "/api/notifications")).status, 401);
    assert.equal((await apiJson(baseUrl, "/api/notifications", { token: adminToken })).status, 403);
    assert.equal(
      (await apiJson(baseUrl, `/api/notifications/${page1.data.notifications[0].id}/read`, { method: "PATCH", token: patient2Token })).status,
      404
    );

    // Fault tolerance: simulated notification DB error must NOT break booking, confirm, reschedule, or cancel
    const notificationModel = require("../models/notificationModel");
    const origInsert = notificationModel.insertNotification;
    notificationModel.insertNotification = async () => {
      throw new Error("Simulated notification DB outage");
    };
    try {
      const faultBook = await apiJson(baseUrl, "/api/appointments", {
        method: "POST",
        token: patient1Token,
        body: {
          doctor_id: 1,
          appointment_date: dayPlus2,
          appointment_time: "18:00",
        },
      });
      assert.equal(faultBook.status, 201);
      const fId = faultBook.data.appointment.id;

      const faultConfirm = await apiJson(baseUrl, `/api/doctor/appointments/${fId}/status`, {
        method: "PATCH",
        token: doctorToken,
        body: { status: "confirmed" },
      });
      assert.equal(faultConfirm.status, 200);

      const faultResched = await apiJson(baseUrl, `/api/appointments/${fId}/reschedule`, {
        method: "PATCH",
        token: patient1Token,
        body: { appointment_date: dayPlus3, appointment_time: "18:30" },
      });
      assert.equal(faultResched.status, 200);

      const faultCancel = await apiJson(baseUrl, `/api/appointments/${fId}/cancel`, {
        method: "PATCH",
        token: patient1Token,
      });
      assert.equal(faultCancel.status, 200);
    } finally {
      notificationModel.insertNotification = origInsert;
    }

    // Reminder exclusions: in_consultation must not receive reminders; upcoming confirmed does without duplicates
    await testPool.query("DELETE FROM notifications");
    await testPool.query("DELETE FROM appointments");
    await testPool.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, status, queue_status, token_number)
       VALUES
         (1, 1, ((NOW() + INTERVAL '30 minutes') AT TIME ZONE 'Asia/Karachi')::date, TO_CHAR((NOW() + INTERVAL '30 minutes') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time, 'confirmed', 'booked', '1'),
         (2, 1, ((NOW() + INTERVAL '45 minutes') AT TIME ZONE 'Asia/Karachi')::date, TO_CHAR((NOW() + INTERVAL '45 minutes') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time, 'confirmed', 'in_consultation', '2'),
         (2, 1, ((NOW() + INTERVAL '3 hours') AT TIME ZONE 'Asia/Karachi')::date, TO_CHAR((NOW() + INTERVAL '3 hours') AT TIME ZONE 'Asia/Karachi', 'HH24:MI:00')::time, 'confirmed', 'completed', '3')`
    );

    const cron1 = await apiJson(baseUrl, "/api/cron/appointment-reminders", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(cron1.status, 200);
    assert.equal(cron1.data.reminders_created, 1);
    assert.equal(cron1.data.reminders[0].type, "reminder_1h");

    const cron2 = await apiJson(baseUrl, "/api/cron/appointment-reminders", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(cron2.status, 200);
    assert.equal(cron2.data.reminders_created, 0);
  });
});
