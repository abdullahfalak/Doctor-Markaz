const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");
const dotenv = require("dotenv");
const pg = require("pg");
const bcrypt = require("bcryptjs");

const DISPOSABLE_DB = "doctor_markaz_phase7l2_pg_test";
const TEST_JWT_SECRET = "test-only-ephemeral-secret-phase7l2-strong-32chars";

function resolveLocalPgConfig() {
  const backendEnvPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(backendEnvPath)) return null;
  const parsed = dotenv.parse(fs.readFileSync(backendEnvPath));
  const cfg = {
    host: parsed.DB_HOST ? parsed.DB_HOST.trim() : "127.0.0.1",
    port: Number(parsed.DB_PORT || 5432),
    user: parsed.DB_USER ? parsed.DB_USER.trim() : "postgres",
    password: parsed.DB_PASSWORD ? parsed.DB_PASSWORD.trim().replace(/^["']|["']$/g, "") : undefined,
  };
  if (!["127.0.0.1", "localhost", "::1"].includes(cfg.host)) {
    return null;
  }
  return cfg;
}

function readMigration(filename) {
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

function loadServerAgainstDisposablePool(disposablePool) {
  process.env.DISABLE_SERVER_LISTEN = "true";
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.NODE_ENV = "test";
  process.env.VIDEO_CONSULTATION_ENABLED = "false";
  delete process.env.VERCEL;
  delete process.env.RENDER;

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
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test("Phase 7L.2 Security, Payment Aggregation, Pagination & Availability Overlap Remediation", async (t) => {
  const baseCfg = resolveLocalPgConfig();
  assert.ok(baseCfg, "Local PostgreSQL config in backend/.env is required");

  const adminClient = new pg.Client({ ...baseCfg, database: "postgres" });
  await adminClient.connect();
  try {
    await adminClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    await adminClient.query(`CREATE DATABASE ${DISPOSABLE_DB}`);
  } finally {
    await adminClient.end();
  }

  const testPool = new pg.Pool({ ...baseCfg, database: DISPOSABLE_DB, max: 15 });
  let server;

  t.after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await testPool.end().catch(() => {});
    const cleanupClient = new pg.Client({ ...baseCfg, database: "postgres" });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${DISPOSABLE_DB} WITH (FORCE)`);
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  });

  for (const mig of [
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
  ]) {
    await testPool.query(readMigration(mig));
  }

  const passwordHash = await bcrypt.hash("StrongPass!123", 6);
  await testPool.query(`INSERT INTO areas (id, name) VALUES (1, 'Hayatabad')`);
  await testPool.query(`INSERT INTO specializations (id, name) VALUES (1, 'General Physician')`);

  // Seed 5 approved doctors, 3 patients, 1 admin
  await testPool.query(
    `INSERT INTO users (id, name, email, phone, password, role) VALUES
      (101, 'Dr. One', 'd1@example.pk', '03002220101', $1, 'doctor'),
      (102, 'Dr. Two', 'd2@example.pk', '03002220102', $1, 'doctor'),
      (103, 'Dr. Three', 'd3@example.pk', '03002220103', $1, 'doctor'),
      (104, 'Dr. Four', 'd4@example.pk', '03002220104', $1, 'doctor'),
      (105, 'Dr. Five', 'd5@example.pk', '03002220105', $1, 'doctor'),
      (201, 'Patient Main', 'pmain@example.pk', '03002220201', $1, 'patient'),
      (202, 'Patient Empty', 'pempty@example.pk', '03002220202', $1, 'patient'),
      (203, 'Patient Three', 'pthree@example.pk', '03002220203', $1, 'patient'),
      (301, 'System Admin', 'admin@example.pk', '03002220301', $1, 'admin')`,
    [passwordHash]
  );

  await testPool.query(
    `INSERT INTO patients (id, user_id, date_of_birth, gender, address) VALUES
      (201, 201, '1991-01-10', 'male', 'Hayatabad, Peshawar'),
      (202, 202, '1992-02-10', 'female', 'Saddar, Peshawar'),
      (203, 203, '1993-03-10', 'male', 'Cantt, Peshawar')`
  );

  await testPool.query(
    `INSERT INTO doctors (
      id, user_id, specialization_id, area_id, qualification, experience,
      consultation_fee, clinic_name, address, is_verified, verification_status,
      pmdc_number, accepting_appointments
    ) VALUES
      (101, 101, 1, 1, 'MBBS', 8, 1500, 'Care 1', 'Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-72001-P', TRUE),
      (102, 102, 1, 1, 'MBBS', 7, 1500, 'Care 2', 'Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-72002-P', TRUE),
      (103, 103, 1, 1, 'MBBS', 6, 1500, 'Care 3', 'Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-72003-P', TRUE),
      (104, 104, 1, 1, 'MBBS', 5, 1500, 'Care 4', 'Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-72004-P', TRUE),
      (105, 105, 1, 1, 'MBBS', 4, 1500, 'Care 5', 'Hayatabad, Peshawar', TRUE, 'approved', 'PMDC-72005-P', TRUE)`
  );

  // Seed 115 appointments for patient 201 & doctor 101 + 1 TODAY appointment + 1 tomorrow + completed history
  const apptValues = [];
  const apptParams = [];
  let idx = 1;

  // 1..115 distant future / mixed rows to test >100 truncation, ties, & payment summary aggregation
  for (let i = 1; i <= 115; i += 1) {
    const isCompletedPaid = i <= 50;
    const isFutureActive = i > 50 && i <= 80;
    const isCancelledWithPendingPay = i > 80 && i <= 100;
    const status = isFutureActive
      ? "confirmed"
      : isCancelledWithPendingPay
      ? "cancelled"
      : "completed";
    const apptDate = isCompletedPaid
      ? "2025-11-01"
      : isCancelledWithPendingPay
      ? "2025-12-01"
      : isFutureActive
      ? "2028-06-15"
      : "2025-10-01";
    // Avoid partial unique index on active doctor+date+time while keeping identical timestamps for tie-breaker tests:
    // - i=51..54 use doctors 102..105 at 2028-06-15 14:00:00
    // - i=55..80 use doctor 101 at 2028-06-15 14:(i-55):00
    const doctorId = isFutureActive && i <= 54 ? 102 + (i - 51) : 101;
    const minute = isFutureActive && i >= 55 ? i - 55 : 0;
    const apptTime = `14:${String(minute).padStart(2, "0")}:00`;
    apptValues.push(
      `($${idx}, 201, $${idx + 1}, $${idx + 2}::date, $${idx + 3}::time, $${idx + 4}, 1500.00)`
    );
    apptParams.push(1000 + i, doctorId, apptDate, apptTime, status);
    idx += 5;
  }

  await testPool.query(
    `INSERT INTO appointments (
       id, patient_id, doctor_id, appointment_date, appointment_time, status, consultation_fee
     ) VALUES ${apptValues.join(", ")}`,
    apptParams
  );

  await testPool.query(
    `INSERT INTO appointments (
       id, patient_id, doctor_id, appointment_date, appointment_time, status, consultation_fee
     ) VALUES
       (2001, 201, 101, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, '10:30:00', 'confirmed', 1500.00),
       (2002, 201, 101, ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date + 1), '11:00:00', 'pending', 1500.00),
       (2003, 203, 102, (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date, '09:30:00', 'completed', 2000.00)`
  );

  // Seed 115 payments for patient 201 across all statuses with decimals + 1 payment for patient 203
  const payValues = [];
  const payParams = [];
  let pIdx = 1;
  for (let i = 1; i <= 115; i += 1) {
    let payStatus;
    let amt;
    if (i <= 50) {
      payStatus = "paid";
      amt = 1500.25; // 50 * 1500.25 = 75012.5
    } else if (i <= 80) {
      payStatus = i % 2 === 0 ? "pending" : "submitted";
      amt = 1000.5; // 30 * 1000.5 = 30015.0
    } else if (i <= 100) {
      payStatus = "pending"; // attached to cancelled appointments 1081..1100 -> must NOT count in pending_total!
      amt = 900.0;
    } else {
      payStatus = "refunded";
      amt = 500.75; // 15 * 500.75 = 7511.25
    }
    payValues.push(
      `($${pIdx}, $${pIdx + 1}, 'easypaisa', $${pIdx + 2}, $${pIdx + 3})`
    );
    payParams.push(5000 + i, 1000 + i, amt, payStatus);
    pIdx += 4;
  }

  await testPool.query(
    `INSERT INTO appointment_payments (
       id, appointment_id, payment_method, amount, status
     ) VALUES ${payValues.join(", ")}`,
    payParams
  );

  // Isolated payment for patient 203 (must NEVER affect patient 201 summary!)
  await testPool.query(
    `INSERT INTO appointment_payments (id, appointment_id, payment_method, amount, status)
     VALUES (9001, 2003, 'cash', 9999.99, 'paid')`
  );

  // Seed 6 payment transactions with identical created_at for appointment 1001
  const fixedTs = "2026-06-01T10:00:00.000Z";
  for (let i = 1; i <= 6; i += 1) {
    await testPool.query(
      `INSERT INTO payment_transactions (
         id, appointment_payment_id, appointment_id, event_type, payment_method,
         previous_status, new_status, amount, actor_user_id, actor_role, created_at
       ) VALUES ($1, 5001, 1001, 'status_update', 'easypaisa', 'pending', 'paid', 1500.25, 301, 'admin', $2)`,
      [600 + i, fixedTs]
    );
  }

  // Seed 7 reviews for doctor 101 with identical created_at (using unique completed appointments 1001..1007)
  for (let i = 1; i <= 7; i += 1) {
    await testPool.query(
      `INSERT INTO reviews (id, appointment_id, patient_id, doctor_id, rating, comment, created_at)
       VALUES ($1, $2, 201, 101, 5, $3, $4)`,
      [700 + i, 1000 + i, `Great visit ${i}`, fixedTs]
    );
  }

  const serverApp = loadServerAgainstDisposablePool(testPool);
  const { signAuthToken } = require("../utils/jwtUtils");
  server = http.createServer(serverApp);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const dr1Token = signAuthToken({ id: 101, role: "doctor", phone: "03002220101", password: passwordHash });
  const p1Token = signAuthToken({ id: 201, role: "patient", phone: "03002220201", password: passwordHash });
  const p2EmptyToken = signAuthToken({ id: 202, role: "patient", phone: "03002220202", password: passwordHash });
  const adminToken = signAuthToken({ id: 301, role: "admin", phone: "03002220301", password: passwordHash });

  await t.test("1. Payment summary aggregates across ALL records independently of pagination and isolates by patient", async () => {
    const emptyRes = await apiJson(baseUrl, "/api/payments/my", { token: p2EmptyToken });
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(emptyRes.data.summary, {
      paid_total: 0,
      pending_total: 0,
      refunded_total: 0,
      total_records: 0,
    });
    assert.equal(emptyRes.data.total, 0);
    assert.equal(emptyRes.data.has_more, false);

    const expectedSummary = {
      paid_total: 75012.5,
      pending_total: 30015,
      refunded_total: 7511.25,
      total_records: 115,
    };

    const page1 = await apiJson(baseUrl, "/api/payments/my?limit=10&offset=0", { token: p1Token });
    assert.equal(page1.status, 200);
    assert.deepEqual(page1.data.summary, expectedSummary);
    assert.equal(page1.data.payments.length, 10);
    assert.equal(page1.data.total, 115);
    assert.equal(page1.data.limit, 10);
    assert.equal(page1.data.offset, 0);
    assert.equal(page1.data.has_more, true);

    const lastPage = await apiJson(baseUrl, "/api/payments/my?limit=10&offset=110", { token: p1Token });
    assert.equal(lastPage.status, 200);
    assert.deepEqual(lastPage.data.summary, expectedSummary);
    assert.equal(lastPage.data.payments.length, 5);
    assert.equal(lastPage.data.total, 115);
    assert.equal(lastPage.data.has_more, false);

    const beyondPage = await apiJson(baseUrl, "/api/payments/my?limit=10&offset=200", { token: p1Token });
    assert.equal(beyondPage.status, 200);
    assert.deepEqual(beyondPage.data.summary, expectedSummary);
    assert.equal(beyondPage.data.payments.length, 0);
    assert.equal(beyondPage.data.total, 115);
    assert.equal(beyondPage.data.has_more, false);
  });

  await t.test("2. Active/today-first ordering prevents distant future >100 truncation & preserves deterministic tie-breakers across all 10 list endpoints", async () => {
    // 2a. Patient & Doctor appointments put today (2001) first, tomorrow (2002) second, NOT buried behind 2028 bookings!
    const pApptDefault = await apiJson(baseUrl, "/api/appointments/my", { token: p1Token });
    assert.equal(pApptDefault.status, 200);
    assert.equal(pApptDefault.data.total, 117);
    assert.equal(pApptDefault.data.has_more, true);
    assert.equal(pApptDefault.data.appointments[0].id, 2001);
    assert.equal(pApptDefault.data.appointments[1].id, 2002);

    const dApptDefault = await apiJson(baseUrl, "/api/doctor/appointments", { token: dr1Token });
    assert.equal(dApptDefault.status, 200);
    assert.equal(dApptDefault.data.total, 113);
    assert.equal(dApptDefault.data.has_more, true);
    assert.equal(dApptDefault.data.appointments[0].id, 2001);
    assert.equal(dApptDefault.data.appointments[1].id, 2002);

    // Scope filters
    const upcomingOnly = await apiJson(baseUrl, "/api/appointments/my?scope=upcoming", { token: p1Token });
    assert.equal(upcomingOnly.status, 200);
    assert.equal(upcomingOnly.data.total, 32); // 30 pendingActive (2028-06-15) + 2001 + 2002
    assert.equal(upcomingOnly.data.appointments[0].id, 2001);
    const badScope = await apiJson(baseUrl, "/api/appointments/my?scope=invalid", { token: p1Token });
    assert.equal(badScope.status, 400);

    // Tie-breaker check across multiple pages of doctor appointments (zero duplicates or gaps across entire set)
    const seenDocAppts = [];
    for (let offset = 0; offset < 113; offset += 25) {
      const page = await apiJson(baseUrl, `/api/doctor/appointments?limit=25&offset=${offset}`, {
        token: dr1Token,
      });
      assert.equal(page.status, 200);
      assert.equal(page.data.total, 113);
      seenDocAppts.push(...page.data.appointments.map((a) => a.id));
    }
    assert.equal(seenDocAppts.length, 113);
    assert.equal(new Set(seenDocAppts).size, 113);

    // 2b. Public doctors & search doctors
    const docList = await apiJson(baseUrl, "/api/doctors?limit=2&offset=2");
    assert.equal(docList.status, 200);
    assert.equal(docList.data.total, 5);
    assert.equal(docList.data.has_more, true);
    assert.equal(docList.data.doctors.length, 2);

    const docSearch = await apiJson(baseUrl, "/api/doctors/search?area=Hayatabad&limit=2&offset=4");
    assert.equal(docSearch.status, 200);
    assert.equal(docSearch.data.total, 5);
    assert.equal(docSearch.data.has_more, false);
    assert.equal(docSearch.data.doctors.length, 1);

    // 2c. Admin doctors, patients, appointments + tie-breaking
    const admDocs = await apiJson(baseUrl, "/api/admin/doctors?limit=3&offset=0", { token: adminToken });
    assert.equal(admDocs.status, 200);
    assert.equal(admDocs.data.total, 5);
    assert.equal(admDocs.data.has_more, true);

    const admPats = await apiJson(baseUrl, "/api/admin/patients?limit=2&offset=2", { token: adminToken });
    assert.equal(admPats.status, 200);
    assert.equal(admPats.data.total, 3);
    assert.equal(admPats.data.has_more, false);

    const admApptP1 = await apiJson(baseUrl, "/api/admin/appointments?limit=15&offset=0", { token: adminToken });
    const admApptP2 = await apiJson(baseUrl, "/api/admin/appointments?limit=15&offset=15", { token: adminToken });
    assert.equal(admApptP1.status, 200);
    assert.equal(admApptP1.data.total, 118);
    assert.equal(admApptP1.data.has_more, true);
    const combinedAdm = [...admApptP1.data.appointments, ...admApptP2.data.appointments].map((a) => a.id);
    assert.equal(new Set(combinedAdm).size, 30);

    // 2d. Reviews with identical created_at tie-breaker (r.id DESC)
    const rev1 = await apiJson(baseUrl, "/api/doctors/101/reviews?limit=3&offset=0");
    const rev2 = await apiJson(baseUrl, "/api/doctors/101/reviews?limit=3&offset=3");
    const rev3 = await apiJson(baseUrl, "/api/doctors/101/reviews?limit=3&offset=6");
    assert.equal(rev1.status, 200);
    assert.equal(rev1.data.total, 7);
    assert.equal(rev1.data.total_reviews, 7);
    assert.equal(rev1.data.has_more, true);
    assert.equal(rev3.data.has_more, false);
    const allRevIds = [...rev1.data.reviews, ...rev2.data.reviews, ...rev3.data.reviews].map((r) => r.id);
    assert.deepEqual(allRevIds, [707, 706, 705, 704, 703, 702, 701]);

    // 2e. Payment transaction history with identical created_at tie-breaker (pt.id DESC)
    const tx1 = await apiJson(baseUrl, "/api/payments/1001/history?limit=2&offset=0", { token: p1Token });
    const tx2 = await apiJson(baseUrl, "/api/payments/1001/history?limit=2&offset=2", { token: p1Token });
    const tx3 = await apiJson(baseUrl, "/api/payments/1001/history?limit=2&offset=4", { token: p1Token });
    assert.equal(tx1.status, 200);
    assert.equal(tx1.data.total, 6);
    assert.equal(tx1.data.has_more, true);
    assert.equal(tx3.data.has_more, false);
    const allTxIds = [...tx1.data.transactions, ...tx2.data.transactions, ...tx3.data.transactions].map((x) => Number(x.id));
    assert.deepEqual(allTxIds, [606, 605, 604, 603, 602, 601]);

    // 2f. Invalid limit/offset returns HTTP 400
    const invalidLimit = await apiJson(baseUrl, "/api/doctors?limit=0");
    assert.equal(invalidLimit.status, 400);
    const invalidOffset = await apiJson(baseUrl, "/api/doctors?offset=-5");
    assert.equal(invalidOffset.status, 400);
  });

  await t.test("3. Overlapping & duplicate doctor availability slots are rejected while adjacent/cross-day slots succeed", async () => {
    // Seed valid schedule first
    const validInitial = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: dr1Token,
      body: {
        availability: [
          { day_of_week: 1, start_time: "09:00", end_time: "12:00", is_available: true },
          { day_of_week: 1, start_time: "12:00", end_time: "15:00", is_available: true }, // adjacent allowed!
          { day_of_week: 2, start_time: "09:00", end_time: "12:00", is_available: true }, // different day allowed!
        ],
      },
    });
    assert.equal(validInitial.status, 200);
    assert.equal(validInitial.data.availability.length, 3);

    // Exact duplicate on same day -> 400 & existing schedule preserved
    const exactDup = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: dr1Token,
      body: {
        availability: [
          { day_of_week: 1, start_time: "09:00", end_time: "12:00", is_available: true },
          { day_of_week: 1, start_time: "09:00", end_time: "12:00", is_available: true },
        ],
      },
    });
    assert.equal(exactDup.status, 400);

    // Partial overlap on same day -> 400
    const partialOverlap = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: dr1Token,
      body: {
        availability: [
          { day_of_week: 3, start_time: "09:00", end_time: "12:00", is_available: true },
          { day_of_week: 3, start_time: "11:30", end_time: "14:00", is_available: true },
        ],
      },
    });
    assert.equal(partialOverlap.status, 400);

    // Nested interval on same day -> 400
    const nestedOverlap = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: dr1Token,
      body: {
        availability: [
          { day_of_week: 4, start_time: "08:00", end_time: "18:00", is_available: true },
          { day_of_week: 4, start_time: "10:00", end_time: "12:00", is_available: true },
        ],
      },
    });
    assert.equal(nestedOverlap.status, 400);

    // Confirm previous valid DB schedule was untouched (still 3 rows)
    const afterRejected = await apiJson(baseUrl, "/api/doctor/availability", { token: dr1Token });
    assert.equal(afterRejected.status, 200);
    assert.equal(afterRejected.data.availability.length, 3);

    // Invalid >50 entries -> 400
    const tooMany = Array.from({ length: 51 }, (_, k) => ({
      day_of_week: k % 7,
      start_time: "09:00",
      end_time: "10:00",
      is_available: true,
    }));
    const overLimit = await apiJson(baseUrl, "/api/doctor/availability", {
      method: "PUT",
      token: dr1Token,
      body: { availability: tooMany },
    });
    assert.equal(overLimit.status, 400);
  });
});
